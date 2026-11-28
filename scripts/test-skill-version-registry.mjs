import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SkillVersionRegistry, validateSkillVersionManifest } from './skill-version-registry.mjs'

const digest = 'sha256:' + 'a'.repeat(64)
const commit = 'b'.repeat(40)
const manifest = (overrides = {}) => ({
  schemaVersion: 1, manifestId: 'cap-flow@0.14.8', skillId: 'cap-flow', artifactType: 'skill', version: '0.14.8', baseVersion: '0.14.7', sourceCommit: commit,
  sourceRepository: 'https://github.com/RainFlashPoint/capital-agent-skills', artifacts: [{ path: 'skills/cap-flow/SKILL.md', digest }],
  changeSummary: 'Preserve single-writer and independent Gate boundaries.', evidenceRefs: ['commit:' + commit, 'test:rule-drift'], compatibility: { contractVersion: 'cap-contract@1', runtime: ['node>=20'], breaking: false }, riskTier: 'medium', createdAt: '2026-11-29T00:00:00Z', createdBy: 'codex', ...overrides,
})

test('registers an immutable manifest and lists it by Skill identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-version-registry-'))
  try {
    const registry = new SkillVersionRegistry({ root })
    const first = await registry.register(manifest())
    const duplicate = await registry.register(manifest())
    assert.equal(first.created, true)
    assert.equal(duplicate.duplicate, true)
    assert.deepEqual((await registry.list({ skillId: 'cap-flow' })).map(item => item.manifestId), ['cap-flow@0.14.8'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('rejects in-place changes and preserves the original bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-version-registry-'))
  try {
    const registry = new SkillVersionRegistry({ root })
    await registry.register(manifest())
    await assert.rejects(() => registry.register(manifest({ changeSummary: 'rewritten' })), /skill_version_manifest_immutable_conflict/)
    const stored = JSON.parse(await readFile(join(root, 'cap-flow', '0.14.8', 'manifest.json'), 'utf8'))
    assert.equal(stored.changeSummary, 'Preserve single-writer and independent Gate boundaries.')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('fails closed on source, artifact, risk and identity drift', () => {
  for (const bad of [
    { sourceCommit: 'not-a-commit' },
    { manifestId: 'other@0.14.8' },
    { artifacts: [{ path: '../escape', digest }] },
    { riskTier: 'unknown' },
    { evidenceRefs: [] },
  ]) assert.throws(() => validateSkillVersionManifest(manifest(bad)))
})

test('registry rejects a symlinked root instead of following it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-version-registry-root-'))
  const outside = await mkdtemp(join(tmpdir(), 'skill-version-registry-outside-'))
  try {
    const { symlink } = await import('node:fs/promises')
    const link = join(root, 'link')
    await symlink(outside, link)
    await assert.rejects(() => new SkillVersionRegistry({ root: link }).register(manifest()), /skill_version_registry_root_invalid/)
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) }
})
