{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r5",
  "baseCommit": "ded2a19c29cb6321183a81e401e995e6d2914967",
  "sourceCommit": "ba840dd604419e916c16444f3ce75b6747dcb824",
  "sourceTree": "06c2eab542eef7538924828dccca4400aced6c76",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-5 final edge-case closure for knowledge harvest governance: block short private corrections and private 先别发 without blacklists, segment pending episodes on toggle-scope change with stricter-wins Outbox merge and unproven-legacy quarantine, and enforce logical session-level disabled floors across .jsonl -> .jsonl.zst compression/archival and forceRescan.",
  "decisions": "Require positive R&D signals/anchors or explicit engineering negation in isRdLinkedCorrection; verify individual humanCorrections in assessOutboxItemEligibility using non-correction excerpt anchors; clear pendingEpisode on toggle-signature change, persist episodeScopeAuthz and intersect on duplicate Outbox entries, quarantine unproven legacy Outbox items lacking enqueuedPreferences; persist disabledSessions and disabledZstIdentities in loadV2State and filter archived .jsonl.zst events against disabledUntilMs.",
  "nextActions": "Verify 100% green CI across all 7 checks and merge to main; keep 157 frozen until independent review passes.",
  "verification": "Local node --test 65 passed, 0 failed across P0-1/P0-2/R3/R4/R5 real end-to-end execution including zstd archive test.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "6a1282770466d5b8bd38026d7acaf0817734d854259f4f623e667161e6775897"
}
