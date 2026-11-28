{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "backlog/skl-002-metrics",
  "baseCommit": "6489df4313a9b21bd898c9dab7ff11ede0fa22e3",
  "sourceCommit": "1436ef57aed38954ee26b48786f46758dd1fbb98",
  "sourceTree": "a3cfde3a632a844cc4a76b0696dbf3cf05c5c567",
  "changedFiles": [
    "runtime/trajectory/task-metrics.mjs",
    "scripts/test-trajectory-metrics.mjs",
    "test/trajectory-metrics.test.mjs"
  ],
  "intent": "Implement SKL-002 deterministic Task-level outcome metrics over normalized trajectory events with a canonical quality entry point",
  "decisions": "Reuse SKL-001 event identity and evidence refs; compute windowed first-pass success, success, retry, recovery, human correction and repeated investigation metrics; bind Task/Session/Commit/Skill version and expose unavailable semantics for missing identity or terminal evidence; provide the frozen Cap test command under test/trajectory-metrics.test.mjs",
  "nextActions": "Nominate the pushed exact candidate for local quality verification, open the SKL-002 review and update the CAE execution ledger",
  "verification": "Canonical trajectory metrics tests 4 passed; trajectory event regression tests 6 passed; validate-skills PASS; diff check PASS",
  "invalidatesOn": "Changes to normalized event fields, task identity correlation, terminal status semantics, window boundaries or metric denominator rules",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "501285710ba17db1513125b68ba4576b62b1ee0cfdf14233b9e68a7a2d5a54ef"
}
