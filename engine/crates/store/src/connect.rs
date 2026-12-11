//! Connecting, with TLS settled the way `packages/db/src/tls.ts` settles it.
//!
//! - With `DATABASE_CA_CERT` (PEM text or a path), the server is verified against that
//!   CA and only that CA, hostname included, and TLS is required.
//! - Without it, a local database (this machine, or a Docker service name) connects
//!   without TLS, and a remote one is REFUSED rather than reached in plaintext or with
//!   verification turned off.

use crate::{Result, StoreError};
use postgres::config::{Host, SslMode};
use postgres::{Client, Config, NoTls};
use rustls::RootCertStore;
use rustls_pki_types::CertificateDer;
use rustls_pki_types::pem::PemObject;
use std::str::FromStr;
use std::sync::Arc;

/// Hosts where plaintext is fine: the same list as tls.ts.
const LOCAL_HOSTS: [&str; 6] = ["localhost", "127.0.0.1", "::1", "[::1]", "postgres", "db"];

pub struct ConnectOptions {
    /// A `postgres://` URL. Never printed.
    pub url: String,
    /// PEM text, or a path to a PEM file.
    pub ca_cert: Option<String>,
}

impl ConnectOptions {
    /// `WORKER_DATABASE_URL`, falling back to `DATABASE_URL`, like `workerDbPool()`.
    pub fn from_env() -> Result<Self> {
        let pick = |name: &str| std::env::var(name).ok().filter(|v| !v.trim().is_empty());
        let url = pick("WORKER_DATABASE_URL")
            .or_else(|| pick("DATABASE_URL"))
            .ok_or_else(|| {
                StoreError::Config("Set WORKER_DATABASE_URL or DATABASE_URL.".to_owned())
            })?;
        Ok(Self {
            url,
            ca_cert: pick("DATABASE_CA_CERT"),
        })
    }
}

fn read_ca(value: &str) -> Result<Vec<u8>> {
    let raw = value.trim();
    if raw.starts_with("-----BEGIN") {
        return Ok(raw.replace("\\n", "\n").into_bytes());
    }
    std::fs::read(raw).map_err(|_| {
        StoreError::Config(
            "DATABASE_CA_CERT is neither a PEM certificate nor a readable file path.".to_owned(),
        )
    })
}

fn is_local(config: &Config) -> bool {
    !config.get_hosts().is_empty()
        && config.get_hosts().iter().all(|host| match host {
            Host::Tcp(name) => LOCAL_HOSTS.contains(&name.as_str()),
            Host::Unix(_) => true,
        })
}

pub fn connect(options: &ConnectOptions) -> Result<Client> {
    let mut config = Config::from_str(&options.url)
        .map_err(|_| StoreError::Config("The database URL could not be parsed.".to_owned()))?;
    config.application_name("dripmetric-engine");

    if let Some(ca) = &options.ca_cert {
        let pem = read_ca(ca)?;
        let mut roots = RootCertStore::empty();
        for cert in CertificateDer::pem_slice_iter(&pem) {
            let cert = cert
                .map_err(|_| StoreError::Config("DATABASE_CA_CERT is not valid PEM.".to_owned()))?;
            roots.add(cert).map_err(|_| {
                StoreError::Config("DATABASE_CA_CERT holds an unusable certificate.".to_owned())
            })?;
        }
        if roots.is_empty() {
            return Err(StoreError::Config(
                "DATABASE_CA_CERT holds no certificate.".to_owned(),
            ));
        }
        // ring, not aws-lc-rs: no C toolchain in the build and an Apache-2.0/ISC licence.
        // rustls marks it deprecated for lacking post-quantum key exchange; classical
        // TLS 1.3 to the database is what the TypeScript side uses too
        // (docs/decisions.md, 2026-12-10, "The engine's TLS uses ring").
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let tls = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .map_err(|_| StoreError::Config("TLS could not be set up.".to_owned()))?
            .with_root_certificates(roots)
            .with_no_client_auth();
        // Whatever the URL said, TLS is required and verified against this CA.
        config.ssl_mode(SslMode::Require);
        return Ok(config.connect(tokio_postgres_rustls::MakeRustlsConnect::new(tls))?);
    }

    if !is_local(&config) {
        return Err(StoreError::Config(
            "A remote database needs DATABASE_CA_CERT, so the connection is encrypted and the \
             server verified. The engine does not connect without it."
                .to_owned(),
        ));
    }
    config.ssl_mode(SslMode::Disable);
    Ok(config.connect(NoTls)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_remote_database_without_a_ca_is_refused() {
        let options = ConnectOptions {
            url: "postgres://u:p@db.example.supabase.co:5432/postgres".to_owned(),
            ca_cert: None,
        };
        let error = connect(&options).err().expect("refused");
        let message = error.to_string();
        assert!(message.contains("DATABASE_CA_CERT"), "{message}");
        assert!(!message.contains("u:p"), "the URL must never be printed");
    }

    #[test]
    fn a_ca_that_is_not_a_certificate_is_refused() {
        let options = ConnectOptions {
            url: "postgres://u:p@localhost:1/x".to_owned(),
            ca_cert: Some(
                "-----BEGIN CERTIFICATE-----\nnot base64\n-----END CERTIFICATE-----".to_owned(),
            ),
        };
        assert!(connect(&options).is_err());
    }

    #[test]
    fn local_hosts_are_local() {
        assert!(is_local(
            &Config::from_str("postgres://u@localhost/x").unwrap()
        ));
        assert!(is_local(
            &Config::from_str("postgres://u@postgres:5432/x").unwrap()
        ));
        assert!(!is_local(
            &Config::from_str("postgres://u@example.com/x").unwrap()
        ));
    }
}
