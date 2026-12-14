import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildEngineeringExcerpt,
  runHarvesterOnce,
  isRepoAllowed,
  matchBestWhitelistedSubrepo,
  matchWhitelistRepoFromExcerpt,
  parseClaudeSessionJsonl,
  parseCodexSessionJsonl,
  parseGitRemoteLocator,
  redactLocalText,
  splitSessionIntoSegments,
} from './cap-session-harvester.mjs'

test('whitelist enforces enterprise hosts and exact public repos without hardcoding', () => {
  const wl = {
    allowed_hosts: ['git.corp.example'],
    allowed_repo_paths: ['git.corp.example/team/svc-a', 'github.com/org/allowed-repo'],
  }
  assert.equal(parseGitRemoteLocator('git@git.corp.example:team/svc-b.git').host, 'git.corp.example')
  assert.equal(isRepoAllowed('git@git.corp.example:team/svc-b.git', wl).allowed, true)
  assert.equal(isRepoAllowed('https://github.com/org/allowed-repo.git', wl).allowed, true)
  assert.equal(isRepoAllowed('https://github.com/someone/personal-notes.git', wl).allowed, false)
})

test('parsers extract Codex and Claude sessions and engineering filter blocks non-dev chatter', () => {
  const codexRaw = [
    JSON.stringify({ type: 'session_meta', payload: { cwd: '/tmp/repo-a', git: { commit_hash: 'abcdef1234567890' } } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'NullPointerException in OrderService.java:42 when order is cancelled' }] } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'final', content: [{ type: 'output_text', text: 'Root cause: OrderService.java did not guard null cancelReason before calling trim(). Added Objects.requireNonNullElse and verified with mvn test.' }] } }),
  ].join('\n')
  const codex = parseCodexSessionJsonl(codexRaw)
  assert.equal(codex.cwd, '/tmp/repo-a')
  assert.equal(codex.turns.length, 2)
  const excerpt = buildEngineeringExcerpt(codex.turns)
  assert.ok(excerpt && excerpt.changedFilesHint.includes('OrderService.java'))

  const claudeRaw = [
    JSON.stringify({ type: 'user', cwd: '/tmp/repo-b', message: { role: 'user', content: '今天中午吃什么好呢？' } }),
    JSON.stringify({ type: 'assistant', cwd: '/tmp/repo-b', message: { role: 'assistant', content: [{ type: 'text', text: '可以吃拉面或者盖浇饭，天气不错出去走走挺好的。' }] } }),
  ].join('\n')
  const claude = parseClaudeSessionJsonl(claudeRaw)
  assert.equal(buildEngineeringExcerpt(claude.turns), null)
})

test('redactLocalText strips credentials and PII locally', () => {
  const out = redactLocalText('Bearer eyJabcdef1234567890 glpat-abc123456789012345 13912345678')
  assert.ok(!out.includes('glpat-abc123456789012345'))
  assert.ok(!out.includes('13912345678'))
  assert.ok(out.includes('[REDACTED_PHONE]'))
})

test('parseCodexSessionJsonl skips internal guardian approval subagent sessions', () => {
  const guardianRaw = [
    JSON.stringify({ type: 'session_meta', payload: { cwd: '/tmp/repo-a', source: { subagent: { other: 'guardian' } } } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', channel: 'final', content: [{ type: 'output_text', text: '{"risk_level":"low","outcome":"allow"}' }] } }),
  ].join('\n')
  const parsed = parseCodexSessionJsonl(guardianRaw)
  assert.equal(parsed.isInternalSubagent, true)
  assert.equal(parsed.turns.length, 0)
})

test('buildEngineeringExcerpt preserves high-signal middle root-cause turns in long sessions', () => {
  const turns = [
    { role: 'user', text: 'Investigate API 415 failure in OrderController.java' },
    { role: 'assistant', text: 'Checking controller annotations and request content-type.' },
  ]
  for (let i = 0; i < 6; i += 1) turns.push({ role: 'assistant', text: `Routine step ${i}: checking branch list.` })
  turns.push({ role: 'user', text: 'Why is HttpMediaTypeNotSupportedException thrown on POST?' })
  turns.push({ role: 'assistant', text: '根因定位：OrderController.java 缺少 consumes=application/json 兼容，且网关转发丢失 charset。修复：改为显式支持 APPLICATION_JSON_VALUE 并补充单测验证。' })
  for (let i = 0; i < 10; i += 1) turns.push({ role: 'assistant', text: `Wrap-up turn ${i}: git push and PR status checked, all green.` })
  const res = buildEngineeringExcerpt(turns, 9000)
  assert.ok(res && res.excerpt.includes('HttpMediaTypeNotSupportedException'))
  assert.ok(res.excerpt.includes('根因定位'))
})

test('matchBestWhitelistedSubrepo attributes multi-repo parent workspace session to the most-referenced whitelisted repo', () => {
  const candidates = [
    { dirName: 'svc-alpha', repoSlug: 'svc-alpha', gitInfo: { origin: 'https://git.corp.example/team/svc-alpha' } },
    { dirName: 'svc-beta', repoSlug: 'svc-beta', gitInfo: { origin: 'https://git.corp.example/team/svc-beta' } },
  ]
  const picked = matchBestWhitelistedSubrepo(
    candidates,
    'Investigated timeout in svc-beta/src/PaymentClient.java caused by svc-beta retry loop after calling svc-alpha.',
  )
  assert.equal(picked?.repoSlug, 'svc-beta')
  assert.equal(matchBestWhitelistedSubrepo(candidates, 'General discussion about unrelated personal notes.'), null)
})

test('splitSessionIntoSegments splits mega-sessions by 30m idle gap or 24 turns and matches whitelisted repo from excerpt', () => {
  const baseTs = Date.parse('2026-12-10T02:00:00Z')
  const turns = []
  for (let i = 0; i < 16; i += 1) {
    turns.push({ role: i % 2 === 0 ? 'user' : 'assistant', text: `Task A turn ${i} in svc-pay/PayService.java`, ts: baseTs + i * 60_000 })
  }
  // 2 hours later, same mega-session switches to another task/repo
  for (let i = 0; i < 16; i += 1) {
    turns.push({ role: i % 2 === 0 ? 'user' : 'assistant', text: `Task B turn ${i} in svc-order/OrderJob.java`, ts: baseTs + 3 * 3600_000 + i * 60_000 })
  }
  const segs = splitSessionIntoSegments(turns)
  assert.equal(segs.length, 2)
  assert.equal(segs[0].index, 1) // newest first
  assert.equal(segs[1].index, 0)

  const wl = {
    allowed_hosts: ['git.corp.example'],
    allowed_repo_paths: ['git.corp.example/fin/svc-pay', 'git.corp.example/fin/svc-order'],
  }
  const m = matchWhitelistRepoFromExcerpt('Fixed deadlock in svc-order/src/OrderJob.java when retrying callback.', wl)
  assert.equal(m?.repoSlug, 'svc-order')
  assert.equal(matchWhitelistRepoFromExcerpt('Chatting about lunch and weekend plans.', wl), null)
})

test('buildEngineeringExcerpt prioritizes human business-boundary and correction guidance turns', () => {
  const turns = [
    { role: 'user', text: '帮我改一下 OrderCancelService.java 的取消逻辑' },
    { role: 'assistant', text: '我先看下 OrderCancelService.java 的现有实现' },
  ]
  for (let i = 0; i < 16; i += 1) {
    turns.push({ role: 'user', text: `继续看看第 ${i} 步` })
    turns.push({ role: 'assistant', text: `Checked file OrderCancelService.java line ${i * 10} without stack error` })
  }
  // Insert a critical human business-boundary correction in the middle (no filename, no stack trace)
  turns.splice(10, 0,
    { role: 'user', text: '不对，业务上不能直接释放额度！财务对账依赖取消中间态，必须等上游资金方确认回执后才能异步释放，老数据要保持兼容。' },
    { role: 'assistant', text: '明白，已调整方案：先落中间态，等回调确认后再释放额度。' },
  )
  const built = buildEngineeringExcerpt(turns, 9000)
  assert.ok(built)
  assert.match(built.excerpt, /研发原话 \/ 业务指引/)
  assert.match(built.excerpt, /业务上不能直接释放额度/)
  assert.match(built.excerpt, /财务对账依赖取消中间态/)
})

test('#12 buildEngineeringExcerpt preserves middle human corrections even when aggressive maxChars truncation triggers', () => {
  const turns = [
    { role: 'user', text: 'Investigate OrderCancelService.java cancellation bug ' + 'A'.repeat(2200) },
    { role: 'assistant', text: 'Checking OrderCancelService.java ' + 'B'.repeat(2200) },
    { role: 'user', text: '不对，注意业务规则：绝对禁止在取消接口同步扣减历史账单，必须走异步对账兜底！' },
    { role: 'assistant', text: '已确认该业务约束并调整异步对账逻辑 ' + 'C'.repeat(2200) },
    { role: 'user', text: '帮我收尾发布验证 ' + 'D'.repeat(2200) },
    { role: 'assistant', text: 'Fixed OrderCancelService.java and verified tests ' + 'E'.repeat(2200) },
  ]
  // Tight maxChars forces truncation (total > 11,000 chars vs maxChars=2500)
  const built = buildEngineeringExcerpt(turns, 2500)
  assert.ok(built)
  assert.ok(built.excerpt.includes('绝对禁止在取消接口同步扣减历史账单'), 'middle human correction must survive maxChars truncation')
})

test('#8 & #9 runHarvesterOnce resumes interrupted mega-sessions and re-checks stale queued_async entries', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-harvester-audit-'))
  try {
    const codexDir = join(dir, '.codex', 'sessions', '2026', '12', '12')
    mkdirSync(codexDir, { recursive: true })
    const stateFile = join(dir, '.capital-agent', 'harvester-state.json')
    const baseTs = Date.parse('2026-12-10T02:00:00Z')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { cwd: '/tmp/repo-a', git: { repository_url: 'https://git.corp.example/fin/svc-pay.git', commit_hash: 'a'.repeat(40) } } }),
    ]
    for (let i = 0; i < 16; i += 1) {
      lines.push(JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseTs + i * 60_000).toISOString(),
        payload: { type: 'message', role: i % 2 === 0 ? 'user' : 'assistant', channel: 'final', content: [{ type: i % 2 === 0 ? 'input_text' : 'output_text', text: `Task A NullPointerException fix in svc-pay/PayService.java turn ${i} root cause verified with unit test` }] },
      }))
    }
    for (let i = 0; i < 16; i += 1) {
      lines.push(JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseTs + 3 * 3600_000 + i * 60_000).toISOString(),
        payload: { type: 'message', role: i % 2 === 0 ? 'user' : 'assistant', channel: 'final', content: [{ type: i % 2 === 0 ? 'input_text' : 'output_text', text: `Task B IllegalStateException fix in svc-pay/RefundJob.java turn ${i} root cause verified with unit test` }] },
      }))
    }
    const sessionPath = join(codexDir, 'mega.jsonl')
    writeFileSync(sessionPath, lines.join('\n') + '\n', 'utf8')

    const submittedHashes = []
    let mode = 'queued_then_record'
    const fetchImpl = async (url, init) => {
      const u = String(url)
      if (u.endsWith('/api/experience/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }) }
      }
      if (u.endsWith('/api/experience/harvester/distill-and-record')) {
        const body = JSON.parse(init.body)
        submittedHashes.push(body.source_hash)
        const st = mode === 'queued_then_record' && submittedHashes.length === 1 ? 'queued_async' : 'recorded'
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: st, docId: st === 'recorded' ? 'doc_1' : '' } }) }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
    }

    // Pass 1 with maxPerPass=1 interrupts after 1st segment (which also returns queued_async)
    const r1 = await runHarvesterOnce({
      serverUrl: 'https://agent.corp.example',
      userKey: 'k1',
      homeDir: dir,
      stateFile,
      lookbackDays: 30,
      maxPerPass: 1,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(r1.submitted, 1)
    assert.equal(r1.queuedAsync, 1)
    const st1 = JSON.parse(readFileSync(stateFile, 'utf8'))
    assert.equal(st1.files[sessionPath].incomplete, true, 'interrupted mega-session MUST be marked incomplete')

    // Pass 2 resumes immediately and harvests the remaining 2nd segment (instead of skipping whole file!)
    const r2 = await runHarvesterOnce({
      serverUrl: 'https://agent.corp.example',
      userKey: 'k1',
      homeDir: dir,
      stateFile,
      lookbackDays: 30,
      maxPerPass: 5,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(r2.submitted, 1)
    assert.equal(r2.recorded, 1)
    // File is still incomplete because segment 1 was queued_async (not terminal yet)
    const st2 = JSON.parse(readFileSync(stateFile, 'utf8'))
    assert.equal(st2.files[sessionPath].incomplete, true)

    // Age segment 1's queued_async past 10m grace window -> Pass 3 MUST re-check segment 1 and complete file!
    for (const [k, v] of Object.entries(st2.files)) {
      if (v.status === 'queued_async') v.submittedAt = Date.now() - 15 * 60_000
    }
    writeFileSync(stateFile, JSON.stringify(st2), 'utf8')
    const r3 = await runHarvesterOnce({
      serverUrl: 'https://agent.corp.example',
      userKey: 'k1',
      homeDir: dir,
      stateFile,
      lookbackDays: 30,
      maxPerPass: 5,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(r3.submitted, 1)
    assert.equal(r3.recorded, 1)
    const st3 = JSON.parse(readFileSync(stateFile, 'utf8'))
    assert.equal(st3.files[sessionPath].incomplete, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P1-3: harvester heartbeat summary reports errors, queuedAsync, outboxPending, retryBacklog, oldestPendingAgeSec, and lastError', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-harvester-hb-'))
  try {
    const codexDir = join(dir, '.codex', 'sessions', '2026', '12', '14')
    mkdirSync(codexDir, { recursive: true })
    const sessionPath = join(codexDir, 'hb-session.jsonl')
    const baseTs = Date.now() - 120_000
    const lines = [
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id: 'hb-1',
          cwd: '/tmp/repo-hb',
          git: { repository_url: 'https://git.corp.example/fin/order-svc.git', commit_hash: 'b'.repeat(40) },
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseTs).toISOString(),
        payload: {
          type: 'message',
          role: 'user',
          channel: 'final',
          content: [{ type: 'input_text', text: '排查 OrderService.java 退款幂等异常，不要只看单表，还要核对 vcc_talos 在途订单和放款记录，否则会误恢复额度。' }],
        },
      }),
      JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseTs + 30_000).toISOString(),
        payload: {
          type: 'message',
          role: 'assistant',
          channel: 'final',
          content: [{ type: 'output_text', text: '已确认 OrderService.java 缺少在途校验，已补齐 vcc_talos 订单与放款查询，单元测试全部通过并已验证回归用例。' }],
        },
      }),
    ]
    writeFileSync(sessionPath, lines.join('\n') + '\n', 'utf8')

    const heartbeats = []
    const stateFile = join(dir, '.capital-agent', 'harvester-state.json')
    const fetchImpl = async (url, opts = {}) => {
      const u = String(url)
      if (u.endsWith('/api/experience/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0, data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] } }),
        }
      }
      if (u.endsWith('/api/experience/harvester/distill-and-record')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0, data: { ok: false, status: 'llm_parse_failed', reason: 'invalid_json' } }),
        }
      }
      if (u.endsWith('/api/experience/harvester/heartbeat')) {
        heartbeats.push(JSON.parse(opts.body || '{}'))
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
    }

    const res = await runHarvesterOnce({
      serverUrl: 'https://agent.corp.example',
      userKey: 'k1',
      homeDir: dir,
      stateFile,
      lookbackDays: 30,
      maxPerPass: 5,
      debounceActiveMs: 0,
      fetchImpl,
    })
    assert.equal(res.errors, 1)
    assert.equal(res.status, 'all_failed')
    assert.equal(heartbeats.length, 1)
    const hb = heartbeats[0].summary
    assert.equal(hb.errors, 1)
    assert.equal(hb.status, 'all_failed')
    assert.equal(hb.ok, false)
    assert.equal(hb.retryBacklog, 1)
    assert.equal(hb.outboxPending, 1)
    assert.equal(hb.lastError, 'invalid_json')
    assert.ok(typeof hb.oldestPendingAgeSec === 'number' && hb.oldestPendingAgeSec >= 0)
    assert.equal(hb.queuedAsync, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
