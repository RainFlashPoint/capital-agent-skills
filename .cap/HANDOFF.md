{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-v21-business-quality",
  "baseCommit": "1522b68cf8bc8e418043740ea5c46bc293c211b4",
  "sourceCommit": "84b726c4e1b8d050019c7b8fdcb32a2e5a0c8058",
  "sourceTree": "9f814783f5c5a88e9ca23574859c1b7984fef739",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-harvester-stream-v2.mjs"
  ],
  "intent": "Upgrade Harvester to v2.1: multi-repo parent workspace detection (overriding accidental root .git), disk-verified file-path cross-repo attribution (primary/modified/session-origin/related), heartbeat/automation/skill template stripping, hardened URL/IP/ID/JWT redaction with risk assessment, tiered L0-L3 verification with centered evidence lock-in, and business domain value scoring.",
  "decisions": "Keep authorization strictly bound to real disk-verified git remotes (zero text laundering) while separating session start directory from actual modified/touched business repositories.",
  "nextActions": "Verify all 7 GitHub Actions CI checks pass green, merge PR #45, align Server structured business-rule distillation, and generate v2.1 local read-only business review export.",
  "verification": "node --test scripts/test-harvester-stream-v2.mjs scripts/test-cap-session-harvester.mjs (31/31 PASS) + bash scripts/validate-skills PASS (open-source audit PASS).",
  "invalidatesOn": "Edits to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "0c440c2d38ce1375057ab3c5132cb7441209b1055ee1f459db60b5e22ca549e7"
}
