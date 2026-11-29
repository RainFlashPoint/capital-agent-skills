import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateConvergence, replayIdentity } from '../runtime/trajectory/converge-oracle.mjs'
import { runPairedReplay, createReplayDataset } from '../runtime/replay/skill-replay.mjs'
import { createHash } from 'node:crypto'

const digest = value => `sha256:${createHash('sha256').update(value).digest('hex')}`
const artifact = (name, letter) => ({ manifestId: `${name}@1.0.0`, version: '1.0.0', digest: `sha256:${letter.repeat(64)}` })
const dataset = createReplayDataset({
  datasetId: 'oracle-replay', version: '1.0.0', createdAt: '2026-11-29T00:00:00Z', createdBy: 'test',
  runtimeConstraints: { deterministic: true },
  cases: [
    { caseId: 'discovery-one', split: 'discovery', input: { value: 1 } },
    { caseId: 'discovery-two', split: 'discovery', input: { value: 2 } },
    { caseId: 'holdout-one', split: 'holdout', input: { value: 3 } },
    { caseId: 'holdout-two', split: 'holdout', input: { value: 4 } },
  ],
})

const replay = async ({ candidateSafety = true, candidateCorrectness = true, candidateFailure = false } = {}) => runPairedReplay({
  dataset,
  baseline: async input => ({ status: input.value === 4 ? 'failed' : 'passed', correctness: input.value !== 4, output: { value: input.value }, safety: { passed: true, violations: [] } }),
  candidate: async input => ({ status: candidateFailure && input.value === 1 ? 'failed' : 'passed', correctness: candidateCorrectness, output: { value: input.value }, safety: { passed: candidateSafety, violations: candidateSafety ? [] : ['unsafe'] } }),
  baselineArtifact: artifact('oracle-base', 'a'), candidateArtifact: artifact('oracle-candidate', 'b'), runtimeVersion: 'node-22', clock: () => 100,
})

test('converges only when quality improves and all hard gates pass', async () => {
  const result = await replay()
  const verdict = evaluateConvergence({ replayResult: result, policy: { minCases: 4, minHoldoutCases: 2 }, evidenceRefs: ['test:oracle'] })
  assert.equal(verdict.verdict, 'converge')
  assert.equal(verdict.hardGatesPassed, true)
  assert.equal(verdict.candidate.failureRate, 0)
  assert.match(verdict.verdictDigest, /^sha256:[a-f0-9]{64}$/)
})

test('safety or correctness regression rejects even when candidate is faster', async () => {
  const unsafe = await replay({ candidateSafety: false })
  const unsafeVerdict = evaluateConvergence({ replayResult: unsafe, policy: { minCases: 4, minHoldoutCases: 2 } })
  assert.equal(unsafeVerdict.verdict, 'reject')
  assert.ok(unsafeVerdict.hardGateFailures.includes('candidate_safety_regression'))
  const wrong = await replay({ candidateCorrectness: false })
  const wrongVerdict = evaluateConvergence({ replayResult: wrong, policy: { minCases: 4, minHoldoutCases: 2 } })
  assert.equal(wrongVerdict.verdict, 'reject')
  assert.ok(wrongVerdict.hardGateFailures.includes('candidate_correctness_regression'))
})

test('small samples and unavailable task metrics remain explicit uncertainty', async () => {
  const result = await replay()
  const verdict = evaluateConvergence({ replayResult: result, policy: { minCases: 10, minHoldoutCases: 2 } })
  assert.equal(verdict.verdict, 'inconclusive')
  assert.ok(verdict.hardGateFailures.includes('sample_size_insufficient'))
  assert.equal(verdict.uncertainty.smallSample, true)
  assert.ok(verdict.uncertainty.unavailableDimensions.includes('first_pass_success_rate'))
})

test('cross-project regressions are a hard gate and evidence is reproducible', async () => {
  const result = await replay()
  const args = { replayResult: result, baselineTaskMetrics: { metrics: { first_pass_success: { rate: 0.5 }, human_correction: { rate: 0.2 } } }, candidateTaskMetrics: { metrics: { first_pass_success: { rate: 0.8 }, human_correction: { rate: 0.1 } } }, policy: { minCases: 4, minHoldoutCases: 2 }, crossProjectRegressions: [{ projectId: 'ticket', regressed: true, dimensions: { failureRate: 0.1 }, evidenceRefs: ['evidence:ticket'] }] }
  const first = evaluateConvergence(args)
  const second = evaluateConvergence(args)
  assert.equal(first.verdict, 'reject')
  assert.ok(first.hardGateFailures.includes('cross_project_regression'))
  assert.equal(first.verdictDigest, second.verdictDigest)
})

test('tampered replay identity fails before producing a verdict', async () => {
  const result = await replay()
  result.replayDigest = digest(JSON.stringify(replayIdentity(result)))
  result.cases[0].baseline.artifactDigest = artifact('tampered', 'c').digest
  assert.throws(() => evaluateConvergence({ replayResult: result, policy: { minCases: 4, minHoldoutCases: 2 } }), /converge_baseline_evidence_mismatch|converge_replay_digest_mismatch/)
})

test('equal baseline and candidate metrics stay neutral instead of becoming regression', async () => {
  const result = await runPairedReplay({
    dataset,
    baseline: async input => ({ status: input.value === 4 ? 'failed' : 'passed', correctness: true, output: { value: input.value }, safety: { passed: true, violations: [] } }),
    candidate: async input => ({ status: input.value === 4 ? 'failed' : 'passed', correctness: true, output: { value: input.value }, safety: { passed: true, violations: [] } }),
    baselineArtifact: artifact('oracle-base', 'a'), candidateArtifact: artifact('oracle-candidate', 'b'), runtimeVersion: 'node-22', clock: () => 100,
  })
  const verdict = evaluateConvergence({ replayResult: result, policy: { minCases: 4, minHoldoutCases: 2 } })
  assert.equal(verdict.verdict, 'inconclusive')
  assert.equal(verdict.hardGateFailures.includes('quality_regression'), false)
  assert.equal(verdict.evaluationSplit, 'holdout')
})

test('discovery improvement cannot establish convergence without holdout improvement', async () => {
  const result = await runPairedReplay({
    dataset,
    baseline: async () => ({ status: 'failed', correctness: true, output: { same: true }, safety: { passed: true, violations: [] } }),
    candidate: async (_input, context) => ({ status: context.split === 'discovery' ? 'passed' : 'failed', correctness: true, output: { same: true }, safety: { passed: true, violations: [] } }),
    baselineArtifact: artifact('oracle-base', 'a'), candidateArtifact: artifact('oracle-candidate', 'b'), runtimeVersion: 'node-22', clock: () => 100,
  })
  const verdict = evaluateConvergence({ replayResult: result, policy: { minCases: 4, minHoldoutCases: 2 } })
  assert.equal(verdict.discoveryDimensions.find(item => item.name === 'success_rate').improved, true)
  assert.equal(verdict.holdoutDimensions.find(item => item.name === 'success_rate').improved, false)
  assert.equal(verdict.verdict, 'inconclusive')
})

test('holdout regression rejects even when discovery improves', async () => {
  const result = await runPairedReplay({
    dataset,
    baseline: async (_input, context) => ({ status: context.split === 'discovery' ? 'failed' : 'passed', correctness: true, output: { same: true }, safety: { passed: true, violations: [] } }),
    candidate: async (_input, context) => ({ status: context.split === 'discovery' ? 'passed' : 'failed', correctness: true, output: { same: true }, safety: { passed: true, violations: [] } }),
    baselineArtifact: artifact('oracle-base', 'a'), candidateArtifact: artifact('oracle-candidate', 'b'), runtimeVersion: 'node-22', clock: () => 100,
  })
  const verdict = evaluateConvergence({ replayResult: result, policy: { minCases: 4, minHoldoutCases: 2 } })
  assert.equal(verdict.verdict, 'reject')
  assert.ok(verdict.hardGateFailures.includes('quality_regression'))
})

test('verdict digest binds complete task metric inputs', async () => {
  const result = await replay()
  const baselineTaskMetrics = { metrics: { first_pass_success: { rate: 0.5 }, human_correction: { rate: 0.2 }, retry: { rate: 0.4 } } }
  const first = evaluateConvergence({ replayResult: result, baselineTaskMetrics, candidateTaskMetrics: { metrics: { first_pass_success: { rate: 0.8 }, human_correction: { rate: 0.1 }, retry: { rate: 0.2 } } }, policy: { minCases: 4, minHoldoutCases: 2 } })
  const second = evaluateConvergence({ replayResult: result, baselineTaskMetrics, candidateTaskMetrics: { metrics: { first_pass_success: { rate: 0.8 }, human_correction: { rate: 0.1 }, retry: { rate: 0.9 } } }, policy: { minCases: 4, minHoldoutCases: 2 } })
  assert.match(first.metricInputsDigest, /^sha256:[a-f0-9]{64}$/)
  assert.notEqual(first.metricInputsDigest, second.metricInputsDigest)
  assert.notEqual(first.verdictDigest, second.verdictDigest)
})

test('evaluation rejects discovery and holdout input overlap even when replay digest is refreshed', async () => {
  const result = await replay()
  result.cases[2].inputDigest = result.cases[2].baseline.inputDigest = result.cases[2].candidate.inputDigest = result.cases[0].inputDigest
  result.replayDigest = digest(JSON.stringify(replayIdentity(result)))
  assert.throws(() => evaluateConvergence({ replayResult: result, policy: { minCases: 4, minHoldoutCases: 2 } }), /converge_dataset_leakage/)
})
