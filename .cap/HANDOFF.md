{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "codex/p1-1-harvester-queue-fairness",
  "baseCommit": "9c2ce256fb6bec7fc7b4be70895c1795be349dfc",
  "sourceCommit": "fb3e51c9d166bfcde0f378ee917b2f5779c676a5",
  "sourceTree": "d328d89df43fce1b03a6ba8e3890260fe3a79de9",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-fairness.mjs"
  ],
  "intent": "Fix Skills harvester outbox queue starvation with fair round robin scheduling, progressive queued async backoff, and honest backlog heartbeat status",
  "decisions": "Sort previously attempted due items by least recently attempted timestamp so slow failing queued async items cannot starve due retry backoff items, track attemptCount and asyncRequeueCount with exponential backoff, prevent multi episode session files from backdating sibling timestamps, report stalled backlog and distillConfirmed in heartbeat",
  "nextActions": "Sync local main so resident harvester picks up fair scheduling immediately",
  "verification": "41 of 41 Skills harvester tests passed including 4 round 6 queued async vs 8 retry backoff fairness simulation",
  "invalidatesOn": "Changes to cap session harvester or harvester stream v2",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "d01e928f39aa695078eb1a27a0dba1fa165a00a2a8fc3dca5f49a3b07601d28e"
}
