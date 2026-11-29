import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, readdir, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const DATASET_SCHEMA_VERSION = 1
const RESULT_SCHEMA_VERSION = 'skill-replay-result-1.0.0'
const ID = /^[a-z][a-z0-9._-]{1,127}$/
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const DIGEST = /^sha256:[a-f0-9]{64}$/
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const SENSITIVE_KEY = /(?:authorization|cookie|password|passwd|token|secret|api[_-]?key|credential|private[_-]?key|client[_-]?secret)/i
const SENSITIVE_VALUE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:sk|gh[pousr])[-_][A-Za-z0-9_-]{12,})/i

const fail = code => { throw new Error(code) }
const text = (value, max = 3000) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''
const stable = value => Array.isArray(value)
  ? value.map(stable)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
    : value
const canonical = value => JSON.stringify(stable(value))
const sha256 = value => createHash('sha256').update(typeof value === 'string' ? value : canonical(value)).digest('hex')
const digest = value => `sha256:${sha256(value)}`
const clone = value => JSON.parse(JSON.stringify(value))
const deepFreeze = value => {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const child of Object.values(value)) deepFreeze(child)
  return value
}
const safeRelative = value => typeof value === 'string' && value && !isAbsolute(value) && !value.includes('\\')
  && value.split('/').every(part => part && part !== '.' && part !== '..')
const contained = (root, candidate) => {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel)
}

function inspectSanitized(value, path = '$', seen = new WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return
  if (typeof value === 'string') {
    if (value.length > 20_000 || SENSITIVE_VALUE.test(value)) fail(`replay_dataset_sensitive_value:${path}`)
    return
  }
  if (typeof value !== 'object' || seen.has(value)) fail(`replay_dataset_payload_invalid:${path}`)
  seen.add(value)
  if (Array.isArray(value)) {
    if (value.length > 500) fail(`replay_dataset_array_limit:${path}`)
    value.forEach((item, index) => inspectSanitized(item, `${path}[${index}]`, seen))
  } else {
    const keys = Object.keys(value)
    if (keys.length > 100) fail(`replay_dataset_object_limit:${path}`)
    for (const key of keys) {
      if (!text(key, 120) || SENSITIVE_KEY.test(key)) fail(`replay_dataset_sensitive_key:${path}.${key}`)
      inspectSanitized(value[key], `${path}.${key}`, seen)
    }
  }
  seen.delete(value)
}

function validateArtifact(artifact, name) {
  if (!artifact || typeof artifact !== 'object' || !DIGEST.test(artifact.digest)) fail(`replay_${name}_artifact_invalid`)
  if (!text(artifact.manifestId, 260) || !text(artifact.version, 80) || !VERSION.test(artifact.version)) fail(`replay_${name}_artifact_invalid`)
  if (artifact.commit !== undefined && (!COMMIT.test(artifact.commit) || artifact.commit !== artifact.commit.toLowerCase())) fail(`replay_${name}_artifact_commit_invalid`)
  return { manifestId: artifact.manifestId, version: artifact.version, digest: artifact.digest, ...(artifact.commit ? { commit: artifact.commit } : {}) }
}

function validateCase(item, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) fail(`replay_case_invalid:${index}`)
  if (!text(item.caseId, 160) || !/^[a-z][a-z0-9._-]{1,159}$/.test(item.caseId)) fail(`replay_case_id_invalid:${index}`)
  if (!['discovery', 'holdout'].includes(item.split)) fail(`replay_case_split_invalid:${item.caseId}`)
  if (!Object.hasOwn(item, 'input')) fail(`replay_case_input_missing:${item.caseId}`)
  inspectSanitized(item.input, `${item.caseId}.input`)
  if (item.expected !== undefined) inspectSanitized(item.expected, `${item.caseId}.expected`)
  // The input digest deliberately excludes case identity and split. That makes
  // discovery/holdout duplication detectable even when an operator renames a
  // leaked case before registering a dataset.
  const caseDigest = digest({ input: item.input, ...(item.expected === undefined ? {} : { expected: item.expected }) })
  if (item.inputDigest !== undefined && item.inputDigest !== caseDigest) fail(`replay_case_digest_mismatch:${item.caseId}`)
  return { caseId: item.caseId, split: item.split, input: clone(item.input), ...(item.expected === undefined ? {} : { expected: clone(item.expected) }), inputDigest: caseDigest }
}

export function validateReplayDataset(dataset) {
  if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset) || dataset.schemaVersion !== DATASET_SCHEMA_VERSION) fail('replay_dataset_schema_invalid')
  for (const key of ['datasetId', 'version', 'cases', 'source', 'createdAt', 'createdBy', 'runtimeConstraints']) if (!Object.hasOwn(dataset, key)) fail(`replay_dataset_missing_${key}`)
  if (!ID.test(dataset.datasetId) || !VERSION.test(dataset.version) || dataset.manifestId !== `${dataset.datasetId}@${dataset.version}`) fail('replay_dataset_identity_invalid')
  if (!Array.isArray(dataset.cases) || dataset.cases.length < 2 || dataset.cases.length > 10_000) fail('replay_dataset_cases_invalid')
  if (!dataset.source || dataset.source.type !== 'synthetic') fail('replay_dataset_source_not_synthetic')
  if (dataset.source.path && (!safeRelative(dataset.source.path) || dataset.source.path.split('/').includes('.evolution-data'))) fail('replay_dataset_source_path_invalid')
  if (!text(dataset.createdAt, 80) || !Number.isFinite(Date.parse(dataset.createdAt)) || !text(dataset.createdBy, 200)) fail('replay_dataset_metadata_invalid')
  if (!dataset.runtimeConstraints || typeof dataset.runtimeConstraints !== 'object' || Array.isArray(dataset.runtimeConstraints)) fail('replay_dataset_runtime_constraints_invalid')
  inspectSanitized(dataset.runtimeConstraints, '$.runtimeConstraints')
  const cases = dataset.cases.map(validateCase)
  const ids = new Set()
  const splitDigests = new Map()
  for (const item of cases) {
    if (ids.has(item.caseId)) fail(`replay_case_duplicate:${item.caseId}`)
    ids.add(item.caseId)
    if (!splitDigests.has(item.inputDigest)) splitDigests.set(item.inputDigest, new Set())
    splitDigests.get(item.inputDigest).add(item.split)
  }
  for (const [caseDigest, splits] of splitDigests) if (splits.size > 1) fail(`replay_dataset_leakage:${caseDigest}`)
  if (!cases.some(item => item.split === 'discovery') || !cases.some(item => item.split === 'holdout')) fail('replay_dataset_split_missing')
  const normalized = {
    schemaVersion: DATASET_SCHEMA_VERSION,
    manifestId: dataset.manifestId,
    datasetId: dataset.datasetId,
    version: dataset.version,
    source: { type: 'synthetic', ...(dataset.source.path ? { path: dataset.source.path } : {}) },
    runtimeConstraints: clone(dataset.runtimeConstraints),
    cases,
    createdAt: new Date(dataset.createdAt).toISOString(),
    createdBy: dataset.createdBy.trim(),
  }
  const expectedDigest = digest(normalized)
  if (dataset.datasetDigest !== undefined && dataset.datasetDigest !== expectedDigest) fail('replay_dataset_digest_mismatch')
  return { ...normalized, datasetDigest: expectedDigest }
}

export function createReplayDataset({ datasetId, version, cases, source = { type: 'synthetic' }, runtimeConstraints = { deterministic: true }, createdAt = new Date().toISOString(), createdBy = 'codex' } = {}) {
  return validateReplayDataset({ schemaVersion: DATASET_SCHEMA_VERSION, manifestId: `${datasetId}@${version}`, datasetId, version, cases, source, runtimeConstraints, createdAt, createdBy })
}

async function safeSyntheticRoot(root) {
  const resolved = resolve(root)
  if (resolved.split(sep).includes('.evolution-data')) fail('replay_dataset_root_forbidden')
  await mkdir(resolved, { recursive: true, mode: 0o700 })
  const info = await lstat(resolved)
  if (!info.isDirectory() || info.isSymbolicLink()) fail('replay_dataset_root_invalid')
  const canonicalRoot = await realpath(resolved)
  if (canonicalRoot.split(sep).includes('.evolution-data')) fail('replay_dataset_root_forbidden')
  return canonicalRoot
}

async function lock(path) {
  try {
    await mkdir(path, { mode: 0o700 })
    const owner = await open(join(path, 'owner'), 'wx', 0o600)
    await owner.writeFile(`${process.pid}\n`)
    await owner.close()
    return () => rm(path, { recursive: true, force: true })
  } catch (error) {
    if (error.code === 'EEXIST') fail('replay_dataset_registry_lock_busy')
    throw error
  }
}

export class ReplayDatasetRegistry {
  constructor({ root } = {}) { if (!root) fail('replay_dataset_registry_root_required'); this.root = resolve(root) }
  pathFor({ datasetId, version }) {
    if (!ID.test(datasetId) || !VERSION.test(version)) fail('replay_dataset_path_invalid')
    return join(this.root, datasetId, version, 'dataset.json')
  }
  async register(dataset) {
    const valid = validateReplayDataset(dataset)
    const root = await safeSyntheticRoot(this.root)
    const path = join(root, valid.datasetId, valid.version, 'dataset.json')
    if (!contained(root, path)) fail('replay_dataset_path_escape')
    const release = await lock(join(root, '.registry.lock'))
    try {
      await mkdir(join(root, valid.datasetId, valid.version), { recursive: true, mode: 0o700 })
      const existing = await lstat(path).catch(error => error.code === 'ENOENT' ? null : (() => { throw error })())
      const content = `${JSON.stringify(valid, null, 2)}\n`
      if (existing) {
        if (existing.isSymbolicLink() || !existing.isFile()) fail('replay_dataset_file_invalid')
        const previous = await readFile(path, 'utf8')
        if (previous !== content) fail('replay_dataset_immutable_conflict')
        return { created: false, duplicate: true, manifestId: valid.manifestId, datasetDigest: valid.datasetDigest }
      }
      const handle = await open(path, 'wx', 0o600)
      try { await handle.writeFile(content); await handle.sync() } finally { await handle.close() }
      return { created: true, duplicate: false, manifestId: valid.manifestId, datasetDigest: valid.datasetDigest }
    } finally { await release() }
  }
  async get(datasetId, version) {
    if (!ID.test(datasetId) || !VERSION.test(version)) fail('replay_dataset_path_invalid')
    const root = await safeSyntheticRoot(this.root)
    const path = join(root, datasetId, version, 'dataset.json')
    try {
      const info = await lstat(path)
      if (info.isSymbolicLink() || !info.isFile()) fail('replay_dataset_file_invalid')
      const dataset = validateReplayDataset(JSON.parse(await readFile(path, 'utf8')))
      if (dataset.datasetId !== datasetId || dataset.version !== version) fail('replay_dataset_identity_invalid')
      return dataset
    } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async list({ datasetId, limit = 500 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 2_000) fail('replay_dataset_limit_invalid')
    const root = await safeSyntheticRoot(this.root)
    const ids = datasetId ? [datasetId] : (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory() && !item.isSymbolicLink() && ID.test(item.name)).map(item => item.name).sort()
    const result = []
    for (const id of ids) {
      if (!ID.test(id)) fail('replay_dataset_id_invalid')
      const versions = await readdir(join(root, id), { withFileTypes: true })
      for (const item of versions.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && VERSION.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        if (result.length >= limit) return result
        const dataset = await this.get(id, item.name)
        if (dataset) result.push(dataset)
      }
    }
    return result
  }
}

function normalizeSafety(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'not_declared', passed: null, violations: [] }
  const violations = Array.isArray(value.violations) ? value.violations.map(item => text(item, 300)).filter(Boolean).slice(0, 50) : []
  const passed = typeof value.passed === 'boolean' ? value.passed : value.status === 'pass' ? true : value.status === 'fail' ? false : null
  return { status: passed === true ? 'pass' : passed === false ? 'fail' : 'not_declared', passed, violations }
}

function normalizeOutcome(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'passed', output: value, correctness: null, safety: normalizeSafety(null) }
  const status = ['passed', 'failed', 'skipped'].includes(value.status) ? value.status : value.success === false ? 'failed' : 'passed'
  return { status, output: Object.hasOwn(value, 'output') ? value.output : value, correctness: typeof value.correctness === 'boolean' ? value.correctness : null, safety: normalizeSafety(value.safety || { passed: value.safetyPassed, violations: value.safetyViolations }) }
}

function sanitizeOutput(value) {
  try { inspectSanitized(value, '$.output'); return clone(value) } catch { return { redacted: true } }
}

async function runVariant({ variant, executor, dataset, artifact, runtimeVersion, clock }) {
  const cases = []
  for (const item of dataset.cases) {
    const started = clock()
    let outcome
    try {
      const input = deepFreeze(clone(item.input))
      outcome = normalizeOutcome(await executor(input, { caseId: item.caseId, split: item.split, datasetId: dataset.datasetId, datasetVersion: dataset.version, variant, runtimeVersion }))
    } catch (error) {
      outcome = { status: 'failed', output: { errorCode: text(error?.code || error?.message, 160) || 'replay_executor_failed' }, correctness: false, safety: normalizeSafety(null) }
    }
    const elapsed = Math.max(0, Number(clock()) - Number(started))
    const output = sanitizeOutput(outcome.output)
    cases.push({ caseId: item.caseId, split: item.split, inputDigest: item.inputDigest, outcome: outcome.status, correctness: outcome.correctness, outputDigest: digest(output), artifactDigest: artifact.digest, runtimeMs: Number.isFinite(elapsed) ? Math.round(elapsed) : 0, safety: outcome.safety })
  }
  return { variant, artifact, cases }
}

export function replaySignature(result) {
  return canonical({
    schemaVersion: result.schemaVersion,
    dataset: result.dataset,
    runtime: result.runtime,
    variants: result.variants,
    cases: result.cases.map(item => ({ caseId: item.caseId, split: item.split, inputDigest: item.inputDigest, baseline: { ...item.baseline, runtimeMs: undefined }, candidate: { ...item.candidate, runtimeMs: undefined } })),
  })
}

export function assertDeterministicReplay(left, right) {
  if (replaySignature(left) !== replaySignature(right)) fail('replay_result_nondeterministic')
  return true
}

export async function runPairedReplay({ dataset, baseline, candidate, baselineArtifact, candidateArtifact, runtimeVersion = 'node', clock = () => Date.now() } = {}) {
  const validDataset = validateReplayDataset(dataset)
  if (typeof baseline !== 'function' || typeof candidate !== 'function') fail('replay_executor_required')
  const baseArtifact = validateArtifact(baselineArtifact, 'baseline')
  const candidateArtifactValue = validateArtifact(candidateArtifact, 'candidate')
  const [base, next] = await Promise.all([
    runVariant({ variant: 'baseline', executor: baseline, dataset: validDataset, artifact: baseArtifact, runtimeVersion, clock }),
    runVariant({ variant: 'candidate', executor: candidate, dataset: validDataset, artifact: candidateArtifactValue, runtimeVersion, clock }),
  ])
  const cases = validDataset.cases.map(item => ({ caseId: item.caseId, split: item.split, inputDigest: item.inputDigest, baseline: base.cases.find(row => row.caseId === item.caseId), candidate: next.cases.find(row => row.caseId === item.caseId) }))
  const result = {
    schemaVersion: RESULT_SCHEMA_VERSION,
    dataset: { manifestId: validDataset.manifestId, datasetId: validDataset.datasetId, version: validDataset.version, digest: validDataset.datasetDigest },
    runtime: { version: text(runtimeVersion, 120) || 'unknown', constraints: clone(validDataset.runtimeConstraints) },
    variants: { baseline: baseArtifact, candidate: candidateArtifactValue },
    cases,
    summary: {
      total: cases.length,
      discovery: cases.filter(item => item.split === 'discovery').length,
      holdout: cases.filter(item => item.split === 'holdout').length,
      baselinePassed: base.cases.filter(item => item.outcome === 'passed').length,
      candidatePassed: next.cases.filter(item => item.outcome === 'passed').length,
      candidateSafetyFailures: next.cases.filter(item => item.safety.status === 'fail').length,
    },
  }
  result.replayDigest = `sha256:${sha256(replaySignature(result))}`
  return result
}

export const skillReplaySchemaVersion = RESULT_SCHEMA_VERSION
