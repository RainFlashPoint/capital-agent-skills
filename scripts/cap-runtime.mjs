#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { readFile, realpath, stat, lstat, readdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { inspectContextFingerprint } from './cap-context-fingerprint.mjs'
import { inspectSessionRoot } from './cap-session-root.mjs'
import { inspectPreexistingDirtyOverlap, plannedModifyPatterns } from './cap-worktree-baseline.mjs'
import { inspectSemanticContext } from './cap-context-gate.mjs'
import { inspectHistoryRules } from './cap-history-rules.mjs'
import { sanitizeRepositoryUrl } from './client-delivery.mjs'

const validStages = new Set(['', 'understand', 'define', 'plan', 'implement', 'test', 'review', 'release'])
const MAX_RETIREMENT_SCAN = 1000
const MAX_RECOVERY_BYTES = 256 * 1024

function git(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
}

async function exists(path) {
  try { return (await stat(path)).isFile() } catch { return false }
}

function field(markdown = '', name = '') {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const bullet = [...String(markdown).matchAll(new RegExp(`^- ${escaped}:[ \\t]*(.*)$`, 'gmi'))]
    .map(match => match[1].trim())
  const plain = [...String(markdown).matchAll(new RegExp(`^${escaped}:[ \\t]*(.*)$`, 'gmi'))]
    .map(match => match[1].replace(/\s+#.*$/, '').trim())
  return [...bullet, ...plain][0] || ''
}

function fieldCount(markdown = '', name = '') {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const bullet = [...String(markdown).matchAll(new RegExp(`^- ${escaped}:[ \\t]*(.*)$`, 'gmi'))].length
  const plain = [...String(markdown).matchAll(new RegExp(`^${escaped}:[ \\t]*(.*)$`, 'gmi'))].length
  return bullet + plain
}

async function canonicalRepo(candidate = '.') {
  const root = git(resolve(candidate), ['rev-parse', '--show-toplevel'])
  return realpath(root)
}

async function canonicalComparable(path, base = '') {
  const absolute = isAbsolute(path) ? path : resolve(base || '.', path)
  try { return await realpath(absolute) } catch { return resolve(absolute) }
}

function fail(scope, code, detail) {
  const error = new Error(detail)
  error.scope = scope
  error.code = code
  throw error
}

export async function inspectBoundary(repoCandidate = '.', { environment = process.env } = {}) {
  const repo = await canonicalRepo(repoCandidate)
  const session = await inspectSessionRoot({ repoRoot: repo, environment, capture: false, requireExisting: true })
  if (session.blocked) fail('cap-guard', session.code || 'session_root_mismatch', `本会话锁定仓库，拒绝切换；${session.reason || '会话仓库边界不一致'}`)
  const state = await readFile(join(repo, '.cap', 'STATE.md'), 'utf8').catch(() => '')
  if (!state) return { ok: true, repo, state: false, branch: git(repo, ['branch', '--show-current']) }
  const branch = git(repo, ['branch', '--show-current'])
  const recordedBranch = field(state, 'branch')
  const recordedWorktree = field(state, 'worktree')
  if (recordedBranch && !recordedBranch.startsWith('<') && recordedBranch !== branch) {
    fail('cap-guard', 'branch_mismatch', `STATE 分支=${recordedBranch}，当前分支=${branch}`)
  }
  if (recordedWorktree && recordedWorktree !== '(none)' && !recordedWorktree.startsWith('<')) {
    const expected = await canonicalComparable(recordedWorktree, repo)
    const differs = process.platform === 'win32' ? expected.toLowerCase() !== repo.toLowerCase() : expected !== repo
    if (differs) fail('cap-guard', 'worktree_mismatch', `STATE worktree=${expected}，当前=${repo}`)
  }
  return { ok: true, repo, state: true, branch, stage: field(state, 'stage'), status: field(state, 'status') }
}

function section(markdown, heading) {
  const lines = String(markdown).split('\n')
  const start = lines.findIndex(line => line === heading)
  if (start < 0) return null
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith('## ')) { end = index; break }
  }
  return lines.slice(start + 1, end).join('\n')
}

function sectionCount(markdown, heading) {
  return String(markdown).split('\n').filter(line => line === heading).length
}

function hasPath(sectionText = '') {
  return /^- `[^`]+`/m.test(sectionText)
}

export async function inspectTaskContext(repoCandidate = '.', { stage = '', intent = '', checkSemantic = true, environment = process.env } = {}) {
  if (!validStages.has(stage)) fail('cap-context', 'unknown_stage', `未知阶段：${stage}`)
  const boundary = await inspectBoundary(repoCandidate, { environment })
  const repo = boundary.repo
  const contextPath = join(repo, '.cap', 'task-context.md')
  if (!await exists(contextPath)) fail('cap-context', 'task_context_missing', '缺少 .cap/task-context.md')
  const context = (await readFile(contextPath, 'utf8')).replace(/\r\n/g, '\n')
  const blockers = []
  const add = (code, detail) => blockers.push({ code, detail })
  const headings = ['## Entry points', '## Call chain and data flow', '## Similar implementations', '## History usage', '## Tests and environment', '## Evidence sources', '## External operation boundary', '## Impact surface', '## Profile drift']
  for (const heading of headings) {
    const count = sectionCount(context, heading)
    if (count === 0) add('required_section_missing', `缺少必填段：${heading}`)
    else if (count > 1) add('required_section_duplicate', `必填段必须唯一：${heading}`)
  }
  const recorded = {
    intent: field(context, 'intent'), branch: field(context, 'branch'), head: field(context, 'head'),
    index: field(context, 'index-fingerprint'), worktree: field(context, 'worktree-fingerprint'), untracked: field(context, 'untracked-fingerprint'),
  }
  for (const [name, value] of Object.entries(recorded)) if (!value) add(`${name}_missing`, `task-context 缺少 ${name}`)
  for (const name of ['intent', 'branch', 'head', 'index-fingerprint', 'worktree-fingerprint', 'untracked-fingerprint', 'profile-used-as']) {
    if (fieldCount(context, name) > 1) add('critical_field_duplicate', `task-context 关键字段必须唯一：${name}`)
  }
  if (field(context, 'profile-used-as') !== 'index-only') add('profile_not_index_only', 'PROFILE 必须标记为 index-only')
  const branch = git(repo, ['branch', '--show-current'])
  let head = ''
  try { head = git(repo, ['rev-parse', '--verify', 'HEAD']) } catch { head = 'working-tree' }
  if (recorded.branch && recorded.branch !== branch) add('branch_changed', `分支已变化：记录=${recorded.branch}，当前=${branch}`)
  if (recorded.head && recorded.head !== head) add('head_changed', `HEAD 已变化：记录=${recorded.head}，当前=${head}`)
  const fingerprints = await inspectContextFingerprint(repo)
  if (recorded.index && recorded.index !== fingerprints.index) add('index_fingerprint_changed', 'index fingerprint 已变化；暂存区与调查时不一致')
  if (recorded.worktree && recorded.worktree !== fingerprints.worktree) add('worktree_fingerprint_changed', 'worktree fingerprint 已变化；未暂存改动与调查时不一致')
  if (recorded.untracked && recorded.untracked !== fingerprints.untracked) add('untracked_fingerprint_changed', 'untracked fingerprint 已变化；未跟踪文件与调查时不一致')
  if (intent && recorded.intent !== intent) add('intent_changed', `记录=${recorded.intent}`)
  for (const heading of ['## Entry points', '## Tests and environment', '## Evidence sources']) {
    if (!hasPath(section(context, heading))) add('path_evidence_missing', `${heading} 没有真实路径（没有测试或配置路径 / 代码证据）`)
  }
  const history = section(context, '## History usage')
  const historyCandidates = field(history, 'candidates')
  const historyOutcome = field(history, 'outcome')
  const historyReason = field(history, 'reason')
  const historyPlan = field(history, 'plan-impact')
  const historyVerify = field(history, 'verification-impact')
  for (const [key, value] of Object.entries({ candidates: historyCandidates, outcome: historyOutcome, reason: historyReason, 'plan-impact': historyPlan, 'verification-impact': historyVerify })) if (!value) add('history_usage_incomplete', `History usage 缺少 ${key}`)
  if (!['direct_adopted', 'modified_adopted', 'not_used', 'rejected'].includes(historyOutcome)) {
    add('history_usage_outcome_invalid', `History usage outcome 非法：${historyOutcome}`)
  }
  if (historyCandidates === 'none' && historyOutcome !== 'not_used') {
    add('history_usage_without_candidate', 'History usage candidates=none 时 outcome 必须为 not_used')
  }
  const state = await readFile(join(repo, '.cap', 'STATE.md'), 'utf8').catch(() => '')
  const taskId = field(state, 'task-id')
  let remote = ''
  try { remote = sanitizeRepositoryUrl(git(repo, ['remote', 'get-url', 'origin'])) } catch {}
  const historyRules = inspectHistoryRules(context, { repo: remote || repo, taskId })
  blockers.push(...historyRules.errors)
  for (const key of ['environment', 'authorization', 'minimum-impact', 'recovery', 'invalidates-on']) {
    if (!field(section(context, '## External operation boundary') || '', key)) add('external_boundary_incomplete', `External operation boundary 缺少 ${key}`)
  }
  const externalBoundary = section(context, '## External operation boundary') || ''
  for (const key of ['environment', 'authorization', 'minimum-impact', 'recovery', 'invalidates-on']) {
    if (fieldCount(externalBoundary, key) > 1) add('external_boundary_field_duplicate', `External operation boundary 字段必须唯一：${key}`)
  }
  const externalEnvironment = field(externalBoundary, 'environment')
  const localOnly = /^(?:local(?:[ -]?only)?|none|not-applicable|仅本地)$/i.test(externalEnvironment)
  if (!localOnly) {
    const truthCount = sectionCount(context, '## Current truth and decisions')
    const truth = section(context, '## Current truth and decisions')
    if (truthCount === 0 || truth === null) add('current_truth_missing', '存在外部动作时缺少 Current truth and decisions')
    else if (truthCount > 1) add('current_truth_duplicate', 'Current truth and decisions 必须唯一')
    else {
      const truthFields = ['observed-at', 'sources', 'user-decisions', 'external-state', 'conflicts', 'invalidates-on']
      const values = Object.fromEntries(truthFields.map(key => [key, field(truth, key)]))
      for (const key of truthFields) if (fieldCount(truth, key) > 1) add('current_truth_field_duplicate', `Current truth and decisions 字段必须唯一：${key}`)
      for (const [key, value] of Object.entries(values)) if (!value) add('current_truth_incomplete', `Current truth and decisions 缺少 ${key}`)
      if (values['observed-at'] && Number.isNaN(Date.parse(values['observed-at']))) add('current_truth_observed_at_invalid', 'Current truth and decisions observed-at 必须是 ISO-8601 时间')
      if (values.conflicts && !/^(?:none|resolved:|unresolved:)/i.test(values.conflicts)) add('current_truth_conflict_status_invalid', 'conflicts 必须是 none、resolved:<摘要> 或 unresolved:<摘要>')
      if (/^unresolved:/i.test(values.conflicts)) add('current_truth_conflict_unresolved', values.conflicts)
    }
  }
  if (!/^- (?:modify|create|delete|inspect-only|out-of-scope): `[^`]+`/m.test(section(context, '## Impact surface'))) {
    add('impact_surface_missing', 'Impact surface 没有带路径的范围证据')
  }
  let validScope = true
  try {
    const patterns = plannedModifyPatterns(context)
    if (stage === 'implement' && !patterns.length) { validScope = false; add('task_context_modify_pattern_missing', '编码阶段需要明确的 modify/create/delete 路径') }
  } catch (error) { validScope = false; add(error.message, 'Impact surface 修改路径格式无效') }
  if (taskId && validScope) {
    try {
    const dirtyOwnership = await inspectPreexistingDirtyOverlap(repo, taskId, context)
    if (stage === 'implement' && dirtyOwnership.ownershipVerified === false) {
      const missing = dirtyOwnership.ownershipStatus === 'missing'
      add(missing ? 'task_baseline_missing' : 'task_baseline_ownership_unverified', missing
        ? '当前 Task 缺少可信 baseline；先核对 canonical Task base 与真实改动归属'
        : '旧 Task 的原始 dirty-path ownership 无可信快照；先补真实 ownership 证据或在干净、独立的 Task/worktree 重新建立基线')
    }
    if (dirtyOwnership.overlap?.length) {
      add('preexisting_dirty_overlap', `计划修改路径与本 Task 开始前未归属改动重叠：${dirtyOwnership.overlap.join(', ')}；核实已有授权并记录精确归属，或续接原任务/使用干净 worktree`)
    }
    } catch (error) { add(error.message, '任务前脏区归属记录无效') }
  }
  const contextGate = checkSemantic ? await inspectSemanticContext(repo, { stage, environment }) : null
  if (contextGate && !contextGate.passed) add(contextGate.reason, JSON.stringify(contextGate))
  if (blockers.length) {
    const error = new Error(blockers.map(item => `${item.code}: ${item.detail}`).join('\n'))
    Object.assign(error, { scope: 'cap-context', code: blockers[0].code, blockers, contextGate, historyRules })
    throw error
  }
  return { ok: true, repo, stage, intent: recorded.intent, fingerprints, contextGate, historyRules }
}

export async function prepareNext(capCandidate = '.cap') {
  const capRoot = resolve(capCandidate)
  const retirements = []
  const invalidRoots = []
  let truncated = false
  for (const rootName of ['history', 'archive']) {
    const root = join(capRoot, rootName)
    let entries
    try {
      const rootInfo = await lstat(root)
      if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) { invalidRoots.push(rootName); continue }
      entries = await readdir(root, { withFileTypes: true })
    } catch (error) { if (error?.code !== 'ENOENT') invalidRoots.push(rootName); continue }
    for (let index = 0; index < entries.length; index += 1) {
      if (index >= MAX_RETIREMENT_SCAN) { truncated = true; break }
      const entry = entries[index]
      if (entry.isSymbolicLink()) { invalidRoots.push(`${rootName}/${entry.name}`); continue }
      if (!entry.isDirectory()) continue
      const transactionPath = join(root, entry.name, 'retirement.json')
      try {
        const info = await lstat(transactionPath)
        if (info.isSymbolicLink() || !info.isFile() || info.size <= 0 || info.size > MAX_RECOVERY_BYTES) {
          retirements.push(entry.name)
          continue
        }
        const transaction = JSON.parse(await readFile(transactionPath, 'utf8'))
        if (transaction?.phase !== 'complete') retirements.push(entry.name)
      } catch (error) {
        if (error?.code !== 'ENOENT') retirements.push(entry.name)
      }
    }
  }
  if (retirements.length || truncated || invalidRoots.length) {
    return { exitCode: 3, result: { ready: false, reason: 'retirement_recovery_required', retirements: [...new Set(retirements)].sort(), invalidRoots: [...new Set(invalidRoots)].sort(), truncated, nextAction: 'resume or repair the incomplete Retire transaction before starting a new Task' } }
  }
  const statePath = join(capRoot, 'STATE.md')
  if (!await exists(statePath)) return { exitCode: 0, result: { ready: true, reason: 'no_active_task' } }
  const state = await readFile(statePath, 'utf8')
  const taskId = field(state, 'task-id')
  const stage = field(state, 'stage').replace(/^cap-/, '').toLowerCase()
  const historyPath = taskId ? join(capRoot, 'history', taskId) : ''
  const historyExists = historyPath ? await stat(historyPath).then(item => item.isDirectory()).catch(() => false) : false
  const result = { ready: false, taskId, stage, historyPath: historyExists ? historyPath : '' }
  if (stage === 'done') {
    return { exitCode: 3, result: { ...result, reason: 'retirement_required', nextAction: 'run strict retire after confirming the matching local/server Gate and delivery commit' } }
  }
  return { exitCode: 3, result: { ...result, reason: 'active_task_exists', nextAction: 'resume current task or use another branch/worktree' } }
}

function parseOptions(argv) {
  const result = { target: argv[1] || '.', stage: '', intent: '', json: argv.includes('--json'), apply: argv.includes('--apply') }
  for (let index = 2; index < argv.length; index += 1) {
    if (argv[index] === '--stage') result.stage = argv[++index] || ''
    else if (argv[index] === '--intent') result.intent = argv[++index] || ''
  }
  return result
}

async function main(argv = process.argv.slice(2)) {
  const command = argv[0] || ''
  const options = parseOptions(argv)
  if (command === 'guard') {
    const result = await inspectBoundary(options.target)
    process.stdout.write(options.json ? `${JSON.stringify(result)}\n` : `cap-guard: PASS — ${result.repo}\n`)
    return 0
  }
  if (command === 'context') {
    const result = await inspectTaskContext(options.target, options)
    process.stdout.write(options.json ? `${JSON.stringify(result)}\n` : `cap-context: PASS — intent/branch/HEAD/index/worktree/untracked/代码证据均新鲜${options.stage ? `，允许进入 ${options.stage}` : ''}\n`)
    return 0
  }
  if (command === 'prepare-next') {
    const prepared = await prepareNext(options.target)
    process.stdout.write(`${JSON.stringify(prepared.result)}\n`)
    return prepared.exitCode
  }
  if (command === 'cleanup') {
    const boundary = await inspectBoundary(options.target)
    const { applyContextGarbage, planContextGarbage } = await import('./cap-context-gc.mjs')
    const result = options.apply
      ? await applyContextGarbage(boundary.repo)
      : await planContextGarbage(boundary.repo)
    process.stdout.write(`${options.json ? JSON.stringify(result) : JSON.stringify(result, null, 2)}\n`)
    return 0
  }
  fail('cap-runtime', 'unknown_command', '用法：node scripts/cap-runtime.mjs <guard|context|prepare-next|cleanup> <path> [--stage ...] [--intent ...] [--apply]')
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().then(code => { process.exitCode = code }).catch(error => {
    process.stderr.write(process.argv.includes('--json') ? `${JSON.stringify({ ok: false, code: error.code || 'runtime_error', blockers: error.blockers || [{ code: error.code, detail: error.message }] })}\n` : `${error.scope || 'cap-runtime'}: BLOCKED — ${error.code || 'runtime_error'}: ${error.message}\n`)
    process.exitCode = 1
  })
}
