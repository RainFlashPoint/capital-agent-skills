{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/auto-refresh-activation-rules",
  "baseCommit": "b4cbd1bdb893167268fc408f760122e023397876",
  "sourceCommit": "c4aea195f938a983bf932c595ac7aa6d300375d7",
  "sourceTree": "c67fa41bfe8c4bc635dd497f393ede6b33ef7efd",
  "changedFiles": [
    ".claude-plugin/marketplace.json",
    ".claude-plugin/plugin.json",
    "CHANGELOG.md",
    "README.md",
    "scripts/cap-status.mjs",
    "scripts/setup-lib.mjs",
    "scripts/setup.mjs",
    "scripts/test-cap-status.mjs",
    "scripts/test-setup.mjs"
  ],
  "intent": "Reconcile linked client activation rules on regular version checks even when the installed code is up to date.",
  "decisions": "Keep Git verification and editor instructions separate. Update only an owned delimited block in an existing linked client. Preserve personal instructions and mode. Keep explicit manual refresh as a fallback.",
  "nextActions": "Check ordinary cap-status after an upgrade from an older installer, then run it again and confirm that current files remain unchanged.",
  "verification": "See scripts/test-setup.mjs and scripts/test-cap-status.mjs for linked client, cache, offline, repeat and exclusion scenarios. Rerun bash scripts/validate-skills and the impacted Node suites. 待接收者复核。",
  "invalidatesOn": "Changes to installation ownership, Git update checks, activation markers, client paths or the compact status contract.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "b08056a6093f0704a2d50fcbfc7a3dc0ab27be51709b465b1a8ec7f08cfe6b3b"
}
