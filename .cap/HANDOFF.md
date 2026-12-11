{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-parent-workspace-multirepo",
  "baseCommit": "8c3aa4fbaf6085d56f1ae814d4c1f0536c8b9177",
  "sourceCommit": "c6827854f943fb27d3d3171a0896fbfd0571e249",
  "sourceTree": "57d23629e8e05ba9b870caa49c263764b3300641",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-cap-session-harvester.mjs"
  ],
  "intent": "Support multi-repo sessions opened in a parent workspace directory by matching 1-level whitelisted child Git repos against session excerpts.",
  "decisions": "Add listWorkspaceWhitelistedRepos + matchBestWhitelistedSubrepo (requires >=1 mention, strictly whitelisted), bump EXTRACTOR_VERSION=3 to re-check old not_git_repo once, bump harvester/1.5.",
  "nextActions": "Merge PR and reload local daemon.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (6 ok) and audit-open-source ok.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs or scripts/test-cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "e198b88e5894e1d3a9e5f78471c0e5ee3aa8baf8c8789f864ab71a6016a02ce9"
}
