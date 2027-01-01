{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r7",
  "baseCommit": "b06781d7677c2624fd892b1b7dc5329917e20427",
  "sourceCommit": "c4d0faf6e0d4f595e62852a267c547e98d63c6fc",
  "sourceTree": "55ac762c8e3b7040fd76801967f4bd97248f4ae5",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-7 final Skills-only closure: migrate legacy v5 disabledSessions and single-side sessions into sessionAuthzTimeline on load, bind __authz to pendingEpisode so forceRescan-before-append never merges narrow into wide, loop bothTogglesDisabled batches to EOF (>12k events), extract Claude sessionId and numeric ms timestamps in streamParseSessionDelta, and tighten verification negation (block private 签证审核没通过 while preserving 生产还没验证).",
  "decisions": "Hydrate sessionAuthzTimeline from legacy disabledSessions and lastToggleSignature/episodeScopeAuthz inside loadV2State; stamp __authz on pendingEpisode and flush narrower historical slices without persisting them into nextPendingEpisode; loop streamParseSessionDelta to EOF during bothTogglesDisabled; parse numeric ms timestamps via parseEventTsMs and capture Claude obj.sessionId; remove generic 审核 and add 还没验证/未验证 engineering negation.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 73 passed, 0 failed across all P0-1/P0-2/R3-R7 scenarios including v5 upgrade, <10m forceRescan-first, 12,002 events, Claude/numeric ts, and visa vs prod-unverified.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "da90c6922b2d3532b159b7d95a12113d5889984f6728f7289cb1cde0ad219458"
}
