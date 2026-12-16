# Collector database link: TLS with a private CA (D-6, G19)

The collector (`edge/collector`) connects to PostgreSQL with pgx, using the
`database:` block of `site.yaml`.

## How it behaved before

- `database.sslmode` accepted `disable`, `allow`, `prefer` (default), `require`,
  `verify-ca` and `verify-full`.
- There was no way to name a CA file. `verify-ca` / `verify-full` could only
  trust the operating system's certificate store, so a server certificate
  signed by a private (company or site) CA was always refused.

## What changed

- New optional key `database.sslrootcert`: the path to a PEM file holding the
  CA certificate. It works the same on Windows and Linux.
- It is accepted only with `sslmode: verify-ca` or `verify-full`. Any other
  mode with the key set is a config error (so the file is never silently
  ignored).
- With `verify-full` the server name in `database.host` must match the server
  certificate. With `verify-ca` only the CA signature is checked.
- Nothing else changed. Without `sslrootcert`, and with the default
  `sslmode: prefer`, the connection is built exactly as before.

## Setup

1. Put the CA certificate (public part only, PEM) on the collector machine,
   readable by the service account. Never copy the CA private key there.
2. In `site.yaml`:

```yaml
database:
  host: db.example.internal     # must be a name in the server certificate
  sslmode: verify-full
  sslrootcert: C:/ProgramData/QtechEMS/db-ca.pem
```

3. Start the collector. The password is still read from `password_env` /
   `password_file`; it is never written to the log or into any error text.

## Things to know

- A relative `sslrootcert` path is resolved against the folder of `site.yaml`,
  like `password_file` (a Windows service starts in System32, so prefer a
  full path anyway).
- If `host` is an IP address, the server certificate must list that IP in its
  SANs. Otherwise verify-full fails with `doesn't contain any IP SANs`.
- The CA file is read only at startup. Restart the collector after replacing it.
- A missing or unreadable file stops startup. A wrong CA or a host name
  mismatch does NOT stop the collector: it keeps running and buffers locally.
  At info level the x509 error appears once, in the startup WARN line. If data
  stops reaching the database, check that WARN and the health endpoint
  (database up/down).
- `collector validate` does not open the CA file, so it cannot tell you the
  path is wrong. Only a real start does.

## Errors you may see

- `store: database.sslrootcert "..." cannot be read: ...` - wrong path or the
  service account cannot read the file.
- `store: database.sslrootcert "..." holds no PEM certificate` - the file is
  not a PEM CA certificate.
- `failed to verify certificate: x509: certificate is valid for A, not B` -
  `database.host` is not a name in the server certificate (verify-full).
- `x509: certificate signed by unknown authority` - the CA file is not the CA
  that signed the server certificate.

## Not covered

The PostgreSQL server side (enabling `ssl = on`, issuing the server
certificate) and the `emsdb` tool's own source connection are unchanged.
