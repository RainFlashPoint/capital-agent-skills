{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-async-receipt-stats",
  "baseCommit": "eba3de7d29b073ed2aff5c41d3de104601755b82",
  "sourceCommit": "96ef0b1588ffc12feac721d20d3b080d18bba749",
  "sourceTree": "0058f68a6ca269af16bc29fd46d3712f6b05f250",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Fix client async receipt stats so already_processed(recorded/quarantined) is never miscounted as skippedLowValue and in_progress/receipt_persist_failed stay retryable.",
  "decisions": "Surgical pre-pilot hardening fix with regression tests.",
  "nextActions": "Verify CI green, merge, and run isolated B01-B10 pilot.",
  "verification": "node --test scripts/test-harvester-stream-v2.mjs scripts/test-cap-session-harvester.mjs (38/38 PASS) + validate-skills PASS.",
  "invalidatesOn": "Edits to changed files.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "0499038fa31979f58e53bbe2b9e7a75308aa00208e584b2fcd1026f53fb40843"
}
