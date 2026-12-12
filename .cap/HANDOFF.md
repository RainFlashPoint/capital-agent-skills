{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-repo-and-traceability",
  "baseCommit": "30cd3a4d087a007bc2c3f7f06b42ed051100835d",
  "sourceCommit": "2fe618e9356e861e246460f100162af3f6e5dea2",
  "sourceTree": "2291b501cc5ae2e1c210e5e1127efe116070a8d3",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Close Skills-side P1 convergence items: (1) preserve pre-whitelist rawModifiedRepositories and block episodes whose modified repos are all outside the whitelist instead of falling back to a whitelisted read-only reference repo (both at attribution time and pre-send live whitelist gate); (2) forward stable session_id in harvester payloads; (3) do not attach current workspace git HEAD/branch to historical (>24h) episodes.",
  "decisions": "Keep pure read-only investigations (zero modified repos) attributing cleanly to touched whitelisted repos.",
  "nextActions": "Merge PR #50 and verify GitHub Actions CI passes.",
  "verification": "39/39 PASS across test-cap-session-harvester & test-harvester-stream-v2; audit-open-source PASS; validate-skills PASS.",
  "invalidatesOn": "Edits to harvester-stream-v2.mjs or cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "6dff72c6d9cdf443e3bb4eb8f9c8ab11f85024b49e6e8697e07f66c891c40b5d"
}
