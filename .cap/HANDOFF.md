{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "codex/fix-skl-001-oracle",
  "baseCommit": "be811ea4d1ab5770226793c7a4b04531c4ad71c2",
  "sourceCommit": "61da50384a85fa313b9f87ccd2ba0d18fd7a606f",
  "sourceTree": "c81008f6d751c571510040ff9fc73f7f1ac00a61",
  "changedFiles": [
    "docs/contracts/converge-oracle.md",
    "runtime/trajectory/converge-oracle.mjs",
    "schemas/converge-oracle-result.schema.json",
    "scripts/test-converge-oracle.mjs"
  ],
  "intent": "FIX-SKL-001 corrects SKL-007 Converge Oracle evaluation semantics without changing rollout or publication behavior",
  "decisions": "Discovery remains diagnostic only; convergence is established from untouched Holdout evidence; cross-split input digest overlap is rejected; equal metrics are neutral; complete Task Metrics inputs are bound into the verdict digest",
  "nextActions": "Review the exact source and tests, then run the local Skills regression again after any later source change; independent Server Test and Review remain unavailable while the repository Harness is local-only",
  "verification": "Oracle focused tests 10 passed; Node regression 860 passed; Python regression 137 passed; validate-skills PASS; git diff check PASS",
  "invalidatesOn": "Changes to replay split identity, task metric fields, verdict policy, source commit, branch or repository Harness mode",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "ecc38b3c0e7ee94636df42509c411eab8433d43d4b6bc0bf802172a60fabe127"
}
