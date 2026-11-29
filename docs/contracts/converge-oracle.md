# Capability-level Converge Oracle

`runtime/trajectory/converge-oracle.mjs` evaluates the immutable paired replay
artifact produced by SKL-006 together with optional SKL-002 task metrics. It
does not approve or publish a Skill. It returns one of:

- `converge` when a quality dimension improves on the untouched holdout split and every hard gate passes;
- `reject` when safety, correctness, quality or cross-project regression is
  observed;
- `inconclusive` when the evidence is safe but the declared sample or holdout
  minimum is not met, or when no quality dimension is independently available.

The compared dimensions include failure rate, success rate, first-pass success,
human correction rate and mean runtime. Runtime improvement alone cannot produce
`converge`. Candidate safety must be explicitly declared and pass for every
case; correctness must be explicitly known and true for every case unless a
caller deliberately changes the policy. Artifact digests, case input digests,
baseline/candidate pairing and the replay digest are checked before evaluation.

Discovery is retained for candidate diagnosis, but it cannot establish
convergence. Dataset registration and evaluation reject the same input digest
appearing in both Discovery and Holdout. Equal metrics are neutral and return
`inconclusive`; a holdout regression returns `reject`. Cross-project regressions
are supplied as evidence-bearing records and are hard gates. Small samples and
missing task metrics are returned as structured uncertainty instead of being
converted into zero or success. The verdict digest is calculated from the exact
dataset, artifacts, replay identity, policy, complete Task Metrics inputs,
dimensions, regressions and evidence references; generated timestamps are
excluded so the same evidence produces the same verdict.
