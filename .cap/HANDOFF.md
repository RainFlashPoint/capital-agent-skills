{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "codex/m1-skills-trajectory-and-recon",
  "baseCommit": "afc90ed5c62f26cc3ff52a11b03525661c8b2a9e",
  "sourceCommit": "e3e4bb6bfa640472185c6e8133b61c9235ace7ee",
  "sourceTree": "fc1d3cb0e3461b397c38887c2347d252fb9a92a3",
  "changedFiles": [
    "scripts/cap-execute.mjs",
    "scripts/cap-status.mjs",
    "scripts/test-m1-trajectory-and-status-recon.mjs"
  ],
  "intent": "Enable default .cap/trajectory/events.jsonl emission in cap-execute (opt-out via --no-trajectory or CAP_TRAJECTORY_DISABLED=1) and automatically surface bounded local history recon hints in cap-status when .cap/history/index exists.",
  "decisions": "Defaulted trajectory tenantId to 'default' in resolveTrajectoryOptions without guessing repositoryId/projectId, added --no-trajectory opt-out, and added fail-safe read-only inspectLocalHistoryHints in cap-status preserving statusDecisionSignature and compact projection.",
  "nextActions": "Merge after GitHub Actions CI passes.",
  "verification": "28/28 targeted and regression tests pass locally; git diff --check clean.",
  "invalidatesOn": "Changes to cap-execute CLI flags, trajectory event schema, or cap-history-recon index contract.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "4d024e437aadda5e65f391dae3fd0ffb20758bc086fbf56199fd547c62fe4903"
}
