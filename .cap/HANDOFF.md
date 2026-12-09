{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/headless-harness-core",
  "baseCommit": "a66d616f1ff5b8aea4de9690956c2716e921993f",
  "sourceCommit": "a3021dd6cc2572fc41a17b97e87c68a087f56bdf",
  "sourceTree": "75ae70d961afbbe7f6796aebee897b7fe2abec50",
  "changedFiles": [
    "docs/contracts/headless-runner-harness.md",
    "runtime/headless/runner-harness.mjs",
    "scripts/test-headless-harness.mjs"
  ],
  "intent": "Extract the irreducible deterministic SDLC core of capital-agent-skills into runtime/headless/runner-harness.mjs for lightweight use by both local IDEs and 157 headless Runners.",
  "decisions": "Encapsulated protected-branch workspace verification, fail-closed active-capability-loader, fresh-context independent review gate with commit/tree binding and plain-language summary check, and non-blocking trajectory evidence upload.",
  "nextActions": "Merge to main and mount/sync headless runner harness core on 10.66.19.157 for capital-loop-runner.",
  "verification": "node --test test-headless-harness + test-m3-runtime-capability-loader + test-trajectory-remote-sink 7/7 PASS; bash scripts/validate-skills PASS; git diff --check PASS.",
  "invalidatesOn": "Further edits to runtime/headless/runner-harness.mjs or headless-runner-harness.md.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "b510a67d980bb9d37ddb134c06210a9efd084e16cf50da60a39aefb7604c8423"
}
