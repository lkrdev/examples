# Looker (`--fips`) + MSSQL Kerberos TDS Auth Proxy

A self-contained Go TDS-to-Kerberos authentication proxy ([main.go](main.go) + [fips_boringcrypto.go](fips_boringcrypto.go)) that lets **customer-hosted Looker in `--fips` mode** connect to **Microsoft SQL Server using Kerberos authentication**, with TLS on both legs.

> **Support & validation note:** Looker's official `--fips` documentation lists Microsoft SQL Server as unsupported under FIPS mode. This proxy pattern was validated end-to-end against customer-hosted Looker `26.22.10` (`--fips` on OpenJDK 21) and Microsoft SQL Server 2022 (`16.0.1000.6`).

---

## Why This Proxy Is Needed

Without `--fips`, customer-hosted Looker can authenticate directly to SQL Server via Kerberos using MIT Kerberos (`krb5.conf` / keytab), JAAS (`Krb5LoginModule`), and `;integratedSecurity=true;authenticationScheme=JavaKerberos`.

With **`--fips` enabled**:

- **Looker's FIPS JVM blocks `SunJGSS` Kerberos:** `--fips` locks Looker's JVM cryptographic providers down to Conscrypt FIPS, which blocks Java's `SunJGSS` (`Krb5LoginModule`) provider required by `mssql-jdbc`.
- **Direct SQL Login + SSL still works, Kerberos cannot:** Under `--fips`, `mssql-jdbc` completes its Conscrypt TLS handshake when using SQL username/password authentication, but SQL Server instances requiring **Windows / Kerberos authentication** cannot obtain Kerberos tickets from inside Looker's FIPS JVM.
- **How `tds-proxy` bridges the gap:** `tds-proxy` moves Kerberos (`looker.keytab` + SPNEGO) completely off the Looker host. Looker connects to `tds-proxy` over standard **SQL Login + FIPS TLS 1.2 (`Verify SSL`)**, and `tds-proxy` mints a Kerberos service ticket via an AD KDC, rewrites the TDS `LOGIN7` packet for integrated authentication, opens verified TLS to SQL Server, and relays the encrypted session bidirectionally.

---

## Architecture & Protocol Flow

```mermaid
flowchart LR
    U[Browser / API] -- "HTTPS :443<br/>(External FIPS TLS)" --> N[NGINX / LB]
    N -- "HTTP 127.0.0.1:9999" --> L["Looker (--fips)<br/>mssql-jdbc (SQL Auth + SSL)"]
    L -- "TDS over FIPS TLS 1.2<br/>(proxy SQL user/pass)" --> P["tds-proxy (:1433)<br/>Go BoringCrypto + gokrb5"]
    P -- "AS-REQ / TGS-REQ<br/>keytab (AES256-SHA1)" --> D["AD DS / KDC<br/>(e.g. LAB.INTERNAL)"]
    P -- "TDS over TLS 1.2+<br/>rewritten LOGIN7 + SPNEGO" --> S["SQL Server 2022 (:1433)<br/>auth_scheme=KERBEROS"]
```

```mermaid
sequenceDiagram
    autonumber
    participant L as Looker (--fips)<br/>mssql-jdbc (SQL Login + SSL)
    participant P as tds-proxy (Go)<br/>proxy01:1433
    participant K as AD KDC<br/>dc01
    participant S as SQL Server 2022<br/>sql01:1433

    L->>P: TDS Prelogin (0x12)
    P->>S: TDS Prelogin (patch ENCRYPTION=0x01)
    S-->>P: Prelogin Response (0x04, ENCRYPTION=0x01)
    P-->>L: Prelogin Response (0x04, ENCRYPTION=0x01)

    Note over P,S: Backend TLS 1.2+ inside TDS 0x12 frames<br/>(DynamicRecordSizingDisabled: true)
    S<<-->>P: TLS Handshake
    Note over L,P: Frontend FIPS TLS 1.2 inside TDS 0x12 frames<br/>(MaxVersion: TLS 1.2, AES-GCM RSA only)
    L<<-->>P: TLS Handshake

    L->>P: LOGIN7 (0x10) with SQL user/pass
    P->>P: Constant-time verify proxyUser / proxyPass

    P->>K: AS-REQ / TGS-REQ (keytab, MSSQLSvc/sql01.lab.internal:1433)
    K-->>P: Kerberos Service Ticket -> SPNEGO token

    P->>P: rewriteLogin7ForSSPI: set fIntSecurity (0x80),<br/>zero SQL creds, attach SPNEGO payload
    P->>S: Rewritten LOGIN7 (0x10)

    S-->>P: Tabular (0x04) containing 0xED SSPI token
    Note over P: Strip 0xED so mssql-jdbc does not<br/>throw NullPointerException (this.auth is null)
    S-->>P: Tabular (0x04) LOGINACK / ENVCHANGE / DONE
    P-->>L: Forward LOGINACK / ENVCHANGE / DONE

    L<<-->>S: Bidirectional encrypted TDS relay (io.Copy, no idle timeout)
```

---

## FIPS Boundaries (Hop-by-Hop)

| Hop / Layer | Mechanism | Production FIPS Note |
| --- | --- | --- |
| **1. Looker host** | Looker started with `--fips` (`--ssl-provided-externally-by=<external_fqdn>:443`) on OpenJDK 21 with host OS-level FIPS **disabled** (so the OS does not force `SunPKCS11`/NSS and crash Looker). Looker enforces Conscrypt FIPS for outgoing database, OAuth, and delivery connections. | Looker's embedded Puma server cannot terminate TLS under Conscrypt; place Looker behind NGINX or a load balancer compiled with a **FIPS-validated OpenSSL module** for inbound HTTPS `:443`. |
| **2. Looker → `tds-proxy`** | Looker connects with SQL Login + `SSL` + `Verify SSL` (proxy cert or internal CA imported into `$JAVA_HOME/lib/security/cacerts`). Built on Linux with `GOEXPERIMENT=boringcrypto CGO_ENABLED=1`, [fips_boringcrypto.go](fips_boringcrypto.go) imports `_ "crypto/tls/fipsonly"` and pins frontend TLS to **TLS 1.2** with AES-GCM RSA suites (`TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384`, `TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256`). | BoringCrypto + `fipsonly` actively enforces FIPS TLS algorithms on both TLS legs. |
| **3. `tds-proxy` → AD KDC** | Zero Kerberos configuration (`krb5.conf` / `jaas.conf`) exists on the Looker host. `tds-proxy` authenticates to the KDC using an `AES256-SHA1` keytab via `gokrb5/v8` outside Looker's FIPS JVM. | Isolates non-JVM Kerberos/SPNEGO processing on the proxy host; rotate keytabs on your normal AD service-account schedule. |
| **4. `tds-proxy` → SQL Server** | `tds-proxy` validates SQL Server's TLS certificate against `-backend-ca` and `-backend-sni`, then authenticates the rewritten `LOGIN7` over TLS 1.2+ with SPNEGO (`encrypt_option = TRUE`, `auth_scheme = KERBEROS`). | Use your enterprise PKI / AD CS CA certificate for `-backend-ca` in production rather than a self-signed leaf certificate. |

---

## Critical TDS & TLS Compatibility Notes

1. **Frontend TLS ceiling pinned to `TLS 1.2` (`MaxVersion: tls.VersionTLS12`):** Over classic TDS Prelogin (`0x12`), SQL Server 2022 itself refuses TLS 1.3 and negotiates TLS 1.2 (SQL Server 2022 only negotiates TLS 1.3 under TDS 8.0 strict mode). Without `MaxVersion: tls.VersionTLS12`, Go's TLS server defaults to TLS 1.3, which causes Looker's Conscrypt + `mssql-jdbc` client to hang inside TDS `0x12` framing until timeout.
2. **Dynamic TLS record sizing disabled (`DynamicRecordSizingDisabled: true`):** Go's adaptive record sizing splits large writes (`LOGIN7` packets larger than 1 KB) across multiple TLS records, causing SQL Server 2022 to reset the TCP connection (`RST`). Setting `DynamicRecordSizingDisabled: true` on both `frontendTLS` and `backendTLS` keeps the handshake/login write intact.
3. **Stripping backend `0xED` (`SSPI`) tokens (`stripLeadingSSPIToken`):** SQL Server returns an `0xED` SSPI completion token before `LOGINACK`. Because Looker initiated a SQL-auth connection (`this.auth == null`), `mssql-jdbc` throws a `NullPointerException` if it receives `0xED`. The proxy swallows standalone `0xED` messages and strips leading `0xED` tokens from bundled responses.
4. **Accepting DER or PEM backend certificates (`loadBackendCertPool`):** Windows SQL Server certificate exports (`.cer`) are commonly raw DER rather than PEM; `tds-proxy` tries `AppendCertsFromPEM` and falls back to `x509.ParseCertificate`.

---

## Prerequisites

### 1. Active Directory & SQL Server

Run on your domain controller / SQL Server administration host (PowerShell / elevated prompt):

```powershell
# Register the SQL Server service SPN on the SQL Server service account
setspn -S "MSSQLSvc/<sql_fqdn>:1433" "<DOMAIN>\<svc_sql>"

# Export an AES256-SHA1 keytab for the Looker service principal
ktpass /princ "<svc_looker>@<REALM>" /mapuser "<DOMAIN>\<svc_looker>" /pass "<STRONG_PASSWORD>" /crypto AES256-SHA1 /ptype KRB5_NT_PRINCIPAL /out "looker.keytab"
```

On SQL Server, create the Windows login for the service principal and grant access to the target database:

```sql
CREATE LOGIN [<DOMAIN>\<svc_looker>] FROM WINDOWS;
USE [<target_database>];
CREATE USER [<DOMAIN>\<svc_looker>] FOR LOGIN [<DOMAIN>\<svc_looker>];
-- Grant least-privilege read/execute roles needed by Looker (e.g. db_datareader).
```

Export SQL Server's TLS certificate (`sql01.cer`) or obtain your internal root/intermediate CA certificate for `-backend-ca`.

### 2. Proxy Host

- Install MIT Kerberos (`krb5-user` on Ubuntu/Debian) and configure `/etc/krb5.conf` so the proxy host can resolve and reach your AD KDC (`dc01`):

```ini
[libdefaults]
  default_realm = LAB.INTERNAL
  dns_lookup_realm = false
  dns_lookup_kdc = true

[realms]
  LAB.INTERNAL = {
    kdc = dc01.lab.internal
    admin_server = dc01.lab.internal
  }

[domain_realm]
  .lab.internal = LAB.INTERNAL
  lab.internal = LAB.INTERNAL
```

- Place the Kerberos keytab at `/opt/tds-proxy/looker.keytab` (`chmod 600`).
- Provision an RSA-2048 TLS certificate/key pair for the proxy frontend (`/opt/tds-proxy/certs/proxy01.crt` and `proxy01.key` with `chmod 600` on the key), ensuring SANs match the hostname/IP Looker connects to (`proxy01.lab.internal`).
- Place SQL Server's certificate or enterprise CA cert at `/opt/tds-proxy/certs/sql01.cer`.
- Ensure Go `1.22+` and `gcc` are installed (`gcc` is required for `CGO_ENABLED=1` BoringCrypto builds on Linux `amd64`/`arm64`).

### 3. Looker Host

- Keep `krb5.conf` and `jaas.conf` **absent** from Looker.
- Import the proxy certificate (or internal CA certificate) into Looker's Java truststore so `Verify SSL` succeeds:

```bash
sudo keytool -importcert -noprompt -trustcacerts \
  -alias tds-proxy \
  -file /path/to/proxy01.crt \
  -keystore "$JAVA_HOME/lib/security/cacerts" \
  -storepass changeit
sudo systemctl restart looker.service
```

---

## Build, Test & Verify BoringCrypto

### Production / Linux FIPS Build (BoringCrypto Enforced)

Compile on Linux with `GOEXPERIMENT=boringcrypto CGO_ENABLED=1`. This includes [fips_boringcrypto.go](fips_boringcrypto.go), which activates `_ "crypto/tls/fipsonly"`:

```bash
GOEXPERIMENT=boringcrypto CGO_ENABLED=1 go vet ./...
GOEXPERIMENT=boringcrypto CGO_ENABLED=1 go test -v ./...
GOEXPERIMENT=boringcrypto CGO_ENABLED=1 go build -o tds-proxy .
```

Verify BoringCrypto is compiled into the binary:

```bash
go version -m ./tds-proxy | grep -E 'go1|GOEXPERIMENT'
go tool nm ./tds-proxy | grep -i goboringcrypto | head -n 5
```

Expected output confirms `GOEXPERIMENT=boringcrypto` and `_goboringcrypto_*` symbols, and startup logs print `fips-tls=boringcrypto`.

### Local Non-FIPS Development Build (macOS / Laptop)

Because `crypto/tls/fipsonly` only builds under `GOEXPERIMENT=boringcrypto` (Linux `amd64`/`arm64`), [fips_boringcrypto.go](fips_boringcrypto.go) is guarded with `//go:build boringcrypto`. Standard builds still compile and run all unit tests locally, while logging a clear startup warning (`fips-tls=standard`) so non-FIPS builds cannot be mistaken for BoringCrypto deployments:

```bash
go vet ./...
go test -v -race ./...
go build -o tds-proxy .
```

---

## Flags & systemd Deployment

### CLI Flags & Environment Variables

| Flag | Default | Purpose |
| --- | --- | --- |
| `-listen` | `0.0.0.0:1433` | Proxy TCP listen address |
| `-backend` | `sql01.lab.internal:1433` | Target SQL Server `host:port` |
| `-backend-sni` | `sql01.lab.internal` | TLS `ServerName` expected by SQL Server |
| `-cert`, `-key` | `/opt/tds-proxy/certs/proxy01.{crt,key}` | Frontend TLS certificate and private key |
| `-backend-ca` | `/opt/tds-proxy/certs/sql01.cer` | Backend SQL Server or CA certificate (PEM or DER) |
| `-keytab` | `/opt/tds-proxy/looker.keytab` | Kerberos keytab used for SPNEGO tickets |
| `-krb5conf` | `/etc/krb5.conf` | MIT Kerberos configuration path |
| `-krb-user` | `svc_looker` | Kerberos principal username |
| `-krb-realm` | `LAB.INTERNAL` | Kerberos realm |
| `-spn` | `MSSQLSvc/sql01.lab.internal:1433` | Target SQL Server SPN |
| `-proxy-user` | `looker_proxy` | Expected SQL login username from Looker |
| `-proxy-pass` | `""` (required via flag or `TDS_PROXY_PASS`) | Expected SQL login password from Looker |

> **Credential safety:** `tds-proxy` refuses to start unless both `-proxy-user` and `-proxy-pass` (or `TDS_PROXY_PASS`) are non-empty. Prefer passing `TDS_PROXY_PASS` via a root-owned `EnvironmentFile` (`0600`) rather than exposing the password on the process command line.

### Installing `tds-proxy.service`

```bash
sudo install -d -m 0755 /opt/tds-proxy/certs
sudo install -m 0755 tds-proxy /opt/tds-proxy/tds-proxy

# Store the proxy shared secret outside CLI args
sudo install -m 0600 /dev/null /etc/tds-proxy.env
printf 'TDS_PROXY_PASS=%s\n' '<STRONG_PROXY_PASSWORD>' | sudo tee /etc/tds-proxy.env >/dev/null

# Edit flags inside tds-proxy.service for your realm, SPN, and hostnames first
sudo cp tds-proxy.service /etc/systemd/system/tds-proxy.service
sudo systemctl daemon-reload
sudo systemctl enable --now tds-proxy
sudo journalctl -u tds-proxy -f
```

---

## Looker Connection Setup & Verification

1. In Looker (`Admin > Database > Connections`), create a **Microsoft SQL Server** connection pointing at the proxy:
   - **Host / Port:** `proxy01.lab.internal` / `1433`
   - **Database:** `<target_database>`
   - **Username / Password:** `looker_proxy` and the configured `TDS_PROXY_PASS`
   - **SSL:** Enabled
   - **Verify SSL:** Enabled (requires proxy cert/CA in Looker's `cacerts`)
2. Run a verification query in **Looker SQL Runner** over that connection:

   ```sql
   SELECT s.login_name, c.auth_scheme, c.encrypt_option
   FROM sys.dm_exec_connections c
   JOIN sys.dm_exec_sessions s ON c.session_id = s.session_id
   WHERE s.session_id = @@SPID;
   ```

   Expected output: `login_name = LAB\svc_looker`, `auth_scheme = KERBEROS`, `encrypt_option = TRUE`.
3. Confirm proxy logs via `journalctl -u tds-proxy`:

   ```text
   tds-proxy listening on 0.0.0.0:1433 -> sql01.lab.internal:1433 (SPN=MSSQLSvc/sql01.lab.internal:1433, Krb=svc_looker@LAB.INTERNAL, fips-tls=boringcrypto)
   [10.10.0.12:41822] authenticated user="looker_proxy" -> Kerberos svc_looker@LAB.INTERNAL SPN=MSSQLSvc/sql01.lab.internal:1433 (spnego=1423 bytes)
   ```

---

## Operational & Production Hardening Notes

- **Long-running queries & streaming:** `tds-proxy` sets no read/write idle timeouts after login, enables Go's default 15s TCP keepalives, and relays bidirectionally via 32 KiB `io.Copy` buffers without buffering result sets in RAM. Set `LimitNOFILE=65535` (included in [tds-proxy.service](tds-proxy.service)) for high Looker connection-pool limits, and ensure intermediate firewalls/load balancers allow long-lived idle TCP flows.
- **NGINX timeouts (if using NGINX in front of Looker):** Increase `proxy_read_timeout` and `proxy_send_timeout` if synchronous API calls or downloads exceed 600s.
- **Network isolation:** Restrict inbound TCP `:1433` on the proxy host to the Looker host/subnet so only Looker can authenticate to the proxy.
- **Enterprise PKI:** Replace self-signed certificates with certificates signed by your internal CA / AD CS so neither Looker nor `tds-proxy` pins leaf certificates.
- **Known simplifications in this example:**
  - Authenticates a single static SQL username/password pair in constant time (`subtle.ConstantTimeCompare`). For multi-tenant or per-user proxy credentials, replace with a salted password hash store or mTLS client verification.
  - Assumes single-leg Kerberos SPNEGO `AP-REQ` (`InitSecContext`); multi-round SSPI/NTLM handshakes are not handled.
  - Assumes `LOGIN7 + SPNEGO` fits within 16-bit TDS `ibSSPI` (`< 64 KB`).

---

## File Structure

- [main.go](main.go) — TDS Prelogin/TLS/LOGIN7 parser, Kerberos SPNEGO client, `0xED` token filter, and bidirectional TLS relay.
- [fips_boringcrypto.go](fips_boringcrypto.go) — `//go:build boringcrypto` file importing `_ "crypto/tls/fipsonly"`.
- [main_test.go](main_test.go) — Unit tests for TDS framing, Prelogin patching, password de-obfuscation, `LOGIN7` SPNEGO rewrite, `0xED` stripping, DER/PEM CA loading, and TLS-in-TDS handshake.
- [tds-proxy.service](tds-proxy.service) — Sample systemd unit using `/etc/tds-proxy.env` and `LimitNOFILE=65535`.
- [go.mod](go.mod) / `go.sum` — Go module dependencies (`github.com/jcmturner/gokrb5/v8`).
