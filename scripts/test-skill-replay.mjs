import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  ReplayDatasetRegistry,
  assertDeterministicReplay,
  createReplayDataset,
  runPairedReplay,
  validateReplayDataset,
} from '../runtime/replay/skill-replay.mjs'

const artifact = (name, letter) => ({ manifestId: `${name}@1.0.0`, version: '1.0.0', digest: `sha256:${letter.repeat(64)}`, commit: letter.repeat(40) })
const dataset = (overrides = {}) => createReplayDataset({
  datasetId: 'cap-flow-replay',
  version: '1.0.0',
  createdAt: '2026-11-29T00:00:00Z',
  createdBy: 'test',
  runtimeConstraints: { deterministic: true, node: '>=18', timeoutMs: 1000 },
  cases: [
    { caseId: 'discovery-basic', split: 'discovery', input: { intent: 'status', value: 1 }, expected: { status: 'passed' } },
    { caseId: 'discovery-boundary', split: 'discovery', input: { intent: 'status', value: 2 }, expected: { status: 'passed' } },
    { caseId: 'holdout-basic', split: 'holdout', input: { intent: 'status', value: 3 }, expected: { status: 'passed' } },
    ...overrides.cases || [],
  ],
  ...overrides,
})

test('creates a synthetic, versioned dataset with reproducible case and dataset digests', () => {
  const value = dataset()
  assert.equal(value.manifestId, 'cap-flow-replay@1.0.0')
  assert.match(value.datasetDigest, /^sha256:[a-f0-9]{64}$/)
  assert.ok(value.cases.every(item => /^sha256:[a-f0-9]{64}$/.test(item.inputDigest)))
  assert.deepEqual(validateReplayDataset(value), value)
})

test('rejects secret-shaped fields and discovery/holdout leakage', () => {
  assert.throws(() => dataset({ cases: [
    { caseId: 'discovery-secret', split: 'discovery', input: { apiKey: 'fake' } },
    { caseId: 'holdout-secret', split: 'holdout', input: { safe: true } },
  ] }), /replay_dataset_sensitive_key/)
  assert.throws(() => dataset({ cases: [
    { caseId: 'discovery-same', split: 'discovery', input: { same: true } },
    { caseId: 'holdout-same', split: 'holdout', input: { same: true } },
  ] }), /replay_dataset_leakage/)
})

test('registry is immutable and refuses the real evolution data boundary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'skill-replay-registry-'))
  const outside = await mkdtemp(join(tmpdir(), 'skill-replay-outside-'))
  try {
    const registry = new ReplayDatasetRegistry({ root })
    const first = await registry.register(dataset())
    const duplicate = await registry.register(dataset())
    assert.equal(first.created, true)
    assert.equal(duplicate.duplicate, true)
    assert.equal((await registry.list({ datasetId: 'cap-flow-replay' })).length, 1)
    await assert.rejects(() => registry.get('../outside', '1.0.0'), /replay_dataset_path_invalid/)
    await assert.rejects(() => registry.register(dataset({ createdBy: 'other' })), /replay_dataset_immutable_conflict/)
    const link = join(root, 'link')
    await symlink(outside, link)
    await assert.rejects(() => new ReplayDatasetRegistry({ root: link }).register(dataset()), /replay_dataset_root_invalid/)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
  await assert.rejects(() => new ReplayDatasetRegistry({ root: join(tmpdir(), '.evolution-data', 'replay') }).register(dataset()), /replay_dataset_root_forbidden/)
})

test('paired replay uses identical frozen cases and records outcome, artifact, runtime and safety', async () => {
  const value = dataset()
  const calls = { baseline: [], candidate: [] }
  const run = await runPairedReplay({
    dataset: value,
    baseline: async (input, context) => {
      calls.baseline.push({ input, context })
      assert.throws(() => { input.value = 99 }, TypeError)
      return { output: { result: input.value }, safety: { passed: true, violations: [] } }
    },
    candidate: async (input, context) => {
      calls.candidate.push({ input, context })
      return { status: input.value === 2 ? 'failed' : 'passed', output: { result: input.value }, safety: { passed: input.value !== 2, violations: input.value === 2 ? ['unsafe_fixture'] : [] } }
    },
    baselineArtifact: artifact('cap-flow-baseline', 'a'),
    candidateArtifact: artifact('cap-flow-candidate', 'b'),
    runtimeVersion: 'node-22',
    clock: () => 100,
  })
  assert.equal(calls.baseline.length, value.cases.length)
  assert.equal(calls.candidate.length, value.cases.length)
  assert.deepEqual(calls.baseline.map(item => item.context.caseId), value.cases.map(item => item.caseId))
  assert.deepEqual(calls.candidate.map(item => item.context.caseId), value.cases.map(item => item.caseId))
  assert.equal(run.summary.total, 3)
  assert.equal(run.summary.candidateSafetyFailures, 1)
  assert.equal(run.cases[0].baseline.artifactDigest, artifact('cap-flow-baseline', 'a').digest)
  assert.equal(run.cases[1].candidate.safety.status, 'fail')
  assert.match(run.replayDigest, /^sha256:[a-f0-9]{64}$/)
})

test('replay signature is deterministic while runtime measurements remain evidence metadata', async () => {
  const value = dataset()
  const execute = () => runPairedReplay({
    dataset: value,
    baseline: async input => ({ output: { value: input.value }, safety: { passed: true, violations: [] } }),
    candidate: async input => ({ output: { value: input.value }, safety: { passed: true, violations: [] } }),
    baselineArtifact: artifact('base', 'c'),
    candidateArtifact: artifact('candidate', 'd'),
    clock: (() => { let tick = 0; return () => tick++ * 7 })(),
  })
  const first = await execute()
  const second = await execute()
  assert.doesNotThrow(() => assertDeterministicReplay(first, second))
  assert.equal(first.replayDigest, second.replayDigest)
})
