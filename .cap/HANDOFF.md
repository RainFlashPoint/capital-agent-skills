{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-v23-batch-l2-redact",
  "baseCommit": "922a05e8232acd3bd0334d4b3cb46f51644323d5",
  "sourceCommit": "dca97c9e74c7d8f334ea5bea813de1530ca585b7",
  "sourceTree": "10bf4efeacedd6666b6bc6ad82b4dba7437cd3de",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Harvester v2.3 surgical fixes: (1) prevent intermediate batch premature emission & preserve modifiedLocalPaths/inspectedLocalPaths across batches and crash-resume (#60/#61 parity); (2) eliminate L2_ci_or_merge false positives (#90/#95/#96/#98/#184/#469 + CI lint); (3) redact space-separated AccessKey/token, Chinese password literals, SignSN/cert SN, and private IPv4 repo display URLs.",
  "decisions": "Keep changes surgical, zero new dependencies, Node 20+ compatible, open-source audit clean.",
  "nextActions": "Verify all 7 GitHub Actions CI checks pass green and merge.",
  "verification": "node --test scripts/test-harvester-stream-v2.mjs scripts/test-cap-session-harvester.mjs (37/37 PASS) + bash scripts/validate-skills PASS.",
  "invalidatesOn": "Edits to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "e2dc1ebdffa751bc1a15e4a2f55c5e8a73c558d634fb2344a49714d78e98eb42"
}
