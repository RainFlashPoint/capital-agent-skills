{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r4",
  "baseCommit": "ca70b43b53e3984b1720bd8d266941416a42217c",
  "sourceCommit": "3b521c2867fcc3b6b796207a91e0007f7647185f",
  "sourceTree": "f8e1085038d51758d4695e3957a9cab3b721c05b",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-4 rework for P0/P1 knowledge harvest governance: fix user-turn event contract (isUserTurnEvent) and flush completed R&D segments on private pivot so post-private R&D recovers across polls, isolate private corrections/single-turn mixed pivots/legacy mixed outbox without blacklists, stabilize short-file identity and offline-safe disabledFloorOffset + Outbox authz intersection, and replace empty-run tests with real positive+negative assertions.",
  "decisions": "Share isUserTurnEvent(ev) across parser and harvester; hash immutable first line in computeFileIdentity; persist disabledFloorOffset and non-content session_meta before network calls and honor floor on forceRescan; intersect enqueuedPreferences with current toggles; split explicit verification negation from generic correction openers and detect single-turn mixed pivots structurally.",
  "nextActions": "Verify 100% green CI across all 7 checks and merge to main; keep 157 frozen until independent review passes.",
  "verification": "Local node --test 62 passed, 0 failed across P0-1/P0-2/R3/R4 real end-to-end execution and all harvester regression suites.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "fa4ab4dfa76784d5c9c8c57063e31839888fb275208e44308093c7225e4287ef"
}
