# Collector database link: TLS with a private CA (D-6, G19)

The collector (`edge/collector`) connects to PostgreSQL with pgx, using the
`database:` block of `site.yaml`.

## How it behaved before

- `database.sslmode` accepted `disable`, `allow`, `prefer` (default), `require`,
  `verify-ca` and `verify-full`.
- There was no way to name a CA file. `verify-ca` / `verify-full` could only
  trust the operating system's certificate store, so a server certificate
  signed by a private (company or site) CA was always refused.

## The `sslrootcert` key

- New optional key `database.sslrootcert`: the path to a PEM file holding the
  CA certificate. It works the same on Windows and Linux.
- It is accepted only with `sslmode: verify-ca` or `verify-full`. Any other
  mode with the key set is a config error (so the file is never silently
  ignored).
- With `verify-full` the server name in `database.host` must match the server
  certificate. With `verify-ca` only the CA signature is checked.
- A database on this PC with the default `sslmode: prefer` connects exactly as
  before.

## When a secure connection is required

| Where the database is | What `sslmode` may be |
|---|---|
| This PC (`localhost`, `127.x.x.x`, `::1`) | any, as before |
| Another PC | `verify-full` only: encrypted, certificate and server name checked |

A PC name or LAN address counts as another PC, even when it is this PC. Use
`host: localhost` for a database on the same PC.

With any other mode on a remote database the collector still starts, reads
meters and keeps the readings in its local buffer, but it never connects.
`collector validate` says `CANNOT CONNECT SECURELY` (exit code 3) and names the
fix, so run the new `validate` on the site's `site.yaml` **before** upgrading a
remote site.

## Setup

1. Put the CA certificate (public part only, PEM) in
   `C:\ProgramData\QtecEMS\certs`. Never copy the CA private key there. Only the
   service account (SYSTEM) and Administrators can open the folder.
   `collector install` creates it; an upgraded site gets it when the new service
   starts. To set up the certificate before that, make the folder by hand in an
   Administrator PowerShell:

   ```powershell
   New-Item -ItemType Directory -Force C:\ProgramData\QtecEMS\certs
   icacls C:\ProgramData\QtecEMS\certs /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"
   icacls C:\ProgramData\QtecEMS\certs /setowner "*S-1-5-32-544"
   Copy-Item <ca-file> C:\ProgramData\QtecEMS\certs\db-ca.pem
   ```
2. In `site.yaml`:

```yaml
database:
  host: db.example.internal     # must be a name in the server certificate
  sslmode: verify-full
  sslrootcert: C:/ProgramData/QtecEMS/certs/db-ca.pem
```

3. In an Administrator PowerShell run
   `C:\ProgramData\QtecEMS\bin\collector.exe validate -config C:\ProgramData\QtecEMS\config\site.yaml`
   (before an upgrade, the new release's `bin\collector.exe`).
4. Start or restart the collector. The password is still read from `password_env` /
   `password_file`; it is never written to the log or into any error text.

## What `validate` checks

| Finding | Result |
|---|---|
| Remote database without `verify-full` | exit code 3 |
| CA file missing, unreadable, not a certificate, expired or not yet valid | exit code 3 |
| Any other error in `site.yaml` or a template | exit code 1, `INVALID` |
| CA certificate ends within 30 days | warning |
| `verify-full` without `sslrootcert` | warning |
| `site.yaml` differs from the install (database and user in `api.env`, install folders, password file) | warning |

Exit code 3 means the collector can run: it reads the meters and buffers. It
does not stop collection, so a script must not treat it like exit code 1.

`validate` does not connect, so it cannot tell whether the CA is the right one
or the server name matches. Result 0 does not prove that the connection works:
after the start, `curl.exe -s http://127.0.0.1:9108/healthz` must show
`"db": true`.

## Things to know

- A relative `sslrootcert` path is resolved against the folder of `site.yaml`,
  like `password_file`. Use a full path.
- If `host` is an IP address, the server certificate must list that IP in its
  SANs. Otherwise verify-full fails with `doesn't contain any IP SANs`.
- Without `sslrootcert` in `site.yaml`, an environment variable `PGSSLROOTCERT`
  that names a missing file stops the start of the collector: remove it.
- A missing or wrong certificate does not stop the collector. It reads meters,
  buffers, and tries again every `retry_interval`. A fixed or replaced CA file
  is picked up without a restart. A change to `site.yaml` needs a restart.
- The buffer is limited by `buffer.max_size_mb`. When it is full the oldest
  rows are removed, as in any database outage.
- The log says `DATABASE CERTIFICATE OR SECURE CONNECTION PROBLEM` at error
  level, again when the reason changes and every 10 minutes. The health
  endpoint shows the database as down. No alarm appears on screen yet.

## Errors you may see

- `database.sslrootcert "..." is missing` / `cannot be read` - wrong path or the
  account cannot open the file.
- `... holds no PEM certificate` - the file is not a PEM CA certificate.
- `... expired on ...` - replace the certificate.
- `x509: certificate has expired or is not yet valid` - usually the certificate
  of the database server. Renew it on the database PC, and check the clock of
  both PCs. If the CA certificate itself expired, replace the CA file here. The
  collector then connects by itself.
- `failed to verify certificate: x509: certificate is valid for A, not B` -
  `database.host` is not a name in the server certificate.
- `x509: certificate signed by unknown authority` - the CA file is not the CA
  that signed the server certificate.

## Not covered

The PostgreSQL server side (enabling `ssl = on`, issuing the server
certificate). The SQL Server copy tool (`emsdb`) is unchanged.

The connections of the API service, the backup and the installer. This setting
protects only the collector's connection.
