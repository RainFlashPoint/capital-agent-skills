{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-v22-gating-and-precision",
  "baseCommit": "29462ed74260c08532cd0da96f486c97a8694933",
  "sourceCommit": "3a28a6ac78c50feca070801c66210e8d481e7909",
  "sourceTree": "5b9db8770ccf18874362e0bdaddabc0daa78d41d",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Harvester v2.2: (1) hard-block highRisk sensitive episodes before transmission with Cloud AK + Chinese/SQL user ID redaction; (2) eliminate all 5 verification false positives (conditional, meta-negation, cross-service CI bleed, bare all-checks-passed, incomplete build); (3) fix cross-repo read-only tmpdir path extraction, #188 non-whitelisted subdir rejection, same-slug cross-host ambiguity guard, mirror-host dedup in relatedRepositories, and non-correction rhetorical question / CLI paste guards.",
  "decisions": "Enforce fail-closed pre-send quarantine on highRisk sensitive records and fail-closed ambiguity handling on duplicate-slug multi-host subrepos.",
  "nextActions": "Verify all 7 GitHub Actions CI checks pass green, merge PR #46, align Server high-risk gate and per-card partial failure recovery, and generate v2.2 local business review package.",
  "verification": "node --test scripts/test-harvester-stream-v2.mjs scripts/test-cap-session-harvester.mjs (34/34 PASS) + bash scripts/validate-skills PASS (open-source audit PASS).",
  "invalidatesOn": "Edits to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "ca060697f9c56a30f90f02d6845feec09998fe76fa3d2d409e214086e0e7b6f6"
}
