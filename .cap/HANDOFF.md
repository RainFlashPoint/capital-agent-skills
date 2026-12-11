{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/harvester-extractor-v2-rescue",
  "baseCommit": "d5ffbdc6cdf5d9e40d74e2e86bc50d5ea6efee7e",
  "sourceCommit": "3164fc9af1ef86578db61f60eb20632f006b9e02",
  "sourceTree": "38fcaf6201924c078cc2334e2050df723d04888c",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Rescue sessions skipped under v1 truncated extractor by re-evaluating them once with EXTRACTOR_VERSION=2.",
  "decisions": "Track extractorVersion=2 in state.files, re-evaluate v1 skipped_low_value once, and include v2+excerpt.length in sourceHash.",
  "nextActions": "Merge PR and trigger remote update + 30d collect.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (5 ok) and audit-open-source ok.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "30b4264fb76c71f565d223cae3cd10622d5f3e34874d08d9f9be75345f1d95e6"
}
