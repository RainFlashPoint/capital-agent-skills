{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r8",
  "baseCommit": "5ef87864a7cd21e6f8fd9524918bb36dacb25d07",
  "sourceCommit": "65147666e048a4577423d79233b12fe68c1e89d4",
  "sourceTree": "dcf7317d0a27458b5f69e47552cc0cf3de92ac6d",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvest-eligibility.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-8 final Skills-only closure: fail-closed migration of legacy v5 sessions with restricted/mixed history up to legacyWatermarkMs (clamped before newly appended post-upgrade events so C still harvests cleanly), and unified single-source-of-truth isEngineeringVerificationRevocation shared across topic segmentation, parser short-turn retention, and scoreAndFormatEpisode.",
  "decisions": "Migrate pre-timeline restricted/mixed legacy sessions as (false, false) up to legacyWatermarkMs with migratedLegacy clamp before post-upgrade incremental events; unify isEngineeringVerificationRevocation and PURE_SHORT_NEGATION_RE across harvest-eligibility and harvester-stream-v2; exclude generic 线上审核 while covering 生产还没验收, 生产验证失败, and 3-char 没通过.",
  "nextActions": "Verify 7/7 green CI and merge to main; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 75 passed, 0 failed across all P0-1/P0-2/R3-R8 scenarios including v5 multi-scope archival upgrade and all 6 verification-revocation rows.",
  "invalidatesOn": "Any subsequent edit to scripts/harvest-eligibility.mjs, scripts/harvester-stream-v2.mjs, or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "d2f2ca2bc71ef2337bb4efaf2ae50dc449b389507052a529d174d6702d974e55"
}
