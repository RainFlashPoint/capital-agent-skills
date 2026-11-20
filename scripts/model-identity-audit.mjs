#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
const CONTRACT = ['requestedModel', 'provider', 'entrypoint', 'reasoningEffort', 'contextDigest', 'toolsEnabled', 'outputBudget', 'datasetVersion']
const METRICS = ['deliveryRate', 'structuredAccuracy', 'targetQuality']
const POLICY = { minValidPerRound: 5, minRounds: 2, maxInvalidFraction: .2, warningDrop: .05, regressionDrop: .10 }
function validate(document, name) {
  if (document?.schemaVersion !== 1 || !document.metadata || typeof document.metadata !== 'object' || !Array.isArray(document.rounds)) throw new Error(`invalid_schema:${name}`)
  const ids = new Set()
  for (const round of document.rounds) {
    if (typeof round.id !== 'string' || !round.id || ids.has(round.id)) throw new Error(`invalid_round_id:${name}`)
    ids.add(round.id)
    for (const key of ['validRuns', 'invalidRuns']) if (!Number.isSafeInteger(round[key]) || round[key] < 0) throw new Error(`invalid_count:${name}.${key}`)
    for (const metric of METRICS) {
      const v = round.metrics?.[metric]
      if (v !== null && v !== undefined && (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1)) throw new Error(`invalid_metric:${name}.${metric}`)
    }
  }
}
const measured = n => typeof n === 'number' && Number.isFinite(n)
function aggregate(document, metric) {
  const rounds = document.rounds.filter(r => measured(r.metrics?.[metric]) && r.validRuns > 0)
  if (rounds.length !== document.rounds.length || !rounds.length) return null
  return rounds.reduce((s, r) => s + r.metrics[metric] * r.validRuns, 0) / rounds.reduce((s, r) => s + r.validRuns, 0)
}
export function auditIdentity({ baseline, current }) {
  validate(baseline, 'baseline'); validate(current, 'current')
  const reasons = [], metadataMismatches = []
  for (const key of CONTRACT) {
    const values = [baseline.metadata[key], current.metadata[key]]
    const textField = !['toolsEnabled', 'outputBudget'].includes(key)
    if (values.some(v => v === null || v === undefined || textField && (typeof v !== 'string' || !v.trim() || /^(unknown|unrecorded)$/i.test(v)))) reasons.push(`missing_contract:${key}`)
    else if (JSON.stringify(values[0]) !== JSON.stringify(values[1])) metadataMismatches.push(key)
  }
  if ([baseline, current].some(d => typeof d.metadata.toolsEnabled !== 'boolean' || !Number.isSafeInteger(d.metadata.outputBudget) || d.metadata.outputBudget <= 0)) reasons.push('invalid_tool_or_budget_contract')
  if (metadataMismatches.length) reasons.push('environment_or_contract_mismatch')
  if (baseline.calibration?.status !== 'calibrated' || !baseline.calibration.reference) reasons.push('baseline_not_calibrated')
  for (const [name, document] of [['baseline', baseline], ['current', current]]) {
    if (document.rounds.length < POLICY.minRounds || document.rounds.some(r => r.validRuns < POLICY.minValidPerRound)) reasons.push(`insufficient_samples:${name}`)
    if (document.rounds.some(r => r.invalidRuns / Math.max(1, r.invalidRuns + r.validRuns) > POLICY.maxInvalidFraction)) reasons.push(`too_many_invalid:${name}`)
    if (document.rounds.some(r => r.protocolDrift === true)) reasons.push(`protocol_drift:${name}`)
    if (document.rounds.some(r => !r.evidenceRef)) reasons.push(`missing_evidence:${name}`)
  }
  const metrics = Object.fromEntries(METRICS.map(metric => {
    const base = aggregate(baseline, metric), now = aggregate(current, metric)
    const delta = base === null || now === null ? null : Number((now - base).toFixed(6))
    const flag = delta === null ? 'UNMEASURED' : delta < -POLICY.regressionDrop ? 'REGRESSION' : delta < -POLICY.warningDrop ? 'WARNING' : 'OK'
    const repeatedRegression = base !== null && current.rounds.length >= POLICY.minRounds && current.rounds.every(r => measured(r.metrics?.[metric]) && Number((r.metrics[metric] - base).toFixed(6)) < -POLICY.regressionDrop)
    if (delta === null) reasons.push(`unmeasured_metric:${metric}`)
    return [metric, { baseline: base, current: now, delta, flag, repeatedRegression }]
  }))
  let verdict = 'UNVERIFIABLE', reason = reasons[0] ?? 'inconclusive_or_task_specific_difference'
  if (!reasons.length) {
    if (metrics.deliveryRate.repeatedRegression || metrics.structuredAccuracy.repeatedRegression && metrics.targetQuality.repeatedRegression) {
      verdict = 'SUSPECTED_DRIFT'; reason = 'repeated_delivery_or_cross_task_regression'
    } else if (Object.values(metrics).every(m => m.flag === 'OK' && !m.repeatedRegression) && current.rounds.every(r => METRICS.every(m => Number((r.metrics[m] - metrics[m].baseline).toFixed(6)) >= -POLICY.warningDrop))) {
      verdict = 'CONSISTENT_WITH_BASELINE'; reason = 'matched_contract_and_calibrated_behavior_within_tolerance'
    }
  }
  return {
    schemaVersion: 1, scope: 'identity-audit', verdict, reason, reasons, metadataMismatches,
    baselineId: baseline.id ?? null, metadata: current.metadata, metrics,
    runs: { baseline: baseline.rounds, current: current.rounds }, policy: POLICY,
    inputEvidenceVerified: false,
    identityEvidence: 'Behavioral comparison of caller-provided observations only; referenced receipts and upstream weights identity are not authenticated.',
    nextAction: verdict === 'UNVERIFIABLE' ? 'Resolve listed evidence or calibration gaps; retain observations without inferring identity.' : verdict === 'SUSPECTED_DRIFT' ? 'Inspect provider routing and obtain a matched official comparison before attribution.' : 'Report behavior consistent with this baseline, not confirmed model identity.',
  }
}
export async function main(argv = process.argv.slice(2)) {
  const option = name => { const i = argv.indexOf(name); return i < 0 ? undefined : argv[i + 1] }
  const baselinePath = option('--baseline'), currentPath = option('--current'), model = option('--model')
  if (!baselinePath || !currentPath) throw new Error('usage: --baseline file --current file [--model label] [--out file]')
  const source = JSON.parse(await readFile(baselinePath, 'utf8'))
  const baseline = source.baselines ? source.baselines.find(b => b.metadata.requestedModel === model) : source
  if (!baseline) throw new Error('baseline_model_not_found: use --model with the requested model label')
  const report = auditIdentity({ baseline, current: JSON.parse(await readFile(currentPath, 'utf8')) })
  const output = JSON.stringify(report, null, 2) + '\n'
  if (option('--out')) await writeFile(option('--out'), output)
  return { report, output, exitCode: report.verdict === 'CONSISTENT_WITH_BASELINE' ? 0 : report.verdict === 'SUSPECTED_DRIFT' ? 2 : 3 }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(({ output, exitCode }) => { process.stdout.write(output); process.exitCode = exitCode }).catch(e => { process.stderr.write(e.message + '\n'); process.exitCode = 1 })
