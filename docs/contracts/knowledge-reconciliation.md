# Local History ↔ central Knowledge reconciliation

Skills remains the source of local execution history; Server remains authoritative for central knowledge lifecycle. The client reconciler in `scripts/knowledge-reconciliation.mjs` joins the two records only when the Task, delivery Commit and document identity match exactly.

Each accepted Server record carries a monotonic `revision`, a `sha256:` content digest and one explicit lifecycle state: `received`, `candidate`, `validated`, `promoted`, `deprecated` or `rejected`. The local history index records the document ID, revision, digest, state and reconciliation timestamp. A JSONL receipt is appended under `.cap/knowledge-reconciliation.jsonl` for every accepted version, including the previous version and a deterministic receipt digest.

The operation is idempotent under retries and serialized with a repository-local lock. Replaying the same Task/Commit/document/revision/digest returns `unchanged`; a lower revision returns `stale_remote`; a same-revision digest mismatch fails closed. Missing history, a missing delivery Commit, Task/Commit/document mismatch, invalid scope, invalid state or a `.cap`/index/receipt symlink is rejected before any write. Local `pending-sync` or `local-only` history becomes `synced` only after this exact reconciliation succeeds.

The receipt is evidence of synchronization, not approval or adoption. Server lifecycle states remain authoritative and are never collapsed into a local claim of validation or promotion.
