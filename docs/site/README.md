# Site documents

Plan item D-8 (gap G20). These pages are for the site engineer and the client's IT contact. Fill the blanks before the pilot starts.

Blanks look like this: `[FILL IN: what goes here]`. Never write real passwords, keys or secret values in these pages. Keep the filled-in copy in the client's own records, not in the public repository.

Anything marked **Proposed (awaiting owner/engineer confirmation)** is a suggestion, not a decision.

| Page | What it covers |
|---|---|
| [network-and-remote-access.md](network-and-remote-access.md) | Meter network, the EMS PC link, VPN-only remote access, the ports the EMS uses |
| [rs485-line-planning.md](rs485-line-planning.md) | How many meters per RS-485 line, one gateway per line |
| [time-sync.md](time-sync.md) | Why the clock matters, how to check Windows time, what the EMS does if the clock jumps |
| [alarm-watch-plan.md](alarm-watch-plan.md) | One-page template: who watches alarms, which hours, escalation |
| [backup-plan.md](backup-plan.md) | What is backed up, when, where the copies go, restore drill, retention |
| [bill-check.md](bill-check.md) | Comparing the EMS with the utility bill: what to collect, how to work out the difference, the sheet to fill in |

Related: [../runbooks/README.md](../runbooks/README.md) (fix-it pages), [../backup-restore.md](../backup-restore.md) (backup tool details), [../ops/install.md](../ops/install.md) (D-1, installation).
