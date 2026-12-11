{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-archived-sessions-and-auth-fix",
  "baseCommit": "3be33b77feffbb50fa882d43defb4689a566fafa",
  "sourceCommit": "ccb8373df7fc2b95bd1ed6aee8b1f2e36eb28467",
  "sourceTree": "9d8b42eb94c2613b2d42adeb648a0a5c7fba9a1c",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Include ~/.codex/archived_sessions in session scanning and strip surrounding quotes from env key/url with 401 guidance.",
  "decisions": "Add archived_sessions walk, add cleanEnvValue quote stripping, and return explicit 401 re-login hint.",
  "nextActions": "Merge PR and reload local daemon.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (5 ok) and audit-open-source ok.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "7ff206199544fd09b946eceb42cac0dfe169ab9107fbcdc49832e6a06f54ec42"
}
