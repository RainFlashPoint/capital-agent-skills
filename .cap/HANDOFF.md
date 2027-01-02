{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r9",
  "baseCommit": "cecb96801936c4b9c11e0f221e97bc4244732852",
  "sourceCommit": "976e62f36d8b8db052573103daf4296cee196478",
  "sourceTree": "2308cd100bc6a084c20457243a033ec35291ab79",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-9 Skills-only closure: versioned timelineMigrationVersion=2 reconciling collapsed v7 timelines against episodeScopeAuthz/disabledSessions fail-closed, restricting migratedLegacy boundary clamp strictly to same-inode/same-session trusted appends, and structural personal-possessive subject guard plus restoring 线上还没验证 and 验收没通过.",
  "decisions": "Bump timelineMigrationVersion to 2 in loadV2State and reconcile pre-v2 timelines whenever conflicting episodeScopeAuthz or post-disabled restricted history exists; require sessionState!==null and matching sessionId before clamping migratedLegacy; add structural hasPersonalNonRdPossessiveSubject (zero private-noun blacklists) and cover 线上还没验证 and 验收没通过.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 78 passed, 0 failed across all P0-1/P0-2/R3-R9 scenarios including v5->v7 collapsed timeline, Repro B new-inode restore, and all 7 R8-review rows.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "76788362362bdb6ab165b284f9a43d00f94f21fa90cbc096d11579bad4359b3e"
}
