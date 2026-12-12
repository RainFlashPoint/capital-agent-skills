{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-v2-streaming-episodes",
  "baseCommit": "251050f739c653f6212deabbce7338a59f43bb66",
  "sourceCommit": "a482a86aee7f7d19c0e4312617f7bf3c77312072",
  "sourceTree": "f927a31ddb17aa487eb1f1161243bbed01dc9eb7",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Upgrade local session harvester to v2.0: remove 32MiB cap with native byte-offset streaming + .jsonl.zst Zstd streaming decompression, line-1 early abort for all subagent/exec sessions, cross-pass pendingEpisode preservation, repo-isolated Episode aggregation with 5-slot human-correction-first formatting, full-content SHA-256 deduplication, structured JSON/JDBC/PEM redaction, and server+user scoped durable JSONL outbox with pre-send live whitelist verification and exponential backoff.",
  "decisions": "Keep zero third-party native dependencies (Node built-in zlib.createZstdDecompress with zstd CLI fallback, atomic JSON state + JSONL outbox) for seamless macOS and Windows Git Bash installs.",
  "nextActions": "Merge PR #43 to main; align Server compat PR and let online daemons self-update.",
  "verification": "node --test scripts/test-harvester-stream-v2.mjs scripts/test-cap-session-harvester.mjs (21/21 passed) + full 4,747-file real dry-run (0 parse errors, 842 Episodes, 190 human corrections).",
  "invalidatesOn": "Edits to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "73a1c5dbe708d903de3d0c3056aaccdfafa93d90a390c61b62d3fcbf9765154e"
}
