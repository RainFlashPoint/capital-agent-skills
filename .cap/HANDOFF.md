{
  "schema": "cap-team-handoff/v1",
  "repository": "remote:github.com/RainFlashPoint/capital-agent-skills",
  "branch": "feat/harvester-v1.8-business-guidance-priority",
  "baseCommit": "b5d30f07384667e97e168ef477051a1b91cfeb00",
  "sourceCommit": "c2aaaaedb855bfa61dffb9ea2b98342742037146",
  "sourceTree": "adc978de9dc1189d7f87c4b50d2d7c3b71448cff",
  "changedFiles": [
    "scripts/cap-session-harvester.mjs",
    "scripts/test-cap-session-harvester.mjs"
  ],
  "intent": "Upgrade session harvester to v1.8 (extractor v5) to prioritize human developer business-boundary statements, corrections, and domain guidance turns ahead of AI code logs.",
  "decisions": "Added BUSINESS_GUIDANCE_RE, boosted user guidance turns 2.2x, reserved 6 dedicated human guidance turn slots (+ immediate AI replies) in buildEngineeringExcerpt, and relabeled roles to [研发原话 / 业务指引] vs [AI 排查与回应].",
  "nextActions": "Merge PR to main so admin can one-click batch upgrade all team machines to harvester/1.8.",
  "verification": "node --test scripts/test-cap-session-harvester.mjs (8/8) and node scripts/audit-open-source.mjs (PASS).",
  "invalidatesOn": "Any edit to scripts/cap-session-harvester.mjs or scripts/test-cap-session-harvester.mjs.",
  "verificationStatus": "pending-verification",
  "nonTransferable": "Task / Session / authorization / Gate / Delivery / Outbox / PASS",
  "summarySha256": "f8807d28bdd2935ae8d3faa20fce7d96034509b593e802d86dd357523d924ee3"
}
