import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RolloutStore, createRolloutPlan } from '../runtime/rollout/skill-rollout.mjs'

const artifact = (version, letter) => ({ skillId: 'cap-flow', version, digest: `sha256:${letter.repeat(64)}`, manifestId: `cap-flow@${version}` })
const plan = (overrides = {}) => createRolloutPlan({
  planId: 'cap-flow-rollout-1', capabilityId: 'cap-flow', mode: 'canary',
  baseline: artifact('1.0.0', 'a'), candidate: artifact('1.1.0', 'b'),
  runtime: { routeKey: 'tenant:demo', supportsCanary: true, supportsShadow: true },
  approval: { approved: true, independent: true, approvedBy: 'reviewer', approvalRef: 'approval:rollout-1', approvedAt: '2026-11-29T00:00:00Z' },
  createdBy: 'codex', createdAt: '2026-11-29T00:00:00Z', ...overrides,
})

test('creates an immutable canary plan without changing the default route', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-rollout-'))
  try {
    const store = new RolloutStore({ root })
    const first = await store.create(plan())
    const duplicate = await store.create(plan())
    assert.equal(first.created, true); assert.equal(duplicate.duplicate, true)
    assert.equal((await store.state('cap-flow-rollout-1')).status, 'planned')
    assert.equal((await store.state('cap-flow-rollout-1')).defaultRoute, 'unchanged')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('requires runtime support and independent approval before a plan exists', () => {
  assert.throws(() => plan({ mode: 'shadow', runtime: { routeKey: 'x', supportsShadow: false } }), /rollout_shadow_unsupported/)
  assert.throws(() => plan({ approval: { approved: true, independent: false, approvedBy: 'reviewer', approvalRef: 'x', approvedAt: '2026-11-29T00:00:00Z' } }), /rollout_independent_approval_required/)
  assert.throws(() => plan({ approval: { approved: true, independent: true, approvedBy: 'codex', approvalRef: 'x', approvedAt: '2026-11-29T00:00:00Z' } }), /rollout_independent_approval_required/)
})

test('promotion requires an observed safety/correctness pass and never becomes default', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-rollout-'))
  try {
    const store = new RolloutStore({ root }); await store.create(plan())
    await assert.rejects(() => store.promote('cap-flow-rollout-1'), /rollout_observation_required/)
    await store.observe('cap-flow-rollout-1', { safetyPassed: true, correctnessPassed: false, regressionDetected: false, evidenceRefs: ['evidence:bad'], observedAt: '2026-11-29T00:01:00Z' })
    await assert.rejects(() => store.promote('cap-flow-rollout-1'), /rollout_hard_gate_failed/)
    await store.observe('cap-flow-rollout-1', { safetyPassed: true, correctnessPassed: true, regressionDetected: false, evidenceRefs: ['evidence:good'], observedAt: '2026-11-29T00:02:00Z' })
    const promoted = await store.promote('cap-flow-rollout-1'); assert.equal(promoted.activeDigest, artifact('1.1.0', 'b').digest); assert.equal(promoted.defaultRoute, 'unchanged')
    assert.equal((await store.state('cap-flow-rollout-1')).status, 'active')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('rollback restores the immutable baseline digest with a reason and evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-rollout-'))
  try {
    const store = new RolloutStore({ root }); await store.create(plan()); await store.observe('cap-flow-rollout-1', { safetyPassed: true, correctnessPassed: true, regressionDetected: false, evidenceRefs: ['evidence:good'], observedAt: '2026-11-29T00:02:00Z' }); await store.promote('cap-flow-rollout-1')
    await assert.rejects(() => store.rollback('cap-flow-rollout-1', { reason: '', evidenceRefs: ['x'] }), /rollout_rollback_reason_required/)
    const rolled = await store.rollback('cap-flow-rollout-1', { reason: 'candidate regression', evidenceRefs: ['evidence:regression'] })
    assert.equal(rolled.restoredDigest, artifact('1.0.0', 'a').digest); assert.equal((await store.state('cap-flow-rollout-1')).status, 'rolled_back')
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('registry refuses the real evolution data boundary and candidate lineage drift', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-rollout-root-')); const outside = await mkdtemp(join(tmpdir(), 'skill-rollout-outside-'))
  try {
    await assert.rejects(() => new RolloutStore({ root: join(tmpdir(), '.evolution-data', 'rollouts') }).create(plan()), /rollout_root_forbidden/)
    assert.throws(() => plan({ candidate: artifact('1.0.0', 'b') }), /rollout_candidate_lineage_invalid/)
    const link = join(root, 'link'); await symlink(outside, link); await assert.rejects(() => new RolloutStore({ root: link }).create(plan()), /rollout_root_invalid/)
  } finally { await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true }) }
})
