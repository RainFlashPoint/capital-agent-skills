{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-handle-remote-self-update",
  "baseCommit": "7bc4c299c23d48d2484f166e027dcf129befacaf",
  "sourceCommit": "15a367c5866a2b80c4b55edaf4ed9130c74d0e1b",
  "sourceTree": "4db03acba5ab7ffea43a2818bb97273021b6d49e",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Handle fixed self_update command safely via clean main ff-only git pull and ack before clean exit for LaunchAgent restart.",
  "decisions": "Handle action=self_update with trySafeSelfFastForwardDetailed, ack before exit(0), and set debounceActiveMs=0 on remote collect_now.",
  "nextActions": "Merge PR and reload local daemon.",
  "verification": "node --test test-cap-session-harvester (5 ok) and audit-open-source PASS.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "ecd9c3728989999f19ff83d0f6c8ef82f00050c7afbeb9c2833c4f4d5b9e8626"
}
