{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-v1.7-sha-version-and-async-ack",
  "baseCommit": "42fcead99c23409908a9ab06c6bfcc7453ec4769",
  "sourceCommit": "d2d783d81180f3fc5b96379facc825ab2b3445c0",
  "sourceTree": "e16d0b525012a5235936652b569581490c3afa9f",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Upgrade session harvester to v1.7 with running git SHA version reporting, queued_async handling, lastError diagnostics, and 45s git pull stderr capture.",
  "decisions": "Added getHarvesterClientVersion() returning harvester/1.7@<sha>, handled queued_async separately from skippedLowValue, recorded lastError on failures, and captured git pull stderr with 45s timeout.",
  "nextActions": "Merge PR to main so teams can upgrade via the console batch self-update button.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (7/7) and node scripts/audit-open-source.mjs succeeded.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "c6ea0e25ae7ca4517e1167d2675db15967bb54b4649667b4fba0af529b5e8aac"
}
