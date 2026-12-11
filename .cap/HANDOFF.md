{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-avoid-tcc-prompts",
  "baseCommit": "eab62aa0bfc2087bd0f72a9b48ff3a4305bd0bbd",
  "sourceCommit": "4535dc558bdc1a8b78b62984f513c169c07b21c0",
  "sourceTree": "70e8a611ff3efc9a7499756e3e530d7b9f65f304",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Avoid triggering macOS Desktop/Documents TCC prompts by using session_meta repository_url first and skipping bare protected dirs or non-dev sessions before running git on cwd.",
  "decisions": "Prefer parsed.repoUrl over inspectGitRepo(cwd); filter bare macOS TCC dirs and non-engineering sessions in memory first.",
  "nextActions": "Merge PR and reload daemon.",
  "verification": "node --test test-cap-session-harvester (4 ok) and audit-open-source PASS.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "2ba92e19d7c38d57aa3919d2b879397439cf94f2525c612ee289cf6247d0ae6d"
}
