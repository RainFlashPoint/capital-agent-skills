import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const ACTIVE_BINDING_SCHEMA = 'capability-active-binding/v1'
export const DEFAULT_RECON_CAPABILITY_TYPE = 'context_policy'
export const DEFAULT_RECON_CAPABILITY_ID = 'code-recon-evidence-policy'
export const DEFAULT_RECON_TARGET = 'capital-agent-skills/code-recon'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const stable = value => Array.isArray(value)
  ? value.map(stable)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
    : value
const canonicalDigest = value => `sha256:${sha256(JSON.stringify(stable(value)))}`
const clean = (value, max = 300) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''
const safeSegment = (value, code) => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9.+_-]{0,159}$/.test(value)) throw new Error(code)
  return value
}
const isInside = (root, candidate) => {
  const rel = relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('..')
}

export function targetSlug(target = '') {
  const value = clean(target, 200)
  if (!value) throw new Error('capability_target_required')
  const slug = value.toLowerCase().replace(/[^a-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120)
  if (!slug || !/^[a-z0-9]/.test(slug)) throw new Error('capability_target_invalid')
  return `${slug}_${sha256(value).slice(0, 10)}`
}

export function activeBindingPath({ evolutionDataDir, target = DEFAULT_RECON_TARGET, capabilityType = DEFAULT_RECON_CAPABILITY_TYPE, capabilityId = DEFAULT_RECON_CAPABILITY_ID }) {
  const root = resolve(evolutionDataDir)
  return join(
    root,
    'delivery',
    'active',
    targetSlug(target),
    safeSegment(capabilityType, 'capability_type_invalid'),
    `${safeSegment(capabilityId, 'capability_id_invalid')}.json`,
  )
}

function baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason }) {
  const serialized = baselinePolicy ? JSON.stringify(stable(baselinePolicy)) : ''
  const artifactDigest = serialized ? `sha256:${sha256(serialized)}` : ''
  const receipt = {
    capability_type: capabilityType,
    capability_id: capabilityId,
    target,
    version: baselineVersion,
    source: 'baseline',
    ...(artifactDigest ? { artifact_digest: artifactDigest } : {}),
    fallback_reason: fallbackReason,
  }
  return {
    active: false,
    source: 'baseline',
    capabilityType,
    capabilityId,
    target,
    version: baselineVersion,
    artifactDigest,
    fallbackReason,
    policy: baselinePolicy,
    receipt,
  }
}

/**
 * Read-only, fail-closed runtime loader for Evolution-promoted capabilities.
 * Verifies:
 * 1. Binding path containment and non-symlink regular file.
 * 2. Schema version and canonical `binding_digest`.
 * 3. Tenant, target, capability_type, and capability_id identity match.
 * 4. Pinned artifact file containment, non-symlink, and exact SHA-256 digest match.
 *
 * Any missing, rejected, out-of-scope, or tampered binding fails closed to baseline.
 */
export async function loadActiveCapability({
  evolutionDataDir = '',
  capabilityType = DEFAULT_RECON_CAPABILITY_TYPE,
  capabilityId = DEFAULT_RECON_CAPABILITY_ID,
  target = DEFAULT_RECON_TARGET,
  tenantId = 'default',
  baselineVersion = '1.0.0',
  baselinePolicy = null,
} = {}) {
  const dir = clean(evolutionDataDir, 1000)
  if (!dir) {
    return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'evolution_data_dir_unconfigured' })
  }
  try {
    const resolvedRoot = resolve(dir)
    const rootInfo = await lstat(resolvedRoot).catch(err => err.code === 'ENOENT' ? null : (() => { throw err })())
    if (!rootInfo || !rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'evolution_data_dir_invalid' })
    }
    const canonicalRoot = await realpath(resolvedRoot)
    const bindingFile = activeBindingPath({ evolutionDataDir: canonicalRoot, target, capabilityType, capabilityId })
    const bindingInfo = await lstat(bindingFile).catch(err => err.code === 'ENOENT' ? null : (() => { throw err })())
    if (!bindingInfo) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_not_found' })
    }
    if (!bindingInfo.isFile() || bindingInfo.isSymbolicLink()) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_file_invalid' })
    }
    const canonicalBinding = await realpath(bindingFile)
    if (!isInside(canonicalRoot, canonicalBinding)) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_path_escape' })
    }
    const parsed = JSON.parse(await readFile(canonicalBinding, 'utf8'))
    if (!parsed || parsed.schema_version !== ACTIVE_BINDING_SCHEMA) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_schema_invalid' })
    }
    const { binding_digest: recordedDigest, ...core } = parsed
    if (!recordedDigest || recordedDigest !== canonicalDigest(core)) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_digest_mismatch' })
    }
    if (parsed.capability_type !== capabilityType || parsed.capability_id !== capabilityId || parsed.target !== target) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_identity_mismatch' })
    }
    if (tenantId && parsed.scope?.tenant_id !== tenantId) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'binding_tenant_mismatch' })
    }
    const artifactAbs = resolve(canonicalRoot, clean(parsed.artifact_path, 600))
    if (!isInside(canonicalRoot, artifactAbs)) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'artifact_path_escape' })
    }
    const artifactInfo = await lstat(artifactAbs).catch(() => null)
    if (!artifactInfo || !artifactInfo.isFile() || artifactInfo.isSymbolicLink()) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'artifact_file_invalid' })
    }
    const canonicalArtifact = await realpath(artifactAbs)
    if (!isInside(canonicalRoot, canonicalArtifact)) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'artifact_path_escape' })
    }
    const rawArtifact = await readFile(canonicalArtifact)
    const actualDigest = `sha256:${sha256(rawArtifact)}`
    if (actualDigest !== parsed.artifact_digest) {
      return baselineResult({ capabilityType, capabilityId, target, baselineVersion, baselinePolicy, fallbackReason: 'artifact_digest_mismatch' })
    }
    const policy = JSON.parse(rawArtifact.toString('utf8'))
    const source = parsed.status === 'rolled_back' ? 'evolution_rolled_back' : 'evolution_promoted'
    const receipt = {
      capability_type: capabilityType,
      capability_id: capabilityId,
      target,
      version: parsed.version,
      source,
      artifact_digest: actualDigest,
      binding_digest: recordedDigest,
      approval_ref: clean(parsed.approval_ref, 300),
      ...(clean(parsed.proposal_id, 160) ? { proposal_id: clean(parsed.proposal_id, 160) } : {}),
    }
    return {
      active: true,
      source,
      capabilityType,
      capabilityId,
      target,
      version: parsed.version,
      artifactDigest: actualDigest,
      bindingDigest: recordedDigest,
      approvalRef: clean(parsed.approval_ref, 300),
      status: parsed.status,
      policy,
      receipt,
    }
  } catch (error) {
    return baselineResult({
      capabilityType,
      capabilityId,
      target,
      baselineVersion,
      baselinePolicy,
      fallbackReason: clean(error?.message, 120) || 'binding_read_failed',
    })
  }
}
