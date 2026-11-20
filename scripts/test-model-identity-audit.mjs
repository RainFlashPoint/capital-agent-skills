import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auditIdentity, main } from './model-identity-audit.mjs'
const metadata = { requestedModel: 'example-model', provider: 'fixture', entrypoint: 'API', reasoningEffort: 'medium', contextDigest: 'fixture-ctx', toolsEnabled: false, outputBudget: 16000, datasetVersion: 'fixture-v1' }
const good = { deliveryRate: 1, structuredAccuracy: 1, targetQuality: .8 }
const evidence = metrics => ({ schemaVersion: 1, metadata: { ...metadata }, calibration: { status: 'calibrated', reference: 'fixture:oracle-and-reviewed-policy' }, rounds: [1, 2].map(i => ({ id: `r${i}`, validRuns: 10, invalidRuns: 0, evidenceRef: `fixture:r${i}`, metrics: { ...metrics } })) })
const audit = current => auditIdentity({ baseline: evidence(good), current })
test('identity audit accepts matched calibrated repeated observations', () => {
  assert.equal(audit(evidence({ ...good, targetQuality: .78 })).verdict, 'CONSISTENT_WITH_BASELINE')
})
test('identity audit detects repeated multi-task and delivery regression', () => {
  assert.equal(audit(evidence({ ...good, structuredAccuracy: .8, targetQuality: .6 })).verdict, 'SUSPECTED_DRIFT')
  assert.equal(audit(evidence({ ...good, deliveryRate: .7 })).verdict, 'SUSPECTED_DRIFT')
})
test('identity audit rejects incomplete or mismatched metadata', () => {
  for (const key of Object.keys(metadata)) {
    const base = evidence(good), current = evidence(good); delete base.metadata[key]; delete current.metadata[key]
    assert.equal(auditIdentity({ baseline: base, current }).verdict, 'UNVERIFIABLE', key)
  }
  const current = evidence(good); current.metadata.provider = 'other'
  assert.equal(audit(current).verdict, 'UNVERIFIABLE')
})
test('identity audit cannot promote exploratory baselines to identity proof', () => {
  const base = evidence(good); base.calibration.status = 'exploratory'
  const result = auditIdentity({ baseline: base, current: evidence(good) })
  assert.equal(result.verdict, 'UNVERIFIABLE')
  assert.ok(result.reasons.includes('baseline_not_calibrated'))
})
test('identity audit distinguishes single-round drops from repeated regression', () => {
  const current = evidence(good); current.rounds[0].metrics = { deliveryRate: .6, structuredAccuracy: .6, targetQuality: .4 }
  assert.equal(audit(current).verdict, 'UNVERIFIABLE')
  assert.equal(audit(evidence({ ...good, targetQuality: .4 })).verdict, 'UNVERIFIABLE')
})
test('identity audit refuses insufficient samples, protocol drift and invalid-heavy runs', () => {
  for (const update of [d => d.rounds.pop(), d => d.rounds[0].validRuns = 1, d => d.rounds[0].invalidRuns = 10, d => d.rounds[0].protocolDrift = true, d => delete d.rounds[0].evidenceRef]) {
    const current = evidence(good); update(current); assert.equal(audit(current).verdict, 'UNVERIFIABLE')
  }
})
test('identity audit rejects malformed counters and does not coerce null metrics', () => {
  for (const n of [NaN, -1, 1.5, '10']) {
    const current = evidence(good); current.rounds[0].validRuns = n
    assert.throws(() => audit(current), /invalid_count/)
  }
  const current = evidence(good); current.rounds[0].metrics.targetQuality = null
  assert.equal(audit(current).verdict, 'UNVERIFIABLE')
  current.rounds[0].metrics.targetQuality = '1'
  assert.throws(() => audit(current), /invalid_metric/)
})
test('identity audit duplicate round ids cannot supply independent evidence', () => {
  const current = evidence(good); current.rounds[1].id = current.rounds[0].id
  assert.throws(() => audit(current), /invalid_round_id/)
})

test('identity audit shipped observations preserve gaps and cannot self-certify', async () => {
  const asset = JSON.parse(await readFile(new URL('../evals/model-identity/observed-baselines.json', import.meta.url), 'utf8'))
  const dataset = await readFile(new URL('../evals/model-identity/dataset.json', import.meta.url))
  assert.equal(asset.modelCalls, 120)
  assert.equal(createHash('sha256').update(dataset).digest('hex'), asset.datasetSha256)
  assert.equal(asset.baselines.length, 6)
  for (const baseline of asset.baselines) {
    const report = auditIdentity({ baseline, current: structuredClone(baseline) })
    assert.equal(report.verdict, 'UNVERIFIABLE')
    assert.ok(report.reasons.includes('baseline_not_calibrated'))
    assert.equal(report.inputEvidenceVerified, false)
  }
  const astra = asset.baselines.find(b => b.metadata.requestedModel === 'gpt-6.2-astra')
  assert.deepEqual(astra.rounds.map(r => r.metrics.deliveryRate), [.8, .6])
  const cubes = JSON.parse(await readFile(new URL('../evals/model-identity/cube-reference.json', import.meta.url)))
  assert.equal(cubes.states.length, 16)
  const cases = JSON.parse(await readFile(new URL('../evals/model-identity/interval-cases.json', import.meta.url)))
  assert.equal(cases.length, 508)
})

test('identity audit CLI selects a model, writes a report and returns unknown exit code', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'model-audit-'))
  try {
    const baselineFile = new URL('../evals/model-identity/observed-baselines.json', import.meta.url).pathname
    const asset = JSON.parse(await readFile(baselineFile, 'utf8'))
    const current = join(dir, 'current.json'), out = join(dir, 'report.json')
    await writeFile(current, JSON.stringify(asset.baselines[0]))
    const result = await main(['--baseline', baselineFile, '--model', asset.baselines[0].metadata.requestedModel, '--current', current, '--out', out])
    assert.equal(result.exitCode, 3)
    assert.equal(JSON.parse(await readFile(out, 'utf8')).verdict, 'UNVERIFIABLE')
    await assert.rejects(main(['--baseline', baselineFile, '--model', 'missing', '--current', current]), /baseline_model_not_found/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
