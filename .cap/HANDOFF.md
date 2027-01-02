{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r11",
  "baseCommit": "80bde4cab2e2aeea7884da2edf3d24fe96b70a36",
  "sourceCommit": "b9d2d1448d0be266bddf9c6d9183f736f7ec4825",
  "sourceTree": "91786fa15911f2d92610ed2365856755ab15ce03",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-11 Skills-only closure: stamp & enforce CONTENT_ELIGIBILITY_VERSION=2 on Outbox retries and require engineering subject/anchor for generic 先别发 in multi-word sentences; synchronously clear overlapping pendingEpisode during v4 legacy authz migration; replace boolean local revocation with ordered localVerificationRevocations metadata across turns, batches, and polls.",
  "decisions": "Quarantine pre-v2 legacy Outbox items with terminal status quarantined_legacy_content_rules and strengthen assessOutboxItemEligibility for personal help questions and unanchored stop-holds; bump timelineMigrationVersion to 4 and clear restricted pendingEpisode plus runtime overlap guard; persist ts/afterTurnCount in localVerificationRevocations so earlier claims stay revoked on follow-ups while newer re-verification restores L3 consistently.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 83 passed, 0 failed across all P0-1/P0-2/R3-R11 scenarios including legacy Outbox retry quarantine, same-toggle pendingEpisode cleanup, and order-preserving cross-poll/same-batch revocation.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "4bed0261beac146560e0e524b2cec305856cff73cf5ad3d5f0371ff0933efe60"
}
