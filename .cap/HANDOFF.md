{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "fix/p0-governance-rework-r15",
  "baseCommit": "ee66419a8ff84b94593f533480448a305eeabdc7",
  "sourceCommit": "c51130bcd61476cdc839b646e52856de3c9ff94f",
  "sourceTree": "041ebf4474474e887d0f9069155b90cd947c7d9a",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/harvester-stream-v2.mjs",
    "scripts/test-p0-harvest-eligibility-and-attribution.mjs"
  ],
  "intent": "Round-15 final narrow Skills closure: allow complete JSON tail without trailing newline during legacy reconciliation, preserve timestamp-less events once inside the [pStart, readOffset) window, and fail-closed (skip incremental harvest on that file) whenever legacy reconciliation does not complete cleanly.",
  "decisions": "Add opt-in allowCompleteTailWithoutNewline=true to streamParseSessionDelta for legacy reconciliation only; track enteredWindow so missing-ts user corrections after pStart are never dropped; add if (!reconComplete) continue so incremental harvesting never proceeds on an unverified legacy state.",
  "nextActions": "Verify 7/7 green CI, merge to main, and freeze for observation; Server remains untouched at 7ccb445 and 157 stays frozen.",
  "verification": "Local node --test 91 passed, 0 failed across all P0-1/P0-2/R3-R15 scenarios including trailing JSON without newline and missing-timestamp user corrections.",
  "invalidatesOn": "Any subsequent edit to scripts/harvester-stream-v2.mjs or scripts/cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "c8cd32715cd561bfffe2ec66016ed75eed783230e0843137790e9c162cc7cd88"
}
