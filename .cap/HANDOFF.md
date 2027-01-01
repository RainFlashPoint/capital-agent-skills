{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/p0-harvest-eligibility-and-repo-attribution",
  "baseCommit": "9d31b7c36282a122bf840d1161a0bd83befb7525",
  "sourceCommit": "c532b8db303e512727ea9b4494b33fa201d4e15e",
  "sourceTree": "a63c129cd091debc0fe063d4ce01a4583fd38baa",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Implement P0-1 local pre-upload private/non-RD isolation with raw-turn eligibility, topic-switch segmentation, outbox retry re-gating, and independent toggles; implement P0-2 multi-repo parent attribution guard and order-independent multi-repo resolution.",
  "decisions": "Separate enterprise R&D eligibility from value scoring before template assembly; never inherit root .git in multi-repo parent workspaces; deterministically rank multi-repo candidates independent of array order and return pending_confirmation on ties.",
  "nextActions": "Run CI, merge PR, and verify regression tests.",
  "verification": "Local node --test 49 passed, 0 failed across P0-1/P0-2 and all existing harvester regression tests.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "df29368d84263e9d8c002c84a3df84a60d37ffac2eed9d5ff8bcb56673cc2cf7"
}
