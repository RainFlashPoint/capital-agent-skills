{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "backlog/skl-002-metrics",
  "baseCommit": "6489df4313a9b21bd898c9dab7ff11ede0fa22e3",
  "sourceCommit": "b3799c01ff173a9208f48b6acbaf81b2a6c22c6c",
  "sourceTree": "ce93b0f2f0cc0aa35ba3fbee2faa237201c34b31",
  "changedFiles": [
    "runtime/trajectory/task-metrics.mjs",
    "scripts/test-local-test-provider.mjs",
    "scripts/test-release-contract.mjs",
    "scripts/test-trajectory-metrics.mjs",
    "test/trajectory-metrics.test.mjs"
  ],
  "intent": "Implement SKL-002 metrics and repair the existing Skills CI regression caused by the builtin contract guard projection",
  "decisions": "Reuse SKL-001 events for deterministic windowed metrics and update the maintenance profile test to assert stable command fields plus the now-required builtin contract guard instead of deep-equality against the old projection",
  "nextActions": "Push the exact CI-fix candidate, refresh PR #11 checks, and retain independent Cap provider status separately.",
  "verification": "Canonical metrics tests 4 passed; trajectory events 6 passed; local Test Provider regression 59 passed; full Skills Node regression 43 files passed, 0 failed, 0 timed out; validate-skills PASS; diff check PASS",
  "invalidatesOn": "Changes to normalized event fields, contract guard projection, task identity correlation, terminal status semantics or metric denominator rules",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "c51a75ac4296af8c8f24c036c4b88f9a075a9c851de4c14d00cc9279e77a0aae"
}
