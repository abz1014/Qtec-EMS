# Official documents

Numbered, versioned, reviewed documents of the Q-Tech EMS. They describe the system as built and the decisions behind it. Day-to-day plans, design notes and guides stay in the parent `docs/` folder; an official document summarises them and points to them.

## Index

| ID | Title | Version | Date | Status |
|---|---|---|---|---|
| [EMS-DOC-001](EMS-DOC-001-architecture-and-development-record.md) | Architecture and Development Record | 1.0 | 2026-12-02 | Released |
| [EMS-DOC-003](EMS-DOC-003-phase-a-foundation-plan.md) | Phase A “Foundation” Implementation Plan | 1.0 | 2026-12-02 | Approved for planning (open decisions pending) |
| [EMS-DOC-004](EMS-DOC-004-phase-a-security-review.md) | Phase A Security and Performance Review | 1.0 | 2026-12-03 | Released |

## Conventions

**Numbering.** `EMS-DOC-NNN`, three digits, assigned in order, never reused. The file name is `EMS-DOC-NNN-<short-title>.md`. Images of a document live in `images/NNN/` (`diagrams/`, `screens/`, `evidence/`).

**Source of truth.** The Markdown file in this repository. A Word or PDF copy for sharing is generated from it and carries the same ID and version. If the copies differ, the repository wins.

**Document control block.** Every document starts with a table: ID, title, version, date, status, owner, audience, source of truth, evidence base, classification, followed by a change log (version, date, author, change).

**Versions.** `MAJOR.MINOR`. A new MAJOR is a rewrite or a change of what the document claims; a MINOR is a correction or an added section. Every released change updates the change log and the index above. Status values: Draft, In review, Released, Superseded (name the successor).

**Dating and times.** ISO dates in tables. Times are Pakistan Standard Time (PKT, UTC+5) unless a "Z" marks UTC.

**Decisions.** Written as Decision / Reason / Alternatives considered / Status.

**Facts and evidence.** Every claim of "done" must be visible in the repository, CI or a captured output. A fact that comes only from the orchestrator's session record is labelled as such. Planned items are never written as done.

**Figures.** Numbered in order of appearance and captioned; every figure is referred to in the text. Diagrams are Mermaid in the Markdown (rendered by GitHub), with a PNG rendering stored in `images/NNN/diagrams/` for other viewers and for the Word copy. Screenshots are JPEG (about 85 percent quality, at most 1600 px wide) from the running system; live captures are read-only.

**Content rules.** No secrets, passwords, tokens or personal e-mail addresses. No marketing language.

**Review and release.** A document is changed by pull request like code. The pull request description states what changed and which evidence was re-checked.

**Planned documents.** EMS-DOC-002 and later are assigned when written; the index above is the only list.
