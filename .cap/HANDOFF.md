{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r13",
  "baseCommit": "15ee1c9d533c4a1f958ba969a4b446e03076027a",
  "sourceCommit": "d95bee2f83ddc2c3512b23f0073de2f2009fb845",
  "sourceTree": "6c4edd32df7a8c30ed6c21054ee5507d38c3e599",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-13 Skills-only session-state handoff closure: restore revoke_local_only reply isolation on R10/R11->R13 upgrade when pendingEpisode ends on a local revocation, perform one-time read-only local metadata reconciliation on pre-v2 pendingEpisode to recover R11-dropped revocations without re-sending history, and prioritize newer pendingEpisode topic state over finished episode lastRawEpLabel.",
  "decisions": "Introduce pendingStateVersion=2 in loadV2State without touching timelineMigrationVersion=4; restore lastTurnTopicState=revoke_local_only when migrated/existing lastRev.afterTurnCount>=turns.length; flag pre-v2 pendingEpisode with __needsLegacyRevocationReconcile for one-time local [startTs,endTs] metadata-only scan; evaluate curPendingEpisode before finished lastRawEpLabel when saving curLastTurnTopicState.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 88 passed, 0 failed across all P0-1/P0-2/R3-R13 scenarios including Codex/Claude R10/R11->R13 delayed private reply isolation, R10->R11->R13 dropped revocation recovery, and 50m-later BIND_B delayed R&D reply.",
  "invalidatesOn": "Any subsequent edit to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "ad950e2d693eeca800d7ddae9a5074c37b88fdf4a622f28506287250a26210e8"
}
