{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "codex/m3-runtime-capability-loader",
  "baseCommit": "33b1d2abe804e2d4d708648cd5aff16221a2c2a0",
  "sourceCommit": "466e1eba0777d53cd1dd86486c6444608d01c660",
  "sourceTree": "1c6ea4231b6dbffc93e2365ae04f63104586bb7b",
  "changedFiles": [
    "runtime/execution/local-flow.mjs",
    "runtime/rollout/active-capability-loader.mjs",
    "scripts/cap-execute.mjs",
    "scripts/test-m3-runtime-capability-loader.mjs"
  ],
  "intent": "Connect Skills runtime to Evolution active capability bindings with fail-closed digest verification and emit loaded_capability receipts in .cap/trajectory/events.jsonl.",
  "decisions": "Added active-capability-loader verifying binding_digest, tenant scope, symlink isolation, and artifact SHA-256 with baseline fallback; wired optional --evolution-data-dir / CAP_EVOLUTION_DATA_DIR into cap-execute and local-flow trajectory payloads.",
  "nextActions": "Merge Skills M3 PR after GitHub Actions CI passes.",
  "verification": "21 of 21 runtime capability loader, trajectory signal, and execution regression tests pass locally with clean git diff check.",
  "invalidatesOn": "Changes to capability-active-binding/v1 schema or local-flow trajectory payload contract.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "a0429bfebe4cc5925811bc3cc766ec5cb32b3c4d8fd1571b666dc7607c6a6fd2"
}
