{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/audit-hardening-skills",
  "baseCommit": "3519780cabfc121b1212ebcbc6d4a77bd7b725e5",
  "sourceCommit": "d93b656aacd094d4c30bf19cf5298a9ed5e67e62",
  "sourceTree": "373cd2eb2da6e9ea13b805d25df6b02fbbe84e7e",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-cap-session-harvester.mjs"
  ],
  "intent": "Fix Skills harvester audit items: #8 stop caching queued_async as terminal (re-check after 10m grace window), #9 mark interrupted or errored mega-sessions incomplete so remaining segments resume next pass, #12 reserve dedicated budget for top human corrections/business-boundary turns during maxChars truncation.",
  "decisions": "Bump EXTRACTOR_VERSION to 6 and preserve backward-compatible state file format.",
  "nextActions": "Merge PR to main; online daemons can self-update.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (10/10 passed).",
  "invalidatesOn": "Edits to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "217c827a88f066ae9ec0ba89c16f1ad0b1201e3155cb41e6770dd6f02e3124e8"
}
