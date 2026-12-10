"""
Generates a local development Root CA and TLS/SSL certificate (SAN) for:
  - kestrelhr.com
  - www.kestrelhr.com
  - localhost
  - 127.0.0.1

Output files (stored in ./certs/, gitignored):
  - certs/kestrelhr-root-ca.crt   (trust this once in Windows Trusted Root Certification Authorities)
  - certs/kestrelhr.crt           (server certificate automatically picked up by vite.config.ts)
  - certs/kestrelhr.key           (server private key)
"""
from __future__ import annotations

import datetime
import ipaddress
import pathlib

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

CERTS_DIR = pathlib.Path(__file__).resolve().parent.parent / "certs"


def generate_local_certs() -> None:
    CERTS_DIR.mkdir(parents=True, exist_ok=True)
    now = datetime.datetime.now(datetime.timezone.utc)

    # 1. Local Dev Root CA
    ca_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    ca_subject = x509.Name(
        [
            x509.NameAttribute(NameOID.COUNTRY_NAME, "IN"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Kestrel HR Local Dev CA"),
            x509.NameAttribute(NameOID.COMMON_NAME, "Kestrel HR Local Development Root CA"),
        ]
    )
    ca_cert = (
        x509.CertificateBuilder()
        .subject_name(ca_subject)
        .issuer_name(ca_subject)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(
            x509.KeyUsage(
                digital_signature=True,
                content_commitment=False,
                key_encipherment=False,
                data_encipherment=False,
                key_agreement=False,
                key_cert_sign=True,
                crl_sign=True,
                encipher_only=False,
                decipher_only=False,
            ),
            critical=True,
        )
        .sign(ca_key, hashes.SHA256())
    )

    # 2. Leaf Server Certificate with SANs
    srv_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    srv_subject = x509.Name(
        [
            x509.NameAttribute(NameOID.COUNTRY_NAME, "IN"),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Kestrel HR"),
            x509.NameAttribute(NameOID.COMMON_NAME, "kestrelhr.com"),
        ]
    )
    san = x509.SubjectAlternativeName(
        [
            x509.DNSName("kestrelhr.com"),
            x509.DNSName("www.kestrelhr.com"),
            x509.DNSName("localhost"),
            x509.IPAddress(ipaddress.IPv4Address("127.0.0.1")),
        ]
    )
    srv_cert = (
        x509.CertificateBuilder()
        .subject_name(srv_subject)
        .issuer_name(ca_subject)
        .public_key(srv_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=825))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(san, critical=False)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .sign(ca_key, hashes.SHA256())
    )

    (CERTS_DIR / "kestrelhr-root-ca.crt").write_bytes(ca_cert.public_bytes(serialization.Encoding.PEM))
    (CERTS_DIR / "kestrelhr.crt").write_bytes(srv_cert.public_bytes(serialization.Encoding.PEM))
    (CERTS_DIR / "kestrelhr.key").write_bytes(
        srv_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    print(f"Generated local TLS certificates in {CERTS_DIR}")


if __name__ == "__main__":
    generate_local_certs()
