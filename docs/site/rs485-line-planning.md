# RS-485 line planning

Status: **Proposed (awaiting owner/engineer confirmation)** (engineering question Q10). The numbers are estimates until they are measured on real meters (hardware test, [../ops/hardware-validation.md](../ops/hardware-validation.md)).

## Rules

1. **Meters per line: no more than 10** at 19,200 baud with 2-second polling (proposed). The estimate is 10 to 14 meters. One dead meter makes the line slower: before a meter is marked offline, a failing read costs up to 3 seconds per cycle (1 second timeout plus 2 retries), and afterwards it is probed every 30 s by default on an RS-485 line (`offline_probe_interval`, see `edge/collector/config/site.rtu.example.yaml`), which keeps the other meters at full speed. The safe number is lower if you expect meters to be switched off or broken. Stay at 10 or fewer.
2. **One gateway (or one COM port) per line.** All meters of that line are listed as devices of one connection in the collector configuration, each with its own `unit_id` (1 to 247, different for every meter on the line).
3. **Never two EMS entries on the same COM port or the same gateway.** Two entries make two masters on one bus: they collide and both get errors.
   - What the code does today: a direct serial line (`modbus_rtu`) listed twice is refused when the collector starts or the configuration is validated, with a message. A gateway reached over the network (`modbus_tcp` or `modbus_rtu_over_tcp`) listed twice (same host and port) is refused in the same way (owner answers 97, 190). The same gateway written once as a name and once as its IP address is not detected; check that by eye.
4. Every meter on a line uses the same baud rate, parity and stop bits. The example file uses 19,200 baud, even parity, 1 stop bit (`edge/collector/config/site.rtu.example.yaml`).
5. Wiring basics (for the electrician): daisy chain, no star or branches; terminate both ends of the line; keep the line away from power cables.

## Line plan (fill in)

| Line | Gateway or COM port | Baud / parity / stop | Meters (name, unit ID) | Count |
|---|---|---|---|---|
| 1 | `[FILL IN]` | `[FILL IN]` | `[FILL IN]` | `[FILL IN]` |
| 2 | `[FILL IN]` | `[FILL IN]` | `[FILL IN]` | `[FILL IN]` |

Check before the pilot: no line has more than 10 meters, no unit ID is used twice on one line, no COM port or gateway appears in two entries.
