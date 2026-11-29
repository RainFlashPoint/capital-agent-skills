# Historical replay and paired Skill variants

SKL-006 uses `runtime/replay/skill-replay.mjs` to keep evaluation data and
execution evidence separate from operator data. A dataset is a synthetic,
versioned manifest with a stable `datasetDigest`, explicit `discovery` and
`holdout` splits, and a digest for every case. A case digest covers its ID,
split, input and expected value, so moving the same case between splits is
detected as leakage. Secret-shaped keys and values are rejected before a
dataset can be registered.

`ReplayDatasetRegistry` stores immutable datasets below
`<root>/<datasetId>/<version>/dataset.json`. The registry rejects symlinked
roots and any path under `.evolution-data`; replay fixtures therefore remain
synthetic and cannot silently write to the operator's real evolution store.
Byte-identical registration is idempotent and a changed version fails closed.

`runPairedReplay` invokes baseline and candidate with the same frozen input
cases. Each result records the case and input digests, outcome, exact artifact
digest, runtime duration, and a normalized safety result. The returned replay
digest intentionally excludes runtime duration because timing is evidence, not
identity. `assertDeterministicReplay` compares the reproducible identity while
allowing declared runtime measurements to vary.

The result is an evaluation artifact. It does not approve, promote, roll out or
write back a Skill. Evolution remains the authority for Proposal, experiment,
evaluation and CapabilityVersion governance.
