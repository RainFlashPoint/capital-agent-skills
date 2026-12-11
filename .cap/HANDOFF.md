{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-dedupe-30d",
  "baseCommit": "8c2f4a5d3a7cfcb3c46a8592b3db1f7bc8f899f8",
  "sourceCommit": "bb261a320f509528372ad7c3b62635c47daac599",
  "sourceTree": "9b4a29c4211eb650dae70458832fbb4195648f95",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Avoid redundant re-distillation on small follow-up edits to evaluated sessions and raise maxPerPass cap to 40 for 30d remote backfill.",
  "decisions": "Gate re-submit on 20KB growth + 30m cooldown, treat record_failed as retryable, and raise maxPerPass cap to 40.",
  "nextActions": "Merge PR and pull on local Mac daemon.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (5 ok) and audit-open-source ok.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "449ea7c1e2d5006f4b8337164386e8a0f9255ce463dbda36523671b02e1bc858"
}
