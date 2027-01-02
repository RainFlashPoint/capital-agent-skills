#!/usr/bin/env node
/**
 * Capital Agent Local Session Harvester (Open-Source, Zero Hardcoded Enterprise Domains)
 *
 * Incrementally scans local AI coding sessions (Codex CLI & Claude Code), enforces:
 *   1) Dynamic tenant Git-remote whitelist fetched from GET /api/experience/harvester/config
 *      (non-Git directories, personal repos, and non-whitelisted hosts are skipped locally)
 *   2) Engineering-only signal filter (requires code/error/fix substance; skips chatter)
 *   3) Local secret/PII redaction before sending compact excerpts to
 *      POST /api/experience/harvester/distill-and-record (server runs configured LLM failover)
 *
 * Usage:
 *   node scripts/cap-session-harvester.mjs --once
 *   node scripts/cap-session-harvester.mjs --watch --interval 300000
 *   node scripts/cap-session-harvester.mjs --install-daemon
 *   node scripts/cap-session-harvester.mjs --uninstall-daemon
 *   node scripts/cap-session-harvester.mjs --status
 */

import { createHash } from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, hostname, platform } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readClientConfig } from './client-delivery.mjs'
import {
  CONTENT_ELIGIBILITY_VERSION,
  HARVESTER_V2_VERSION,
  MAX_OUTBOX_BACKPRESSURE,
  aggregateEventsIncremental,
  aggregateEventsIntoEpisodes,
  appendOutboxEpisode,
  assessOutboxItemEligibility,
  assessRedactionRisk,
  compactOutboxWithReceipts,
  computeFileIdentity,
  computeOutboxScopeKey,
  countUnconfirmedOutbox,
  isUserTurnEvent,
  loadPendingOutboxEpisodes,
  loadV2State,
  parseEventTsMs,
  partitionEventsBySessionAuthz,
  readSessionHeaderMetaOnly,
  recordSessionAuthzRange,
  resolveEpisodeRepositories,
  sanitizeEpisodePayload,
  saveV2StateAtomic,
  scoreAndFormatEpisode,
  segmentEpisodeByTopic,
  streamParseSessionDelta,
} from './harvester-stream-v2.mjs'

const PUBLIC_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'gitee.com', 'bitbucket.org'])
const ENGINEERING_SIGNAL_RE = /(?:\.(?:java|kt|scala|go|py|ts|tsx|js|mjs|cjs|rs|cpp|sql|xml|ya?ml|sh)\b|Exception|Error:|Traceback|stack\s*trace|git\s+(?:diff|commit|status|log)|npm\s+test|mvn\s+|pytest|node\s+--test|根因|修复|报错|异常|堆栈|排查|避坑|回滚|接口|数据库|并发|事务|死循环|空指针|业务口径|状态机|幂等|对账|契约|上游|下游)/i
const MAX_LOG_BYTES = 1024 * 1024
const DAEMON_LABEL = 'com.capital-agent.session-harvester'
const LEGACY_DAEMON_LABEL = 'com.capital-agent.offline-experience'

export function parseGitRemoteLocator(rawUrl = '') {
  const clean = String(rawUrl || '').trim()
  if (!clean) return null
  const ssh = clean.match(/^(?:ssh:\/\/)?(?:[^@]+@)?([a-zA-Z0-9.-]+)(?::\d+)?[:/]([^?#]+?)(?:\.git)?\/?$/)
  if (ssh && !/^https?:\/\//i.test(clean)) {
    const host = ssh[1].toLowerCase()
    const path = ssh[2].replace(/^\/+/, '').replace(/\.git$/i, '').toLowerCase()
    return { host, path, canonical: `https://${host}/${path}` }
  }
  try {
    const u = new URL(clean)
    const host = u.hostname.toLowerCase()
    const path = u.pathname.replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/, '').toLowerCase()
    if (!host || !path) return null
    return { host, path, canonical: `https://${host}/${path}` }
  } catch {
    return null
  }
}

export function isRepoAllowed(repoUrl = '', whitelist = {}) {
  const loc = parseGitRemoteLocator(repoUrl)
  if (!loc) return { allowed: false, reason: 'invalid_repo_url', locator: null }
  const hosts = new Set((Array.isArray(whitelist?.allowed_hosts) ? whitelist.allowed_hosts : []).map(h => String(h || '').toLowerCase()))
  const exact = new Set((Array.isArray(whitelist?.allowed_repo_paths) ? whitelist.allowed_repo_paths : []).map(p => String(p || '').toLowerCase()))
  const fullKey = `${loc.host}/${loc.path}`
  if (exact.has(fullKey)) return { allowed: true, reason: 'exact_repo_match', locator: loc }
  if (!PUBLIC_GIT_HOSTS.has(loc.host) && hosts.has(loc.host)) {
    return { allowed: true, reason: 'enterprise_host_match', locator: loc }
  }
  return { allowed: false, reason: 'repo_not_in_whitelist', locator: loc }
}

export function redactLocalText(input = '') {
  return String(input || '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, '$1 [REDACTED_TOKEN]')
    .replace(/\b(PRIVATE-TOKEN|x-user-key|api[_-]?key|token|secret|password|passwd)\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}["']?/gi, '$1=[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[opsu]_[A-Za-z0-9]{20,}|glpat-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|car_[A-Za-z0-9_-]{16,}|runner_[A-Za-z0-9_-]{20,})\b/g, '[REDACTED_SECRET]')
    .replace(/\b1[3-9]\d{9}\b/g, '[REDACTED_PHONE]')
    .replace(/\b\d{17}[\dXx]\b/g, '[REDACTED_ID]')
}

function isBareProtectedMacDir(cwd = '', homeDir = homedir()) {
  const clean = String(cwd || '').trim().replace(/[\\/]+$/, '')
  if (!clean) return true
  const norm = p => (platform() === 'win32' ? resolve(p).toLowerCase() : resolve(p))
  const bareDirs = new Set([
    homeDir,
    join(homeDir, 'Desktop'),
    join(homeDir, 'Documents'),
    join(homeDir, 'Downloads'),
    '/tmp',
    '/private/tmp',
  ].map(norm))
  return bareDirs.has(norm(clean))
}

function inspectGitRepo(cwd, cache) {
  const key = String(cwd || '').trim()
  if (!key) return null
  if (cache.has(key)) return cache.get(key)
  if (!existsSync(key)) {
    cache.set(key, null)
    return null
  }
  try {
    const gitOpts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true }
    const top = execFileSync('git', ['-C', key, 'rev-parse', '--show-toplevel'], gitOpts).trim()
    const origin = execFileSync('git', ['-C', top, 'remote', 'get-url', 'origin'], gitOpts).trim()
    const head = execFileSync('git', ['-C', top, 'rev-parse', 'HEAD'], gitOpts).trim()
    const branch = execFileSync('git', ['-C', top, 'rev-parse', '--abbrev-ref', 'HEAD'], gitOpts).trim()
    const info = { top, origin, head, branch }
    cache.set(key, info)
    return info
  } catch {
    cache.set(key, null)
    return null
  }
}

function escapeRegExp(s = '') {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function matchBestWhitelistedSubrepo(candidates = [], excerpt = '') {
  if (!Array.isArray(candidates) || candidates.length === 0 || !excerpt) return null
  const text = String(excerpt || '')
  let best = null
  let bestScore = 0
  for (const item of candidates) {
    const tokens = [...new Set([
      String(item?.dirName || '').trim(),
      String(item?.repoSlug || '').trim(),
    ].filter(t => t.length >= 2))]
    let score = 0
    for (const tok of tokens) {
      const esc = escapeRegExp(tok)
      const pathHits = (text.match(new RegExp(`(?:^|[^A-Za-z0-9_-])${esc}[\\\\/]`, 'gi')) || []).length
      const wordHits = (text.match(new RegExp(`(?:^|[^A-Za-z0-9_-])${esc}(?:$|[^A-Za-z0-9_-])`, 'gi')) || []).length
      score += pathHits * 3 + wordHits
    }
    if (score > bestScore) {
      bestScore = score
      best = item
    }
  }
  return bestScore > 0 ? best : null
}

export function matchWhitelistRepoFromExcerpt(excerpt = '', whitelist = {}) {
  const text = String(excerpt || '')
  const allowedPaths = Array.isArray(whitelist?.allowed_repo_paths) ? whitelist.allowed_repo_paths : []
  if (!text || allowedPaths.length === 0) return null
  const GENERIC_SLUGS = new Set(['test', 'tests', 'demo', 'docs', 'main', 'master', 'core', 'common', 'utils', 'tools', 'admin', 'server', 'client', 'mobile', 'android', 'ios'])
  let best = null
  let bestScore = 0
  for (const rawPath of allowedPaths) {
    const clean = String(rawPath || '').trim().toLowerCase()
    const slashIdx = clean.indexOf('/')
    if (slashIdx <= 0) continue
    const host = clean.slice(0, slashIdx)
    const repoPath = clean.slice(slashIdx + 1)
    const repoSlug = repoPath.split('/').pop() || ''
    if (!repoSlug || repoSlug.length < 3 || GENERIC_SLUGS.has(repoSlug)) continue
    let score = 0
    if (repoPath.includes('/') && text.toLowerCase().includes(repoPath)) score += 8
    const esc = escapeRegExp(repoSlug)
    const pathHits = (text.match(new RegExp(`(?:^|[^A-Za-z0-9_-])${esc}[\\\\/]|[\\\\/]${esc}(?:[\\\\/]|$|[^A-Za-z0-9_-])`, 'gi')) || []).length
    const wordHits = repoSlug.length >= 4
      ? (text.match(new RegExp(`(?:^|[^A-Za-z0-9_-])${esc}(?:$|[^A-Za-z0-9_-])`, 'gi')) || []).length
      : 0
    score += pathHits * 4 + wordHits
    if (score > bestScore) {
      bestScore = score
      best = { host, path: repoPath, canonical: `https://${host}/${repoPath}`, repoSlug }
    }
  }
  return bestScore >= 4 ? best : null
}

export function inspectWorkspaceSubrepos(workspaceDir, whitelist, gitCache, workspaceCache) {
  const key = String(workspaceDir || '').trim()
  if (!key) return { subrepos: [], childGitCount: 0, isMultiRepoParent: false }
  const cacheKey = `ws::${key}`
  if (workspaceCache.has(cacheKey)) return workspaceCache.get(cacheKey)
  const found = []
  let childGitCount = 0
  try {
    const entries = readdirSync(key, { withFileTypes: true })
    for (const ent of entries) {
      if (childGitCount >= 500) break
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue
      const childDir = join(key, ent.name)
      if (!existsSync(join(childDir, '.git'))) continue
      childGitCount += 1
      const info = inspectGitRepo(childDir, gitCache)
      if (!info?.origin) continue
      const check = isRepoAllowed(info.origin, whitelist)
      if (!check.allowed) continue
      found.push({
        dirName: ent.name,
        repoSlug: check.locator.path.split('/').pop() || ent.name,
        gitInfo: info,
        locator: check.locator,
      })
    }
  } catch {}
  const res = { subrepos: found, childGitCount, isMultiRepoParent: childGitCount >= 3 }
  workspaceCache.set(cacheKey, res)
  return res
}

function listWorkspaceWhitelistedRepos(workspaceDir, whitelist, gitCache, workspaceCache) {
  return inspectWorkspaceSubrepos(workspaceDir, whitelist, gitCache, workspaceCache).subrepos
}

function isMultiRepoParentDir(dirPath, workspaceCache) {
  const key = String(dirPath || '').trim()
  if (!key) return false
  const cacheKey = `mrp::${key}`
  if (workspaceCache.has(cacheKey)) return workspaceCache.get(cacheKey)
  let childGitCount = 0
  try {
    const entries = readdirSync(key, { withFileTypes: true })
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue
      if (existsSync(join(key, ent.name, '.git'))) {
        childGitCount += 1
        if (childGitCount >= 3) break
      }
    }
  } catch {}
  const res = childGitCount >= 3
  workspaceCache.set(cacheKey, res)
  return res
}

export function resolveLocalPathsToGitOrigins(paths = [], gitCache, workspaceCache, homeDir = homedir()) {
  const origins = []
  const seen = new Set()
  for (const rawPath of paths || []) {
    let probe = String(rawPath || '').trim()
    if (!probe) continue
    try {
      if (!existsSync(probe)) {
        probe = dirname(probe)
        if (!existsSync(probe)) continue
      } else if (!statSync(probe).isDirectory()) {
        probe = dirname(probe)
      }
    } catch {
      continue
    }
    if (isBareProtectedMacDir(probe, homeDir)) continue
    const info = inspectGitRepo(probe, gitCache)
    if (!info?.origin || !info?.top) continue
    // Never attribute a multi-repo parent workspace's accidental root .git as a touched/modified repo!
    if (isMultiRepoParentDir(info.top, workspaceCache)) continue
    if (seen.has(info.origin)) continue
    seen.add(info.origin)
    origins.push(info.origin)
  }
  return origins
}

function walkJsonlFiles(rootDir, { maxFiles = 250, maxDepth = 5, minMtimeMs = 0 } = {}) {
  const out = []
  if (!rootDir || !existsSync(rootDir)) return out
  const walk = (dir, depth) => {
    if (depth > maxDepth || out.length >= maxFiles) return
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    entries.sort((a, b) => b.name.localeCompare(a.name))
    for (const ent of entries) {
      if (out.length >= maxFiles) break
      if (ent.isSymbolicLink()) continue
      const full = join(dir, ent.name)
      if (ent.isDirectory()) {
        walk(full, depth + 1)
      } else if (ent.isFile() && (ent.name.endsWith('.jsonl') || ent.name.endsWith('.jsonl.zst'))) {
        try {
          const st = statSync(full)
          const minBytes = ent.name.endsWith('.jsonl.zst') ? 4 : 100
          if (st.size > minBytes && st.mtimeMs >= minMtimeMs) {
            out.push({ path: full, mtimeMs: st.mtimeMs, size: st.size, compressed: ent.name.endsWith('.jsonl.zst') })
          }
        } catch {}
      }
    }
  }
  walk(rootDir, 0)
  out.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return out
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter(item => item && typeof item === 'object' && ['text', 'output_text', 'input_text'].includes(item.type) && typeof item.text === 'string')
    .map(item => item.text.trim())
    .filter(Boolean)
    .join('\n')
}

const CODEX_NOISE_TURN_RE = /^(?:<(?:permissions|collaboration_mode|turn_aborted|app-context|environment_context|INSTRUCTIONS|system-reminder)\b|#\s*AGENTS\.md|The following is the Codex agent history added since your last approval assessment|\s*\{\s*"risk_level"\s*:)/i

export function parseCodexSessionJsonl(rawText = '') {
  let cwd = ''
  let commitSha = ''
  let repoUrl = ''
  let branch = ''
  let lastTimestamp = ''
  let isInternalSubagent = false
  const turns = []
  for (const line of String(rawText || '').split('\n')) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.timestamp) lastTimestamp = String(row.timestamp)
    const p = row?.payload
    if (!p || typeof p !== 'object') continue
    if (row.type === 'session_meta') {
      if (p.source && typeof p.source === 'object' && /guardian|approval/i.test(JSON.stringify(p.source))) {
        isInternalSubagent = true
        return { clientType: 'codex', cwd: '', commitSha: '', repoUrl: '', branch: '', occurredAt: lastTimestamp, isInternalSubagent, turns: [] }
      }
      if (p.cwd) cwd = String(p.cwd)
      if (p.git?.commit_hash) commitSha = String(p.git.commit_hash)
      if (p.git?.repository_url) repoUrl = String(p.git.repository_url)
      if (p.git?.branch) branch = String(p.git.branch)
      continue
    }
    if (row.type === 'turn_context' && p.cwd && !cwd) {
      cwd = String(p.cwd)
      continue
    }
    if (row.type === 'response_item' && p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      if (p.role === 'assistant' && p.channel && p.channel !== 'final') continue
      const text = extractTextFromContent(p.content)
      if (!text || CODEX_NOISE_TURN_RE.test(text)) continue
      const ts = row?.timestamp ? (Date.parse(row.timestamp) || 0) : 0
      turns.push({ role: p.role, text: text.slice(0, 2000), ts })
    }
  }
  return { clientType: 'codex', cwd, commitSha, repoUrl, branch, occurredAt: lastTimestamp, isInternalSubagent, turns }
}

export function parseClaudeSessionJsonl(rawText = '') {
  let cwd = ''
  let lastTimestamp = ''
  const turns = []
  for (const line of String(rawText || '').split('\n')) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (row?.cwd && !cwd) cwd = String(row.cwd)
    if (row?.timestamp) lastTimestamp = String(row.timestamp)
    const role = row?.type === 'user' || row?.message?.role === 'user'
      ? 'user'
      : row?.type === 'assistant' || row?.message?.role === 'assistant'
        ? 'assistant'
        : ''
    if (!role) continue
    const content = row?.message?.content ?? row?.content
    const text = extractTextFromContent(content)
    if (!text) continue
    const ts = row?.timestamp ? (Date.parse(row.timestamp) || 0) : 0
    turns.push({ role, text: text.slice(0, 2000), ts })
  }
  return { clientType: 'claude', cwd, commitSha: '', occurredAt: lastTimestamp, turns }
}

const ROOT_CAUSE_SCORE_RE = /(?:Exception|Error:|Traceback|根因|原因|修复|改为|解决|兜底|避坑|结论|定位到|排查|diff|patch|NullPointer|Timeout|deadlock|并发|事务|死循环|不兼容|返回码|状态码|约定|边界|契约|字段|配置)/gi
const BUSINESS_GUIDANCE_RE = /(?:不对|不是这样|不能这么|不能直接|注意|必须|禁止|不要|别动|别改|实际上|业务上|口径|规则|约束|边界|场景|上游|下游|财务|风控|对账|幂等|状态机|老数据|历史数据|兼容|灰度|需求|资金方|渠道|为什么|因为|原则|约定|兜底|不能按|要按|应该|只能|先确认)/gi
const ACTIVE_SESSION_DEBOUNCE_MS = 3 * 60_000
const SESSION_RESUBMIT_MIN_GROWTH_BYTES = 20_000
const SESSION_RESUBMIT_COOLDOWN_MS = 30 * 60_000
const QUEUED_ASYNC_RECHECK_MS = 10 * 60_000
const TERMINAL_PROCESSED_STATUSES = ['recorded', 'skipped_low_value', 'duplicate', 'already_processed']
const EXTRACTOR_VERSION = 6

export function splitSessionIntoSegments(turns = []) {
  if (!Array.isArray(turns) || turns.length < 2) return []
  if (turns.length <= 26) return [{ index: 0, turns }]
  const segments = []
  let current = []
  let prevTs = 0
  for (const turn of turns) {
    const ts = Number(turn?.ts || 0)
    const timeBreak = current.length >= 6 && prevTs > 0 && ts > 0 && (ts - prevTs) >= 30 * 60_000
    const sizeBreak = current.length >= 24 && turn?.role === 'user'
    if (timeBreak || sizeBreak) {
      segments.push({ index: segments.length, turns: current })
      current = []
    }
    current.push(turn)
    if (ts > 0) prevTs = ts
  }
  if (current.length >= 2) {
    segments.push({ index: segments.length, turns: current })
  }
  // Keep up to the latest 5 segments of a mega-session (most recent first for submission priority)
  return segments.slice(-5).reverse()
}

function scoreEngineeringTurn(turn) {
  const text = String(turn?.text || '')
  const rootHits = (text.match(ROOT_CAUSE_SCORE_RE) || []).length
  const bizHits = (text.match(BUSINESS_GUIDANCE_RE) || []).length
  const fileHits = (text.match(/[A-Za-z0-9_./-]+\.(?:java|kt|ts|tsx|js|mjs|py|go|sql|xml)/g) || []).length
  if (turn?.role === 'user') {
    // Prioritize human developer corrections, business boundaries, and domain guidance over raw code logs
    const base = bizHits * 5 + rootHits * 2.5 + Math.min(fileHits, 3) * 1.5
    const lengthBonus = text.length >= 40 ? 2 : 0
    return base * 2.2 + lengthBonus
  }
  return (rootHits * 3 + bizHits * 1.5 + Math.min(fileHits, 4) * 2) + (text.length >= 180 ? 1 : 0)
}

export function buildEngineeringExcerpt(turns = [], maxChars = 9000) {
  if (!Array.isArray(turns) || turns.length < 2) return null
  // Preserve opening problem (first 2), dedicated human business-guidance/correction turns,
  // top technical root-cause turns, and final wrap-up (last 4).
  let selected
  if (turns.length <= 14) {
    selected = turns
  } else {
    const keepIdx = new Set([0, 1, turns.length - 4, turns.length - 3, turns.length - 2, turns.length - 1])
    const userMiddle = []
    const assistantMiddle = []
    for (let i = 2; i < turns.length - 4; i += 1) {
      const entry = { idx: i, score: scoreEngineeringTurn(turns[i]) }
      if (turns[i]?.role === 'user') userMiddle.push(entry)
      else assistantMiddle.push(entry)
    }
    userMiddle.sort((a, b) => b.score - a.score || b.idx - a.idx)
    assistantMiddle.sort((a, b) => b.score - a.score || b.idx - a.idx)

    // 1) First reserve up to 6 highest-signal human developer guidance/correction turns (+ AI's immediate reply)
    for (const item of userMiddle.slice(0, 6)) {
      keepIdx.add(item.idx)
      if (item.idx + 1 < turns.length - 4 && turns[item.idx + 1]?.role === 'assistant') {
        keepIdx.add(item.idx + 1)
      }
    }
    // 2) Then include up to 4 highest-signal technical root-cause/fix AI turns (+ preceding human prompt)
    for (const item of assistantMiddle.slice(0, 4)) {
      keepIdx.add(item.idx)
      if (item.idx > 2 && turns[item.idx - 1]?.role === 'user') {
        keepIdx.add(item.idx - 1)
      }
    }
    const sortedIndices = [...keepIdx].sort((a, b) => a - b)
    selected = []
    let prev = -1
    for (const idx of sortedIndices) {
      if (prev >= 0 && idx - prev > 1) {
        selected.push({ role: 'assistant', text: '...（低信号探索步骤已略）...' })
      }
      selected.push(turns[idx])
      prev = idx
    }
  }
  const formatted = selected.map(t => `[${t.role === 'user' ? '研发原话 / 业务指引' : 'AI 排查与回应'}]\n${t.text}`).join('\n\n')
  const redacted = redactLocalText(formatted)
  if (redacted.length < 160) return null
  if (!ENGINEERING_SIGNAL_RE.test(redacted)) return null
  const fileMatches = [...new Set((redacted.match(/[A-Za-z0-9_./-]+\.(?:java|kt|ts|tsx|js|mjs|py|go|sql|xml)/g) || []).slice(0, 15))]
  let trimmed = redacted
  if (redacted.length > maxChars) {
    // Reserve dedicated budget for highest-priority human corrections / business-boundary rules
    // so middle guidance turns are NEVER sliced off by naive head/tail truncation.
    const humanGuidanceTurns = turns
      .filter(t => t?.role === 'user' && String(t.text || '').trim().length >= 12)
      .map((t, idx) => ({ t, idx, score: scoreEngineeringTurn(t) }))
      .filter(x => x.score >= 10)
      .sort((a, b) => b.score - a.score || b.idx - a.idx)
      .slice(0, 4)
      .sort((a, b) => a.idx - b.idx)

    const guidanceBlock = humanGuidanceTurns.length > 0
      ? redactLocalText(
          `[核心人工纠偏与业务边界]\n${humanGuidanceTurns.map(x => `- ${String(x.t.text || '').trim()}`).join('\n')}`
        ).slice(0, Math.floor(maxChars * 0.34))
      : ''

    if (guidanceBlock) {
      const remaining = Math.max(400, maxChars - guidanceBlock.length - 20)
      const headBudget = Math.floor(remaining * 0.42)
      const tailBudget = Math.max(200, remaining - headBudget)
      trimmed = `${redacted.slice(0, headBudget)}\n...\n${guidanceBlock}\n...\n${redacted.slice(redacted.length - tailBudget)}`
    } else {
      trimmed = `${redacted.slice(0, Math.floor(maxChars * 0.55))}\n...\n${redacted.slice(redacted.length - Math.floor(maxChars * 0.44))}`
    }
  }
  return { excerpt: trimmed, changedFilesHint: fileMatches }
}

function loadState(stateFile) {
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'))
    if (parsed && typeof parsed === 'object') return parsed
  } catch {}
  return { files: {}, lastRunAt: '', lastSummary: null }
}

function saveState(stateFile, state) {
  mkdirSync(dirname(stateFile), { recursive: true })
  // Keep state compact (latest 1500 entries)
  const entries = Object.entries(state.files || {})
  if (entries.length > 1500) {
    entries.sort((a, b) => Number(b[1]?.mtimeMs || 0) - Number(a[1]?.mtimeMs || 0))
    state.files = Object.fromEntries(entries.slice(0, 1500))
  }
  writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8')
}

function cleanEnvValue(value = '') {
  return String(value || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim()
}

export async function dryRunHarvestFiles(filePaths = [], {
  whitelist = {},
  homeDir = homedir(),
  maxChars = 8500,
  sampleLimit = 10,
} = {}) {
  const gitCache = new Map()
  const workspaceCache = new Map()
  const results = []
  let peakRssMb = Math.round(process.memoryUsage().rss / 1048576)

  for (const filePath of Array.isArray(filePaths) ? filePaths : []) {
    const started = Date.now()
    const kind = String(filePath).includes('.claude') ? 'claude' : 'codex'
    const idInfo = computeFileIdentity(filePath)
    const delta = await streamParseSessionDelta({ filePath, kind, startOffset: 0 })
    peakRssMb = Math.max(peakRssMb, Math.round(process.memoryUsage().rss / 1048576))

    const rawEpisodes = aggregateEventsIntoEpisodes(delta.events, { initialCwd: delta.meta.cwd })
    const cwdGit = delta.meta.cwd && !isBareProtectedMacDir(delta.meta.cwd, homeDir)
      ? inspectGitRepo(delta.meta.cwd, gitCache)
      : null
    const subRepos = delta.meta.cwd && !isBareProtectedMacDir(delta.meta.cwd, homeDir)
      ? listWorkspaceWhitelistedRepos(delta.meta.cwd, whitelist, gitCache, workspaceCache)
      : []
    const subUrls = subRepos.map(s => s?.gitInfo?.origin).filter(Boolean)

    const acceptedEpisodes = []
    let skippedLowValue = 0
    let skippedOutsideWhitelist = 0
    const repoBreakdown = {}
    const humanCorrectionSamples = []

    for (const ep of rawEpisodes) {
      const epCwdChanged = Boolean(ep.cwd && delta.meta.cwd && ep.cwd !== delta.meta.cwd)
      const epCwdGit = ep.cwd && ep.cwd !== delta.meta.cwd && !isBareProtectedMacDir(ep.cwd, homeDir)
        ? inspectGitRepo(ep.cwd, gitCache)
        : (epCwdChanged ? null : cwdGit)
      const rawTextForRepo = ep.turns.map(t => t.text).join('\n').slice(0, 6000)
      const repoRes = resolveEpisodeRepositories({
        explicitRepoUrl: delta.meta.repoUrl,
        cwdRepoUrl: epCwdGit?.origin || '',
        cwdChangedFromSession: epCwdChanged,
        cwdSubrepoUrls: epCwdChanged ? [] : subUrls,
        excerptText: rawTextForRepo,
        whitelist,
        parseGitRemoteLocator,
        isRepoAllowed,
        matchWhitelistRepoFromExcerpt,
      })
      if (!repoRes.allowed) {
        skippedOutsideWhitelist += 1
        continue
      }
      const formatted = scoreAndFormatEpisode(ep, {
        maxChars,
        sourceRepo: repoRes.sourceRepository,
        relatedRepos: repoRes.relatedRepositories,
      })
      if (!formatted) {
        skippedLowValue += 1
        continue
      }
      acceptedEpisodes.push(formatted)
      repoBreakdown[formatted.sourceRepository] = (repoBreakdown[formatted.sourceRepository] || 0) + 1
      for (const hc of formatted.humanCorrections || []) {
        if (humanCorrectionSamples.length < sampleLimit) {
          humanCorrectionSamples.push({
            episodeId: formatted.episodeId,
            sourceRepository: formatted.sourceRepository,
            relatedRepositories: formatted.relatedRepositories,
            valueScore: formatted.valueScore,
            correction: hc.slice(0, 220),
          })
        }
      }
    }

    peakRssMb = Math.max(peakRssMb, Math.round(process.memoryUsage().rss / 1048576))
    results.push({
      filePath,
      fileSizeMb: Number((idInfo.size / 1048576).toFixed(2)),
      fileIdentity: idInfo.identity,
      elapsedMs: Date.now() - started,
      peakRssMb,
      meta: {
        sessionId: delta.meta.sessionId,
        cwd: delta.meta.cwd,
        repoUrl: delta.meta.repoUrl,
        branch: delta.meta.branch,
        isInternalSubagent: delta.meta.isInternalSubagent,
      },
      streamStats: delta.stats,
      rawEpisodesCount: rawEpisodes.length,
      acceptedEpisodesCount: acceptedEpisodes.length,
      skippedLowValue,
      skippedOutsideWhitelist,
      repoBreakdown,
      topEpisodes: acceptedEpisodes
        .sort((a, b) => b.valueScore - a.valueScore)
        .slice(0, 5)
        .map(e => ({
          episodeId: e.episodeId,
          valueScore: e.valueScore,
          scoreReasons: e.scoreReasons,
          turnCount: e.turnCount,
          sourceRepository: e.sourceRepository,
          relatedRepositories: e.relatedRepositories,
          jiraKeys: e.jiraKeys,
          changedFiles: e.changedFiles.slice(0, 6),
          humanCorrectionsCount: e.humanCorrections.length,
          businessConstraintsCount: e.businessConstraints.length,
          excerptPreview: e.excerpt.slice(0, 280),
        })),
      humanCorrectionSamples,
    })
  }
  return { ok: true, dryRun: true, peakRssMb, files: results }
}

export async function runHarvesterOnce({
  homeDir = homedir(),
  serverUrl = '',
  userKey = '',
  lookbackDays = 14,
  maxPerPass = 5,
  forceRescan = false,
  debounceActiveMs = ACTIVE_SESSION_DEBOUNCE_MS,
  onProgress = null,
  fetchImpl = fetch,
} = {}) {
  const emitProgress = async (payload) => {
    if (typeof onProgress !== 'function') return
    try { await onProgress(payload) } catch {}
  }
  const cfg = await readClientConfig(homeDir)
  const resolvedServer = cleanEnvValue(serverUrl || process.env.CAPITAL_AGENT_SERVER_URL || cfg.CAPITAL_AGENT_SERVER_URL).replace(/\/+$/, '')
  const resolvedKey = cleanEnvValue(userKey || process.env.CAPITAL_AGENT_USER_KEY || cfg.CAPITAL_AGENT_USER_KEY)
  const mode = cleanEnvValue(process.env.CAPITAL_AGENT_MODE || cfg.CAPITAL_AGENT_MODE).toLowerCase()
  if (mode === 'local' || !resolvedServer || !resolvedKey) {
    return { ok: false, skipped: true, reason: 'client_not_configured' }
  }
  const machineName = String(hostname() || 'unknown-host').trim()
  const machinePlatform = String(platform() || '').trim()

  const personalMemoryEnabled = process.env.CAP_HARVEST_PERSONAL_MEMORY !== '0'
  const teamExperienceEnabled = process.env.CAP_HARVEST_TEAM_UPLOAD !== '0'
  const bothTogglesDisabled = !personalMemoryEnabled && !teamExperienceEnabled
  const currentToggleSignature = `${personalMemoryEnabled ? 1 : 0}:${teamExperienceEnabled ? 1 : 0}`

  const stateFile = join(homeDir, '.capital-agent', 'harvester-state.json')
  const state = loadState(stateFile)
  // Scope v2 state & durable outbox per (serverUrl, userKey) so switching servers or accounts
  // can NEVER leak or cross-deliver queued episodes!
  const scopeKey = computeOutboxScopeKey(resolvedServer, resolvedKey)
  const v2StateFile = join(homeDir, '.capital-agent', `harvester-state-v2-${scopeKey}.json`)
  const outboxFile = join(homeDir, '.capital-agent', `harvester-outbox-${scopeKey}.jsonl`)
  const v2State = loadV2State(v2StateFile)
  if (!v2State.disabledFloors || typeof v2State.disabledFloors !== 'object') v2State.disabledFloors = {}
  if (!v2State.disabledFloorsByPath || typeof v2State.disabledFloorsByPath !== 'object') v2State.disabledFloorsByPath = {}
  if (!v2State.disabledSessions || typeof v2State.disabledSessions !== 'object') v2State.disabledSessions = {}
  if (!v2State.disabledZstIdentities || typeof v2State.disabledZstIdentities !== 'object') v2State.disabledZstIdentities = {}
  if (!v2State.episodeScopeAuthz || typeof v2State.episodeScopeAuthz !== 'object') v2State.episodeScopeAuthz = {}
  if (!v2State.sessionAuthzTimeline || typeof v2State.sessionAuthzTimeline !== 'object') v2State.sessionAuthzTimeline = {}
  const minMtimeMs = Date.now() - Math.max(1, lookbackDays) * 86_400_000

  const sources = [
    ...walkJsonlFiles(join(homeDir, '.codex', 'sessions'), { maxFiles: 6000, minMtimeMs }).map(f => ({ ...f, kind: 'codex' })),
    ...walkJsonlFiles(join(homeDir, '.codex', 'archived_sessions'), { maxFiles: 6000, minMtimeMs }).map(f => ({ ...f, kind: 'codex' })),
    ...walkJsonlFiles(join(homeDir, '.claude', 'projects'), { maxFiles: 1000, minMtimeMs }).map(f => ({ ...f, kind: 'claude' })),
  ].sort((a, b) => b.mtimeMs - a.mtimeMs)

  // CRITICAL (Blocker 3 & 4): When BOTH toggles are disabled, advance local physical AND logical
  // session-level no-retroactive floors BEFORE any network call (survives 503, forceRescan, short-file growth,
  // rename, and .jsonl -> .jsonl.zst compression/archival!). Zero conversation body text is stored.
  if (bothTogglesDisabled) {
    let skippedByToggle = 0
    for (const src of sources) {
      let idInfoOff
      try {
        idInfoOff = computeFileIdentity(src.path)
      } catch {
        continue
      }
      const isZstOff = String(src.path || '').toLowerCase().endsWith('.jsonl.zst')
      const prevOff = v2State.sessions[idInfoOff.identity] || null
      // Use bounded streaming batches all the way to EOF (handles >12,000 events without OOM!)
      // to extract exact sessionId, non-content meta, and maxEventTsMs (zero body text stored!).
      let headerMeta = prevOff?.meta || null
      let maxEventTsMs = 0
      try {
        let offOffset = 0
        let offGuard = 0
        while (offGuard < 200) {
          offGuard += 1
          const offDelta = await streamParseSessionDelta({
            filePath: src.path,
            kind: src.kind,
            startOffset: offOffset,
            existingMeta: headerMeta,
          })
          if (offDelta?.meta && (offDelta.meta.sessionId || offDelta.meta.cwd || offDelta.meta.repoUrl)) {
            headerMeta = offDelta.meta
          }
          for (const ev of (offDelta?.events || [])) {
            const ts = parseEventTsMs(ev)
            if (Number.isFinite(ts) && ts > maxEventTsMs) maxEventTsMs = ts
          }
          const advanced = Number(offDelta?.nextReadOffset || 0) > offOffset
          offOffset = Number(offDelta?.nextReadOffset || offOffset)
          if (offDelta?.eofReached || !offDelta?.stats?.batchPaused || !advanced) break
        }
      } catch {
        headerMeta = headerMeta || readSessionHeaderMetaOnly(src.path, src.kind)
      }
      const prevFloor = Math.max(
        Number(v2State.disabledFloors[idInfoOff.identity] || 0),
        Number(v2State.disabledFloorsByPath[src.path] || 0),
        Number(prevOff?.disabledFloorOffset || 0),
      )
      const nextFloor = Math.max(prevFloor, idInfoOff.size)
      v2State.disabledFloors[idInfoOff.identity] = nextFloor
      v2State.disabledFloorsByPath[src.path] = nextFloor
      if (isZstOff) {
        v2State.disabledZstIdentities[idInfoOff.identity] = true
      }
      const sid = String(headerMeta?.sessionId || '').trim()
      if (sid) {
        const prevSessFloor = v2State.disabledSessions[sid] || {}
        const boundaryMs = maxEventTsMs > 0
          ? Math.max(Number(prevSessFloor.disabledUntilMs || 0), maxEventTsMs)
          : Math.max(Number(prevSessFloor.disabledUntilMs || 0), Number(idInfoOff.mtimeMs || 0))
        v2State.disabledSessions[sid] = {
          disabledUntilMs: boundaryMs,
          disabledFileSize: Math.max(Number(prevSessFloor.disabledFileSize || 0), Number(idInfoOff.size || 0)),
          updatedAt: Date.now(),
        }
        recordSessionAuthzRange(v2State.sessionAuthzTimeline, sid, {
          untilEventTsMs: boundaryMs,
          personal: false,
          team: false,
        })
      }
      v2State.sessions[idInfoOff.identity] = {
        filePath: src.path,
        readOffset: Math.max(Number(prevOff?.readOffset || 0), nextFloor),
        disabledFloorOffset: nextFloor,
        lastToggleSignature: currentToggleSignature,
        size: idInfoOff.size,
        mtimeMs: idInfoOff.mtimeMs,
        meta: headerMeta,
        pendingEpisode: null,
        lastTurnTopicState: 'unknown',
        episodeHashes: Array.isArray(prevOff?.episodeHashes) ? prevOff.episodeHashes : [],
        version: HARVESTER_V2_VERSION,
        updatedAt: Date.now(),
      }
      skippedByToggle += 1
    }
    const pendingOff = countUnconfirmedOutbox(outboxFile, v2State.receipts, { serverUrl: resolvedServer, scopeKey })
    saveV2StateAtomic(v2StateFile, v2State)
    return {
      ok: true,
      harvesterVersion: HARVESTER_V2_VERSION,
      scanned: 0,
      episodesExtracted: 0,
      outboxPending: pendingOff,
      submitted: 0,
      recorded: 0,
      skippedByToggle: skippedByToggle + pendingOff,
    }
  }

  await emitProgress({ percent: 8, stage: 'fetching_whitelist', message: '客户端本机已接单，正在同步白名单...' })

  // 1) Fetch dynamic whitelist from server (zero hardcoded company domains in open-source client)
  const cfgRes = await fetchImpl(`${resolvedServer}/api/experience/harvester/config`, {
    headers: { 'x-user-key': resolvedKey, accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!cfgRes.ok) {
    return {
      ok: false,
      reason: `whitelist_fetch_http_${cfgRes.status}`,
      ...(cfgRes.status === 401 ? { hint: 'CAPITAL_AGENT_USER_KEY rejected (401). Re-run setup.sh to refresh login credentials.' } : {}),
    }
  }
  const cfgJson = await cfgRes.json()
  const whitelist = cfgJson?.data || {}
  const maxExcerptChars = Math.max(2000, Math.min(9500, Number(whitelist.max_excerpt_chars || 9000)))

  const totalSources = sources.length
  await emitProgress({
    percent: 15,
    stage: 'scanning',
    current: 0,
    total: totalSources,
    message: totalSources > 0 ? `发现近 ${lookbackDays} 天共 ${totalSources} 个本地会话，开始流式增量解析...` : `近 ${lookbackDays} 天暂无本地会话文件`,
  })

  const gitCache = new Map()
  const workspaceCache = new Map()
  const summary = {
    ok: true,
    harvesterVersion: HARVESTER_V2_VERSION,
    scanned: 0,
    episodesExtracted: 0,
    outboxPending: 0,
    backpressurePaused: false,
    submitted: 0,
    recorded: 0,
    queuedAsync: 0,
    skippedLowValue: 0,
    skippedOutsideWhitelist: 0,
    skippedNonDev: 0,
    skippedActive: 0,
    skippedUnchanged: 0,
    skippedZstdUnsupported: 0,
    parseErrors: 0,
    errors: 0,
    lastError: '',
    whitelistHosts: (whitelist.allowed_hosts || []).length,
    whitelistRepos: (whitelist.allowed_repo_paths || []).length,
  }

  let lastProgressPushAt = 0
  let processedSources = 0
  const computeScanPercent = () => {
    const fileRatio = totalSources > 0 ? processedSources / totalSources : 1
    const submitRatio = maxPerPass > 0 ? summary.submitted / maxPerPass : 0
    return Math.min(95, Math.max(15, Math.round(15 + Math.max(fileRatio * 0.5, submitRatio * 0.95) * 80)))
  }

  // ── Stage A: Stream ONLY new bytes since readOffset -> aggregate Episodes -> append to durable Outbox ──
  const sessionEpisodeHashesByPath = new Map()
  let currentOutboxCount = countUnconfirmedOutbox(outboxFile, v2State.receipts, { serverUrl: resolvedServer, scopeKey })
  for (const src of sources) {
    // Clean backpressure: if unconfirmed outbox already holds >= MAX_OUTBOX_BACKPRESSURE items,
    // pause scanning further files WITHOUT advancing their readOffset — zero silent drops!
    if (!forceRescan && currentOutboxCount >= MAX_OUTBOX_BACKPRESSURE) {
      summary.backpressurePaused = true
      break
    }

    processedSources += 1
    if (typeof onProgress === 'function' && (Date.now() - lastProgressPushAt) >= 1200) {
      lastProgressPushAt = Date.now()
      await emitProgress({
        percent: computeScanPercent(),
        stage: 'scanning',
        current: processedSources,
        total: totalSources,
        scanned: summary.scanned,
        submitted: summary.submitted,
        recorded: summary.recorded,
        skippedUnchanged: summary.skippedUnchanged,
        message: `正在流式扫描会话（${processedSources}/${totalSources}）...`,
      })
    }

    let idInfo
    try {
      idInfo = computeFileIdentity(src.path)
    } catch {
      continue
    }

    const isZstSrc = String(src.path || '').toLowerCase().endsWith('.jsonl.zst')
    // Locked disabled .jsonl.zst archive MUST NEVER be re-scanned even on forceRescan!
    if (isZstSrc && v2State.disabledZstIdentities?.[idInfo.identity] === true) {
      summary.skippedByToggle = (summary.skippedByToggle || 0) + 1
      continue
    }

    const sessionState = v2State.sessions[idInfo.identity] || null
    const disabledFloor = Math.max(
      Number(v2State.disabledFloors?.[idInfo.identity] || 0),
      Number(v2State.disabledFloorsByPath?.[src.path] || 0),
      Number(sessionState?.disabledFloorOffset || 0),
    )
    const rawStartOffset = forceRescan ? disabledFloor : Number(sessionState?.readOffset || 0)
    // Detect file truncation BEFORE checking unchanged skip, so truncated files ALWAYS recover from byte 0
    const wasTruncated = Boolean(!forceRescan && sessionState && rawStartOffset > idInfo.size)
    // NEVER cross below disabledFloor even on forceRescan!
    const effectiveDisabledFloor = (disabledFloor > idInfo.size) ? 0 : disabledFloor
    const startOffset = wasTruncated ? 0 : Math.max(rawStartOffset, effectiveDisabledFloor)

    // Skip unchanged files whose byte cursor is already at exact EOF (and not truncated)
    if (!forceRescan && !wasTruncated && startOffset >= idInfo.size && (sessionState?.version >= HARVESTER_V2_VERSION || effectiveDisabledFloor >= idInfo.size)) {
      summary.skippedUnchanged += 1
      continue
    }
    // Debounce actively written files so current turn finishes before slicing
    if (debounceActiveMs > 0 && (Date.now() - src.mtimeMs) < debounceActiveMs) {
      summary.skippedActive += 1
      continue
    }

    summary.scanned += 1
    let curOffset = startOffset
    let curMeta = wasTruncated ? null : (sessionState?.meta || null)
    if (startOffset > 0 && !curMeta?.cwd) {
      curMeta = readSessionHeaderMetaOnly(src.path, src.kind) || curMeta
    }
    // CRITICAL (Toggle boundary): If toggle scope changed since previous pass (e.g. 1:0 -> 1:1 or 0:1 -> 1:1),
    // DO NOT carry over unfinished pendingEpisode from the narrower toggle regime!
    const toggleScopeChanged = Boolean(sessionState?.lastToggleSignature && sessionState.lastToggleSignature !== currentToggleSignature)
    let curPendingEpisode = (forceRescan || wasTruncated || toggleScopeChanged) ? null : (sessionState?.pendingEpisode || null)
    let curLastTurnTopicState = (forceRescan || wasTruncated) ? 'unknown' : (sessionState?.lastTurnTopicState || 'unknown')

    // Multi-batch read-only local metadata reconciliation for pre-v3 pendingEpisode:
    //   - Covers long sessions (>12,000 events) by looping streamParseSessionDelta strictly across [0, targetReadOffset)
    //     so revocations in batch 2+ are NEVER missed (even when a trailing revoke_local_only turn sits after pending.endTs!).
    //   - Also corrects stale R12 lastTurnTopicState='revoke_local_only' when the latest real user turn before
    //     targetReadOffset is a newer R&D question.
    //   - Clears __needsLegacyRevocationReconcile ONLY after complete coverage of [0, targetReadOffset)!
    if (curPendingEpisode && curPendingEpisode.__needsLegacyRevocationReconcile) {
      const pStart = Number(curPendingEpisode.startTs || 0)
      const targetReadOffset = Number(sessionState?.readOffset || curOffset || 0)
      let reconComplete = false
      if (!isZstSrc && pStart > 0 && targetReadOffset > 0 && existsSync(src.path)) {
        let reconOffset = 0
        let reconMeta = null
        let reconGuard = 0
        let enteredWindow = false
        const windowEvents = []
        try {
          while (reconGuard < 200 && reconOffset < targetReadOffset) {
            reconGuard += 1
            const remainingBytes = targetReadOffset - reconOffset
            const reconDelta = await streamParseSessionDelta({
              filePath: src.path,
              kind: src.kind,
              startOffset: reconOffset,
              maxBytesPerPass: remainingBytes,
              existingMeta: reconMeta,
              allowCompleteTailWithoutNewline: true,
            })
            reconMeta = reconDelta?.meta || reconMeta
            for (const ev of (Array.isArray(reconDelta?.events) ? reconDelta.events : [])) {
              const ts = parseEventTsMs(ev)
              if (Number.isFinite(ts) && ts >= pStart) {
                enteredWindow = true
                windowEvents.push(ev)
              } else if (enteredWindow && (!Number.isFinite(ts) || ts <= 0)) {
                // Preserve timestamp-less events occurring after pStart (never silently drop a missing-ts correction!)
                windowEvents.push(ev)
              }
            }
            const advanced = Number(reconDelta?.nextReadOffset || 0) > reconOffset
            reconOffset = Number(reconDelta?.nextReadOffset || reconOffset)
            if (reconOffset >= targetReadOffset || reconDelta?.eofReached) {
              reconComplete = true
              break
            }
            if (!reconDelta?.stats?.batchPaused || !advanced) {
              break
            }
          }
          if (reconComplete) {
            delete curPendingEpisode.__needsLegacyRevocationReconcile
            if (windowEvents.length > 0) {
              const reconAgg = aggregateEventsIncremental(windowEvents, {
                initialCwd: curPendingEpisode.cwd || curMeta?.cwd || '',
                initialPendingEpisode: null,
                isIntermediateBatch: false,
              })
              const reconCandidate = reconAgg.pendingEpisode || (reconAgg.episodes.length > 0 ? reconAgg.episodes[reconAgg.episodes.length - 1] : null)
              if (reconCandidate && Array.isArray(reconCandidate.turns) && reconCandidate.turns.length > 0) {
                const reconSeg = segmentEpisodeByTopic(reconCandidate)
                const lastSeg = reconSeg.segments.length > 0 ? reconSeg.segments[reconSeg.segments.length - 1] : null
                if (lastSeg && Array.isArray(lastSeg.localVerificationRevocations) && lastSeg.localVerificationRevocations.length > 0) {
                  curPendingEpisode.localVerificationRevocations = lastSeg.localVerificationRevocations
                }
                if (reconSeg.lastExchangeLabel === 'revoke_local_only' && curLastTurnTopicState !== 'non_rd') {
                  curLastTurnTopicState = 'revoke_local_only'
                } else if (reconSeg.lastExchangeLabel === 'rd' && curLastTurnTopicState === 'revoke_local_only') {
                  // Stale R12 lastTurnTopicState='revoke_local_only' when the latest real user turn before
                  // readOffset is confirmed to be a newer R&D question -> restore 'rd'!
                  curLastTurnTopicState = 'rd'
                }
              }
            }
          }
        } catch {}
      }
      // Fail-closed: NEVER proceed with incremental harvesting on a file whose legacy state could not be verified!
      if (!reconComplete) {
        continue
      }
    }
    let fileExtracted = 0
    let fileOutsideWhitelist = 0
    const fileHashes = []
    let fileAbortedNonDev = false
    let fileParseFailed = false
    let fileZstdUnsupported = false
    let finalDelta = null

    // Process arbitrarily huge files batch-by-batch at exact byte boundaries (zero event drops!)
    let batchGuard = 0
    while (batchGuard < 200) {
      batchGuard += 1
      let delta
      try {
        delta = await streamParseSessionDelta({
          filePath: src.path,
          kind: src.kind,
          startOffset: curOffset,
          existingMeta: curMeta,
        })
      } catch (err) {
        fileParseFailed = true
        summary.parseErrors += 1
        summary.errors += 1
        summary.lastError = `parse_error:${String(err?.message || err || 'stream_failed').slice(0, 120)}`
        state.files[src.path] = {
          mtimeMs: src.mtimeMs,
          size: src.size,
          readOffset: curOffset,
          status: 'parse_error',
          lastError: summary.lastError,
          extractorVersion: HARVESTER_V2_VERSION,
        }
        break
      }

      finalDelta = delta
      if (delta.stats?.abortedEarlyReason === 'zstd_unsupported') {
        fileZstdUnsupported = true
        summary.skippedZstdUnsupported += 1
        break
      }

      if (delta.meta.isInternalSubagent || delta.meta.isNonInteractiveExec || !delta.meta.cwd) {
        fileAbortedNonDev = true
        summary.skippedNonDev += 1
        v2State.sessions[idInfo.identity] = {
          filePath: src.path,
          readOffset: delta.nextReadOffset,
          size: idInfo.size,
          mtimeMs: idInfo.mtimeMs,
          meta: delta.meta,
          pendingEpisode: null,
          version: HARVESTER_V2_VERSION,
          updatedAt: Date.now(),
        }
        state.files[src.path] = {
          mtimeMs: src.mtimeMs,
          size: src.size,
          readOffset: delta.nextReadOffset,
          status: delta.meta.isInternalSubagent ? 'internal_subagent' : (delta.meta.isNonInteractiveExec ? 'non_interactive_exec' : 'no_cwd'),
          extractorVersion: HARVESTER_V2_VERSION,
        }
        break
      }

      // Hydrate cross-batch & cross-pass pendingEpisode so a 1-turn human correction in Pass 1 + AI reply in Pass 2
      // seamlessly merge into one complete Episode instead of being silently dropped!
      // When paused mid-file (batchPaused && !eofReached), hold trailing unfinished episode ONLY in
      // pendingEpisode (with modifiedLocalPaths/inspectedLocalPaths preserved) instead of emitting twice!
      // If the previous incremental pass ended on a non-R&D / private user turn, drop all leading
      // non-user events (e.g. delayed AI reply to that private question) until a new user turn arrives!
      let filteredDeltaEvents = delta.events
      const deltaSid = String(delta.meta?.sessionId || curMeta?.sessionId || '').trim()
      let batchMaxEventTsMs = 0
      for (const ev of (Array.isArray(filteredDeltaEvents) ? filteredDeltaEvents : [])) {
        const ts = parseEventTsMs(ev)
        if (Number.isFinite(ts) && ts > batchMaxEventTsMs) batchMaxEventTsMs = ts
      }

      if ((curLastTurnTopicState === 'non_rd' || curLastTurnTopicState === 'revoke_local_only') && Array.isArray(filteredDeltaEvents) && filteredDeltaEvents.length > 0) {
        const nextUserIdx = filteredDeltaEvents.findIndex(isUserTurnEvent)
        if (nextUserIdx === -1) {
          filteredDeltaEvents = []
        } else {
          filteredDeltaEvents = filteredDeltaEvents.slice(nextUserIdx)
          curLastTurnTopicState = 'unknown'
        }
      }

      // Partition events by historical session authorization timeline BEFORE episode aggregation!
      // ONLY clamp a migratedLegacy watermark when we can PROVE it is the EXACT same file identity (sessionState !== null,
      // same headHash + same inode) continuing strictly past its own trusted readOffset (NEVER when a copied/restored
      // file with a new inode only inherited a path-based disabledFloor!).
      const timelineForSession = deltaSid ? v2State.sessionAuthzTimeline?.[deltaSid] : null
      const sameFileTrustedAppend = Boolean(
        !forceRescan
        && !isZstSrc
        && sessionState
        && Number(sessionState.readOffset || 0) > 0
        && curOffset >= Number(sessionState.readOffset || 0)
        && String(sessionState.meta?.sessionId || '').trim() === deltaSid,
      )
      if (sameFileTrustedAppend && Array.isArray(timelineForSession) && timelineForSession.length > 0 && Array.isArray(filteredDeltaEvents) && filteredDeltaEvents.length > 0) {
        const firstNewTs = parseEventTsMs(filteredDeltaEvents[0])
        if (Number.isFinite(firstNewTs) && firstNewTs > 1) {
          for (const seg of timelineForSession) {
            if (seg.migratedLegacy && seg.untilEventTsMs >= firstNewTs) {
              seg.untilEventTsMs = firstNewTs - 1
            }
          }
        }
      }
      // Defense-in-depth: NEVER carry over a cached pendingEpisode that overlaps a disabled/migratedLegacy segment!
      if (curPendingEpisode && Array.isArray(timelineForSession) && timelineForSession.length > 0) {
        const pendingStartMs = Number(curPendingEpisode.startTs || 0)
        const pendingEndMs = Number(curPendingEpisode.endTs || pendingStartMs)
        const overlapsDisabled = timelineForSession.some(
          seg => !seg.personal && !seg.team && Number(seg.untilEventTsMs || 0) >= Math.min(pendingStartMs, pendingEndMs),
        )
        if (overlapsDisabled) {
          curPendingEpisode = null
        }
      }
      const authzSlices = partitionEventsBySessionAuthz(
        filteredDeltaEvents,
        timelineForSession,
        { personal: personalMemoryEnabled, team: teamExperienceEnabled },
      )

      const isIntermediateBatch = Boolean(!delta.eofReached && delta.stats?.batchPaused)
      const rawEpisodes = []
      let lastRawEpLabel = ''
      let nextPendingEpisode = authzSlices.length === 0 ? curPendingEpisode : null
      let pendingSwitchedToNonRd = false
      let pendingSwitchedToRevokeLocalOnly = false

      for (let sIdx = 0; sIdx < authzSlices.length; sIdx += 1) {
        const slice = authzSlices[sIdx]
        const sliceMatchesCurrentToggle = (
          slice.authz.personal_memory_enabled === personalMemoryEnabled
          && slice.authz.team_experience_enabled === teamExperienceEnabled
        )
        const pendingAuthz = curPendingEpisode?.__authz && typeof curPendingEpisode.__authz === 'object'
          ? curPendingEpisode.__authz
          : null
        // Strictly require pendingEpisode's OWN saved __authz to match BOTH slice.authz AND current toggle!
        // Prevents a narrower historical slice left in pendingEpisode after forceRescan from ever merging into a wider future slice!
        const pendingMatchesSlice = !pendingAuthz || (
          pendingAuthz.personal_memory_enabled === slice.authz.personal_memory_enabled
          && pendingAuthz.team_experience_enabled === slice.authz.team_experience_enabled
        )
        const canReusePending = sIdx === 0 && authzSlices.length === 1 && sliceMatchesCurrentToggle && pendingMatchesSlice
        const agg = aggregateEventsIncremental(slice.events, {
          initialCwd: delta.meta.currentCwd || delta.meta.cwd,
          initialPendingEpisode: canReusePending ? curPendingEpisode : null,
          isIntermediateBatch: isIntermediateBatch && sIdx === authzSlices.length - 1,
        })
        for (const ep of agg.episodes) {
          ep.__sliceAuthz = slice.authz
          rawEpisodes.push(ep)
        }
        if (agg.pendingEpisode && Array.isArray(agg.pendingEpisode.turns) && agg.pendingEpisode.turns.length >= 1) {
          const pendingSeg = segmentEpisodeByTopic(agg.pendingEpisode)
          if (pendingSeg.lastExchangeLabel === 'non_rd' || pendingSeg.lastExchangeLabel === 'mixed_inseparable') {
            if (sIdx === authzSlices.length - 1) pendingSwitchedToNonRd = true
            for (const seg of pendingSeg.segments) {
              const hasU = seg.turns?.some(t => t.role === 'user')
              const hasA = seg.turns?.some(t => t.role === 'assistant')
              if (hasU && hasA) {
                seg.__sliceAuthz = slice.authz
                rawEpisodes.push(seg)
              }
            }
            if (sIdx === authzSlices.length - 1) nextPendingEpisode = null
          } else if (pendingSeg.segments.length > 0) {
            if (sIdx === authzSlices.length - 1 && pendingSeg.lastExchangeLabel === 'revoke_local_only') {
              pendingSwitchedToRevokeLocalOnly = true
            }
            if (sIdx < authzSlices.length - 1 || !sliceMatchesCurrentToggle) {
              // Historical slice (narrower than current toggle or followed by a newer slice):
              // flush completed R&D segment under its OWN authz and NEVER persist it into nextPendingEpisode!
              for (const seg of pendingSeg.segments) {
                const hasU = seg.turns?.some(t => t.role === 'user')
                const hasA = seg.turns?.some(t => t.role === 'assistant')
                if (hasU && hasA) {
                  seg.__sliceAuthz = slice.authz
                  rawEpisodes.push(seg)
                }
              }
              if (sIdx === authzSlices.length - 1) nextPendingEpisode = null
            } else {
              const tail = pendingSeg.segments[pendingSeg.segments.length - 1]
              nextPendingEpisode = { ...tail, __authz: { ...slice.authz } }
            }
          } else if (sIdx === authzSlices.length - 1) {
            nextPendingEpisode = null
          }
        } else if (sIdx === authzSlices.length - 1) {
          nextPendingEpisode = (agg.pendingEpisode && sliceMatchesCurrentToggle)
            ? { ...agg.pendingEpisode, __authz: { ...slice.authz } }
            : null
        }
      }

      // Record this pass's authorization boundary in the logical session timeline (only advances forward!)
      if (deltaSid && batchMaxEventTsMs > 0) {
        recordSessionAuthzRange(v2State.sessionAuthzTimeline, deltaSid, {
          untilEventTsMs: batchMaxEventTsMs,
          personal: personalMemoryEnabled,
          team: teamExperienceEnabled,
        })
      }
      const cwdGit = !isBareProtectedMacDir(delta.meta.cwd, homeDir)
        ? inspectGitRepo(delta.meta.cwd, gitCache)
        : null
      const wsInfo = !isBareProtectedMacDir(delta.meta.cwd, homeDir)
        ? inspectWorkspaceSubrepos(delta.meta.cwd, whitelist, gitCache, workspaceCache)
        : { subrepos: [], childGitCount: 0, isMultiRepoParent: false }
      const subUrls = wsInfo.subrepos.map(s => s?.gitInfo?.origin).filter(Boolean)
      const subEntries = wsInfo.subrepos.map(s => ({ dirName: s.dirName, origin: s?.gitInfo?.origin || '' })).filter(x => x.origin)

      for (const rawEp of rawEpisodes) {
        const { segments, droppedSegments, lastExchangeLabel } = segmentEpisodeByTopic(rawEp)
        if (lastExchangeLabel) lastRawEpLabel = lastExchangeLabel
        for (const drop of droppedSegments) {
          summary.localRejectedReasons = summary.localRejectedReasons || {}
          summary.localRejectedReasons[drop.reason] = (summary.localRejectedReasons[drop.reason] || 0) + 1
        }
        for (const ep of segments) {
          const epCwdChanged = Boolean(ep.cwd && delta.meta.cwd && ep.cwd !== delta.meta.cwd)
          const epCwdGit = ep.cwd && ep.cwd !== delta.meta.cwd && !isBareProtectedMacDir(ep.cwd, homeDir)
            ? inspectGitRepo(ep.cwd, gitCache)
            : (epCwdChanged ? null : cwdGit)
          const epWsInfo = epCwdChanged && ep.cwd && !isBareProtectedMacDir(ep.cwd, homeDir)
            ? inspectWorkspaceSubrepos(ep.cwd, whitelist, gitCache, workspaceCache)
            : (epCwdChanged ? { subrepos: [], childGitCount: 0, isMultiRepoParent: false } : wsInfo)
          const modifiedRepoUrls = resolveLocalPathsToGitOrigins(ep.modifiedLocalPaths, gitCache, workspaceCache, homeDir)
          const touchedRepoUrls = resolveLocalPathsToGitOrigins(ep.inspectedLocalPaths, gitCache, workspaceCache, homeDir)
          const rawTextForRepo = ep.turns.map(t => t.text).join('\n').slice(0, 6000)
          const repoRes = resolveEpisodeRepositories({
            boundTaskRepoUrl: ep.boundTaskRepoUrl || '',
            explicitRepoUrl: delta.meta.repoUrl,
            cwdRepoUrl: epCwdGit?.origin || '',
            cwdChangedFromSession: epCwdChanged,
            isMultiRepoParent: epWsInfo.isMultiRepoParent,
            cwdSubrepoUrls: epCwdChanged ? epWsInfo.subrepos.map(s => s?.gitInfo?.origin).filter(Boolean) : subUrls,
            cwdSubrepoEntries: epCwdChanged ? epWsInfo.subrepos.map(s => ({ dirName: s.dirName, origin: s?.gitInfo?.origin || '' })).filter(x => x.origin) : subEntries,
            modifiedRepoUrls,
            touchedRepoUrls,
            changedFiles: [
              ...new Set([
                ...(ep.allChangedFiles || ep.changedFiles || []),
                ...(ep.allReferencedFiles || ep.referencedFiles || []),
                ...(ep.modifiedLocalPaths || []),
              ]),
            ],
            excerptText: rawTextForRepo,
            whitelist,
            parseGitRemoteLocator,
            isRepoAllowed,
          })
          if (!repoRes.allowed) {
            fileOutsideWhitelist += 1
            summary.localRejectedReasons = summary.localRejectedReasons || {}
            summary.localRejectedReasons[repoRes.reason || 'repo_unattributed'] = (summary.localRejectedReasons[repoRes.reason || 'repo_unattributed'] || 0) + 1
            continue
          }
          const formatted = scoreAndFormatEpisode(ep, {
            maxChars: maxExcerptChars,
            sourceRepo: repoRes.sourceRepository,
            primaryRepo: repoRes.primaryRepository,
            sessionOriginRepo: repoRes.sessionOriginRepository,
            modifiedRepos: repoRes.modifiedRepositories,
            relatedRepos: repoRes.relatedRepositories,
            repoRes,
          })
          if (!formatted) {
            summary.localRejectedReasons = summary.localRejectedReasons || {}
            summary.localRejectedReasons.non_rd_or_low_value = (summary.localRejectedReasons.non_rd_or_low_value || 0) + 1
            continue
          }

          const projectSlug = formatted.sourceRepository.split('/').pop() || ''
          const epOccurredMs = Date.parse(String(formatted.occurredAt || ''))
          const isHistoricalEpisode = Number.isFinite(epOccurredMs) && (Date.now() - epOccurredMs) > 24 * 3600_000
          const commitSha = (
            (!epCwdChanged && !epWsInfo.isMultiRepoParent && delta.meta.repoUrl && parseGitRemoteLocator(delta.meta.repoUrl)?.canonical === formatted.sourceRepository && delta.meta.commitSha)
            || (!isHistoricalEpisode && epCwdGit?.origin && parseGitRemoteLocator(epCwdGit.origin)?.canonical === formatted.sourceRepository && epCwdGit.head)
            || ''
          )
          const branch = (
            (!epCwdChanged && !epWsInfo.isMultiRepoParent && delta.meta.repoUrl && parseGitRemoteLocator(delta.meta.repoUrl)?.canonical === formatted.sourceRepository && delta.meta.branch)
            || (!isHistoricalEpisode && epCwdGit?.origin && parseGitRemoteLocator(epCwdGit.origin)?.canonical === formatted.sourceRepository && epCwdGit.branch)
            || ''
          )
          const stableSessionId = String(ep.sessionId || delta.meta?.sessionId || '').trim().slice(0, 120)
          // Intersect slice-level authz, previously recorded hash authz, AND current toggle!
          const sliceAuthz = rawEp.__sliceAuthz || ep.__sliceAuthz || null
          const prevHashAuthz = v2State.episodeScopeAuthz?.[formatted.episodeHash] || null
          const boundEnqueuedPrefs = {
            personal_memory_enabled: Boolean(
              (sliceAuthz ? sliceAuthz.personal_memory_enabled : true)
              && (prevHashAuthz ? prevHashAuthz.personal_memory_enabled : true)
              && personalMemoryEnabled,
            ),
            team_experience_enabled: Boolean(
              (sliceAuthz ? sliceAuthz.team_experience_enabled : true)
              && (prevHashAuthz ? prevHashAuthz.team_experience_enabled : true)
              && teamExperienceEnabled,
            ),
          }
          v2State.episodeScopeAuthz[formatted.episodeHash] = boundEnqueuedPrefs
          appendOutboxEpisode(outboxFile, sanitizeEpisodePayload({
            ...formatted,
            sessionId: stableSessionId,
            sessionSourceRepository: repoRes.sessionSourceRepository || repoRes.sessionOriginRepository || '',
            investigatedRepositories: repoRes.investigatedRepositories || [],
            attributionBasis: repoRes.attributionBasis || repoRes.reason || '',
            attributionConfidence: repoRes.attributionConfidence || 'high',
            rawModifiedRepositories: repoRes.rawModifiedRepositories || [],
            serverUrl: resolvedServer,
            scopeKey,
            sourcePath: src.path,
            fileIdentity: idInfo.identity,
            clientType: src.kind,
            projectKey: projectSlug,
            commitSha,
            branch,
            enqueuedPreferences: boundEnqueuedPrefs,
            contentEligibilityVersion: CONTENT_ELIGIBILITY_VERSION,
            enqueuedAt: Date.now(),
          }))
          fileExtracted += 1
          currentOutboxCount += 1
          summary.episodesExtracted += 1
          fileHashes.push(formatted.episodeHash)
        }
      }

      curMeta = delta.meta
      curPendingEpisode = nextPendingEpisode
      // Determine tail topic state strictly by chronological recency:
      // a newer pendingEpisode ALWAYS takes precedence over an earlier finished episode's lastRawEpLabel!
      if (pendingSwitchedToNonRd) {
        curLastTurnTopicState = 'non_rd'
      } else if (pendingSwitchedToRevokeLocalOnly) {
        curLastTurnTopicState = 'revoke_local_only'
      } else if (authzSlices.length === 0 && (curLastTurnTopicState === 'non_rd' || curLastTurnTopicState === 'revoke_local_only')) {
        // Delayed assistant-only pass dropped leading events: preserve topic guard until a real user turn arrives!
      } else if (curPendingEpisode) {
        curLastTurnTopicState = 'rd'
      } else if (lastRawEpLabel === 'revoke_local_only') {
        curLastTurnTopicState = 'revoke_local_only'
      } else if (lastRawEpLabel === 'non_rd' || lastRawEpLabel === 'mixed_inseparable') {
        curLastTurnTopicState = 'non_rd'
      } else if (lastRawEpLabel === 'rd') {
        curLastTurnTopicState = 'rd'
      }
      const advanced = delta.nextReadOffset > curOffset
      curOffset = delta.nextReadOffset

      if (delta.eofReached || !delta.stats?.batchPaused || !advanced) {
        break
      }
    }

    if (fileParseFailed || fileAbortedNonDev || fileZstdUnsupported || !finalDelta) {
      continue
    }

    if (fileExtracted === 0 && !curPendingEpisode) {
      if (fileOutsideWhitelist > 0) summary.skippedOutsideWhitelist += 1
      else summary.skippedNonDev += 1
    }

    // Read watermark & unfinished pendingEpisode advance atomically after outbox durability!
    v2State.sessions[idInfo.identity] = {
      filePath: src.path,
      readOffset: curOffset,
      disabledFloorOffset: effectiveDisabledFloor,
      lastToggleSignature: currentToggleSignature,
      size: idInfo.size,
      mtimeMs: idInfo.mtimeMs,
      meta: curMeta,
      pendingEpisode: curPendingEpisode,
      lastTurnTopicState: curLastTurnTopicState,
      episodeHashes: [...new Set([...(wasTruncated ? [] : (sessionState?.episodeHashes || [])), ...fileHashes])].slice(-200),
      version: HARVESTER_V2_VERSION,
      updatedAt: Date.now(),
    }
    sessionEpisodeHashesByPath.set(src.path, v2State.sessions[idInfo.identity].episodeHashes)
  }

  // Sync any legacy manual test aging of queued_async timestamps in state.files into v2State.receipts
  // ONLY for exact episodeHash match or single-episode files (never let one old episode backdate siblings in a multi-episode file!).
  for (const [k, v] of Object.entries(state.files || {})) {
    if (v?.status === 'queued_async' && v?.episodeHash && v2State.receipts[v.episodeHash] && v.submittedAt) {
      const r = v2State.receipts[v.episodeHash]
      if (Number(v.submittedAt) < Number(r.updatedAt || Date.now())) {
        r.updatedAt = Number(v.submittedAt)
        r.nextRetryAt = Math.min(Number(r.nextRetryAt || 0), Number(v.submittedAt) + QUEUED_ASYNC_RECHECK_MS)
      }
    } else if (v?.status === 'queued_async' && !v?.episodeHash && v?.submittedAt) {
      const matching = Object.values(v2State.receipts).filter(r => r.status === 'queued_async' && r.sourcePath === k)
      if (matching.length === 1) {
        const r = matching[0]
        if (Number(v.submittedAt) < Number(r.updatedAt || Date.now())) {
          r.updatedAt = Number(v.submittedAt)
          r.nextRetryAt = Math.min(Number(r.nextRetryAt || 0), Number(v.submittedAt) + QUEUED_ASYNC_RECHECK_MS)
        }
      }
    }
  }

  // Explicit forceRescan clears backoff timers on transient retry_backoff receipts so recovered servers drain immediately
  if (forceRescan) {
    for (const r of Object.values(v2State.receipts)) {
      if (r && (r.status === 'retry_backoff' || r.status === 'failed_permanent')) {
        r.status = 'retry_backoff'
        r.nextRetryAt = 0
      }
    }
  }

  // ── Stage B: Drain highest-value pending Episodes from scoped durable Outbox -> Server ──
  const pendingOutbox = loadPendingOutboxEpisodes(outboxFile, v2State.receipts, {
    queuedRecheckMs: QUEUED_ASYNC_RECHECK_MS,
    serverUrl: resolvedServer,
    scopeKey,
    ignoreBackoff: forceRescan === true,
  })
  summary.outboxPending = pendingOutbox.length
  summary.quarantinedWhitelistRevoked = 0
  summary.quarantinedSensitiveRisk = 0
  summary.quarantinedNonRd = 0
  summary.quarantinedLegacyContentRules = 0

  const partialToggleDisabled = (personalMemoryEnabled !== teamExperienceEnabled)
  const serverSupportsPrefs = whitelist?.supports_harvest_preferences === true
  if (!personalMemoryEnabled && !teamExperienceEnabled) {
    summary.skippedByToggle = (summary.skippedByToggle || 0) + pendingOutbox.length
  } else if (partialToggleDisabled && !serverSupportsPrefs) {
    // Mixed old-Server + new-Skills safety: NEVER send when one side is explicitly disabled
    // and the Server has not confirmed it honors harvest_preferences!
    summary.pausedToggleUnsupportedByServer = pendingOutbox.length
  }

  const shouldDrainOutbox = (personalMemoryEnabled || teamExperienceEnabled) && (!partialToggleDisabled || serverSupportsPrefs)
  for (const rawItem of (shouldDrainOutbox ? pendingOutbox : [])) {
    if (summary.submitted >= maxPerPass) {
      continue
    }
    // Effective authorization = intersection of enqueue-time preferences, persisted hash authz, AND current preferences!
    // Re-enabling a toggle later NEVER expands permissions for historically enqueued items.
    // Legacy items with missing enqueuedPreferences cannot prove historical authorization -> keep local!
    const enqPrefs = rawItem.enqueuedPreferences && typeof rawItem.enqueuedPreferences === 'object'
      ? rawItem.enqueuedPreferences
      : null
    const persistedHashAuthz = v2State.episodeScopeAuthz?.[rawItem.episodeHash] || null
    const baseAuthz = (enqPrefs && persistedHashAuthz)
      ? {
          personal_memory_enabled: enqPrefs.personal_memory_enabled === true && persistedHashAuthz.personal_memory_enabled === true,
          team_experience_enabled: enqPrefs.team_experience_enabled === true && persistedHashAuthz.team_experience_enabled === true,
        }
      : (enqPrefs || persistedHashAuthz)
    if (!baseAuthz) {
      summary.quarantinedNonRd += 1
      summary.localRejectedReasons = summary.localRejectedReasons || {}
      summary.localRejectedReasons.unproven_legacy_authz = (summary.localRejectedReasons.unproven_legacy_authz || 0) + 1
      v2State.receipts[rawItem.episodeHash] = {
        status: 'quarantined_unproven_legacy_authz',
        sourcePath: rawItem.sourcePath || '',
        episodeId: rawItem.episodeId,
        reason: 'unproven_legacy_authz',
        updatedAt: Date.now(),
      }
      continue
    }
    const effPersonal = (baseAuthz.personal_memory_enabled === true) && personalMemoryEnabled
    const effTeam = (baseAuthz.team_experience_enabled === true) && teamExperienceEnabled
    if (!effPersonal && !effTeam) {
      summary.skippedByToggle = (summary.skippedByToggle || 0) + 1
      continue
    }
    if ((effPersonal !== effTeam) && !serverSupportsPrefs) {
      summary.pausedToggleUnsupportedByServer = (summary.pausedToggleUnsupportedByServer || 0) + 1
      continue
    }

    // Pre-send security gate #1: re-verify live whitelist right before transmission!
    // Also reject if all raw modified repositories are outside the live whitelist.
    const liveAuth = isRepoAllowed(rawItem.sourceRepository, whitelist)
    const rawModList = Array.isArray(rawItem.rawModifiedRepositories) ? rawItem.rawModifiedRepositories : []
    const allRawModifiedOutside = rawModList.length > 0 && rawModList.every(u => !isRepoAllowed(u, whitelist).allowed)
    if (!liveAuth.allowed || allRawModifiedOutside) {
      summary.quarantinedWhitelistRevoked += 1
      summary.skippedOutsideWhitelist += 1
      v2State.receipts[rawItem.episodeHash] = {
        status: 'quarantined_whitelist_revoked',
        sourcePath: rawItem.sourcePath || '',
        episodeId: rawItem.episodeId,
        reason: allRawModifiedOutside ? 'modified_repos_outside_whitelist' : (liveAuth.reason || 'whitelist_revoked'),
        updatedAt: Date.now(),
      }
      continue
    }

    // Pre-send security gate #2: final unified redaction pass over ALL outbound fields
    const item = sanitizeEpisodePayload(rawItem)

    // Pre-send security gate #2b (P0-1): re-verify content rules version & enterprise R&D eligibility on Outbox items!
    // Legacy Outbox items written under older content eligibility rules cannot prove they passed current
    // topic segmentation & revocation isolation -> quarantine locally & exit auto-retry (zero raw private text stored).
    if (Number(rawItem.contentEligibilityVersion || 0) < CONTENT_ELIGIBILITY_VERSION) {
      summary.quarantinedNonRd += 1
      summary.quarantinedLegacyContentRules += 1
      summary.skippedNonDev += 1
      summary.localRejectedReasons = summary.localRejectedReasons || {}
      summary.localRejectedReasons.legacy_content_rules_version = (summary.localRejectedReasons.legacy_content_rules_version || 0) + 1
      v2State.receipts[rawItem.episodeHash] = {
        status: 'quarantined_legacy_content_rules',
        sourcePath: rawItem.sourcePath || '',
        episodeId: rawItem.episodeId,
        reason: 'legacy_content_rules_version',
        updatedAt: Date.now(),
      }
      continue
    }

    const outboxElig = assessOutboxItemEligibility(item)
    if (!outboxElig.eligible) {
      summary.quarantinedNonRd += 1
      summary.skippedNonDev += 1
      summary.localRejectedReasons = summary.localRejectedReasons || {}
      summary.localRejectedReasons[outboxElig.reason] = (summary.localRejectedReasons[outboxElig.reason] || 0) + 1
      v2State.receipts[rawItem.episodeHash] = {
        status: 'quarantined_non_rd',
        sourcePath: rawItem.sourcePath || '',
        episodeId: rawItem.episodeId,
        reason: outboxElig.reason,
        updatedAt: Date.now(),
      }
      continue
    }

    // Pre-send security gate #3: hard-block any Episode still carrying highRisk sensitive signals!
    const liveRisk = assessRedactionRisk([
      item.excerpt || '',
      ...(Array.isArray(item.humanCorrections) ? item.humanCorrections : []),
      ...(Array.isArray(item.businessConstraints) ? item.businessConstraints : []),
      item.verificationEvidence || '',
      ...(Array.isArray(item.changedFiles) ? item.changedFiles : []),
    ].join('\n'))
    if (liveRisk.highRisk || item.redactionRisk?.highRisk) {
      summary.quarantinedSensitiveRisk += 1
      v2State.receipts[item.episodeHash] = {
        status: 'quarantined_sensitive_risk',
        sourcePath: item.sourcePath || '',
        episodeId: item.episodeId,
        reasons: liveRisk.reasons.length ? liveRisk.reasons : (item.redactionRisk?.reasons || ['high_risk']),
        updatedAt: Date.now(),
      }
      continue
    }

    summary.submitted += 1
    lastProgressPushAt = Date.now()
    await emitProgress({
      percent: computeScanPercent(),
      stage: 'distilling',
      current: processedSources,
      total: totalSources,
      scanned: summary.scanned,
      submitted: summary.submitted,
      recorded: summary.recorded,
      skippedUnchanged: summary.skippedUnchanged,
      message: `正在模型提炼 ${item.projectKey || '研发问题'}（得分 ${item.valueScore} · 第 ${summary.submitted}/${maxPerPass} 条）...`,
    })
    try {
      const postRes = await fetchImpl(`${resolvedServer}/api/experience/harvester/distill-and-record`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-user-key': resolvedKey,
        },
        body: JSON.stringify({
          source_hash: item.episodeHash,
          source_kind: 'local_session',
          client_type: item.clientType || 'codex',
          repo_url: item.sourceRepository,
          source_repository: item.sourceRepository,
          harvest_preferences: {
            personal_memory_enabled: effPersonal,
            team_experience_enabled: effTeam,
          },
          attribution_basis: item.attributionBasis || '',
          attribution_confidence: item.attributionConfidence || '',
          primary_repository: item.primaryRepository || item.sourceRepository,
          session_origin_repository: item.sessionOriginRepository || item.sourceRepository,
          modified_repositories: item.modifiedRepositories || [],
          related_repositories: item.relatedRepositories || [],
          episode_id: item.episodeId,
          episode_key: item.episodeKey,
          session_id: item.sessionId || '',
          value_score: item.valueScore,
          verification_level: item.verificationLevel || 'L0_unverified',
          verification_evidence: item.verificationEvidence || '',
          redaction_risk: item.redactionRisk || { highRisk: false, reasons: [] },
          human_corrections: item.humanCorrections || [],
          business_constraints: item.businessConstraints || [],
          project_key: item.projectKey,
          commit_sha: item.commitSha || '',
          branch: item.branch || '',
          machine_name: machineName,
          machine_platform: machinePlatform,
          excerpt: item.excerpt,
          changed_files: item.changedFiles || [],
          occurred_at: item.occurredAt,
        }),
        signal: AbortSignal.timeout(45_000),
      })
      const postJson = await postRes.json().catch(() => ({}))
      const st = String(postJson?.data?.status || '')
      if (st === 'quarantined_sensitive_risk') {
        summary.quarantinedSensitiveRisk += 1
        v2State.receipts[item.episodeHash] = {
          status: 'quarantined_sensitive_risk',
          sourcePath: item.sourcePath || '',
          episodeId: item.episodeId,
          reasons: postJson?.data?.reasons || ['server_sensitive_risk'],
          updatedAt: Date.now(),
        }
      } else if (postRes.ok && postJson?.code === 0 && postJson?.data?.ok !== false && st !== 'record_failed' && st !== 'partial_record_failed' && st !== 'receipt_persist_failed') {
        const prevSt = String(postJson?.data?.previousStatus || '')
        let finalStatus = st || 'done'
        if (st === 'recorded') {
          summary.recorded += 1
        } else if (st === 'queued_async' || st === 'in_progress') {
          summary.queuedAsync += 1
          finalStatus = 'queued_async'
        } else if (st === 'already_processed') {
          if (prevSt === 'recorded' || postJson?.data?.docId) {
            summary.recorded += 1
          } else if (prevSt === 'quarantined_sensitive_risk') {
            summary.quarantinedSensitiveRisk += 1
            finalStatus = 'quarantined_sensitive_risk'
          } else {
            summary.skippedLowValue += 1
          }
        } else {
          summary.skippedLowValue += 1
        }
        const prevReceipt = v2State.receipts[item.episodeHash] || null
        const nowTs = Date.now()
        if (finalStatus === 'queued_async') {
          const prevRequeue = Number(prevReceipt?.asyncRequeueCount || 0) + 1
          const prevAttempts = Number(prevReceipt?.attemptCount || 0) + 1
          // Progressive backoff on repeated unresolved queued_async so slow-failing async items NEVER starve due retry_backoff items!
          const nextAsyncBackoffMs = Math.min(
            2 * 60 * 60_000,
            QUEUED_ASYNC_RECHECK_MS * Math.pow(2, Math.min(prevRequeue - 1, 4)),
          )
          v2State.receipts[item.episodeHash] = {
            status: finalStatus,
            docId: postJson?.data?.docId || '',
            sourcePath: item.sourcePath || '',
            episodeId: item.episodeId,
            failCount: Math.max(Number(prevReceipt?.failCount || 0), prevRequeue - 1),
            asyncRequeueCount: prevRequeue,
            attemptCount: prevAttempts,
            lastAttemptAt: nowTs,
            nextRetryAt: nowTs + nextAsyncBackoffMs,
            updatedAt: nowTs,
          }
        } else {
          v2State.receipts[item.episodeHash] = {
            status: finalStatus,
            docId: postJson?.data?.docId || '',
            sourcePath: item.sourcePath || '',
            episodeId: item.episodeId,
            failCount: 0,
            asyncRequeueCount: 0,
            attemptCount: Number(prevReceipt?.attemptCount || 0) + 1,
            lastAttemptAt: nowTs,
            nextRetryAt: 0,
            updatedAt: nowTs,
          }
        }
      } else {
        const prevReceipt = v2State.receipts[item.episodeHash] || null
        const prevFail = Number(prevReceipt?.failCount || 0) + 1
        const prevAttempts = Number(prevReceipt?.attemptCount || 0) + 1
        const nowTs = Date.now()
        // Never permanently delete transient 5xx / network failures! Cap exponential backoff at 6 hours.
        const backoffMs = Math.min(6 * 60 * 60_000, 5 * 60_000 * Math.pow(2, Math.min(prevFail - 1, 7)))
        summary.errors += 1
        summary.lastError = String(postJson?.data?.reason || postJson?.msg || `http_${postRes.status}`).slice(0, 140)
        v2State.receipts[item.episodeHash] = {
          status: 'retry_backoff',
          sourcePath: item.sourcePath || '',
          episodeId: item.episodeId,
          failCount: prevFail,
          attemptCount: prevAttempts,
          lastAttemptAt: nowTs,
          nextRetryAt: nowTs + backoffMs,
          lastError: summary.lastError,
          updatedAt: nowTs,
        }
      }
    } catch (err) {
      const prevReceipt = v2State.receipts[item.episodeHash] || null
      const prevFail = Number(prevReceipt?.failCount || 0) + 1
      const prevAttempts = Number(prevReceipt?.attemptCount || 0) + 1
      const nowTs = Date.now()
      const backoffMs = Math.min(6 * 60 * 60_000, 5 * 60_000 * Math.pow(2, Math.min(prevFail - 1, 7)))
      summary.errors += 1
      summary.lastError = String(err?.message || err || 'fetch_error').slice(0, 140)
      v2State.receipts[item.episodeHash] = {
        status: 'retry_backoff',
        sourcePath: item.sourcePath || '',
        episodeId: item.episodeId,
        failCount: prevFail,
        attemptCount: prevAttempts,
        lastAttemptAt: nowTs,
        nextRetryAt: nowTs + backoffMs,
        lastError: summary.lastError,
        updatedAt: nowTs,
      }
    }
  }

  // Honest pass outcome status: never report ok:true if EVERY attempted submission or parse failed!
  if (summary.submitted > 0 && summary.errors >= summary.submitted && summary.recorded === 0 && summary.queuedAsync === 0) {
    summary.ok = false
    summary.status = 'all_failed'
  } else if (summary.parseErrors > 0 && summary.episodesExtracted === 0 && summary.submitted === 0) {
    summary.ok = false
    summary.status = 'parse_failed'
  } else if (summary.errors > 0 || summary.parseErrors > 0) {
    summary.status = 'partial_failure'
    summary.partialFailure = true
  } else {
    summary.status = 'ok'
  }

  // Compact outbox down to ALL genuinely non-terminal items (preserving queued_async items in grace window!)
  const remainingUnconfirmed = compactOutboxWithReceipts(outboxFile, v2State.receipts)
  summary.outboxPending = remainingUnconfirmed.length
  const nowMs = Date.now()
  let oldestPendingMs = 0
  for (const rem of remainingUnconfirmed) {
    const rcpt = rem?.episodeHash ? v2State.receipts[rem.episodeHash] : null
    const ts = Number(rem?.enqueuedAt || Date.parse(rem?.occurredAt || '') || rcpt?.updatedAt || 0)
    if (Number.isFinite(ts) && ts > 0 && (oldestPendingMs === 0 || ts < oldestPendingMs)) {
      oldestPendingMs = ts
    }
  }
  const oldestPendingAgeSec = oldestPendingMs > 0 ? Math.max(0, Math.round((nowMs - oldestPendingMs) / 1000)) : 0
  const retryBacklog = Object.values(v2State.receipts || {}).filter(r => r?.status === 'retry_backoff').length
  const stalledAsyncCount = remainingUnconfirmed.filter(rem => Number(v2State.receipts[rem?.episodeHash]?.asyncRequeueCount || 0) >= 2).length
  const distillConfirmed = Number(summary.recorded || 0) + Number(summary.skippedLowValue || 0)
  summary.oldestPendingAgeSec = oldestPendingAgeSec
  summary.retryBacklog = retryBacklog
  summary.stalledAsyncCount = stalledAsyncCount
  summary.distillConfirmed = distillConfirmed
  if (summary.status === 'ok' && summary.outboxPending > 0 && distillConfirmed === 0 && (stalledAsyncCount > 0 || oldestPendingAgeSec >= 1800)) {
    summary.status = 'stalled_backlog'
  }

  // Mirror file-level completion status into legacy state.files for status UI & backward compatibility
  const pendingByPath = new Map()
  for (const rem of remainingUnconfirmed) {
    if (!rem.sourcePath) continue
    pendingByPath.set(rem.sourcePath, (pendingByPath.get(rem.sourcePath) || 0) + 1)
  }
  for (const sess of Object.values(v2State.sessions)) {
    if (!sess?.filePath) continue
    const pendingCnt = pendingByPath.get(sess.filePath) || 0
    const hashes = Array.isArray(sess.episodeHashes) ? sess.episodeHashes : []
    const anyQueued = hashes.some(h => v2State.receipts[h]?.status === 'queued_async')
    const lastRcpt = hashes.length ? v2State.receipts[hashes[hashes.length - 1]] : null
    const newestSubmittedAt = hashes.reduce((m, h) => Math.max(m, Number(v2State.receipts[h]?.updatedAt || 0)), 0)
    state.files[sess.filePath] = {
      mtimeMs: sess.mtimeMs,
      size: sess.size,
      readOffset: sess.readOffset,
      segmented: hashes.length > 1,
      incomplete: pendingCnt > 0 || anyQueued,
      pendingEpisodes: pendingCnt,
      status: anyQueued ? 'queued_async' : (pendingCnt > 0 ? 'partial_pending' : (lastRcpt?.status || 'done')),
      docId: lastRcpt?.docId || '',
      submittedAt: newestSubmittedAt || lastRcpt?.updatedAt || Date.now(),
      extractorVersion: HARVESTER_V2_VERSION,
    }
  }

  v2State.lastRunAt = new Date().toISOString()
  saveV2StateAtomic(v2StateFile, v2State)

  // Send lightweight machine heartbeat so the console always reflects active daemon machines
  await fetchImpl(`${resolvedServer}/api/experience/harvester/heartbeat`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-user-key': resolvedKey,
    },
    body: JSON.stringify({
      machine_name: machineName,
      machine_platform: machinePlatform,
      client_version: getHarvesterClientVersion(),
      server_url: resolvedServer,
      summary: {
        status: summary.status,
        ok: summary.ok,
        scanned: summary.scanned,
        submitted: summary.submitted,
        recorded: summary.recorded,
        queuedAsync: summary.queuedAsync,
        errors: summary.errors,
        parseErrors: summary.parseErrors,
        outboxPending: summary.outboxPending,
        retryBacklog: summary.retryBacklog,
        oldestPendingAgeSec: summary.oldestPendingAgeSec,
        stalledAsyncCount: summary.stalledAsyncCount,
        distillConfirmed: summary.distillConfirmed,
        quarantinedSensitiveRisk: summary.quarantinedSensitiveRisk,
        lastError: summary.lastError || '',
        skippedLowValue: summary.skippedLowValue,
        skippedOutsideWhitelist: summary.skippedOutsideWhitelist,
        skippedNonDev: summary.skippedNonDev,
        lookbackDays,
      },
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {})

  state.lastRunAt = new Date().toISOString()
  state.lastServerUrl = resolvedServer
  state.machineName = machineName
  state.lastSummary = summary
  saveState(stateFile, state)
  await emitProgress({
    percent: 100,
    stage: 'done',
    current: totalSources,
    total: totalSources,
    scanned: summary.scanned,
    submitted: summary.submitted,
    recorded: summary.recorded,
    skippedUnchanged: summary.skippedUnchanged,
    message: `采集完成：新扫 ${summary.scanned} · 提 ${summary.submitted} · 入库 ${summary.recorded}`,
  })
  return { ...summary, machineName, serverUrl: resolvedServer }
}

function isPidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch {
    return false
  }
}

function stopWindowsHarvesterProcesses(pidFile) {
  try {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim())
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
        try { execFileSync('taskkill', ['/F', '/PID', String(pid), '/T'], { stdio: 'ignore', timeout: 5000, windowsHide: true }) } catch {}
      }
      try { unlinkSync(pidFile) } catch {}
    }
  } catch {}
  try {
    const psCmd = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} -and ($_.CommandLine -like '*harvester-runner.cmd*' -or $_.CommandLine -like '*cap-session-harvester.mjs*--watch*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', psCmd], {
      stdio: 'ignore',
      timeout: 8000,
      windowsHide: true,
    })
  } catch {}
}

function manageWindowsDaemon(action, { intervalMs = 300_000, serverUrl = '', lookbackDays = 14 } = {}) {
  const home = homedir()
  const logDir = join(home, '.capital-agent')
  const logPath = join(logDir, 'harvester.log')
  const pidFile = join(logDir, 'harvester.pid')
  const runnerCmd = join(logDir, 'harvester-runner.cmd')
  const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming')
  const startupDir = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  const vbsPath = join(startupDir, 'CapitalAgentHarvester.vbs')
  const scriptPath = fileURLToPath(import.meta.url)

  if (action === 'uninstall') {
    stopWindowsHarvesterProcesses(pidFile)
    if (existsSync(vbsPath)) try { unlinkSync(vbsPath) } catch {}
    if (existsSync(runnerCmd)) try { unlinkSync(runnerCmd) } catch {}
    console.log(JSON.stringify({ ok: true, action: 'uninstalled', platform: 'win32', label: DAEMON_LABEL }))
    return
  }

  if (action === 'status') {
    const stateFile = join(logDir, 'harvester-state.json')
    const state = loadState(stateFile)
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : null
    const loaded = pid ? isPidAlive(pid) : false
    console.log(JSON.stringify({
      ok: true,
      platform: 'win32',
      installed: existsSync(vbsPath) && existsSync(runnerCmd),
      loaded,
      pid: loaded ? pid : null,
      label: DAEMON_LABEL,
      machineName: state.machineName || hostname(),
      serverUrl: state.lastServerUrl || serverUrl || null,
      startupPath: vbsPath,
      runnerPath: runnerCmd,
      logPath,
      lastRunAt: state.lastRunAt || null,
      lastSummary: state.lastSummary || null,
    }, null, 2))
    return
  }

  // install: stop any old watcher, write silent auto-restart runner + Startup VBS, launch hidden now
  stopWindowsHarvesterProcesses(pidFile)
  mkdirSync(logDir, { recursive: true })
  mkdirSync(startupDir, { recursive: true })
  const cleanServer = String(serverUrl || '').replace(/["&|<>^%]/g, '')
  const serverArg = cleanServer ? ` --server "${cleanServer}"` : ''
  const cmdContent = [
    '@echo off',
    'chcp 65001 >nul',
    ':loop',
    `"${process.execPath}" "${scriptPath}" --watch --interval ${intervalMs} --lookback-days ${lookbackDays}${serverArg} >> "${logPath}" 2>&1`,
    'timeout /t 10 /nobreak >nul',
    'goto loop',
    '',
  ].join('\r\n')
  writeFileSync(runnerCmd, cmdContent, 'utf8')

  const escapedCmd = runnerCmd.replace(/"/g, '""')
  const vbsContent = [
    'Set WshShell = CreateObject("WScript.Shell")',
    `WshShell.Run """${escapedCmd}""", 0, False`,
    '',
  ].join('\r\n')
  writeFileSync(vbsPath, vbsContent, 'utf8')

  const child = spawn('wscript.exe', [vbsPath], { detached: true, stdio: 'ignore', windowsHide: true })
  child.unref()

  console.log(JSON.stringify({
    ok: true,
    action: 'installed',
    platform: 'win32',
    label: DAEMON_LABEL,
    machineName: hostname(),
    serverUrl: serverUrl || '(from env)',
    lookbackDays,
    startupPath: vbsPath,
    runnerPath: runnerCmd,
    logPath,
    intervalMs,
  }))
}

function manageDaemon(action, opts = {}) {
  const os = platform()
  if (os === 'darwin') return manageMacDaemon(action, opts)
  if (os === 'win32') return manageWindowsDaemon(action, opts)
  console.log(JSON.stringify({
    ok: false,
    reason: 'daemon_installer_supports_macos_and_windows',
    platform: os,
    hint: 'On Linux, run `node scripts/cap-session-harvester.mjs --watch` under systemd or tmux.',
  }))
  process.exit(1)
}

function manageMacDaemon(action, { intervalMs = 300_000, serverUrl = '', lookbackDays = 14 } = {}) {
  const home = homedir()
  const launchDir = join(home, 'Library', 'LaunchAgents')
  const plistPath = join(launchDir, `${DAEMON_LABEL}.plist`)
  const legacyPlistPath = join(launchDir, `${LEGACY_DAEMON_LABEL}.plist`)
  const logDir = join(home, '.capital-agent')
  const logPath = join(logDir, 'harvester.log')
  const scriptPath = fileURLToPath(import.meta.url)

  if (action === 'uninstall') {
    try { execFileSync('launchctl', ['unload', '-w', plistPath], { stdio: 'ignore' }) } catch {}
    if (existsSync(plistPath)) unlinkSync(plistPath)
    console.log(JSON.stringify({ ok: true, action: 'uninstalled', label: DAEMON_LABEL }))
    return
  }

  if (action === 'status') {
    const stateFile = join(logDir, 'harvester-state.json')
    const state = loadState(stateFile)
    let loaded = false
    try {
      const out = execFileSync('launchctl', ['list'], { encoding: 'utf8' })
      loaded = out.includes(DAEMON_LABEL)
    } catch {}
    console.log(JSON.stringify({
      ok: true,
      installed: existsSync(plistPath),
      loaded,
      label: DAEMON_LABEL,
      machineName: state.machineName || hostname(),
      serverUrl: state.lastServerUrl || serverUrl || null,
      plistPath,
      logPath,
      lastRunAt: state.lastRunAt || null,
      lastSummary: state.lastSummary || null,
    }, null, 2))
    return
  }

  // install: first unload legacy offline-experience daemon if still running
  if (existsSync(legacyPlistPath)) {
    try { execFileSync('launchctl', ['unload', '-w', legacyPlistPath], { stdio: 'ignore' }) } catch {}
    try { unlinkSync(legacyPlistPath) } catch {}
  }
  const legacyLog = join(home, '.capital-agent', 'offline', 'watch.log')
  if (existsSync(legacyLog)) {
    try { truncateSync(legacyLog, 0) } catch {}
  }

  mkdirSync(launchDir, { recursive: true })
  mkdirSync(logDir, { recursive: true })
  const extraArgs = [
    `<string>--lookback-days</string>`,
    `<string>${lookbackDays}</string>`,
    ...(serverUrl ? [`<string>--server</string>`, `<string>${String(serverUrl).replace(/[<>&"']/g, '')}</string>`] : []),
  ].map(line => `    ${line}`).join('\n')
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${DAEMON_LABEL}</string>
  <key>ProgramArguments</key><array>
    <string>${process.execPath}</string>
    <string>${scriptPath}</string>
    <string>--watch</string>
    <string>--interval</string>
    <string>${intervalMs}</string>
${extraArgs}
  </array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>${logPath}</string>
  <key>StandardErrorPath</key><string>${logPath}</string>
</dict></plist>
`
  try { execFileSync('launchctl', ['unload', '-w', plistPath], { stdio: 'ignore' }) } catch {}
  writeFileSync(plistPath, plist, 'utf8')
  execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'ignore' })
  console.log(JSON.stringify({ ok: true, action: 'installed', label: DAEMON_LABEL, machineName: hostname(), serverUrl: serverUrl || '(from env)', lookbackDays, plistPath, logPath, intervalMs }))
}

function rotateLogIfLarge() {
  const logPath = join(homedir(), '.capital-agent', 'harvester.log')
  try {
    if (existsSync(logPath) && statSync(logPath).size > MAX_LOG_BYTES) {
      truncateSync(logPath, 0)
    }
  } catch {}
}

const HARVESTER_VERSION_BASE = 'harvester/2.2'
let cachedClientVersion = ''

function computeHarvesterScriptsHash() {
  try {
    const dir = dirname(fileURLToPath(import.meta.url))
    const h = createHash('sha256')
    for (const f of ['cap-session-harvester.mjs', 'harvester-stream-v2.mjs']) {
      const p = join(dir, f)
      if (existsSync(p)) h.update(readFileSync(p))
    }
    return h.digest('hex').slice(0, 16)
  } catch {
    return ''
  }
}

const BOOT_SCRIPT_HASH = computeHarvesterScriptsHash()

export function hasDiskCodeChanged() {
  if (!BOOT_SCRIPT_HASH) return false
  const current = computeHarvesterScriptsHash()
  return Boolean(current && current !== BOOT_SCRIPT_HASH)
}

function getHarvesterClientVersion() {
  if (cachedClientVersion) return cachedClientVersion
  try {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short=7', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
      windowsHide: true,
    }).trim()
    cachedClientVersion = sha ? `${HARVESTER_VERSION_BASE}@${sha}` : HARVESTER_VERSION_BASE
  } catch {
    cachedClientVersion = HARVESTER_VERSION_BASE
  }
  return cachedClientVersion
}

function trySafeSelfFastForwardDetailed() {
  try {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const gitOpts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 4000, windowsHide: true }
    const branch = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], gitOpts).trim()
    if (branch !== 'main') return { ok: false, updated: false, reason: `branch_${branch}` }
    const dirty = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], gitOpts).trim()
    if (dirty) return { ok: false, updated: false, reason: 'working_tree_dirty' }
    const before = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short=7', 'HEAD'], gitOpts).trim()
    execFileSync('git', ['-C', repoRoot, 'pull', '--ff-only', '--quiet', 'origin', 'main'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 45_000,
      windowsHide: true,
    })
    const after = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short=7', 'HEAD'], gitOpts).trim()
    return { ok: true, updated: Boolean(before && after && before !== after), before, after, reason: before === after ? 'already_up_to_date' : 'updated' }
  } catch (err) {
    const stderr = String(err?.stderr || '').trim().replace(/\s+/g, ' ')
    const detail = stderr || String(err?.message || 'git_pull_failed')
    return { ok: false, updated: false, reason: detail.slice(0, 140) }
  }
}

async function pollAndExecuteRemoteCommand({
  homeDir = homedir(),
  serverUrl = '',
  userKey = '',
  fetchImpl = fetch,
} = {}) {
  const cfg = await readClientConfig(homeDir)
  const resolvedServer = cleanEnvValue(serverUrl || process.env.CAPITAL_AGENT_SERVER_URL || cfg.CAPITAL_AGENT_SERVER_URL).replace(/\/+$/, '')
  const resolvedKey = cleanEnvValue(userKey || process.env.CAPITAL_AGENT_USER_KEY || cfg.CAPITAL_AGENT_USER_KEY)
  const mode = cleanEnvValue(process.env.CAPITAL_AGENT_MODE || cfg.CAPITAL_AGENT_MODE).toLowerCase()
  if (mode === 'local' || !resolvedServer || !resolvedKey) return null
  const machineName = String(hostname() || 'unknown-host').trim()
  const machinePlatform = String(platform() || '').trim()

  const pollRes = await fetchImpl(
    `${resolvedServer}/api/experience/harvester/commands/poll?machine_name=${encodeURIComponent(machineName)}&platform=${encodeURIComponent(machinePlatform)}&client_version=${encodeURIComponent(getHarvesterClientVersion())}`,
    { headers: { 'x-user-key': resolvedKey, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) },
  ).catch(() => null)
  if (!pollRes || !pollRes.ok) return null
  const pollJson = await pollRes.json().catch(() => null)
  const cmd = pollJson?.data?.command
  if (!cmd || !['collect_now', 'self_update'].includes(cmd.action) || !cmd.id) return null

  const postProgress = async (progress) => {
    await fetchImpl(`${resolvedServer}/api/experience/harvester/commands/${encodeURIComponent(cmd.id)}/progress`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-key': resolvedKey },
      body: JSON.stringify({ machine_name: machineName, progress }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => {})
  }

  if (cmd.action === 'self_update') {
    await postProgress({ percent: 25, stage: 'updating', message: '客户端本机已接单，正在 git pull 拉取最新采集脚本...' })
    const upd = trySafeSelfFastForwardDetailed()
    const status = upd.ok ? 'completed' : 'failed'
    await postProgress({ percent: 90, stage: 'restarting', message: upd.updated ? `客户端本机已更新 ${upd.before} → ${upd.after}，准备重启...` : '客户端本机已是最新版' })
    await fetchImpl(`${resolvedServer}/api/experience/harvester/commands/${encodeURIComponent(cmd.id)}/ack`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-user-key': resolvedKey },
      body: JSON.stringify({ machine_name: machineName, status, result: { ...upd, progress: { percent: 100, stage: 'done' } } }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => {})
    return { commandId: cmd.id, action: 'self_update', status, result: upd, shouldRestart: upd.updated === true || hasDiskCodeChanged() }
  }

  const cmdLookback = Math.max(1, Math.min(3650, Number(cmd.params?.lookback_days || 14)))
  const cmdMax = Math.max(1, Math.min(40, Number(cmd.params?.max_per_pass || 10)))
  const cmdForce = cmd.params?.force_rescan === true
  let runStatus = 'completed'
  let runResult = {}
  try {
    runResult = await runHarvesterOnce({
      homeDir,
      serverUrl: resolvedServer,
      userKey: resolvedKey,
      lookbackDays: cmdLookback,
      maxPerPass: cmdMax,
      forceRescan: cmdForce,
      debounceActiveMs: 0,
      onProgress: postProgress,
      fetchImpl,
    })
    if (!runResult?.ok) runStatus = 'failed'
  } catch (err) {
    runStatus = 'failed'
    runResult = { ok: false, error: String(err?.message || err).slice(0, 200) }
  }

  await fetchImpl(`${resolvedServer}/api/experience/harvester/commands/${encodeURIComponent(cmd.id)}/ack`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-user-key': resolvedKey },
    body: JSON.stringify({
      machine_name: machineName,
      status: runStatus,
      result: { ...runResult, progress: { percent: 100, stage: runStatus === 'completed' ? 'done' : 'failed' } },
    }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {})
  return { commandId: cmd.id, action: 'collect_now', status: runStatus, result: runResult, shouldRestart: false }
}

function trySafeSelfFastForward() {
  return trySafeSelfFastForwardDetailed().updated === true
}

async function main() {
  const argv = process.argv.slice(2)
  const has = k => argv.includes(`--${k}`)
  const get = (k, d = '') => {
    const i = argv.indexOf(`--${k}`)
    return i >= 0 && argv[i + 1] ? argv[i + 1] : d
  }
  const intervalMs = Math.max(60_000, Number(get('interval', '300000')) || 300_000)
  const maxPerPass = Math.max(1, Math.min(40, Number(get('max-per-pass', '5')) || 5))
  const lookbackDays = Math.max(1, Math.min(3650, Number(get('lookback-days', '14')) || 14))
  const serverUrl = String(get('server', '')).trim().replace(/\/+$/, '')

  if (has('install-daemon')) return manageDaemon('install', { intervalMs, serverUrl, lookbackDays })
  if (has('uninstall-daemon')) return manageDaemon('uninstall')
  if (has('status')) return manageDaemon('status', { serverUrl })

  if (has('dry-run-file')) {
    const dryFiles = []
    for (let i = 0; i < argv.length; i += 1) {
      if (argv[i] === '--dry-run-file' && argv[i + 1]) dryFiles.push(argv[i + 1])
    }
    const allowHosts = String(get('allow-hosts', '')).split(',').map(s => s.trim()).filter(Boolean)
    const allowRepos = String(get('allow-repos', '')).split(',').map(s => s.trim()).filter(Boolean)
    const report = await dryRunHarvestFiles(dryFiles, {
      whitelist: { allowed_hosts: allowHosts, allowed_repo_paths: allowRepos },
    })
    console.log(JSON.stringify(report, null, 2))
    return
  }

  if (has('watch')) {
    try {
      const logDir = join(homedir(), '.capital-agent')
      mkdirSync(logDir, { recursive: true })
      writeFileSync(join(logDir, 'harvester.pid'), String(process.pid), 'utf8')
    } catch {}
  }

  const pollStepMs = 20_000
  const selfUpdateIntervalMs = 6 * 3600_000
  let lastSelfUpdateAt = Date.now()
  do {
    rotateLogIfLarge()
    try {
      const res = await runHarvesterOnce({
        serverUrl,
        lookbackDays,
        maxPerPass,
        debounceActiveMs: has('watch') ? ACTIVE_SESSION_DEBOUNCE_MS : 0,
      })
      console.log(JSON.stringify({ at: new Date().toISOString(), ...res }))
    } catch (err) {
      console.error(JSON.stringify({ at: new Date().toISOString(), ok: false, error: String(err?.message || err).slice(0, 200) }))
    }
    if (!has('watch')) break
    if (hasDiskCodeChanged()) {
      console.log(JSON.stringify({ at: new Date().toISOString(), diskCodeChanged: true, action: 'restarting_for_new_version' }))
      process.exit(0)
    }
    if (Date.now() - lastSelfUpdateAt >= selfUpdateIntervalMs) {
      lastSelfUpdateAt = Date.now()
      if (trySafeSelfFastForward() || hasDiskCodeChanged()) {
        console.log(JSON.stringify({ at: new Date().toISOString(), selfUpdated: true, action: 'restarting_for_new_version' }))
        process.exit(0)
      }
    }
    // Between full scheduled scans, poll every 20s for admin-triggered collect_now commands
    let waited = 0
    while (waited < intervalMs) {
      const step = Math.min(pollStepMs, intervalMs - waited)
      await new Promise(r => setTimeout(r, step))
      waited += step
      const executed = await pollAndExecuteRemoteCommand({ serverUrl }).catch(() => null)
      if (executed) {
        console.log(JSON.stringify({ at: new Date().toISOString(), remoteCommand: executed }))
        if (executed.shouldRestart) process.exit(0)
      }
    }
  } while (true)
}

const isMainModule = (() => {
  try {
    return realpathSync(resolve(process.argv[1] || '')) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(process.argv[1] || '') === resolve(fileURLToPath(import.meta.url))
  }
})()

if (isMainModule) {
  main()
}
