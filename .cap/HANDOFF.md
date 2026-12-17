{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/pre-freeze-final-closure",
  "baseCommit": "f004400e68039841f32a16595de8b85cdd67cba2",
  "sourceCommit": "f084e30aed34a0e521c384297544c82ccf403ed3",
  "sourceTree": "ef56ee00a1f587aee8e5ce3bfcca95b288fabf46",
  "changedFiles": [
    "runtime/trajectory/event-producer.mjs",
    "runtime/trajectory/remote-sink.mjs",
    "test/pre-freeze-skills-retry.test.mjs"
  ],
  "intent": "Prevent Skills trajectory producer from marking events synced on HTTP 200 with unparseable body or non-zero business code.",
  "decisions": "Require explicit code===0 or ok===true and accepted>=1 && rejected===0 in remote-sink.mjs and event-producer.mjs.",
  "nextActions": "Deploy to 10.66.19.157 and observe natural production runs without mutating historical records.",
  "verification": "node --test test/pre-freeze-skills-retry.test.mjs test/trajectory-metrics.test.mjs (6/6 passed).",
  "invalidatesOn": "Any schema or delivery contract change in skills.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "e2458e6b4fef85132d1fdc5c6538cce397ef2ba1f2926f02d021194a38ec684e"
}
