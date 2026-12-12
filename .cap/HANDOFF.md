{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-v2-ci-and-integrity",
  "baseCommit": "729de6f632e3c47c1103b29d5b86d3623164d35a",
  "sourceCommit": "05a371961f1843e42c5e655b4f77f786de09313b",
  "sourceTree": "6a05072ff102deafa47a77e55d218c0f2de190b5",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs",
    "skills/cap/SKILL.md"
  ],
  "intent": "Restore full GitHub CI green across Node 20 and all OS portability gates, and fix all harvester v2.0 data-integrity and quality bugs: dynamic node:zlib zstd capability detection, open-source audit clean test fixture, SKILL.md under 9000B, zero silent outbox drop with Stage A backpressure, exact byte-boundary batching for >12k events, transient 5xx retry_backoff recovery without failed_permanent deletion, repo_identity_conflict and zero-git laundering rejection, full-line/JSON Cookie & Auth header redaction, negated/refuted verification revocation, corrupted .zst parse error accounting, 3650d CLI lookback support, and disk-vs-boot script hash auto-restart.",
  "decisions": "Use dynamic namespace import of node:zlib and clean Stage A backpressure (>=2000 unconfirmed outbox pauses reading unread files without advancing readOffset) plus exact byte-boundary batching, keeping zero third-party npm dependencies.",
  "nextActions": "Wait for all 7 GitHub Actions CI checks (including Node 20.20.2, Fast PR gate, macOS/Ubuntu/Windows Portability) to pass green, then squash-merge to main without triggering production historical uploads.",
  "verification": "bash scripts/validate-skills PASS (open-source audit PASS, SKILL.md 8959B), node scripts/node-test-runner.mjs 56/56 PASS, harvester tests 27/27 PASS, python unittest 137/137 PASS.",
  "invalidatesOn": "Edits to scripts/harvester-stream-v2.mjs, scripts/cap-session-harvester.mjs, or skills/cap/SKILL.md.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "682afb26cf3df99a6763ba0cee9a88a90697b2b659a74623aab2a95044c797a7"
}
