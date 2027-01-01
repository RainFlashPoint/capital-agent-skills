{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r3",
  "baseCommit": "cadf99888bb35dbf7a7864a40ec624e9dba1436d",
  "sourceCommit": "6396c34dd6f9cabd16c1a276e8774c5755b4bcf4",
  "sourceTree": "2750903bfd30022f09e7f99f26e5b06c15a455be",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-3 rework for knowledge harvest governance: block cross-poll delayed private assistant replies via lastTurnTopicState, tighten generic consumer words, preserve human corrections and L0_unverified downgrades, preserve frontend Button.tsx UI edits, lift 10/12 single-patch path truncation to 500, and prevent retroactive Outbox enqueuing when both toggles are disabled.",
  "decisions": "Persist lastTurnTopicState across incremental polls and drop leading non-user replies after a non_rd user turn; replace generic 账户/同步 with specific engineering terms; add HUMAN_CORRECTION_OR_VERIFICATION_RE to keep corrections attached to active R&D clusters; raise extractToolFileHints slice and path caps to 200KB/500; advance readOffset without enqueuing when both toggles are off.",
  "nextActions": "Verify 100% green CI across all 7 checks and merge to main.",
  "verification": "Local node --test 60 passed, 0 failed across P0-1/P0-2/R3 rework and all harvester regression suites.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "3ee584996f95f17cc48db8e9ec2d40c8cda6861b61892773881d59e524724ca3"
}
