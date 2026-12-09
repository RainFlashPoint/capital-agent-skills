import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { loadActiveCapability, DEFAULT_RECON_CAPABILITY_ID, DEFAULT_RECON_CAPABILITY_TYPE, DEFAULT_RECON_TARGET } from '../rollout/active-capability-loader.mjs'
import { pushTrajectoryEventsRemote } from '../trajectory/remote-sink.mjs'

const SHA_RE = /^[0-9a-f]{40}$/
const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'release'])

function runGit(repoRoot, args) {
  return execFileSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

/**
 * Deterministic workspace & branch boundary guard for headless Runner / CI / IDE flows.
 * Refuses execution on protected branches unless explicitly permitted for read-only verification.
 */
export function verifyHeadlessWorkspace({
  repoRoot,
  expectedBranch = '',
  allowProtectedBranch = false,
  requireClean = false,
} = {}) {
  if (!repoRoot || typeof repoRoot !== 'string') {
    return { ok: false, reason: 'repo_root_required' }
  }
  try {
    const canonicalRoot = runGit(repoRoot, ['rev-parse', '--show-toplevel'])
    const branch = runGit(canonicalRoot, ['rev-parse', '--abbrev-ref', 'HEAD'])
    const sourceCommit = runGit(canonicalRoot, ['rev-parse', 'HEAD'])
    const sourceTree = runGit(canonicalRoot, ['rev-parse', 'HEAD^{tree}'])
    const statusPorcelain = runGit(canonicalRoot, ['status', '--porcelain', '--untracked-files=normal'])
    const dirty = statusPorcelain.length > 0

    if (!SHA_RE.test(sourceCommit) || !SHA_RE.test(sourceTree)) {
      return { ok: false, reason: 'invalid_git_identity', canonicalRoot, branch }
    }
    if (!allowProtectedBranch && PROTECTED_BRANCHES.has(branch)) {
      return { ok: false, reason: 'protected_branch_blocked', canonicalRoot, branch, sourceCommit, sourceTree, dirty }
    }
    if (expectedBranch && branch !== expectedBranch) {
      return { ok: false, reason: 'branch_mismatch', canonicalRoot, branch, expectedBranch, sourceCommit, sourceTree, dirty }
    }
    if (requireClean && dirty) {
      return { ok: false, reason: 'working_tree_dirty', canonicalRoot, branch, sourceCommit, sourceTree, dirty }
    }
    return { ok: true, reason: '', canonicalRoot, branch, sourceCommit, sourceTree, dirty }
  } catch (err) {
    return { ok: false, reason: `git_inspection_failed:${err?.message || err}` }
  }
}

/**
 * Loads Evolution-promoted capabilities (fail-closed to baseline) for headless Runner execution.
 */
export async function loadHeadlessCapabilities({
  evolutionDataDir = process.env.EVOLUTION_READONLY_DATA_DIR || process.env.EVOLUTION_DATA_DIR || '',
  tenantId = 'default',
  baselineReconPolicy = {
    version: '1.0.0',
    requireCallersAndTestsRead: true,
    requireDiffScopeAudit: true,
  },
} = {}) {
  const recon = await loadActiveCapability({
    evolutionDataDir,
    capabilityType: DEFAULT_RECON_CAPABILITY_TYPE,
    capabilityId: DEFAULT_RECON_CAPABILITY_ID,
    target: DEFAULT_RECON_TARGET,
    tenantId,
    baselineVersion: baselineReconPolicy.version || '1.0.0',
    baselinePolicy: baselineReconPolicy,
  })
  return {
    recon,
    receipts: [recon.receipt],
  }
}

/**
 * Deterministic Fresh-Context Independent Review Gate.
 * Prevents stale PASS reuse, self-review mutation, or missing plain-language summary.
 */
export function validateIndependentReviewGate({
  report = null,
  sourceCommit = '',
  sourceTree = '',
  baseCommit = '',
  workingTreeMutated = false,
} = {}) {
  const blockers = []
  if (!report || typeof report !== 'object') {
    return { passed: false, status: 'blocked', blockers: ['missing_review_report'], receipt: null }
  }
  if (workingTreeMutated === true || report.sourceMutated === true) {
    blockers.push('review_mutated_source_tree')
  }
  if (report.independentContext !== true) {
    blockers.push('fresh_context_independence_required')
  }
  if (!SHA_RE.test(sourceCommit) || report.sourceCommit !== sourceCommit) {
    blockers.push('source_commit_mismatch')
  }
  if (!SHA_RE.test(sourceTree) || report.sourceTree !== sourceTree) {
    blockers.push('source_tree_mismatch')
  }
  if (baseCommit && report.baseCommit && report.baseCommit !== baseCommit) {
    blockers.push('base_commit_mismatch')
  }
  const findings = Array.isArray(report.findings) ? report.findings : []
  const openHigh = findings.filter(f =>
    ['P0', 'P1', 'critical', 'high'].includes(String(f?.severity || '')) &&
    String(f?.disposition || 'open') === 'open'
  )
  if (openHigh.length > 0) {
    blockers.push(`open_high_severity_findings:${openHigh.length}`)
  }
  if (report.verdict !== 'PASS') {
    blockers.push(`review_verdict_${String(report.verdict || 'unknown').toLowerCase()}`)
  }
  const plainSummary = String(report.plainSummary || '').trim()
  if (plainSummary.length < 8) {
    blockers.push('plain_summary_required_for_approval')
  }

  const passed = blockers.length === 0
  const digest = createHash('sha256')
    .update(JSON.stringify({ sourceCommit, sourceTree, baseCommit, passed, blockers, plainSummary }))
    .digest('hex')

  return {
    passed,
    status: passed ? 'satisfied' : 'blocked',
    blockers,
    receipt: {
      schema: 'headless-independent-review/v1',
      status: passed ? 'satisfied' : 'blocked',
      reviewerId: String(report.reviewerId || 'independent-reviewer'),
      sourceCommit,
      sourceTree,
      baseCommit,
      sourceMutated: Boolean(workingTreeMutated || report.sourceMutated),
      plainSummary,
      openHighFindings: openHigh.length,
      receiptSha256: `sha256:${digest}`,
      verifiedAt: new Date().toISOString(),
    },
  }
}

/**
 * Emits structured headless execution / review / experience evidence to Server & Evolution (non-blocking).
 */
export async function emitHeadlessEvidence({
  eventType = 'headless_harness_completed',
  taskId = '',
  repositoryId = '',
  tenantId = 'default',
  sourceCommit = '',
  loadedCapabilities = [],
  reviewGate = null,
  summary = '',
  outcome = 'succeeded',
  env = process.env,
  fetchImpl = globalThis.fetch,
} = {}) {
  const event = {
    schema_version: '1.0',
    source: 'capital-agent-skills-headless',
    event_type: eventType,
    tenant_id: tenantId,
    task_id: taskId,
    repository_id: repositoryId,
    commit_sha: sourceCommit,
    outcome,
    summary,
    loaded_capabilities: loadedCapabilities,
    independent_review: reviewGate?.receipt || null,
    timestamp: new Date().toISOString(),
  }
  const sinkResult = await pushTrajectoryEventsRemote([event], { env, fetchImpl })
  return { event, sinkResult }
}
