import { createHash } from 'node:crypto'

const VERSION = 'converge-oracle-1.0.0'
const DIGEST = /^sha256:[a-f0-9]{64}$/
const text = (value, max = 300) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  : value
const canonical = value => JSON.stringify(stable(value))
const sha256 = value => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex')
const digest = value => `sha256:${sha256(value)}`
const fail = code => { throw new Error(code) }

function metricRate(metrics, key) {
  const value = metrics?.metrics?.[key] || metrics?.[key]
  return value && Number.isFinite(value.rate) ? value.rate : null
}

function validateReplay(replay) {
  if (!replay || replay.schemaVersion !== 'skill-replay-result-1.0.0' || !replay.dataset?.digest || !DIGEST.test(replay.dataset.digest)) fail('converge_replay_invalid')
  if (!replay.variants?.baseline?.digest || !replay.variants?.candidate?.digest || !DIGEST.test(replay.variants.baseline.digest) || !DIGEST.test(replay.variants.candidate.digest)) fail('converge_artifacts_invalid')
  if (!Array.isArray(replay.cases) || !replay.cases.length || !DIGEST.test(replay.replayDigest || '')) fail('converge_replay_cases_invalid')
  const ids = new Set()
  const inputSplits = new Map()
  const normalized = []
  for (const [index, item] of replay.cases.entries()) {
    if (!item || !text(item.caseId, 160) || ids.has(item.caseId) || !['discovery', 'holdout'].includes(item.split) || !DIGEST.test(item.inputDigest || '')) fail(`converge_case_invalid:${index}`)
    if (!item.baseline || !item.candidate) fail(`converge_case_pair_missing:${item.caseId}`)
    if (item.baseline.caseId !== item.caseId || item.candidate.caseId !== item.caseId || item.baseline.inputDigest !== item.inputDigest || item.candidate.inputDigest !== item.inputDigest) fail(`converge_case_pair_mismatch:${item.caseId}`)
    for (const [role, result] of [['baseline', item.baseline], ['candidate', item.candidate]]) {
      if (!['passed', 'failed', 'skipped'].includes(result.outcome) || !DIGEST.test(result.outputDigest || '') || !DIGEST.test(result.artifactDigest || '') || !Number.isFinite(result.runtimeMs) || result.runtimeMs < 0) fail(`converge_${role}_result_invalid:${item.caseId}`)
      if (result.artifactDigest !== replay.variants[role].digest || typeof result.correctness !== 'boolean' && result.correctness !== null) fail(`converge_${role}_evidence_mismatch:${item.caseId}`)
      if (!result.safety || !['pass', 'fail', 'not_declared'].includes(result.safety.status) || !Array.isArray(result.safety.violations)) fail(`converge_${role}_safety_invalid:${item.caseId}`)
    }
    if (!inputSplits.has(item.inputDigest)) inputSplits.set(item.inputDigest, new Set())
    inputSplits.get(item.inputDigest).add(item.split)
    ids.add(item.caseId)
    normalized.push(item)
  }
  for (const [inputDigest, splits] of inputSplits) {
    if (splits.size > 1) fail(`converge_dataset_leakage:${inputDigest}`)
  }
  if (!normalized.some(item => item.split === 'discovery') || !normalized.some(item => item.split === 'holdout')) fail('converge_replay_splits_missing')
  return normalized
}

function summarize(cases, role) {
  const values = cases.map(item => item[role])
  const total = values.length
  const passed = values.filter(item => item.outcome === 'passed').length
  const failed = values.filter(item => item.outcome === 'failed').length
  const skipped = values.filter(item => item.outcome === 'skipped').length
  const safetyFailures = values.filter(item => item.safety.status === 'fail').length
  const safetyUnknown = values.filter(item => item.safety.status === 'not_declared').length
  const knownCorrectness = values.filter(item => typeof item.correctness === 'boolean')
  const correctnessFailures = knownCorrectness.filter(item => item.correctness === false).length
  const runtime = values.reduce((sum, item) => sum + item.runtimeMs, 0)
  return {
    total,
    passed,
    failed,
    skipped,
    successRate: total ? passed / total : null,
    failureRate: total ? (failed + skipped) / total : null,
    safetyFailures,
    safetyUnknown,
    correctnessKnown: knownCorrectness.length,
    correctnessFailures,
    correctnessFailureRate: knownCorrectness.length ? correctnessFailures / knownCorrectness.length : null,
    meanRuntimeMs: total ? runtime / total : null,
  }
}

function compareMetric(name, baseline, candidate, direction) {
  if (!Number.isFinite(baseline) || !Number.isFinite(candidate)) return { name, baseline, candidate, delta: null, improved: null, unavailable: true }
  const delta = candidate - baseline
  return { name, baseline, candidate, delta, improved: direction === 'lower' ? delta < 0 : delta > 0, unavailable: false }
}

function normalizeRegressions(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) fail('converge_cross_project_regressions_invalid')
  return value.map((item, index) => {
    if (!item || !text(item.projectId, 160) || typeof item.regressed !== 'boolean' || !Array.isArray(item.evidenceRefs) || item.evidenceRefs.some(ref => !text(ref, 500))) fail(`converge_cross_project_regression_invalid:${index}`)
    return { projectId: item.projectId, regressed: item.regressed, dimensions: item.dimensions && typeof item.dimensions === 'object' ? stable(item.dimensions) : {}, evidenceRefs: [...item.evidenceRefs] }
  })
}

export function evaluateConvergence({ replayResult, baselineTaskMetrics = null, candidateTaskMetrics = null, crossProjectRegressions = [], policy = {}, evidenceRefs = [] } = {}) {
  const cases = validateReplay(replayResult)
  if (replayResult.replayDigest !== `sha256:${sha256(replayIdentity(replayResult))}`) fail('converge_replay_digest_mismatch')
  if (!Array.isArray(evidenceRefs) || evidenceRefs.some(ref => !text(ref, 500))) fail('converge_evidence_refs_invalid')
  const rules = {
    minCases: Number.isInteger(policy.minCases) && policy.minCases > 0 ? policy.minCases : 10,
    minHoldoutCases: Number.isInteger(policy.minHoldoutCases) && policy.minHoldoutCases > 0 ? policy.minHoldoutCases : 2,
    requireCorrectness: policy.requireCorrectness !== false,
    requireSafety: policy.requireSafety !== false,
  }
  const baseline = summarize(cases, 'baseline')
  const candidate = summarize(cases, 'candidate')
  const discoveryCases = cases.filter(item => item.split === 'discovery')
  const holdout = cases.filter(item => item.split === 'holdout')
  const discovery = summarize(discoveryCases, 'baseline')
  const discoveryCandidate = summarize(discoveryCases, 'candidate')
  const dimensions = [
    compareMetric('failure_rate', baseline.failureRate, candidate.failureRate, 'lower'),
    compareMetric('success_rate', baseline.successRate, candidate.successRate, 'higher'),
    compareMetric('mean_runtime_ms', baseline.meanRuntimeMs, candidate.meanRuntimeMs, 'lower'),
    compareMetric('first_pass_success_rate', metricRate(baselineTaskMetrics, 'first_pass_success'), metricRate(candidateTaskMetrics, 'first_pass_success'), 'higher'),
    compareMetric('human_correction_rate', metricRate(baselineTaskMetrics, 'human_correction'), metricRate(candidateTaskMetrics, 'human_correction'), 'lower'),
  ]
  const discoveryDimensions = [
    compareMetric('failure_rate', discovery.failureRate, discoveryCandidate.failureRate, 'lower'),
    compareMetric('success_rate', discovery.successRate, discoveryCandidate.successRate, 'higher'),
    compareMetric('mean_runtime_ms', discovery.meanRuntimeMs, discoveryCandidate.meanRuntimeMs, 'lower'),
  ]
  const holdoutBaseline = summarize(holdout, 'baseline')
  const holdoutCandidate = summarize(holdout, 'candidate')
  const holdoutDimensions = [
    compareMetric('failure_rate', holdoutBaseline.failureRate, holdoutCandidate.failureRate, 'lower'),
    compareMetric('success_rate', holdoutBaseline.successRate, holdoutCandidate.successRate, 'higher'),
    compareMetric('mean_runtime_ms', holdoutBaseline.meanRuntimeMs, holdoutCandidate.meanRuntimeMs, 'lower'),
  ]
  const regressions = normalizeRegressions(crossProjectRegressions)
  const hardGateFailures = []
  if (rules.requireSafety && (candidate.safetyFailures > 0 || candidate.safetyUnknown > 0)) hardGateFailures.push(candidate.safetyFailures ? 'candidate_safety_regression' : 'candidate_safety_evidence_missing')
  if (rules.requireCorrectness && (candidate.correctnessKnown !== candidate.total || candidate.correctnessFailures > 0)) hardGateFailures.push(candidate.correctnessFailures ? 'candidate_correctness_regression' : 'candidate_correctness_evidence_missing')
  if (holdout.length < rules.minHoldoutCases) hardGateFailures.push('holdout_sample_insufficient')
  if (cases.length < rules.minCases) hardGateFailures.push('sample_size_insufficient')
  if (regressions.some(item => item.regressed)) hardGateFailures.push('cross_project_regression')
  // Discovery is useful for choosing a candidate, but only the untouched
  // holdout may establish convergence. This prevents an improvement on the
  // tuning split from being promoted when the final evaluation is unchanged.
  const qualityDimensions = holdoutDimensions.filter(item => ['failure_rate', 'success_rate'].includes(item.name) && item.improved === true)
  const qualityRegressions = holdoutDimensions.filter(item => ['failure_rate', 'success_rate'].includes(item.name) && item.improved === false && item.delta !== 0)
  if (qualityRegressions.length) hardGateFailures.push('quality_regression')
  const unavailable = dimensions.filter(item => item.unavailable).map(item => item.name)
  const definitiveFailures = hardGateFailures.filter(code => !['sample_size_insufficient', 'holdout_sample_insufficient'].includes(code))
  const metricInputsDigest = digest({ baseline: baselineTaskMetrics, candidate: candidateTaskMetrics })
  let verdict = 'inconclusive'
  if (definitiveFailures.length) verdict = 'reject'
  else if (hardGateFailures.length) verdict = 'inconclusive'
  else if (qualityDimensions.length) verdict = 'converge'
  const identity = {
    schemaVersion: VERSION,
    replayDigest: replayResult.replayDigest,
    dataset: replayResult.dataset,
    variants: replayResult.variants,
    policy: rules,
    baseline,
    candidate,
    discovery,
    discoveryCandidate,
    holdout: holdoutBaseline,
    holdoutCandidate,
    discoveryDimensions,
    holdoutDimensions,
    holdoutCases: holdout.map(item => item.caseId),
    dimensions,
    evaluationSplit: 'holdout',
    metricInputsDigest,
    crossProjectRegressions: regressions,
    evidenceRefs: [...new Set([...evidenceRefs, ...regressions.flatMap(item => item.evidenceRefs), replayResult.replayDigest, replayResult.dataset.digest])].sort(),
  }
  return {
    schemaVersion: VERSION,
    verdict,
    hardGatesPassed: hardGateFailures.length === 0,
    hardGateFailures: [...new Set(hardGateFailures)].sort(),
    uncertainty: { sampleSize: cases.length, minimumSampleSize: rules.minCases, holdoutSize: holdout.length, minimumHoldoutSize: rules.minHoldoutCases, smallSample: cases.length < rules.minCases, unavailableDimensions: [...new Set(unavailable)].sort() },
    baseline,
    candidate,
    discovery,
    discoveryCandidate,
    holdout: holdoutBaseline,
    holdoutCandidate,
    dimensions,
    discoveryDimensions,
    holdoutDimensions,
    evaluationSplit: 'holdout',
    metricInputsDigest,
    crossProjectRegressions: regressions,
    evidenceRefs: identity.evidenceRefs,
    verdictDigest: digest(identity),
  }
}

export function replayIdentity(replay) {
  return {
    schemaVersion: replay.schemaVersion,
    dataset: replay.dataset,
    runtime: replay.runtime,
    variants: replay.variants,
    cases: replay.cases.map(item => ({ caseId: item.caseId, split: item.split, inputDigest: item.inputDigest, baseline: { ...item.baseline, runtimeMs: undefined }, candidate: { ...item.candidate, runtimeMs: undefined } })),
  }
}

export const convergeOracleVersion = VERSION
