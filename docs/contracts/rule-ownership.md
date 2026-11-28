# Skills rule ownership and drift control

The machine-readable ownership map lives at `config/rule-ownership.json`. Each entry names one authoritative source file, an exact source marker, and the consumer files that must retain their local protocol marker. `scripts/check-rule-drift.mjs` validates the map, rejects unsafe paths and duplicate rule IDs, and reports missing source or consumer markers without changing files.

The map currently protects four high-risk boundaries: the single writer for `.cap/STATE.md`, Server authority over Gate truth, the distinction between local PASS and Server Gate PASS, and the non-transferable authority fields in cross-project handoffs. Consumer markers are intentionally explicit because stage-specific policy remains in the consuming Skill or reference; the checker detects accidental deletion or wording drift without flattening those policies into one document.

Run `node scripts/check-rule-drift.mjs .` during Skills validation. A deliberately inconsistent fixture must fail the checker, while the repository map must pass. This is a consistency check, not a license to rewrite stage-specific rules or make a consumer authoritative.
