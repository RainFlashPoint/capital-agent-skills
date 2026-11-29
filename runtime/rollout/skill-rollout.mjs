import { createHash } from 'node:crypto'
import { appendFile, lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const VERSION = 'skill-rollout-plan-1.0.0'
const ID = /^[a-z][a-z0-9._-]{1,127}$/
const DIGEST = /^sha256:[a-f0-9]{64}$/
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const text = (value, max = 300) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
const canonical = value => JSON.stringify(stable(value))
const digest = value => `sha256:${createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex')}`
const fail = code => { throw new Error(code) }
const clone = value => JSON.parse(JSON.stringify(value))
const contained = (root, candidate) => { const rel = relative(root, candidate); return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel) }

function artifact(value, name) {
  const id = value?.skillId || value?.capabilityId || value?.id
  if (!value || !ID.test(id || '') || !SEMVER.test(value.version || '') || !DIGEST.test(value.digest || value.artifactDigest || '')) fail(`rollout_${name}_artifact_invalid`)
  return { id, version: value.version, digest: value.digest || value.artifactDigest, ...(value.manifestId ? { manifestId: text(value.manifestId, 260) } : {}) }
}

function approval(value, createdBy) {
  if (!value || value.approved !== true || value.independent !== true || !text(value.approvedBy, 200) || value.approvedBy === createdBy || !text(value.approvalRef, 300) || !text(value.approvedAt, 80) || !Number.isFinite(Date.parse(value.approvedAt))) fail('rollout_independent_approval_required')
  return { approved: true, independent: true, approvedBy: value.approvedBy.trim(), approvalRef: value.approvalRef.trim(), approvedAt: new Date(value.approvedAt).toISOString() }
}

export function createRolloutPlan({ planId, capabilityId, baseline, candidate, mode, runtime, approval: authorization, createdBy = 'codex', createdAt = new Date().toISOString() } = {}) {
  if (!ID.test(planId) || !ID.test(capabilityId)) fail('rollout_identity_invalid')
  if (!['shadow', 'canary'].includes(mode)) fail('rollout_mode_invalid')
  if (!runtime || typeof runtime !== 'object' || runtime.defaultRoute === true || runtime.routeKey === undefined || typeof runtime.routeKey !== 'string' || !runtime.routeKey.trim()) fail('rollout_runtime_route_invalid')
  if (mode === 'shadow' && runtime.supportsShadow !== true) fail('rollout_shadow_unsupported')
  if (mode === 'canary' && runtime.supportsCanary !== true) fail('rollout_canary_unsupported')
  const base = artifact(baseline, 'baseline')
  const next = artifact(candidate, 'candidate')
  if (base.id !== capabilityId || next.id !== capabilityId || base.digest === next.digest || base.version === next.version) fail('rollout_candidate_lineage_invalid')
  if (!text(createdBy, 200) || !text(createdAt, 80) || !Number.isFinite(Date.parse(createdAt))) fail('rollout_metadata_invalid')
  const plan = {
    schemaVersion: VERSION, planId, capabilityId, mode, baseline: base, candidate: next,
    runtime: { routeKey: runtime.routeKey.trim(), supportsShadow: runtime.supportsShadow === true, supportsCanary: runtime.supportsCanary === true, defaultRoute: false },
    approval: approval(authorization, createdBy), createdBy: createdBy.trim(), createdAt: new Date(createdAt).toISOString(), status: 'planned', defaultRoute: 'unchanged'
  }
  return { ...plan, planDigest: digest(plan) }
}

function validatePlan(plan) {
  if (!plan || plan.schemaVersion !== VERSION || !ID.test(plan.planId) || !ID.test(plan.capabilityId) || !['shadow', 'canary'].includes(plan.mode)) fail('rollout_plan_invalid')
  const base = artifact(plan.baseline, 'baseline'); const next = artifact(plan.candidate, 'candidate')
  if (base.id !== plan.capabilityId || next.id !== plan.capabilityId || base.digest === next.digest || base.version === next.version) fail('rollout_plan_lineage_invalid')
  if (plan.defaultRoute === true || plan.runtime?.defaultRoute === true) fail('rollout_default_route_forbidden')
  if (!plan.approval?.approved || !plan.approval?.independent) fail('rollout_approval_invalid')
  const copy = clone(plan); delete copy.planDigest
  if (plan.planDigest !== digest(copy)) fail('rollout_plan_digest_mismatch')
  return plan
}

async function rootFor(root) {
  const resolved = resolve(root)
  if (resolved.split(sep).includes('.evolution-data')) fail('rollout_root_forbidden')
  await mkdir(resolved, { recursive: true, mode: 0o700 })
  const info = await lstat(resolved)
  if (!info.isDirectory() || info.isSymbolicLink()) fail('rollout_root_invalid')
  const real = await realpath(resolved)
  if (real.split(sep).includes('.evolution-data')) fail('rollout_root_forbidden')
  return real
}

async function lock(path) {
  try { await mkdir(path, { mode: 0o700 }); const owner = await open(join(path, 'owner'), 'wx', 0o600); await owner.writeFile(`${process.pid}\n`); await owner.close(); return () => rm(path, { recursive: true, force: true }) }
  catch (error) { if (error.code === 'EEXIST') fail('rollout_lock_busy'); throw error }
}

function observation(value) {
  if (!value || typeof value !== 'object' || typeof value.safetyPassed !== 'boolean' || typeof value.correctnessPassed !== 'boolean' || typeof value.regressionDetected !== 'boolean' || !Array.isArray(value.evidenceRefs) || !value.evidenceRefs.length || value.evidenceRefs.some(ref => !text(ref, 500))) fail('rollout_observation_invalid')
  if (!text(value.observedAt, 80) || !Number.isFinite(Date.parse(value.observedAt))) fail('rollout_observation_time_invalid')
  return { safetyPassed: value.safetyPassed, correctnessPassed: value.correctnessPassed, regressionDetected: value.regressionDetected, evidenceRefs: [...new Set(value.evidenceRefs.map(ref => ref.trim()))].sort(), observedAt: new Date(value.observedAt).toISOString(), observationDigest: digest({ safetyPassed: value.safetyPassed, correctnessPassed: value.correctnessPassed, regressionDetected: value.regressionDetected, evidenceRefs: [...new Set(value.evidenceRefs.map(ref => ref.trim()))].sort(), observedAt: new Date(value.observedAt).toISOString() }) }
}

export class RolloutStore {
  constructor({ root } = {}) { if (!root) fail('rollout_root_required'); this.root = resolve(root) }
  async create(plan) {
    const valid = validatePlan(plan); const root = await rootFor(this.root); const directory = join(root, valid.planId); const path = join(directory, 'plan.json'); if (!contained(root, path)) fail('rollout_path_escape'); const release = await lock(join(root, '.rollout.lock'))
    try { await mkdir(directory, { recursive: true, mode: 0o700 }); const existing = await lstat(path).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })()); const content = `${JSON.stringify(valid, null, 2)}\n`; if (existing) { if (existing.isSymbolicLink() || !existing.isFile()) fail('rollout_plan_file_invalid'); if (await readFile(path, 'utf8') !== content) fail('rollout_plan_immutable_conflict'); return { created: false, duplicate: true, planDigest: valid.planDigest } } const handle = await open(path, 'wx', 0o600); try { await handle.writeFile(content); await handle.sync() } finally { await handle.close() } return { created: true, duplicate: false, planDigest: valid.planDigest } }
    finally { await release() }
  }
  async get(planId) {
    if (!ID.test(planId)) fail('rollout_plan_id_invalid'); const root = await rootFor(this.root); const path = join(root, planId, 'plan.json'); try { const info = await lstat(path); if (info.isSymbolicLink() || !info.isFile()) fail('rollout_plan_file_invalid'); return validatePlan(JSON.parse(await readFile(path, 'utf8'))) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async append(planId, type, payload) {
    const root = await rootFor(this.root); const directory = join(root, planId); const path = join(directory, 'transitions.jsonl'); const release = await lock(join(directory, '.transition.lock'))
    try { await mkdir(directory, { recursive: true, mode: 0o700 }); const info = await lstat(path).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })()); if (info && (info.isSymbolicLink() || !info.isFile())) fail('rollout_transition_file_invalid'); await appendFile(path, `${JSON.stringify({ type, ...payload })}\n`, { mode: 0o600 }) }
    finally { await release() }
  }
  async transitions(planId) { const root = await rootFor(this.root); const path = join(root, planId, 'transitions.jsonl'); try { const info = await lstat(path); if (info.isSymbolicLink() || !info.isFile()) fail('rollout_transition_file_invalid'); return (await readFile(path, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)) } catch (error) { if (error.code === 'ENOENT') return []; throw error } }
  async observe(planId, value) { const plan = await this.get(planId); if (!plan) fail('rollout_plan_missing'); const item = observation(value); await this.append(planId, 'observed', item); return item }
  async promote(planId) { const plan = await this.get(planId); if (!plan) fail('rollout_plan_missing'); const rows = await this.transitions(planId); const latest = rows.filter(row => row.type === 'observed').at(-1); if (!latest) fail('rollout_observation_required'); if (!latest.safetyPassed || !latest.correctnessPassed || latest.regressionDetected) fail('rollout_hard_gate_failed'); if (rows.some(row => row.type === 'promoted' && row.activeDigest === plan.candidate.digest)) return { duplicate: true, activeDigest: plan.candidate.digest, defaultRoute: 'unchanged' }; await this.append(planId, 'promoted', { activeDigest: plan.candidate.digest, baselineDigest: plan.baseline.digest, evidenceRefs: latest.evidenceRefs, promotedAt: new Date().toISOString(), defaultRoute: 'unchanged' }); return { duplicate: false, activeDigest: plan.candidate.digest, defaultRoute: 'unchanged' } }
  async rollback(planId, { reason, evidenceRefs = [] } = {}) { const plan = await this.get(planId); if (!plan) fail('rollout_plan_missing'); if (!text(reason, 500)) fail('rollout_rollback_reason_required'); if (!Array.isArray(evidenceRefs) || !evidenceRefs.length || evidenceRefs.some(ref => !text(ref, 500))) fail('rollout_rollback_evidence_required'); const rows = await this.transitions(planId); const promoted = rows.filter(row => row.type === 'promoted').at(-1); if (!promoted) fail('rollout_not_active'); const existing = rows.find(row => row.type === 'rolled_back' && row.restoredDigest === plan.baseline.digest); if (existing) return { duplicate: true, restoredDigest: plan.baseline.digest, defaultRoute: 'unchanged' }; await this.append(planId, 'rolled_back', { restoredDigest: plan.baseline.digest, reason: reason.trim(), evidenceRefs: [...new Set(evidenceRefs.map(ref => ref.trim()))].sort(), rolledBackAt: new Date().toISOString(), defaultRoute: 'unchanged' }); return { duplicate: false, restoredDigest: plan.baseline.digest, defaultRoute: 'unchanged' } }
  async state(planId) { const plan = await this.get(planId); if (!plan) return null; const rows = await this.transitions(planId); const promoted = rows.filter(row => row.type === 'promoted').at(-1); const rolled = rows.filter(row => row.type === 'rolled_back').at(-1); return { plan, observations: rows.filter(row => row.type === 'observed'), status: rolled ? 'rolled_back' : promoted ? 'active' : 'planned', activeDigest: rolled ? rolled.restoredDigest : promoted?.activeDigest || plan.baseline.digest, defaultRoute: 'unchanged' } }
}

export const skillRolloutVersion = VERSION
