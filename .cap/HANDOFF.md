{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-live-progress-and-signal",
  "baseCommit": "f1781983310409ea3bed5a7298b34b176752a112",
  "sourceCommit": "a961868b4016d7479392166f0d679186b27990af",
  "sourceTree": "3adeb85698efb215d2e57914d2704b9d029f5f94",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Report real-time 0-100% progress during remote collect and self_update, and send platform/version on 20s poll for live connection signal.",
  "decisions": "Add onProgress callback to runHarvesterOnce, post to /commands/:id/progress during scan/distill/update, and bump client_version to harvester/1.4.",
  "nextActions": "Merge PR and reload local daemon.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (5 ok) and audit-open-source ok.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "a2acb3671fbf24b492f9b24fb582e11788a512990106cdcb0cb4e1557a4e79cc"
}
