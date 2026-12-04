package main

import (
	"bytes"
	"crypto/rand"
	"crypto/rsa"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"testing"
	"time"
	"unicode/utf16"
)

func encodeTDSPasswordForTest(s string) []byte {
	u := utf16.Encode([]rune(s))
	out := make([]byte, len(u)*2)
	for i, v := range u {
		binary.LittleEndian.PutUint16(out[i*2:i*2+2], v)
	}
	for i, b := range out {
		swapped := ((b & 0x0F) << 4) | ((b & 0xF0) >> 4)
		out[i] = swapped ^ 0xA5
	}
	return out
}

func generateTestCert(t *testing.T, dnsName string) (tls.Certificate, []byte) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("generate rsa key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: dnsName},
		DNSNames:              []string{dnsName},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageKeyEncipherment | x509.KeyUsageDigitalSignature,
		ExtKeyUsage:           []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("create test cert: %v", err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, der
}

func TestTDSMessageFraming(t *testing.T) {
	small := []byte("hello-tds")
	var buf bytes.Buffer
	if err := writeTDSMessage(&buf, tdsPacketLogin7, small); err != nil {
		t.Fatalf("write small message: %v", err)
	}
	ptype, got, err := readTDSMessage(&buf)
	if err != nil {
		t.Fatalf("read small message: %v", err)
	}
	if ptype != tdsPacketLogin7 || !bytes.Equal(got, small) {
		t.Fatalf("small roundtrip mismatch: ptype=0x%02x got=%q", ptype, got)
	}

	large := bytes.Repeat([]byte{0x5A}, 9500)
	buf.Reset()
	if err := writeTDSMessage(&buf, tdsPacketPrelogin, large); err != nil {
		t.Fatalf("write large message: %v", err)
	}
	ptype, got, err = readTDSMessage(&buf)
	if err != nil {
		t.Fatalf("read large message: %v", err)
	}
	if ptype != tdsPacketPrelogin || !bytes.Equal(got, large) {
		t.Fatalf("large roundtrip mismatch: ptype=0x%02x len=%d", ptype, len(got))
	}

	badLen := []byte{tdsPacketPrelogin, tdsStatusEOM, 0, 7, 0, 0, 1, 0}
	if _, _, err := readTDSMessage(bytes.NewReader(badLen)); err == nil {
		t.Fatal("expected error for TDS packet length < 8")
	}

	var oversized bytes.Buffer
	chunk := make([]byte, 8+65000)
	chunk[0] = tdsPacketLogin7
	binary.BigEndian.PutUint16(chunk[2:4], uint16(len(chunk)))
	for i := 0; i < 17; i++ {
		oversized.Write(chunk)
	}
	if _, _, err := readTDSMessage(&oversized); err == nil {
		t.Fatal("expected error for oversized TDS handshake message")
	}
}

func TestPatchPreloginEncryption(t *testing.T) {
	// Option table: VERSION (0x00, off=11, len=6), ENCRYPTION (0x01, off=17, len=1), TERMINATOR (0xFF)
	orig := []byte{
		0x00, 0x00, 11, 0x00, 6,
		0x01, 0x00, 17, 0x00, 1,
		0xFF,
		16, 0, 3, 232, 0, 0,
		0x00,
	}
	patched := patchPreloginEncryption(orig, tdsEncryptOn)
	if patched[17] != tdsEncryptOn {
		t.Fatalf("expected patched encryption byte 0x%02x, got 0x%02x", tdsEncryptOn, patched[17])
	}
	if orig[17] != 0x00 {
		t.Fatalf("expected original slice to remain 0x00, got 0x%02x", orig[17])
	}
	if !bytes.Equal(patched[11:17], orig[11:17]) {
		t.Fatalf("expected version bytes preserved")
	}
}

func TestDecodeTDSPassword(t *testing.T) {
	for _, want := range []string{"P@ssw0rd!#2026", "café-π", ""} {
		got := decodeTDSPassword(encodeTDSPasswordForTest(want))
		if got != want {
			t.Fatalf("decodeTDSPassword(%q) = %q", want, got)
		}
	}
}

func TestRewriteLogin7ForSSPI(t *testing.T) {
	login7 := make([]byte, 120)
	binary.LittleEndian.PutUint32(login7[0:4], uint32(len(login7)))
	binary.LittleEndian.PutUint64(login7[40:48], 0x0102030405060708)
	binary.LittleEndian.PutUint32(login7[90:94], 999)
	spnego := []byte{0x60, 0x82, 0x01, 0x00, 0xAA, 0xBB}

	out, err := rewriteLogin7ForSSPI(login7, spnego)
	if err != nil {
		t.Fatalf("rewriteLogin7ForSSPI error: %v", err)
	}
	if out[25]&0x80 == 0 {
		t.Fatalf("expected fIntSecurity bit set in OptionFlags2")
	}
	if binary.LittleEndian.Uint64(out[40:48]) != 0 {
		t.Fatalf("expected SQL username/password offsets zeroed")
	}
	if got := binary.LittleEndian.Uint16(out[78:80]); got != 120 {
		t.Fatalf("expected ibSSPI=120, got %d", got)
	}
	if got := binary.LittleEndian.Uint16(out[80:82]); int(got) != len(spnego) {
		t.Fatalf("expected cbSSPI=%d, got %d", len(spnego), got)
	}
	if got := binary.LittleEndian.Uint32(out[90:94]); got != 0 {
		t.Fatalf("expected cbSSPILong=0, got %d", got)
	}
	if got := binary.LittleEndian.Uint32(out[0:4]); int(got) != len(login7)+len(spnego) {
		t.Fatalf("expected total length=%d, got %d", len(login7)+len(spnego), got)
	}
	if !bytes.Equal(out[120:], spnego) {
		t.Fatalf("expected trailing SPNEGO bytes preserved")
	}
	if _, err := rewriteLogin7ForSSPI(make([]byte, 93), spnego); err == nil {
		t.Fatal("expected error for short LOGIN7")
	}
	if _, err := rewriteLogin7ForSSPI(make([]byte, 0x10000), spnego); err == nil {
		t.Fatal("expected error for oversized LOGIN7")
	}
}

func TestStripLeadingSSPIToken(t *testing.T) {
	standalone := []byte{0xED, 0x04, 0x00, 0xAA, 0xBB, 0xCC, 0xDD}
	rest, ok := stripLeadingSSPIToken(standalone)
	if !ok || len(rest) != 0 {
		t.Fatalf("standalone 0xED: got rest=%v ok=%v", rest, ok)
	}

	trailing := []byte{0xAD, 0x03, 0x00, 0x04}
	bundled := append([]byte{0xED, 0x02, 0x00, 0x01, 0x02}, trailing...)
	rest, ok = stripLeadingSSPIToken(bundled)
	if !ok || !bytes.Equal(rest, trailing) {
		t.Fatalf("bundled 0xED: got rest=%x ok=%v", rest, ok)
	}

	nonSSPI := []byte{0xAD, 0x05, 0x00, 0x01}
	rest, ok = stripLeadingSSPIToken(nonSSPI)
	if ok || !bytes.Equal(rest, nonSSPI) {
		t.Fatalf("non-SSPI: got rest=%x ok=%v", rest, ok)
	}

	truncated := []byte{0xED, 0x10, 0x00, 0x01}
	rest, ok = stripLeadingSSPIToken(truncated)
	if ok || !bytes.Equal(rest, truncated) {
		t.Fatalf("truncated 0xED: got rest=%x ok=%v", rest, ok)
	}
}

func TestLoadBackendCertPool(t *testing.T) {
	_, der := generateTestCert(t, "sql01.lab.internal")

	derPool, err := loadBackendCertPool(der)
	if err != nil {
		t.Fatalf("load DER cert: %v", err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse generated cert: %v", err)
	}
	if _, err := cert.Verify(x509.VerifyOptions{Roots: derPool, DNSName: "sql01.lab.internal"}); err != nil {
		t.Fatalf("verify against DER pool: %v", err)
	}

	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	pemPool, err := loadBackendCertPool(pemBytes)
	if err != nil {
		t.Fatalf("load PEM cert: %v", err)
	}
	if _, err := cert.Verify(x509.VerifyOptions{Roots: pemPool, DNSName: "sql01.lab.internal"}); err != nil {
		t.Fatalf("verify against PEM pool: %v", err)
	}

	if _, err := loadBackendCertPool([]byte("not-a-cert")); err == nil {
		t.Fatal("expected error for invalid cert bytes")
	}
}

func TestTDSTLSConnHandshake(t *testing.T) {
	t.Logf("fipsOnlyEnabled=%v", fipsOnlyEnabled)

	tlsCert, der := generateTestCert(t, "proxy01.lab.internal")
	roots, err := loadBackendCertPool(der)
	if err != nil {
		t.Fatalf("load test roots: %v", err)
	}

	frontendTLS := &tls.Config{
		Certificates:                []tls.Certificate{tlsCert},
		MinVersion:                  tls.VersionTLS12,
		MaxVersion:                  tls.VersionTLS12,
		DynamicRecordSizingDisabled: true,
		CipherSuites: []uint16{
			tls.TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384,
			tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256,
		},
	}
	clientTLS := &tls.Config{
		RootCAs:                     roots,
		ServerName:                  "proxy01.lab.internal",
		MinVersion:                  tls.VersionTLS12,
		MaxVersion:                  tls.VersionTLS12,
		DynamicRecordSizingDisabled: true,
	}

	srvRaw, cliRaw := net.Pipe()
	defer srvRaw.Close()
	defer cliRaw.Close()

	wantLogin7 := bytes.Repeat([]byte{0x42}, 2048)
	srvErr := make(chan error, 1)
	go func() {
		srvWrap := &tdsTLSConn{Conn: srvRaw}
		srvConn := tls.Server(srvWrap, frontendTLS)
		if err := srvConn.Handshake(); err != nil {
			srvErr <- err
			return
		}
		srvWrap.handshakeDone = true

		ptype, got, err := readTDSMessage(srvConn)
		if err != nil {
			srvErr <- err
			return
		}
		if ptype != tdsPacketLogin7 || !bytes.Equal(got, wantLogin7) {
			srvErr <- errors.New("post-handshake LOGIN7 payload mismatch")
			return
		}
		srvErr <- nil
	}()

	cliWrap := &tdsTLSConn{Conn: cliRaw}
	cliConn := tls.Client(cliWrap, clientTLS)
	if err := cliConn.Handshake(); err != nil {
		t.Fatalf("client TLS handshake failed: %v", err)
	}
	cliWrap.handshakeDone = true

	if err := writeTDSMessage(cliConn, tdsPacketLogin7, wantLogin7); err != nil {
		t.Fatalf("client write post-handshake LOGIN7 failed: %v", err)
	}
	if err := <-srvErr; err != nil {
		t.Fatalf("server TLS/TDS check failed: %v", err)
	}
}
