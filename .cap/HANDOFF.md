{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/skills-remote-trajectory-sink",
  "baseCommit": "0571a7c523bffec0b9d295be402f222db355ec74",
  "sourceCommit": "3d70ab7c6112a9ac5c8096d7e5d1ae95a0da7336",
  "sourceTree": "c81aedb81b62dd73dd329be9a3e36d2d36f5525f",
  "changedFiles": [
    "runtime/trajectory/event-producer.mjs",
    "runtime/trajectory/remote-sink.mjs",
    "scripts/sync-skills-trajectory.mjs",
    "scripts/test-trajectory-remote-sink.mjs"
  ],
  "intent": "Push redacted local Skills TrajectoryEvents to Server /api/evolution/skills-events in server mode without blocking local execution, plus provide sync-skills-trajectory CLI.",
  "decisions": "Read CAPITAL_AGENT_SERVER_URL and CAPITAL_AGENT_USER_KEY from env or ~/.config/capital-agent/env; skip automatically in local mode or unit tests; fail-open with 2.5s timeout so local /cap execution is never disrupted.",
  "nextActions": "Merge to main and update local ~/.capital-agent/capital-agent-skills install to origin/main.",
  "verification": "12/12 Skills trajectory, local-flow, and remote-sink tests passed.",
  "invalidatesOn": "Changes to runtime/trajectory/event-producer.mjs, remote-sink.mjs, or sync-skills-trajectory.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "3a115f7fe1a058b19e8bbf5eec2ffc8f5723ff856aa08fcb6832c68e9953b778"
}
