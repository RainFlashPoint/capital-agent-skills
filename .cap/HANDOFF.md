{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "docs/update-skills-readme-changelog-20261210",
  "baseCommit": "ca95d1e7b3829e13e6b6982c4d81dd58f9ad401f",
  "sourceCommit": "cc2e662e75e20fdecd3ae0567adf0567e28d7c5c",
  "sourceTree": "faf09b3cb7b0a2414187f5978c826432e71b0d0a",
  "changedFiles": [
    "CHANGELOG.md",
    "README.md"
  ],
  "intent": "Update capital-agent-skills README.md and CHANGELOG.md so v0.14.8 clearly summarizes all changes from PR #11 through #24 and team upgrade instructions",
  "decisions": "Kept public open-source boundary (placeholder server URL, no private hostnames), preserved v0.14.8 release-contract version markers, removed stale local observation notice in CHANGELOG, and documented headless harness, trajectory sink, runtime capability loader, SKL-001 through SKL-008, and team re-register guidance",
  "nextActions": "Merge PR into main and refresh local install-manifest.json via setup.sh",
  "verification": "node --test scripts/test-release-contract.mjs (13/13 pass); node scripts/release-contract.mjs check (valid); bash scripts/validate-skills (PASS including open-source audit); git diff --check pass",
  "invalidatesOn": "Any modification to README.md, CHANGELOG.md, or version manifests",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "970da1097ddebc16ba800104e4e9cd4897a7a6e4f9d6fa103f43ff460e117b10"
}
