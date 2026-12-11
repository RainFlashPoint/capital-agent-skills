{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-windows-daemon",
  "baseCommit": "ee8a6ae9ee29d63cecce5720c6ad171ee04dce68",
  "sourceCommit": "fd6696f0af46a9dbe6dbf5630c562c0ef018899c",
  "sourceTree": "1b1fc9f79bdd7967c0d66d1cbd4f38873a3dbf81",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs"
  ],
  "intent": "Support --install-daemon, --status, and --uninstall-daemon natively on Windows without admin/UAC or terminal popups.",
  "decisions": "Use silent Startup VBS + auto-restarting cmd loop on win32, set windowsHide on all git/powershell child calls, and write harvester.pid in watch mode.",
  "nextActions": "Merge PR and instruct Windows teammates to re-run the one-liner.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (5 ok), audit-open-source ok, --status ok on macOS.",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "1b998b68ffdb2c315c9060a330e3ae1768094be579686164516a7d87c6ca08f9"
}
