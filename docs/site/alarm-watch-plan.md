# Alarm watch plan (template, one page)

Why this page exists: the EMS shows alarms on screen only. It does not send email, SMS or calls (the alarm notifier is empty today; gap G2). If nobody is looking, nobody hears the alarm. This page says who looks, when, and what happens when nobody is there.

Status: **Proposed (awaiting owner/engineer confirmation)** (engineering question Q11). For the pilot, the owner has decided that a person watches the alarm screen. Who and which hours are not decided; the proposal is below. Fill in the blanks with the client.

## 1. Who watches, which hours

| Item | Value |
|---|---|
| Proposed: control-room operator during working hours | Proposed (awaiting owner/engineer confirmation) |
| Watcher (name or role) | `[FILL IN]` |
| Backup watcher | `[FILL IN]` |
| Working hours (days, from, to) | `[FILL IN]` |
| Where the alarm screen is shown (PC, wall screen) | `[FILL IN]` |
| Who may log in and acknowledge | `[FILL IN: accounts with operator role or above]` |

## 2. Outside the watch hours

Proposed (awaiting owner/engineer confirmation): alarms are logged by the EMS and reviewed the next morning by the watcher. Nobody is called at night.

| Item | Value |
|---|---|
| Who reviews the alarm list the next working day, by what time | `[FILL IN]` |
| Alarms that need a call even at night (if any) | `[FILL IN: none / list]` |
| How that call is made (the EMS cannot do it) | `[FILL IN]` |

## 3. How to acknowledge

1. Open **Alarms** in the top bar. The Active list shows alarms that are on now.
2. Read the alarm: which meter, value against limit, since when.
3. Click **Acknowledge** on the row (or select several and acknowledge them together). Acknowledging is allowed for operator accounts and above, and it is recorded in the audit log with the user name.
4. Acknowledging does not fix the cause and does not clear the alarm; an alarm clears when the reading is back inside its limit.
5. Write down in the shift log what you did: `[FILL IN: where the shift log is kept]`.

The colours: red = high, amber = medium, blue = low (top bar counters).

## 4. What to do for common alarms

| Alarm | First action |
|---|---|
| Meter communication lost (one meter) | [../runbooks/one-meter-offline.md](../runbooks/one-meter-offline.md) |
| Meter communication lost (all meters), or Live data source unavailable | [../runbooks/all-meters-offline.md](../runbooks/all-meters-offline.md) |
| Collector stopped | [../runbooks/collector-wont-start.md](../runbooks/collector-wont-start.md) |
| Any other alarm | `[FILL IN: site instruction]` |

## 5. Escalation

If an alarm is not understood, or not fixed within `[FILL IN: minutes]`:

| Step | Who | Phone | When |
|---|---|---|---|
| 1 | `[FILL IN: shift supervisor]` | `[FILL IN]` | `[FILL IN]` |
| 2 | `[FILL IN: site electrical engineer]` | `[FILL IN]` | `[FILL IN]` |
| 3 | `[FILL IN: Q-Tech support]` | `[FILL IN]` | `[FILL IN]` |

## 6. Review

| Item | Value |
|---|---|
| Plan agreed by (client) / date | `[FILL IN]` |
| Plan agreed by (Q-Tech) / date | `[FILL IN]` |
| Next review date | `[FILL IN]` |
