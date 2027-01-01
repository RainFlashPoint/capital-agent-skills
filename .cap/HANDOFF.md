{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r2",
  "baseCommit": "31d157d36661b0647b94c05ba0392d7634d9eb25",
  "sourceCommit": "155b084c3180d68a46c27ff7b2ce95f5dd17effd",
  "sourceTree": "29d5f2b9dabe37c87c706c1105366e85c6d9c8ee",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-2 rework for P0 knowledge harvest governance: positive R&D topic association, quarantined_non_rd terminal Outbox compaction, untruncated multi-repo file counting, short R&D directive preservation, and old-Server supports_harvest_preferences guard.",
  "decisions": "Replace passive neutral attachment with positive R&D topic association; add quarantined_non_rd to TERMINAL_RECEIPT_STATUSES and scrub pendingEpisode/commitHints; preserve untruncated allChangedFiles/allReferencedFiles before repository scoring; pause partial-toggle sends when Server lacks supports_harvest_preferences.",
  "nextActions": "Run GitHub Actions CI, confirm green checks, and await independent review.",
  "verification": "Local node --test 54 passed, 0 failed across P0-1/P0-2/rework and all existing harvester regression tests.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "7cf18cfb429ca82d43ebd188cef469586ee85ab2c5ad90efbaa189c12c6643f7"
}
