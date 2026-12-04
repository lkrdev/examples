//go:build boringcrypto

package main

import _ "crypto/tls/fipsonly" // Enforces FIPS-approved TLS ciphers/curves on both legs when built with GOEXPERIMENT=boringcrypto.

func init() {
	fipsOnlyEnabled = true
}
