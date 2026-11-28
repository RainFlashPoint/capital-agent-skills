# Immutable Skill / Reference version registry

`schemas/skill-version-manifest.schema.json` and `scripts/skill-version-registry.mjs` define the Skill/Reference artifact boundary for SKL-005. A manifest binds one stable `skillId@version` to the exact source Commit, one or more `sha256:` artifact digests, a change summary, evidence references, compatibility contract, risk tier and creator metadata.

The file registry stores each manifest at `<root>/<skillId>/<version>/manifest.json`. Registration uses a repository-local lock and exclusive file creation. Re-registering byte-identical content is idempotent; changing an existing version fails with `skill_version_manifest_immutable_conflict`. Symlinked roots, manifest files, unsafe artifact paths, duplicate artifact paths, invalid Commits and malformed evidence are rejected before writes.

The manifest is metadata, not an approval or promotion record. It makes a candidate reproducible from its source Commit and artifact digests while leaving evaluation, independent approval, rollout and rollback to the Evolution governance boundary.
