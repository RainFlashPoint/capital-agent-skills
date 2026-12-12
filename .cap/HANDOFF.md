{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-v22-ci-word-boundary-and-mirror-dedup",
  "baseCommit": "10464d070f1c366f3bba8f1fa69d61bb380f53e8",
  "sourceCommit": "00c6ef8c08c818bdd7c815529b8ceb92d67bcb95",
  "sourceTree": "5d758cbaf57326671455a2801d8ec81157bed6ab",
  "changedFiles": [
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Fix two self-audit bugs in Harvester v2.2: (1) enforce word boundary \\bCI\\b in VERIFIED_L2_CI_RE so substrings like cipher/financial/cicd cannot falsely trigger L2_ci_or_merge, and reject pipeline failure clauses; (2) deduplicate mirror-host slugs inside buildResult extraRelated so touched mirror repos cannot duplicate primary or related slugs.",
  "decisions": "Keep changes surgical and verified with regression tests.",
  "nextActions": "Verify all 7 GitHub Actions CI checks pass green, merge PR #47, and refresh v2.2 business review package.",
  "verification": "node --test scripts/test-harvester-stream-v2.mjs scripts/test-cap-session-harvester.mjs (34/34 PASS) + bash scripts/validate-skills PASS.",
  "invalidatesOn": "Edits to scripts/harvester-stream-v2.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "f8898e2b7f3f043060d58d6075a9b0046385e25f74bd0e5778b6fbd80143fa43"
}
