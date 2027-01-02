{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r10",
  "baseCommit": "c481772ced124d379afbc9c1a5e82aa5428ddc9a",
  "sourceCommit": "c5beed362545f35b95bf7497e25dd05b752568e1",
  "sourceTree": "4b2bd45c6e532ad7f4b3f1e0ffddb4f025492d64",
  "changedFiles": [
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-10 Skills-only closure: simplify legacy authz migration (timelineMigrationVersion=3) to strict fail-closed cutoff up to pre-upgrade watermark for any pre-v10 restricted/mixed session while allowing new post-upgrade D, and separate verification revocation from raw text upload eligibility without relying on 我的 or private-noun blacklists.",
  "decisions": "Bump timelineMigrationVersion to 3 so v5/v6/v7/v8/v9 sessions with any restricted/mixed history are fail-closed up to cutoffMs (no fragile segment-count heuristic); remove hasPersonalNonRdPossessiveSubject and introduce assessVerificationRevocation with clause-boundary engineering subject matching and local-only structured revocation signal.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 80 passed, 0 failed across all P0-1/P0-2/R3-R10 scenarios including multi-version v5->v7/v8/v9+C+D+forceRescan+archive and all 6 R9-review rows plus paired variants.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs or scripts/harvester-stream-v2.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "7966f0821d56385e020f6cf57963c4736e59a06ee64b98e0be73a6dd3a51b4ef"
}
