# Headless Runner Harness Contract (`runtime/headless/runner-harness.mjs`)

## Purpose

Distills the irreducible deterministic SDLC core of `capital-agent-skills` into a lightweight, zero-interactive-overhead runtime shared by **local IDEs** and **157 headless Runners (`capital-loop-runner`)**:

1. **Workspace & Protected-Branch Boundary (`verifyHeadlessWorkspace`)**: verifies canonical Git root, rejects direct mutations on `main`/`master`/`production`/`release`, and binds exact `sourceCommit` + `sourceTree`.
2. **Fail-Closed Capability Loader (`loadHeadlessCapabilities`)**: loads Evolution-promoted policies via `active-capability-loader.mjs` with full digest verification and automatic baseline fallback.
3. **Fresh-Context Independent Review Gate (`validateIndependentReviewGate`)**: enforces read-only review (`sourceMutated: false`), exact commit/tree binding, independent reviewer context, zero open `P0/P1/high/critical` blockers, and a non-empty plain-language summary for IM approval cards.
4. **Non-Blocking Evidence & Trajectory Sink (`emitHeadlessEvidence`)**: uploads structured receipts to Server `/api/evolution/skills-events` for Experience harvesting and Evolution observation.

## Boundary Separation

Non-SDLC utilities (static requirement boards, duplicate ontology engines, interactive numbered prompts) remain outside this headless kernel:
- Business ontology, SLS log investigation, and post-release defect attribution belong to `capital-agent-ticket`.
- Release ledger, shared Portal UI, and central knowledge governance belong to `capital-agent-server`.
- Cross-source diagnosis, isolated experiments, and promotion governance belong to `capital-agent-evolution`.
