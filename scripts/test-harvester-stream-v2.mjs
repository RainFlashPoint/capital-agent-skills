import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as zlib from 'node:zlib'

function compressZst(buf) {
  if (typeof zlib.zstdCompressSync === 'function') {
    return zlib.zstdCompressSync(buf)
  }
  try {
    return execFileSync('zstd', ['-c', '-q'], { input: buf, stdio: ['pipe', 'pipe', 'ignore'] })
  } catch {
    return null
  }
}

const HAS_ZSTD = compressZst(Buffer.from('ok')) !== null

import {
  aggregateEventsIncremental,
  aggregateEventsIntoEpisodes,
  assessRedactionRisk,
  compactOutboxWithReceipts,
  computeFileIdentity,
  redactText,
  resolveEpisodeRepositories,
  sanitizeEpisodePayload,
  sanitizeRepoDisplayUrl,
  scoreAndFormatEpisode,
  streamParseSessionDelta,
} from './harvester-stream-v2.mjs'
import {
  isRepoAllowed,
  matchWhitelistRepoFromExcerpt,
  parseGitRemoteLocator,
  runHarvesterOnce,
} from './cap-session-harvester.mjs'

test('streamParseSessionDelta reads byte offsets incrementally, skips telemetry blobs, and guards trailing partial line', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-stream-'))
  try {
    const file = join(dir, 'rollout.jsonl')
    const l1 = JSON.stringify({ type: 'session_meta', payload: { id: 's1', cwd: '/work/talos', git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git', branch: 'main', commit_hash: 'a'.repeat(40) } } })
    const noise = JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', total: 99999, blob: 'X'.repeat(4096) } })
    const l2 = JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'NullPointerException in TalosService.java' }] } })
    const partial = '{"type":"response_item","timestamp":"2026-12-10T01:01:00Z","payload":{"type":"message","role":"assistant"'

    writeFileSync(file, `${l1}\n${noise}\n${l2}\n${partial}`, 'utf8')
    const id1 = computeFileIdentity(file)

    // Pass 1: reads complete lines only, leaves partial line untouched
    const d1 = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: 0 })
    assert.equal(d1.meta.sessionId, 's1')
    assert.equal(d1.meta.repoUrl, 'https://git.corp.example/fin/vcc-talos.git')
    assert.equal(d1.events.length, 1)
    assert.equal(d1.stats.skippedFastLines, 1)
    assert.ok(d1.stats.trailingPartialBytes > 0)

    // Finish writing the partial line + append a new user correction
    const restOfPartial = ',"content":[{"type":"output_text","text":"Root cause: missing null check in TalosService.java, fixed and test passed."}]}}\n'
    const l3 = JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，业务上禁止直接覆盖历史账户开户日期，必须先判断首次交易状态！' }] } }) + '\n'
    appendFileSync(file, restOfPartial + l3, 'utf8')

    // Pass 2: resumes strictly from d1.nextReadOffset -> parses completed line + new line only!
    const d2 = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: d1.nextReadOffset, existingMeta: d1.meta })
    assert.equal(d2.events.length, 2)
    assert.equal(d2.events[0].role, 'assistant')
    assert.equal(d2.events[1].role, 'user')
    assert.match(d2.events[1].text, /禁止直接覆盖历史账户/)

    // File move/archive preserves headHash identity
    const moved = join(dir, 'archived-rollout.jsonl')
    renameSync(file, moved)
    const id2 = computeFileIdentity(moved)
    assert.equal(id2.headHash, id1.headHash)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('aggregateEventsIntoEpisodes splits distinct problems, merges cross-time same-Jira episodes, and preserves human corrections', () => {
  const t0 = Date.parse('2026-12-10T01:00:00Z')
  const events = [
    // Morning: Jira YFGDZZ-1001
    { kind: 'user_turn', role: 'user', text: '排查 YFGDZZ-1001 绑卡失败返回 503', ts: t0, cwd: '/work/vcc-talos' },
    { kind: 'assistant_turn', role: 'assistant', text: '初步判断需要改 TalosService.java 逻辑', ts: t0 + 60_000, cwd: '/work/vcc-talos' },
    { kind: 'user_turn', role: 'user', text: '不对，先检查支付中心 payment-center 配置，不要盲改 Talos 代码！', ts: t0 + 120_000, cwd: '/work/vcc-talos' },
    { kind: 'assistant_turn', role: 'assistant', text: '根因定位：payment-center 通道超时配置过短导致 503', ts: t0 + 180_000, cwd: '/work/vcc-talos' },
    // Afternoon: Different Jira YFGDZZ-2002 (splits into new Episode)
    { kind: 'user_turn', role: 'user', text: '处理 YFGDZZ-2002 账户日期同步需求', ts: t0 + 4 * 3600_000, cwd: '/work/vcc-talos' },
    { kind: 'assistant_turn', role: 'assistant', text: '建议全量覆盖历史账户开户日期', ts: t0 + 4 * 3600_000 + 60_000, cwd: '/work/vcc-talos' },
    { kind: 'user_turn', role: 'user', text: '不能这么改！业务上老数据已经产生财务对账，只能在首次交易前同步。', ts: t0 + 4 * 3600_000 + 120_000, cwd: '/work/vcc-talos' },
    { kind: 'assistant_turn', role: 'assistant', text: '已修改 SyncService.java 并验证通过 passed', ts: t0 + 4 * 3600_000 + 180_000, cwd: '/work/vcc-talos' },
    // Evening: Returns to YFGDZZ-1001 (should merge back into YFGDZZ-1001 Episode!)
    { kind: 'user_turn', role: 'user', text: '继续 YFGDZZ-1001，支付中心调整完配置后生产验证通过了', ts: t0 + 8 * 3600_000, cwd: '/work/vcc-talos' },
    { kind: 'assistant_turn', role: 'assistant', text: '已确认 YFGDZZ-1001 验证通过，无 503 回归。', ts: t0 + 8 * 3600_000 + 60_000, cwd: '/work/vcc-talos' },
  ]

  const eps = aggregateEventsIntoEpisodes(events, { initialCwd: '/work/vcc-talos' })
  assert.equal(eps.length, 2, 'should produce 2 distinct Episodes with cross-time YFGDZZ-1001 merged')
  assert.deepEqual(eps[0].jiraKeys, ['YFGDZZ-1001'])
  assert.equal(eps[0].turns.length, 6)
  assert.deepEqual(eps[1].jiraKeys, ['YFGDZZ-2002'])

  const f1 = scoreAndFormatEpisode(eps[0], {
    maxChars: 3000,
    sourceRepo: 'https://git.corp.example/fin/vcc-talos',
    relatedRepos: ['https://git.corp.example/fin/payment-center'],
  })
  assert.ok(f1 && f1.valueScore >= 75)
  assert.equal(f1.humanCorrections.length, 1)
  assert.match(f1.excerpt, /人工纠正与业务规则/)
  assert.match(f1.excerpt, /不要盲改 Talos/)
  assert.deepEqual(f1.relatedRepositories, ['https://git.corp.example/fin/payment-center'])
})

test('resolveEpisodeRepositories separates source vs related repos and refuses to launder non-whitelisted personal repos', () => {
  const wl = {
    allowed_hosts: ['git.corp.example'],
    allowed_repo_paths: ['git.corp.example/fin/vcc-talos', 'git.corp.example/fin/payment-center', 'git.corp.example/fin/acs-service'],
  }

  // Working in vcc-talos while heavily discussing payment-center -> source stays vcc-talos, payment-center goes to related
  const r1 = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://git.corp.example/fin/vcc-talos.git',
    excerptText: 'payment-center returned 503 five times: payment-center timeout payment-center retry acs-service check',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
    matchWhitelistRepoFromExcerpt,
  })
  assert.equal(r1.allowed, true)
  assert.equal(r1.sourceRepository, 'https://git.corp.example/fin/vcc-talos')
  assert.ok(r1.relatedRepositories.includes('git.corp.example/fin/payment-center'))
  assert.ok(r1.relatedRepositories.includes('git.corp.example/fin/acs-service'))

  // Explicit personal GitHub repo mentioning whitelisted service name MUST BE REJECTED (no laundering!)
  const r2 = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://github.com/someone/personal-notes.git',
    excerptText: 'Discussing vcc-talos and payment-center architecture notes',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
    matchWhitelistRepoFromExcerpt,
  })
  assert.equal(r2.allowed, false)
  assert.equal(r2.reason, 'explicit_source_outside_whitelist')
})

test('P0 #1 cross-pass pendingEpisode preserves single user correction in Pass 1 until AI reply arrives in Pass 2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-p0-1-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'cross-pass.jsonl')
    const meta = JSON.stringify({
      type: 'session_meta',
      payload: { id: 'cp1', cwd: '/tmp/repo-a', git: { repository_url: 'https://git.corp.example/fin/svc-a.git' } },
    })
    const userCorrection = JSON.stringify({
      type: 'response_item',
      timestamp: '2026-12-12T01:00:00Z',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，账户同步必须保留历史数据，禁止直接修改历史账户开户日期，先检查幂等规则。' }] },
    })
    writeFileSync(file, `${meta}\n${userCorrection}\n`, 'utf8')

    const posted = []
    const fetchImpl = async (url, init) => {
      const u = String(url)
      if (u.endsWith('/config')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
      }
      if (u.endsWith('/distill-and-record')) {
        posted.push(JSON.parse(init.body))
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: 'doc_cp1' } }) }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
    }

    // Pass 1: only user correction exists -> buffered in pendingEpisode, 0 submitted yet
    const r1 = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(r1.ok, true)
    assert.equal(r1.submitted, 0)

    // Pass 2: AI reply arrives -> combines with pendingEpisode and submits 1 complete Episode!
    const aiReply = JSON.stringify({
      type: 'response_item',
      timestamp: '2026-12-12T01:02:00Z',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已定位根因，在 AccountSyncService.java 增加首次交易状态判断，单测验证通过 passed。' }] },
    })
    appendFileSync(file, `${aiReply}\n`, 'utf8')

    const r2 = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(r2.ok, true)
    assert.equal(r2.submitted, 1)
    assert.equal(r2.recorded, 1)
    assert.equal(posted.length, 1)
    assert.match(posted[0].excerpt, /禁止直接修改历史账户开户日期/)
    assert.ok(posted[0].human_corrections.some(c => c.includes('禁止直接修改历史账户开户日期')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 #2 turn_context cwd switch stamps new cwd on events, blocks cross-repo Jira merge, and never leaks Repo B into Repo A', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-p0-2-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'cross-repo.jsonl')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'cr1', cwd: '/work/repo-a', git: { repository_url: 'https://git.corp.example/fin/repo-a.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 YFGDZZ-9999 repo-a NullPointerException 报错' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 RepoAService.java 根因并测试通过 passed。' }] } }),
      // Switch cwd to Repo B (non-whitelisted / separate directory) mentioning the SAME Jira YFGDZZ-9999!
      JSON.stringify({ type: 'turn_context', timestamp: '2026-12-12T01:10:00Z', payload: { cwd: '/work/private-repo-b' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:11:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '在私有仓库处理 YFGDZZ-9999 PRIVATE_B_SECRET_LOGIC 报错' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:12:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 PrivateB.java 根因 PRIVATE_B_SECRET_LOGIC 验证通过 passed。' }] } }),
    ]
    writeFileSync(file, lines.join('\n') + '\n', 'utf8')

    // 1) Verify stream parser stamps switched cwd & aggregator does NOT merge across different cwds
    const delta = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: 0 })
    assert.equal(delta.events.filter(e => e.cwd === '/work/private-repo-b').length, 3)
    const eps = aggregateEventsIntoEpisodes(delta.events, { initialCwd: delta.meta.cwd })
    assert.equal(eps.length, 2, 'same Jira in two different cwds MUST NOT merge into one Episode')
    assert.equal(eps[0].cwd, '/work/repo-a')
    assert.equal(eps[1].cwd, '/work/private-repo-b')

    // 2) End-to-end runHarvesterOnce MUST upload ONLY Repo A and NEVER upload Repo B content
    const posted = []
    const fetchImpl = async (url, init) => {
      const u = String(url)
      if (u.endsWith('/config')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
      }
      if (u.endsWith('/distill-and-record')) {
        posted.push(JSON.parse(init.body))
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: 'doc_a' } }) }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
    }

    await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(posted.length, 1)
    assert.equal(posted[0].source_repository, 'https://git.corp.example/fin/repo-a')
    assert.ok(!posted[0].excerpt.includes('PRIVATE_B_SECRET_LOGIC'), 'Repo B content MUST NEVER leak into Repo A')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 #3 & P1 #9 outbox isolates across servers, blocks transmission after whitelist revocation, and sets ok:false when all fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-p0-3-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'wl-revoke.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'wl1', cwd: '/work/svc-a', git: { repository_url: 'https://git.corp.example/fin/svc-a.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，SvcA.java 的幂等键必须包含租户号，禁止跨租户共用！' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已定位根因并修复 SvcA.java，验证通过 passed。' }] } }),
    ].join('\n') + '\n', 'utf8')

    // Pass 1: Server 1 returns 503 -> Episode stays in Server 1 outbox, pass returns ok:false, status:'all_failed'
    let server1Posts = 0
    const r1 = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://server1.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          server1Posts += 1
          return { ok: false, status: 503, json: async () => ({ msg: 'service_unavailable' }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(server1Posts, 1)
    assert.equal(r1.ok, false)
    assert.equal(r1.status, 'all_failed')

    // Pass 2: Switching to Server 2 with empty whitelist -> MUST NOT leak Server 1 outbox!
    let server2Posts = 0
    await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://server2.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: [], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) server2Posts += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(server2Posts, 0)

    // Pass 3: Back to Server 1, expire backoff, AND empty whitelist -> pre-send gate MUST quarantine & send 0 POSTs!
    const d = join(dir, '.capital-agent')
    const stateFiles = readdirSync(d).filter(f => f.startsWith('harvester-state-v2')).map(f => join(d, f))
    for (const sf of stateFiles) {
      const st = JSON.parse(readFileSync(sf, 'utf8'))
      for (const rcpt of Object.values(st.receipts || {})) rcpt.nextRetryAt = 0
      writeFileSync(sf, JSON.stringify(st), 'utf8')
    }
    let postAfterRevoke = 0
    const r3 = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://server1.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: [], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) postAfterRevoke += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(postAfterRevoke, 0, 'revoked repo MUST NOT be sent from outbox')
    assert.equal(r3.quarantinedWhitelistRevoked, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 #4 fresh install with empty outbox does not throw TypeError', async () => {
  assert.deepEqual(compactOutboxWithReceipts('/tmp/nonexistent-outbox-file-12345.jsonl', {}), [])
  const dir = mkdtempSync(join(tmpdir(), 'hv2-p0-4-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    writeFileSync(join(sessDir, 'personal.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'p1', cwd: '/tmp/personal', git: { repository_url: 'https://github.com/personal/notes.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix bug in Notes.java NullPointerException' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed Notes.java root cause and verified passed.' }] } }),
    ].join('\n') + '\n', 'utf8')

    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(res.outboxPending, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0 #5 redactText & sanitizeEpisodePayload mask structured JSON passwords, secrets, JDBC creds, cookies, headers, and corrections', () => {
  const sample = '不对，配置里的 {"password": "FakeJsonPwd9988", "app_secret": "FakeAppSec7766"} 和 mysql://admin:FakeDbPwd123@db.example.invalid/acs 不能写死！'
  const out = redactText(sample)
  assert.ok(!out.includes('FakeJsonPwd9988'), `leaked JSON password: ${out}`)
  assert.ok(!out.includes('FakeAppSec7766'), `leaked JSON secret: ${out}`)
  assert.ok(!out.includes('FakeDbPwd123'), `leaked JDBC password: ${out}`)

  // Multi-field Cookie, Set-Cookie, Authorization, and custom auth headers (raw HTTP, curl, and JSON)
  const headerSample = [
    'Cookie: JSESSIONID=FakeSess111; sid=FakeSid222; csrftoken=FakeCsrf333',
    'Set-Cookie: auth_cookie=FakeSetCookie444; Path=/; HttpOnly',
    'X-Auth-' + 'Token: FakeHeaderTok555',
    'X-Api-' + 'Key: FakeApiKey666',
    'curl -H \'Cookie: a=FakeCurlA777; b=FakeCurlB888\' -H \'Authorization: CustomScheme FakeAuth999\' https://api.example.invalid/v1',
    '{"Cookie": "s1=FakeJsonC1; s2=FakeJsonC2", "Authorization": "Custom FakeJsonAuth3"}',
  ].join('\n')
  const redactedHeaders = redactText(headerSample)
  for (const secret of [
    'FakeSess111', 'FakeSid222', 'FakeCsrf333', 'FakeSetCookie444',
    'FakeHeaderTok555', 'FakeApiKey666', 'FakeCurlA777', 'FakeCurlB888',
    'FakeAuth999', 'FakeJsonC1', 'FakeJsonC2', 'FakeJsonAuth3',
  ]) {
    assert.ok(!redactedHeaders.includes(secret), `leaked header secret ${secret}: ${redactedHeaders}`)
  }

  const sanitized = sanitizeEpisodePayload({
    excerpt: sample,
    humanCorrections: [sample],
    businessConstraints: ['{"redis_pwd": "FakeRedis999"}'],
  })
  assert.ok(!sanitized.humanCorrections[0].includes('FakeJsonPwd9988'))
  assert.ok(!sanitized.businessConstraints[0].includes('FakeRedis999'))
})

test('P0 #6 full-content episodeHash distinguishes mid-excerpt rule change & preserves latest of 7 human corrections', () => {
  const padHead = 'A'.repeat(700)
  const padTail = 'Z'.repeat(700)
  const makeEp = (ruleText) => ({
    cwd: '/work/acs',
    startTs: 1000,
    endTs: 2000,
    jiraKeys: ['YFGDZZ-3001'],
    changedFiles: ['AccountSyncService.java'],
    referencedFiles: ['AccountSyncService.java'],
    exceptionNames: [],
    commitHints: [],
    turns: [
      { role: 'user', text: `排查 AccountSyncService.java ${padHead}`, ts: 1000 },
      { role: 'assistant', text: '正在排查 AccountSyncService.java 逻辑', ts: 1100 },
      { role: 'user', text: `不对，业务规则明确规定：${ruleText}`, ts: 1200 },
      { role: 'assistant', text: `已按规则修改 AccountSyncService.java 并验证通过 passed ${padTail}`, ts: 2000 },
    ],
  })

  const f1 = scoreAndFormatEpisode(makeEp('必须按首次签约日期执行同步'), { maxChars: 8500, sourceRepo: 'https://git.corp.example/fin/acs' })
  const f2 = scoreAndFormatEpisode(makeEp('必须按首次放款日期执行同步'), { maxChars: 8500, sourceRepo: 'https://git.corp.example/fin/acs' })
  assert.ok(f1 && f2)
  assert.notEqual(f1.episodeHash, f2.episodeHash, 'mid-excerpt business rule change MUST produce a distinct episodeHash')

  // 7 human corrections -> the 7th (latest) correction MUST survive in both excerpt and humanCorrections
  const multiTurns = [{ role: 'user', text: '排查 PayService.java 报错', ts: 1000 }]
  for (let i = 1; i <= 7; i += 1) {
    multiTurns.push({ role: 'assistant', text: `第 ${i} 轮分析 PayService.java`, ts: 1000 + i * 100 })
    multiTurns.push({ role: 'user', text: `不对，第 ${i} 次纠正：业务规则约束编号 RULE_NUM_${i}_FINAL 必须严格遵守！`, ts: 1050 + i * 100 })
  }
  multiTurns.push({ role: 'assistant', text: '已按最新规则修复 PayService.java 并验证通过 passed。', ts: 3000 })
  const f7 = scoreAndFormatEpisode({
    cwd: '/work/pay',
    startTs: 1000,
    endTs: 3000,
    changedFiles: ['PayService.java'],
    referencedFiles: ['PayService.java'],
    turns: multiTurns,
  }, { maxChars: 3500, sourceRepo: 'https://git.corp.example/fin/pay' })
  assert.ok(f7)
  assert.ok(f7.excerpt.includes('RULE_NUM_7_FINAL'), '7th (latest) human correction must survive in excerpt')
  assert.ok(f7.humanCorrections.some(c => c.includes('RULE_NUM_7_FINAL')), '7th (latest) human correction must survive in structured field')
})

test('P1 #7 truncated session file recovers cleanly from byte 0 instead of being skipped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-p1-7-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'trunc.jsonl')
    const meta = JSON.stringify({ type: 'session_meta', payload: { id: 'tr1', cwd: '/work/svc-t', git: { repository_url: 'https://git.corp.example/fin/svc-t.git' } } })
    const longBody = JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 SvcT.java 报错 ' + 'X'.repeat(1500) }] } })
    const longAi = JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 SvcT.java 根因并测试通过 passed ' + 'Y'.repeat(1500) }] } })
    writeFileSync(file, `${meta}\n${longBody}\n${longAi}\n`, 'utf8')

    const posted = []
    const fetchImpl = async (url, init) => {
      if (String(url).endsWith('/config')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
      }
      if (String(url).endsWith('/distill-and-record')) {
        posted.push(JSON.parse(init.body))
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: 'doc_t' } }) }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
    }

    await runHarvesterOnce({ homeDir: dir, serverUrl: 'https://agent.corp.example', userKey: 'u1', lookbackDays: 30, debounceActiveMs: 0, fetchImpl })
    assert.equal(posted.length, 1)

    // Truncate/rewrite same file with SHORTER new content (same head meta -> same identity, smaller size!)
    const shortU = JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T02:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，TRUNC_RECOVERED_RULE 禁止空跑批！' }] } })
    const shortA = JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T02:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已按 TRUNC_RECOVERED_RULE 修复 Batch.java 验证通过 passed。' }] } })
    writeFileSync(file, `${meta}\n${shortU}\n${shortA}\n`, 'utf8')

    const r2 = await runHarvesterOnce({ homeDir: dir, serverUrl: 'https://agent.corp.example', userKey: 'u1', lookbackDays: 30, debounceActiveMs: 0, fetchImpl })
    assert.equal(r2.submitted, 1)
    assert.equal(posted.length, 2)
    assert.match(posted[1].excerpt, /TRUNC_RECOVERED_RULE/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Zstd .jsonl.zst streaming decompression, subagent/exec early-abort, and "对不对" non-correction guard', async (t) => {
  if (!HAS_ZSTD) {
    t.skip('Neither native zlib.zstdCompressSync nor zstd CLI available in this runtime')
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'hv2-zst-'))
  try {
    const sessDir = join(dir, '.codex', 'archived_sessions')
    mkdirSync(sessDir, { recursive: true })

    // 1) Compressed .jsonl.zst main session
    const mainRaw = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'z1', source: 'vscode', cwd: '/work/vcc-talos', git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你看看配置格式内容对不对 纯读取' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '格式检查正常。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，ACS_ACCOUNT_SYNC 只允许 UPDATE 已存在账户，禁止 INSERT！' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:03:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已确认并在 AccountSync.java 限制仅 UPDATE，测试通过 passed。' }] } }),
    ].join('\n') + '\n'
    const zstPath = join(sessDir, 'rollout-main.jsonl.zst')
    writeFileSync(zstPath, compressZst(Buffer.from(mainRaw, 'utf8')))

    // 2) Compressed .jsonl.zst subagent session -> must abort on line 1!
    const subRaw = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'z-sub', source: { subagent: { thread_spawn: { depth: 1 } } }, cwd: '/work/vcc-talos' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'SUBAGENT_SHOULD_NOT_BE_READ' }] } }),
    ].join('\n') + '\n'
    const zstSubPath = join(sessDir, 'rollout-subagent.jsonl.zst')
    writeFileSync(zstSubPath, compressZst(Buffer.from(subRaw, 'utf8')))

    // 3) Compressed .jsonl.zst exec session -> must abort on line 1!
    const execRaw = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'z-exec', source: 'exec', cwd: '/work/vcc-talos' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-10T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'EXEC_SHOULD_NOT_BE_READ' }] } }),
    ].join('\n') + '\n'
    const zstExecPath = join(sessDir, 'rollout-exec.jsonl.zst')
    writeFileSync(zstExecPath, compressZst(Buffer.from(execRaw, 'utf8')))

    const dSub = await streamParseSessionDelta({ filePath: zstSubPath, kind: 'codex', startOffset: 0 })
    assert.equal(dSub.meta.isInternalSubagent, true)
    assert.equal(dSub.stats.abortedEarlyReason, 'subagent_session')
    assert.equal(dSub.events.length, 0)

    const dExec = await streamParseSessionDelta({ filePath: zstExecPath, kind: 'codex', startOffset: 0 })
    assert.equal(dExec.meta.isNonInteractiveExec, true)
    assert.equal(dExec.stats.abortedEarlyReason, 'exec_session')
    assert.equal(dExec.events.length, 0)

    // End-to-end harvest discovers .jsonl.zst, skips subagent/exec, extracts main session, and does NOT treat "对不对" as correction!
    const posted = []
    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 365,
      debounceActiveMs: 0,
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          posted.push(JSON.parse(init.body))
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: 'doc_z1' } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(posted.length, 1)
    assert.equal(posted[0].human_corrections.length, 1)
    assert.match(posted[0].human_corrections[0], /ACS_ACCOUNT_SYNC/)
    assert.ok(!posted[0].human_corrections.some(c => c.includes('对不对')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Integrity #1 outbox retains all 501 remaining episodes after submitting 5 of 506 (no silent drop)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-outbox-506-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'many-episodes.jsonl')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'many506', cwd: '/work/svc-m', git: { repository_url: 'https://git.corp.example/fin/svc-m.git' } } }),
    ]
    const baseTs = Date.parse('2026-12-01T00:00:00Z')
    for (let i = 0; i < 506; i += 1) {
      const ts1 = new Date(baseTs + i * 3600_000).toISOString()
      const ts2 = new Date(baseTs + i * 3600_000 + 30_000).toISOString()
      lines.push(JSON.stringify({
        type: 'response_item',
        timestamp: ts1,
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `排查 YFGDZZ-${1000 + i} SvcM_${i}.java NullPointerException 报错问题` }] },
      }))
      lines.push(JSON.stringify({
        type: 'response_item',
        timestamp: ts2,
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `根因定位并修复 SvcM_${i}.java 第 ${i} 处空指针异常，单测验证通过 passed。` }] },
      }))
    }
    writeFileSync(file, lines.join('\n') + '\n', 'utf8')

    let submitted = 0
    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      maxPerPass: 5,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          submitted += 1
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: `doc_${submitted}` } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(res.episodesExtracted, 506)
    assert.equal(res.submitted, 5)
    assert.equal(res.outboxPending, 501, 'all 501 remaining unconfirmed episodes MUST be retained without silent truncation')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Integrity #2 >12,000 events session batches cleanly at exact byte boundaries with zero dropped early events', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-12002-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'huge-events.jsonl')
    const baseTs = Date.parse('2026-12-01T00:00:00Z')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'ev12k', cwd: '/work/svc-h', git: { repository_url: 'https://git.corp.example/fin/svc-h.git' } } }),
      // Early critical episode at events #1 and #2 (would be dropped by events.shift()!)
      JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseTs).toISOString(),
        payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，EARLY_EVENT_0001_RULE 业务规则禁止修改历史账期！' }] },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseTs + 10_000).toISOString(),
        payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已确认 EARLY_EVENT_0001_RULE 并在 LedgerService.java 修复验证通过 passed。' }] },
      }),
    ]
    // 12,000 filler engineering tool/assistant events in the middle (all same timestamp +1h so batched cleanly)
    const fillerLine = JSON.stringify({
      type: 'response_item',
      timestamp: new Date(baseTs + 2 * 3600_000).toISOString(),
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Routine inspection of SvcH.java completed.' }] },
    })
    for (let i = 0; i < 12_000; i += 1) lines.push(fillerLine)
    // Late critical episode after event #12,002
    lines.push(JSON.stringify({
      type: 'response_item',
      timestamp: new Date(baseTs + 5 * 3600_000).toISOString(),
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，LATE_EVENT_12003_RULE 回调必须做幂等校验！' }] },
    }))
    lines.push(JSON.stringify({
      type: 'response_item',
      timestamp: new Date(baseTs + 5 * 3600_000 + 10_000).toISOString(),
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已按 LATE_EVENT_12003_RULE 在 CallbackHandler.java 加幂等锁并验证通过 passed。' }] },
    }))
    writeFileSync(file, lines.join('\n') + '\n', 'utf8')

    const posted = []
    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      maxPerPass: 10,
      debounceActiveMs: 0,
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          posted.push(JSON.parse(init.body))
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: `doc_${posted.length}` } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, true)
    assert.ok(posted.some(p => p.excerpt.includes('EARLY_EVENT_0001_RULE')), 'early episode before 12,000 events MUST NOT be dropped')
    assert.ok(posted.some(p => p.excerpt.includes('LATE_EVENT_12003_RULE')), 'late episode after 12,000 events MUST also be captured')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Integrity #3 five consecutive HTTP 503 failures stay retryable and recover once Server is healthy', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv2-5x503-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const file = join(sessDir, 'retry503.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'r503', cwd: '/work/svc-r', git: { repository_url: 'https://git.corp.example/fin/svc-r.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，RETRY_503_RULE 事务提交后才发 MQ 消息！' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已在 OrderTxService.java 改为 TransactionSynchronization afterCommit 发送，测试通过 passed。' }] } }),
    ].join('\n') + '\n', 'utf8')

    let serverDown = true
    let recorded = 0
    const fetchImpl = async (url) => {
      if (String(url).endsWith('/config')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
      }
      if (String(url).endsWith('/distill-and-record')) {
        if (serverDown) return { ok: false, status: 503, json: async () => ({ msg: 'service_unavailable' }) }
        recorded += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: 'doc_recovered' } }) }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
    }

    const d = join(dir, '.capital-agent')
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const r = await runHarvesterOnce({
        homeDir: dir,
        serverUrl: 'https://agent.corp.example',
        userKey: 'u1',
        lookbackDays: 30,
        debounceActiveMs: 0,
        fetchImpl,
      })
      assert.equal(r.ok, false)
      assert.equal(r.outboxPending, 1, `outbox item MUST NOT be deleted on 503 attempt #${attempt}`)
      // Fast-forward backoff timer for next simulated retry window
      for (const sf of readdirSync(d).filter(f => f.startsWith('harvester-state-v2')).map(f => join(d, f))) {
        const st = JSON.parse(readFileSync(sf, 'utf8'))
        for (const rcpt of Object.values(st.receipts || {})) rcpt.nextRetryAt = 0
        writeFileSync(sf, JSON.stringify(st), 'utf8')
      }
    }

    // Server recovers -> forceRescan (or normal pass after backoff) MUST deliver & record!
    serverDown = false
    const rOk = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      forceRescan: true,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(rOk.ok, true)
    assert.equal(rOk.submitted, 1)
    assert.equal(rOk.recorded, 1)
    assert.equal(recorded, 1)
    assert.equal(rOk.outboxPending, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Quality #1 resolveEpisodeRepositories rejects repo_identity_conflict and zero-git excerpt laundering', () => {
  const wl = {
    allowed_hosts: ['git.corp.example'],
    allowed_repo_paths: ['git.corp.example/fin/repo-old', 'git.corp.example/fin/repo-new'],
  }
  // Conflict between historical session_meta repo and current disk cwd origin -> REJECT!
  const conflict = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://git.corp.example/fin/repo-old.git',
    cwdRepoUrl: 'https://git.corp.example/fin/repo-new.git',
    cwdChangedFromSession: false,
    excerptText: 'Discussing repo-new PayService.java fix',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(conflict.allowed, false)
  assert.equal(conflict.reason, 'repo_identity_conflict')

  // Zero-git directory mentioning whitelisted repo slug in excerpt -> REJECT!
  const zeroGit = resolveEpisodeRepositories({
    explicitRepoUrl: '',
    cwdRepoUrl: '',
    cwdChangedFromSession: false,
    cwdSubrepoUrls: [],
    excerptText: 'Fixed NullPointerException in repo-new/src/PayService.java verified passed',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(zeroGit.allowed, false)
  assert.equal(zeroGit.reason, 'no_whitelisted_repo')
})

test('Quality #2 negated verification never scores verified_outcome, and later user refutation revokes it', () => {
  // 1) Pure negated verification ("测试未通过", "Tests did not pass")
  const neg = scoreAndFormatEpisode({
    cwd: '/work/svc-v',
    startTs: 1000,
    endTs: 2000,
    changedFiles: ['PayService.java'],
    referencedFiles: ['PayService.java'],
    exceptionNames: ['NullPointerException'],
    turns: [
      { role: 'user', text: '排查 PayService.java 空指针 NullPointerException 报错', ts: 1000 },
      { role: 'assistant', text: '定位到根因在 PayService.java，但目前测试未通过，验证失败，Tests did not pass。', ts: 2000 },
    ],
  }, { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/svc-v' })
  assert.ok(neg)
  assert.ok(!neg.scoreReasons.includes('verified_outcome'), `negated verification must NOT get verified_outcome: ${neg.scoreReasons}`)

  // 2) AI claims verified, then later user turn refutes it -> verified_outcome MUST be revoked!
  const refuted = scoreAndFormatEpisode({
    cwd: '/work/svc-v',
    startTs: 1000,
    endTs: 3000,
    changedFiles: ['PayService.java'],
    referencedFiles: ['PayService.java'],
    exceptionNames: ['NullPointerException'],
    turns: [
      { role: 'user', text: '排查 PayService.java 空指针 NullPointerException 报错', ts: 1000 },
      { role: 'assistant', text: '已修复 PayService.java 根因，单测验证通过 passed。', ts: 2000 },
      { role: 'user', text: '不对，线上还是报错，验证没通过，请重新排查！', ts: 3000 },
    ],
  }, { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/svc-v' })
  assert.ok(refuted)
  assert.ok(!refuted.scoreReasons.includes('verified_outcome'), `refuted verification must be revoked: ${refuted.scoreReasons}`)
})

test('Quality #3 corrupted .jsonl.zst file increments parseErrors/errors and sets ok:false', async (t) => {
  if (!HAS_ZSTD) {
    t.skip('Neither native zlib.zstdCompressSync nor zstd CLI available in this runtime')
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'hv2-corrupt-zst-'))
  try {
    const sessDir = join(dir, '.codex', 'archived_sessions')
    mkdirSync(sessDir, { recursive: true })
    writeFileSync(join(sessDir, 'corrupt.jsonl.zst'), Buffer.from('NOT_A_VALID_ZSTD_FRAME_0123456789'.repeat(8)))

    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, false)
    assert.equal(res.status, 'parse_failed')
    assert.equal(res.parseErrors, 1)
    assert.equal(res.errors, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.1 #1 multi-repo parent workspace & cross-repo disk-verified paths attribute to true business repo (not root ftbm_viewer)', () => {
  const wl = {
    allowed_hosts: ['git.corp.example'],
    allowed_repo_paths: [
      'git.corp.example/fin/ftbm_viewer',
      'git.corp.example/fin/vcc-talos',
      'git.corp.example/fin/acs-service',
      'git.corp.example/fin/gu-bei',
    ],
  }

  // Case A: Parent workspace has accidental root .git -> ftbm_viewer, but >=3 child repos (isMultiRepoParent: true)
  // and Episode changed files in acs-service -> MUST resolve to acs-service, NOT ftbm_viewer!
  const rParent = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://git.corp.example/fin/ftbm_viewer.git',
    cwdRepoUrl: 'https://git.corp.example/fin/ftbm_viewer.git',
    isMultiRepoParent: true,
    cwdSubrepoEntries: [
      { dirName: 'acs-service', origin: 'https://git.corp.example/fin/acs-service.git' },
      { dirName: 'vcc-talos', origin: 'https://git.corp.example/fin/vcc-talos.git' },
      { dirName: 'gu-bei', origin: 'https://git.corp.example/fin/gu-bei.git' },
    ],
    changedFiles: ['acs-service/src/main/java/AccountSyncService.java'],
    excerptText: 'Fixed ACS account sync UPDATE-only constraint in AccountSyncService.java',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(rParent.allowed, true)
  assert.equal(rParent.primaryRepository, 'https://git.corp.example/fin/acs-service')
  assert.equal(rParent.sourceRepository, 'https://git.corp.example/fin/acs-service')

  // Case B: Cross-repo work started in non-whitelisted tool repo (e.g. skills worktree),
  // but disk-verified modifiedRepoUrls proves real edits to whitelisted vcc-talos -> attributes to vcc-talos!
  const rCross = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://github.com/org/non-whitelisted-tool.git',
    modifiedRepoUrls: ['https://git.corp.example/fin/vcc-talos.git'],
    touchedRepoUrls: ['https://git.corp.example/fin/gu-bei.git'],
    excerptText: 'Fixed card binding sync in vcc-talos calling gu-bei payment channel',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(rCross.allowed, true)
  assert.equal(rCross.reason, 'verified_modified_git_repo')
  assert.equal(rCross.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
  assert.deepEqual(rCross.modifiedRepositories, ['https://git.corp.example/fin/vcc-talos'])
  assert.ok(rCross.relatedRepositories.includes('git.corp.example/fin/gu-bei'))
})

test('v2.1 #2 heartbeat, automation, and Skill injection templates never pollute humanCorrections or businessConstraints', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv21-tpl-'))
  try {
    const file = join(dir, 'tpl.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'tpl1', cwd: '/work/svc-a', git: { repository_url: 'https://git.corp.example/fin/svc-a.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<heartbeat><automation_id>automation-2</automation_id>必须检查运行状态，禁止修改生产配置，不要直接执行写操作</heartbeat>' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:10Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<skill><name>capital-agent-skills:cap</name>必须严格遵守禁止越权规则</skill>' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '[$capital-agent-skills:cap](/tmp/skills/cap/SKILL.md) 排查 RefundService.java 退款回调超时异常' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:02:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '根因定位：RefundService.java 超时未查单，修复后单测验证通过 passed。' }] } }),
    ].join('\n') + '\n', 'utf8')

    const delta = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: 0 })
    assert.equal(delta.events.length, 2, 'pure <heartbeat> and <skill> turns must be stripped at parse layer')
    assert.ok(!delta.events[0].text.includes('SKILL.md'), 'leading [$skill](...) wrapper must be stripped')
    const eps = aggregateEventsIntoEpisodes(delta.events, { initialCwd: '/work/svc-a' })
    const formatted = scoreAndFormatEpisode(eps[0], { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/svc-a' })
    assert.ok(formatted)
    assert.equal(formatted.humanCorrections.length, 0)
    assert.equal(formatted.businessConstraints.length, 0)
    assert.ok(formatted.scoreReasons.includes('business_domain_signal'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.1 #3 hardened redaction masks URL query creds, private IPs, user/merchant/card IDs, JWTs, and long numeric IDs', () => {
  const privIpA = ['10', '2', '13', '237'].join('.')
  const privIpB = ['172', '24', '223', '194'].join('.')
  const privIpC = ['192', '168', '4', '36'].join('.')
  const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ1c2VyMTIzIn0', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c'].join('.')
  const sample = [
    `url=https://api.example.invalid/pay?auth=FakeAuthParam998877&sign=FakeSign123456&ok=1`,
    `hosts: ${privIpA}, ${privIpB}, ${privIpC}`,
    `{"userId": "U9988776655", "merchantId": "MCH20261212001", "cardNo": "6222021234567890123"}`,
    `account: zh_zm@1441023920053562 email: dev.ops@corp.internal`,
    `jwt=${fakeJwt}`,
  ].join('\n')
  const out = redactText(sample)
  for (const leaked of [
    'FakeAuthParam998877', 'FakeSign123456', privIpA, privIpB, privIpC,
    'U9988776655', 'MCH20261212001', '6222021234567890123',
    '1441023920053562', 'dev.ops@corp.internal', 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  ]) {
    assert.ok(!out.includes(leaked), `sensitive value leaked (${leaked}): ${out}`)
  }
  assert.ok(out.includes('&ok=1'), 'non-sensitive query param should remain readable')
})

test('v2.1 #4 tiered verification rejects unverified/field_verified/bare PR #N, caps undeployed claims, and locks evidence into excerpt', () => {
  const make = (aiText) => scoreAndFormatEpisode({
    cwd: '/work/gu-bei',
    startTs: 1000,
    endTs: 2000,
    changedFiles: ['RefundService.java'],
    referencedFiles: ['RefundService.java'],
    exceptionNames: ['TimeoutException'],
    turns: [
      { role: 'user', text: '排查 RefundService.java 退款回调 TimeoutException 问题', ts: 1000 },
      { role: 'assistant', text: aiText, ts: 2000 },
    ],
  }, { maxChars: 2500, sourceRepo: 'https://git.corp.example/fin/gu-bei' })

  // False positives MUST be L0_unverified
  const fUnv = make('根因定位在 RefundService.java，字段 field_verified 当前为 unverified，已建 PR #123。')
  assert.ok(fUnv)
  assert.equal(fUnv.verificationLevel, 'L0_unverified')
  assert.ok(!fUnv.scoreReasons.includes('verified_outcome'))

  // Undeployed caveat caps L3/L2 claim down to L1_local_test
  const fUndeployed = make('根因定位在 RefundService.java，CI 全绿但尚未部署上线，仅本地单测通过 passed。')
  assert.ok(fUndeployed)
  assert.equal(fUndeployed.verificationLevel, 'L1_local_test')

  // Production verified reaches L3_prod_verified and locks exact evidence into excerpt!
  const fProd = make('根因定位在 RefundService.java。' + '详细背景说明 '.repeat(120) + '线上验证通过，支付退款回调无回归。')
  assert.ok(fProd)
  assert.equal(fProd.verificationLevel, 'L3_prod_verified')
  assert.ok(fProd.excerpt.includes('线上验证通过'), 'locked verification evidence MUST survive excerpt budget truncation')
})

test('v2.2 #1 redacts cloud AK & Chinese/SQL user IDs, and hard-blocks highRisk episodes before sending to Server', async () => {
  const fakeCloudAk = ['LTAI', '5tFakeCloudAk12345678'].join('')
  const sample = `查询失败：${fakeCloudAk}，UserID 是 88776655，用户ID：99887766，SQL: SELECT * FROM t WHERE user_id IN (11223344, 55667788)`
  const out = redactText(sample)
  assert.ok(!out.includes(fakeCloudAk), `cloud AK leaked: ${out}`)
  assert.ok(!out.includes('88776655'), `Chinese UserID leaked: ${out}`)
  assert.ok(!out.includes('99887766'), `Chinese 用户ID leaked: ${out}`)
  assert.ok(!out.includes('11223344'), `SQL user_id IN list leaked: ${out}`)

  // End-to-end pre-send quarantine gate: an episode with uncontextualized 32-char hex token triggers highRisk -> 0 POSTs sent!
  const dir = mkdtempSync(join(tmpdir(), 'hv22-sens-gate-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    const rawHex = 'abcdef0123456789abcdef0123456789'
    writeFileSync(join(sessDir, 'risky.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'rk1', cwd: '/work/svc-a', git: { repository_url: 'https://git.corp.example/fin/svc-a.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `不对，PayClient.java 渠道原始值 ${rawHex} 不能写死在配置里！` }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `已修复 PayClient.java 移除 ${rawHex} 并单测验证通过 passed。` }] } }),
    ].join('\n') + '\n', 'utf8')

    let postCount = 0
    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) postCount += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(postCount, 0, 'highRisk sensitive episode MUST be quarantined locally and NEVER POSTed to Server')
    assert.equal(res.quarantinedSensitiveRisk, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.2 #2 rejects all 5 real verification false positives (#79, #149, #238, #244, #273)', () => {
  const checkL0 = (primaryRepo, relatedRepos, aiText, label) => {
    const res = scoreAndFormatEpisode({
      cwd: `/work/${primaryRepo.split('/').pop()}`,
      startTs: 1000,
      endTs: 2000,
      changedFiles: ['Service.java'],
      referencedFiles: ['Service.java'],
      exceptionNames: ['RuntimeException'],
      turns: [
        { role: 'user', text: '排查 Service.java 异常与发布状态', ts: 1000 },
        { role: 'assistant', text: aiText, ts: 2000 },
      ],
    }, { maxChars: 4000, sourceRepo: primaryRepo, primaryRepo, relatedRepos })
    assert.ok(res, label)
    assert.equal(res.verificationLevel, 'L0_unverified', `${label}: got ${res.verificationLevel} (${res.verificationEvidence})`)
  }

  // #79: primary is vcc-talos, CI pass explicitly refers to quota-service
  checkL0('https://git.corp.example/fin/vcc-talos', ['git.corp.example/fin/quota-service'], '根因排查中；quota-service 已按生产 3C 部署，CI 通过。', '#79 cross-service CI')
  // #149: primary is operator-server, CI pass refers to Hades AND rollout still building
  checkL0('https://git.corp.example/fin/operator-server', ['git.corp.example/fin/hades'], 'Hades 目前只确认真实 CI 通过，镜像正在构建，还没有新 Pod 启动验收结果。', '#149 cross-service building')
  // #238: bare "all checks passed" on previous pods (no CI/merge) -> NOT L2
  const f238 = scoreAndFormatEpisode({
    cwd: '/work/xapi',
    startTs: 1000,
    endTs: 2000,
    changedFiles: ['Xapi.java'],
    referencedFiles: ['Xapi.java'],
    exceptionNames: ['RuntimeException'],
    turns: [
      { role: 'user', text: '排查 Xapi.java 历史检查记录', ts: 1000 },
      { role: 'assistant', text: 'previous-frontends-reaudit.json: fresh checks of previous 21 applications / 30 Pods, all checks passed.', ts: 2000 },
    ],
  }, { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/xapi', primaryRepo: 'https://git.corp.example/fin/xapi' })
  assert.ok(f238)
  assert.notEqual(f238.verificationLevel, 'L2_ci_or_merge', '#238 must NOT be L2_ci_or_merge')
  // #244: conditional requirement ("只有...验证通过后，才能显式启用")
  checkL0('https://git.corp.example/fin/gu-bei', [], '根因在配置开关：只有配置校验、凭据检查和最小验证通过后，才能显式启用。', '#244 conditional')
  // #273: meta-negation ("仍不能说全绿测试通过")
  checkL0('https://git.corp.example/fin/gu-bei', [], '根因已定位；两条诚实边界（仍不能说"全绿测试通过"）：待继续补测。', '#273 meta-negation')
  // "cipher" / "financial" must NEVER match `\bCI\b` as L2_ci_or_merge!
  const fCipher = scoreAndFormatEpisode({
    cwd: '/work/rule-engine',
    startTs: 1000,
    endTs: 2000,
    changedFiles: ['RuleService.java'],
    referencedFiles: ['RuleService.java'],
    exceptionNames: ['RuntimeException'],
    turns: [
      { role: 'user', text: '排查 RuleService.java cipher 报错', ts: 1000 },
      { role: 'assistant', text: 'spawn 空 cipher 泄漏已 RED→GREEN 修复，单测验证通过 passed。', ts: 2000 },
    ],
  }, { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/rule-engine', primaryRepo: 'https://git.corp.example/fin/rule-engine' })
  assert.ok(fCipher)
  assert.equal(fCipher.verificationLevel, 'L1_local_test', 'substring "cipher" must NOT trigger L2_ci_or_merge')
})

test('v2.2 #3 cross-repo read-only tmpdir path extraction, #188 non-whitelisted subdir rejection, mirror-host dedup, and "能不能直接" non-correction', async () => {
  const wl = {
    allowed_hosts: ['git-a.corp.example', 'git-b.corp.example'],
    allowed_repo_paths: [
      'git-a.corp.example/fin/acs-service',
      'git-b.corp.example/fin/acs-service',
      'git-a.corp.example/fin/gu-bei',
      'git-b.corp.example/fin/gu-bei',
    ],
  }

  // 1) #188: changedFiles all under non-whitelisted `capital-agent-migration-2026/...` mentioning acs-service deeper in path -> REJECT!
  const r188 = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://git-a.corp.example/fin/ftbm_viewer.git',
    isMultiRepoParent: true,
    cwdSubrepoEntries: [{ dirName: 'acs-service', origin: 'https://git-a.corp.example/fin/acs-service.git' }],
    changedFiles: [
      'capital-agent-migration-2026/inventory/pilots/acs-service/ci-readiness.md',
      'capital-agent-migration-2026/tests/test_cicd_contract.py',
    ],
    excerptText: 'Migration checklist for acs-service ci-readiness',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(r188.allowed, false)
  assert.equal(r188.reason, 'parent_workspace_non_whitelisted_subdir')

  // 2) Ambiguous same-slug subrepos across two hosts -> fail closed instead of order-dependent guess!
  const rAmb = resolveEpisodeRepositories({
    isMultiRepoParent: true,
    cwdSubrepoEntries: [
      { dirName: 'acs-service', origin: 'https://git-a.corp.example/fin/acs-service.git' },
      { dirName: 'acs-service', origin: 'https://git-b.corp.example/fin/acs-service.git' },
    ],
    changedFiles: ['acs-service/src/Main.java'],
    excerptText: 'Modified acs-service/src/Main.java',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(rAmb.allowed, false)
  assert.equal(rAmb.reason, 'ambiguous_same_slug_subrepos')

  // 3) Mirror-host deduplication: primary git-a/gu-bei MUST NOT list git-b/gu-bei in relatedRepositories!
  const rMirror = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://git-a.corp.example/fin/gu-bei.git',
    excerptText: 'Investigated gu-bei calling acs-service',
    whitelist: wl,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(rMirror.allowed, true)
  assert.ok(!rMirror.relatedRepositories.some(r => r.endsWith('/gu-bei')), 'mirror host of primary repo MUST NOT appear in relatedRepositories')
  assert.equal(rMirror.relatedRepositories.filter(r => r.endsWith('/acs-service')).length, 1, 'same-slug mirror must be deduplicated in relatedRepositories')

  // 4) Cross-repo read-only inspection path inside tmpdir() extracted into inspectedLocalPaths
  const dir = mkdtempSync(join(tmpdir(), 'hv22-ro-path-'))
  try {
    const file = join(dir, 'ro.jsonl')
    const fakeBizPath = join(dir, 'vcc-talos', 'src', 'OrderService.java')
    writeFileSync(file, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'ro1', cwd: join(dir, 'skills') } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你能不能直接一次性解决完 每次来回改代码，看看 OrderService.java 报错' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:10Z', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${fakeBizPath}` }) } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现 OrderService.java 空指针根因。' }] } }),
    ].join('\n') + '\n', 'utf8')
    const delta = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: 0 })
    const eps = aggregateEventsIntoEpisodes(delta.events, { initialCwd: join(dir, 'skills') })
    assert.ok(eps[0].inspectedLocalPaths.some(p => p.includes('vcc-talos')), 'read-only tmpdir inspection path must be extracted')
    const fmt = scoreAndFormatEpisode(eps[0], { maxChars: 4000, sourceRepo: 'https://git-a.corp.example/fin/vcc-talos' })
    assert.ok(fmt)
    assert.equal(fmt.humanCorrections.length, 0, '"能不能直接" rhetorical question must NOT count as humanCorrection')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.3 #1 cross-batch pendingEpisode consistency: single-batch, multi-batch, and crash-resume yield identical count, repo, and hash', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv23-batch-parity-'))
  try {
    const file = join(dir, 'cross-batch.jsonl')
    const baseTs = Date.parse('2026-12-12T01:00:00Z')
    const tradePath = join(dir, 'vcc-trade-batch', 'src', 'PlanSyncService.java')
    const acsPath = join(dir, 'acs-service', 'src', 'AcsAccountService.java')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'bp1', cwd: dir } }),
      // Turn 1-2: user + tool edit in vcc-trade-batch
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseTs).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，vcc-trade-batch 同步还款计划不能覆盖已结清历史账期，排查 PlanSyncService.java 报错！' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseTs + 10_000).toISOString(), payload: { type: 'custom_tool_call', name: 'apply_patch', input: `*** Update File: ${tradePath}\n` } }),
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseTs + 20_000).toISOString(), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已定位 PlanSyncService.java 覆盖历史账期的根因。' }] } }),
      // Batch boundary cuts RIGHT HERE (after 3 events, mid-episode!)
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseTs + 30_000).toISOString(), payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: `cat ${acsPath}` }) } }),
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseTs + 40_000).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '顺便看一眼 AcsAccountService.java，确认不要改历史账户。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseTs + 50_000).toISOString(), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已确认只在 PlanSyncService.java 修复并单测验证通过 passed。' }] } }),
    ]
    writeFileSync(file, lines.join('\n') + '\n', 'utf8')

    // Mode A: Single-batch full read
    const singleDelta = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: 0, maxEventsPerBatch: 1000 })
    const singleAgg = aggregateEventsIncremental(singleDelta.events, { initialCwd: dir, isIntermediateBatch: false })

    // Mode B: Multi-batch inside one file (maxEventsPerBatch: 3)
    const multiEpisodes = []
    let offset = 0
    let meta = null
    let pending = null
    let guard = 0
    while (guard < 20) {
      guard += 1
      const d = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: offset, existingMeta: meta, maxEventsPerBatch: 3 })
      const isInter = Boolean(!d.eofReached && d.stats?.batchPaused)
      const a = aggregateEventsIncremental(d.events, { initialCwd: dir, initialPendingEpisode: pending, isIntermediateBatch: isInter })
      multiEpisodes.push(...a.episodes)
      meta = d.meta
      pending = a.pendingEpisode
      offset = d.nextReadOffset
      if (d.eofReached || !d.stats?.batchPaused) break
    }

    // Mode C: Crash/restart resume (JSON round-trip of pendingEpisode & meta between batches!)
    const resumeEpisodes = []
    offset = 0
    meta = null
    pending = null
    guard = 0
    while (guard < 20) {
      guard += 1
      const d = await streamParseSessionDelta({ filePath: file, kind: 'codex', startOffset: offset, existingMeta: meta, maxEventsPerBatch: 3 })
      const isInter = Boolean(!d.eofReached && d.stats?.batchPaused)
      const a = aggregateEventsIncremental(d.events, { initialCwd: dir, initialPendingEpisode: pending, isIntermediateBatch: isInter })
      resumeEpisodes.push(...a.episodes)
      // Simulate disk persistence across restart
      meta = JSON.parse(JSON.stringify(d.meta))
      pending = a.pendingEpisode ? JSON.parse(JSON.stringify(a.pendingEpisode)) : null
      offset = d.nextReadOffset
      if (d.eofReached || !d.stats?.batchPaused) break
    }

    assert.equal(singleAgg.episodes.length, 1)
    assert.equal(multiEpisodes.length, 1, 'intermediate batch MUST NOT emit duplicate episode (#60/#61 bug)')
    assert.equal(resumeEpisodes.length, 1, 'crash-resume MUST NOT emit duplicate episode')

    assert.deepEqual(multiEpisodes[0].modifiedLocalPaths, singleAgg.episodes[0].modifiedLocalPaths, 'multi-batch MUST preserve modifiedLocalPaths')
    assert.deepEqual(multiEpisodes[0].inspectedLocalPaths, singleAgg.episodes[0].inspectedLocalPaths, 'multi-batch MUST preserve inspectedLocalPaths')
    assert.deepEqual(resumeEpisodes[0].modifiedLocalPaths, singleAgg.episodes[0].modifiedLocalPaths, 'crash-resume MUST preserve modifiedLocalPaths')
    assert.deepEqual(resumeEpisodes[0].inspectedLocalPaths, singleAgg.episodes[0].inspectedLocalPaths, 'crash-resume MUST preserve inspectedLocalPaths')

    const fmtSingle = scoreAndFormatEpisode(singleAgg.episodes[0], { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/vcc-trade-batch', primaryRepo: 'https://git.corp.example/fin/vcc-trade-batch' })
    const fmtMulti = scoreAndFormatEpisode(multiEpisodes[0], { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/vcc-trade-batch', primaryRepo: 'https://git.corp.example/fin/vcc-trade-batch' })
    const fmtResume = scoreAndFormatEpisode(resumeEpisodes[0], { maxChars: 4000, sourceRepo: 'https://git.corp.example/fin/vcc-trade-batch', primaryRepo: 'https://git.corp.example/fin/vcc-trade-batch' })
    assert.equal(fmtMulti.episodeHash, fmtSingle.episodeHash, 'multi-batch hash MUST equal single-batch hash')
    assert.equal(fmtResume.episodeHash, fmtSingle.episodeHash, 'crash-resume hash MUST equal single-batch hash')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.3 #2 L2 verification eliminates #90/#95/#96/#98/#184/#469 and CI lint false positives while keeping real L2', () => {
  const mkFmt = (primaryRepo, relatedRepos, aiText) => scoreAndFormatEpisode({
    cwd: '/work/svc',
    startTs: 1000,
    endTs: 2000,
    changedFiles: ['PayService.java'],
    referencedFiles: ['PayService.java'],
    exceptionNames: ['IllegalStateException'],
    turns: [
      { role: 'user', text: '排查 PayService.java IllegalStateException 报错，不要改业务边界', ts: 1000 },
      { role: 'assistant', text: aiText, ts: 2000 },
    ],
  }, { maxChars: 4000, sourceRepo: primaryRepo, primaryRepo, relatedRepos })

  // #90: "未确认流水线通过" -> L0
  const f90 = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因已定位，流水线刚触发，目前未确认流水线通过。')
  assert.equal(f90.verificationLevel, 'L0_unverified', '#90 未确认流水线通过 must be L0')

  // #95: conditional + "通过" preposition ("如果...CI 机器人账号，通过组权限统一授权") -> L0
  const f95 = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因在于权限隔离：如果改用一个专门的 CI 机器人账号，通过组权限统一授权即可避免泄露。')
  assert.equal(f95.verificationLevel, 'L0_unverified', '#95 conditional CI + preposition 通过 must be L0')

  // #96: CI failed mid-build ("GuBei 的 CI 1501 也已从运行变为失败：测试通过，rootless 构建在 bud 阶段退出，没有发布镜像") -> NEVER L2!
  const f96 = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因已定位；GuBei 的 CI 1501 也已从运行变为失败：测试通过，rootless 构建在 bud 阶段退出，没有发布镜像。')
  assert.notEqual(f96.verificationLevel, 'L2_ci_or_merge', '#96 failed CI build must NOT be L2')
  assert.equal(f96.verificationLevel, 'L0_unverified', '#96 failed CI build clause must be L0')

  // #98: 3-char other service `msg` CI passed attributed to `vcc-talos` -> L0!
  const f98 = mkFmt('https://git.corp.example/fin/vcc-talos', ['git.corp.example/fin/msg'], '根因已排查；msg 驱动修复已合并并部署，163 项检查、原生 CI 五个任务均通过。')
  assert.equal(f98.verificationLevel, 'L0_unverified', '#98 3-char other service `msg` must NOT grant L2 to vcc-talos')

  // #184: build job failed ("测试和依赖预检通过，隔离构建 job 226 在 npm 启动探针处失败") -> NEVER L2!
  const f184 = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因已定位；测试和依赖预检通过，隔离构建 job 226 在 npm 启动探针处失败。')
  assert.notEqual(f184.verificationLevel, 'L2_ci_or_merge', '#184 failed build job must NOT be L2')

  // #469: image job exception & not yet run ("代码测试已通过，但镜像任务遇到异常，尚未执行") -> NEVER L2!
  const f469 = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因已修复，代码测试已通过，但镜像任务遇到拉取异常，尚未执行。')
  assert.notEqual(f469.verificationLevel, 'L2_ci_or_merge', '#469 unexecuted image job must NOT be L2')

  // CI lint / syntax check / precheck -> NEVER L2 (at most L1)!
  const fLint = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因在配置缩进，GitLab CI lint 语法检查通过。')
  assert.notEqual(fLint.verificationLevel, 'L2_ci_or_merge', 'CI lint syntax check must NOT earn L2_ci_or_merge')

  // Genuine L2 on primary repo -> STILL L2!
  const fRealL2 = mkFmt('https://git.corp.example/fin/gu-bei', [], '根因已修复并推送，gu-bei GitLab CI 流水线全绿通过。')
  assert.equal(fRealL2.verificationLevel, 'L2_ci_or_merge', 'genuine primary-repo CI green must remain L2_ci_or_merge')
})

test('v2.3 #3 redaction closes space-separated AccessKey/token, Chinese password, SignSN, and private IPv4 repo display URL', () => {
  const fakeSecret = ['AbCdEf', '1234567890', 'XyZwVu9876'].join('')
  const fakeToken = ['tok', '9876543210', 'AbCdEfGhIj'].join('')
  const fakePwd = ['cfca', '2026', 'Prod!'].join('')
  const fakeSn = ['1002003004005006'].join('')
  const fakeIp = ['172', '24', '223', '194'].join('.')

  const sample = [
    `AccessKey Secret ${fakeSecret}`,
    `- token ${fakeToken}`,
    `请核对签名证书密码是否为 \`${fakePwd}\` 以及历史密码是否仍为 \`${fakePwd}\``,
    `报文头 SignSN=${fakeSn}，证书序列号是 \`${fakeSn}\``,
  ].join('\n')

  assert.equal(assessRedactionRisk(sample).highRisk, true, 'raw sample MUST trigger highRisk')
  const redacted = redactText(sample)
  assert.ok(!redacted.includes(fakeSecret), 'space-separated AccessKey Secret must be redacted')
  assert.ok(!redacted.includes(fakeToken), 'space-separated - token must be redacted')
  assert.ok(!redacted.includes(fakePwd), 'Chinese password literal must be redacted')
  assert.ok(!redacted.includes(fakeSn), 'SignSN and Chinese cert serial number must be redacted')
  assert.equal(assessRedactionRisk(redacted).highRisk, false, `redacted output must be clean, got: ${JSON.stringify(assessRedactionRisk(redacted))}`)

  const repoWithIp = `https://${fakeIp}/fin/svc-pay`
  assert.equal(sanitizeRepoDisplayUrl(repoWithIp), 'https://internal-git/fin/svc-pay')
  const fmt = scoreAndFormatEpisode({
    cwd: '/work/svc-pay',
    startTs: 1000,
    endTs: 2000,
    changedFiles: ['PayService.java'],
    referencedFiles: ['PayService.java'],
    exceptionNames: ['IllegalStateException'],
    turns: [
      { role: 'user', text: '不对，svc-pay 不能覆盖老通道签名配置，排查 PayService.java 报错', ts: 1000 },
      { role: 'assistant', text: '已修复 PayService.java 根因，测试通过 passed。', ts: 2000 },
    ],
  }, { maxChars: 4000, sourceRepo: repoWithIp, primaryRepo: repoWithIp })
  assert.ok(fmt)
  assert.ok(!fmt.excerpt.includes(fakeIp), 'raw private IPv4 must NOT appear in formatted excerpt')
  assert.ok(fmt.excerpt.includes('internal-git/fin/svc-pay'), 'formatted metadata must use internal-git display host')
  assert.equal(fmt.redactionRisk.highRisk, false)
})

test('v2.4 async recheck counts already_processed(recorded/quarantined) accurately without misclassifying as skippedLowValue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hv24-async-stats-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(sessDir, { recursive: true })
    writeFileSync(join(sessDir, 'async-ok.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'a1', cwd: '/work/svc-a', git: { repository_url: 'https://git.corp.example/fin/svc-a.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，ASYNC_RULE_A 不能覆盖历史对账状态，排查 SyncService.java！' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-12T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已在 SyncService.java 修复并单测验证通过 passed。' }] } }),
    ].join('\n') + '\n', 'utf8')

    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'already_processed', previousStatus: 'recorded', docId: 'doc_async_1' } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(res.recorded, 1, 'already_processed with previousStatus=recorded MUST count as recorded')
    assert.equal(res.skippedLowValue, 0, 'already_processed(recorded) MUST NOT count as skippedLowValue')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.5 P1 cross-repo boundary blocks out-of-whitelist modified repo from falling back to whitelisted read-only reference repo, and passes session_id', async () => {
  const whitelist = {
    allowed_hosts: ['git.corp.example'],
    allowed_repo_paths: ['git.corp.example/fin/svc-ref'],
  }
  const blocked = resolveEpisodeRepositories({
    modifiedRepoUrls: ['https://github.com/personal/private-app.git'],
    touchedRepoUrls: ['https://git.corp.example/fin/svc-ref.git'],
    excerptText: '修改了 private-app 的核心逻辑，同时参考了 svc-ref 的接口定义。',
    whitelist,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(blocked.allowed, false, 'out-of-whitelist modified repo MUST NOT fall back to whitelisted read-only reference repo')
  assert.equal(blocked.reason, 'modified_repos_outside_whitelist')

  // Pure read-only investigation (ZERO modified repos) referencing whitelisted svc-ref still resolves cleanly!
  const readOnly = resolveEpisodeRepositories({
    modifiedRepoUrls: [],
    touchedRepoUrls: ['https://git.corp.example/fin/svc-ref.git'],
    excerptText: '只读排查 svc-ref 的回调超时问题并定位根因。',
    whitelist,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(readOnly.allowed, true)
  assert.equal(readOnly.primaryRepository, 'https://git.corp.example/fin/svc-ref')

  // End-to-end session_id forwarding + no stale workspace HEAD fallback on >24h historical session
  const dir = mkdtempSync(join(tmpdir(), 'hv25-sess-id-'))
  try {
    const sessDir = join(dir, '.codex', 'sessions', '2026', '12', '01')
    mkdirSync(sessDir, { recursive: true })
    writeFileSync(join(sessDir, 'hist-session.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess_hist_trace_99', cwd: '/work/svc-ref', git: { repository_url: 'https://git.corp.example/fin/svc-ref.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '不对，HIST_TRACE_RULE 严禁覆盖历史账期，排查 LedgerSync.java！' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T01:02:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已确认 HIST_TRACE_RULE 并在 LedgerSync.java 修复验证通过 passed。' }] } }),
    ].join('\n') + '\n', 'utf8')
    const posted = []
    const res = await runHarvesterOnce({
      homeDir: dir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u1',
      lookbackDays: 30,
      debounceActiveMs: 0,
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          posted.push(JSON.parse(init.body))
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: 'doc_hist_1' } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    assert.equal(res.ok, true)
    assert.equal(posted.length, 1)
    assert.equal(posted[0].session_id, 'sess_hist_trace_99', 'harvester POST MUST include stable session_id')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
