{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r6",
  "baseCommit": "cf93fbdaa29c5b84b46d1660714eca5ca928d21f",
  "sourceCommit": "475ab720760955cb236e91b6c5925d68a079a55c",
  "sourceTree": "790f2f8bcd601f9e204123c497c4964e4a0003ad",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-6 final Skills-only closure: require engineering/release subject in EXPLICIT_VERIFICATION_NEGATION_RE (blocks private driving-test 没通过 without blacklists), persist logical sessionAuthzTimeline per sessionId and partition events BEFORE aggregation so forceRescan and .jsonl.zst archives never merge/widen historical segments, and fix streaming session_meta (>8KB/zst) + numeric ms timestamp parsing.",
  "decisions": "Pair verification negation with explicit R&D/release subjects or pure short stop-commands; import spawnSync and support up to 512KB/native zstd headers plus streamParseSessionDelta in bothTogglesDisabled; add parseEventTsMs handling 13-digit numeric ms; partition delta events by sessionAuthzTimeline before aggregateEventsIncremental.",
  "nextActions": "Verify 100% green CI across all 7 checks and merge to main; Server remains untouched and 157 stays frozen until independent review passes.",
  "verification": "Local node --test 68 passed, 0 failed across P0-1/P0-2/R3/R4/R5/R6 real end-to-end execution including 12KB session_meta and mixed .jsonl.zst tests.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "913e289ed66284b5fc0764966b6a99c32ecff1d2429e082569183a9a8c5c1684"
}
