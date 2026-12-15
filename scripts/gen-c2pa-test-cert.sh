#!/usr/bin/env bash
# Generate a TEST-ONLY C2PA signing chain (Ed25519 root CA -> Ed25519 signer).
#
#   scripts/gen-c2pa-test-cert.sh [out-dir]     (default: tests/fixtures/c2pa)
#
# Writes root.pem (test CA cert), chain.pem (signer cert + root), signer.key.
# These keys are public in this repo and must NEVER sign real evidence.
# C2PA readers will report manifests signed with them as
# `signingCredential.untrusted` unless root.pem is supplied as a trust anchor.
# Production evidence needs a signing certificate from a CA on the C2PA trust list.
set -euo pipefail
OUT="${1:-tests/fixtures/c2pa}"
mkdir -p "$OUT"
TMP="$OUT/.gen-tmp"; mkdir -p "$TMP"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/root.cnf" <<'EOF'
[req]
distinguished_name=dn
prompt=no
x509_extensions=v3_ca
[dn]
CN=GridStamp TEST Root CA - NOT FOR PRODUCTION
O=GridStamp Test
[v3_ca]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign,cRLSign
subjectKeyIdentifier=hash
EOF

cat > "$TMP/signer.cnf" <<'EOF'
[req]
distinguished_name=dn
prompt=no
[dn]
CN=GridStamp TEST Signer - NOT FOR PRODUCTION
O=GridStamp Test
[v3_signer]
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=emailProtection
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid
EOF

openssl req -x509 -new -newkey ed25519 -nodes -keyout "$TMP/root.key" -out "$OUT/root.pem" -days 3650 -config "$TMP/root.cnf"
openssl req -new -newkey ed25519 -nodes -keyout "$OUT/signer.key" -out "$TMP/signer.csr" -config "$TMP/signer.cnf"
openssl x509 -req -in "$TMP/signer.csr" -CA "$OUT/root.pem" -CAkey "$TMP/root.key" -CAcreateserial \
  -CAserial "$TMP/root.srl" -out "$TMP/signer.pem" -days 3650 -extfile "$TMP/signer.cnf" -extensions v3_signer
cat "$TMP/signer.pem" "$OUT/root.pem" > "$OUT/chain.pem"
echo "wrote $OUT/root.pem $OUT/chain.pem $OUT/signer.key (TEST ONLY)"
