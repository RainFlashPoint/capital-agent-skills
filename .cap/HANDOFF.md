{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/setup-reauth-on-401",
  "baseCommit": "9306c8891f662d6dba6eb81f705716c95f2f295f",
  "sourceCommit": "d42ffec5769c930d7a0ebc2714429d8ecb1e6ab9",
  "sourceTree": "2cf7b3be5d92ea6fe41b3c2e7f8959d096ce1c85",
  "changedFiles": [
    "scripts/setup.mjs"
  ],
  "intent": "Re-trigger browser device auth in setup.mjs when existing CAPITAL_AGENT_USER_KEY in ~/.config/capital-agent/env is rejected with 401/403.",
  "decisions": "Call checkPlatformHandshake before skipping device auth; clear stale userKey when HTTP status is 401 or 403.",
  "nextActions": "Merge PR so re-running the team one-liner automatically refreshes expired keys.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (5 ok) and audit-open-source ok.",
  "invalidatesOn": "Any edit to scripts/setup.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "321e34f36bba6e4768a944a8fed89ef194c257b316935ab455e1009bb2d03b10"
}
