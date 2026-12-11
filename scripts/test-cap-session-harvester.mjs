import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildEngineeringExcerpt,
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
