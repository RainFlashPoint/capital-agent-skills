{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "codex/skl-001-negative-signal-events",
  "baseCommit": "8c52f456a205b3ecc4e4c9ddb9af9e69f5391cfd",
  "sourceCommit": "cf6749cf6cfc1cb71c8bdc8f9e5bbbd79923f69b",
  "sourceTree": "1a0e209b60bb3ee15b725e8532da32f0f460a859",
  "changedFiles": [
    "runtime/execution/local-flow.mjs",
    "runtime/trajectory/event-producer.mjs",
    "runtime/trajectory/task-metrics.mjs",
    "scripts/cap-execute.mjs",
    "scripts/cap-trajectory-signal.mjs",
    "scripts/test-trajectory-signals.mjs"
  ],
  "intent": "Complete SKL-001 Evolution-aligned structured negative-signal trajectory emission on top of origin/main (8c52f45) without breaking existing local-flow, task-metrics, .cap/STATE.md single-writer, or .cap/history/index/*.json.",
  "decisions": "Align runtime/trajectory/event-producer.mjs strictly with Evolution TrajectoryEvent 1.0.0 schema (remove extra commit/branch from source, anchor commit/branch in payload, omit empty scope keys, emit sha256 record_digest, redact secrets and hidden reasoning/raw conversation); add createSignalEvent/appendSignalEvent for failure.detected, test.completed, execution.retried, execution.recovered, human.corrected; wire opt-in emitSignals in local-flow.mjs and cap-execute.mjs plus read-only-STATE CLI scripts/cap-trajectory-signal.mjs.",
  "nextActions": "Review and merge codex/skl-001-negative-signal-events into main via PR/Server Gate; optionally follow up in Evolution to ingest .cap/trajectory/events.jsonl alongside .cap/history/index/*.json.",
  "verification": "./scripts/validate-skills PASS (including ontology & open-source audit); 51/51 trajectory/signal/local-flow/oracle/replay/rollout tests PASS; 70/70 execution/history-rules/experience-payload regression tests PASS; cross-verified 6 Skills-emitted negative signals against Evolution validateTrajectoryEvent and analyzeEvents (2 patterns across 3 executions). Independent Cap Gate not run in local mode.",
  "invalidatesOn": "Changes to runtime/trajectory/event-producer.mjs, runtime/trajectory/task-metrics.mjs, runtime/execution/local-flow.mjs, scripts/cap-execute.mjs, scripts/cap-trajectory-signal.mjs, or main baseline.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "da38df04403f28204a9db38590c313a34ddc32916c60e50e63329023848fb7aa"
}
