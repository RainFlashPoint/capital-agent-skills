{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r14",
  "baseCommit": "7091d630def2eccab2ea3291867fecd5c4ccd513",
  "sourceCommit": "4d9169d972c7737a548a982b5fe69d2fafe7ff55",
  "sourceTree": "e24c067729f9631eaf948eb1b6d13554ceb30ea4",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-14 Skills-only legacy state migration closure: loop streamParseSessionDelta across all batches in [0, readOffset) during pre-v3 pendingEpisode reconciliation so >12,000-event sessions recover batch-2 revocations and delayed private reply guards (clearing __needsLegacyRevocationReconcile only after full coverage), and correct stale R12 lastTurnTopicState=revoke_local_only when the latest real user turn before readOffset is a newer R&D question.",
  "decisions": "Bump pendingStateVersion to 3 in loadV2State (leaving timelineMigrationVersion=4 untouched) and flag pre-v3 pendingEpisodes with turnCount>=1 and empty localVerificationRevocations; loop streamParseSessionDelta with maxBytesPerPass=targetReadOffset-reconOffset until full coverage; restore rd when reconSeg.lastExchangeLabel===rd and curLastTurnTopicState===revoke_local_only.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 90 passed, 0 failed across all P0-1/P0-2/R3-R14 scenarios including 12,000+ event batch-2 revocation recovery, batch-2 delayed private echo isolation, and R12->R14 stale revoke_local_only recovery for Codex & Claude.",
  "invalidatesOn": "Any subsequent edit to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "4ac16c3d238bc3edf17228f1ea4cc5220d80912f3fc747d46b7b17efc0f456ba"
}
