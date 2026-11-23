# Current-snapshot baseline adoption

Legacy migration restores the canonical historical base but cannot restore the
old Task's creation-time dirty-file ownership. When a human explicitly accepts
the risk, this repository can record a separate current-snapshot adoption.

The adoption record is created only after all of these are true:

- the authenticated canonical Task still matches repository, branch and base;
- the checkout is clean and the complete no-renames `baseCommit...HEAD` path
  set is enumerated without caller-selected exclusions;
- a fresh independent review is `CLEAN`, explicitly marked
  `scope: full-baseline-diff`, and binds the exact source/base/fingerprint and
  path-set digest;
- the reviewed authorization file records the user's current decision.

The adoption record is create-once under
`.cap/local-state/task-baselines/adoptions/`. It records the exact Task/session,
base and candidate commits, path list and digest, clean source fingerprints,
review digest, authorization digest, and `historicalOwnership: unknown`.
It never edits the schema-2 historical baseline, changes `dirtyPaths`, or
creates a historical `capturedAt`.

```text
node scripts/cap-baseline-adoption.mjs prepare-scope <repository>
node scripts/cap-baseline-adoption.mjs adopt-current <repository> user-message:<decision-id>
node scripts/cap-baseline-adoption.mjs check <repository>
```

Before `adopt-current`, the reviewed authorization artifact must contain one
unambiguous decision and timestamp, for example:

```text
authority: user-message:<decision-id>
adopted-at: <ISO-8601 timestamp>
```

The record copies these values and every later check compares them byte-for-
byte with the authorization artifact. This makes edits to either the decision
or adoption time invalidate the record.

`check` re-fetches and validates the canonical Task and recalculates the full
scope, clean fingerprints and review/authorization hashes. A new commit, any
source drift, a changed review or authorization file, a changed canonical
Task, or a missing artifact invalidates the record. Symlinks, duplicate JSON
keys, malformed scope and truncated path sets fail closed.

A valid adoption only satisfies the present-snapshot ownership prerequisite.
It does not turn historical ownership into verified, and it does not replace
local test evidence, Server Test/Review, candidate delivery or push gates.
