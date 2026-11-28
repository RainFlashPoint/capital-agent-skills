{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "backlog/skl-002-metrics",
  "baseCommit": "6489df4313a9b21bd898c9dab7ff11ede0fa22e3",
  "sourceCommit": "c0dbf51099c0a3d854ba4a68b52126888d7ff661",
  "sourceTree": "eb09df123e9f0b91549255c71dce8d13dd71fc7f",
  "changedFiles": [
    "runtime/trajectory/task-metrics.mjs",
    "scripts/test-trajectory-metrics.mjs"
  ],
  "intent": "Implement SKL-002 deterministic Task-level outcome metrics over normalized trajectory events",
  "decisions": "Reuse SKL-001 event identity and evidence refs; compute windowed first-pass success, success, retry, recovery, human correction and repeated investigation metrics; bind Task/Session/Commit/Skill version and expose unavailable semantics for missing identity or terminal evidence",
  "nextActions": "Push the exact candidate, nominate it for local quality verification, open the SKL-002 review and update the CAE execution ledger",
  "verification": "Trajectory metrics tests 4 passed; trajectory event regression tests 6 passed; validate-skills PASS; diff check PASS",
  "invalidatesOn": "Changes to normalized event fields, task identity correlation, terminal status semantics, window boundaries or metric denominator rules",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "ace6592fa113813b660a6c068b82ea6992b9706e650eb4f8469b3b82d338e51c"
}
