{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "backlog/skl-002-metrics",
  "baseCommit": "6489df4313a9b21bd898c9dab7ff11ede0fa22e3",
  "sourceCommit": "7c05772a22527a74270f1fd1d73cce92fbfc1ab1",
  "sourceTree": "decf2428fed8bda1d296d4005d286375866eebe6",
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
  "summarySha256": "bf5839c564d2f9918ad543f3ab33cc312b62f9e7dacccc34a85338a81d2a8fb0"
}
