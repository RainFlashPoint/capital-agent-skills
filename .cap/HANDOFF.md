{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "backlog/skl-002-metrics",
  "baseCommit": "6489df4313a9b21bd898c9dab7ff11ede0fa22e3",
  "sourceCommit": "39ab87a112efdbb8542be7fd7370fcaa46f03e12",
  "sourceTree": "a2043964630db36e84ceaaa811dd831f12c4977f",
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
  "summarySha256": "9c839437425d8393f544908cdbd657394889e9e95eff5e8a6772ae3124481730"
}

