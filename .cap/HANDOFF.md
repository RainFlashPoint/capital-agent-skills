{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-signal-excerpt-debounce-autoupdate",
  "baseCommit": "fc9c819b43dff4742d6201136e5183b011b0741d",
  "sourceCommit": "1ba50e1455d21d238c5ce414e56d7cdd260c9f5a",
  "sourceTree": "111aa91027e29916472139dd92407c9ea1ea3362",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-cap-session-harvester.mjs"
  ],
  "intent": "Preserve high-signal middle root-cause turns up to 9000 chars, debounce active sessions by 3m, and auto-ff-update clean main checkouts every 6h.",
  "decisions": "Score middle turns by root-cause/exception density, skip mtime < 3m in watch mode, and run clean ff-only git pull every 6h.",
  "nextActions": "Merge PR and reload local daemon.",
  "verification": "node --test test-cap-session-harvester (5 ok) and audit-open-source PASS.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "c988a2c0ea5e98734f2151a7e116cea4856345c8027bf185ec404d7a49178201"
}
