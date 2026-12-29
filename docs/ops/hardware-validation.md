# Bringing a new meter model into the EMS: validation checklist

Who this is for: the site owner and an electrical (EE) engineer, plus a developer for Step B. The EMS must work with any meter that can be read the supported way, not only the Schneider PM5500 series. This sheet is the checklist to follow for every new meter make and model. The Schneider PM5560 is the first worked example (see "Worked example: Schneider PM5560" at the end).

Every fact about what the EMS supports was read from the repository (collector code, collector template, web and API code). Where the repository does not say something, this sheet says **"not configured in the EMS"** or **"not stated in the repo"** and you must take the answer from the meter manual or the meter itself.

## Purpose and when to use it

- Run this checklist once for **every new meter make and model**, before that model goes onto a client site.
- Run the on-meter checks (Step C) again for **each site's first meter** of a model, because CT, PT, wiring and comms settings are different on every site.
- The result is a signed template file whose `verify: true` flags can be cleared (Step D).

## What you need

- The meter's **public Modbus register list** (vendor PDF or spreadsheet) and its user manual.
- The meter's **comms settings**: slave id, baud, parity, stop bits (serial) or IP and port (Ethernet).
- A laptop with the EMS collector installed (see `edge/collector/README.md`) and the EMS web page reachable.
- A USB-RS485 adapter (collector connection type `modbus_rtu`), the site's Ethernet-to-RS485 gateway (`modbus_rtu_over_tcp`), or an Ethernet meter (`modbus_tcp`).
- A tool that can read holding registers (function 3) and input registers (function 4) and show raw register values in hex. The collector has two such read-only commands built in (`collector.exe dump` and `collector.exe commission`, see "Commissioning help" below); any generic Modbus master tool also works. The collector itself never writes to a meter.
- The meter's **own display**, to compare every value.
- An EE engineer. Only a qualified person works on live panels. Never open a CT secondary while the primary carries current. Do not change meter setup values (CT, PT, wiring, demand) without the owner's agreement, and write the old value down first.

## Step A: Is the meter readable by the EMS at all?

Read from `edge/collector/internal/config/types.go`, `edge/collector/internal/config/validate.go`, `edge/collector/internal/model/types.go` and `edge/collector/internal/decode/decode.go`. Go through the register list and tick each line.

**Supported**

- Connection types: Modbus TCP (`modbus_tcp`), Modbus RTU over RS485 serial (`modbus_rtu`), and Modbus RTU framing carried over TCP (`modbus_rtu_over_tcp`, for an Ethernet-to-RS485 gateway). Nothing else.
- Read function codes: **3** (holding registers) and **4** (input registers) only. Any other function code in a template is refused when the template is checked.
- Data types: `int16`, `uint16`, `int32`, `uint32`, `int64`, `float32`, and `pf4q` (Schneider four-quadrant power factor, stored as float32).
- Word orders: `big_endian` (ABCD), `word_swap` (CDAB), `byte_swap` (BADC), `word_byte_swap` (DCBA). **One word order per template**, so one meter model cannot mix two word orders.
- Addressing: `one_based` (register number in the vendor list minus 1 goes on the wire) or `zero_based` (the number goes on the wire as written). One setting per template.
- Scale: **one fixed number per tag**, a positive finite number (default 1). It is multiplied into the value. Negative scales are refused.
- Optional per-tag minimum and maximum: a value outside the range is stored as a bad value.
- Counters: a tag can be marked as a counter (integer types only) with an optional counter width (`rollover_bits` 16, 32 or 64) so a wrap can be told apart from a reset.
- Read blocks: up to 125 registers per block, polled `fast` or `slow`.
- "Not available" markers that become a bad value (a dash in the EMS, never 0): int16 0x8000, uint16 0xFFFF, int32 0x80000000, uint32 0xFFFFFFFF, int64 0x8000000000000000, float32 0xFFC00000 and any float32 NaN or infinity.

**Not supported (stop and ask the owner)**

- Any protocol other than Modbus. For example BACnet, M-Bus, IEC 61850, DNP3, pulse or contact-counting inputs. The driver folder has only Modbus TCP and Modbus RTU code.
- Coils and discrete inputs (function codes 1 and 2), and any write function. The collector is read-only.
- A scale factor or unit multiplier that is **held in a separate register** (for example "value x 10 to the power of the scale register"). The template only has a fixed scale per tag.
- Data types not in the list above: for example float64, 48-bit values, BCD, strings, single bit flags inside a register, or time stamps.
- A meter that needs two different word orders, or a mix of one-based and zero-based addresses.
- Offsets (value plus a constant). Only multiply is supported.
- A power factor in any four-quadrant form other than the Schneider one. Other vendors' sign conventions are not coded (see Step C, check 9).

Counters are saved as whole Wh, VARh or VAh: register value x `scale` x unit. The template `unit` of a counter must be Wh, kWh, MWh, VARh, kVARh, MVARh, VAh, kVAh or MVAh (the letter case of k and M matters); any other unit, or none, fails `validate`. Example: a register in steps of 0.1 kWh is `scale: 0.1`, `unit: kWh`; register 123456 is saved as 12,345,600 Wh.

**If the meter needs any "not supported" item, stop here and ask the owner.** It needs new collector work and owner approval before anything is built.

## Step B: Write the template

A template is one YAML file per meter model in `edge/collector/templates/`. The shipped example is `edge/collector/templates/schneider_pm5500.yaml`; copy its layout. **Adding a template file needs the owner's approval before work starts** (CLAUDE.md owner rule 2). Do not start the file without it.

1. Set `template` (file/model name), `vendor`, `model`, `addressing`, `word_order`, `max_block`.
2. List the `blocks`: one contiguous register range per block, with the function code (3 or 4), a `fast` or `slow` rate, and no more than 125 registers. Group live values as `fast`, counters, demand and THD as `slow` (as the PM5560 template does).
3. Map each register to the EMS's standard tag key. A tag needs `key`, `block`, `addr` (the number printed in the vendor list), `type` and `unit`; add `scale`, `min`, `max`, `counter`, `verify: true` as needed. Keep `verify: true` on every tag until Step C passes.
4. Run `collector.exe validate -config <path>` (a site config that names the template). It reports any mistake. It prints one line per counter; check each against the meter's register list.

**Standard tag keys** (the 43 register tags in `schneider_pm5500.yaml`, plus the computed `pf_total_lead`):

- Currents: `i_a`, `i_b`, `i_c`, `i_n`, `i_avg`
- Voltages: `v_ab`, `v_bc`, `v_ca`, `v_ll_avg`, `v_an`, `v_bn`, `v_cn`, `v_ln_avg`
- Power: `p_a`, `p_b`, `p_c`, `p_total`, `q_total`, `s_total`
- Power factor and frequency: `pf_total`, `freq`
- Energy counters: `e_act_del`, `e_act_rec`, `e_react_del`, `e_react_rec`, `e_app_del`, `e_app_rec`, `e_app_sum`, `e_app_net`
- Demand: `p_dmd_present`, `p_dmd_peak`
- THD: `thd_i_a`, `thd_i_b`, `thd_i_c`, `thd_i_n`, `thd_v_ab`, `thd_v_bc`, `thd_v_ca`, `thd_v_ll`, `thd_v_an`, `thd_v_bn`, `thd_v_cn`, `thd_v_ln`

**Keys the app relies on most** (from a search of `apps/api/src`; the counts include test files, so treat them as a guide):

- `e_act_del` (active energy delivered): the single counter behind "kWh today", "kWh this month", energy by meter and cost (`COST_ENERGY_TAG` in `cost.service.ts`, `TODAY_ENERGY_TAG` in `overview.service.ts`). **Without it, no kWh and no cost.** Its unit must be Wh, kWh or MWh; the EMS saves it in Wh.
- `p_total` (kW total): live power, the most used tag by far.
- `p_dmd_present` and `p_dmd_peak`: demand and MDI alarms.
- `pf_total`: power factor.
- `v_an`, `v_bn`, `v_cn`, `v_ln_avg` and `freq`: voltage and frequency alarms and tiles.
- `i_a`, `i_b`, `i_c`, `i_n`: currents.
- `thd_v_*` and `thd_i_*`: the power-quality alarms use them as a group.

**Missing tags are fine.** If the meter does not have a register for a tag, leave the tag out. The app shows a dash and never turns a missing value into 0. (The EMS calculates N current and L-L voltage when the meter does not supply them and labels them "calculated".)

**Units.** The template `unit` must be what the value is after `scale`. The shipped template stores power as kW and energy counters as Wh. If your meter reports W, use `scale: 0.001` and unit kW. For an energy counter, write the unit the meter counts in (for example `unit: kWh`) and a `scale` only if one register step is not one unit. Do not convert to Wh yourself. Run `collector.exe validate` and check the line it prints, for example `e_act_del: stored in Wh, register x 1000`. Changing the unit or scale of a counter that already has saved history stops that counter until the unit correction has run.

## Step C: Checks on real hardware

Do these on the real meter, with a steady load, comparing the EMS value with the meter display taken within a few seconds. The PM5560 example below shows each check done in full, with screen names and numbers.

1. **Word order and data type.** Stop the collector so two masters never share the bus. With a generic Modbus tool read one float32 and one counter in hex and check they decode to the display value with the template's word order. A swapped order gives absurd values. Wrong order is a template fix, not a guess in the field.
2. **Addressing off by one.** Check the wire address is the vendor number minus 1 for `one_based` (or equal for `zero_based`). Vendors and tools differ; read a known value at the expected address and one register either side. Only the right address gives a clean value. Do not add "4x" or "40001" style prefixes.
3. **Scale and units.** Compare W against kW and Wh against kWh on the display against the EMS. A factor of 1000 or 10 off means the template scale is wrong.
4. **Demand.** Find which quantity, method (sliding, fixed, rolling, thermal) and interval the meter's demand registers use. Set the meter's demand interval and method (block or rolling) to match the utility bill, read off the utility meter or the bill; do not assume 15 or 30 minutes. The EMS "Peak demand today" tile is calculated from the kW trend, not read from the meter demand register.
5. **CT ratio, PT ratio, wiring mode.** The EMS has no CT, PT or wiring settings; it shows what the meter reports. Check the meter's setup is right against an independent clamp meter. Fix a wrong ratio on the meter, not in the EMS.
6. **THD on 3-wire.** On a 3-wire meter the neutral and line-to-neutral values may be "not available". They must show a dash, never 0.
7. **Inverted CT.** Reversed CTs make power negative and push energy into "received". The EMS counts only `e_act_del`, so it silently under-counts kWh. Check `e_act_del` grows and `e_act_rec` stays flat under a normal load.
8. **RS485 comms (or Ethernet).** Real port, correct baud, parity, stop bits and unit id. Unplug the cable: the meter must go Offline, then come back and re-read the slow tags. Cabling rules (daisy chain, shield grounded one end, 120 ohm at both ends, one bias) are in the PM5560 example.
9. **Power-factor sign convention.** Vendors differ (lead or lag sign, quadrant coding, 0 to 1 only, or negative for export). **Only the Schneider four-quadrant `pf4q` is coded.** For any other meter, record what the meter sends in lagging, leading and export conditions. If `pf4q` does not match, `pf_total` can be wrong: stop and ask the owner. Do not clear the flag for `pf_total`.
10. **24-hour kWh test.** EMS daily kWh must equal the meter's own counter difference for the same day. Start and end just after midnight in Pakistan time (site timezone Asia/Karachi, UTC+5), wait 10 minutes for the database job, then compare. Allowed difference: **1 kWh plus about 2 minutes of the load at midnight** (about average kW divided by 30 in kWh; a steady 60 kW load allows 3 kWh). This tolerance is derived from the code, not measured on hardware.

## Step D: Sign-off and clearing the flags

| Item | Value |
|---|---|
| Meter make | |
| Meter model | |
| Meter firmware version | |
| Meter serial number | |
| Template file name | |
| Date of test (PKT) | |
| Site / panel | |
| Tester 1 (name, role) | |
| Tester 2 (name, role) | |
| Step A: every register type supported (or owner approved collector work) | Pass / Fail |
| Step C checks 1 to 10 | Pass / Fail each |
| Tags passed / failed (list failed) | |
| Overall result | **PASS / FAIL** |
| Signature, EE engineer | |
| Signature, owner | |

When every tag in the template passes, the developer can clear the `verify: true` flags in that template. Clear the flag only for the tags that passed. That change is outside this checklist and needs the owner's approval like any template change.

## Commissioning help: raw register dump and commissioning report (plan items D-7, F-13)

Two read-only commands of `collector.exe` help the engineer on site. Both send only Modbus function codes 3 and 4 (the same read-only driver the service uses) and never write a coil or register.

Before you start:

- **Stop the collector service first.** Both commands check it and **refuse to run while the `QtechEmsCollector` service is running** (owner answer 129): two masters on one line collide. On Linux a serial port is not opened exclusively, so the operating system would not stop a second program from using it: this check is the protection. If the state of the service cannot be read at all (for example no right to ask), the commands **refuse to run** too (owner F4); once you have checked by hand that the service is stopped, add `--collector-stopped-confirmed`. That flag never overrides a running service. `collector.exe stop` and `collector.exe start` need an **administrator terminal**.
- **The EMS has a gap in its data while the service is stopped** (no readings are collected or buffered for that time). Keep the stop short, and start the service again when you are done.
- Use the site config that the service uses: `-config <path>` (default `config\site.yaml` next to the executable) and `-device <device id>`. To find the device id, run `collector.exe validate -config <path>`: it prints one line `device <id>: unit ...` per device. The connection, unit id and template come from the config. Without a config you can give the meter by flags (direct mode, see `collector.exe dump -h`).
- `-timeout 0` means the driver default (2 s), not "no timeout". Without `-timeout`, the timeout of the connection in the config is used (1 s when the config does not set one).
- Output files (`-out`, `-csv`, `-json`) are **never overwritten** unless you add `-force` (owner answer 128). With `-force` the new file is written to a temporary file in the same folder and then replaces the old one; if the write fails, the old file is kept and the temporary file is removed (owner F5). Their folder is checked before the meter is read, so a wrong path fails at once.
- A single read is at most 125 registers; a dump is at most 2000 registers (owner answer 127).
- Exit codes: **0** = PASS (for `dump`: every read worked). **1** = FAIL: a meter read failed or a value failed. **2** = the check was not completed: a report could not be saved after the read, or the run could not start: config or template error, unknown flag or wrong value, no or unknown device, output file exists or cannot be written, an output that is the site config (also the one in the default place) or a template in use, collector service running or its state unreadable, a sign-off name without a role or a sign-off text over 200 characters. **3** = INCOMPLETE (`commission` only).

### Raw register dump: `collector.exe dump`

Reads a raw register range and prints, per register: the register number (as in the register list), the wire address, the word in hex and decimal and, where the template defines a point at that address, the decoded value with its unit (word order from the template).

```
collector.exe dump -config C:\path\site.yaml -device mtr-10 -fc 3 -start 3000 -count 12
collector.exe dump -config C:\path\site.yaml -device mtr-10 -block basic -csv dump.csv -json dump.json
```

- `-fc 3` (holding, default) or `-fc 4` (input). Any other function code is refused.
- `-start` uses the template's numbering (PM5500: one_based, wire = register - 1). `-addressing zero_based` or `one_based` overrides it and is required when no template is given.
- A range longer than the template's `max_block` (at most 125) is split into several requests. When a request gets exception 02 (illegal data address) it is halved until the readable registers are told apart from the unreadable ones; unreadable registers show `exception 0x02 (illegal data address)` in the READ column.
- `-csv FILE` and `-json FILE` also write the dump to a file.

Example (simulator, trimmed):

```
REG   WIRE  HEX     DEC    POINT                VALUE     UNIT  READ                                   NOTE
3030  3029  0x4364  17252  v_bn (word 1/2)      228.7329  V     ok
3031  3030  0xBB9F  48031  v_bn (word 2/2)                      ok
3034  3033  ----    -                                           exception 0x02 (illegal data address)
3036  3035  0x4365  17253  v_ln_avg (word 1/2)  229.1913  V     ok
```

This replaces the "generic Modbus tool" in the raw-read steps (for example 4.1 below): read the two registers of a voltage and compare the HEX column with the table in 4.1.

### Commissioning report: `collector.exe commission`

Reads every block once (as the collector reads it), the template's identity registers once, and every point the template defines (`-samples N` times, default 1, `-interval` apart), one request per point. It marks each value PASS, FAIL or WARNING against the owner's limits and writes the report:

Below, `230` and `400` are the nominal line-to-neutral and line-to-line volts of the site. **Give both `-nominal-voltage` and `-nominal-voltage-ll`: a PASS needs both.** Replace the names, the device id (`mtr-10`) and the folders with your own.

**Every PM5500 run ends INCOMPLETE (exit code 3)** until the register numbers checked on the bench meter (serial number, CT/PT ratios, wiring mode, per-phase PF) are in the template. That is expected and is not a fault at the site.

**On an installed site** (install folder `C:\ProgramData\QtecEMS`), in an **administrator PowerShell**. Use full paths everywhere: `ems-cli.ps1` changes to the API folder before it runs, so a short file name would be looked for there.

```powershell
New-Item -ItemType Directory -Force C:\Commissioning | Out-Null
$collector = 'C:\ProgramData\QtecEMS\bin\collector.exe'
& $collector stop
& $collector commission -config C:\ProgramData\QtecEMS\config\site.yaml -device mtr-10 -nominal-voltage 230 -nominal-voltage-ll 400 -feeder importing -samples 2 -interval 60s -engineer "A. Name" -engineer-role "Commissioning engineer" -client-rep "B. Name" -client-rep-role "Plant manager" -out C:\Commissioning\mtr-10.md -json C:\Commissioning\mtr-10.json
& $collector start
C:\ProgramData\QtecEMS\bin\ems-cli.ps1 commissioning render C:\Commissioning\mtr-10.json --pdf C:\Commissioning\mtr-10.pdf --xlsx C:\Commissioning\mtr-10.xlsx
```

Save reports outside the install folder: the collector and `commissioning render` refuse any output in its `bin`, `config`, `secrets`, `data` or `logs` folder, also with `-force`. A bare `--pdf r.pdf` is written in the folder you are in (through `ems-cli.ps1` that is the API folder), so give a full path.

If PowerShell refuses to run the script, run `Set-ExecutionPolicy -Scope Process Bypass` in that window first.

**From the source code**, in PowerShell, starting in the repository folder, with your site config at `edge\collector\config\site.yaml`. If the installed collector service runs on the same PC, stop it first and start it again afterwards. Build the program and run it (`go run` would hide exit codes 2 and 3 behind its own code 1):

```powershell
pnpm --filter "@qtech-ems/contracts" build
pnpm --filter "@qtech-ems/api" build
New-Item -ItemType Directory -Force C:\Commissioning | Out-Null
Set-Location edge\collector
go build -o C:\Commissioning\collector.exe ./cmd/collector
C:\Commissioning\collector.exe commission -config config\site.yaml -device mtr-10 -nominal-voltage 230 -nominal-voltage-ll 400 -feeder importing -samples 2 -interval 60s -engineer "A. Name" -engineer-role "Commissioning engineer" -client-rep "B. Name" -client-rep-role "Plant manager" -out C:\Commissioning\mtr-10.md -json C:\Commissioning\mtr-10.json
Set-Location ..\..\apps\api
node dist\cli.js commissioning render C:\Commissioning\mtr-10.json --pdf C:\Commissioning\mtr-10.pdf --xlsx C:\Commissioning\mtr-10.xlsx
Set-Location ..\..
```

`commissioning render` (the API's command line; it reads no database and talks to no meter) makes the **PDF for the client** and the **Excel file for the data** from the JSON. The Markdown (`-out`) and the CSV (`-csv`) stay for internal use. It refuses to overwrite a file without `--force`. With `--force` it writes both new files beside the old ones first and then swaps them in; if one cannot be written (open in Excel, read-only, a folder), it says so and the old files stay. A JSON file that says PASS but holds a required check that was not run, a failed point or a failed read (for example one written by an older collector) is printed as INCOMPLETE or FAIL, never PASS.

The limits (owner answer 126) are fixed in the program:

| Check | Limit | Needs from the engineer |
|---|---|---|
| Voltage against nominal | within +/-10% of nominal (L-N tags `v_an`, `v_bn`, `v_cn`, `v_ln_avg`; L-L tags `v_ab`, `v_bc`, `v_ca`, `v_ll_avg`) | `-nominal-voltage V` (L-N) and `-nominal-voltage-ll V` (L-L), both for a PASS; there is no default. A phase that gave no value leaves the check NOT CHECKED |
| Voltage balance | each phase within 2% of the phase average | nothing |
| Frequency | 49.5 to 50.5 Hz | nothing |
| Per-phase kW sign (CT polarity) | `p_a`, `p_b`, `p_c` not negative on an importing feeder (negative means a reversed CT or CT/PT phase mix-up). A phase whose current is below 5 % of the CT primary shows NOT VERIFIED (low load): CT polarity can only be proven under load. While the CT primary is not known, only a meter at exactly zero kW shows NOT VERIFIED (no load). A phase with exactly 0 kW also shows NOT VERIFIED, whatever its current: it proves nothing about direction. With a known CT primary, a phase whose current was not read shows NOT VERIFIED (current not known); a phase with no kW value leaves the check NOT CHECKED | `-feeder importing`; there is no default |
| Per-phase power factor | `pf_a`, `pf_b`, `pf_c` within 0.1 of each other, on the phases that carry load; the same low-load rule as CT polarity | the template must list those points |
| Serial number, CT/PT ratio, wiring mode | read from the meter; compare with the meter screen and drawing. NOT CHECKED while the template has no register for them, when a CT or VT value is 0 or less, or the serial number is 0. A wiring mode of 0 is a real setting | the template `identity:` keys `serial_number`, `ct_primary`, `ct_secondary`, `vt_primary`, `vt_secondary`, `wiring_mode` |
| Current THD (optional) | `thd_i_*` above 100 % is a WARNING. A phase whose current is below 10 % of the CT primary shows "not applicable (light load)". While the CT primary is not known, nothing is skipped and the report says so | nothing |
| Voltage THD level (optional) | no limit: shown only. A value above 100 % is a reading error and fails under Impossible values | nothing |
| Impossible values (owner answer 131) | negative energy counter, negative voltage, current, frequency or THD, THD of voltage above 100 %, PF beyond +/-1 | nothing |

With `-samples N` every reading is judged: one bad reading fails that check, and the detail says which reading. A check whose input is missing is shown as NOT CHECKED, and a check that cannot prove anything at low load as NOT VERIFIED; neither is ever a PASS. **Required** checks decide the result: communication (every read works), serial number, CT/PT ratio, wiring mode, voltage level and balance, frequency, CT polarity, per-phase PF, and a value for the kWh counter and the total kW. **Optional** power quality checks (current THD, voltage THD level) are shown and never change it. The overall result is FAIL when any value fails or is impossible, or when any read failed. Otherwise it is INCOMPLETE when any required check is NOT CHECKED or NOT VERIFIED, and PASS only when every required check ran and passed. FAIL always wins over INCOMPLETE. When register numbers are missing, the top of the report says "INCOMPLETE: register numbers not configured for: ...", so it is not mistaken for a site fault.

The report has a column **Value on meter screen** (empty, for the engineer to write in), the meter identity (serial number, CT/PT ratios, wiring mode) (read from the meter for templates that list them in an `identity:` section, otherwise empty rows to write in, with rows for the exact meter model and firmware), and a **Sign-off** section (engineer, client representative, signature, date). Sign-off text is free, but a name needs its role and a role needs its name: `-engineer NAME -engineer-role TEXT`, `-client-rep NAME -client-rep-role TEXT`; one without the other is refused before the meter is read (owner F6). The PM5500 template does not list identity registers yet; until it does, write them from the meter screen in the empty rows. The report section "Not decided by this report" lists what stays with the engineer.

If the meter stops answering, the command stops after `-max-comm-failures` communication failures in a row (default 3, `0` = never) and marks the remaining points `skipped`. `-timeout`, `-retries`, `-inter-request-delay` and `-unit` override the connection settings for one run.

**What to do next.** No answer: check power, unit id, IP or baud and parity, then A/B wiring. "Illegal data address" on many blocks: wrong meter type or template; compare the model on the label. One phase at 0 V: check that phase's fuse and voltage lead. Negative kW: see section 4.6 below. Then run the check again.

The PM5500 gap at registers 21336-21337 is no longer a failure: the template reads the THD registers as two blocks (`thd_a` 21300-21335 and `thd_b` 21338-21339) that skip it (owner answer 130).

A point the meter answers with no value (a "not available" sentinel, NaN or Inf) counts as a good read; the report says "N points gave no value: ..." under Summary (Markdown) and in the notes (PDF and Excel). Look at that line before signing.

**kWh and total kW**: a run with no value for `e_act_del` or `p_total`, or with a template that lacks one of them, is INCOMPLETE; the check "kWh and total kW values" names it. The line can pass only with at least two readings (`-samples 2` or more; the default of 1 is always NOT VERIFIED). There is load when the total kW or any phase kW is not zero, also when it is negative. A counter that stands still under load is NOT VERIFIED, and it is judged only after enough time for two steps of its register at the measured load: before that the line says "read again after N min", and N goes into `-interval` (example: `-interval 24m`). The commands above use `-interval 60s`, which is enough for a counter in Wh (the PM5500 template) from 0.12 kW up; a counter in whole kWh at 5 kW needs 24 minutes. A reading lower than the one before it is NOT VERIFIED (reset, rollover or fault). A value outside the template's own range is NOT CHECKED. None of these is a fail. When total and phase kW all read zero the movement is not judged: the line can pass and its detail says so.

**A 3-wire meter that gives no phase-to-neutral values can never reach PASS**: the line-to-neutral voltage checks stay NOT CHECKED.

Not decided by this report (the same section name is in the report): whether the serial number, CT/PT ratios and wiring mode are correct (the engineer compares them with the meter screen and the site drawing), and whether the `verify: true` flags can be cleared. These faults can pass every check, so look for them by hand: a kWh counter that stands still, has the wrong scale, or counts in 'received' instead of 'delivered' (compare it with the meter screen, twice, under load); all three CTs moved by one phase; a kW scale 1000 times too high; a total kW that does not fit the three phases; a current far above the CT primary; a very small kW (close to, but not exactly, zero); a wiring mode code that is not in the maker's list.

**Before signing**, write the meter's Max kW from EMS Setup on the report line "Max kW set in the EMS: ____ kW".

---

# Worked example: Schneider PM5560

This is the full checklist for the first meter, the Schneider PM5560 (PM5500 series), with every number and screen name. The numbered parts below ("section 2", "4.1" and so on) are the parts of this example, not Steps A to D above. Step C check 1 is example 4.1, check 2 is 4.2, check 4 is 4.3, check 5 is 4.4, check 6 is 4.5, check 7 is 4.6, check 8 is 4.7 and check 10 is 4.8.

All 44 tags of the template come from the public Schneider register list and are still marked `verify: true` in the template. This test is what clears those flags.

Note: many of the 44 tags (the ones marked ALL in the legend below) are only visible on the older v1 screen; the normal layout does not list them. The exact number was not counted for this sheet.

### 1. Before you start (PM5560)

**You need**

- A laptop with the EMS collector installed (Windows service `QtechEmsCollector`, see `edge/collector/README.md`), the EMS web page reachable, and permission to edit the collector site config file.
- Either a USB-RS485 adapter (collector connection type `modbus_rtu`) or the site's Ethernet-to-RS485 gateway (connection type `modbus_rtu_over_tcp`).
- The PM5560 user manual and the Schneider public Modbus register list for the PM5500 series.
- A generic Modbus master tool that can read holding registers (function 3) and show raw register values in hex. The repository does not contain a raw-register read tool of its own. The collector itself is read-only and never writes to a meter.
- A pen. Every step has a Pass/Fail box.

**Safety**

- Only a qualified person works on live panels. Follow the site's lock-out and PPE rules.
- **Never open a CT secondary circuit while the primary is carrying current.** Use the shorting block or shut the load down first. If a CT has to be reversed (section 4.6), a qualified person does it with the CT secondary shorted or the circuit de-energised.
- Do not change meter setup values (CT, PT, wiring, demand) unless the owner agrees, and write the old value down first.

**How long it takes**

About 2 to 3 hours at the panel for sections 2 to 4 (4.1 to 4.7), plus the 24-hour kWh test (4.8), which needs the meter read once at the start and once exactly one day later. Plan the 24-hour test so it ends just after a midnight in Pakistan time (see 4.8).

### 2. Setup facts to record first

Fill this in before any test. The right-hand column says where the EMS holds the value.

| Item | Value (write it here) | Where it lives |
|---|---|---|
| Meter model (expect PM5560) | | Meter label. The EMS template is called `schneider_pm5500` (model PM5500). |
| Meter firmware version | | Meter display (see manual). Not configured in the EMS. |
| Meter serial number | | Meter label. Not configured in the EMS. |
| Modbus slave id (unit id) | | Meter comms setup, and `unit_id` in the collector site config (`devices:` list). Must be 1 to 247 and unique on the bus. The device page in the EMS shows it under DIAGRAMS > Meter List > meter > tab Setup, row "Modbus address (unit ID)". |
| Baud rate | | `baud` in the collector site config, connection entry. Allowed 1200 to 115200. The shipped RS485 example uses 19200. |
| Parity | | `parity`: `none`, `even` or `odd`. Shipped example: `even`. |
| Data bits | | `data_bits`: must be exactly `8`. |
| Stop bits | | `stop_bits`: `1` or `2`. Shipped example: `1` (so 8E1 at 19200). |
| COM port | | `serial_port` in the connection entry, for example `COM3` on Windows or `/dev/ttyUSB0` on Linux. One serial port is ONE connection: list every meter on that line as a device of the same connection, each with its own `unit_id`. Two connections on the same port are refused at start-up. |
| CT ratio (primary / secondary) | | Meter setup only. **Not configured in the EMS.** The template has no scaling, so the EMS shows exactly what the meter reports. |
| PT (VT) ratio, or "direct connect" | | Meter setup only. **Not configured in the EMS.** |
| Wiring mode (3-wire or 4-wire) and number of CTs | | Meter setup only. **Not configured in the EMS.** It decides which THD tags are valid (section 4.5). |
| Meter demand method and interval | | Meter setup only. **Not configured in the EMS** (section 4.3). |
| EMS meter name / id used in the page address | | Shown on the Meter List card. |

Where the collector config is, in practice: the file passed to `collector.exe run -config <path>`; for the installed service it is the path stored by `collector.exe install`. Start from `edge/collector/config/site.rtu.example.yaml` (USB adapter) or `site.rtu-over-tcp.example.yaml` (gateway).

### 3. Tag-by-tag table (44 tags)

**Count check.** The template `edge/collector/templates/schneider_pm5500.yaml` lists **43 register tags** (5 currents, 8 voltages, 6 powers, power factor, frequency, 8 energy counters, 2 demand, 12 THD). The collector adds one computed tag, `pf_total_lead`, so each meter has **44 tags**. Rows below: 43 + 1 = 44.

**Addressing rule (from the template and `docs/collector-design.md`).** The template says `addressing: one_based`. The "Register" number written in the template is the number printed in the Schneider register list. The collector sends **that number minus 1** on the wire. So register 3000 is sent as 2999. Most Modbus tools show either "register number" (1-based) or "wire address" (0-based); know which yours does (see 4.2).

**Data types and word order.** Template-wide: `word_order: big_endian`, i.e. ABCD. A `float32` occupies 2 registers, high word first. An `int64` occupies 4 registers, high word first. `pf4q` is a float32 with the Schneider four-quadrant power-factor transform (see 4.1).

**Read blocks** (one request per block; Modbus function 3): `basic` registers 3000 to 3111 (fast, 2 s by default), `energy` 3204 to 3251 (slow, 60 s by default), `demand` 3764 to 3771 (slow), `thd` 21300 to 21339 (slow). Rates are the collector defaults; the site config may override them (`polling.fast`, `polling.slow`). Slow values therefore refresh about once a minute.

**Where to read it on the EMS (legend).**

- **VA** = top menu DIAGRAMS > Meter List > click the meter's card > tab "Volts / Amps".
- **PQ** = same device page > tab "Power Quality".
- **ED** = same device page > tab "Energy & Demand".
- **ALL** = the only screen that lists every tag with its value, unit and quality. Open the same meter page in the older layout by changing the browser address to `/diagrams/devices/<meter id>?ui=v1&tab=setup`, then read the panel "Tags and live quality" (Tag, Value, Unit, Quality, Updated). Go back to the normal layout with `?ui=reset` added to any address. In ALL, a tag with a bad reading shows a dash and quality "Bad value" or "Comm fail"; the EMS never turns a missing value into 0.

**Meter display column.** The repository holds no PM5560 menu paths, so this column only names the quantity. Find the screen in the PM5560 manual and write the menu path you used in Notes.

**Units.** "EMS unit" is the unit stored from the template. Energy counters are stored in Wh / VARh / VAh and the device page shows kWh / kvarh / kVAh (divided by 1000).

Pass rule for live values: the EMS value must agree with the meter display to the display's resolution after the EMS rounding (V, A and kW to 1 decimal, PF and Hz to 2 decimals on the EMS pages). Take both readings within a few seconds, with a steady load.

#### 3.1 Instantaneous block `basic` (fast): 21 register tags + 1 computed

| Tag | Register (template -> wire) | Type, word order | EMS unit | Meter display | Where on EMS | Pass/Fail | Notes |
|---|---|---|---|---|---|---|---|
| i_a | 3000 -> 2999 | float32, ABCD | A | meter display: current phase A (I1) | VA table, row L1, "Current (A)" | [ ] | Template rejects values below 0 (shown as bad value). |
| i_b | 3002 -> 3001 | float32, ABCD | A | meter display: current phase B (I2) | VA table, row L2, "Current (A)" | [ ] | |
| i_c | 3004 -> 3003 | float32, ABCD | A | meter display: current phase C (I3) | VA table, row L3, "Current (A)" | [ ] | |
| i_n | 3006 -> 3005 | float32, ABCD | A | meter display: neutral current (IN) | VA table, row N, "Current (A)" | [ ] | If the meter does not supply it, the EMS calculates N from the three phases and labels it "calculated". Calculated is not a pass: it means the tag had no reading. |
| i_avg | 3010 -> 3009 | float32, ABCD | A | meter display: current average | VA tile "Current (avg)" | [ ] | |
| v_ab | 3020 -> 3019 | float32, ABCD | V | meter display: voltage L1-L2 | VA table, row L1, "Voltage L-L (V)" | [ ] | If the tag has no reading the EMS calculates L-L from L-N and labels it "calculated". |
| v_bc | 3022 -> 3021 | float32, ABCD | V | meter display: voltage L2-L3 | VA table, row L2, "Voltage L-L (V)" | [ ] | |
| v_ca | 3024 -> 3023 | float32, ABCD | V | meter display: voltage L3-L1 | VA table, row L3, "Voltage L-L (V)" | [ ] | |
| v_ll_avg | 3026 -> 3025 | float32, ABCD | V | meter display: voltage L-L average | VA tile "Voltage L-L (avg)" | [ ] | |
| v_an | 3028 -> 3027 | float32, ABCD | V | meter display: voltage L1-N | VA table, row L1, "Voltage L-N (V)" | [ ] | On a 3-wire (delta) meter L-N may not be available: record what you see. |
| v_bn | 3030 -> 3029 | float32, ABCD | V | meter display: voltage L2-N | VA table, row L2, "Voltage L-N (V)" | [ ] | |
| v_cn | 3032 -> 3031 | float32, ABCD | V | meter display: voltage L3-N | VA table, row L3, "Voltage L-N (V)" | [ ] | |
| v_ln_avg | 3036 -> 3035 | float32, ABCD | V | meter display: voltage L-N average | ED "Min / max today" row "Voltage L-N (avg)" (min, max, average of today); ALL for the live value | [ ] | |
| p_a | 3054 -> 3053 | float32, ABCD | kW | meter display: active power phase A | ALL only | [ ] | Signed. A negative value on one phase points at a reversed CT on that phase (4.6). |
| p_b | 3056 -> 3055 | float32, ABCD | kW | meter display: active power phase B | ALL only | [ ] | |
| p_c | 3058 -> 3057 | float32, ABCD | kW | meter display: active power phase C | ALL only | [ ] | |
| p_total | 3060 -> 3059 | float32, ABCD | kW | meter display: active power total | VA tile "Power" | [ ] | Signed (no minimum in the template). |
| q_total | 3068 -> 3067 | float32, ABCD | kVAR | meter display: reactive power total | ALL only | [ ] | Signed. |
| s_total | 3076 -> 3075 | float32, ABCD | kVA | meter display: apparent power total | ALL only | [ ] | Template rejects values below 0. |
| pf_total | 3084 -> 3083 | pf4q (float32 with four-quadrant transform), ABCD | (none) | meter display: power factor total | VA tile "Power factor"; PQ tile "Power factor" | [ ] | Range -1 to 1 after the transform; outside it is a bad value. See 4.1 for the meaning of the raw number. |
| pf_total_lead | computed, no register (comes from the same read as 3084) | computed: 1 = leading, 0 = lagging or unity | (none) | meter display: power factor lead/lag indication (see manual) | ALL only ("Power factor lead flag") | [ ] | Compare the 1/0 against the meter's lead/lag symbol. Recorded with pf_total. |
| freq | 3110 -> 3109 | float32, ABCD | Hz | meter display: frequency | VA tile "Frequency"; PQ tile "Frequency" | [ ] | Template accepts 42 to 70 Hz only. |

#### 3.2 Energy counters, block `energy` (slow): 8 tags

All int64, ABCD (4 registers, high word first). Counters. The "not available" marker for int64 is 0x8000000000000000 and is shown as a bad value. Raw units on the wire are Wh, VARh and VAh.

| Tag | Register (template -> wire) | Type, word order | EMS unit | Meter display | Where on EMS | Pass/Fail | Notes |
|---|---|---|---|---|---|---|---|
| e_act_del | 3204 -> 3203 | int64, ABCD | Wh (shown as kWh) | meter display: active energy delivered (import) | ED tile "Active energy, meter total" | [ ] | This is the counter the EMS uses for all "kWh today / month" figures. |
| e_act_rec | 3208 -> 3207 | int64, ABCD | Wh (shown as kWh) | meter display: active energy received (export) | ALL; also used inside ED tile "Net active energy, meter total (import - export)" | [ ] | Should stay flat on a normal load. Growing = reversed CT (4.6). |
| e_react_del | 3220 -> 3219 | int64, ABCD | VARh (shown as kvarh) | meter display: reactive energy delivered | ED tile "Reactive energy, meter total" | [ ] | |
| e_react_rec | 3224 -> 3223 | int64, ABCD | VARh (shown as kvarh) | meter display: reactive energy received | ALL | [ ] | |
| e_app_del | 3236 -> 3235 | int64, ABCD | VAh (shown as kVAh) | meter display: apparent energy delivered | ED tile "Apparent energy, meter total" | [ ] | |
| e_app_rec | 3240 -> 3239 | int64, ABCD | VAh | meter display: apparent energy received | ALL | [ ] | ALL shows this one in raw VAh (only Wh and VARh are divided by 1000 there). |
| e_app_sum | 3244 -> 3243 | int64, ABCD | VAh | meter display: apparent energy delivered + received | ALL | [ ] | Counter. Should equal e_app_del + e_app_rec. |
| e_app_net | 3248 -> 3247 | int64, ABCD | VAh | meter display: apparent energy delivered - received (net) | ALL | [ ] | Signed net value, not a counter. Should equal e_app_del - e_app_rec. |

#### 3.3 Demand, block `demand` (slow): 2 tags

| Tag | Register (template -> wire) | Type, word order | EMS unit | Meter display | Where on EMS | Pass/Fail | Notes |
|---|---|---|---|---|---|---|---|
| p_dmd_present | 3766 -> 3765 | float32, ABCD | kW | meter display: present demand, active power | ALL only. (The ED tile "Peak demand today" is NOT this register; see 4.3.) | [ ] | Used by the demand/MDI alarms. |
| p_dmd_peak | 3770 -> 3769 | float32, ABCD | kW | meter display: peak demand, active power | ALL only | [ ] | A fall of more than 50 % in this value is logged by the EMS as a "demand reset" and shown on ED as "Demand last reset". |

#### 3.4 Total harmonic distortion, block `thd` (slow): 12 tags

All float32, ABCD, percent, THD-F (fundamental based), accepted range 0 to 100. The template says there is no current-average THD register. Any value outside 0 to 100, or "not available" (NaN), is stored as a bad value.

| Tag | Register (template -> wire) | Type, word order | EMS unit | Meter display | Where on EMS | Pass/Fail | Notes |
|---|---|---|---|---|---|---|---|
| thd_i_a | 21300 -> 21299 | float32, ABCD | % | meter display: current THD phase A | ALL; PQ tile "THD (V / I)" shows the mean of A, B, C | [ ] | |
| thd_i_b | 21302 -> 21301 | float32, ABCD | % | meter display: current THD phase B | ALL; PQ tile | [ ] | |
| thd_i_c | 21304 -> 21303 | float32, ABCD | % | meter display: current THD phase C | ALL; PQ tile | [ ] | The EMS current THD is shown only when all three of A, B, C have a value. |
| thd_i_n | 21306 -> 21305 | float32, ABCD | % | meter display: neutral current THD | ALL | [ ] | Expected not available on 3-wire. |
| thd_v_ab | 21322 -> 21321 | float32, ABCD | % | meter display: voltage THD L1-L2 | ALL | [ ] | |
| thd_v_bc | 21324 -> 21323 | float32, ABCD | % | meter display: voltage THD L2-L3 | ALL | [ ] | |
| thd_v_ca | 21326 -> 21325 | float32, ABCD | % | meter display: voltage THD L3-L1 | ALL | [ ] | |
| thd_v_ll | 21328 -> 21327 | float32, ABCD | % | meter display: voltage THD L-L average | ALL; PQ tile voltage value when L-N is not available | [ ] | |
| thd_v_an | 21330 -> 21329 | float32, ABCD | % | meter display: voltage THD L1-N | ALL | [ ] | Expected not available on 3-wire. |
| thd_v_bn | 21332 -> 21331 | float32, ABCD | % | meter display: voltage THD L2-N | ALL | [ ] | Expected not available on 3-wire. |
| thd_v_cn | 21334 -> 21333 | float32, ABCD | % | meter display: voltage THD L3-N | ALL | [ ] | Expected not available on 3-wire. |
| thd_v_ln | 21338 -> 21337 | float32, ABCD | % | meter display: voltage THD L-N average | ALL; PQ tile voltage value (first choice) | [ ] | Expected not available on 3-wire. Registers 21336 and 21337 are a gap that the meter does not answer; the template reads THD as two blocks (`thd_a`, `thd_b`) around it, so no read touches it and no `block_split` event is raised. |

Row count check: 3.1 has 22 rows (21 register tags + `pf_total_lead`), 3.2 has 8, 3.3 has 2, 3.4 has 12: 22 + 8 + 2 + 12 = 44.

### 4. Specific checks

#### 4.1 Word order and data type (raw read of one register)

Goal: prove the meter really sends float32 high word first (ABCD), which is what the template assumes (`word_order: big_endian`).

Steps:

1. With the collector service stopped (so two masters never share the bus: `collector.exe stop`), connect `collector.exe dump` (see "Commissioning help" above) or your generic Modbus tool to the meter with the same unit id, baud, parity and stop bits as section 2. Function 3, read holding registers.
2. Read the two registers of a voltage that is easy to know, for example `v_ln_avg` (Schneider register 3036, wire 3035) or frequency (3110, wire 3109). Show the result in hex.
3. Write down the two 16-bit words you see, first word then second word.
4. Compare with the meter display.

Worked example (IEEE-754 single precision):

| Value | Correct as ABCD (what the template expects) | Words swapped (CDAB) |
|---|---|---|
| 230.0 V | `4366 0000` (0x43660000) | `0000 4366` |
| 230.5 V | `4366 8000` | `8000 4366` |
| 50.0 Hz | `4248 0000` (also used in `docs/modbus-slave-setup.md`) | `0000 4248` |

How to tell if words are swapped: if the first word is small or zero and the second word looks like a normal float high word (4366, 4248, 4348...), the meter is sending the low word first. Reading `0000 4366` as ABCD gives a number so tiny it is effectively 0, and the EMS would show absurd values. A byte-swapped read shows words like `6643` instead of `4366`.

Power factor (`pf_total`) raw number: the meter sends the Schneider four-quadrant value. The collector converts it: raw above 1 means PF = 2 - raw, leading; raw below -1 means PF = -2 - raw, leading; otherwise PF = raw, lagging or unity; more than 2 either way is a bad value. Check by hand: raw 1.05 means PF 0.95 leading; raw 0.95 means PF 0.95 lagging.

Not-available markers the collector treats as bad value: float32 `FFC0 0000`; int64 `8000 0000 0000 0000`.

Int64 counter example (from the repo): 1,234,567 Wh is `0000 0000 0012 D687` high word first. A swapped read shows `D687 0012 0000 0000`.

If the order is wrong: do not guess in the field. The order is a template property; report the observed words to the developer and keep this item failed. The collector, template and decode code are not changed by this checklist.

Pass: the two raw words, assembled as ABCD, equal the value on the meter display (to display resolution) for both a float32 tag and one int64 counter.

#### 4.2 one_based addressing

What the setting means: the template numbers (3000, 3110, 3204, ...) are the Schneider register-list numbers. The collector subtracts 1 before sending. So the first register of the basic block goes on the wire as 2999.

Check 1 (without a meter): run `collector.exe validate -config <path>` on the laptop. It prints the poll plan with each block's wire start and count. Expect `basic` to start at 2999 (count 112), `energy` 3203 (48), `demand` 3763 (8), `thd` 21299 (40). If you see 3000, 3204, 3764, 21300 the template is being read as zero based. (The exact print layout was not run for this document; check the numbers, not the format.)

Check 2 (on the meter): with your Modbus tool, find out whether it counts from 0 or from 1 (many tools have a "PLC addresses / base 1" option; see `docs/modbus-slave-setup.md`). Read frequency, which is the 2-register pair Schneider 3110 and 3111 (wire 3109 and 3110).

- Correct offset: the pair reads as a clean 50-ish value (for example `4248 0000`, 50.0 Hz).
- Off by one (starting one register late): you get the second half of the frequency followed by whatever sits in the next register, which gives a meaningless number. Off by one in the other direction gives the previous register's second half plus the first half of frequency. Either way the result is garbage, not 50.

Pass: the read at the template's number minus 1 gives the right value, and the read one register away gives garbage.

Do not type 43110 or 403110: some tools and manuals add a "4x" prefix; enter the plain number.

#### 4.3 Demand setting

What the repo says and does not say:

- The EMS reads two demand registers: present demand `p_dmd_present` (register 3766) and peak demand `p_dmd_peak` (register 3770), from the block starting at 3764. The setup guide `docs/modbus-slave-setup.md` calls this block "demand channel 1".
- **The phrase "Active Power Total" for the demand source is not stated anywhere in the repo's template or docs.** It is therefore **not configured in the EMS**; the EMS cannot tell which quantity the meter uses for its demand channel 1. Confirm in the Schneider register list that registers 3766 and 3770 are the active-power demand present and peak values, and confirm on the meter that the demand channel behind them is set to active power total (kW).
- The demand method (sliding block, fixed block, rolling block, thermal) and the interval length are meter settings. Set them on the meter in its demand setup menu (the exact menu path is not in the repo; see the PM5560 manual). Write them down in section 2.
- The EMS's own "Peak demand today" and "Peak demand this month" tiles on the Energy & Demand tab are **not** read from the meter demand registers. They are calculated from the kW trend: the highest kW seen in each fixed 15-minute slot (slots aligned to the clock), and the day's highest slot. So that tile is an instantaneous-load peak, and it can be higher than the meter's averaged peak demand. For a fair comparison set the meter's demand interval to 15 minutes, and compare the meter's peak demand with `p_dmd_peak` in ALL, not with the "Peak demand today" tile.

Steps:

1. Note the meter's demand method and interval. Set the meter's demand interval and method (block or rolling) to match the utility bill, read off the utility meter or the bill; do not assume 15 or 30 minutes.
2. Hold a steady load for at least two intervals if you can.
3. Compare the meter's present demand with `p_dmd_present` (ALL), and the meter's peak demand with `p_dmd_peak` (ALL).
4. On ED, note "Peak demand today" and "15-minute demand profile today". Write down how it differs.

Pass: `p_dmd_present` and `p_dmd_peak` in ALL match the meter's demand display (allowing for the 60 s refresh of the slow block); the difference with the ED "Peak demand today" tile is understood and written in Notes.

#### 4.4 CT ratio, PT ratio and wiring mode (V, A, kW on each phase)

The EMS has no CT, PT or wiring settings. It shows what the meter reports, so these checks prove that the meter is set up correctly and that the EMS shows the meter's numbers unchanged.

Steps:

1. Record CT ratio, PT ratio and wiring mode (section 2).
2. With the load steady, read on the meter display and on the EMS at the same moment: voltage L1-N, L2-N, L3-N (or L-L on 3-wire), current I1, I2, I3, active power per phase and total.
3. Cross-check with an independent clamp meter or a known load if you have one. The primary current from the clamp meter should match the meter display.
4. EMS screens: VA for V and A per phase and kW total; ALL for p_a, p_b, p_c.

Pass: EMS and meter agree on every line within display rounding (V and A to 1 decimal, kW to 1 decimal on VA); and the meter agrees with the independent reading within the meter's accuracy class. If the EMS equals the meter but both differ from the clamp meter by a fixed factor, the CT or PT ratio on the meter is wrong: fix it on the meter, not in the EMS.

Sign check: with a normal load, p_a, p_b, p_c and p_total should be positive. A phase where only one of them is negative points at that phase's CT (see 4.6).

#### 4.5 THD on 3-wire versus 4-wire

What the template says: "N/L-N rows are N/A (NaN) on 3-wire wiring; the decoder reports that as bad_value."

On a **3-wire** meter, expect these tags to be not available and shown in the EMS as a dash (quality "Bad value" in ALL), never as 0:

- thd_i_n
- thd_v_an, thd_v_bn, thd_v_cn
- thd_v_ln

These tags should still carry real numbers on 3-wire: thd_i_a, thd_i_b, thd_i_c, thd_v_ab, thd_v_bc, thd_v_ca, thd_v_ll.

What the EMS shows on the Power Quality tab, tile "THD (V / I)": for voltage it uses thd_v_ln first, then the average of thd_v_an/bn/cn, then thd_v_ll, then the average of thd_v_ab/bc/ca, so on 3-wire it falls back to the L-L value. For current it needs all three of thd_i_a, thd_i_b, thd_i_c. If the meter reports no THD at all, the tile shows a dash with the badge "Not measured". A dash on any single value is correct; a literal 0 for an N/A tag would be a fault, so report it.

Not stated in the repo: whether `i_n`, `v_an`, `v_bn`, `v_cn` also read N/A on a 3-wire meter (the repo only says so for THD). Write down what you see.

Steps:

1. Note the wiring mode on the meter.
2. In ALL, read the 12 THD tags. Mark each as value or dash.
3. Compare each valid value with the meter's THD screen.
4. If you can, repeat after the wiring mode is changed on the meter (only with the owner's agreement and the meter supplier's procedure).

Pass: on 3-wire, the five tags above are dashes and the other seven agree with the meter; on 4-wire, all 12 agree with the meter. No N/A tag appears as 0.

#### 4.6 Inverted CT (kWh going into received instead of delivered)

What it looks like:

- Negative p_total (VA tile "Power" shows a negative kW) with a normal load, or a negative p_a, p_b or p_c on one phase.
- `e_act_rec` (active energy received) grows while `e_act_del` stays flat.
- The meter display agrees with the EMS (the EMS is not wrong; it reports the meter).

What the EMS shows meanwhile:

- Every "kWh today", "kWh this month" and "Energy by meter" figure is built from `e_act_del` only, so it stays at or near 0 while the real consumption is going into `e_act_rec`. This is a silent under-count, not an error message.
- The ED tile "Net active energy, meter total (import - export)" goes negative, since it is delivered minus received.
- Power factor and demand may also look wrong.

How to check:

1. Note `e_act_del` and `e_act_rec` (ED tile "Active energy, meter total" and ALL).
2. Run a normal load for 10 to 15 minutes.
3. Note both again. `e_act_del` must grow; `e_act_rec` must not.

Fix: a qualified person swaps the CT secondary leads on the reversed phase (with the secondary shorted or the circuit de-energised; never open a live CT secondary), or, if the meter has a setting for CT polarity or power-flow direction, corrects it there. The exact meter setting is not in the repo; see the manual. The EMS has no setting for this and does not flip signs itself.

Pass: with a normal load, p_total and every phase power are positive, `e_act_del` grows and `e_act_rec` stays flat.

#### 4.7 RS485 on a real COM port

Cabling (from the shipped example config `edge/collector/config/site.rtu.example.yaml`):

- One shared 2-wire bus, one request at a time. Daisy-chain only: A to A, B to B, shield to shield. No stars or stubs.
- Shielded twisted pair. **Ground the shield at one end only.**
- Terminate the two physical ends of the bus with 120 ohm. No other terminators.
- One bias (pull-up / pull-down) pair for the whole bus, normally in the adapter.
- Every device uses the same baud, parity and stop bits and a unique unit id.
- Shipped example settings: 19200 baud, even parity, 1 stop bit (8E1), `timeout: 1s`, `retries: 2`, `inter_request_delay: 20ms` (keep it at least 3.5 character times, about 2 ms at 19200).
- The collector never writes to the meter (read-only, function codes 3 and 4 only).
- **One serial line = one connection with several devices.** Do not add a second `connections:` entry for the same `serial_port` (`COM3` and `com3` count as the same port); the collector refuses to start and says so.
- **Dead meter on the line (`offline_probe_interval`).** When a once-a-minute block that used to answer gets no answer for the first time, the meter is asked for nothing else until its main block has been read again. A meter is marked "communication lost" after **3 failed poll cycles in a row** (one failed read of its first block, after its retries, is one cycle; a single answer resets the count). A silent meter is then probed with one request every `offline_probe_interval`, **30 s by default on an RS-485 line** (`modbus_rtu`, `modbus_rtu_over_tcp`) and every polling cycle on direct `modbus_tcp`. Set `0s` to probe every cycle. A value above 5 minutes, or a `timeout` as long as `polling.fast`, makes `validate` and the service log print a warning. When **every** meter on one connection (two or more) is offline, the collector records one `line_down` event for the connection and checks the whole line every 30 s; the first meter that answers records `line_restored`. A collector start also records a start report (`line_restored` with `start`) for each multi-meter connection. The API reads it as "line state unknown", not "restored": an open line alarm stays and its meters stay folded until a meter of the line answers, a new `line_down` confirms it, or 3 minutes pass without one (then it ends). A connection that a start leaves out is treated as removed or renamed. This assumes one collector per database. While a line is down the API raises one "Line or gateway down" alarm and does not raise the "communication lost" or "Data health" alarm of its meters; ones already active are folded into it (suppressed) and count again if the line returns with a meter still offline. Trade-off: if the whole line is down, every meter stays blank for up to that interval after the line returns. Two connections to the same gateway (`host:port`) are refused at start-up.

Which A/B terminal is which differs between adapters and meters; the repo does not say. If the meter does not answer, swap A and B at one end (de-energised or on the low-voltage communication terminals only, per the manual).

Pointing the collector at the COM port:

1. Open the collector site config (the file the service was installed with).
2. In the `connections:` entry, set `type: modbus_rtu`, `serial_port: COM3` (use your real port from Windows Device Manager), `baud`, `data_bits: 8`, `parity`, `stop_bits` as in section 2. For a gateway use `type: modbus_rtu_over_tcp` with the gateway's `host` and `port` instead (serial settings are then not allowed in the entry).
3. In `devices:` set the meter's `unit_id`, `connection` (the connection's id) and `template: schneider_pm5500`.
4. Check: `collector.exe validate -config <path>`. It must say valid and print the poll plan; on a mistake it prints `INVALID: ...` and exits with 1.
5. Restart the service (name `QtechEmsCollector`, display name "Q-Tech EMS Collector"): `collector.exe stop` then `collector.exe start`, in an administrator terminal. `collector.exe status` prints running, stopped or not installed.
6. Check the collector health on the laptop itself (`http://127.0.0.1:9108/healthz`, loopback only, by default) and the collector log (`logs/collector.log` next to the config, JSON lines).

What "meter offline" looks like in the EMS:

- DIAGRAMS > Meter List: the card for the meter shows an "Offline" pill, "Power" and "Energy today" show dashes, and the line under the card says "Last seen <date time> (<time> ago)", or "Never connected" if nothing has ever been stored.
- The device page header shows the same state. The older state label reads "Comm fail since HH:MM" for a meter that worked before.
- DIAGRAMS > Communications: the meter is drawn as offline (a "!" icon, hatching and the word "Offline").
- In ALL, each tag shows a dash with quality "Comm fail" (never 0).
- An alarm "comm loss" is raised if that alarm rule is switched on in ALARMS (not verified in this check).

Test it: (a) unplug the A or B wire at the meter and wait about a minute: the meter must go Offline (how fast depends on the site config, `polling.stale_factor`, default 3, and the polling rates; the exact time was not measured, so write down how long it took); (b) reconnect: it must return to Online and the slow tags (energy, demand, THD) must come back within about a minute (the collector re-reads slow blocks immediately after a recovery).

Pass: the meter goes Online on the real COM port with all 44 tags updating, goes Offline when the cable is removed, and returns when it is reconnected.

#### 4.8 24-hour kWh test

Goal: the EMS daily kWh must equal the meter's own kWh counter difference over the same day.

Why Pakistan time matters: the EMS site timezone is Asia/Karachi (PKT, UTC+5, no daylight saving). "Today", "Yesterday" and daily kWh are calendar days from 00:00 to 24:00 PKT. A meter counter has no day boundary, so the test must start and end at 00:00 PKT, or you must account for the part days.

Steps:

1. Pick a PKT date D. Just before 00:00 PKT on D (or as close as you can), read the meter's kWh delivered counter (`e_act_del` equivalent, import) from the meter display. Write the value and the exact time.
2. Leave the collector running and the meter online for the whole day. Do not restart the meter or reset any counter.
3. Just after 00:00 PKT on D+1, read the same meter counter again. Write the value and the time.
4. Wait at least 10 minutes after midnight, because the daily energy is recalculated by a database job that runs every 5 minutes over the last 2 hours.
5. On the EMS open TRENDS > Energy by Meter, choose the meter, period "Yesterday" (grain: day), and read the kWh figure for day D. (Alternatively, before midnight, the ED tile "Active energy today" on the device page shows the day so far.) The EMS shows whole kWh (0 decimals) on these screens.
6. Compare: meter difference = counter at the end minus counter at the start.

Tolerance (derived from the code):

- The EMS builds a day's energy from differences between consecutive counter readings (one reading per minute slot, taken from the Wh counter), in `ems_compute_energy` (database migration 0003). Each interval is counted in the day in which it starts, so the minute across midnight lands wholly in one day.
- The EMS rounds the day's total to 3 decimals in the API and shows 0 decimals on screen. The meter display resolution is not stated in the repo; use what your display shows.
- So the allowed difference is: **1 kWh** (rounding on screen, plus meter display rounding) **plus up to 2 minutes of the load at midnight** (about average kW divided by 30, in kWh). Example: a steady 60 kW load allows 1 + 60/30 = 3 kWh. This is a derived tolerance, not measured on hardware.
- Any gap in the day (collector stopped, meter offline) shows as an incomplete day in the EMS or a larger difference. Record the outage times and repeat the test if the day was not complete. A counter reset or a counter going backwards is flagged by the EMS and contributes nothing (status "reset"), which would also cause a big difference.

Pass: |EMS day kWh minus meter counter difference| is within the tolerance above, for a day with no meter-offline period.

### 5. Sign-off

| Item | Value |
|---|---|
| Date of test (PKT) | |
| Site / panel | |
| Meter model and firmware | |
| Meter serial number | |
| Tester 1 (name, role) | |
| Tester 2 (name, role) | |
| Section 4.1 word order and data type | Pass / Fail |
| Section 4.2 one_based addressing | Pass / Fail |
| Section 4.3 demand setting | Pass / Fail |
| Section 4.4 CT, PT and wiring (V, A, kW) | Pass / Fail |
| Section 4.5 THD on 3-wire / 4-wire | Pass / Fail |
| Section 4.6 CT direction | Pass / Fail |
| Section 4.7 RS485 on a real COM port | Pass / Fail |
| Section 4.8 24-hour kWh test | Pass / Fail |
| Tags passed (of 44) | |
| Tags failed (list them) | |
| Overall result | **PASS / FAIL** |
| Signature, EE engineer | |
| Signature, owner | |

When every tag in section 3 passes, the developer can clear the `verify: true` flags in the template. That change is outside this checklist.
