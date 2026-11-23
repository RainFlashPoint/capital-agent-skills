# Legacy Task baseline migration

Use this compatibility path only when a Task predates the local baseline recorder
and its original baseline file is absent. It restores the canonical base for a
complete change audit; it does not restore historical dirty-file ownership.

The migration reads the configured Server with the existing user credential.
The caller supplies only the repository, Task ID and registered repository ID.
Do not place credentials in command arguments or import a hand-written evidence
export as authority. The current checkout's origin and branch must match the
authenticated Task; its base must exist locally and be an ancestor of HEAD.

```text
node <skills-package>/scripts/cap-worktree-baseline.mjs migrate-legacy <repository> <task-id> <repository-id>
```

Run this from the session owning the target repository. A session currently
bound to another repository must hand off rather than modify its sibling's
`.cap`. This command changes only local audit files; it does not update the
Server Task, create a Delivery, push code or deploy.

The create-once schema-2 record contains the canonical base and Task creation
time, a new migration time, and a digest-bound whitelist of the authenticated
response. It never creates a historical `capturedAt`. Original `dirtyPaths`
remain `null` and `ownershipStatus` remains `unknown`. Existing baseline files
are not replaced. Ordinary capture reuses a valid migrated record unchanged.
Readers recheck the authenticated Task and local checkout; unavailable or
changed authority fails closed. Retain the baseline and its evidence file
together. Hashes detect local drift; they are not authority signatures.

After migration, test impact calculation uses the original canonical base and
enumerates the full base-to-HEAD changes plus staged, unstaged and untracked
changes. Local test evidence remains distinct from Server Test/Review evidence.

Implementation is blocked with `task_baseline_ownership_unverified`. Candidate
delivery is blocked with `candidate_task_baseline_ownership_unverified`, even
when the present working tree is clean and all tests pass. Before migration,
missing baselines also block Task-scoped implementation and candidate delivery.
The diagnostic `check` command exits nonzero for missing or unknown ownership.

A current clean tree, a previous push authorization, a copied summary or an
editable `ownershipStatus` field cannot prove the original dirty inventory.
This release provides no retrospective ownership import or full-range adoption
policy. A separate, explicitly reviewed recovery policy is required if original
ownership evidence cannot be recovered. Do not recapture current HEAD to make
an old Task pass, and do not narrow its changed-file scope.
