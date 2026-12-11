{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-remote-command-poll",
  "baseCommit": "aff794fe1dd4a4d8dce6e441e83cbe8e008ac657",
  "sourceCommit": "ca935a75d04b22171eb3489cc7852a556e2ba40c",
  "sourceTree": "77014d41c78aff9f2a3f45ab480d5d4769202d2d",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Enable watch daemon to poll safe collect_now commands every 20s and ack bounded collection summary.",
  "decisions": "Poll /api/experience/harvester/commands/poll every 20s, execute only fixed collect_now action with bounded params, ack completion.",
  "nextActions": "Merge PR and reload local LaunchAgent.",
  "verification": "node --test test-cap-session-harvester (4 ok) and audit-open-source PASS.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "afdecc6aadd309a8acb62f22a782fbe3e8baee21034cbffe74f78aa9a92c4443"
}
