{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-server-flag-and-heartbeat",
  "baseCommit": "38daaae125d2f2421a4f299558b48f8969d1080a",
  "sourceCommit": "948c7bf0954972d41c4a9c74c819e1395fcb1ff8",
  "sourceTree": "ad91c090d5cc75c41956fd8104b3cb7aa9caac3e",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-cap-session-harvester.mjs"
  ],
  "intent": "Support explicit --server flag, machine heartbeat reporting, 14-day default lookback, and skip Codex guardian subagents.",
  "decisions": "Added --server & --lookback-days 14 to CLI/LaunchAgent, posted heartbeat to /api/experience/harvester/heartbeat, skipped guardian source sessions.",
  "nextActions": "Merge PR and reinstall local LaunchAgent pointing to server origin.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (4 ok) and audit-open-source.mjs.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "a36f16665b2deef6c95f9c1b4259f905089f690302ec709fb103627331cd87db"
}
