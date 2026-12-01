# Modbus Slave setup guide (PM5500 simulator for the collector)

This guide explains how to configure the Witte "Modbus Slave" Windows program so it simulates four Schneider PM5500 power meters (unit IDs 10, 11, 12, 13) behind one Modbus TCP gateway. The Q-Tech EMS collector (Phase 2a) polls this simulator during development, using `edge/collector/config/site.dev.yaml` (connection `sim-gw1`, 127.0.0.1:502, devices `mtr-10` to `mtr-13`).

Menu names below describe where things are usually found. Modbus Slave versions differ in their menu labels and format names, so check your version. Where this guide says "verify in hex view", trust the hex words, not the label.

Contents:

1. What you are building
2. Connection setup
3. Slave definitions (12 windows)
4. Addressing: Base-1 vs Base-0
5. Cell formats: FLOAT32 and INT64
6. Tag table (all 27 register tags, with verified hex)
7. Making the four meters distinguishable
8. Manual tests (block split, comm fail, NaN)
9. Saving the workspace
10. Pitfalls

---

## 1. What you are building

- One Modbus TCP server on port 502, answering unit IDs 10, 11, 12 and 13.
- Per unit ID, three FC03 (Holding Registers) windows, matching the collector's three poll blocks:

| Block | Rate | Start (Base-1 register) | Qty | Covers |
|---|---|---|---|---|
| instantaneous | fast (2 s) | 3000 | 112 | 3000 to 3111 (I, V, P, Q, S, PF, Hz) |
| energy | slow (60 s) | 3204 | 24 | 3204 to 3227 (active and reactive INT64 counters) |
| demand | slow (60 s) | 3764 | 8 | 3764 to 3771 (demand channel 1) |

- 4 units x 3 windows = 12 windows in total.
- All values are held in registers using the PM5500 data formats: FLOAT32 big-endian (high word first, "ABCD"), INT64 big-endian (high word first), and the 4Q power factor float.

The collector only reads (FC03 and FC04). It never writes, so the simulator needs no write permission handling.

## 2. Connection setup

1. Start Modbus Slave.
2. Open the connection dialog. It is typically under **Connection > Connect...** (or the Connection menu entry for setup).
3. Set:
   - Connection type: **Modbus TCP/IP** (not "Modbus RTU over TCP" and not a serial port).
   - Port: **502**.
   - IP address: leave "Any" / all local addresses, or select 127.0.0.1. The collector connects to 127.0.0.1:502.
   - **Ignore Unit ID**: must be **off**. If it is on, Modbus Slave answers every unit ID from one window, and the four meters are not separate.
4. Connect (OK). The status bar should show the connection as active.

If Windows Defender Firewall prompts, see section 10.

## 3. Slave definitions (12 windows)

Typically under **Setup > Slave Definition...** (check your version). For each window set:

| Field | Value |
|---|---|
| Slave ID | 10, 11, 12 or 13 |
| Function | **03 Holding Register** |
| Address | start per the table below (in the display base you chose, see section 4) |
| Quantity | per the table below |
| Display | Float / Hex as needed (see section 5) |

Create these 12 windows:

| Slave ID | Window | Function | Start (Base-1) | Qty |
|---|---|---|---|---|
| 10 | instantaneous | 03 | 3000 | 112 |
| 10 | energy | 03 | 3204 | 24 |
| 10 | demand | 03 | 3764 | 8 |
| 11 | instantaneous | 03 | 3000 | 112 |
| 11 | energy | 03 | 3204 | 24 |
| 11 | demand | 03 | 3764 | 8 |
| 12 | instantaneous | 03 | 3000 | 112 |
| 12 | energy | 03 | 3204 | 24 |
| 12 | demand | 03 | 3764 | 8 |
| 13 | instantaneous | 03 | 3000 | 112 |
| 13 | energy | 03 | 3204 | 24 |
| 13 | demand | 03 | 3764 | 8 |

Tip: build the three windows for unit 10 first, fill in the sample values, then use "New window" / duplicate (if your version has it) and change only the Slave ID. Otherwise, create each window by hand.

Only these ranges are defined. Any other address returns Modbus exception 02 (Illegal Data Address). That is intended; see the block-split test in section 8.

## 4. Addressing: Base-1 vs Base-0

Schneider's register list numbers registers starting at 1 (for example Frequency = register **3110**). The Modbus protocol itself carries a 0-based address field. A client that wants register 3110 puts **3109** on the wire.

- The collector uses `addressing: one_based` in its template. It computes `wire address = register - 1`.
- Modbus Slave can show cell labels in either base. This setting is typically under **Display > PLC Addresses (Base 1)** (check your version).

| Modbus Slave display setting | Cell label for Schneider register 3110 | Window start to enter for register 3000 |
|---|---|---|
| **PLC Addresses (Base 1)** ON (recommended) | 3110 | 3000 |
| OFF (protocol / Base-0 addresses) | 3109 | 2999 |

Worked example, register 3110 (Frequency):

1. Schneider list: Frequency = register 3110.
2. Collector sends protocol address 3110 - 1 = **3109** in the FC03 request. For the instantaneous block it sends start 2999, quantity 112, and frequency lands at offset 110 in the response (3109 - 2999 = 110).
3. In Modbus Slave with Base 1 ON, the cell holding frequency is labelled **3110**. With Base 1 OFF, the same cell is labelled **3109**.

Recommendation: turn Base 1 ON, then enter start 3000, 3204 and 3764 exactly as written in Schneider's list. If you leave it OFF, enter 2999, 3203 and 3763 instead. Either way, the protocol bytes on the wire are identical. What matters is that the window really starts at wire address 2999 / 3203 / 3763.

Beware of 40001-style references. Some tools and documents add a "4x" prefix to holding registers (40001 = first holding register, so Schneider 3110 becomes 43110 or 403110, depending on the notation). Modbus Slave displays plain numbers like 3110. Do not type 43110 or 403110 into the Address field.

## 5. Cell formats: FLOAT32 and INT64

### FLOAT32 big-endian (ABCD)

Each FLOAT32 tag occupies two consecutive 16-bit registers, high word first (word 1 holds sign, exponent and top mantissa bits).

1. Right-click the cells of the tag (or use the display-format option in the window; typically under **Display** or a context menu) and select **Float Big-endian (ABCD)**. Some versions call it "Float" with a separate "Byte order" or "Swap" option, or "Float, big endian". Choose whichever gives high word first and high byte first.
2. Type the value (for example `50` for frequency). The two registers now hold the float.
3. **Verify in hex view.** Switch the same cells to Hex (typically **Display > Hex**). Frequency 50.0 must show **`4248`** in the first register (register 3110) and **`0000`** in the second (register 3111). If you see `0000` then `4248`, or `4842` / `0042`, the byte or word order is wrong; pick a different float variant.

Reference check: 50.0 = IEEE 754 `0x42480000`, so word 1 = `4248`, word 2 = `0000`.

### INT64 (energy counters)

Each energy counter occupies four registers, high word first (big-endian), value in Wh (active) or VARh (reactive).

- If your version offers a 64-bit integer format with big-endian order, use it and type the decimal value, then verify in hex view.
- Otherwise, switch the four cells to Hex and type the four words directly. Example: 1,234,567 Wh = `0000 0000 0012 D687`.

### N/A sentinel

A meter reports "not available" for FLOAT32 and 4Q PF as `0xFFC00000`, that is, words `FFC0` `0000`. The collector must store such a tag as `bad_value`. For INT64 the N/A value is `0x8000000000000000` (words `8000 0000 0000 0000`).

## 6. Tag table (all 27 register tags)

Conventions:

- **Register**: Schneider 1-based register number, as shown in Modbus Slave with Base 1 ON.
- **Base-0**: the address on the wire (register - 1). With Base 1 OFF, Modbus Slave labels the first cell of the tag with this number.
- **Hex words**: register 1 then register 2 (and 3 and 4 for INT64), big-endian, high word first.
- The sample values are for **unit 10** (see section 7 for the other units).
- FLOAT32 = 2 registers. INT64 = 4 registers.

| # | Key | Register | Base-0 | Type | Cell format | Sample value | Hex words |
|---|---|---|---|---|---|---|---|
| 1 | i_a | 3000 | 2999 | FLOAT32 (A) | Float BE (ABCD) | 10.0 | `4120 0000` |
| 2 | i_b | 3002 | 3001 | FLOAT32 (A) | Float BE (ABCD) | 10.0 | `4120 0000` |
| 3 | i_c | 3004 | 3003 | FLOAT32 (A) | Float BE (ABCD) | 10.0 | `4120 0000` |
| 4 | i_n | 3006 | 3005 | FLOAT32 (A) | Float BE (ABCD) | 0.5 | `3F00 0000` |
| 5 | i_avg | 3010 | 3009 | FLOAT32 (A) | Float BE (ABCD) | 10.0 | `4120 0000` |
| 6 | v_ab | 3020 | 3019 | FLOAT32 (V) | Float BE (ABCD) | 400.0 | `43C8 0000` |
| 7 | v_bc | 3022 | 3021 | FLOAT32 (V) | Float BE (ABCD) | 400.0 | `43C8 0000` |
| 8 | v_ca | 3024 | 3023 | FLOAT32 (V) | Float BE (ABCD) | 400.0 | `43C8 0000` |
| 9 | v_ll_avg | 3026 | 3025 | FLOAT32 (V) | Float BE (ABCD) | 400.0 | `43C8 0000` |
| 10 | v_an | 3028 | 3027 | FLOAT32 (V) | Float BE (ABCD) | 230.0 | `4366 0000` |
| 11 | v_bn | 3030 | 3029 | FLOAT32 (V) | Float BE (ABCD) | 230.0 | `4366 0000` |
| 12 | v_cn | 3032 | 3031 | FLOAT32 (V) | Float BE (ABCD) | 230.0 | `4366 0000` |
| 13 | v_ln_avg | 3036 | 3035 | FLOAT32 (V) | Float BE (ABCD) | 230.0 | `4366 0000` |
| 14 | p_a | 3054 | 3053 | FLOAT32 (kW) | Float BE (ABCD) | 2.0 | `4000 0000` |
| 15 | p_b | 3056 | 3055 | FLOAT32 (kW) | Float BE (ABCD) | 2.0 | `4000 0000` |
| 16 | p_c | 3058 | 3057 | FLOAT32 (kW) | Float BE (ABCD) | 2.0 | `4000 0000` |
| 17 | p_total | 3060 | 3059 | FLOAT32 (kW) | Float BE (ABCD) | 6.0 | `40C0 0000` |
| 18 | q_total | 3068 | 3067 | FLOAT32 (kVAR) | Float BE (ABCD) | 1.5 | `3FC0 0000` |
| 19 | s_total | 3076 | 3075 | FLOAT32 (kVA) | Float BE (ABCD) | 6.5 | `40D0 0000` |
| 20 | pf_total | 3084 | 3083 | 4Q_FP_PF (float) | Float BE (ABCD) | raw 0.92 (0.92 lagging) | `3F6B 851F` |
| 21 | freq | 3110 | 3109 | FLOAT32 (Hz) | Float BE (ABCD) | 50.0 | `4248 0000` |
| 22 | e_act_del | 3204 | 3203 | INT64 (Wh) | 64-bit BE or 4 hex words | 1,234,567 | `0000 0000 0012 D687` |
| 23 | e_act_rec | 3208 | 3207 | INT64 (Wh) | 64-bit BE or 4 hex words | 1,000 | `0000 0000 0000 03E8` |
| 24 | e_react_del | 3220 | 3219 | INT64 (VARh) | 64-bit BE or 4 hex words | 345,678 | `0000 0000 0005 464E` |
| 25 | e_react_rec | 3224 | 3223 | INT64 (VARh) | 64-bit BE or 4 hex words | 2,000 | `0000 0000 0000 07D0` |
| 26 | p_dmd_present | 3766 | 3765 | FLOAT32 (kW) | Float BE (ABCD) | 6.0 | `40C0 0000` |
| 27 | p_dmd_peak | 3770 | 3769 | FLOAT32 (kW) | Float BE (ABCD) | 12.0 | `4140 0000` |

Notes:

- The energy values are in **Wh** and **VARh**, not kWh. 1,234,567 Wh is about 1,234.567 kWh.
- All 27 tags are inside the three windows: tags 1 to 21 in 3000..3111, tags 22 to 25 in 3204..3227, tags 26 and 27 in 3764..3771.
- Registers that no tag uses (for example 3008, 3012 to 3019, 3034 to 3035, 3038 to 3053) are inside the 3000..3111 window. Leave them at 0 or any value. They are not decoded.
- Registers 3764 to 3765 (last demand) and 3768 to 3769 (predicted demand) in the demand window are not used by the 2a template. Leave them at 0.

### Power factor (pf_total, register 3084)

The PM5500 reports total power factor in a 4-quadrant encoded float (called "4Q_FP_PF"). Decode rule used by the collector:

| Raw value x | Meaning |
|---|---|
| x > 1 | PF = 2 - x, leading |
| x < -1 | PF = -2 - x, leading |
| abs(x) = 1 | unity (not leading) |
| otherwise | PF = x, lagging |

Two samples to enter by hand:

| Case | Raw float x to enter | Hex words | Collector must store |
|---|---|---|---|
| 0.92 lagging | 0.92 | `3F6B 851F` | `pf_total` = 0.92, `pf_total_lead` = 0 |
| 0.95 leading | 1.05 | `3F86 6666` | `pf_total` = 0.95, `pf_total_lead` = 1 |

Enter the **raw** value in the cell (0.92 or 1.05), not the decoded PF. Check the hex view: 0.92 must read `3F6B` `851F`, and 1.05 must read `3F86` `6666`.

The sign of `pf_total` follows the IEC convention (positive in quadrants 1 and 4, negative in 2 and 3). Lead or lag is carried by the separate derived tag `pf_total_lead`. See `docs/collector-design.md` for the decision.

### N/A (not available) sentinel

| Applies to | Words | Collector result |
|---|---|---|
| FLOAT32 and 4Q PF | `FFC0 0000` | `bad_value`, NULL value |
| INT64 | `8000 0000 0000 0000` | `bad_value`, NULL value |

## 7. Making the four meters distinguishable

If all four units hold identical values, you cannot tell whether the collector attributes values to the right device. Use a per-unit offset `n = unit ID - 10` (so n = 0, 1, 2, 3):

| Quantity | Value for unit 10 + n |
|---|---|
| i_a, i_b, i_c, i_avg | 10.0 + n A |
| i_n | 0.5 (same on all) |
| v_an, v_bn, v_cn, v_ln_avg | 230.0 + n V |
| v_ab, v_bc, v_ca, v_ll_avg | 400.0 + n V |
| p_a, p_b, p_c | 2.0 + 0.5 n kW |
| p_total | 6.0 + 1.5 n kW (keeps the phases adding up) |
| q_total | 1.5 + 0.5 n kVAR |
| s_total | 6.5 + 1.5 n kVA |
| freq, pf_total | same on all |
| e_act_del | 1,234,567 + 1,000,000 n Wh |
| e_act_rec, e_react_del, e_react_rec | add 1,000 n (or any distinct amount) |
| p_dmd_present | 6.0 + 1.5 n kW |
| p_dmd_peak | 12.0 + 1.5 n kW |

Verified examples for unit 11 (n = 1):

| Quantity | Value | Hex words |
|---|---|---|
| i_a | 11.0 | `4130 0000` |
| v_an | 231.0 | `4367 0000` |
| p_a | 2.5 | `4020 0000` |
| p_total | 7.5 | `40F0 0000` |
| e_act_del | 2,234,567 | `0000 0000 0022 18C7` |

For other values, type the decimal number in a Float BE cell and read the hex back, or use any IEEE 754 float32 converter. Always confirm in hex view.

Use a convenient per-unit pattern so you can recognise units at a glance in `http://127.0.0.1:9108/live` (for example, the current in amps is 10 + n).

Note that static values mean the counters never change. Energy counter increase, delta and `counter_reset` behaviour cannot be exercised with Modbus Slave unless you edit a counter by hand while it runs (edit e_act_del down by 1 to see a `counter_reset` event; edit it back up for normal). The Go simulator (`emssim`) ramps counters automatically.

## 8. Manual tests

Start the collector with `config/site.dev.yaml` and watch `http://127.0.0.1:9108/live`. The `events` table (or the log) shows events.

### 8.1 Baseline

With all 12 windows defined and the sample values entered:

- All four devices show quality 0 (good) for all 27 tags plus `pf_total_lead`.
- Values equal the sample table and the per-unit offsets.
- No `block_split`, `comm_fail` or `config_error` events.

### 8.2 Block-split test

Goal: show that the collector handles a meter that rejects reads spanning unmapped registers (exception 02, Illegal Data Address) by splitting the block, and that all tags still decode.

1. Stop the collector (or leave it running; the plan is cached per process, so a restart is cleaner).
2. For one unit (for example unit 10), delete the 3000/112 window and define two windows instead:
   - FC03, start **3000**, qty **34** (covers 3000 to 3033).
   - FC03, start **3036**, qty **76** (covers 3036 to 3111).
   - Registers 3034 and 3035 are now unmapped (the gap).
3. Re-enter the sample values in both windows. v_cn (3032) is in the first window, v_ln_avg (3036) is in the second, and freq (3110) is at the end of the second.
4. Start the collector.
5. Expected:
   - The collector's first read, FC03 start 2999 qty 112, covers the gap and Modbus Slave answers **exception 02**.
   - The collector splits the block and records a **`block_split`** event for the device (and increments `ems_block_split_total`).
   - Afterwards all 27 tags on that unit are good. Check `/live`.
   - A second poll uses the cached split plan and does not repeat the failing read.
6. For the "gap" variant that matches the plan, you can also leave 3034 to 3035 and 3094 to 3109 unmapped and see multiple splits. Make sure every tag register (3000 to 3033, 3036 to 3037, 3054 to 3085, 3110 to 3111) remains inside some window. Otherwise the tag has no data and is marked `config_error`.
7. Restore the original single 3000/112 window afterwards.

If Modbus Slave answers the spanning request with zeros instead of exception 02 (this depends on version and settings), the test does not trigger a split. In that case check the "Hide/Ignore" and "Error simulation" options of your version, or use the simulator `emssim` for this test.

### 8.3 Comm-fail test

1. With the collector running and all devices good, stop the simulated meters: either **Connection > Disconnect** (typically), or close Modbus Slave, or untick the Slave window you want to fail.
2. Expected within one fast cycle plus the retry budget (timeout x (retries + 1)):
   - A single **`comm_fail`** event per device (not one per poll).
   - All of that device's tags show quality 2 (`comm_fail`) in `/live`.
3. Reconnect (or restart Modbus Slave, reload the saved workspace, connect).
4. Expected: one **`comm_restored`** event per device, and quality 0 again, without restarting the collector.

To fail just one meter, use the per-window approach (remove the three windows for unit 12, or use "Ignore Unit ID" off and a disabled slave). The collector's other devices must stay good. In Modbus Slave, an unknown unit ID typically gets no response (timeout) rather than an exception, which the collector also treats as a comm failure.

### 8.4 NaN / N/A test

1. For unit 10, set `v_an` (register 3028, wire 3027) to the N/A sentinel: type hex words `FFC0` and `0000`.
2. Expected: `v_an` has quality 3 (`bad_value`) with a NULL value. The other tags on the same device stay good. No device-level event is raised.
3. Optional: set `e_act_del` (3204) to `8000 0000 0000 0000` and check `bad_value` on that counter.
4. Optional: put the PF sentinel `FFC0 0000` in 3084. `pf_total` and `pf_total_lead` must both be `bad_value`.
5. Restore the original values.

### 8.5 PF lead/lag test

1. Enter 0.92 (hex `3F6B 851F`) in 3084. Expected: `pf_total` 0.92, `pf_total_lead` 0.
2. Enter 1.05 (hex `3F86 6666`). Expected: `pf_total` 0.95, `pf_total_lead` 1.

## 9. Saving the workspace

Defining 12 windows and about 100 values takes a while. Save it:

1. Typically **File > Save** (or **Save As**) writes a workspace/project file (for example `*.mbs`; check your version). Save it somewhere stable, for example `D:\Qtec-EMS\dev\modbus-slave\pm5500-4units.mbs`. Keep it out of git unless you decide otherwise (the `.gitignore` does not exclude it by default).
2. Also save a second copy named for the baseline, for example `pm5500-4units-baseline.mbs`, before running the block-split or NaN tests.
3. Many versions let you save the connection settings in the same file. Check that the reopened workspace still has TCP port 502 and "Ignore Unit ID" off.
4. On reopening, reconnect manually if your version does not auto-connect.

## 10. Pitfalls

- **Evaluation or licence time limit.** Unregistered versions typically stop communicating after a fixed time (often 10 minutes or so) and must be reconnected, or limit the number of registers or windows. A long soak test cannot run on an unlicensed copy. For multi-hour runs, register the program, or use the Go simulator `emssim` (task T14) instead. If the collector reports `comm_fail` at regular intervals that match a timer, suspect this limit first.
- **Windows Firewall prompt.** The first time Modbus Slave listens on port 502, Windows may ask to allow network access. Allow access (for a loopback-only test on 127.0.0.1, "Private networks" is sufficient). If the prompt was dismissed or blocked, the collector may time out when connecting; check the inbound rule for the program in Windows Defender Firewall.
- **Port 502 already in use.** Only one program can listen on 502. If another Modbus server, a SCADA service or a previous Modbus Slave instance holds it, the connection fails. Check with `netstat -ano | findstr :502`, close the other program, then reconnect. Port 502 may need administrator rights on some systems.
- **Unmapped addresses return exception 02.** Any read outside the 12 defined windows (or spanning a gap between windows) is answered with Illegal Data Address. This is expected and is what the block-split test relies on. Do not mistake it for a collector bug.
- **40001-style reference confusion.** Do not type 43110 or 403110. Use the plain Schneider register (3110) with Base 1 ON.
- **Base-0 / Base-1 off-by-one.** If every value looks shifted by one register, for example the frequency shows up under the wrong tag or floats decode as garbage such as huge numbers, the window start is off by one. Check the display base (Display > PLC Addresses) and the window start. A start of 3000 in Base-0 display means wire 3000, which is Schneider register 3001, so the collector's read at wire 2999 returns the wrong words (or exception 02 for the first word).
- **Float word order.** Wrong order shows in hex view (50.0 must be `4248 0000`). Then the collector shows absurd values (for example 0 or 1.5e-41) with quality 0. Fix the cell format, not the collector config.
- **Ignore Unit ID left on.** All four unit IDs then answer from one window and the four devices show identical values.
- **Two decimals in cells.** Modbus Slave may round the displayed float. Check hex, not the display.
- **Static values.** Counters do not increase on their own. This is a limitation of the manual simulator, not a collector problem.
