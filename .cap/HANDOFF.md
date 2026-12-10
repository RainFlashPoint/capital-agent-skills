{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "docs/clarify-headless-core-boundary",
  "baseCommit": "e122041f6245b961762d5f7bac75007a48aa46a8",
  "sourceCommit": "e367de3a65c2bd6ea21e3b7551e87b445c1ea608",
  "sourceTree": "8ccb4f753f08c90253e60765490c9e953e250d17",
  "changedFiles": [
    "README.md"
  ],
  "intent": "Document runtime/headless/runner-harness.mjs as the lightweight SDLC Harness core in README.md and mark legacy standalone utilities as optional compatibility modules, while clearing the private IPv4 address from .cap/HANDOFF.md.",
  "decisions": "Preserved all release-contract markers and version metadata untouched; removed private host references to satisfy open-source security audit.",
  "nextActions": "Merge PR and keep Skills headless core aligned with Server runner integration.",
  "verification": "Passed 16/16 headless and release-contract tests, bash scripts/validate-skills including open-source audit, and git diff --check.",
  "invalidatesOn": "Changes to runtime/headless/runner-harness.mjs or release-contract README markers.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "b97cd84ad78775d9af5f240ad8a2a9c23b4fcd27c0ec7d3426acc47604102ad8"
}
