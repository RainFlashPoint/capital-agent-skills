{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r12",
  "baseCommit": "102313efca655e53df28aaf941692366ba2ea661",
  "sourceCommit": "cde4b912153a65e07af99de801674c4eedb77dd5",
  "sourceTree": "8729ed35b06e855f1994e5dd055af781f359b3c8",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-12 Skills-only closure: isolate delayed assistant replies following a revoke_local_only user turn until the next real user turn (preserving ordered localVerificationRevocations without leaking echoed private details), migrate legacy R10 boolean verificationRevokedByLocalSignal=true into ordered localVerificationRevocations on load/hydrate/segment, and surface quarantinedLegacyContentRules explicitly in summary.",
  "decisions": "Track curLastTurnTopicState=revoke_local_only when pendingEpisode ends on revoke_local_only and drop leading non-user events on the next pass without clearing pendingEpisode or overwriting revoke_local_only on empty filteredDeltaEvents; add normalizeLegacyLocalRevocations() in loadV2State, hydratePendingEpisode, serializePendingEpisode, finalizeEpisodeShape, and segmentEpisodeByTopic.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 85 passed, 0 failed across all P0-1/P0-2/R3-R12 scenarios including delayed revoke_local_only assistant reply isolation and R10->R12 dual-enabled Codex/Claude bool-revocation upgrade.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "275ba2f24765cb49876ff7811a0387c646041b080d2dc8afb2cc85f440732c7b"
}
