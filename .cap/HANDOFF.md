{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/flywheel-megasession-and-quick-switch",
  "baseCommit": "1cd8f9e29573ace017de674518521560525168ed",
  "sourceCommit": "85f741e749a395d3cdfaa1c8f946c5906807643e",
  "sourceTree": "3b618154794ea97db84a1ca4b69227d4ddb61fb5",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/cap-session-root.mjs",
    "scripts/setup-lib.mjs",
    "scripts/test-cap-session-harvester.mjs",
    "skills/cap-flow/references/progress-protocol.md",
    "skills/cap/SKILL.md"
  ],
  "intent": "Slice mega-sessions by idle/turn boundaries, attribute arbitrary-dir sessions via whitelist excerpt matching, and add --quick repo switch to remove forced session restarts.",
  "decisions": "Add splitSessionIntoSegments & matchWhitelistRepoFromExcerpt (EXTRACTOR_VERSION=4, harvester/1.6), add --quick to switchSessionRoot, and relax forced repo-switch blocking in cap skill + activation rules.",
  "nextActions": "Merge PR and reload local Mac daemon.",
  "verification": "60/60 node tests (harvester, session-root, setup, rule-drift), audit-open-source, and validate-skills all ok.",
  "invalidatesOn": "Any edit to harvester, session-root, setup-lib, cap SKILL.md, or progress-protocol.md.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "bbb34c3d1a04486910afc4abd889252f1797748735d5a0536485a2b88b0cd978"
}
