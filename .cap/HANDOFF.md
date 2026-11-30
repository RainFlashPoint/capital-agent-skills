{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "codex/fix-skl-001-oracle",
  "baseCommit": "be811ea4d1ab5770226793c7a4b04531c4ad71c2",
  "sourceCommit": "9860a387e64406d18a936ad5058928eda29a18b8",
  "sourceTree": "9c46123d9cd702bab620c258743b5ed2c4eefe66",
  "changedFiles": [
    "docs/contracts/converge-oracle.md",
    "docs/portal-v11-ui-ownership.md",
    "runtime/trajectory/converge-oracle.mjs",
    "schemas/converge-oracle-result.schema.json",
    "scripts/test-converge-oracle.mjs"
  ],
  "intent": "Define Skills repository ownership for the Portal V1.1 UI while keeping Server as the canonical UI/token host.",
  "decisions": "Skills remains the研发执行能力仓库 and does not duplicate Portal pages or CSS; Server owns the Portal shell, global navigation, shared tokens and Evolution workspace. Skills contributes execution data/contracts only.",
  "nextActions": "Review the exact ownership document and rerun local Skills validation; independent Server Test/Review remain unavailable while the repository Harness is local-only.",
  "verification": "bash scripts/validate-skills: PASS; git diff --check: PASS; docs/portal-v11-ui-ownership.md is the only source change after the previous handoff.",
  "invalidatesOn": "Changes to replay split identity, task metric fields, verdict policy, source commit, branch or repository Harness mode",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "3b10166b6812694aeee417a87c01685a6f901d77f7890e3012ab5e6bf1e81d42"
}
