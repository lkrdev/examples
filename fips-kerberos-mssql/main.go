package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"time"
	"unicode/utf16"

	"github.com/jcmturner/gokrb5/v8/client"
	"github.com/jcmturner/gokrb5/v8/config"
	"github.com/jcmturner/gokrb5/v8/keytab"
	"github.com/jcmturner/gokrb5/v8/spnego"
)

const (
	tdsPacketTabular   byte = 0x04
	tdsPacketLogin7    byte = 0x10
	tdsPacketPrelogin  byte = 0x12
	tdsStatusEOM       byte = 0x01
	tdsEncryptOn       byte = 0x01
	tdsMaxPacketChunk       = 4000    // 4096-byte default TDS packet minus 8-byte header (safe margin before LOGIN7 negotiation)
	tdsMaxHandshakeMsg      = 1 << 20 // 1 MiB cap for pre-relay handshake messages (Pre-Login / LOGIN7 / login reply)
)

var fipsOnlyEnabled bool

func readTDSMessage(r io.Reader) (byte, []byte, error) {
	var ptype byte
	var out bytes.Buffer
	var hdr [8]byte
	for {
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			return 0, nil, err
		}
		totalLen := int(binary.BigEndian.Uint16(hdr[2:4]))
		if totalLen < 8 {
			return 0, nil, fmt.Errorf("invalid TDS packet length %d", totalLen)
		}
		if out.Len()+totalLen-8 > tdsMaxHandshakeMsg {
			return 0, nil, fmt.Errorf("TDS handshake message exceeds %d bytes", tdsMaxHandshakeMsg)
		}
		payload := make([]byte, totalLen-8)
		if _, err := io.ReadFull(r, payload); err != nil {
			return 0, nil, err
		}
		if out.Len() == 0 {
			ptype = hdr[0]
		}
		out.Write(payload)
		if hdr[1]&tdsStatusEOM != 0 {
			return ptype, out.Bytes(), nil
		}
	}
}

func writeTDSMessage(w io.Writer, ptype byte, payload []byte) error {
	for off, pktID := 0, byte(1); ; pktID++ {
		end := off + tdsMaxPacketChunk
		status := byte(0)
		if end >= len(payload) {
			end = len(payload)
			status = tdsStatusEOM
		}
		chunk := payload[off:end]
		frame := make([]byte, 8+len(chunk))
		frame[0], frame[1] = ptype, status
		binary.BigEndian.PutUint16(frame[2:4], uint16(len(frame)))
		frame[6] = pktID
		copy(frame[8:], chunk)
		if _, err := w.Write(frame); err != nil {
			return err
		}
		if status == tdsStatusEOM {
			return nil
		}
		off = end
	}
}

// tdsTLSConn wraps TLS handshake records in TDS 0x12 Pre-Login frames until handshakeDone is set.
type tdsTLSConn struct {
	net.Conn
	handshakeDone bool
	readBuf       bytes.Buffer
}

func (c *tdsTLSConn) Read(b []byte) (int, error) {
	if c.readBuf.Len() > 0 {
		return c.readBuf.Read(b)
	}
	if c.handshakeDone {
		return c.Conn.Read(b)
	}
	_, msg, err := readTDSMessage(c.Conn)
	if err != nil {
		return 0, err
	}
	c.readBuf.Write(msg)
	return c.readBuf.Read(b)
}

func (c *tdsTLSConn) Write(b []byte) (int, error) {
	if c.handshakeDone {
		return c.Conn.Write(b)
	}
	if err := writeTDSMessage(c.Conn, tdsPacketPrelogin, b); err != nil {
		return 0, err
	}
	return len(b), nil
}

// patchPreloginEncryption rewrites the ENCRYPTION (0x01) entry in the 5-byte
// MS-TDS Pre-Login option table (terminated by 0xFF) so both legs enforce TLS.
func patchPreloginEncryption(payload []byte, val byte) []byte {
	out := append([]byte(nil), payload...)
	for i := 0; i+5 <= len(out); i += 5 {
		tok := out[i]
		if tok == 0xFF {
			break
		}
		off := int(binary.BigEndian.Uint16(out[i+1 : i+3]))
		length := int(binary.BigEndian.Uint16(out[i+3 : i+5]))
		if tok == 0x01 && length == 1 && off < len(out) {
			out[off] = val
		}
	}
	return out
}

func decodeUTF16LE(b []byte) string {
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = binary.LittleEndian.Uint16(b[i*2 : i*2+2])
	}
	return string(utf16.Decode(u))
}

// MS-TDS LOGIN7 obfuscates passwords by XORing each byte with 0xA5 then swapping nibbles.
func decodeTDSPassword(b []byte) string {
	raw := make([]byte, len(b))
	for i, x := range b {
		v := x ^ 0xA5
		raw[i] = ((v & 0x0F) << 4) | ((v & 0xF0) >> 4)
	}
	return decodeUTF16LE(raw)
}

// buildTDSError synthesizes a SQL Server Error 18456 packet so Looker surfaces the failure reason cleanly.
func buildTDSError(msg string) []byte {
	msgU16, srvU16 := utf16.Encode([]rune(msg)), utf16.Encode([]rune("tds-proxy"))
	var buf bytes.Buffer
	buf.WriteByte(0xAA) // ERROR token
	_ = binary.Write(&buf, binary.LittleEndian, uint16(14+len(msgU16)*2+len(srvU16)*2))
	_ = binary.Write(&buf, binary.LittleEndian, uint32(18456))
	buf.Write([]byte{1, 14}) // State=1, Class=14
	_ = binary.Write(&buf, binary.LittleEndian, uint16(len(msgU16)))
	_ = binary.Write(&buf, binary.LittleEndian, msgU16)
	buf.WriteByte(byte(len(srvU16)))
	_ = binary.Write(&buf, binary.LittleEndian, srvU16)
	buf.WriteByte(0) // ProcName length
	_ = binary.Write(&buf, binary.LittleEndian, uint32(1))
	buf.WriteByte(0xFD) // DONE_ERROR
	_ = binary.Write(&buf, binary.LittleEndian, uint16(0x0002))
	_ = binary.Write(&buf, binary.LittleEndian, uint16(0))
	_ = binary.Write(&buf, binary.LittleEndian, uint64(0))
	return buf.Bytes()
}

func mintSPNEGOToken(cl *client.Client, spn string) ([]byte, error) {
	sc := spnego.SPNEGOClient(cl, spn)
	// ponytail: assumes single-leg Kerberos AP-REQ fits in one InitSecContext token; loop on 0xED for multi-round SSPI/NTLM.
	tok, err := sc.InitSecContext()
	if err != nil {
		return nil, fmt.Errorf("spnego InitSecContext failed: %w", err)
	}
	return tok.Marshal()
}

// rewriteLogin7ForSSPI flips the LOGIN7 packet from SQL auth to integrated SSPI.
// ponytail: leaves old SQL user/pass bytes inline as dead padding instead of compacting,
// which assumes total LOGIN7 + SPNEGO length fits in uint16 ibSSPI (<64 KB).
func rewriteLogin7ForSSPI(login7, spnegoTok []byte) ([]byte, error) {
	if len(login7) < 94 {
		return nil, fmt.Errorf("short LOGIN7 (%d bytes)", len(login7))
	}
	if len(login7) > 0xFFFF || len(spnegoTok) > 0xFFFF {
		return nil, fmt.Errorf("LOGIN7 (%d) or SPNEGO (%d) exceeds 16-bit TDS offset limit", len(login7), len(spnegoTok))
	}
	out := make([]byte, len(login7)+len(spnegoTok))
	copy(out, login7)
	out[25] |= 0x80                            // OptionFlags2: enable fIntSecurity
	binary.LittleEndian.PutUint64(out[40:48], 0) // Zero ibUserName/cchUserName/ibPassword/cchPassword
	binary.LittleEndian.PutUint16(out[78:80], uint16(len(login7)))
	binary.LittleEndian.PutUint16(out[80:82], uint16(len(spnegoTok)))
	binary.LittleEndian.PutUint32(out[90:94], 0) // Zero cbSSPILong so SQL Server uses 16-bit cbSSPI
	copy(out[len(login7):], spnegoTok)
	binary.LittleEndian.PutUint32(out[0:4], uint32(len(out))) // Update total LOGIN7 Length
	return out, nil
}

// stripLeadingSSPIToken removes SQL Server's 0xED SSPI completion token so SQL-auth clients
// (like Looker's mssql-jdbc, where auth state is null) do not throw NullPointerException.
func stripLeadingSSPIToken(payload []byte) ([]byte, bool) {
	if len(payload) < 3 || payload[0] != 0xED {
		return payload, false
	}
	end := 3 + int(binary.LittleEndian.Uint16(payload[1:3]))
	if end > len(payload) {
		return payload, false
	}
	return payload[end:], true
}

// loadBackendCertPool loads either PEM-encoded certificates or a raw DER-encoded Windows .cer export.
func loadBackendCertPool(raw []byte) (*x509.CertPool, error) {
	caPool := x509.NewCertPool()
	if caPool.AppendCertsFromPEM(raw) {
		return caPool, nil
	}
	cert, err := x509.ParseCertificate(raw)
	if err != nil {
		return nil, fmt.Errorf("parse backend DER/PEM cert: %w", err)
	}
	caPool.AddCert(cert)
	return caPool, nil
}

func handleConn(
	clientRaw net.Conn,
	backendAddr string,
	backendTLS *tls.Config,
	frontendTLS *tls.Config,
	cl *client.Client,
	spn string,
	proxyUser, proxyPass string,
) {
	defer clientRaw.Close()
	remote := clientRaw.RemoteAddr().String()
	// Bound the handshake phase to prevent slowloris / stalled-socket resource exhaustion.
	_ = clientRaw.SetDeadline(time.Now().Add(30 * time.Second))

	// 1. Pre-login from Looker
	ptype, clientPrelogin, err := readTDSMessage(clientRaw)
	if err != nil || ptype != tdsPacketPrelogin {
		log.Printf("[%s] prelogin read error (ptype=0x%02x): %v", remote, ptype, err)
		return
	}

	// 2. Dial SQL Server and relay Pre-login (force ENCRYPT_ON)
	sqlRaw, err := net.DialTimeout("tcp", backendAddr, 10*time.Second)
	if err != nil {
		log.Printf("[%s] dial backend %s error: %v", remote, backendAddr, err)
		return
	}
	defer sqlRaw.Close()
	_ = sqlRaw.SetDeadline(time.Now().Add(30 * time.Second))

	if err := writeTDSMessage(sqlRaw, tdsPacketPrelogin, patchPreloginEncryption(clientPrelogin, tdsEncryptOn)); err != nil {
		log.Printf("[%s] write backend prelogin error: %v", remote, err)
		return
	}
	ptype, sqlPreloginResp, err := readTDSMessage(sqlRaw)
	if err != nil || ptype != tdsPacketTabular {
		log.Printf("[%s] read backend prelogin resp error (ptype=0x%02x): %v", remote, ptype, err)
		return
	}
	if err := writeTDSMessage(clientRaw, tdsPacketTabular, patchPreloginEncryption(sqlPreloginResp, tdsEncryptOn)); err != nil {
		log.Printf("[%s] write client prelogin resp error: %v", remote, err)
		return
	}

	// 3. Complete backend TLS before frontend TLS so backend cert/TCP failures reject early.
	// Once each handshake finishes, TDS no longer wraps records and both legs speak raw TLS.
	sqlWrap := &tdsTLSConn{Conn: sqlRaw}
	sqlTLS := tls.Client(sqlWrap, backendTLS)
	if err := sqlTLS.Handshake(); err != nil {
		log.Printf("[%s] backend TLS handshake error: %v", remote, err)
		return
	}
	sqlWrap.handshakeDone = true

	clientWrap := &tdsTLSConn{Conn: clientRaw}
	clientTLS := tls.Server(clientWrap, frontendTLS)
	if err := clientTLS.Handshake(); err != nil {
		log.Printf("[%s] frontend TLS handshake error: %v", remote, err)
		return
	}
	clientWrap.handshakeDone = true

	// 4. Read LOGIN7 from Looker inside TLS
	ptype, login7, err := readTDSMessage(clientTLS)
	if err != nil || ptype != tdsPacketLogin7 {
		log.Printf("[%s] read LOGIN7 error (ptype=0x%02x): %v", remote, ptype, err)
		return
	}
	if len(login7) < 94 {
		log.Printf("[%s] short LOGIN7 (%d bytes)", remote, len(login7))
		return
	}

	ibUser := int(binary.LittleEndian.Uint16(login7[40:42]))
	cchUser := int(binary.LittleEndian.Uint16(login7[42:44]))
	ibPass := int(binary.LittleEndian.Uint16(login7[44:46]))
	cchPass := int(binary.LittleEndian.Uint16(login7[46:48]))

	var gotUser, gotPass string
	if ibUser+cchUser*2 <= len(login7) {
		gotUser = decodeUTF16LE(login7[ibUser : ibUser+cchUser*2])
	}
	if ibPass+cchPass*2 <= len(login7) {
		gotPass = decodeTDSPassword(login7[ibPass : ibPass+cchPass*2])
	}

	userHash := sha256.Sum256([]byte(gotUser))
	expectedUserHash := sha256.Sum256([]byte(proxyUser))
	passHash := sha256.Sum256([]byte(gotPass))
	expectedPassHash := sha256.Sum256([]byte(proxyPass))

	// ponytail: single static proxy credential comparison; replace with hashed credential store for multi-tenant deployments.
	if (subtle.ConstantTimeCompare(userHash[:], expectedUserHash[:]) &
		subtle.ConstantTimeCompare(passHash[:], expectedPassHash[:])) != 1 {
		log.Printf("[%s] rejected login for user=%q", remote, gotUser)
		_ = writeTDSMessage(clientTLS, tdsPacketTabular, buildTDSError("Proxy authentication failed"))
		return
	}

	spnegoTok, err := mintSPNEGOToken(cl, spn)
	if err != nil {
		log.Printf("[%s] kerberos/SPNEGO error: %v", remote, err)
		_ = writeTDSMessage(clientTLS, tdsPacketTabular, buildTDSError("Kerberos proxy auth failed: "+err.Error()))
		return
	}

	rewritten, err := rewriteLogin7ForSSPI(login7, spnegoTok)
	if err != nil {
		log.Printf("[%s] rewrite LOGIN7 error: %v", remote, err)
		_ = writeTDSMessage(clientTLS, tdsPacketTabular, buildTDSError("Kerberos proxy LOGIN7 error: "+err.Error()))
		return
	}
	if err := writeTDSMessage(sqlTLS, tdsPacketLogin7, rewritten); err != nil {
		log.Printf("[%s] write backend LOGIN7 error: %v", remote, err)
		return
	}

	log.Printf("[%s] authenticated user=%q -> Kerberos %s@%s SPN=%s (spnego=%d bytes)",
		remote, gotUser, cl.Credentials.UserName(), cl.Credentials.Domain(), spn, len(spnegoTok))

	// Consume backend 0xED SSPI accept-completed token; Looker opened a SQL-auth session (auth == null).
	for {
		respPtype, respPayload, err := readTDSMessage(sqlTLS)
		if err != nil {
			log.Printf("[%s] backend login resp read error: %v", remote, err)
			return
		}
		if respPtype == tdsPacketTabular {
			if rest, stripped := stripLeadingSSPIToken(respPayload); stripped {
				if len(rest) == 0 {
					continue
				}
				respPayload = rest
			}
		}
		if err := writeTDSMessage(clientTLS, respPtype, respPayload); err != nil {
			log.Printf("[%s] write login resp to client error: %v", remote, err)
			return
		}
		break
	}

	// Clear handshake deadlines before entering the bidirectional relay so long-running queries stay open.
	_ = clientRaw.SetDeadline(time.Time{})
	_ = sqlRaw.SetDeadline(time.Time{})

	// 5. Bidirectional encrypted TDS relay.
	// No read/write idle timeouts are set: once LOGINACK completes, pooled sockets stay
	// open across multi-minute/60-min queries and stream via 32 KiB io.Copy chunks without
	// buffering result payloads in RAM. Go's net.Listen/net.Dial enable 15s TCP keepalives
	// by default, though intermediate firewalls/LBs must also permit long-lived flows.
	done := make(chan error, 2)
	go func() { _, e := io.Copy(sqlTLS, clientTLS); done <- e }()
	go func() { _, e := io.Copy(clientTLS, sqlTLS); done <- e }()
	if e := <-done; e != nil && e != io.EOF {
		log.Printf("[%s] relay error: %v", remote, e)
	}
}

func main() {
	listenAddr := flag.String("listen", "0.0.0.0:1433", "Listen address")
	backendAddr := flag.String("backend", "sql01.lab.internal:1433", "Target SQL Server host:port")
	backendSNI := flag.String("backend-sni", "sql01.lab.internal", "Backend TLS ServerName")
	certFile := flag.String("cert", "/opt/tds-proxy/certs/proxy01.crt", "Frontend TLS cert")
	keyFile := flag.String("key", "/opt/tds-proxy/certs/proxy01.key", "Frontend TLS key")
	backendCA := flag.String("backend-ca", "/opt/tds-proxy/certs/sql01.cer", "Backend SQL Server cert (DER or PEM)")
	keytabPath := flag.String("keytab", "/opt/tds-proxy/looker.keytab", "Kerberos keytab")
	krbConfPath := flag.String("krb5conf", "/etc/krb5.conf", "krb5.conf path")
	krbUser := flag.String("krb-user", "svc_looker", "Kerberos principal user")
	krbRealm := flag.String("krb-realm", "LAB.INTERNAL", "Kerberos realm")
	spn := flag.String("spn", "MSSQLSvc/sql01.lab.internal:1433", "Target SQL Server SPN")
	proxyUser := flag.String("proxy-user", "looker_proxy", "Expected SQL login username from Looker")
	proxyPass := flag.String("proxy-pass", "", "Expected SQL login password from Looker (or set TDS_PROXY_PASS env var)")
	flag.Parse()

	pass := *proxyPass
	if pass == "" {
		pass = os.Getenv("TDS_PROXY_PASS")
	}
	if *proxyUser == "" || pass == "" {
		log.Fatal("proxy credentials required: set -proxy-user and -proxy-pass (or TDS_PROXY_PASS)")
	}

	feCert, err := tls.LoadX509KeyPair(*certFile, *keyFile)
	if err != nil {
		log.Fatalf("load frontend cert: %v", err)
	}
	frontendTLS := &tls.Config{
		Certificates: []tls.Certificate{feCert},
		MinVersion:   tls.VersionTLS12,
		// Looker Conscrypt FIPS + mssql-jdbc hangs on TLS 1.3 inside TDS 0x12 framing.
		MaxVersion: tls.VersionTLS12,
		// Keep large TDS writes (>1 KB LOGIN7) in single TLS records so SQL Server does not RST.
		DynamicRecordSizingDisabled: true,
		// Restrict to FIPS-approved AES-GCM suites compatible with Looker Conscrypt (RSA or ECDSA certs).
		CipherSuites: []uint16{
			tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
			tls.TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256,
		},
	}

	caRaw, err := os.ReadFile(*backendCA)
	if err != nil {
		log.Fatalf("read backend CA %s: %v", *backendCA, err)
	}
	caPool, err := loadBackendCertPool(caRaw)
	if err != nil {
		log.Fatalf("load backend CA %s: %v", *backendCA, err)
	}
	backendTLS := &tls.Config{
		RootCAs:                     caPool,
		ServerName:                  *backendSNI,
		MinVersion:                  tls.VersionTLS12,
		DynamicRecordSizingDisabled: true, // Prevents splitting LOGIN7 (>1 KB) across TLS records (causes SQL 2022 RST).
	}

	krbCfg, err := config.Load(*krbConfPath)
	if err != nil {
		log.Fatalf("load krb5.conf: %v", err)
	}
	kt, err := keytab.Load(*keytabPath)
	if err != nil {
		log.Fatalf("load keytab: %v", err)
	}
	// PA-FX-FAST is disabled for compatibility with keytab auth against AD KDCs without armor.
	// Share one client across connections so gokrb5 reuses and auto-renews TGT/service tickets.
	cl := client.NewWithKeytab(*krbUser, *krbRealm, kt, krbCfg, client.DisablePAFXFAST(true))
	if err := cl.Login(); err != nil {
		log.Fatalf("kerberos login failed: %v", err)
	}
	defer cl.Destroy()

	// Go's net.Listen enables 15s TCP keepalives; under heavy pool concurrency
	// (e.g., Looker max_connections=75 -> 150+ FDs per pool), raise systemd LimitNOFILE.
	ln, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		log.Fatalf("listen %s: %v", *listenAddr, err)
	}
	fipsMode := "standard"
	if fipsOnlyEnabled {
		fipsMode = "boringcrypto"
	} else {
		log.Printf("WARNING: built without GOEXPERIMENT=boringcrypto (crypto/tls/fipsonly NOT active); rebuild with GOEXPERIMENT=boringcrypto CGO_ENABLED=1 for FIPS deployments")
	}
	log.Printf("tds-proxy listening on %s -> %s (SPN=%s, Krb=%s@%s, fips-tls=%s)",
		*listenAddr, *backendAddr, *spn, *krbUser, *krbRealm, fipsMode)

	for {
		c, err := ln.Accept()
		if err != nil {
			log.Printf("accept error: %v", err)
			continue
		}
		go handleConn(c, *backendAddr, backendTLS, frontendTLS, cl, *spn, *proxyUser, pass)
	}
}
