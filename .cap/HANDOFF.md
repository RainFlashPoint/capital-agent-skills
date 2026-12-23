{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/handoff-private-ipv4-guard",
  "baseCommit": "6f0d28d9d68cda35f8b88d7f4265f640bb6a5d38",
  "sourceCommit": "eee698e5fc4ca8ed13823df78c19bbf6e4fb1375",
  "sourceTree": "8867e69eca1bf0138be0574864b294a99c004c49",
  "changedFiles": [
    "scripts/cap-team-handoff.mjs",
    "scripts/test-git-hook.mjs"
  ],
  "intent": "Block private IPv4 literals in team handoff drafts so committed handoff metadata always satisfies the open-source security audit.",
  "decisions": "Added RFC1918 private IPv4 pattern detection to SENSITIVE in scripts/cap-team-handoff.mjs, added a regression assertion in scripts/test-git-hook.mjs, and regenerated a clean team handoff.",
  "nextActions": "Merge pull request into main and confirm GitHub Actions CI passes all audit and regression gates.",
  "verification": "Sixteen test-git-hook cases, release-contract worktree check, and validate-skills open-source audit passed.",
  "invalidatesOn": "Changes to open-source audit redaction rules or team handoff schema.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "2dc70f16db33810b59c7ac4b24a7bc3c7992b8ad446550ffb764763f8ddaaa8c"
}
