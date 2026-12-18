# Network and remote access

Plain rule: the meters live on their own network. The EMS PC is the only link to it. Nobody reaches the EMS from outside except through the client's VPN. No ports are opened to the internet.

Status: **Proposed (awaiting owner/engineer confirmation)** (engineering question Q12). The client's own IT rules come first; if they differ, write the difference in section 5.

## 1. Layout

```
 Meters / RS-485 gateways  --->  [ meter network or VLAN ]  --->  EMS PC  --->  client office network
                                                              (the only link)         |
                                                                                 client VPN (remote access)
```

- Meters and gateways sit on their own network or VLAN. Nothing else is on it: no office PCs, no Wi-Fi, no internet route.
- The EMS PC has two network connections: one into the meter network, one into the client's office network. It must not forward traffic between the two (routing off).
- Meters and gateways have no internet access and no default gateway.
- Remote access (by our engineer or the client's staff) is only through the client's VPN, then to the EMS PC. No port forwarding, no remote-desktop port open to the internet, no third-party remote tools unless the client's IT approves them.

## 2. Ports the EMS uses

Read from the code and example configuration (API `apps/api/src/config.ts`, collector `edge/collector/config/*.example.yaml`).

| What | Address and port | Direction | Must stay local? |
|---|---|---|---|
| API | `127.0.0.1:3000` by default (`API_HOST`, `API_PORT`) | Browser to API | Yes by default. The API refuses to start on a non-loopback address unless `API_ALLOW_REMOTE=1` is set, and then it also needs login on (`AUTH=on`) and TLS (its own certificate, or `TLS_OFFLOAD=1` behind a TLS proxy). |
| Collector health and live feed | `127.0.0.1:9108` (`health.listen`) | API to collector | Yes. The collector refuses a non-loopback address here. |
| Replicator health (optional SQL Server copy only) | `127.0.0.1:9109` (`health.listen` in `emsdb.example.yaml`) | Local | Yes. The file says it must be loopback. |
| Database (PostgreSQL / TimescaleDB) | `localhost:5432` in the examples | Collector and API to database | Yes, on the same PC. Do not open it to the network. If the database is ever moved off the PC, see [../ops/collector-db-tls.md](../ops/collector-db-tls.md). |
| Meter or gateway, Modbus TCP | meter side, port 502 in the examples | EMS PC to meters, outbound only | Meter network only. Never routed to the office network or the internet. |
| RS-485 line | A COM port on the EMS PC, or a gateway on the meter network | EMS PC to meters | Meter network only. |
| SQL Server copy (optional replicator) | `localhost`, named instance or port 1433 in `emsdb.example.yaml` | Local | Only if that option is used; same PC. |
| Weather | Outbound HTTPS (443) to `api.open-meteo.com`, about every 15 minutes | EMS PC to internet | **Off by default on a new install** (answer 206): the installer writes `WEATHER_ENABLED=0` to `C:\ProgramData\QtecEMS\config\api.env`, and the weather tile shows offline. To turn it on, set `WEATHER_ENABLED=1` in that file and run `Restart-Service QtechEmsApi`. The API itself still defaults to on when the setting is missing, so an `api.env` written by an older installer keeps weather on until `WEATHER_ENABLED=0` is added. |

How users reach the web pages: the API service also serves the web app, at `http://127.0.0.1:3000/` on the EMS PC only (`-ApiPort` of the installer changes the port); see [../ops/install.md](../ops/install.md) (D-1). Opening it to other PCs needs `API_HOST`, `API_ALLOW_REMOTE=1` and TLS (or a TLS proxy), and the installer does not set this up. Whether to open it beyond this PC is a choice that needs the owner (it changes the security setup), so do not set `API_ALLOW_REMOTE` on your own.

## 3. Firewall checklist for the EMS PC

Tick when done at the site.

- [ ] Windows Firewall is on for all profiles.
- [ ] No inbound rule from the internet. Nothing is port-forwarded to the EMS PC.
- [ ] Ports 3000, 9108, 9109 and 5432 are not open to the office or meter network (they listen on this PC only).
- [ ] Inbound from the office network only what the client's IT has approved: `[FILL IN: e.g. none / HTTPS port for the web pages]`.
- [ ] Routing between the two network cards is off.
- [ ] Meters cannot reach the office network or the internet (check on the switch or router).

## 4. Remote access

| Item | Value |
|---|---|
| VPN product used by the client | `[FILL IN]` |
| Who can use the VPN for the EMS | `[FILL IN: names or roles]` |
| How remote access is requested and approved | `[FILL IN]` |
| What is allowed once connected | `[FILL IN: e.g. remote desktop to the EMS PC only]` |
| Who is told when someone connects | `[FILL IN]` |

Rules: the EMS accounts keep their own passwords; the VPN does not replace them. Switch on multi-factor sign-in in the VPN if the client's product has it.

## 5. Site values (fill in)

| Item | Value |
|---|---|
| Meter network or VLAN name / ID | `[FILL IN]` |
| Meter network address range | `[FILL IN]` |
| EMS PC address on the meter network | `[FILL IN]` |
| EMS PC address on the office network | `[FILL IN]` |
| Client IT contact (name, phone) | `[FILL IN]` |
| Differences from the rules above (client IT rules) | `[FILL IN]` |
