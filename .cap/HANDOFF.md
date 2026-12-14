{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p1-harvester-heartbeat-health",
  "baseCommit": "6695f30983e459120fca9f9085089fd4d0a2fe35",
  "sourceCommit": "b2bcb8a4f0edc281a06ff7045cb00ad573d71cee",
  "sourceTree": "9ea2664e745246051e582c14630a45a69b05a55e",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-cap-session-harvester.mjs"
  ],
  "intent": "Fix P1-3 harvester heartbeat to report failure and backlog health metrics",
  "decisions": "Include status ok errors parseErrors queuedAsync outboxPending retryBacklog oldestPendingAgeSec and lastError in machine heartbeat summary",
  "nextActions": "Roll out updated harvester script and inspect fleet heartbeat health",
  "verification": "Ran 40 harvester unit tests including new heartbeat failure and backlog assertion",
  "invalidatesOn": "Changes to harvester heartbeat payload schema",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "7e48b23705cc8cd81b17ecd262197356a37a5bb19e819612f544e3d0d31ca269"
}
