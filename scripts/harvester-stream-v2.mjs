#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname } from 'node:path'
import * as zlib from 'node:zlib'

const nativeZstdDecompress = typeof zlib.createZstdDecompress === 'function' ? zlib.createZstdDecompress : null

export const HARVESTER_V2_VERSION = 9

// ── Signal & classification regexes ─────────────────────────────────────────
const JIRA_KEY_RE = /\b([A-Z][A-Z0-9]{1,12}-\d{1,7})\b/g
const FILE_REF_RE = /[A-Za-z0-9_./-]+\.(?:java|kt|ts|tsx|js|mjs|cjs|py|go|sql|xml|ya?ml|sh|json)/g
const EXCEPTION_SIG_RE = /\b([A-Za-z0-9_]+(?:Exception|Error))\b(?:\s*:\s*([^\n]{4,120}))?/
const COMMIT_SHA_RE = /\b([0-9a-f]{40})\b/

const HUMAN_CORRECTION_RE = /(?:(?<!对)不对|不是这样|不能这么|不能直接|搞错了|理解错|方向不对|别这么|别改|别动|不要直接|不要改|先别|重新看|换个思路|不是这个|不应该|你漏了|其实不是|实际上是|错在|误判|不要用|别用|不能用|不行[，,。!！]|有问题[，,。!！])/i
const BUSINESS_CONSTRAINT_RE = /(?:业务上|业务规则|业务边界|口径|红线|禁止|绝对不能|必须|只能|老数据|历史数据|财务|对账|幂等|状态机|资金方|渠道|清结算|兜底|兼容|灰度|风控|开户|还款|额度|注销|首次交易|不能覆盖|不能按|要按|约定|原则)/i
const ROOT_CAUSE_RE = /(?:根因|根本原因|原因在于|定位到|排查发现|实际是因为|问题出在|fixed|root cause|bug|exception|stacktrace|timeout|503|502|500|NullPointer|IllegalState|OutOfBounds|SQLSyntax|Deadlock|Connection refused)/i
const VERIFIED_RE = /(?:验证通过|测试通过|已修复|已上线|回归通过|已合入|passed|0 failed|all green|verified|exit code 0|ok:\s*true|PR\s*#\d+)/i
const NEGATED_VERIFIED_RE = /(?:(?:未|未能|没有|没|不|并非|尚未|还没|仍未|失败|无法)\s*(?:验证通过|测试通过|回归通过|完全修复|修复|上线|通过|生效|验证)|(?:not|never|didn'?t|did\s+not|failed\s+to|hasn'?t|have\s+not)\s+(?:pass|passed|verify|verified|fix|fixed)|(?:验证|测试|单测|回归|构建|部署)\s*(?:失败|未通过|不通过|没通过)|(?:tests?|verification|build|deploy)\s+failed|\b0\s+passed\b)/i
const USER_REFUTE_VERIFIED_RE = /(?:还是报错|仍然报错|依然报错|没修好|未修好|没生效|不通过|未通过|没通过|验证失败|测试失败|回归失败|不对|搞错了|不是这样|推翻|回滚了|still\s+fail|not\s+fixed|still\s+broken|did\s+not\s+pass|didn'?t\s+pass)/i
const REJECTED_RE = /(?:否决|放弃|回退|回滚|不可行|行不通|失败了|还是报错|没生效|不采纳|revert|rolled back|failed)/i
const ENGINEERING_SIGNAL_RE = /(?:error|exception|stack|bug|fix|patch|commit|sql|select|update|docker|nginx|systemd|k8s|redis|mysql|postgres|rabbitmq|git|api|http|50[0-4]|40[0-9]|timeout|nullpointer|排查|报错|异常|修复|上线|发版|回滚|根因|日志|接口|配置|权限|数据库|代码|单测|回归|脚本|构建|部署|对账|额度|还款|绑卡|开户|注销|业务规则|口径)/i
const TEMP_COMMAND_ONLY_RE = /^(?:今天先别部署|先停一下|稍等|继续|好的|可以|ok|行|嗯|谢谢|收到|明白|没问题|再看看|等等|先这样)[。！!.？?\s]*$/i

const BOILERPLATE_PREFIX_RE = /^(?:#\s*AGENTS\.md|<(?:environment_context|permissions instructions|collaboration_mode|user_instructions|INSTRUCTIONS|TURN_ABORTED|turn_aborted|system_instruction|CONTEXT_SUMMARY|SYSTEM_MESSAGE|subagent_notification)|The following is a <SYSTEM_MESSAGE>|This session is being continued from a previous conversation that ran out of context)/i
const BASE64_BLOB_RE = /(?:data:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]{120,}|[A-Za-z0-9+/=]{300,})/g

const REDACT_RULES = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/glpat-[A-Za-z0-9_-]{12,}/g, '[REDACTED_GITLAB_TOKEN]'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_TOKEN]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_GITHUB_PAT]'],
  [/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]'],
  // Full-line & quoted-JSON redaction for HTTP auth & multi-field Cookie / Set-Cookie / custom token headers
  [/((?:["'](?:(?:set-)?cookie|authorization|proxy-authorization|x-auth-token|x-user-key|x-api-key|x-internal-token|private-token)["'])\s*:\s*["'])[^"'\r\n]+(["'])/gi, '$1[REDACTED_HEADER]$2'],
  [/^(\s*(?:(?:Set-)?Cookie|Authorization|Proxy-Authorization|X-Auth-Token|X-User-Key|X-Api-Key|X-Internal-Token|Private-Token)\s*:\s*)[^\r\n]+/gim, '$1[REDACTED_HEADER]'],
  [/(\b(?:(?:Set-)?Cookie|Authorization|Proxy-Authorization|X-Auth-Token|X-User-Key|X-Api-Key|X-Internal-Token|Private-Token)\s*:\s*)[^\r\n"'}]+/gi, '$1[REDACTED_HEADER]'],
  [/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED_TOKEN]'],
  [/Basic\s+[A-Za-z0-9+/=]{12,}/gi, 'Basic [REDACTED_BASIC_AUTH]'],
  [/([a-z][a-z0-9+.-]*:\/\/[^:\s/@"']+:)\S+?(@[^\s"']+)/gi, '$1[REDACTED]$2'],
  // Matches both key=val AND JSON "password": "val" / 'secret': 'val'
  [/((?:["']?(?:password|passwd|pwd|secret|app_?secret|client_?secret|private_?key|token|access_?token|refresh_?token|auth_?token|api[_-]?key|access[_-]?key|secret[_-]?key|cookie|set-cookie|authorization|x-auth-token|x-user-key|x-api-key|db_?pass|mysql_?pwd|redis_?pwd|jdbc_?password)["']?)\s*[:=]\s*["']?)[^\r\n"';}{\\]+/gi, '$1[REDACTED]'],
  [/(?<![0-9])1[3-9]\d{9}(?![0-9])/g, '[REDACTED_PHONE]'],
  [/(?<![0-9])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9])/g, '[REDACTED_IDNO]'],
]

export function redactText(input = '') {
  let out = String(input || '').replace(BASE64_BLOB_RE, '[OMITTED_BLOB]')
  for (const [re, rep] of REDACT_RULES) out = out.replace(re, rep)
  return out
}

export function sanitizeEpisodePayload(item = {}) {
  return {
    ...item,
    excerpt: redactText(item.excerpt || ''),
    humanCorrections: (Array.isArray(item.humanCorrections) ? item.humanCorrections : []).map(x => redactText(x)),
    businessConstraints: (Array.isArray(item.businessConstraints) ? item.businessConstraints : []).map(x => redactText(x)),
  }
}

// ── File identity (survives rename / archive to archived_sessions) ──────────
export function computeFileIdentity(filePath) {
  const st = statSync(filePath)
  const fd = openSync(filePath, 'r')
  try {
    const sampleSize = Math.min(1024, Math.max(0, st.size))
    const buf = Buffer.alloc(sampleSize)
    if (sampleSize > 0) readSync(fd, buf, 0, sampleSize, 0)
    const headHash = createHash('sha256').update(buf).digest('hex').slice(0, 16)
    return {
      identity: `${headHash}:${st.ino || 0}`,
      headHash,
      ino: Number(st.ino || 0),
      size: Number(st.size || 0),
      mtimeMs: Number(st.mtimeMs || 0),
    }
  } finally {
    closeSync(fd)
  }
}

// Pre-allocated Buffers for zero-UTF8-allocation fast skip on >94% of 650MiB noise lines
const SKIP_LINE_BUFS = [
  Buffer.from('"token_count"'),
  Buffer.from('"token_usage_record"'),
  Buffer.from('"world_state"'),
  Buffer.from('"compacted"'),
  Buffer.from('"item_completed"'),
  Buffer.from('"custom_tool_call_output"'),
  Buffer.from('"function_call_output"'),
  Buffer.from('"thread_settings_applied"'),
  Buffer.from('"inter_agent_communication_metadata"'),
  Buffer.from('"encrypted_content"'),
  Buffer.from('"type":"reasoning"'),
]

function fastShouldSkipBuffer(lineBuf) {
  for (let i = 0; i < SKIP_LINE_BUFS.length; i += 1) {
    if (lineBuf.includes(SKIP_LINE_BUFS[i])) return true
  }
  return false
}

// ── Fast pre-filter before JSON.parse (skips >94% of 650MiB noise bytes!) ───
function shouldParseCodexLine(line) {
  // Explicitly skip massive high-volume telemetry/output/reasoning lines
  if (
    line.includes('"token_count"')
    || line.includes('"token_usage_record"')
    || line.includes('"world_state"')
    || line.includes('"compacted"')
    || line.includes('"item_completed"')
    || line.includes('"custom_tool_call_output"')
    || line.includes('"function_call_output"')
    || line.includes('"thread_settings_applied"')
    || line.includes('"inter_agent_communication_metadata"')
  ) {
    return false
  }
  if (
    line.includes('"session_meta"')
    || line.includes('"turn_context"')
    || line.includes('"type":"message"')
    || line.includes('"type": "message"')
    || line.includes('"type":"agent_message"')
    || line.includes('"type": "agent_message"')
  ) {
    return true
  }
  // Only parse tool calls that actually modify files or commit to git (skips read-only ls/sed/cat/wait calls!)
  if (line.includes('"custom_tool_call"') || line.includes('"function_call"')) {
    return (
      line.includes('apply_patch')
      || line.includes('edit_file')
      || line.includes('write_file')
      || line.includes('git commit')
      || line.includes('Update File:')
      || line.includes('Add File:')
    )
  }
  return false
}

function shouldParseClaudeLine(line) {
  return (
    line.includes('"type":"user"')
    || line.includes('"type": "user"')
    || line.includes('"type":"assistant"')
    || line.includes('"type": "assistant"')
  )
}

function extractMessageText(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    if (typeof item.text === 'string' && item.text.trim()) {
      parts.push(item.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function stripBoilerplateText(text = '') {
  let clean = String(text || '').trim()
  if (!clean) return ''
  // Extract user request if wrapped in <USER_REQUEST>...</USER_REQUEST>
  const reqMatch = clean.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/)
  if (reqMatch && reqMatch[1]) clean = reqMatch[1].trim()
  // Unwrap Codex interactive question reply widget into plain human answer
  if (clean.startsWith('<send_user_message_question_reply>')) {
    const inner = clean.replace(/^<send_user_message_question_reply>\s*/i, '').replace(/\s*<\/send_user_message_question_reply>$/i, '').trim()
    try {
      const arr = JSON.parse(inner)
      if (Array.isArray(arr)) {
        const answers = arr
          .map(x => {
            const q = String(x?.question || '').trim()
            const a = Array.isArray(x?.answers) ? x.answers.join(' / ') : String(x?.answer || x?.selectedOption || '').trim()
            return a ? (q ? `${q.slice(0, 80)} → ${a}` : a) : ''
          })
          .filter(Boolean)
        clean = answers.join('\n').trim()
      }
    } catch {
      clean = ''
    }
  }
  if (!clean || BOILERPLATE_PREFIX_RE.test(clean)) return ''
  if (clean.includes('<permissions instructions>') || clean.includes('<environment_context>')) {
    clean = clean
      .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/g, '')
      .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '')
      .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/g, '')
      .trim()
  }
  return clean
}

function extractToolFileHints(payload = {}) {
  const name = String(payload?.name || '').toLowerCase()
  const raw = String(payload?.input || payload?.arguments || '')
  if (!raw) return { files: [], commitHint: '' }
  const isEditOrGit = /patch|edit|write|exec|shell|bash|run_command|terminal/.test(name)
  if (!isEditOrGit) return { files: [], commitHint: '' }
  // Decode both single- and double-escaped newlines inside tool JSON/JS inputs
  const slice = raw.slice(0, 4000).replace(/\\+r?\\+n/g, '\n')
  const cleanFilePath = (rawPath) => {
    let p = String(rawPath || '').trim().split(/[\\"'`\s]/)[0] || ''
    // Strip local machine home/worktree prefix to keep clean repo-relative paths (and no local username!)
    p = p.replace(/^\/(?:private\/)?(?:Users|home)\/[^/]+\/(?:Desktop\/[^/]+\/|\.codex\/worktrees\/[^/]+\/|[^/]+\/)/, '')
    p = p.replace(/^\/(?:private\/)?tmp\/[^/]+\//, '')
    if (!p || p.length > 160 || p.includes('${') || p.startsWith('***') || !/\.[a-z0-9]{1,8}$/i.test(p)) return ''
    return p
  }
  const files = []
  const patchMatches = slice.matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*([^\n\r\\"'`\s]{2,240})/g)
  for (const m of patchMatches) {
    const p = cleanFilePath(m[1])
    if (p) files.push(p)
  }
  if (files.length === 0 && /git\s+(?:add|commit|diff)|edit_file|write_file/.test(slice)) {
    const refs = slice.match(FILE_REF_RE) || []
    for (const r of refs.slice(0, 8)) {
      const p = cleanFilePath(r)
      if (p) files.push(p)
    }
  }
  const commitMatch = slice.match(/git\s+commit\b[^"'\n]*-m\s+["']([^"'\n]{4,140})["']/)
  return {
    files: [...new Set(files)].slice(0, 10),
    commitHint: commitMatch ? commitMatch[1].trim() : '',
  }
}

// ── Layer 1: True byte-offset streaming reader (bounded memory, partial-line safe) ──
export async function streamParseSessionDelta({
  filePath,
  kind = 'codex',
  startOffset = 0,
  existingMeta = null,
  maxBytesPerPass = 0, // 0 = read to EOF in streaming chunks
  maxEventsPerBatch = 12_000, // pause cleanly at byte boundary instead of dropping events!
} = {}) {
  const isZst = String(filePath || '').toLowerCase().endsWith('.jsonl.zst')
  const st = statSync(filePath)
  let safeStart = isZst ? 0 : Number(startOffset || 0)
  let truncatedReset = false
  if (!isZst && (safeStart < 0 || safeStart > st.size)) {
    safeStart = 0
    truncatedReset = true
  }

  const meta = {
    sessionId: existingMeta?.sessionId || '',
    cwd: existingMeta?.cwd || '',
    currentCwd: existingMeta?.currentCwd || existingMeta?.cwd || '',
    repoUrl: existingMeta?.repoUrl || '',
    branch: existingMeta?.branch || '',
    commitSha: existingMeta?.commitSha || '',
    sourceType: existingMeta?.sourceType || '',
    isInternalSubagent: Boolean(existingMeta?.isInternalSubagent),
    isNonInteractiveExec: Boolean(existingMeta?.isNonInteractiveExec),
    clientType: kind,
  }
  let liveCwd = meta.currentCwd || meta.cwd || ''

  const events = []
  const batchEventCap = isZst ? 0 : Math.max(0, Number(maxEventsPerBatch || 0))
  let batchPaused = false
  const stats = {
    bytesRead: 0,
    totalLines: 0,
    parsedLines: 0,
    skippedFastLines: 0,
    droppedOverflowEvents: 0,
    batchPaused: false,
    trailingPartialBytes: 0,
    truncatedReset,
    compressedZst: isZst,
    abortedEarlyReason: '',
  }

  const pushEvent = (ev) => {
    events.push(ev)
    // Never silently drop events with events.shift()! On plain JSONL, pause cleanly at exact
    // byte offset once batchEventCap is reached so caller flushes Episodes and resumes seamlessly.
    if (batchEventCap > 0 && events.length >= batchEventCap) {
      batchPaused = true
      stats.batchPaused = true
    }
  }

  if (!isZst && safeStart >= st.size) {
    return {
      meta,
      events,
      stats,
      nextReadOffset: safeStart,
      eofReached: true,
    }
  }

  const endByte = (!isZst && maxBytesPerPass > 0)
    ? Math.min(st.size - 1, safeStart + maxBytesPerPass - 1)
    : st.size - 1

  let currentOffset = safeStart
  let leftoverChunks = []
  let leftoverLen = 0
  let abortEarly = false
  let activeStream = null
  const MAX_SINGLE_LINE_BYTES = 2 * 1024 * 1024 // Skip single monster >2MiB lines safely

  const processCompleteLine = (lineBuf) => {
    stats.totalLines += 1
    if (lineBuf.length < 10 || lineBuf.length > MAX_SINGLE_LINE_BYTES) {
      stats.skippedFastLines += 1
      return
    }
    if (kind === 'codex' && fastShouldSkipBuffer(lineBuf)) {
      stats.skippedFastLines += 1
      return
    }
    const line = lineBuf.toString('utf8').trim()
    if (!line || line[0] !== '{') {
      stats.skippedFastLines += 1
      return
    }
    const want = kind === 'claude' ? shouldParseClaudeLine(line) : shouldParseCodexLine(line)
    if (!want) {
      stats.skippedFastLines += 1
      return
    }
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      return
    }
    stats.parsedLines += 1
    const ts = obj.timestamp ? (Date.parse(obj.timestamp) || 0) : 0

    if (kind === 'claude') {
      if (obj.cwd) {
        if (!meta.cwd) meta.cwd = String(obj.cwd)
        liveCwd = String(obj.cwd)
        meta.currentCwd = liveCwd
      }
      if (obj.gitBranch && !meta.branch) meta.branch = String(obj.gitBranch)
      const role = obj.type === 'user' ? 'user' : (obj.type === 'assistant' ? 'assistant' : '')
      if (!role) return
      const text = stripBoilerplateText(extractMessageText(obj.message?.content))
      if (!text || text.length < 4) return
      pushEvent({
        kind: role === 'user' ? 'user_turn' : 'assistant_turn',
        role,
        text: text.slice(0, role === 'user' ? 2400 : 2800),
        ts,
        cwd: String(obj.cwd || liveCwd || meta.cwd || ''),
      })
      return
    }

    // Codex rollout format
    if (obj.type === 'session_meta') {
      const p = obj.payload || {}
      if (p.id) meta.sessionId = String(p.id)
      if (p.cwd) {
        meta.cwd = String(p.cwd)
        if (!liveCwd) {
          liveCwd = meta.cwd
          meta.currentCwd = liveCwd
        }
      }
      if (p.git?.repository_url) meta.repoUrl = String(p.git.repository_url)
      if (p.git?.branch) meta.branch = String(p.git.branch)
      if (p.git?.commit_hash) meta.commitSha = String(p.git.commit_hash)
      if (typeof p.source === 'string') {
        meta.sourceType = p.source
        if (p.source.toLowerCase() === 'exec') {
          meta.isNonInteractiveExec = true
          stats.abortedEarlyReason = 'exec_session'
          abortEarly = true
          try { activeStream?.destroy() } catch {}
        }
      } else if (p.source && typeof p.source === 'object' && p.source.subagent) {
        meta.sourceType = 'subagent'
        meta.isInternalSubagent = true
        stats.abortedEarlyReason = 'subagent_session'
        abortEarly = true
        try { activeStream?.destroy() } catch {}
      }
      return
    }

    if (obj.type === 'turn_context') {
      const nextCwd = String(obj.payload?.cwd || '').trim()
      if (nextCwd) {
        if (!meta.cwd) meta.cwd = nextCwd
        liveCwd = nextCwd
        meta.currentCwd = liveCwd
        pushEvent({ kind: 'turn_context', cwd: nextCwd, ts })
      }
      return
    }

    if (obj.type === 'response_item') {
      const p = obj.payload || {}
      if (p.type === 'message' || p.type === 'agent_message') {
        const role = p.type === 'agent_message' ? 'assistant' : String(p.role || '')
        if (!['user', 'assistant'].includes(role)) return
        // Skip internal developer/commentary chatter if marked commentary and huge
        if (role === 'assistant' && p.phase === 'commentary' && !p.channel) return
        const rawText = p.type === 'agent_message' ? String(p.message || p.text || '') : extractMessageText(p.content)
        const text = stripBoilerplateText(rawText)
        if (!text || text.length < 4) return
        // Skip massive machine-pasted dumps from user (>5000 chars with no short guidance)
        if (role === 'user' && text.length > 5000 && !HUMAN_CORRECTION_RE.test(text.slice(0, 600))) return
        pushEvent({
          kind: role === 'user' ? 'user_turn' : 'assistant_turn',
          role,
          text: text.slice(0, role === 'user' ? 2400 : 2800),
          ts,
          cwd: liveCwd || meta.cwd,
        })
        return
      }
      if (p.type === 'custom_tool_call' || p.type === 'function_call') {
        const hint = extractToolFileHints(p)
        if (hint.files.length > 0 || hint.commitHint) {
          pushEvent({
            kind: 'code_change_hint',
            files: hint.files,
            commitHint: hint.commitHint,
            ts,
            cwd: liveCwd || meta.cwd,
          })
        }
      }
    }
  }

  await new Promise((resolvePromise, rejectPromise) => {
    let rawStream = null
    let zstdProc = null
    let dataStream = null

    let zstdStdoutEnded = false
    let zstdProcDone = false
    let zstdExitCode = 0
    let zstdStderr = ''
    let settled = false
    const finishOk = () => { if (!settled) { settled = true; resolvePromise() } }
    const finishErr = (err) => { if (!settled) { settled = true; rejectPromise(err) } }
    const maybeFinishZstd = () => {
      if (!zstdStdoutEnded || !zstdProcDone) return
      if (!abortEarly && !batchPaused && zstdExitCode && zstdExitCode !== 0) {
        finishErr(new Error(`zstd_decompress_failed:${zstdExitCode}:${zstdStderr.trim()}`))
      } else {
        finishOk()
      }
    }

    if (isZst) {
      if (nativeZstdDecompress) {
        rawStream = createReadStream(filePath, { highWaterMark: 128 * 1024 })
        const decomp = nativeZstdDecompress()
        rawStream.on('error', (err) => { if (!abortEarly && !batchPaused) finishErr(err) })
        dataStream = rawStream.pipe(decomp)
      } else {
        // Fallback for older Node (<22.15) if system `zstd` CLI is installed
        zstdProc = spawn('zstd', ['-dc', filePath], { stdio: ['ignore', 'pipe', 'pipe'] })
        zstdProc.stderr?.on('data', d => { zstdStderr += d.toString('utf8').slice(0, 200) })
        zstdProc.on('error', () => {
          stats.abortedEarlyReason = 'zstd_unsupported'
          finishOk()
        })
        zstdProc.on('close', (code) => {
          zstdExitCode = Number(code || 0)
          zstdProcDone = true
          maybeFinishZstd()
        })
        dataStream = zstdProc.stdout
      }
    } else {
      rawStream = createReadStream(filePath, {
        start: safeStart,
        end: endByte,
        highWaterMark: 256 * 1024,
      })
      dataStream = rawStream
    }

    activeStream = {
      destroy() {
        try { rawStream?.destroy() } catch {}
        try { dataStream?.destroy() } catch {}
        try { zstdProc?.kill('SIGKILL') } catch {}
      },
    }

    dataStream.on('data', (chunk) => {
      if (abortEarly || batchPaused) return
      stats.bytesRead += chunk.length
      let lineStart = 0
      while (lineStart < chunk.length && !abortEarly && !batchPaused) {
        const nlIdx = chunk.indexOf(0x0a, lineStart) // '\n'
        if (nlIdx === -1) break
        const seg = chunk.subarray(lineStart, nlIdx)
        if (leftoverLen > 0) {
          leftoverChunks.push(seg)
          const fullLine = Buffer.concat(leftoverChunks, leftoverLen + seg.length)
          leftoverChunks = []
          leftoverLen = 0
          processCompleteLine(fullLine)
          currentOffset += fullLine.length + 1
        } else {
          processCompleteLine(seg)
          currentOffset += seg.length + 1
        }
        lineStart = nlIdx + 1
      }
      if (abortEarly || batchPaused) {
        activeStream?.destroy()
        return
      }
      if (lineStart < chunk.length) {
        const tail = Buffer.from(chunk.subarray(lineStart))
        leftoverLen += tail.length
        if (leftoverLen > MAX_SINGLE_LINE_BYTES * 2) {
          currentOffset += leftoverLen
          leftoverChunks = []
          leftoverLen = 0
        } else {
          leftoverChunks.push(tail)
        }
      }
    })
    dataStream.on('error', (err) => {
      if (abortEarly || batchPaused) finishOk()
      else finishErr(err)
    })
    dataStream.on('close', () => {
      if (abortEarly || batchPaused) finishOk()
    })
    dataStream.on('end', () => {
      if (zstdProc) {
        zstdStdoutEnded = true
        maybeFinishZstd()
      } else {
        finishOk()
      }
    })
  })

  if (abortEarly) {
    return {
      meta,
      events: [],
      stats,
      nextReadOffset: st.size,
      eofReached: true,
    }
  }

  if (batchPaused) {
    // Stopped cleanly at an exact line boundary; caller will aggregate this batch and continue from currentOffset!
    return {
      meta,
      events,
      stats,
      nextReadOffset: currentOffset,
      eofReached: currentOffset >= st.size,
    }
  }

  // Trailing incomplete line (no '\n' yet — writer may still be flushing):
  const eofReached = isZst ? true : (safeStart + stats.bytesRead) >= st.size
  if (leftoverLen > 0) {
    const leftover = Buffer.concat(leftoverChunks, leftoverLen)
    const fileIdleMs = Date.now() - st.mtimeMs
    let consumed = false
    if (eofReached && (isZst || fileIdleMs > 30_000) && leftover.length <= MAX_SINGLE_LINE_BYTES) {
      const maybeText = leftover.toString('utf8').trim()
      if (maybeText.startsWith('{') && maybeText.endsWith('}')) {
        try {
          JSON.parse(maybeText)
          processCompleteLine(leftover)
          currentOffset += leftover.length
          consumed = true
        } catch {}
      }
    }
    if (!consumed && !isZst) {
      stats.trailingPartialBytes = leftover.length
    }
  }

  return {
    meta,
    events,
    stats,
    // For immutable .jsonl.zst archives, advance watermark to compressed file size once read cleanly
    nextReadOffset: isZst ? st.size : currentOffset,
    eofReached,
  }
}

// ── Layer 2 & 3: Episode aggregation (problem-centric, not 24-turn slicing) ──
const NON_JIRA_PREFIXES = new Set([
  'SHA', 'MD', 'UTF', 'ISO', 'HTTP', 'HTTPS', 'TLS', 'SSL', 'AES', 'RSA', 'HMAC', 'JWT',
  'RFC', 'ERR', 'EXIT', 'CPU', 'RAM', 'TCP', 'UDP', 'DNS', 'SQL', 'API', 'SDK', 'CLI',
  'ADR', 'PR', 'MR', 'V1', 'V2', 'P0', 'P1', 'P2', 'L0', 'L1', 'L2', 'L3', 'ES', 'EC',
])

function extractJiraKeys(text = '') {
  const out = new Set()
  for (const m of String(text || '').matchAll(JIRA_KEY_RE)) {
    const key = m[1]
    const prefix = key.split('-')[0]
    if (prefix.length >= 2 && !NON_JIRA_PREFIXES.has(prefix)) {
      out.add(key)
    }
  }
  return [...out]
}

function extractFiles(text = '') {
  return [...new Set((String(text || '').match(FILE_REF_RE) || []).map(f => basename(f)).slice(0, 12))]
}

function extractExceptionName(text = '') {
  const m = String(text || '').match(EXCEPTION_SIG_RE)
  return m ? m[1] : ''
}

function shareAny(setA, arrB) {
  for (const item of arrB) {
    if (setA.has(item)) return true
  }
  return false
}

function makeEmptyEpisode(index, cwd = '', ts = 0) {
  return {
    index,
    cwd,
    startTs: ts,
    endTs: ts,
    turns: [],
    changedFiles: new Set(),
    commitHints: [],
    jiraKeys: new Set(),
    exceptionNames: new Set(),
    referencedFiles: new Set(),
  }
}

function hydratePendingEpisode(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.turns) || raw.turns.length === 0) return null
  return {
    index: 0,
    cwd: String(raw.cwd || ''),
    startTs: Number(raw.startTs || 0),
    endTs: Number(raw.endTs || 0),
    turns: raw.turns.slice(-24).map(t => ({
      role: t.role === 'assistant' ? 'assistant' : 'user',
      text: String(t.text || '').slice(0, 2400),
      ts: Number(t.ts || 0),
    })),
    changedFiles: new Set(Array.isArray(raw.changedFiles) ? raw.changedFiles.slice(0, 15) : []),
    commitHints: Array.isArray(raw.commitHints) ? raw.commitHints.slice(0, 5) : [],
    jiraKeys: new Set(Array.isArray(raw.jiraKeys) ? raw.jiraKeys.slice(0, 5) : []),
    exceptionNames: new Set(Array.isArray(raw.exceptionNames) ? raw.exceptionNames.slice(0, 5) : []),
    referencedFiles: new Set(Array.isArray(raw.referencedFiles) ? raw.referencedFiles.slice(0, 15) : []),
  }
}

function serializePendingEpisode(ep) {
  if (!ep || !Array.isArray(ep.turns) || ep.turns.length === 0) return null
  return {
    cwd: String(ep.cwd || ''),
    startTs: Number(ep.startTs || 0),
    endTs: Number(ep.endTs || 0),
    turns: ep.turns.slice(-24).map(t => ({
      role: t.role,
      text: redactText(String(t.text || '').slice(0, 2400)),
      ts: Number(t.ts || 0),
    })),
    changedFiles: [...(ep.changedFiles || [])].slice(0, 15),
    commitHints: [...new Set(ep.commitHints || [])].slice(0, 5),
    jiraKeys: [...(ep.jiraKeys || [])].slice(0, 5),
    exceptionNames: [...(ep.exceptionNames || [])].slice(0, 5),
    referencedFiles: [...(ep.referencedFiles || [])].slice(0, 15),
  }
}

function finalizeEpisodeShape(ep, idx) {
  return {
    index: idx,
    cwd: ep.cwd,
    startTs: ep.startTs,
    endTs: ep.endTs,
    turns: ep.turns,
    changedFiles: [...ep.changedFiles].slice(0, 15),
    commitHints: [...new Set(ep.commitHints)].slice(0, 5),
    jiraKeys: [...ep.jiraKeys].slice(0, 5),
    exceptionNames: [...ep.exceptionNames].slice(0, 5),
    referencedFiles: [...ep.referencedFiles].slice(0, 15),
  }
}

/**
 * Incremental Episode aggregator: hydrates an unfinished pendingEpisode from the prior
 * harvest pass so cross-pass conversations (e.g. user correction in Pass 1, AI reply in Pass 2)
 * are NEVER dropped when readOffset advances.
 */
export function aggregateEventsIncremental(events = [], {
  initialCwd = '',
  initialPendingEpisode = null,
  idleSplitMs = 45 * 60_000,
  maxTurnsPerEpisode = 32,
} = {}) {
  const closedEpisodes = []
  let current = hydratePendingEpisode(initialPendingEpisode)
  let activeCwd = current?.cwd || initialCwd || ''

  const closeCurrent = () => {
    if (current && current.turns.length >= 2) {
      closedEpisodes.push(current)
    }
    current = null
  }

  for (const ev of Array.isArray(events) ? events : []) {
    if (ev.kind === 'turn_context') {
      const nextCwd = String(ev.cwd || '').trim()
      if (nextCwd && activeCwd && nextCwd !== activeCwd) {
        // Explicit workspace/repo directory switch -> close previous Episode cleanly
        closeCurrent()
      }
      if (nextCwd) activeCwd = nextCwd
      continue
    }

    if (ev.kind === 'code_change_hint') {
      const evCwd = String(ev.cwd || activeCwd || '')
      if (current && evCwd && current.cwd && evCwd !== current.cwd) {
        closeCurrent()
      }
      if (!current) current = makeEmptyEpisode(closedEpisodes.length, evCwd, ev.ts || 0)
      for (const f of ev.files || []) {
        current.changedFiles.add(f)
        current.referencedFiles.add(basename(f))
      }
      if (ev.commitHint) current.commitHints.push(ev.commitHint)
      if (ev.ts) current.endTs = ev.ts
      continue
    }

    if (ev.kind !== 'user_turn' && ev.kind !== 'assistant_turn') continue
    const turnTs = Number(ev.ts || 0)
    const turnCwd = String(ev.cwd || activeCwd || '')
    const turnJiras = extractJiraKeys(ev.text)
    const turnFiles = extractFiles(ev.text)
    const turnExc = extractExceptionName(ev.text)

    if (current && turnCwd && current.cwd && turnCwd !== current.cwd) {
      closeCurrent()
    } else if (ev.kind === 'user_turn' && current && current.turns.length >= 2) {
      const gapMs = (turnTs > 0 && current.endTs > 0) ? (turnTs - current.endTs) : 0
      const hasNewDistinctJira = turnJiras.length > 0 && current.jiraKeys.size > 0 && !shareAny(current.jiraKeys, turnJiras)
      const continuesSameTopic = (
        (turnJiras.length > 0 && shareAny(current.jiraKeys, turnJiras))
        || (turnFiles.length > 0 && shareAny(current.referencedFiles, turnFiles))
        || (turnExc && current.exceptionNames.has(turnExc))
      )
      const idleBoundary = gapMs >= idleSplitMs && !continuesSameTopic
      const sizeBoundary = current.turns.length >= maxTurnsPerEpisode && !HUMAN_CORRECTION_RE.test(ev.text)

      if (hasNewDistinctJira || idleBoundary || sizeBoundary) {
        closeCurrent()
      }
    }

    if (!current) current = makeEmptyEpisode(closedEpisodes.length, turnCwd, turnTs)
    if (!current.startTs && turnTs) current.startTs = turnTs
    if (turnTs) current.endTs = turnTs
    if (!current.cwd && turnCwd) current.cwd = turnCwd
    current.turns.push({ role: ev.role, text: ev.text, ts: turnTs })
    for (const j of turnJiras) current.jiraKeys.add(j)
    for (const f of turnFiles) current.referencedFiles.add(f)
    if (turnExc) current.exceptionNames.add(turnExc)
  }

  // Keep `current` as pendingEpisode for cross-pass continuity; ALSO emit it as a candidate
  // episode if it already has both user + assistant turns (>= 2 turns), so completed exchanges
  // are harvested promptly while later follow-up corrections still extend it into a new contentHash!
  let nextPendingEpisode = null
  const emitCandidates = [...closedEpisodes]
  if (current) {
    const hasUser = current.turns.some(t => t.role === 'user')
    const hasAssistant = current.turns.some(t => t.role === 'assistant')
    if (current.turns.length >= 2 && hasUser && hasAssistant) {
      emitCandidates.push(current)
      // Preserve tail of active episode in case user follows up with a correction on next pass
      nextPendingEpisode = serializePendingEpisode(current)
    } else {
      // Incomplete 1-turn or single-role buffer (e.g. user correction waiting for AI reply!)
      nextPendingEpisode = serializePendingEpisode(current)
    }
  }

  // Cross-time Episode linkage: ONLY merge same-Jira episodes when cwd/workspace identity ALSO matches!
  // Never mix conversations from two different repositories even if they mention the same Jira key.
  const merged = []
  const byRepoJira = new Map()
  for (const ep of emitCandidates) {
    const primaryJira = [...ep.jiraKeys][0] || ''
    const repoKey = String(ep.cwd || '').trim().toLowerCase()
    const mergeKey = primaryJira ? `${repoKey}::${primaryJira}` : ''
    if (mergeKey && byRepoJira.has(mergeKey)) {
      const target = byRepoJira.get(mergeKey)
      if (target.turns.length + ep.turns.length <= 60) {
        target.turns.push(...ep.turns)
        target.endTs = Math.max(target.endTs, ep.endTs)
        for (const f of ep.changedFiles) target.changedFiles.add(f)
        for (const f of ep.referencedFiles) target.referencedFiles.add(f)
        for (const e of ep.exceptionNames) target.exceptionNames.add(e)
        target.commitHints.push(...ep.commitHints)
        continue
      }
    }
    if (mergeKey) byRepoJira.set(mergeKey, ep)
    merged.push(ep)
  }

  return {
    episodes: merged.map((ep, idx) => finalizeEpisodeShape(ep, idx)),
    pendingEpisode: nextPendingEpisode,
  }
}

export function aggregateEventsIntoEpisodes(events = [], options = {}) {
  return aggregateEventsIncremental(events, options).episodes
}

function hasPositiveVerification(text = '') {
  const clauses = String(text || '').split(/[。！？!\n;；]+/).map(s => s.trim()).filter(Boolean)
  let positive = false
  for (const clause of clauses) {
    if (NEGATED_VERIFIED_RE.test(clause)) {
      positive = false
    } else if (VERIFIED_RE.test(clause)) {
      positive = true
    }
  }
  return positive
}

// ── Layer 4: 5-slot structured episode formatter + L0 value scorer ──────────
export function scoreAndFormatEpisode(ep, { maxChars = 8500, sourceRepo = '', relatedRepos = [] } = {}) {
  const turns = Array.isArray(ep?.turns) ? ep.turns : []
  if (turns.length < 2) return null

  const userTurns = turns.filter(t => t.role === 'user')
  const assistantTurns = turns.filter(t => t.role === 'assistant')
  if (userTurns.length === 0 || assistantTurns.length === 0) return null

  const humanCorrections = []
  const businessConstraints = []
  const problemLines = []
  const rootCauseLines = []
  const resolutionLines = []
  const rejectedLines = []
  let lastVerifiedTurnIdx = -1

  for (let i = 0; i < turns.length; i += 1) {
    const t = turns[i]
    const txt = String(t.text || '').trim()
    if (!txt) continue

    if (t.role === 'user') {
      if (TEMP_COMMAND_ONLY_RE.test(txt)) continue
      const isCorrection = HUMAN_CORRECTION_RE.test(txt) && txt.length >= 10
      const isBizRule = BUSINESS_CONSTRAINT_RE.test(txt) && txt.length >= 12
      // If a later user turn refutes or corrects an earlier AI verification claim, revoke verified_outcome!
      if (lastVerifiedTurnIdx >= 0 && (isCorrection || NEGATED_VERIFIED_RE.test(txt) || USER_REFUTE_VERIFIED_RE.test(txt))) {
        lastVerifiedTurnIdx = -1
      }
      if (isCorrection) {
        const nextAi = turns[i + 1]?.role === 'assistant' ? String(turns[i + 1].text || '').slice(0, 320) : ''
        humanCorrections.push({ user: txt.slice(0, 700), aiFollowup: nextAi })
      }
      if (isBizRule && !isCorrection) {
        businessConstraints.push(txt.slice(0, 600))
      }
      if (i <= 2 || (!isCorrection && !isBizRule && problemLines.length < 2)) {
        problemLines.push(txt.slice(0, 600))
      }
    } else {
      if (REJECTED_RE.test(txt) && rejectedLines.length < 3) {
        rejectedLines.push(txt.slice(0, 500))
      }
      if (ROOT_CAUSE_RE.test(txt)) {
        rootCauseLines.push(txt.slice(0, 700))
      }
      const posVerified = hasPositiveVerification(txt)
      if (posVerified) {
        lastVerifiedTurnIdx = i
      } else if (NEGATED_VERIFIED_RE.test(txt)) {
        lastVerifiedTurnIdx = -1
      }
      if (posVerified || i >= turns.length - 2) {
        resolutionLines.push(txt.slice(0, 750))
      }
    }
  }

  // Compute deterministic L0 value score (zero LLM cost)
  let valueScore = 0
  const scoreReasons = []
  if (humanCorrections.length > 0) { valueScore += 30; scoreReasons.push(`human_correction:${humanCorrections.length}`) }
  if (businessConstraints.length > 0) { valueScore += 30; scoreReasons.push(`business_constraint:${businessConstraints.length}`) }
  if (rootCauseLines.length > 0 || (ep.exceptionNames?.length || 0) > 0) { valueScore += 25; scoreReasons.push('root_cause_or_exception') }
  if (rejectedLines.length > 0) { valueScore += 15; scoreReasons.push('rejected_approach') }
  if (lastVerifiedTurnIdx >= 0) { valueScore += 20; scoreReasons.push('verified_outcome') }
  if ((ep.changedFiles?.length || 0) > 0 || (ep.commitHints?.length || 0) > 0) { valueScore += 15; scoreReasons.push('code_changed') }
  if ((ep.jiraKeys?.length || 0) > 0) { valueScore += 10; scoreReasons.push('jira_linked') }

  // Allocate independent character budgets per slot so human corrections are NEVER dropped
  const clampJoin = (items, budget) => {
    const out = []
    let used = 0
    for (const item of items) {
      const s = String(item || '').trim()
      if (!s) continue
      if (used + s.length + 4 > budget) {
        const rem = budget - used - 4
        if (rem > 80) out.push(s.slice(0, rem) + '…')
        break
      }
      out.push(s)
      used += s.length + 4
    }
    return out.join('\n- ')
  }

  const corrBudget = Math.floor(maxChars * 0.35)
  const probBudget = Math.floor(maxChars * 0.25)
  const resBudget = Math.floor(maxChars * 0.25)
  const rejBudget = Math.floor(maxChars * 0.12)

  const sections = []
  if (sourceRepo || relatedRepos.length > 0 || ep.jiraKeys?.length > 0) {
    const metaParts = [
      sourceRepo ? `主仓库: ${sourceRepo}` : '',
      relatedRepos.length > 0 ? `关联仓库: ${relatedRepos.join(', ')}` : '',
      ep.jiraKeys?.length > 0 ? `关联单号: ${ep.jiraKeys.join(', ')}` : '',
      ep.changedFiles?.length > 0 ? `变更文件: ${ep.changedFiles.slice(0, 8).join(', ')}` : '',
      ep.commitHints?.length > 0 ? `提交说明: ${ep.commitHints.join(' | ')}` : '',
    ].filter(Boolean)
    sections.push(`[研发问题元数据]\n${metaParts.join('\n')}`)
  }

  // Prioritize the LATEST human corrections & business constraints first so newer corrections
  // are NEVER dropped when an episode accumulates >5 corrections!
  const latestCorrections = humanCorrections.slice(-6).reverse()
  const latestConstraints = businessConstraints.slice(-6).reverse()
  const corrItems = [
    ...latestCorrections.map(c => c.aiFollowup ? `研发纠正: ${c.user}\n  AI 确认调整: ${c.aiFollowup}` : `研发纠正: ${c.user}`),
    ...latestConstraints.map(b => `业务边界/红线: ${b}`),
  ]
  if (corrItems.length > 0) {
    sections.push(`[人工纠正与业务规则]\n- ${clampJoin(corrItems, corrBudget)}`)
  }

  const probItems = [...problemLines.slice(0, 2), ...rootCauseLines.slice(-2)]
  if (probItems.length > 0) {
    sections.push(`[问题背景与根因证据]\n- ${clampJoin(probItems, probBudget)}`)
  }

  if (resolutionLines.length > 0) {
    sections.push(`[最终方案与验证]\n- ${clampJoin(resolutionLines.slice(-2), resBudget)}`)
  }

  if (rejectedLines.length > 0) {
    sections.push(`[被否决/失败路径]\n- ${clampJoin(rejectedLines.slice(-2), rejBudget)}`)
  }

  const rawExcerpt = sections.join('\n\n')
  const excerpt = redactText(rawExcerpt)
  if (excerpt.length < 120 || !ENGINEERING_SIGNAL_RE.test(excerpt)) {
    return null
  }
  if (valueScore < 20) return null

  const topicSeed = [
    sourceRepo || basename(ep.cwd || ''),
    ep.jiraKeys?.[0] || '',
    ep.exceptionNames?.[0] || '',
    ep.changedFiles?.[0] || ep.referencedFiles?.[0] || '',
  ].filter(Boolean).join('|')

  const episodeKey = topicSeed
    ? `ep_${createHash('sha256').update(topicSeed.toLowerCase()).digest('hex').slice(0, 14)}`
    : `ep_${createHash('sha256').update(excerpt.slice(0, 400)).digest('hex').slice(0, 14)}`

  const redactedCorrections = humanCorrections.slice(-6).map(c => redactText(c.user))
  const redactedConstraints = businessConstraints.slice(-6).map(b => redactText(b))

  // Full-content SHA-256 (never head/tail slice!) so ANY mid-excerpt business rule change
  // produces a distinct content hash and is never falsely deduplicated.
  const episodeHash = createHash('sha256')
    .update(`v${HARVESTER_V2_VERSION}|${sourceRepo}|${episodeKey}|${excerpt}|${redactedCorrections.join('\n')}|${redactedConstraints.join('\n')}`)
    .digest('hex')

  const occurredAt = ep.endTs > 0 ? new Date(ep.endTs).toISOString() : new Date().toISOString()

  return {
    episodeId: `${episodeKey}_${episodeHash.slice(0, 8)}`,
    episodeKey,
    episodeHash,
    contentHash: episodeHash,
    valueScore,
    scoreReasons,
    turnCount: turns.length,
    occurredAt,
    sourceRepository: sourceRepo,
    relatedRepositories: relatedRepos,
    jiraKeys: ep.jiraKeys || [],
    changedFiles: (ep.changedFiles?.length ? ep.changedFiles : ep.referencedFiles) || [],
    humanCorrections: redactedCorrections,
    businessConstraints: redactedConstraints,
    excerpt,
  }
}

// ── Strict dual-field repository attribution (source vs related) ────────────
export function resolveEpisodeRepositories({
  explicitRepoUrl = '',
  cwdRepoUrl = '',
  cwdChangedFromSession = false,
  cwdSubrepoUrls = [],
  excerptText = '',
  whitelist = {},
  parseGitRemoteLocator,
  isRepoAllowed,
} = {}) {
  // If an Episode switched into a different working directory than the session's initial cwd,
  // NEVER inherit the initial session's explicitRepoUrl — it must prove its own whitelisted cwdRepoUrl!
  const explicit = cwdChangedFromSession ? '' : String(explicitRepoUrl || '').trim()
  const cwdUrl = String(cwdRepoUrl || '').trim()

  // Hard identity rule: if BOTH historical session_meta repo AND current disk cwd git origin exist
  // for the same cwd and they DISAGREE, refuse auto-submission rather than misattributing!
  if (explicit && cwdUrl) {
    const expCanon = parseGitRemoteLocator(explicit)?.canonical || ''
    const cwdCanon = parseGitRemoteLocator(cwdUrl)?.canonical || ''
    if (expCanon && cwdCanon && expCanon !== cwdCanon) {
      return { allowed: false, reason: 'repo_identity_conflict', sourceRepository: '', relatedRepositories: [] }
    }
  }

  // If cwd switched away from the initial session directory, authorize strictly by the new directory's git origin
  if (cwdChangedFromSession) {
    if (cwdUrl) {
      const chk = isRepoAllowed(cwdUrl, whitelist)
      if (!chk.allowed) {
        return { allowed: false, reason: 'cwd_git_outside_whitelist', sourceRepository: '', relatedRepositories: [] }
      }
      const sourceCanon = chk.locator.canonical
      const related = findRelatedWhitelistedRepos(excerptText, sourceCanon, whitelist, cwdSubrepoUrls, parseGitRemoteLocator, isRepoAllowed)
      return { allowed: true, reason: 'episode_cwd_git_origin', sourceRepository: sourceCanon, relatedRepositories: related }
    }
    if (!Array.isArray(cwdSubrepoUrls) || cwdSubrepoUrls.length === 0) {
      return { allowed: false, reason: 'switched_cwd_outside_whitelist', sourceRepository: '', relatedRepositories: [] }
    }
  }

  // Hard security rule: if session explicitly declares a non-whitelisted repo (e.g. personal GitHub),
  // NEVER launder it into another repo via excerpt keywords!
  if (explicit) {
    const chk = isRepoAllowed(explicit, whitelist)
    if (!chk.allowed) {
      return { allowed: false, reason: 'explicit_source_outside_whitelist', sourceRepository: '', relatedRepositories: [] }
    }
    const sourceCanon = chk.locator.canonical
    const related = findRelatedWhitelistedRepos(excerptText, sourceCanon, whitelist, cwdSubrepoUrls, parseGitRemoteLocator, isRepoAllowed)
    return { allowed: true, reason: 'explicit_session_git', sourceRepository: sourceCanon, relatedRepositories: related }
  }

  if (cwdUrl) {
    const chk = isRepoAllowed(cwdUrl, whitelist)
    if (!chk.allowed) {
      return { allowed: false, reason: 'cwd_git_outside_whitelist', sourceRepository: '', relatedRepositories: [] }
    }
    const sourceCanon = chk.locator.canonical
    const related = findRelatedWhitelistedRepos(excerptText, sourceCanon, whitelist, cwdSubrepoUrls, parseGitRemoteLocator, isRepoAllowed)
    return { allowed: true, reason: 'cwd_git_origin', sourceRepository: sourceCanon, relatedRepositories: related }
  }

  // Multi-repo parent workspace: require actual verified whitelisted Git subrepos on disk.
  // Zero-git directories are NEVER authorized purely by excerpt text matching!
  const lower = String(excerptText || '').toLowerCase()
  let bestSub = null
  let bestHits = 0
  for (const subUrl of cwdSubrepoUrls || []) {
    const chk = isRepoAllowed(subUrl, whitelist)
    if (!chk.allowed) continue
    const slug = chk.locator.path.split('/').pop() || ''
    if (slug.length < 3) continue
    const hits = (lower.match(new RegExp(slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length
    if (hits > bestHits) {
      bestHits = hits
      bestSub = chk.locator.canonical
    }
  }
  if (bestSub) {
    const related = findRelatedWhitelistedRepos(excerptText, bestSub, whitelist, cwdSubrepoUrls, parseGitRemoteLocator, isRepoAllowed)
    return { allowed: true, reason: 'parent_workspace_subrepo', sourceRepository: bestSub, relatedRepositories: related }
  }

  return { allowed: false, reason: 'no_whitelisted_repo', sourceRepository: '', relatedRepositories: [] }
}

function findRelatedWhitelistedRepos(excerptText, sourceCanon, whitelist, subrepoUrls, parseGitRemoteLocator, isRepoAllowed) {
  const lower = String(excerptText || '').toLowerCase()
  const norm = s => String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.git$/, '')
  const sourceNorm = norm(sourceCanon)
  const related = new Set()
  const candidates = new Set()
  for (const p of Array.isArray(whitelist?.allowed_repo_paths) ? whitelist.allowed_repo_paths : []) {
    const clean = norm(p)
    if (clean) candidates.add(clean)
  }
  for (const u of subrepoUrls || []) {
    const loc = parseGitRemoteLocator(u)
    if (loc && isRepoAllowed(u, whitelist).allowed) candidates.add(norm(loc.canonical))
  }
  for (const canon of candidates) {
    if (canon === sourceNorm) continue
    const slug = canon.split('/').pop() || ''
    if (slug.length < 4) continue
    const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(?:^|[^a-z0-9_-])${escaped}(?:$|[^a-z0-9_-])`).test(lower)) {
      related.add(canon)
    }
  }
  return [...related].slice(0, 6)
}

// ── Zero-dependency durable JSONL Outbox + Atomic State ─────────────────────
export function loadV2State(statePath) {
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      return {
        version: HARVESTER_V2_VERSION,
        sessions: parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {},
        receipts: parsed.receipts && typeof parsed.receipts === 'object' ? parsed.receipts : {},
        lastRunAt: parsed.lastRunAt || '',
      }
    }
  } catch {}
  return { version: HARVESTER_V2_VERSION, sessions: {}, receipts: {}, lastRunAt: '' }
}

export function saveV2StateAtomic(statePath, state) {
  mkdirSync(dirname(statePath), { recursive: true })
  const tmpPath = `${statePath}.${process.pid}.tmp`
  writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmpPath, statePath)
}

export function appendOutboxEpisode(outboxPath, entry) {
  mkdirSync(dirname(outboxPath), { recursive: true })
  appendFileSync(outboxPath, JSON.stringify(entry) + '\n', 'utf8')
}

export function computeOutboxScopeKey(serverUrl = '', userKey = '') {
  const normServer = String(serverUrl || '').trim().replace(/\/+$/, '').toLowerCase()
  const normUser = String(userKey || '').trim()
  return createHash('sha256').update(`${normServer}|${normUser}`).digest('hex').slice(0, 16)
}

export const MAX_OUTBOX_BACKPRESSURE = 2000
const TERMINAL_RECEIPT_STATUSES = new Set([
  'recorded',
  'skipped_low_value',
  'duplicate',
  'already_processed',
  'quarantined_whitelist_revoked',
])

export function countUnconfirmedOutbox(outboxPath, receipts = {}, {
  serverUrl = '',
  scopeKey = '',
} = {}) {
  if (!existsSync(outboxPath)) return 0
  const byHash = new Set()
  const lines = readFileSync(outboxPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      if (!obj?.episodeHash) continue
      if (scopeKey && obj.scopeKey && obj.scopeKey !== scopeKey) continue
      if (serverUrl && obj.serverUrl && obj.serverUrl !== serverUrl) continue
      const rcpt = receipts[obj.episodeHash]
      if (rcpt && TERMINAL_RECEIPT_STATUSES.has(rcpt.status)) continue
      byHash.add(obj.episodeHash)
    } catch {}
  }
  return byHash.size
}

export function loadPendingOutboxEpisodes(outboxPath, receipts = {}, {
  queuedRecheckMs = 10 * 60_000,
  serverUrl = '',
  scopeKey = '',
  ignoreBackoff = false,
  nowMs = Date.now(),
} = {}) {
  if (!existsSync(outboxPath)) return []
  const byHash = new Map()
  const lines = readFileSync(outboxPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      if (!obj?.episodeHash) continue
      // Enforce Server + User scope isolation on every outbox record
      if (scopeKey && obj.scopeKey && obj.scopeKey !== scopeKey) continue
      if (serverUrl && obj.serverUrl && obj.serverUrl !== serverUrl) continue
      byHash.set(obj.episodeHash, obj)
    } catch {}
  }
  const pending = []
  for (const [hash, item] of byHash.entries()) {
    const rcpt = receipts[hash]
    if (rcpt && TERMINAL_RECEIPT_STATUSES.has(rcpt.status)) continue
    if (rcpt && rcpt.status === 'queued_async' && (nowMs - Number(rcpt.updatedAt || 0)) < queuedRecheckMs) continue
    if (!ignoreBackoff && rcpt && Number(rcpt.nextRetryAt || 0) > nowMs) continue
    pending.push(item)
  }
  // Fair scheduling: prioritize zero-failure items over repeatedly failing ones, then valueScore, then recency
  pending.sort((a, b) => {
    const fa = Number(receipts[a.episodeHash]?.failCount || 0)
    const fb = Number(receipts[b.episodeHash]?.failCount || 0)
    if (fa !== fb) return fa - fb
    return (Number(b.valueScore || 0) - Number(a.valueScore || 0))
      || (Date.parse(b.occurredAt || '') - Date.parse(a.occurredAt || ''))
  })
  return pending
}

export function compactOutboxWithReceipts(outboxPath, receipts = {}) {
  if (!existsSync(outboxPath)) return []
  const byHash = new Map()
  const lines = readFileSync(outboxPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      if (!obj?.episodeHash) continue
      byHash.set(obj.episodeHash, obj)
    } catch {}
  }
  const keep = []
  for (const [hash, item] of byHash.entries()) {
    const rcpt = receipts[hash]
    if (rcpt && TERMINAL_RECEIPT_STATUSES.has(rcpt.status)) continue
    keep.push(item)
  }
  // NEVER silently drop unconfirmed outbox items! Backpressure is applied in Stage A before reading more files.
  compactOutbox(outboxPath, keep)
  return keep
}

export function compactOutbox(outboxPath, pendingItems = []) {
  mkdirSync(dirname(outboxPath), { recursive: true })
  const tmpPath = `${outboxPath}.${process.pid}.tmp`
  const content = pendingItems.map(item => JSON.stringify(item)).join('\n') + (pendingItems.length ? '\n' : '')
  writeFileSync(tmpPath, content, 'utf8')
  renameSync(tmpPath, outboxPath)
}
