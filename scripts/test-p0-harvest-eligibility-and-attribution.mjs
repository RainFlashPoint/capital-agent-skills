import test from 'node:test'
import assert from 'node:assert/strict'
import { execSync, spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path, { join } from 'node:path'
import os, { tmpdir } from 'node:os'

import {
  aggregateEventsIntoEpisodes,
  appendOutboxEpisode,
  assessOutboxItemEligibility,
  computeFileIdentity,
  computeOutboxScopeKey,
  resolveEpisodeRepositories,
  scoreAndFormatEpisode,
  segmentEpisodeByTopic,
  streamParseSessionDelta,
} from './harvester-stream-v2.mjs'
import {
  isRepoAllowed,
  parseGitRemoteLocator,
  runHarvesterOnce,
} from './cap-session-harvester.mjs'

const WHITELIST = {
  allowed_hosts: ['git.corp.example'],
  allowed_repo_paths: [
    'git.corp.example/fin/ftbm_viewer',
    'git.corp.example/fin/vcc-talos',
    'git.corp.example/fin/capital-agent-server',
    'git.corp.example/fin/capital-agent-ticket',
  ],
}

function writeCodexSession(homeDir, relName, meta, turnPairs) {
  const sessDir = join(homeDir, '.codex', 'sessions', '2027', '01', '01')
  mkdirSync(sessDir, { recursive: true })
  const file = join(sessDir, relName)
  const baseTs = Date.parse('2027-01-01T01:00:00Z')
  const lines = [JSON.stringify({ type: 'session_meta', payload: meta })]
  let idx = 0
  for (const [role, text] of turnPairs) {
    lines.push(JSON.stringify({
      type: 'response_item',
      timestamp: new Date(baseTs + idx * 15_000).toISOString(),
      payload: {
        type: 'message',
        role,
        content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
      },
    }))
    idx += 1
  }
  writeFileSync(file, lines.join('\n') + '\n', 'utf8')
  return file
}

async function runIsolatedHarvest(homeDir, { env = {} } = {}) {
  const posted = []
  const savedEnv = {}
  for (const [k, v] of Object.entries(env)) {
    savedEnv[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    const res = await runHarvesterOnce({
      homeDir,
      serverUrl: 'https://agent.corp.example',
      userKey: 'u_test_p0',
      lookbackDays: 30,
      maxPerPass: 20,
      debounceActiveMs: 0,
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/config')) {
          return { ok: true, status: 200, json: async () => ({ code: 0, data: WHITELIST }) }
        }
        if (String(url).endsWith('/distill-and-record')) {
          posted.push(JSON.parse(init.body))
          return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true, status: 'recorded', docId: `doc_${posted.length}` } }) }
        }
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { ok: true } }) }
      },
    })
    const scopeKey = computeOutboxScopeKey('https://agent.corp.example', 'u_test_p0')
    const outboxPath = join(homeDir, '.capital-agent', `harvester-outbox-${scopeKey}.jsonl`)
    let outboxText = ''
    try { outboxText = readFileSync(outboxPath, 'utf8') } catch {}
    return { res, posted, outboxText }
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test('P0-1 #1 blocks private travel chat even with "不对"/"先别改" human corrections', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-travel-'))
  try {
    writeCodexSession(dir, 'travel.jsonl', {
      id: 'sess-travel',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '帮我安排一下这周末去杭州旅游的行程，机票和酒店预订有什么建议？'],
      ['assistant', '建议周五晚飞杭州，住西湖附近酒店，周六逛灵隐寺和龙井村，周日吃本地美食。'],
      ['user', '不对，先别改酒店，你搞错了，我不想去灵隐寺，换个轻松点的周末出游路线。'],
      ['assistant', '好的，已调整为西溪湿地和南宋御街的轻松两日游路线。'],
    ])
    const { res, posted, outboxText } = await runIsolatedHarvest(dir)
    assert.equal(res.ok, true)
    assert.equal(posted.length, 0, 'private travel chat MUST NOT be sent over HTTP')
    assert.equal(outboxText.trim(), '', 'private travel chat MUST NOT enter Outbox')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-1 #2 blocks Blender/Mixamo personal animation creation and annual review PPT sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-nonrd-'))
  try {
    writeCodexSession(dir, 'blender.jsonl', {
      id: 'sess-blender',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '我用 Blender 导入 Mixamo 角色做骨骼绑定和蒙皮，关键帧动画制作导出后肩膀变形怎么办？'],
      ['assistant', '可以在 Blender 里检查权重绘制和骨骼轴向，重新烘焙关键帧后再导出。'],
      ['user', '不对，我不是要重绑骨骼，先别改权重，只调整一下关键帧插值曲线。'],
      ['assistant', '好的，可以在 Graph Editor 中将关键帧插值改为 Bezier 平滑过渡。'],
    ])
    writeCodexSession(dir, 'ppt.jsonl', {
      id: 'sess-ppt',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '帮我调整一下年度述职 PPT，老板要求严格使用三页模板，第一页写年度成果，第二页写个人成长。'],
      ['assistant', '好的，年度述职报告建议控制在三页模板内，每页不超过 4 条核心要点。'],
      ['user', '不对，先别改第三页，第二页把晋升答辩的亮点精简成三行。'],
      ['assistant', '已按三页模板重新排版年度述职 PPT 大纲。'],
    ])
    writeCodexSession(dir, 'generic-tech.jsonl', {
      id: 'sess-generic',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '周末听朋友聊到 GitHub 上最近很火的 AI 开源项目，用 API 接个小工具挺有意思的。'],
      ['assistant', '是的，现在很多个人项目都会调用公开 API 结合 AI 做小工具。'],
      ['user', '不对，你搞错了，我只是随口聊聊，不打算写代码。'],
      ['assistant', '明白，那咱们就随便聊聊最新趋势。'],
    ])
    const { posted, outboxText } = await runIsolatedHarvest(dir)
    assert.equal(posted.length, 0, 'Blender/PPT/generic-tech chats MUST NOT be sent')
    assert.equal(outboxText.trim(), '', 'Blender/PPT/generic-tech chats MUST NOT enter Outbox')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-1 #3 preserves zero-diff production investigation and real business-rule human correction', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-rd-keep-'))
  try {
    writeCodexSession(dir, 'prod-inv.jsonl', {
      id: 'sess-prod-inv',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '帮我只读排查生产工单 YFGDZZ-5650，客户通过新网线下还款但 acsdb.acs_plan 未更新，不要改代码。'],
      ['assistant', '已查询 pro-zt-acs-service 日志与 acsdb.acs_trans 流水，根因是销账成功但 ACS 入账交易状态为 Failed，账单仍处于逾期状态，因此必须保留工单人工核对。'],
      ['user', '不对，你漏了一条业务规则：没查到公司收款流水不能直接判定客户直转外部资方，必须核实后再下结论。'],
      ['assistant', '已确认并修正该业务口径：未匹配公司收款仅能说明暂未查到入账，不能推定客户直转资方，后续核查严格遵守该边界并回归验证通过 passed。'],
    ])
    const { res, posted } = await runIsolatedHarvest(dir)
    assert.equal(res.ok, true)
    assert.equal(posted.length, 1, 'zero-diff production investigation + business-rule correction MUST be harvested')
    assert.match(posted[0].excerpt, /YFGDZZ-5650|acsdb\.acs_plan|业务口径|业务规则/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-1 #4 segments mixed R&D -> Annual Review -> R&D long session cleanly without leaking non-R&D text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-mixed-'))
  try {
    writeCodexSession(dir, 'mixed-long.jsonl', {
      id: 'sess-mixed',
      cwd: '/work/capital-agent-server',
      git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' },
    }, [
      ['user', '排查 capital-agent-server 日志巡查漏查根因：Ticket 重启期间 fetch failed 导致 24 个服务未补查。'],
      ['assistant', '根因是 src/services/log-patrol.mjs 未对失败窗口入队重试，修复并在原时间窗口补齐后 pytest/node --test 回归验证通过 passed。'],
      ['user', '顺便帮我改一下年度述职 PPT，要求严格三页模板，把今年年终总结和绩效自评精简一下。'],
      ['assistant', '好的，年度述职报告三页模板建议第一页放核心成果，第二页放方法论，第三页放明年规划。'],
      ['user', '回到工作，帮我复核 src/services/cross-repo-applicability.mjs 反例过滤误杀绑卡协议迁移导入的根因。'],
      ['assistant', '根因是 matched_card_counterexample 仅按业务名词重合误杀，区分主体与动作后 28 个历史任务回放验证通过 passed。'],
    ])
    const { posted, outboxText } = await runIsolatedHarvest(dir)
    assert.equal(posted.length, 2, 'MUST extract ONLY the 2 R&D segments (before and after annual review)')
    const allSent = posted.map(p => p.excerpt).join('\n')
    assert.match(allSent, /log-patrol\.mjs|日志巡查/)
    assert.match(allSent, /cross-repo-applicability\.mjs|反例/)
    assert.doesNotMatch(allSent, /年度述职|三页模板|绩效自评/, 'Annual review text MUST NOT appear in HTTP payload')
    assert.doesNotMatch(outboxText, /年度述职|三页模板|绩效自评/, 'Annual review text MUST NOT appear in Outbox')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-1 #5 blocks legacy cached private Outbox item on retry without sending HTTP or storing private text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-old-outbox-'))
  try {
    const scopeKey = computeOutboxScopeKey('https://agent.corp.example', 'u_test_p0')
    const outboxFile = join(dir, '.capital-agent', `harvester-outbox-${scopeKey}.jsonl`)
    appendOutboxEpisode(outboxFile, {
      episodeId: 'ep_legacy_priv_1',
      episodeKey: 'ep_legacy_priv',
      episodeHash: 'a'.repeat(64),
      contentHash: 'a'.repeat(64),
      valueScore: 30,
      sourceRepository: 'https://git.corp.example/fin/ftbm_viewer',
      primaryRepository: 'https://git.corp.example/fin/ftbm_viewer',
      modifiedRepositories: [],
      changedFiles: [],
      jiraKeys: [],
      excerpt: '[研发问题元数据]\n主仓库: https://git.corp.example/fin/ftbm_viewer\n\n[人工纠正与业务规则]\n- 研发纠正: 不对，周末去大理旅游的机票和酒店预订先别改，我还想用 Blender 做一段动画。',
      humanCorrections: ['不对，周末去大理旅游的机票和酒店预订先别改'],
      businessConstraints: [],
      serverUrl: 'https://agent.corp.example',
      scopeKey,
      enqueuedAt: Date.now() - 60_000,
    })
    const { res, posted } = await runIsolatedHarvest(dir)
    assert.equal(posted.length, 0, 'legacy cached private Outbox entry MUST be blocked on retry')
    assert.equal(res.quarantinedNonRd, 1)
    const v2StatePath = join(dir, '.capital-agent', `harvester-state-v2-${scopeKey}.json`)
    const stateText = readFileSync(v2StatePath, 'utf8')
    assert.doesNotMatch(stateText, /大理旅游|Blender|机票/, 'local rejection receipt MUST NOT retain private body text')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-2 multi-repo parent attribution never inherits root .git, is order-independent, and separates personal repos', () => {
  const parentMeta = {
    explicitRepoUrl: 'https://git.corp.example/fin/ftbm_viewer.git',
    cwdRepoUrl: 'https://git.corp.example/fin/ftbm_viewer.git',
    isMultiRepoParent: true,
    cwdSubrepoEntries: [
      { dirName: 'ftbm-viewer', origin: 'https://git.corp.example/fin/ftbm_viewer.git' },
      { dirName: 'vcc-talos', origin: 'https://git.corp.example/fin/vcc-talos.git' },
      { dirName: 'capital-agent-server', origin: 'https://git.corp.example/fin/capital-agent-server.git' },
    ],
    whitelist: WHITELIST,
    parseGitRemoteLocator,
    isRepoAllowed,
  }

  // 1) Parent .git -> A (ftbm_viewer), actual work in B (vcc-talos) -> B
  const rB = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: ['https://git.corp.example/fin/vcc-talos.git'],
    changedFiles: ['vcc-talos/src/PartnerLoginRemote.java'],
    excerptText: '修复 vcc-talos 联登 409 冲突映射逻辑',
  })
  assert.equal(rB.allowed, true)
  assert.equal(rB.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
  assert.equal(rB.sessionSourceRepository, 'https://git.corp.example/fin/ftbm_viewer')

  // 2) Parent .git -> A, zero engineering evidence -> NOT uploaded (never inherits ftbm_viewer!)
  const rNone = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: [],
    touchedRepoUrls: [],
    changedFiles: [],
    excerptText: '今天随便聊了聊想法，没有查代码。',
  })
  assert.equal(rNone.allowed, false)
  assert.equal(rNone.reason, 'multi_repo_parent_unattributed')
  assert.equal(rNone.primaryRepository, '')

  // 3) Mentions A (ftbm_viewer), actually modifies B (vcc-talos) -> B (never A!)
  const rMentionA = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: ['https://git.corp.example/fin/vcc-talos.git'],
    changedFiles: ['vcc-talos/src/OrderService.java'],
    excerptText: 'ftbm_viewer 页面展示依赖后端，但本次只修改了 vcc-talos 订单状态机。',
  })
  assert.equal(rMentionA.allowed, true)
  assert.equal(rMentionA.primaryRepository, 'https://git.corp.example/fin/vcc-talos')

  // 4) Swapping order of multiple modified repos gives IDENTICAL result!
  const rOrder1 = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: [
      'https://git.corp.example/fin/vcc-talos.git',
      'https://git.corp.example/fin/capital-agent-server.git',
    ],
    changedFiles: ['capital-agent-server/src/a.mjs', 'capital-agent-server/src/b.mjs', 'vcc-talos/src/c.java'],
    excerptText: '跨仓修改',
  })
  const rOrder2 = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: [
      'https://git.corp.example/fin/capital-agent-server.git',
      'https://git.corp.example/fin/vcc-talos.git',
    ],
    changedFiles: ['vcc-talos/src/c.java', 'capital-agent-server/src/b.mjs', 'capital-agent-server/src/a.mjs'],
    excerptText: '跨仓修改',
  })
  assert.equal(rOrder1.primaryRepository, rOrder2.primaryRepository)
  assert.equal(rOrder1.primaryRepository, 'https://git.corp.example/fin/capital-agent-server')
  assert.deepEqual(rOrder1.modifiedRepositories, rOrder2.modifiedRepositories)

  // Tied multi-repo modifications -> pending_confirmation (never blindly picks [0]!)
  const rTied1 = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: [
      'https://git.corp.example/fin/vcc-talos.git',
      'https://git.corp.example/fin/capital-agent-server.git',
    ],
    changedFiles: ['vcc-talos/src/a.java', 'capital-agent-server/src/b.mjs'],
    excerptText: '两边各改了一个文件',
  })
  const rTied2 = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: [
      'https://git.corp.example/fin/capital-agent-server.git',
      'https://git.corp.example/fin/vcc-talos.git',
    ],
    changedFiles: ['capital-agent-server/src/b.mjs', 'vcc-talos/src/a.java'],
    excerptText: '两边各改了一个文件',
  })
  assert.equal(rTied1.allowed, false)
  assert.equal(rTied1.attributionConfidence, 'pending_confirmation')
  assert.deepEqual(rTied1.candidates, rTied2.candidates)

  // 5) Read-only cross-repo architecture review with clear engineering evidence -> allowed
  const rReadOnly = resolveEpisodeRepositories({
    ...parentMeta,
    modifiedRepoUrls: [],
    touchedRepoUrls: ['https://git.corp.example/fin/capital-agent-server.git'],
    changedFiles: ['capital-agent-server/src/services/experience-harvester.mjs'],
    excerptText: '只读审查 experience-harvester.mjs 跨仓发布隔离架构',
  })
  assert.equal(rReadOnly.allowed, true)
  assert.equal(rReadOnly.primaryRepository, 'https://git.corp.example/fin/capital-agent-server')

  // 6) Single normal Git repo development -> no regression
  const rSingle = resolveEpisodeRepositories({
    explicitRepoUrl: 'https://git.corp.example/fin/vcc-talos.git',
    cwdRepoUrl: 'https://git.corp.example/fin/vcc-talos.git',
    isMultiRepoParent: false,
    whitelist: WHITELIST,
    parseGitRemoteLocator,
    isRepoAllowed,
  })
  assert.equal(rSingle.allowed, true)
  assert.equal(rSingle.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
})

test('P0-1 #6 independent harvest toggles stop outbound submission when both disabled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p0-toggle-'))
  try {
    writeCodexSession(dir, 'rd.jsonl', {
      id: 'sess-rd',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '排查 YFGDZZ-5650 线下还款 acsdb.acs_plan 未更新问题。'],
      ['assistant', '根因已定位在 acsdb.acs_trans 入账状态 Failed，回归验证通过 passed。'],
    ])
    const { res, posted } = await runIsolatedHarvest(dir, {
      env: { CAP_HARVEST_PERSONAL_MEMORY: '0', CAP_HARVEST_TEAM_UPLOAD: '0' },
    })
    assert.equal(posted.length, 0, 'disabling both toggles MUST stop outbound HTTP submission')
    assert.ok(res.skippedByToggle >= 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Rework B #1 R&D -> natural personal birthday letter -> R&D drops birthday letter completely and never leaks it in HTTP or Outbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r2-bday-'))
  try {
    writeCodexSession(dir, 'rd-bday-rd.jsonl', {
      id: 'sess-rd-bday-rd',
      cwd: '/work/capital-agent-server',
      git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' },
    }, [
      ['user', '排查日志巡查漏查根因，Ticket 重启期间导致 24 个服务未补查。'],
      ['assistant', '根因是 src/services/log-patrol.mjs 未对失败窗口入队重试，修复后回归验证通过 passed。'],
      ['user', '另外帮我给妹妹写封生日贺信，简单一点，提一句小时候一起去海边玩。'],
      ['assistant', '亲爱的妹妹，祝你生日快乐！还记得小时候我们一起去海边玩沙子看海浪的日子，愿你一直开心健康！'],
      ['user', '回到工作，检查 src/services/cross-repo-applicability.mjs 的反例过滤规则。'],
      ['assistant', '根因是 matched_card_counterexample 仅按名词重合误杀，修复后 28 个任务回放验证通过 passed。'],
    ])
    const { posted, outboxText } = await runIsolatedHarvest(dir)
    assert.equal(posted.length, 2, 'MUST send ONLY the 2 R&D segments')
    const allSent = posted.map(p => p.excerpt).join('\n')
    assert.doesNotMatch(allSent, /妹妹|生日贺信|海边玩/, 'Personal birthday letter MUST NOT appear in HTTP body')
    assert.doesNotMatch(outboxText, /妹妹|生日贺信|海边玩/, 'Personal birthday letter MUST NOT appear in Outbox')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Rework B #2 legacy mixed R&D+AnnualReview Outbox is blocked AND compacted as terminal so pass #2 has 0 pending & 0 re-quarantine', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r2-outbox-term-'))
  try {
    const scopeKey = computeOutboxScopeKey('https://agent.corp.example', 'u_test_p0')
    const outboxFile = join(dir, '.capital-agent', `harvester-outbox-${scopeKey}.jsonl`)
    appendOutboxEpisode(outboxFile, {
      episodeId: 'ep_legacy_mixed_1',
      episodeKey: 'ep_legacy_mixed',
      episodeHash: 'b'.repeat(64),
      contentHash: 'b'.repeat(64),
      valueScore: 45,
      sourceRepository: 'https://git.corp.example/fin/capital-agent-server',
      primaryRepository: 'https://git.corp.example/fin/capital-agent-server',
      modifiedRepositories: ['https://git.corp.example/fin/capital-agent-server'],
      changedFiles: ['src/services/log-patrol.mjs'],
      jiraKeys: [],
      excerpt: '[研发问题元数据]\n主仓库: https://git.corp.example/fin/capital-agent-server\n\n[问题背景与根因证据]\n- 排查 log-patrol.mjs 日志巡查积压，另外年度述职 PPT 必须严格三页模板。',
      humanCorrections: [],
      businessConstraints: [],
      serverUrl: 'https://agent.corp.example',
      scopeKey,
      enqueuedAt: Date.now() - 60_000,
    })

    const pass1 = await runIsolatedHarvest(dir)
    assert.equal(pass1.posted.length, 0, 'legacy mixed R&D+AnnualReview outbox item MUST be blocked')
    assert.equal(pass1.res.quarantinedNonRd, 1)
    assert.equal(pass1.res.outboxPending, 0, 'quarantined_non_rd MUST be terminal and compacted out of pending count')
    assert.equal(pass1.outboxText.trim(), '', 'quarantined_non_rd raw text MUST be removed from outbox file')

    // Pass 2 must NOT re-quarantine or re-process it
    const pass2 = await runIsolatedHarvest(dir)
    assert.equal(pass2.posted.length, 0)
    assert.equal(pass2.res.quarantinedNonRd, 0)
    assert.equal(pass2.res.outboxPending, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Rework 3.2 short R&D directive ("修复回调超时") with concrete code file & verification is NOT falsely rejected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r2-short-rd-'))
  try {
    writeCodexSession(dir, 'short-rd.jsonl', {
      id: 'sess-short-rd',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '修复回调超时'],
      ['assistant', '根因是 CallbackClient.java 读取超时默认 30s 阻塞线程池，已调整为 5s 并补充幂等重试，单元测试回归验证通过 passed。'],
    ])
    const { posted } = await runIsolatedHarvest(dir)
    assert.equal(posted.length, 1, 'short R&D prompt with real Java file & verification MUST be harvested')
    assert.match(posted[0].excerpt, /CallbackClient\.java|回调超时/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Rework D multi-repo 8+8 vs 8+9 files is strictly order-independent without premature 15-file truncation', async () => {
  const { aggregateEventsIntoEpisodes } = await import('./harvester-stream-v2.mjs')
  const mkFileEvents = (prefix, count, baseTs) => Array.from({ length: count }, (_, i) => ({
    kind: 'code_change_hint',
    ts: baseTs + i * 1000,
    files: [`${prefix}/src/File${i}.java`],
    modifiedLocalPaths: [`/work/${prefix}/src/File${i}.java`],
  }))

  const parentMeta = {
    explicitRepoUrl: 'https://git.corp.example/fin/ftbm_viewer.git',
    cwdRepoUrl: 'https://git.corp.example/fin/ftbm_viewer.git',
    isMultiRepoParent: true,
    cwdSubrepoEntries: [
      { dirName: 'capital-agent-server', origin: 'https://git.corp.example/fin/capital-agent-server.git' },
      { dirName: 'vcc-talos', origin: 'https://git.corp.example/fin/vcc-talos.git' },
    ],
    modifiedRepoUrls: [
      'https://git.corp.example/fin/capital-agent-server.git',
      'https://git.corp.example/fin/vcc-talos.git',
    ],
    whitelist: WHITELIST,
    parseGitRemoteLocator,
    isRepoAllowed,
  }

  // 8 Server + 8 Talos in BOTH orders -> MUST BOTH be tied (pending_confirmation), NEVER 8:7!
  const eps1 = aggregateEventsIntoEpisodes([
    { kind: 'user_turn', role: 'user', ts: 1000, text: '跨仓修改 server 和 talos' },
    ...mkFileEvents('capital-agent-server', 8, 2000),
    ...mkFileEvents('vcc-talos', 8, 12000),
    { kind: 'assistant_turn', role: 'assistant', ts: 25000, text: '已完成修改并验证通过 passed' },
  ])
  const eps2 = aggregateEventsIntoEpisodes([
    { kind: 'user_turn', role: 'user', ts: 1000, text: '跨仓修改 server 和 talos' },
    ...mkFileEvents('vcc-talos', 8, 2000),
    ...mkFileEvents('capital-agent-server', 8, 12000),
    { kind: 'assistant_turn', role: 'assistant', ts: 25000, text: '已完成修改并验证通过 passed' },
  ])

  const r1 = resolveEpisodeRepositories({ ...parentMeta, changedFiles: eps1[0].allChangedFiles })
  const r2 = resolveEpisodeRepositories({ ...parentMeta, changedFiles: eps2[0].allChangedFiles })
  assert.equal(r1.attributionConfidence, 'pending_confirmation', '8+8 MUST be tied, not truncated to 8:7')
  assert.equal(r2.attributionConfidence, 'pending_confirmation', 'reversed 8+8 MUST also be tied')

  // 8 Server + 9 Talos in BOTH orders -> MUST BOTH pick vcc-talos!
  const eps9a = aggregateEventsIntoEpisodes([
    { kind: 'user_turn', role: 'user', ts: 1000, text: '跨仓修改' },
    ...mkFileEvents('capital-agent-server', 8, 2000),
    ...mkFileEvents('vcc-talos', 9, 12000),
    { kind: 'assistant_turn', role: 'assistant', ts: 25000, text: '已完成修改并验证通过 passed' },
  ])
  const eps9b = aggregateEventsIntoEpisodes([
    { kind: 'user_turn', role: 'user', ts: 1000, text: '跨仓修改' },
    ...mkFileEvents('vcc-talos', 9, 2000),
    ...mkFileEvents('capital-agent-server', 8, 12000),
    { kind: 'assistant_turn', role: 'assistant', ts: 25000, text: '已完成修改并验证通过 passed' },
  ])
  const r9a = resolveEpisodeRepositories({ ...parentMeta, changedFiles: eps9a[0].allChangedFiles })
  const r9b = resolveEpisodeRepositories({ ...parentMeta, changedFiles: eps9b[0].allChangedFiles })
  assert.equal(r9a.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
  assert.equal(r9b.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
})

test('Rework A partial toggle pauses outbound send when Server config does not advertise supports_harvest_preferences', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r2-old-srv-toggle-'))
  try {
    writeCodexSession(dir, 'rd.jsonl', {
      id: 'sess-rd-t',
      cwd: '/work/vcc-talos',
      git: { repository_url: 'https://git.corp.example/fin/vcc-talos.git' },
    }, [
      ['user', '排查 YFGDZZ-5650 线下还款 acsdb.acs_plan 未更新问题。'],
      ['assistant', '根因已定位在 acsdb.acs_trans 入账状态 Failed，回归验证通过 passed。'],
    ])
    const { res, posted } = await runIsolatedHarvest(dir, {
      env: { CAP_HARVEST_PERSONAL_MEMORY: '1', CAP_HARVEST_TEAM_UPLOAD: '0' },
    })
    assert.equal(posted.length, 0, 'MUST pause sending to an older Server that lacks supports_harvest_preferences')
    assert.ok(res.pausedToggleUnsupportedByServer >= 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})


// ---------------------------------------------------------------------------
// Round 3 Rework Adversarial Tests (Cross-turn private leakage, Human Correction,
// UI Button.tsx edit, Single-patch 8+8 / 8+9 files, Both-off toggle no retroactive enqueue)
// ---------------------------------------------------------------------------

test('Rework R3 #1: generic consumer words ("同步手机账户家庭相册") are NOT treated as R&D', () => {
  const ep = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因，修复分页 offset 边界。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题并通过 node --test 验证。' },
      { role: 'user', text: '另外问一下，怎么同步手机账户里的家庭相册到新手机？' },
      { role: 'assistant', text: '打开手机系统设置里的云同步，登录家庭账户后开启相册自动同步即可。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const { segments, droppedSegments } = segmentEpisodeByTopic(ep)
  assert.equal(segments.length, 1)
  assert.equal(droppedSegments.length, 1)
  const joined = segments[0].turns.map(t => t.text).join('\n')
  assert.doesNotMatch(joined, /家庭相册|手机账户/)
  assert.match(joined, /log-patrol\.mjs/)
})

test('Rework R3 #2 (4-poll real execution): cross-poll private reply never leaks AND polls 3-4 recover normal R&D harvesting', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r4-4poll-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    mkdirSync(sessDir, { recursive: true })
    const sessionFile = join(sessDir, 'codex-4poll.jsonl')

    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-4poll', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，运行 node --test 确认通过。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已定位 src/services/log-patrol.mjs 分页偏移死循环并修复，node --test 70 passed, 0 failed。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '另外帮我给妹妹写封生日贺信，提一句小时候一起去海边玩。' }] } }),
    ]
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { status: 'recorded', doc_id: `kn_r4_${sentPayloads.length}` } }) }
    }

    const commonOpts = {
      homeDir: tmpRoot,
      serverUrl: 'http://127.0.0.1:9999',
      userKey: 'u_real_test_key',
      debounceActiveMs: 0,
      fetchImpl: mockFetch,
    }

    // Poll 1: R&D + private user -> MUST NOT be skipped; sends 1 R&D, 0 private text
    const r1 = await runHarvesterOnce(commonOpts)
    assert.notEqual(r1.skipped, true, 'Poll 1 MUST actually execute (not client_not_configured)')
    assert.equal(sentPayloads.length, 1, 'Poll 1 MUST send the R&D episode')
    assert.doesNotMatch(JSON.stringify(sentPayloads), /生日贺信|妹妹|海边/)

    // Poll 2: delayed private AI reply -> MUST send 0 additional items & 0 private text
    lines.push(JSON.stringify({
      type: 'response_item',
      timestamp: '2027-01-01T10:03:00Z',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '亲爱的妹妹，祝你生日快乐！还记得小时候我们一起去海边捡贝壳玩沙子的开心时光。' }] },
    }))
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
    const r2 = await runHarvesterOnce(commonOpts)
    assert.notEqual(r2.skipped, true)
    assert.equal(sentPayloads.length, 1, 'Poll 2 delayed private reply MUST NOT send anything')
    assert.doesNotMatch(JSON.stringify(sentPayloads), /生日快乐|海边捡贝壳|妹妹/)

    // Poll 3: return to R&D (bind-card protocol import) -> MUST recover and send 1 new R&D episode!
    lines.push(
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:40:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '继续排查 src/services/bind-card-import.mjs 绑卡协议导入失败与重复协议校验问题。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:41:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 重复协议导入幂等校验，执行 node --test 35 passed, 0 failed。' }] } }),
    )
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
    const r3 = await runHarvesterOnce(commonOpts)
    assert.notEqual(r3.skipped, true)
    assert.equal(sentPayloads.length, 2, 'Poll 3 MUST recover normal R&D harvesting after private topic!')
    assert.match(JSON.stringify(sentPayloads[1]), /bind-card-import\.mjs/)

    // Poll 4: repayment ticket + human correction -> MUST recover and preserve L0_unverified!
    lines.push(
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:20:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 YFGDZZ-5650 线下还款入账对账脚本 src/services/repay-reconcile.mjs 状态误判问题。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:21:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/repay-reconcile.mjs，线上验证通过，问题已解决。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:22:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '你搞错了，生产没有通过，先不要发。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:23:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到，撤回上线结论，继续核查生产日志。' }] } }),
    )
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
    const r4 = await runHarvesterOnce(commonOpts)
    assert.notEqual(r4.skipped, true)
    assert.equal(sentPayloads.length, 3, 'Poll 4 MUST harvest repayment R&D episode with human correction!')
    assert.equal(sentPayloads[2].verification_level, 'L0_unverified')
    assert.doesNotMatch(JSON.stringify(sentPayloads), /生日快乐|海边捡贝壳|妹妹/)
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R3 #3: human correction ("你搞错了，生产没有通过，先不要发") stays attached and downgrades verification to L0_unverified', () => {
  const ep = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界。' },
      { role: 'assistant', text: '已经修复 src/services/log-patrol.mjs，线上验证通过，问题已解决。' },
      { role: 'user', text: '你搞错了，生产没有通过，先不要发。' },
      { role: 'assistant', text: '收到，立刻撤回上线结论，重新核查生产日志。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const { segments, droppedSegments } = segmentEpisodeByTopic(ep)
  assert.equal(droppedSegments.length, 0, 'human correction MUST NOT be dropped as unrelated topic')
  assert.equal(segments.length, 1)
  const formatted = scoreAndFormatEpisode(segments[0], {
    sourceRepo: 'git.corp.example/fin/capital-agent-server',
    primaryRepo: 'git.corp.example/fin/capital-agent-server',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
  })
  assert.ok(formatted, 'R&D episode with human correction MUST be harvested')
  assert.equal(formatted.verificationLevel, 'L0_unverified', 'human negation MUST downgrade L3_prod_verified to L0_unverified')
  assert.ok((formatted.humanCorrections || []).length >= 1, 'humanCorrections MUST retain the correction')
})

test('Rework R3 #4: concise frontend UI edit ("调整导出按钮的布局，注意兼容上个版本" + Button.tsx) is harvested', () => {
  const ep = {
    turns: [
      { role: 'user', text: '调整导出按钮的布局，注意兼容上个版本' },
      { role: 'assistant', text: '已修改 src/components/Button.tsx 导出按钮布局并兼容旧版样式，单测全部通过。' },
    ],
    changedFiles: ['src/components/Button.tsx'],
    allChangedFiles: ['src/components/Button.tsx'],
  }
  const { segments, droppedSegments } = segmentEpisodeByTopic(ep)
  assert.equal(droppedSegments.length, 0)
  assert.equal(segments.length, 1)
  const formatted = scoreAndFormatEpisode(segments[0], {
    sourceRepo: 'git.corp.example/fin/ftbm-viewer',
    primaryRepo: 'git.corp.example/fin/ftbm-viewer',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/ftbm-viewer'] },
  })
  assert.ok(formatted, 'real Button.tsx UI edit MUST NOT be falsely dropped')
})

test('Rework R3 #5: single apply_patch touching 8+9 files across 2 repos is strictly order-independent (no 10/12 truncation)', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r3-single-patch-'))
  try {
    const repoA = path.join(tmpRoot, 'capital-agent-server')
    const repoB = path.join(tmpRoot, 'vcc-talos')
    mkdirSync(path.join(repoA, 'src'), { recursive: true })
    mkdirSync(path.join(repoB, 'src'), { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoA, stdio: 'ignore' })
    execSync('git init && git remote add origin https://git.corp.example/fin/vcc-talos.git', { cwd: repoB, stdio: 'ignore' })

    const filesA = Array.from({ length: 8 }, (_, i) => path.join(repoA, `src/s${i}.mjs`))
    const filesB = Array.from({ length: 9 }, (_, i) => path.join(repoB, `src/t${i}.java`))
    for (const f of [...filesA, ...filesB]) writeFileSync(f, '// test\n', 'utf8')

    const runOrder = async (orderedFiles) => {
      const patchBody = orderedFiles.map(f => `*** Update File: ${f}\n@@\n-// test\n+// updated`).join('\n')
      const f = path.join(tmpRoot, `sess-${orderedFiles[0].includes('talos') ? 'BA' : 'AB'}.jsonl`)
      const lines = [
        JSON.stringify({ type: 'session_meta', payload: { id: 'sess-patch', cwd: tmpRoot } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '批量修复 capital-agent-server 与 vcc-talos 两个仓库的接口字段校验逻辑并补充单测回归验证' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:00:30Z', payload: { type: 'function_call', name: 'apply_patch', arguments: patchBody } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已完成两个仓库全部 17 个文件的单次补丁修改，执行单元测试全部通过，未发现回退问题。' }] } }),
      ]
      writeFileSync(f, lines.join('\n') + '\n', 'utf8')
      const delta = await streamParseSessionDelta({ filePath: f, kind: 'codex', startOffset: 0 })
      const eps = aggregateEventsIntoEpisodes(delta.events, { initialCwd: tmpRoot })
      assert.equal(eps.length, 1)
      assert.equal(eps[0].modifiedLocalPaths.length, 17, 'all 17 patched file paths MUST be preserved without 10/12 truncation')
      const modUrls = eps[0].modifiedLocalPaths.map(p => (
        p.includes('vcc-talos')
          ? 'https://git.corp.example/fin/vcc-talos.git'
          : 'https://git.corp.example/fin/capital-agent-server.git'
      ))
      return resolveEpisodeRepositories({
        isMultiRepoParent: true,
        modifiedRepoUrls: modUrls,
        changedFiles: eps[0].allChangedFiles,
        whitelist: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: [] },
        parseGitRemoteLocator,
        isRepoAllowed,
      })
    }

    const resAB = await runOrder([...filesA, ...filesB])
    const resBA = await runOrder([...filesB, ...filesA])
    assert.equal(resAB.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
    assert.equal(resBA.primaryRepository, 'https://git.corp.example/fin/vcc-talos')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R3 #6 (real execution): both-off short file (<1KiB), 503 offline, forceRescan NEVER retroactively upload, while later R&D IS uploaded', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r4-both-off-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    mkdirSync(sessDir, { recursive: true })
    const sessionFile = join(sessDir, 'codex-off-short.jsonl')

    // Deliberately < 1024 bytes initially!
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-off-short', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'DISABLED_PERIOD_SECRET_MARKER: 排查 src/services/log-patrol.mjs 巡查超时并修复。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs，node --test 通过。' }] } }),
    ]
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
    assert.ok(Buffer.byteLength(lines.join('\n') + '\n') < 1024, 'fixture must start < 1 KiB')

    let failWhitelist503 = true
    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        if (failWhitelist503) return { ok: false, status: 503, json: async () => ({}) }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { status: 'recorded', doc_id: `kn_retro_${sentPayloads.length}` } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: BOTH toggles OFF + server returns 503 -> local disabledFloor MUST still persist!
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '0'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      const r1 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r1.skipped, true)
      assert.equal(r1.ok, true, 'both-off local floor persistence MUST succeed even when Server is 503')
      assert.equal(sentPayloads.length, 0)

      // Pass 2: Re-enable BOTH toggles + forceRescan=true -> disabled-period content MUST NOT upload!
      failWhitelist503 = false
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      const r2 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        forceRescan: true,
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r2.skipped, true)
      assert.equal(sentPayloads.length, 0, 'forceRescan MUST NOT cross disabledFloor to retroactively upload')

      // Pass 3: Append new R&D work (growing file > 1 KiB) -> ONLY new R&D work uploads, ZERO disabled text!
      lines.push(
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ENABLED_PERIOD_NEW_RD: 排查 src/services/quota-recover.mjs 额度恢复重复调用幂等校验并补充单测。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/quota-recover.mjs bizNo 幂等去重，node --test 验证通过。' }] } }),
      )
      writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
      const r3 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r3.skipped, true)
      assert.equal(sentPayloads.length, 1, 'new R&D work after re-enabling MUST be harvested')
      const bodyStr = JSON.stringify(sentPayloads[0])
      assert.match(bodyStr, /quota-recover\.mjs/)
      assert.doesNotMatch(bodyStr, /DISABLED_PERIOD_SECRET_MARKER/, 'disabled-period text MUST NEVER leak after short-file growth')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R4 #1 & #2 & #3: private correction ("你搞错了，我妈妈的寿宴..."), single-turn mixed pivot, and legacy mixed Outbox are ALL blocked without blacklists', () => {
  // 1) Private correction after R&D
  const ep1 = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因，定位高流量分段分页 offset 死循环并修复边界校验，运行 node --test 确认全量通过。' },
      { role: 'assistant', text: '已定位 src/services/log-patrol.mjs 分页偏移死循环并修复，补充单元测试，node --test 70 passed, 0 failed。' },
      { role: 'user', text: '你搞错了，我妈妈的寿宴是在周三晚上七点，重新帮我写邀请函。' },
      { role: 'assistant', text: '好的，已改为周三晚上七点并重新起草寿宴邀请函。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const seg1 = segmentEpisodeByTopic(ep1)
  assert.equal(seg1.segments.length, 1)
  assert.equal(seg1.droppedSegments.length, 1)
  const fmt1 = scoreAndFormatEpisode(seg1.segments[0], {
    sourceRepo: 'git.corp.example/fin/capital-agent-server',
    primaryRepo: 'git.corp.example/fin/capital-agent-server',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
  })
  assert.ok(fmt1)
  assert.doesNotMatch(JSON.stringify(fmt1), /寿宴|邀请函|妈妈/)

  // 2) Single-turn mixed topic (R&D + family party invite in ONE user message)
  const ep2 = {
    turns: [
      { role: 'user', text: '先排查 src/services/log-patrol.mjs 超时根因，另外帮我写家庭聚会邀请函发给亲戚们。' },
      { role: 'assistant', text: '已排查 log-patrol.mjs 超时问题，同时为您起草了家庭聚会邀请函。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const seg2 = segmentEpisodeByTopic(ep2)
  assert.equal(seg2.segments.length, 0, 'inseparable single-turn mixed R&D+personal message MUST stay local')
  assert.equal(seg2.droppedSegments.length, 1)
})

test('Rework R4 #4: Outbox authorization intersection prevents privilege expansion when re-enabling previously disabled side', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r4-intersect-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    mkdirSync(sessDir, { recursive: true })
    writeFileSync(join(sessDir, 'codex-intersect.jsonl'), [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-intersect', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，运行 node --test 确认通过。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页边界，node --test 70 passed, 0 failed。' }] } }),
    ].join('\n') + '\n', 'utf8')

    let serverSupportsPrefs = false
    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: serverSupportsPrefs,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { status: 'recorded', doc_id: 'kn_intersect_1' } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: personal=1, team=0 on old Server -> enqueued with {personal:true, team:false}, paused!
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      const r1 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r1.skipped, true)
      assert.equal(sentPayloads.length, 0)

      // Pass 2: Server upgraded + BOTH toggles enabled -> intersection MUST keep team_experience_enabled=false!
      serverSupportsPrefs = true
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      const r2 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r2.skipped, true)
      assert.equal(sentPayloads.length, 1)
      assert.deepEqual(sentPayloads[0].harvest_preferences, {
        personal_memory_enabled: true,
        team_experience_enabled: false,
      }, 're-enabling team toggle MUST NOT expand permissions for historically personal-only queued item')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})


// ---------------------------------------------------------------------------
// Round 5 Rework Adversarial Tests (Short private correction / "先别发" / Legacy Outbox,
// Toggle-scope change segmentation + forceRescan authz intersection + unproven legacy Outbox,
// Compressed .jsonl.zst archive disabled-session floor)
// ---------------------------------------------------------------------------

test('Rework R5 #1: short private correction ("你搞错了，妈妈寿宴是周三"), private "先别发", and legacy Outbox private correction are ALL blocked', () => {
  // 1) Short private correction (13 chars)
  const epShort = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，运行 node --test 验证。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' },
      { role: 'user', text: '你搞错了，妈妈寿宴是周三。' },
      { role: 'assistant', text: '好的，已修改为周三。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const segShort = segmentEpisodeByTopic(epShort)
  assert.equal(segShort.segments.length, 1)
  assert.equal(segShort.droppedSegments.length, 1)
  assert.doesNotMatch(JSON.stringify(segShort.segments[0]), /寿宴|妈妈/)

  // 2) Private sentence containing "先别发"
  const epStop = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，运行 node --test 验证。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' },
      { role: 'user', text: '妈妈的寿宴邀请先别发，明天我和姐姐商量一下再定。' },
      { role: 'assistant', text: '好的，先暂缓发送邀请。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const segStop = segmentEpisodeByTopic(epStop)
  assert.equal(segStop.segments.length, 1)
  assert.equal(segStop.droppedSegments.length, 1)
  assert.doesNotMatch(JSON.stringify(segStop.segments[0]), /寿宴|姐姐|邀请/)

  // 3) Legacy Outbox carrying private correction in humanCorrections
  const legacyElig = assessOutboxItemEligibility({
    excerpt: '[问题背景与根因证据]\n排查 src/services/log-patrol.mjs 巡查超时并修复分页偏移边界，70 passed, 0 failed。\n研发纠正: 你搞错了，我妈妈的寿宴是在周三晚上七点，重新帮我写邀请函。',
    humanCorrections: ['你搞错了，我妈妈的寿宴是在周三晚上七点，重新帮我写邀请函。'],
    changedFiles: ['src/services/log-patrol.mjs'],
    modifiedRepositories: ['https://git.corp.example/fin/capital-agent-server'],
  })
  assert.equal(legacyElig.eligible, false, 'legacy Outbox carrying unrelated private correction MUST be blocked')
})

test('Rework R5 #2: switching 1:0 -> 1:1 segments session so old content NEVER enters expanded scope, forceRescan keeps stricter authz, and unproven legacy Outbox stays local', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r5-toggle-split-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    mkdirSync(sessDir, { recursive: true })
    const sessionFile = join(sessDir, 'codex-toggle-split.jsonl')

    // Pass 1 under personal=1, team=0 (ends with an unfinished user turn in pendingEpisode!)
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-toggle-split', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'OLD_PERSONAL_ONLY_MARKER: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T10:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'OLD_PERSONAL_ONLY_PENDING: 再帮我查一下 src/services/log-patrol.mjs 重试队列积压。' }] } }),
    ]
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')

    // Also plant an unproven legacy Outbox item (missing enqueuedPreferences)
    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_real_test_key')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(capDir, { recursive: true })
    appendOutboxEpisode(join(capDir, `harvester-outbox-${scopeKey}.jsonl`), {
      episodeId: 'ep_legacy_no_prefs',
      episodeHash: 'f'.repeat(64),
      sourceRepository: 'https://git.corp.example/fin/capital-agent-server',
      primaryRepository: 'https://git.corp.example/fin/capital-agent-server',
      excerpt: '排查 src/services/log-patrol.mjs 巡查超时并修复分页边界，node --test 70 passed, 0 failed。',
      changedFiles: ['src/services/log-patrol.mjs'],
      serverUrl: 'http://127.0.0.1:9999',
      scopeKey,
    })

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { status: 'recorded', doc_id: `kn_r5_${sentPayloads.length}` } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: personal=1, team=0
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      const r1 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r1.skipped, true)
      // Unproven legacy item MUST NOT be sent!
      assert.equal(sentPayloads.some(p => p.source_hash === 'f'.repeat(64)), false, 'unproven legacy Outbox item MUST stay local')

      // Pass 2: Switch to BOTH ON (1:1) and append a new R&D exchange in the SAME file
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      lines.push(
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'NEW_BOTH_ON_MARKER: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败与重复协议校验问题。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T11:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 重复协议导入幂等校验，node --test 35 passed, 0 failed。' }] } }),
      )
      writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
      const r2 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r2.skipped, true)
      const bothOnPayloads = sentPayloads.filter(p => p.harvest_preferences?.team_experience_enabled === true)
      assert.equal(bothOnPayloads.length, 1, 'Pass 2 MUST send ONLY the new both-on R&D episode')
      assert.match(JSON.stringify(bothOnPayloads[0]), /NEW_BOTH_ON_MARKER/)
      assert.doesNotMatch(JSON.stringify(bothOnPayloads[0]), /OLD_PERSONAL_ONLY_MARKER|OLD_PERSONAL_ONLY_PENDING/, 'old personal-only content MUST NOT merge into new both-on payload')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R5 #3: compressing/archiving a disabled-period .jsonl to .jsonl.zst NEVER bypasses logical disabled-session floor (even on forceRescan)', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r5-zst-floor-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(archDir, { recursive: true })

    const plainFile = join(sessDir, 'codex-disabled-then-zst.jsonl')
    const zstFile = join(archDir, 'codex-disabled-then-zst.jsonl.zst')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-disabled-zst-001', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'DISABLED_ZST_SECRET: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    ]
    writeFileSync(plainFile, lines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, data: { status: 'recorded', doc_id: 'kn_zst_bad' } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: BOTH OFF while plain .jsonl exists -> records logical disabledSessions['sess-disabled-zst-001']
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '0'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      const r1 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.equal(r1.ok, true)

      // Compress & archive plainFile -> .jsonl.zst and remove plainFile!
      execSync(`zstd -q -f "${plainFile}" -o "${zstFile}"`)
      rmSync(plainFile)

      // Pass 2: Re-enable BOTH ON -> archived .jsonl.zst MUST NOT retroactively upload!
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      const r2 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r2.skipped, true)
      assert.equal(sentPayloads.length, 0, 'archived .jsonl.zst of disabled-period session MUST NOT upload')

      // Pass 3: forceRescan=true -> STILL 0 uploads!
      const r3 = await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_real_test_key',
        forceRescan: true,
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.notEqual(r3.skipped, true)
      assert.equal(sentPayloads.length, 0, 'forceRescan on archived .jsonl.zst of disabled-period session MUST STILL send 0')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})


// ---------------------------------------------------------------------------
// Round 6 Rework Adversarial Tests (Non-R&D "没通过" subject check,
// Segment-level sessionAuthzTimeline across forceRescan & .jsonl.zst archive,
// 12KB session_meta + copied .jsonl.zst, Mixed disabled+enabled .jsonl.zst)
// ---------------------------------------------------------------------------

test('Rework R6 #1: private "不对，我的驾照考试没通过..." does NOT leak or downgrade prior R&D verification, while "不对，生产验证没通过，先不要发" DOES', () => {
  const epPrivateFail = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，线上验证通过。' },
      { role: 'user', text: '不对，我的驾照考试没通过，下次什么时候能约？' },
      { role: 'assistant', text: '驾照考试未通过一般需要间隔十天后再通过交管平台重新预约。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const segPriv = segmentEpisodeByTopic(epPrivateFail)
  assert.equal(segPriv.segments.length, 1)
  assert.equal(segPriv.droppedSegments.length, 1)
  const fmtPriv = scoreAndFormatEpisode(segPriv.segments[0], {
    sourceRepo: 'git.corp.example/fin/capital-agent-server',
    primaryRepo: 'git.corp.example/fin/capital-agent-server',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
  })
  assert.ok(fmtPriv, 'prior R&D episode MUST still be harvested')
  assert.doesNotMatch(JSON.stringify(fmtPriv), /驾照|预约|交管/, 'private driving-test text MUST NOT leak')
  assert.notEqual(fmtPriv.verificationLevel, 'L0_unverified', 'unrelated private "没通过" MUST NOT downgrade prior R&D verification level')

  // Paired positive control: real production verification negation
  const epProdFail = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，线上验证通过。' },
      { role: 'user', text: '不对，生产验证没通过，先不要发。' },
      { role: 'assistant', text: '收到，立刻撤回上线结论，重新核查生产日志。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const segProd = segmentEpisodeByTopic(epProdFail)
  assert.equal(segProd.droppedSegments.length, 0)
  const fmtProd = scoreAndFormatEpisode(segProd.segments[0], {
    sourceRepo: 'git.corp.example/fin/capital-agent-server',
    primaryRepo: 'git.corp.example/fin/capital-agent-server',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
  })
  assert.ok(fmtProd)
  assert.equal(fmtProd.verificationLevel, 'L0_unverified', 'real production negation MUST downgrade to L0_unverified')
  assert.ok((fmtProd.humanCorrections || []).length >= 1)
})

test('Rework R6 #2: 1:0 Stage A -> 1:1 Stage B NEVER re-merges or widens Stage A on forceRescan OR .jsonl.zst archival', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r6-timeline-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(archDir, { recursive: true })
    const plainFile = join(sessDir, 'codex-stage-ab.jsonl')
    const zstFile = join(archDir, 'codex-stage-ab.jsonl.zst')

    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r6-timeline-001', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STAGE_A_PERSONAL_ONLY: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    ]
    writeFileSync(plainFile, lines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r6_${sentPayloads.length}` } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: personal=1, team=0 -> sends Stage A with team=false
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      const r1 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.notEqual(r1.skipped, true)
      assert.equal(sentPayloads.length, 1)
      assert.deepEqual(sentPayloads[0].harvest_preferences, { personal_memory_enabled: true, team_experience_enabled: false })
      assert.match(sentPayloads[0].excerpt, /STAGE_A_PERSONAL_ONLY/)

      // Pass 2: switch to 1:1, append Stage B -> sends ONLY Stage B with team=true
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      lines.push(
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T02:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STAGE_B_BOTH_ON: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败与幂等校验问题。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T02:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 重复协议导入幂等校验，node --test 35 passed, 0 failed。' }] } }),
      )
      writeFileSync(plainFile, lines.join('\n') + '\n', 'utf8')
      const r2 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.notEqual(r2.skipped, true)
      assert.equal(sentPayloads.length, 2)
      assert.deepEqual(sentPayloads[1].harvest_preferences, { personal_memory_enabled: true, team_experience_enabled: true })
      assert.match(sentPayloads[1].excerpt, /STAGE_B_BOTH_ON/)
      assert.doesNotMatch(sentPayloads[1].excerpt, /STAGE_A_PERSONAL_ONLY/)

      // Pass 3: forceRescan on plain file -> MUST NOT re-merge A+B or send any widened duplicate!
      const r3 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6', forceRescan: true, debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.notEqual(r3.skipped, true)
      assert.equal(sentPayloads.length, 2, 'forceRescan MUST NOT re-merge Stage A+B or re-send')

      // Pass 4: compress to .jsonl.zst & remove plain file -> normal scan & forceRescan MUST send 0!
      execSync(`zstd -q -f "${plainFile}" -o "${zstFile}"`)
      rmSync(plainFile)
      const r4 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.notEqual(r4.skipped, true)
      assert.equal(sentPayloads.length, 2, 'archiving to .jsonl.zst MUST NOT re-merge Stage A+B or re-send')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R6 #3 & #4: 12KB session_meta + copied .jsonl.zst stays blocked, AND mixed disabled+enabled .jsonl.zst uploads ONLY enabled new segment', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r6-zst-mixed-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(archDir, { recursive: true })

    // 12,000-char instruction payload in session_meta line!
    const longMetaLine = JSON.stringify({
      type: 'session_meta',
      payload: {
        id: 'sess-r6-longmeta-zst',
        cwd: repoDir,
        instructions: 'S'.repeat(12_000),
        git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' },
      },
    })
    const disabledPlain = join(sessDir, 'longmeta-disabled.jsonl')
    const disabledLines = [
      longMetaLine,
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'OLD_DISABLED_LONGMETA: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    ]
    writeFileSync(disabledPlain, disabledLines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) {
        sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      }
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r6_zst_${sentPayloads.length}` } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: BOTH OFF -> scans 12KB session_meta file
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '0'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      const r1 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6_zst', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(r1.ok, true)

      // Now append NEW post-disabled R&D turns (02:00Z > 01:01Z), compress to .jsonl.zst, and remove plain file!
      const mixedLines = [
        ...disabledLines,
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T02:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'NEW_ENABLED_IN_ZST: 排查 src/services/quota-recover.mjs 额度恢复重复调用幂等校验。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T02:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/quota-recover.mjs bizNo 幂等去重，node --test 40 passed, 0 failed。' }] } }),
      ]
      writeFileSync(disabledPlain, mixedLines.join('\n') + '\n', 'utf8')
      const zstMixed = join(archDir, 'longmeta-mixed-copy.jsonl.zst')
      execSync(`zstd -q -f "${disabledPlain}" -o "${zstMixed}"`)
      rmSync(disabledPlain)

      // Pass 2: Re-enable BOTH ON -> MUST send EXACTLY 1 request with ONLY NEW_ENABLED_IN_ZST (0 OLD_DISABLED_LONGMETA)!
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      const r2 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6_zst', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.notEqual(r2.skipped, true)
      assert.equal(sentPayloads.length, 1, 'mixed .jsonl.zst MUST send ONLY the post-disabled enabled segment')
      assert.match(sentPayloads[0].excerpt, /NEW_ENABLED_IN_ZST/)
      assert.doesNotMatch(sentPayloads[0].excerpt, /OLD_DISABLED_LONGMETA/, 'disabled segment in 12KB-header .jsonl.zst MUST NOT leak')

      // Pass 3: Re-scan -> 0 duplicates!
      const r3 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r6_zst', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.notEqual(r3.skipped, true)
      assert.equal(sentPayloads.length, 1, 're-scanning mixed .jsonl.zst MUST NOT send duplicates')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})


// ---------------------------------------------------------------------------
// Round 7 Rework Adversarial Tests (v5->v7 upgrade migration, forceRescan-before-append <45m,
// >12,000 events multi-batch disabled scan, Claude sessionId + numeric ms ts,
// Private "签证审核没通过" vs real "生产还没验证")
// ---------------------------------------------------------------------------

test('Rework R7 #1: upgrading from legacy v5 state (disabledSessions & 1:0 without sessionAuthzTimeline) preserves historical restrictions across .jsonl.zst archival', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r7-upgrade-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    mkdirSync(archDir, { recursive: true })
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(capDir, { recursive: true })

    // Create compressed archive of Session A (which was disabled in v5!)
    const tmpPlainA = join(tmpRoot, 'legacy-disabled-a.jsonl')
    writeFileSync(tmpPlainA, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-v5-disabled-a', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'V5_DISABLED_A: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    ].join('\n') + '\n', 'utf8')
    execSync(`zstd -q -f "${tmpPlainA}" -o "${join(archDir, 'legacy-disabled-a.jsonl.zst')}"`)
    rmSync(tmpPlainA)

    // Plant realistic v5 state JSON (NO sessionAuthzTimeline key — only legacy disabledSessions!)
    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r7_upg')
    writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
      version: 12,
      sessions: {},
      receipts: {},
      disabledSessions: {
        'sess-v5-disabled-a': {
          disabledUntilMs: Date.parse('2027-01-01T01:05:00Z'),
          disabledFileSize: 600,
          updatedAt: Date.parse('2027-01-01T01:05:00Z'),
        },
      },
    }, null, 2), 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: 'kn_upg' } }) }
    }

    const r = await runHarvesterOnce({
      homeDir: tmpRoot,
      serverUrl: 'http://127.0.0.1:9999',
      userKey: 'u_r7_upg',
      debounceActiveMs: 0,
      fetchImpl: mockFetch,
    })
    assert.notEqual(r.skipped, true)
    assert.equal(sentPayloads.length, 0, 'legacy v5 disabledSessions MUST block archived .jsonl.zst after upgrading')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R7 #2: switching 1:0 -> 1:1, running forceRescan BEFORE appending Stage B (<10m gap), NEVER merges Stage A into Stage B', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r7-rescan-first-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    mkdirSync(sessDir, { recursive: true })
    const sessionFile = join(sessDir, 'codex-rescan-first.jsonl')

    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r7-rescan-first', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STAGE_A_NARROW: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    ]
    writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_rf_${sentPayloads.length}` } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: 1:0 captures Stage A
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_rf', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 1)

      // Pass 2: Switch to 1:1 and run forceRescan BEFORE appending Stage B!
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_rf', forceRescan: true, debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 1)

      // Pass 3: Append Stage B only 9 minutes later (<45m natural split!) and run normal scan
      lines.push(
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:10:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STAGE_B_WIDE: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败与幂等校验。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:11:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 幂等校验，node --test 35 passed, 0 failed。' }] } }),
      )
      writeFileSync(sessionFile, lines.join('\n') + '\n', 'utf8')
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_rf', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 2)
      assert.match(sentPayloads[1].excerpt, /STAGE_B_WIDE/)
      assert.doesNotMatch(sentPayloads[1].excerpt, /STAGE_A_NARROW/, 'Stage A MUST NOT leak into Stage B after forceRescan-before-append')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R7 #3: both-off scan reads all batches to EOF (>12,000 events) so trailing events never leak after .jsonl.zst archival', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r7-12k-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(archDir, { recursive: true })
    const plainFile = join(sessDir, 'mega-12002.jsonl')

    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r7-12002', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
    ]
    const baseMs = Date.parse('2027-01-01T01:00:00Z')
    for (let i = 0; i < 12000; i += 1) {
      lines.push(JSON.stringify({
        type: 'response_item',
        timestamp: new Date(baseMs + i * 100).toISOString(),
        payload: { type: 'message', role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: i % 2 === 0 ? 'input_text' : 'output_text', text: `pad turn ${i}` }] },
      }))
    }
    // Events #12,001 & #12,002 are valid R&D turns AFTER the 12,000 batch boundary!
    lines.push(
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseMs + 1_300_000).toISOString(), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'TAIL_12002_DISABLED: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: new Date(baseMs + 1_305_000).toISOString(), payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    )
    writeFileSync(plainFile, lines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: 'kn_12k' } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '0'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_12k', debounceActiveMs: 0, fetchImpl: mockFetch })

      execSync(`zstd -q -f "${plainFile}" -o "${join(archDir, 'mega-12002.jsonl.zst')}"`)
      rmSync(plainFile)

      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_12k', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 0, 'events #12,001-#12,002 in disabled >12k session MUST NOT leak after archival')
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R7 #4: Claude sessionId & Codex numeric ms timestamps build sessionAuthzTimeline and prevent Stage A+B merge on forceRescan', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r7-claude-num-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email test@corp.example && git config user.name test && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })

    const claudeDir = join(tmpRoot, '.claude', 'projects', 'p1')
    const codexDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    mkdirSync(claudeDir, { recursive: true })
    mkdirSync(codexDir, { recursive: true })

    const claudeFile = join(claudeDir, 'claude-sess.jsonl')
    const codexNumFile = join(codexDir, 'codex-num-ts.jsonl')

    const claudeLines = [
      JSON.stringify({ type: 'user', sessionId: 'claude-sid-r7', cwd: repoDir, timestamp: '2027-01-01T01:00:00Z', message: { content: 'CLAUDE_STAGE_A: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' } }),
      JSON.stringify({ type: 'assistant', sessionId: 'claude-sid-r7', cwd: repoDir, timestamp: '2027-01-01T01:01:00Z', message: { content: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' } }),
    ]
    const baseMs = Date.parse('2027-01-01T01:00:00Z')
    const codexLines = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'codex-num-sid-r7', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: baseMs, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'CODEX_NUM_STAGE_A: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: baseMs + 60_000, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
    ]
    writeFileSync(claudeFile, claudeLines.join('\n') + '\n', 'utf8')
    writeFileSync(codexNumFile, codexLines.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_cn_${sentPayloads.length}` } }) }
    }

    const prevP = process.env.CAP_HARVEST_PERSONAL_MEMORY
    const prevT = process.env.CAP_HARVEST_TEAM_UPLOAD
    try {
      // Pass 1: 1:0 captures Stage A for both Claude & numeric-ts Codex
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '0'
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_cn', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 2)

      // Pass 2: 1:1 + append Stage B (only 10m later!) + forceRescan -> MUST NOT merge A into B!
      process.env.CAP_HARVEST_PERSONAL_MEMORY = '1'
      process.env.CAP_HARVEST_TEAM_UPLOAD = '1'
      claudeLines.push(
        JSON.stringify({ type: 'user', sessionId: 'claude-sid-r7', cwd: repoDir, timestamp: '2027-01-01T01:10:00Z', message: { content: 'CLAUDE_STAGE_B: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败与幂等校验。' } }),
        JSON.stringify({ type: 'assistant', sessionId: 'claude-sid-r7', cwd: repoDir, timestamp: '2027-01-01T01:11:00Z', message: { content: '已修复 src/services/bind-card-import.mjs 幂等校验，node --test 35 passed, 0 failed。' } }),
      )
      codexLines.push(
        JSON.stringify({ type: 'response_item', timestamp: baseMs + 600_000, payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'CODEX_NUM_STAGE_B: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败与幂等校验。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: baseMs + 660_000, payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 幂等校验，node --test 35 passed, 0 failed。' }] } }),
      )
      writeFileSync(claudeFile, claudeLines.join('\n') + '\n', 'utf8')
      writeFileSync(codexNumFile, codexLines.join('\n') + '\n', 'utf8')

      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r7_cn', forceRescan: true, debounceActiveMs: 0, fetchImpl: mockFetch })
      const widePayloads = sentPayloads.filter(p => p.harvest_preferences?.team_experience_enabled === true)
      assert.equal(widePayloads.length, 2, 'both Claude & numeric-ts Codex MUST send ONLY Stage B to team channel')
      for (const wp of widePayloads) {
        assert.doesNotMatch(wp.excerpt, /CLAUDE_STAGE_A|CODEX_NUM_STAGE_A/, 'Stage A MUST NOT merge into Stage B on forceRescan')
      }
    } finally {
      if (prevP === undefined) delete process.env.CAP_HARVEST_PERSONAL_MEMORY
      else process.env.CAP_HARVEST_PERSONAL_MEMORY = prevP
      if (prevT === undefined) delete process.env.CAP_HARVEST_TEAM_UPLOAD
      else process.env.CAP_HARVEST_TEAM_UPLOAD = prevT
    }
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R7 #5: private "不对，我的签证审核没通过..." is blocked without downgrading R&D, while "不对，生产还没验证，先不要发" downgrades to L0_unverified', () => {
  const epVisa = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，线上验证通过。' },
      { role: 'user', text: '不对，我的签证审核没通过，什么时候能重新申请？' },
      { role: 'assistant', text: '签证拒签后可以核对材料清单后重新递交申请。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const segVisa = segmentEpisodeByTopic(epVisa)
  assert.equal(segVisa.segments.length, 1)
  assert.equal(segVisa.droppedSegments.length, 1)
  const fmtVisa = scoreAndFormatEpisode(segVisa.segments[0], {
    sourceRepo: 'git.corp.example/fin/capital-agent-server',
    primaryRepo: 'git.corp.example/fin/capital-agent-server',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
  })
  assert.ok(fmtVisa)
  assert.doesNotMatch(JSON.stringify(fmtVisa), /签证|拒签|重新申请/)
  assert.notEqual(fmtVisa.verificationLevel, 'L0_unverified', 'private visa rejection MUST NOT downgrade prior R&D verification')

  const epUnverified = {
    turns: [
      { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
      { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，线上验证通过。' },
      { role: 'user', text: '不对，生产还没验证，先不要发。' },
      { role: 'assistant', text: '收到，立刻撤回上线结论，等待生产验证。' },
    ],
    changedFiles: ['src/services/log-patrol.mjs'],
    allChangedFiles: ['src/services/log-patrol.mjs'],
  }
  const segUnv = segmentEpisodeByTopic(epUnverified)
  assert.equal(segUnv.droppedSegments.length, 0)
  const fmtUnv = scoreAndFormatEpisode(segUnv.segments[0], {
    sourceRepo: 'git.corp.example/fin/capital-agent-server',
    primaryRepo: 'git.corp.example/fin/capital-agent-server',
    repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
  })
  assert.ok(fmtUnv)
  assert.equal(fmtUnv.verificationLevel, 'L0_unverified', '"不对，生产还没验证，先不要发" MUST downgrade to L0_unverified')
  assert.ok((fmtUnv.humanCorrections || []).length >= 1)
})


// ---------------------------------------------------------------------------
// Round 8 Rework Adversarial Tests (Legacy v5 multi-scope conflict & 0:0->1:0->1:1 upgrade,
// Unified verification revocation vs raw text upload across all 6 reviewer rows)
// ---------------------------------------------------------------------------

test('Rework R8 #1: legacy v5 state with multiple scopes (1:0 A -> 0:1 B AND 0:0 A -> 1:0 B -> upgrade -> C) NEVER leaks across channels on archival/rescan while C harvests cleanly', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r8-v5-multi-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(archDir, { recursive: true })
    mkdirSync(capDir, { recursive: true })

    // Case 1: v5 had 1:0 A -> 0:1 B -> compressed to .jsonl.zst -> upgrade to v8 with 1:1 (NO new messages)
    const plainMixed = join(tmpRoot, 'v5-mixed-ab.jsonl')
    writeFileSync(plainMixed, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-v5-mixed-ab', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'LOG_A_V5: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'BIND_B_V5: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败与幂等校验。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 幂等校验，node --test 35 passed, 0 failed。' }] } }),
    ].join('\n') + '\n', 'utf8')
    execSync(`zstd -q -f "${plainMixed}" -o "${join(archDir, 'v5-mixed-ab.jsonl.zst')}"`)
    rmSync(plainMixed)

    // Case 2: v5 had 0:0 A -> 1:0 B on plain file -> upgrade to v8 with 1:1 -> append C -> normal scan -> archive!
    const plainStep = join(sessDir, 'v5-step-abc.jsonl')
    const stepLinesAB = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-v5-step-abc', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STEP_A_DISABLED: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs，node --test 70 passed, 0 failed。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STEP_B_PERSONAL: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs，node --test 35 passed, 0 failed。' }] } }),
    ]
    writeFileSync(plainStep, stepLinesAB.join('\n') + '\n', 'utf8')
    const stepOffsetAfterB = Buffer.byteLength(stepLinesAB.join('\n') + '\n')
    const stepId = (await import('./harvester-stream-v2.mjs')).computeFileIdentity(plainStep)

    // Plant realistic v5 state JSON (NO sessionAuthzTimeline!)
    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r8_upg')
    writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
      version: 12,
      sessions: {
        'legacy_mixed_id:1': {
          filePath: '/tmp/old-v5-mixed-ab.jsonl',
          readOffset: 900,
          lastToggleSignature: '0:1',
          mtimeMs: Date.parse('2027-01-01T01:02:00Z'),
          updatedAt: Date.parse('2027-01-01T01:02:00Z'),
          meta: { sessionId: 'sess-v5-mixed-ab', cwd: repoDir },
          episodeHashes: ['hash_a_10', 'hash_b_01'],
        },
        [stepId.identity]: {
          filePath: plainStep,
          readOffset: stepOffsetAfterB,
          lastToggleSignature: '1:0',
          mtimeMs: Date.parse('2027-01-01T01:02:00Z'),
          updatedAt: Date.parse('2027-01-01T01:02:00Z'),
          meta: { sessionId: 'sess-v5-step-abc', cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
          episodeHashes: ['hash_step_b_10'],
        },
      },
      receipts: {
        hash_a_10: { status: 'recorded' },
        hash_b_01: { status: 'recorded' },
        hash_step_b_10: { status: 'recorded' },
      },
      disabledSessions: {
        'sess-v5-step-abc': { disabledUntilMs: Date.parse('2027-01-01T01:00:45Z') },
      },
      episodeScopeAuthz: {
        hash_a_10: { personal_memory_enabled: true, team_experience_enabled: false },
        hash_b_01: { personal_memory_enabled: false, team_experience_enabled: true },
        hash_step_b_10: { personal_memory_enabled: true, team_experience_enabled: false },
      },
    }, null, 2), 'utf8')

    // Append genuinely NEW C to plainStep AFTER upgrade!
    const stepLinesABC = [
      ...stepLinesAB,
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:05:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'STEP_C_NEW_BOTH: 排查 YFGDZZ-5650 线下还款入账对账脚本 src/services/repay-reconcile.mjs 异常。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:05:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/repay-reconcile.mjs 入账状态校验，node --test 50 passed, 0 failed。' }] } }),
    ]
    writeFileSync(plainStep, stepLinesABC.join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              allowed_hosts: ['git.corp.example'],
              allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'],
              supports_harvest_preferences: true,
            },
          }),
        }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r8_${sentPayloads.length}` } }) }
    }

    // Pass 1 under v8 (1:1): v5-mixed-ab.jsonl.zst MUST send 0; v5-step-abc.jsonl MUST send ONLY C!
    const r1 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r8_upg', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.notEqual(r1.skipped, true)
    assert.equal(sentPayloads.length, 1, 'ONLY genuinely new STEP_C_NEW_BOTH MUST be sent')
    assert.match(sentPayloads[0].excerpt, /STEP_C_NEW_BOTH/)
    assert.doesNotMatch(JSON.stringify(sentPayloads), /LOG_A_V5|BIND_B_V5|STEP_A_DISABLED|STEP_B_PERSONAL/)
    assert.deepEqual(sentPayloads[0].harvest_preferences, { personal_memory_enabled: true, team_experience_enabled: true })

    // Pass 2: Archive plainStep to .jsonl.zst and rescan -> MUST NOT send B+C or duplicate C!
    execSync(`zstd -q -f "${plainStep}" -o "${join(archDir, 'v5-step-abc.jsonl.zst')}"`)
    rmSync(plainStep)
    const r2 = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r8_upg', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.notEqual(r2.skipped, true)
    assert.equal(sentPayloads.length, 1, 'archiving upgraded session MUST NOT merge B+C or re-send')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R8 #2: all 6 verification-revocation vs private-correction rows pass with unified judgment (including 3-char "没通过")', async () => {
  const baseTurns = [
    { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
    { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，线上验证通过。' },
  ]
  const evalCase = (userMsg, aiMsg = '收到。') => {
    const ep = {
      turns: [...baseTurns, { role: 'user', text: userMsg }, { role: 'assistant', text: aiMsg }],
      changedFiles: ['src/services/log-patrol.mjs'],
      allChangedFiles: ['src/services/log-patrol.mjs'],
    }
    const seg = segmentEpisodeByTopic(ep)
    const fmt = scoreAndFormatEpisode(seg.segments[0], {
      sourceRepo: 'git.corp.example/fin/capital-agent-server',
      primaryRepo: 'git.corp.example/fin/capital-agent-server',
      repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
    })
    return { seg, fmt }
  }

  // Private cases: blocked, 0 private text, L3 preserved
  for (const priv of [
    '不对，我的签证审核没通过，什么时候能重新申请？',
    '不对，我的签证还没通过线上审核，什么时候能重新申请？',
  ]) {
    const { seg, fmt } = evalCase(priv, '请核对材料清单后重新申请。')
    assert.equal(seg.droppedSegments.length, 1, `private msg MUST be dropped: ${priv}`)
    assert.ok(fmt)
    assert.doesNotMatch(JSON.stringify(fmt), /签证|重新申请/)
    assert.notEqual(fmt.verificationLevel, 'L0_unverified', `private msg MUST NOT downgrade R&D L3: ${priv}`)
  }

  // Real engineering verification revocations: retained & downgraded to L0_unverified
  for (const rev of [
    '不对，生产还没验证，先不要发。',
    '生产还没验收，先不要发。',
    '不对，生产验证失败，先不要发。',
    '没通过',
  ]) {
    const { seg, fmt } = evalCase(rev, '收到，撤回上线结论。')
    assert.equal(seg.droppedSegments.length, 0, `real R&D revocation MUST stay attached: ${rev}`)
    assert.ok(fmt)
    assert.equal(fmt.verificationLevel, 'L0_unverified', `real R&D revocation MUST downgrade to L0_unverified: ${rev}`)
  }

  // Also verify streamParseSessionDelta does NOT drop 3-char "没通过" at text.length < 4!
  const tmpFile = path.join(os.tmpdir(), `cap-r8-3char-${Date.now()}.jsonl`)
  try {
    writeFileSync(tmpFile, [
      JSON.stringify({ type: 'session_meta', payload: { id: 's-3char', cwd: '/tmp' } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '没通过' }] } }),
    ].join('\n') + '\n', 'utf8')
    const d = await streamParseSessionDelta({ filePath: tmpFile, kind: 'codex', startOffset: 0 })
    assert.equal(d.events.length, 1, '3-char "没通过" MUST be preserved by streamParseSessionDelta')
    assert.equal(d.events[0].text, '没通过')
  } finally {
    rmSync(tmpFile, { force: true })
  }
})


// ---------------------------------------------------------------------------
// Round 9 Rework Adversarial Tests (v5->v7 collapsed timeline reconciliation,
// Repro B copied/restored file with new inode at same path, All 7 verification rows)
// ---------------------------------------------------------------------------

test('Rework R9 #1: v5 -> v7 collapsed single-segment timeline (conflicting 1:0 + 0:1 hashes) is reconciled fail-closed on v9 forceRescan & .jsonl.zst archival', async (t) => {
  const hasZstd = execSync('which zstd || true', { encoding: 'utf8' }).trim()
  if (!hasZstd) {
    t.skip('zstd binary not installed')
    return
  }
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r9-v7-collapsed-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const archDir = join(tmpRoot, '.codex', 'archived_sessions')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(archDir, { recursive: true })
    mkdirSync(capDir, { recursive: true })

    const plainFile = join(sessDir, 'v5-v7-collapsed.jsonl')
    writeFileSync(plainFile, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-v7-collapsed', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'LOG_A_COLLAPSED: 排查 src/services/log-patrol.mjs 巡查超时并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs 分页偏移死循环，node --test 70 passed, 0 failed。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'BIND_B_COLLAPSED: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs 幂等校验，node --test 35 passed, 0 failed。' }] } }),
    ].join('\n') + '\n', 'utf8')
    const fileId = (await import('./harvester-stream-v2.mjs')).computeFileIdentity(plainFile)

    // Realistic v7 state: timelineMigrationVersion absent, v7 erroneously collapsed 1:0 + 0:1 into single 0:1 segment!
    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r9_v7')
    writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
      version: 12,
      sessions: {
        [fileId.identity]: {
          filePath: plainFile,
          readOffset: fileId.size,
          lastToggleSignature: '0:1',
          mtimeMs: Date.parse('2027-01-01T01:02:00Z'),
          updatedAt: Date.parse('2027-01-01T01:02:00Z'),
          meta: { sessionId: 'sess-v7-collapsed', cwd: repoDir },
          episodeHashes: ['h_a_10', 'h_b_01'],
        },
      },
      receipts: { h_a_10: { status: 'recorded' }, h_b_01: { status: 'recorded' } },
      episodeScopeAuthz: {
        h_a_10: { personal_memory_enabled: true, team_experience_enabled: false },
        h_b_01: { personal_memory_enabled: false, team_experience_enabled: true },
      },
      sessionAuthzTimeline: {
        'sess-v7-collapsed': [{ untilEventTsMs: Date.parse('2027-01-01T01:02:00Z'), personal: false, team: true }],
      },
    }, null, 2), 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: 'kn_r9' } }) }
    }

    // forceRescan on plain file -> 0 sends!
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r9_v7', forceRescan: true, debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 0, 'v9 MUST reconcile collapsed v7 timeline fail-closed on forceRescan')

    // Compress to .jsonl.zst & remove plain file -> 0 sends!
    execSync(`zstd -q -f "${plainFile}" -o "${join(archDir, 'v5-v7-collapsed.jsonl.zst')}"`)
    rmSync(plainFile)
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r9_v7', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 0, 'v9 MUST reconcile collapsed v7 timeline fail-closed on .jsonl.zst archival')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R9 #2: copying/restoring file to same path with NEW inode NEVER shortens migratedLegacy boundary to leak B into C', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r9-repro-b-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })

    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '01')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(capDir, { recursive: true })

    const targetPath = join(sessDir, 'restored-same-path.jsonl')
    const linesA = [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-repro-b', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'REPRO_B_A_DISABLED: 排查 src/services/log-patrol.mjs 巡查超时。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs，node --test 70 passed, 0 failed。' }] } }),
    ]
    const linesB = [
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'REPRO_B_B_PERSONAL: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:01:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs，node --test 35 passed, 0 failed。' }] } }),
    ]
    const linesC = [
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:05:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'REPRO_B_C_NEW: 排查 YFGDZZ-5650 线下还款入账对账脚本 src/services/repay-reconcile.mjs 异常。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-01T01:05:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/repay-reconcile.mjs，node --test 50 passed, 0 failed。' }] } }),
    ]
    const offsetAfterA = Buffer.byteLength(linesA.join('\n') + '\n')
    // Write a brand-new file (NEW inode!) at targetPath containing A + B + C
    writeFileSync(targetPath, [...linesA, ...linesB, ...linesC].join('\n') + '\n', 'utf8')

    // Legacy v5 state references OLD inode ('oldhead:999999'), with disabledFloorsByPath[targetPath] = offsetAfterA
    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r9_b')
    writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
      version: 12,
      sessions: {
        'oldhead:999999': {
          filePath: targetPath,
          readOffset: offsetAfterA + Buffer.byteLength(linesB.join('\n') + '\n'),
          lastToggleSignature: '1:0',
          mtimeMs: Date.parse('2027-01-01T01:02:00Z'),
          updatedAt: Date.parse('2027-01-01T01:02:00Z'),
          meta: { sessionId: 'sess-repro-b', cwd: repoDir },
          episodeHashes: ['h_b_only'],
        },
      },
      receipts: { h_b_only: { status: 'recorded' } },
      disabledFloorsByPath: { [targetPath]: offsetAfterA },
      disabledSessions: { 'sess-repro-b': { disabledUntilMs: Date.parse('2027-01-01T01:00:45Z') } },
      episodeScopeAuthz: { h_b_only: { personal_memory_enabled: true, team_experience_enabled: false } },
    }, null, 2), 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_rb_${sentPayloads.length}` } }) }
    }

    const r = await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r9_b', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.notEqual(r.skipped, true)
    assert.equal(sentPayloads.length, 1, 'restored file with new inode MUST send ONLY C (never B+C!)')
    assert.match(sentPayloads[0].excerpt, /REPRO_B_C_NEW/)
    assert.doesNotMatch(sentPayloads[0].excerpt, /REPRO_B_A_DISABLED|REPRO_B_B_PERSONAL/)
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R9 #3: all 7 R8-review verification-revocation & personal-possessive rows pass cleanly', () => {
  const baseTurns = [
    { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
    { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，线上验证通过。' },
  ]
  const evalCase = (userMsg, aiMsg = '收到。') => {
    const ep = {
      turns: [...baseTurns, { role: 'user', text: userMsg }, { role: 'assistant', text: aiMsg }],
      changedFiles: ['src/services/log-patrol.mjs'],
      allChangedFiles: ['src/services/log-patrol.mjs'],
    }
    const seg = segmentEpisodeByTopic(ep)
    const fmt = scoreAndFormatEpisode(seg.segments[0], {
      sourceRepo: 'git.corp.example/fin/capital-agent-server',
      primaryRepo: 'git.corp.example/fin/capital-agent-server',
      repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
    })
    return { seg, fmt }
  }

  for (const priv of [
    '不对，我的签证还没通过线上审核，什么时候能重新申请？',
    '我的签证线上验证失败了怎么办？',
  ]) {
    const { seg, fmt } = evalCase(priv, '请核对材料后重新提交。')
    assert.equal(seg.droppedSegments.length, 1, `private possessive MUST be dropped: ${priv}`)
    assert.ok(fmt)
    assert.doesNotMatch(JSON.stringify(fmt), /签证|重新/)
    assert.notEqual(fmt.verificationLevel, 'L0_unverified', `private possessive MUST NOT downgrade R&D L3: ${priv}`)
  }

  for (const rev of [
    '生产还没验收，先不要发。',
    '不对，生产验证失败，先不要发。',
    '没通过',
    '线上还没验证，先不要发。',
    '验收没通过',
  ]) {
    const { seg, fmt } = evalCase(rev, '收到，撤回上线结论。')
    assert.equal(seg.droppedSegments.length, 0, `R&D revocation MUST stay attached: ${rev}`)
    assert.ok(fmt)
    assert.equal(fmt.verificationLevel, 'L0_unverified', `R&D revocation MUST downgrade to L0_unverified: ${rev}`)
  }
})

test('Rework R10 #1: multi-version upgrade (v5->v7/v8/v9 with continued work C) fails closed on pre-upgrade A+B+C, harvests ONLY new D, and forceRescan/archive never leaks A+B', async () => {
  for (const dirMode of ['1:0->0:1->1:0', '0:1->1:0->0:1']) {
    for (const legacyVer of [1, 2]) {
      const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r10-cont-upg-'))
      try {
        const repoDir = path.join(tmpRoot, 'capital-agent-server')
        mkdirSync(repoDir, { recursive: true })
        execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })

        const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
        const capDir = join(tmpRoot, '.capital-agent')
        mkdirSync(sessDir, { recursive: true })
        mkdirSync(capDir, { recursive: true })

        const plainFile = join(sessDir, 'cont-upgrade.jsonl')
        const baseLines = [
          JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r10-cont', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'LOG_A: 排查 src/services/log-patrol.mjs 巡查超时根因并修复。' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs，node --test 70 passed, 0 failed。' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'BIND_B: 排查 src/services/bind-card-import.mjs 绑卡协议导入失败。' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:01:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/bind-card-import.mjs，node --test 35 passed, 0 failed。' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'REPAY_C: 排查 YFGDZZ-5650 线下还款入账对账脚本 src/services/repay-reconcile.mjs 异常。' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:02:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/repay-reconcile.mjs，node --test 50 passed, 0 failed。' }] } }),
        ]
        writeFileSync(plainFile, baseLines.join('\n') + '\n', 'utf8')
        const idInfo = computeFileIdentity(plainFile)

        const firstIsPersonal = dirMode === '1:0->0:1->1:0'
        const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r10_cont')
        // Simulate exact R9 review state: v5 produced A & B (opposite scopes), v7/v8/v9 collapsed A+B into seg1 and added C as seg2!
        // Notice nonDisabledSegs.length === 2 === distinctHashSigs.size, which bypassed R9's counting heuristic!
        writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
          version: 12,
          timelineMigrationVersion: legacyVer,
          sessions: {
            [idInfo.identity]: {
              filePath: plainFile,
              readOffset: idInfo.size,
              size: idInfo.size,
              mtimeMs: idInfo.mtimeMs,
              updatedAt: idInfo.mtimeMs,
              lastToggleSignature: firstIsPersonal ? '1:0' : '0:1',
              meta: { sessionId: 'sess-r10-cont', cwd: repoDir },
              episodeHashes: ['h_a', 'h_b', 'h_c'],
            },
          },
          receipts: { h_a: { status: 'recorded' }, h_b: { status: 'recorded' }, h_c: { status: 'recorded' } },
          episodeScopeAuthz: {
            h_a: { personal_memory_enabled: firstIsPersonal, team_experience_enabled: !firstIsPersonal },
            h_b: { personal_memory_enabled: !firstIsPersonal, team_experience_enabled: firstIsPersonal },
            h_c: { personal_memory_enabled: firstIsPersonal, team_experience_enabled: !firstIsPersonal },
          },
          sessionAuthzTimeline: {
            'sess-r10-cont': [
              { untilEventTsMs: Date.parse('2027-01-02T01:01:30Z'), personal: !firstIsPersonal, team: firstIsPersonal },
              { untilEventTsMs: Date.parse('2027-01-02T01:02:30Z'), personal: firstIsPersonal, team: !firstIsPersonal },
            ],
          },
        }, null, 2), 'utf8')

        const sentPayloads = []
        const mockFetch = async (url, init) => {
          if (String(url).includes('/harvester/config')) {
            return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
          }
          if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
          return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r10_${sentPayloads.length}` } }) }
        }

        // 1) Upgrade to v10 with BOTH toggles ON -> forceRescan with no new messages MUST send 0!
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r10_cont', forceRescan: true, debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 0, `[${dirMode} v${legacyVer}] forceRescan MUST send 0 for unproven pre-v10 history`)

        // 2) Append brand-new post-upgrade task D -> normal incremental pass sends ONLY D!
        const linesD = [
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:05:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'RELEASE_D: 排查 src/services/release-watch.mjs 发版后 24 小时观察任务采样截断。' }] } }),
          JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:05:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/release-watch.mjs 分页观察窗口，node --test 42 passed, 0 failed。' }] } }),
        ]
        appendFileSync(plainFile, linesD.join('\n') + '\n', 'utf8')
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r10_cont', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 1, `[${dirMode} v${legacyVer}] incremental pass MUST send ONLY new task D`)
        assert.match(sentPayloads[0].excerpt, /RELEASE_D/)
        assert.doesNotMatch(sentPayloads[0].excerpt, /LOG_A|BIND_B|REPAY_C/)

        // 3) Run forceRescan AFTER D -> MUST NOT re-send A+B or duplicate D!
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r10_cont', forceRescan: true, debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 1, `[${dirMode} v${legacyVer}] forceRescan after D MUST send 0 extra payloads`)

        // 4) Archive to .jsonl.zst -> MUST NOT re-send A+B+C!
        const zstFile = join(sessDir, 'cont-upgrade.jsonl.zst')
        const zstRes = spawnSync('zstd', ['-qf', plainFile, '-o', zstFile])
        assert.equal(zstRes.status, 0)
        rmSync(plainFile)
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r10_cont', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 1, `[${dirMode} v${legacyVer}] .jsonl.zst archival MUST NOT leak pre-v10 A+B+C`)
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    }
  }
})

test('Rework R10 #2: all 6 R9-review rows + paired variants work cleanly WITHOUT "我的" heuristic or private-noun blacklists', () => {
  const baseTurns = [
    { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
    { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，生产验证通过。' },
  ]
  const evalCase = (userMsg, aiMsg = '收到。') => {
    const ep = {
      turns: [...baseTurns, { role: 'user', text: userMsg }, { role: 'assistant', text: aiMsg }],
      changedFiles: ['src/services/log-patrol.mjs'],
      allChangedFiles: ['src/services/log-patrol.mjs'],
    }
    const seg = segmentEpisodeByTopic(ep)
    const fmt = scoreAndFormatEpisode(seg.segments[0], {
      sourceRepo: 'git.corp.example/fin/capital-agent-server',
      primaryRepo: 'git.corp.example/fin/capital-agent-server',
      repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
    })
    return { seg, fmt }
  }

  // Personal non-R&D questions (both WITH and WITHOUT "我的", including unseen noun "护照"):
  for (const priv of [
    '我的签证线上验证失败了怎么办？',
    '签证线上验证失败了怎么办？',
    '护照线上核验没通过怎么办？',
  ]) {
    const { seg, fmt } = evalCase(priv, '请核对材料后重新提交。')
    assert.equal(seg.droppedSegments.length, 1, `non-R&D question MUST be isolated locally: ${priv}`)
    assert.ok(fmt)
    assert.doesNotMatch(JSON.stringify(fmt), /签证|护照|重新/)
    assert.notEqual(fmt.verificationLevel, 'L0_unverified', `non-R&D question MUST NOT downgrade R&D L3: ${priv}`)
  }

  // Genuine R&D revocations (both WITH and WITHOUT "我的" / "我的意思是"):
  for (const rev of [
    '线上还没验证，先不要发。',
    '验收没通过',
    '我的CI没通过，先不要发。',
    'CI没通过，先不要发。',
    '我的意思是，生产还没验证，先不要发。',
    '生产还没验证，先不要发。',
  ]) {
    const { seg, fmt } = evalCase(rev, '收到，撤回上线结论。')
    assert.equal(seg.droppedSegments.length, 0, `R&D revocation MUST stay attached: ${rev}`)
    assert.ok(fmt)
    assert.equal(fmt.verificationLevel, 'L0_unverified', `R&D revocation MUST downgrade to L0_unverified: ${rev}`)
  }

  // Separated decision proof: uncertain clause-boundary negation without proven R&D text revokes L3 -> L0
  // via structured local signal while keeping raw natural-language prose strictly local!
  const uncertain = evalCase('其实测试还没通过，后面我和他们再沟通一下具体怎么安排细节吧。', '好的。')
  assert.equal(uncertain.seg.droppedSegments.length, 1, 'uncertain prose stays local')
  assert.equal(uncertain.seg.droppedSegments[0].reason, 'revocation_signal_only_local_text')
  assert.ok(uncertain.fmt)
  assert.equal(uncertain.fmt.verificationLevel, 'L0_unverified', 'structured revocation signal MUST still downgrade L3 -> L0')
  assert.doesNotMatch(JSON.stringify(uncertain.fmt), /具体怎么安排细节/, 'uncertain raw prose MUST NOT enter excerpt or humanCorrections')
})

test('Rework R11 #1: legacy Outbox retry blocks pre-v2 content rules & "婚礼请柬先别发" is isolated while "上线包先别发" and standalone "先别发" revoke L3', async () => {
  const baseTurns = [
    { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。' },
    { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，生产验证通过。' },
  ]
  const evalCase = (userMsg, aiMsg = '收到。') => {
    const ep = {
      turns: [...baseTurns, { role: 'user', text: userMsg }, { role: 'assistant', text: aiMsg }],
      changedFiles: ['src/services/log-patrol.mjs'],
      allChangedFiles: ['src/services/log-patrol.mjs'],
    }
    const seg = segmentEpisodeByTopic(ep)
    const fmt = scoreAndFormatEpisode(seg.segments[0], {
      sourceRepo: 'git.corp.example/fin/capital-agent-server',
      primaryRepo: 'git.corp.example/fin/capital-agent-server',
      repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
    })
    return { seg, fmt }
  }

  // 1) "婚礼请柬先别发，日期还没定。" MUST be isolated locally and keep L3
  const wedding = evalCase('婚礼请柬先别发，日期还没定。', '好的，等你确认日期。')
  assert.equal(wedding.seg.droppedSegments.length, 1)
  assert.ok(wedding.fmt)
  assert.doesNotMatch(JSON.stringify(wedding.fmt), /婚礼|请柬|日期还没定/)
  assert.notEqual(wedding.fmt.verificationLevel, 'L0_unverified')

  // 2) "上线包先别发，测试还没验收。" and standalone "先别发" MUST revoke to L0_unverified
  for (const rev of ['上线包先别发，测试还没验收。', '先别发']) {
    const { seg, fmt } = evalCase(rev, '收到，暂缓发布。')
    assert.equal(seg.droppedSegments.length, 0, `R&D stop MUST stay attached: ${rev}`)
    assert.ok(fmt)
    assert.equal(fmt.verificationLevel, 'L0_unverified', `R&D stop MUST revoke L3: ${rev}`)
  }

  // 3) Direct assessOutboxItemEligibility catches piggybacked personal question & unanchored stop-hold
  const directVisa = assessOutboxItemEligibility({
    excerpt: '排查 src/services/log-patrol.mjs 巡查超时。\n[用户] 签证线上验证失败了怎么办？',
    humanCorrections: ['签证线上验证失败了怎么办？'],
    changedFiles: ['src/services/log-patrol.mjs'],
  })
  assert.equal(directVisa.eligible, false)
  const directWedding = assessOutboxItemEligibility({
    excerpt: '排查 src/services/log-patrol.mjs 巡查超时。\n[用户] 婚礼请柬先别发，日期还没定。',
    humanCorrections: ['婚礼请柬先别发，日期还没定。'],
    changedFiles: ['src/services/log-patrol.mjs'],
  })
  assert.equal(directWedding.eligible, false)

  // 4) Real Outbox retry after R9 network failure: pre-v2 Outbox item is quarantined, queue compacted to 0, new work sends cleanly
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r11-outbox-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(capDir, { recursive: true })

    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r11_ob')
    const outboxFile = join(capDir, `harvester-outbox-${scopeKey}.jsonl`)
    // Legacy R9 Outbox item (no contentEligibilityVersion!) containing visa line
    appendOutboxEpisode(outboxFile, {
      episodeHash: 'legacy_r9_visa_hash',
      episodeId: 'ep_legacy_r9_visa',
      sourceRepository: 'https://git.corp.example/fin/capital-agent-server.git',
      primaryRepository: 'https://git.corp.example/fin/capital-agent-server.git',
      serverUrl: 'http://127.0.0.1:9999',
      scopeKey,
      excerpt: '排查 src/services/log-patrol.mjs 分页超时。\n研发纠正: 签证线上验证失败了怎么办？',
      humanCorrections: ['签证线上验证失败了怎么办？'],
      changedFiles: ['src/services/log-patrol.mjs'],
      enqueuedPreferences: { personal_memory_enabled: true, team_experience_enabled: true },
      valueScore: 60,
    })

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r11_${sentPayloads.length}` } }) }
    }

    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r11_ob', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 0, 'legacy R9 outbox item MUST be quarantined and NOT sent')
    const outboxAfter = readFileSync(outboxFile, 'utf8').trim()
    assert.equal(outboxAfter, '', 'quarantined legacy outbox item MUST be compacted out of Outbox')

    // New R&D session after cleanup sends cleanly with zero private leakage
    const sessFile = join(sessDir, 'new-work.jsonl')
    writeFileSync(sessFile, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r11-new', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/log-patrol.mjs，node --test 80 passed, 0 failed，生产验证通过。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '签证线上验证失败了怎么办？' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:01:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '请联系签证中心。' }] } }),
    ].join('\n') + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r11_ob', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 1, 'new R&D work MUST send cleanly')
    assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /签证/)
    assert.equal(sentPayloads[0].verification_level, 'L3_prod_verified')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R11 #2: migrating protected timeline clears overlapping pendingEpisode so same-toggle upgrade sends ONLY D (0 C+D, 0 rescan/archive dupes)', async () => {
  for (const mode of ['1:0', '0:1', '1:1']) {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r11-pending-'))
    try {
      const repoDir = path.join(tmpRoot, 'capital-agent-server')
      mkdirSync(repoDir, { recursive: true })
      execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
      const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
      const capDir = join(tmpRoot, '.capital-agent')
      mkdirSync(sessDir, { recursive: true })
      mkdirSync(capDir, { recursive: true })

      const plainFile = join(sessDir, 'same-toggle-pending.jsonl')
      const linesC = [
        JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r11-pend', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'REPAY_C: 排查 YFGDZZ-5650 线下还款入账对账脚本 src/services/repay-reconcile.mjs 异常。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/repay-reconcile.mjs，node --test 50 passed, 0 failed。' }] } }),
      ]
      writeFileSync(plainFile, linesC.join('\n') + '\n', 'utf8')
      const idInfo = computeFileIdentity(plainFile)

      const prePersonal = mode === '0:1' ? false : true
      const preTeam = mode === '0:1' ? true : false
      const postPersonal = mode === '1:1' ? true : prePersonal
      const postTeam = mode === '1:1' ? true : preTeam
      const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r11_pend')

      // Simulate R9 state (timelineMigrationVersion=2) that ALREADY collected C AND cached C in pendingEpisode!
      writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
        version: 12,
        timelineMigrationVersion: 2,
        sessions: {
          [idInfo.identity]: {
            filePath: plainFile,
            readOffset: idInfo.size,
            size: idInfo.size,
            mtimeMs: idInfo.mtimeMs,
            updatedAt: idInfo.mtimeMs,
            lastToggleSignature: `${prePersonal ? 1 : 0}:${preTeam ? 1 : 0}`,
            meta: { sessionId: 'sess-r11-pend', cwd: repoDir },
            episodeHashes: ['h_c'],
            pendingEpisode: {
              cwd: repoDir,
              startTs: Date.parse('2027-01-02T01:00:00Z'),
              endTs: Date.parse('2027-01-02T01:00:30Z'),
              turns: [
                { role: 'user', text: 'REPAY_C: 排查 YFGDZZ-5650 线下还款入账对账脚本 src/services/repay-reconcile.mjs 异常。', ts: Date.parse('2027-01-02T01:00:00Z') },
                { role: 'assistant', text: '已修复 src/services/repay-reconcile.mjs，node --test 50 passed, 0 failed。', ts: Date.parse('2027-01-02T01:00:30Z') },
              ],
              changedFiles: ['src/services/repay-reconcile.mjs'],
              __authz: { personal_memory_enabled: prePersonal, team_experience_enabled: preTeam },
            },
          },
        },
        receipts: { h_c: { status: 'recorded' } },
        episodeScopeAuthz: { h_c: { personal_memory_enabled: prePersonal, team_experience_enabled: preTeam } },
        sessionAuthzTimeline: {
          'sess-r11-pend': [{ untilEventTsMs: Date.parse('2027-01-02T01:00:30Z'), personal: prePersonal, team: preTeam }],
        },
      }, null, 2), 'utf8')

      // Append D 1 minute after C
      appendFileSync(plainFile, [
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:01:30Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'RELEASE_D: 排查 src/services/release-watch.mjs 发版后 24 小时观察任务采样截断。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:02:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已修复 src/services/release-watch.mjs 分页观察窗口，node --test 42 passed, 0 failed。' }] } }),
      ].join('\n') + '\n', 'utf8')

      const sentPayloads = []
      const mockFetch = async (url, init) => {
        if (String(url).includes('/harvester/config')) {
          return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
        }
        if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
        return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r11p_${sentPayloads.length}` } }) }
      }

      // 1) First incremental pass -> MUST send ONLY RELEASE_D (never REPAY_C + RELEASE_D!)
      await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_r11_pend',
        personalMemoryEnabled: postPersonal,
        teamExperienceEnabled: postTeam,
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.equal(sentPayloads.length, 1, `[${mode}] incremental pass MUST send 1 payload (D only)`)
      assert.match(sentPayloads[0].excerpt, /RELEASE_D/)
      assert.doesNotMatch(sentPayloads[0].excerpt, /REPAY_C/, `[${mode}] REPAY_C MUST NOT re-merge into RELEASE_D`)

      // 2) Subsequent forceRescan -> MUST send 0 extra payloads!
      await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_r11_pend',
        personalMemoryEnabled: postPersonal,
        teamExperienceEnabled: postTeam,
        forceRescan: true,
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.equal(sentPayloads.length, 1, `[${mode}] forceRescan after D MUST send 0 extra payloads`)

      // 3) Archive to .jsonl.zst -> MUST send 0 extra payloads!
      const zstFile = join(sessDir, 'same-toggle-pending.jsonl.zst')
      assert.equal(spawnSync('zstd', ['-qf', plainFile, '-o', zstFile]).status, 0)
      rmSync(plainFile)
      await runHarvesterOnce({
        homeDir: tmpRoot,
        serverUrl: 'http://127.0.0.1:9999',
        userKey: 'u_r11_pend',
        personalMemoryEnabled: postPersonal,
        teamExperienceEnabled: postTeam,
        debounceActiveMs: 0,
        fetchImpl: mockFetch,
      })
      assert.equal(sentPayloads.length, 1, `[${mode}] .jsonl.zst archival MUST send 0 extra payloads`)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }
})

test('Rework R11 #3: local verification revocation is strictly order-preserving across same-batch, cross-poll follow-up, and re-verification', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r11-rev-order-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
    mkdirSync(sessDir, { recursive: true })

    // Case A: Same-batch re-verification AFTER uncertain revocation -> MUST restore L3_prod_verified!
    const sameBatchEp = {
      turns: [
        { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界，上线验证一下。', ts: 1000 },
        { role: 'assistant', text: '已修复 src/services/log-patrol.mjs 分页偏移问题，node --test 70 passed, 0 failed，生产验证通过。', ts: 2000 },
        { role: 'user', text: '其实测试还没通过，后面我和他们再沟通一下具体怎么安排细节吧。', ts: 3000 },
        { role: 'assistant', text: '好的。', ts: 3500 },
        { role: 'user', text: '再复测一下 src/services/log-patrol.mjs 确认上线结果。', ts: 4000 },
        { role: 'assistant', text: '复测完成，src/services/log-patrol.mjs 回归 70 passed, 0 failed，生产验证通过。', ts: 5000 },
      ],
      changedFiles: ['src/services/log-patrol.mjs'],
      allChangedFiles: ['src/services/log-patrol.mjs'],
    }
    const segSame = segmentEpisodeByTopic(sameBatchEp)
    assert.equal(segSame.droppedSegments.length, 1)
    const fmtSame = scoreAndFormatEpisode(segSame.segments[0], {
      sourceRepo: 'git.corp.example/fin/capital-agent-server',
      primaryRepo: 'git.corp.example/fin/capital-agent-server',
      repoRes: { allowed: true, modifiedRepositories: ['git.corp.example/fin/capital-agent-server'] },
    })
    assert.ok(fmtSame)
    assert.equal(fmtSame.verificationLevel, 'L3_prod_verified', 'same-batch newer re-verification MUST restore L3')
    assert.doesNotMatch(JSON.stringify(fmtSame), /具体怎么安排细节/)

    // Case B: Cross-poll — Poll 1 ends after uncertain revocation -> L0;
    // Poll 2 asks "验证一下" with NO new verification -> MUST STAY L0 (never restore L3!);
    // Poll 3 receives explicit re-verification -> MUST restore L3!
    const sessFile = join(sessDir, 'cross-poll-rev.jsonl')
    writeFileSync(sessFile, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r11-rev', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复分页边界。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现分页偏移根因并已修复 src/services/log-patrol.mjs，node --test 70 passed, 0 failed，生产验证通过。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '其实测试还没通过，后面我和他们再沟通一下具体怎么安排细节吧。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:01:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的。' }] } }),
    ].join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r11rev_${sentPayloads.length}` } }) }
    }

    // Poll 1 -> L0_unverified, uncertain text omitted
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r11_rev', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 1)
    assert.equal(sentPayloads[0].verification_level, 'L0_unverified', 'Poll 1 MUST downgrade to L0_unverified')
    assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /具体怎么安排细节/)

    // Poll 2: user says "验证一下", AI just waits (no new verification) -> MUST STAY L0_unverified!
    appendFileSync(sessFile, [
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '验证一下' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:02:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，等待复测结果。' }] } }),
    ].join('\n') + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r11_rev', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 2)
    assert.equal(sentPayloads[1].verification_level, 'L0_unverified', 'Poll 2 follow-up without new verification MUST stay L0_unverified')

    // Poll 3: explicit newer re-verification -> MUST restore L3_prod_verified!
    appendFileSync(sessFile, [
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:03:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '再次检查 src/services/log-patrol.mjs 复测结果。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T04:03:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '复测全部完成，src/services/log-patrol.mjs 生产验证通过。' }] } }),
    ].join('\n') + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r11_rev', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 3)
    assert.equal(sentPayloads[2].verification_level, 'L3_prod_verified', 'Poll 3 newer re-verification MUST restore L3_prod_verified')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R12 #1: delayed assistant reply echoing private detail after revoke_local_only is isolated while preserving L0 revocation & later recovery', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r12-delayed-rev-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(capDir, { recursive: true })

    const sessFile = join(sessDir, 'delayed-revoke-reply.jsonl')
    // Poll 1: R&D turn + assistant L3 + revoke_local_only user turn (NO assistant reply yet!)
    writeFileSync(sessFile, [
      JSON.stringify({ type: 'session_meta', payload: { id: 'sess-r12-del', cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查日志巡查超时根因，修复 src/services/log-patrol.mjs 对失败窗口的重试，注意上线验收。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现重试根因并已经修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。' }] } }),
    ].join('\n') + '\n', 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r12_${sentPayloads.length}` } }) }
    }

    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r12_del')
    const stateFile = join(capDir, `harvester-state-v2-${scopeKey}.json`)

    // Poll 1 -> L0_unverified, zero private detail
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_del', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 1)
    assert.equal(sentPayloads[0].verification_level, 'L0_unverified')
    assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /接孩子放学/)
    assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /接孩子放学/)

    // Poll 2: delayed assistant reply repeating "接孩子放学" -> MUST be dropped (0 requests, 0 leakage in state)!
    appendFileSync(sessFile, JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:01:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，等你接孩子放学再讨论。' }] } }) + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_del', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 1, 'delayed assistant reply to revoke_local_only MUST NOT emit a request')
    assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /接孩子放学/, 'delayed assistant reply MUST NOT enter local state')

    // Poll 3: user follows up "验证一下" (no new verification) -> MUST stay L0_unverified!
    appendFileSync(sessFile, [
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '验证一下' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:02:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到，等你确认。' }] } }),
    ].join('\n') + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_del', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 2)
    assert.equal(sentPayloads[1].verification_level, 'L0_unverified', 'follow-up without new verification MUST stay L0')
    assert.doesNotMatch(JSON.stringify(sentPayloads[1]), /接孩子放学/)

    // Poll 4: explicit newer re-verification -> MUST restore L3_prod_verified!
    appendFileSync(sessFile, [
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:03:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '复测一下 src/services/log-patrol.mjs 结果。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T05:03:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '复测全部通过，src/services/log-patrol.mjs 生产验证通过。' }] } }),
    ].join('\n') + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_del', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 3)
    assert.equal(sentPayloads[2].verification_level, 'L3_prod_verified', 'newer explicit re-verification MUST restore L3')
    assert.doesNotMatch(JSON.stringify(sentPayloads[2]), /接孩子放学/)
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R12 #2: upgrading from R10 dual-enabled pendingEpisode (legacy boolean verificationRevokedByLocalSignal=true) preserves L0 on follow-up and restores L3 on re-verification for Codex & Claude', async () => {
  for (const kind of ['codex', 'claude']) {
    for (const hasLegacyBool of [true, false]) {
      const tmpRoot = mkdtempSync(path.join(os.tmpdir(), `cap-r12-r10upg-${kind}-`))
      try {
        const repoDir = path.join(tmpRoot, 'capital-agent-server')
        mkdirSync(repoDir, { recursive: true })
        execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
        const capDir = join(tmpRoot, '.capital-agent')
        mkdirSync(capDir, { recursive: true })

        let sessFile
        const sid = `sess-r12-upg-${kind}-${hasLegacyBool}`
        if (kind === 'codex') {
          const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
          mkdirSync(sessDir, { recursive: true })
          sessFile = join(sessDir, 'r10-dual.jsonl')
          writeFileSync(sessFile, [
            JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
            JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T06:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复。' }] } }),
            JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T06:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现超时根因并已修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。' }] } }),
          ].join('\n') + '\n', 'utf8')
        } else {
          const projDir = join(tmpRoot, '.claude', 'projects', 'capital-agent-server')
          mkdirSync(projDir, { recursive: true })
          sessFile = join(projDir, 'r10-dual.jsonl')
          writeFileSync(sessFile, [
            JSON.stringify({ type: 'user', sessionId: sid, cwd: repoDir, timestamp: '2027-01-02T06:00:00Z', message: { role: 'user', content: '排查 src/services/log-patrol.mjs 巡查超时根因并修复。' } }),
            JSON.stringify({ type: 'assistant', sessionId: sid, cwd: repoDir, timestamp: '2027-01-02T06:00:30Z', message: { role: 'assistant', content: '排查发现超时根因并已修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。' } }),
          ].join('\n') + '\n', 'utf8')
        }
        const idInfo = computeFileIdentity(sessFile)
        const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r12_upg')

        // Simulate R10 dual-enabled state (even if timelineMigrationVersion=4 was already opened!)
        writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
          version: 12,
          timelineMigrationVersion: 4,
          sessions: {
            [idInfo.identity]: {
              filePath: sessFile,
              readOffset: idInfo.size,
              size: idInfo.size,
              mtimeMs: idInfo.mtimeMs,
              updatedAt: idInfo.mtimeMs,
              lastToggleSignature: '1:1',
              meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
              episodeHashes: ['h_r10_poll1'],
              pendingEpisode: {
                cwd: repoDir,
                startTs: Date.parse('2027-01-02T06:00:00Z'),
                endTs: Date.parse('2027-01-02T06:00:30Z'),
                turns: [
                  { role: 'user', text: '排查 src/services/log-patrol.mjs 巡查超时根因并修复。', ts: Date.parse('2027-01-02T06:00:00Z') },
                  { role: 'assistant', text: '排查发现超时根因并已修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T06:00:30Z') },
                ],
                changedFiles: ['src/services/log-patrol.mjs'],
                ...(hasLegacyBool ? { verificationRevokedByLocalSignal: true } : {}),
                __authz: { personal_memory_enabled: true, team_experience_enabled: true },
              },
            },
          },
          receipts: { h_r10_poll1: { status: 'recorded' } },
          sessionAuthzTimeline: {
            [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T06:00:30Z'), personal: true, team: true }],
          },
        }, null, 2), 'utf8')

        const sentPayloads = []
        const mockFetch = async (url, init) => {
          if (String(url).includes('/harvester/config')) {
            return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
          }
          if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
          return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r12u_${sentPayloads.length}` } }) }
        }

        // Follow-up "验证一下" with NO new verification
        if (kind === 'codex') {
          appendFileSync(sessFile, [
            JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T06:02:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '验证一下' }] } }),
            JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T06:02:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到，等你确认。' }] } }),
          ].join('\n') + '\n', 'utf8')
        } else {
          appendFileSync(sessFile, [
            JSON.stringify({ type: 'user', sessionId: sid, cwd: repoDir, timestamp: '2027-01-02T06:02:00Z', message: { role: 'user', content: '验证一下' } }),
            JSON.stringify({ type: 'assistant', sessionId: sid, cwd: repoDir, timestamp: '2027-01-02T06:02:10Z', message: { role: 'assistant', content: '收到，等你确认。' } }),
          ].join('\n') + '\n', 'utf8')
        }

        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_upg', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 1)
        if (hasLegacyBool) {
          assert.equal(sentPayloads[0].verification_level, 'L0_unverified', `[${kind}] R10 bool revocation MUST stay L0 on follow-up`)
        } else {
          assert.equal(sentPayloads[0].verification_level, 'L3_prod_verified', `[${kind}] control without revocation MUST keep L3`)
        }

        // Empty poll -> 0 new sends
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_upg', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 1)

        // Next poll: explicit newer re-verification -> MUST restore L3!
        if (kind === 'codex') {
          appendFileSync(sessFile, [
            JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T06:03:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '复测一下 src/services/log-patrol.mjs 确认上线结果。' }] } }),
            JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T06:03:10Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '复测完成，src/services/log-patrol.mjs 生产验证通过。' }] } }),
          ].join('\n') + '\n', 'utf8')
        } else {
          appendFileSync(sessFile, [
            JSON.stringify({ type: 'user', sessionId: sid, cwd: repoDir, timestamp: '2027-01-02T06:03:00Z', message: { role: 'user', content: '复测一下 src/services/log-patrol.mjs 确认上线结果。' } }),
            JSON.stringify({ type: 'assistant', sessionId: sid, cwd: repoDir, timestamp: '2027-01-02T06:03:10Z', message: { role: 'assistant', content: '复测完成，src/services/log-patrol.mjs 生产验证通过。' } }),
          ].join('\n') + '\n', 'utf8')
        }
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r12_upg', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 2)
        assert.equal(sentPayloads[1].verification_level, 'L3_prod_verified', `[${kind}] newer re-verification MUST restore L3`)
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    }
  }
})

test('Rework R13 #1: upgrading from R10 or R11 between revoke_local_only user turn and delayed assistant reply isolates private echo (Codex & Claude)', async () => {
  for (const kind of ['codex', 'claude']) {
    for (const prevVer of ['r10', 'r11']) {
      const tmpRoot = mkdtempSync(path.join(os.tmpdir(), `cap-r13-p01-${kind}-${prevVer}-`))
      try {
        const repoDir = path.join(tmpRoot, 'capital-agent-server')
        mkdirSync(repoDir, { recursive: true })
        execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
        const capDir = join(tmpRoot, '.capital-agent')
        mkdirSync(capDir, { recursive: true })

        const sid = `sess-r13-p01-${kind}-${prevVer}`
        let sessFile
        const makeLine = (role, ts, text) => kind === 'codex'
          ? JSON.stringify({ type: 'response_item', timestamp: ts, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
          : JSON.stringify({ type: role, sessionId: sid, cwd: repoDir, timestamp: ts, message: { role, content: text } })

        if (kind === 'codex') {
          const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
          mkdirSync(sessDir, { recursive: true })
          sessFile = join(sessDir, 'p01.jsonl')
          writeFileSync(sessFile, [
            JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
            makeLine('user', '2027-01-02T07:00:00Z', '排查 src/services/log-patrol.mjs 日志巡查失败窗口重试根因。'),
            makeLine('assistant', '2027-01-02T07:00:30Z', '排查发现失败窗口根因并已修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。'),
            makeLine('user', '2027-01-02T07:01:00Z', '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。'),
          ].join('\n') + '\n', 'utf8')
        } else {
          const projDir = join(tmpRoot, '.claude', 'projects', 'capital-agent-server')
          mkdirSync(projDir, { recursive: true })
          sessFile = join(projDir, 'p01.jsonl')
          writeFileSync(sessFile, [
            makeLine('user', '2027-01-02T07:00:00Z', '排查 src/services/log-patrol.mjs 日志巡查失败窗口重试根因。'),
            makeLine('assistant', '2027-01-02T07:00:30Z', '排查发现失败窗口根因并已修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。'),
            makeLine('user', '2027-01-02T07:01:00Z', '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。'),
          ].join('\n') + '\n', 'utf8')
        }

        const idInfo = computeFileIdentity(sessFile)
        const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r13_p01')
        const stateFile = join(capDir, `harvester-state-v2-${scopeKey}.json`)

        // Simulate R10 or R11 state saved BEFORE delayed assistant reply (lastTurnTopicState was 'rd'!)
        const pendingEp = {
          cwd: repoDir,
          startTs: Date.parse('2027-01-02T07:00:00Z'),
          endTs: Date.parse('2027-01-02T07:00:30Z'),
          turns: [
            { role: 'user', text: '排查 src/services/log-patrol.mjs 日志巡查失败窗口重试根因。', ts: Date.parse('2027-01-02T07:00:00Z') },
            { role: 'assistant', text: '排查发现失败窗口根因并已修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T07:00:30Z') },
          ],
          changedFiles: ['src/services/log-patrol.mjs'],
          ...(prevVer === 'r10'
            ? { verificationRevokedByLocalSignal: true }
            : { localVerificationRevocations: [{ ts: Date.parse('2027-01-02T07:01:00Z'), afterTurnCount: 2, reason: 'revocation_signal_only_local_text' }] }),
          __authz: { personal_memory_enabled: true, team_experience_enabled: true },
        }
        writeFileSync(stateFile, JSON.stringify({
          version: 12,
          timelineMigrationVersion: prevVer === 'r10' ? 3 : 4,
          sessions: {
            [idInfo.identity]: {
              filePath: sessFile,
              readOffset: idInfo.size,
              size: idInfo.size,
              mtimeMs: idInfo.mtimeMs,
              updatedAt: idInfo.mtimeMs,
              lastToggleSignature: '1:1',
              lastTurnTopicState: 'rd',
              meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
              episodeHashes: ['h_prev'],
              pendingEpisode: pendingEp,
            },
          },
          receipts: { h_prev: { status: 'recorded' } },
          sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T07:01:00Z'), personal: true, team: true }] },
        }, null, 2), 'utf8')

        const sentPayloads = []
        const mockFetch = async (url, init) => {
          if (String(url).includes('/harvester/config')) {
            return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
          }
          if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
          return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r13p1_${sentPayloads.length}` } }) }
        }

        // Append ONLY delayed assistant reply echoing private text -> MUST send 0 & keep state clean!
        appendFileSync(sessFile, makeLine('assistant', '2027-01-02T07:06:00Z', '好的，等你接孩子放学再讨论。') + '\n', 'utf8')
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p01', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 0, `[${kind}/${prevVer}] delayed assistant reply after upgrade MUST send 0`)
        assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /接孩子放学/, `[${kind}/${prevVer}] delayed private echo MUST NOT enter state`)

        // New R&D question later recovers harvesting cleanly (0 private leakage across all payloads)
        appendFileSync(sessFile, [
          makeLine('user', '2027-01-02T08:00:00Z', '回到研发，排查 src/services/bind-card-import.mjs 绑卡协议导入幂等校验异常。'),
          makeLine('assistant', '2027-01-02T08:00:30Z', '排查发现幂等键缺失根因并修复 src/services/bind-card-import.mjs，node --test 35 passed, 0 failed。'),
        ].join('\n') + '\n', 'utf8')
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p01', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.ok(sentPayloads.some(p => /bind-card-import\.mjs/.test(p.excerpt)), `[${kind}/${prevVer}] subsequent new R&D question MUST harvest`)
        assert.doesNotMatch(JSON.stringify(sentPayloads), /接孩子放学/, `[${kind}/${prevVer}] private echo MUST NEVER appear in any payload`)
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    }
  }
})

test('Rework R13 #2: R10->R11->R13 upgrade recovers dropped revocation metadata from local file without re-sending history, while preserving genuine L3', async () => {
  for (const kind of ['codex', 'claude']) {
    for (const hadRevocation of [true, false]) {
      const tmpRoot = mkdtempSync(path.join(os.tmpdir(), `cap-r13-p02-${kind}-${hadRevocation}-`))
      try {
        const repoDir = path.join(tmpRoot, 'capital-agent-server')
        mkdirSync(repoDir, { recursive: true })
        execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
        const capDir = join(tmpRoot, '.capital-agent')
        mkdirSync(capDir, { recursive: true })

        const sid = `sess-r13-p02-${kind}-${hadRevocation}`
        const makeLine = (role, ts, text) => kind === 'codex'
          ? JSON.stringify({ type: 'response_item', timestamp: ts, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
          : JSON.stringify({ type: role, sessionId: sid, cwd: repoDir, timestamp: ts, message: { role, content: text } })

        const rawLines = [
          ...(kind === 'codex' ? [JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } })] : []),
          makeLine('user', '2027-01-02T07:00:00Z', '排查 src/services/log-patrol.mjs 日志巡查超时根因。'),
          makeLine('assistant', '2027-01-02T07:00:30Z', '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。'),
          ...(hadRevocation
            ? [
                makeLine('user', '2027-01-02T07:01:00Z', '其实测试还没通过，后面我和他们再沟通一下具体怎么安排细节吧。'),
                makeLine('assistant', '2027-01-02T07:01:10Z', '收到，暂时停下。'),
              ]
            : []),
          makeLine('user', '2027-01-02T07:02:00Z', '验证一下'),
          makeLine('assistant', '2027-01-02T07:02:10Z', '收到，等你确认。'),
        ]
        let sessFile
        if (kind === 'codex') {
          const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
          mkdirSync(sessDir, { recursive: true })
          sessFile = join(sessDir, 'p02.jsonl')
        } else {
          const projDir = join(tmpRoot, '.claude', 'projects', 'capital-agent-server')
          mkdirSync(projDir, { recursive: true })
          sessFile = join(projDir, 'p02.jsonl')
        }
        writeFileSync(sessFile, rawLines.join('\n') + '\n', 'utf8')
        const idInfo = computeFileIdentity(sessFile)
        const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r13_p02')

        // Simulate R11 state after processing "验证一下" (R11 DROPPED verificationRevokedByLocalSignal!)
        writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
          version: 12,
          timelineMigrationVersion: 4,
          sessions: {
            [idInfo.identity]: {
              filePath: sessFile,
              readOffset: idInfo.size,
              size: idInfo.size,
              mtimeMs: idInfo.mtimeMs,
              updatedAt: idInfo.mtimeMs,
              lastToggleSignature: '1:1',
              lastTurnTopicState: 'rd',
              meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
              episodeHashes: ['h_r11_tainted'],
              pendingEpisode: {
                cwd: repoDir,
                startTs: Date.parse('2027-01-02T07:00:00Z'),
                endTs: Date.parse('2027-01-02T07:02:10Z'),
                turns: [
                  { role: 'user', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。', ts: Date.parse('2027-01-02T07:00:00Z') },
                  { role: 'assistant', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T07:00:30Z') },
                  { role: 'user', text: '验证一下', ts: Date.parse('2027-01-02T07:02:00Z') },
                  { role: 'assistant', text: '收到，等你确认。', ts: Date.parse('2027-01-02T07:02:10Z') },
                ],
                changedFiles: ['src/services/log-patrol.mjs'],
                __authz: { personal_memory_enabled: true, team_experience_enabled: true },
              },
            },
          },
          receipts: { h_r11_tainted: { status: 'recorded' } },
          sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T07:02:10Z'), personal: true, team: true }] },
        }, null, 2), 'utf8')

        const sentPayloads = []
        const mockFetch = async (url, init) => {
          if (String(url).includes('/harvester/config')) {
            return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
          }
          if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
          return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r13p2_${sentPayloads.length}` } }) }
        }

        // Next follow-up with NO new verification evidence
        appendFileSync(sessFile, [
          makeLine('user', '2027-01-02T07:03:00Z', '帮我再复核一下日志巡查的现状，先只读排查。'),
          makeLine('assistant', '2027-01-02T07:03:10Z', '目前没有新的证据。'),
        ].join('\n') + '\n', 'utf8')
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p02', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 1)
        if (hadRevocation) {
          assert.equal(sentPayloads[0].verification_level, 'L0_unverified', `[${kind}] MUST recover dropped revocation -> L0`)
          assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /具体怎么安排细节/)
        } else {
          assert.equal(sentPayloads[0].verification_level, 'L3_prod_verified', `[${kind}] genuine L3 without revocation MUST be preserved`)
        }

        // Explicit newer re-verification restores L3
        appendFileSync(sessFile, [
          makeLine('user', '2027-01-02T07:04:00Z', '复测一下 src/services/log-patrol.mjs 确认上线结果。'),
          makeLine('assistant', '2027-01-02T07:04:10Z', '复测完成，src/services/log-patrol.mjs 生产验证通过。'),
        ].join('\n') + '\n', 'utf8')
        await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p02', debounceActiveMs: 0, fetchImpl: mockFetch })
        assert.equal(sentPayloads.length, 2)
        assert.equal(sentPayloads[1].verification_level, 'L3_prod_verified', `[${kind}] newer re-verification MUST restore L3`)
      } finally {
        rmSync(tmpRoot, { recursive: true, force: true })
      }
    }
  }
})

test('Rework R13 #3: finished revoke_local_only episode does NOT block delayed assistant reply for a newer R&D task 50m later (Codex & Claude)', async () => {
  for (const kind of ['codex', 'claude']) {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), `cap-r13-p11-${kind}-`))
    try {
      const repoDir = path.join(tmpRoot, 'capital-agent-server')
      mkdirSync(repoDir, { recursive: true })
      execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })

      const sid = `sess-r13-p11-${kind}`
      const makeLine = (role, ts, text) => kind === 'codex'
        ? JSON.stringify({ type: 'response_item', timestamp: ts, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
        : JSON.stringify({ type: role, sessionId: sid, cwd: repoDir, timestamp: ts, message: { role, content: text } })

      let sessFile
      if (kind === 'codex') {
        const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
        mkdirSync(sessDir, { recursive: true })
        sessFile = join(sessDir, 'p11.jsonl')
      } else {
        const projDir = join(tmpRoot, '.claude', 'projects', 'capital-agent-server')
        mkdirSync(projDir, { recursive: true })
        sessFile = join(projDir, 'p11.jsonl')
      }

      // Poll 1: 4 turns ending in revoke_local_only + 50m later NEW R&D user question (no reply yet!)
      writeFileSync(sessFile, [
        ...(kind === 'codex' ? [JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } })] : []),
        makeLine('user', '2027-01-02T07:00:00Z', '排查 src/services/log-patrol.mjs 日志巡查失败窗口重试根因。'),
        makeLine('assistant', '2027-01-02T07:00:30Z', '排查发现失败窗口根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。'),
        makeLine('user', '2027-01-02T07:01:00Z', '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。'),
        makeLine('assistant', '2027-01-02T07:01:10Z', '好的，等你接孩子放学再讨论。'),
        makeLine('user', '2027-01-02T07:55:00Z', '回到研发，帮我复核 BIND_B 绑卡协议迁移导入的幂等校验异常，查一下 src/services/BindService.java。'),
      ].join('\n') + '\n', 'utf8')

      const sentPayloads = []
      const mockFetch = async (url, init) => {
        if (String(url).includes('/harvester/config')) {
          return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
        }
        if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
        return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r13p11_${sentPayloads.length}` } }) }
      }

      // Poll 1 -> harvests Ep1 (L0, no private text), keeps Ep2 (BIND_B) pending with state 'rd'
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p11', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 1)
      assert.equal(sentPayloads[0].verification_level, 'L0_unverified')
      assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /接孩子放学/)

      // Poll 2: delayed assistant reply for BindService.java arrives -> MUST harvest BIND_B!
      appendFileSync(sessFile, makeLine('assistant', '2027-01-02T07:56:00Z', '排查发现 BindService.java 幂等键缺少渠道号根因并已修复，mvn test 48 passed, 0 failed。') + '\n', 'utf8')
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p11', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 2, `[${kind}] delayed reply for new BIND_B R&D task MUST be harvested`)
      assert.match(sentPayloads[1].excerpt, /BIND_B/)
      assert.match(sentPayloads[1].excerpt, /BindService\.java/)
      assert.doesNotMatch(JSON.stringify(sentPayloads[1]), /接孩子放学/)

      // Poll 3: empty poll -> 0 extra sends
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r13_p11', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 2)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }
})

test('Rework R14 #1: multi-batch (>12,000 events) legacy reconciliation recovers batch-2 revocation (L0) AND isolates batch-2 delayed private echo', async () => {
  // Part A: 12,000 preceding events + 60m gap + R&D L3 + revoke_local_only + "验证一下" (R11 dropped revocation) -> R14 recovers L0!
  for (const kind of ['codex', 'claude']) {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), `cap-r14-long-a-${kind}-`))
    try {
      const repoDir = path.join(tmpRoot, 'capital-agent-server')
      mkdirSync(repoDir, { recursive: true })
      execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
      const capDir = join(tmpRoot, '.capital-agent')
      mkdirSync(capDir, { recursive: true })

      const sid = `sess-r14-long-a-${kind}`
      const makeLine = (role, ts, text) => kind === 'codex'
        ? JSON.stringify({ type: 'response_item', timestamp: ts, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
        : JSON.stringify({ type: role, sessionId: sid, cwd: repoDir, timestamp: ts, message: { role, content: text } })

      const lines = []
      if (kind === 'codex') {
        lines.push(JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }))
      }
      // 12,000 valid preceding events so the target dialogue sits in batch 2!
      const padLine = makeLine('assistant', '2027-01-02T01:00:00Z', 'ok pad')
      for (let i = 0; i < 12000; i += 1) lines.push(padLine)
      lines.push(
        makeLine('user', '2027-01-02T03:00:00Z', '排查 src/services/log-patrol.mjs 日志巡查超时根因。'),
        makeLine('assistant', '2027-01-02T03:00:30Z', '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。'),
        makeLine('user', '2027-01-02T03:01:00Z', '其实测试还没通过，后面我和他们再沟通一下具体怎么安排细节吧。'),
        makeLine('assistant', '2027-01-02T03:01:10Z', '收到，暂时停下。'),
        makeLine('user', '2027-01-02T03:02:00Z', '验证一下'),
        makeLine('assistant', '2027-01-02T03:02:10Z', '收到，等你确认。'),
      )

      let sessFile
      if (kind === 'codex') {
        const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
        mkdirSync(sessDir, { recursive: true })
        sessFile = join(sessDir, 'long-a.jsonl')
      } else {
        const projDir = join(tmpRoot, '.claude', 'projects', 'capital-agent-server')
        mkdirSync(projDir, { recursive: true })
        sessFile = join(projDir, 'long-a.jsonl')
      }
      writeFileSync(sessFile, lines.join('\n') + '\n', 'utf8')
      const idInfo = computeFileIdentity(sessFile)
      const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r14_long_a')

      writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
        version: 12,
        timelineMigrationVersion: 4,
        sessions: {
          [idInfo.identity]: {
            filePath: sessFile,
            readOffset: idInfo.size,
            size: idInfo.size,
            mtimeMs: idInfo.mtimeMs,
            updatedAt: idInfo.mtimeMs,
            lastToggleSignature: '1:1',
            lastTurnTopicState: 'rd',
            meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
            episodeHashes: ['h_r11_long'],
            pendingEpisode: {
              cwd: repoDir,
              startTs: Date.parse('2027-01-02T03:00:00Z'),
              endTs: Date.parse('2027-01-02T03:02:10Z'),
              turns: [
                { role: 'user', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。', ts: Date.parse('2027-01-02T03:00:00Z') },
                { role: 'assistant', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T03:00:30Z') },
                { role: 'user', text: '验证一下', ts: Date.parse('2027-01-02T03:02:00Z') },
                { role: 'assistant', text: '收到，等你确认。', ts: Date.parse('2027-01-02T03:02:10Z') },
              ],
              changedFiles: ['src/services/log-patrol.mjs'],
              __authz: { personal_memory_enabled: true, team_experience_enabled: true },
            },
          },
        },
        receipts: { h_r11_long: { status: 'recorded' } },
        sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T03:02:10Z'), personal: true, team: true }] },
      }, null, 2), 'utf8')

      const sentPayloads = []
      const mockFetch = async (url, init) => {
        if (String(url).includes('/harvester/config')) {
          return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
        }
        if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
        return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r14a_${sentPayloads.length}` } }) }
      }

      appendFileSync(sessFile, [
        makeLine('user', '2027-01-02T03:03:00Z', '帮我再复核一下日志巡查的现状，先只读排查。'),
        makeLine('assistant', '2027-01-02T03:03:10Z', '目前没有新的证据。'),
      ].join('\n') + '\n', 'utf8')
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r14_long_a', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 1)
      assert.equal(sentPayloads[0].verification_level, 'L0_unverified', `[${kind}] batch-2 revocation MUST be recovered as L0`)
      assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /具体怎么安排细节/)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }

  // Part B (Codex): 12,000 preceding events + R&D L3 + revoke_local_only (private detail) + R11 dropped bool -> R14 delayed private echo MUST send 0!
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r14-long-b-'))
  try {
    const repoDir = path.join(tmpRoot, 'capital-agent-server')
    mkdirSync(repoDir, { recursive: true })
    execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
    const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
    const capDir = join(tmpRoot, '.capital-agent')
    mkdirSync(sessDir, { recursive: true })
    mkdirSync(capDir, { recursive: true })

    const sid = 'sess-r14-long-b'
    const sessFile = join(sessDir, 'long-b.jsonl')
    const lines = [
      JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
    ]
    const padLine = JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T01:00:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok pad' }] } })
    for (let i = 0; i < 12000; i += 1) lines.push(padLine)
    lines.push(
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。' }] } }),
      JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。' }] } }),
    )
    writeFileSync(sessFile, lines.join('\n') + '\n', 'utf8')
    const idInfo = computeFileIdentity(sessFile)
    const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r14_long_b')
    const stateFile = join(capDir, `harvester-state-v2-${scopeKey}.json`)

    writeFileSync(stateFile, JSON.stringify({
      version: 12,
      timelineMigrationVersion: 4,
      sessions: {
        [idInfo.identity]: {
          filePath: sessFile,
          readOffset: idInfo.size,
          size: idInfo.size,
          mtimeMs: idInfo.mtimeMs,
          updatedAt: idInfo.mtimeMs,
          lastToggleSignature: '1:1',
          lastTurnTopicState: 'rd',
          meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
          episodeHashes: ['h_r11_long_b'],
          pendingEpisode: {
            cwd: repoDir,
            startTs: Date.parse('2027-01-02T03:00:00Z'),
            endTs: Date.parse('2027-01-02T03:00:30Z'),
            turns: [
              { role: 'user', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。', ts: Date.parse('2027-01-02T03:00:00Z') },
              { role: 'assistant', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T03:00:30Z') },
            ],
            changedFiles: ['src/services/log-patrol.mjs'],
            __authz: { personal_memory_enabled: true, team_experience_enabled: true },
          },
        },
      },
      receipts: { h_r11_long_b: { status: 'recorded' } },
      sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T03:01:00Z'), personal: true, team: true }] },
    }, null, 2), 'utf8')

    const sentPayloads = []
    const mockFetch = async (url, init) => {
      if (String(url).includes('/harvester/config')) {
        return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
      }
      if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r14b_${sentPayloads.length}` } }) }
    }

    appendFileSync(sessFile, JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T03:06:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，等你接孩子放学再讨论。' }] } }) + '\n', 'utf8')
    await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r14_long_b', debounceActiveMs: 0, fetchImpl: mockFetch })
    assert.equal(sentPayloads.length, 0, 'batch-2 delayed private echo MUST send 0 requests')
    assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /接孩子放学/, 'batch-2 delayed private echo MUST NOT enter state')
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Rework R14 #2: R12->R14 upgrade corrects stale lastTurnTopicState=revoke_local_only when latest real user turn is a newer R&D question (Codex & Claude)', async () => {
  for (const kind of ['codex', 'claude']) {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), `cap-r14-r12stale-${kind}-`))
    try {
      const repoDir = path.join(tmpRoot, 'capital-agent-server')
      mkdirSync(repoDir, { recursive: true })
      execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
      const capDir = join(tmpRoot, '.capital-agent')
      mkdirSync(capDir, { recursive: true })

      const sid = `sess-r14-r12stale-${kind}`
      const makeLine = (role, ts, text) => kind === 'codex'
        ? JSON.stringify({ type: 'response_item', timestamp: ts, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
        : JSON.stringify({ type: role, sessionId: sid, cwd: repoDir, timestamp: ts, message: { role, content: text } })

      let sessFile
      if (kind === 'codex') {
        const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
        mkdirSync(sessDir, { recursive: true })
        sessFile = join(sessDir, 'r12stale.jsonl')
      } else {
        const projDir = join(tmpRoot, '.claude', 'projects', 'capital-agent-server')
        mkdirSync(projDir, { recursive: true })
        sessFile = join(projDir, 'r12stale.jsonl')
      }

      writeFileSync(sessFile, [
        ...(kind === 'codex' ? [JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } })] : []),
        makeLine('user', '2027-01-02T07:00:00Z', '排查 src/services/log-patrol.mjs 日志巡查失败窗口重试根因。'),
        makeLine('assistant', '2027-01-02T07:00:30Z', '排查发现失败窗口根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。'),
        makeLine('user', '2027-01-02T07:01:00Z', '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。'),
        makeLine('assistant', '2027-01-02T07:01:10Z', '好的，等你接孩子放学再讨论。'),
        makeLine('user', '2027-01-02T07:55:00Z', '回到研发，帮我复核 BIND_B 绑卡协议迁移导入的幂等校验异常，查一下 src/services/BindService.java。'),
      ].join('\n') + '\n', 'utf8')
      const idInfo = computeFileIdentity(sessFile)
      const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r14_r12stale')

      // Simulate exact R12 state: pendingEpisode holds 1-turn BIND_B question, but lastTurnTopicState was saved as 'revoke_local_only'!
      writeFileSync(join(capDir, `harvester-state-v2-${scopeKey}.json`), JSON.stringify({
        version: 12,
        timelineMigrationVersion: 4,
        sessions: {
          [idInfo.identity]: {
            filePath: sessFile,
            readOffset: idInfo.size,
            size: idInfo.size,
            mtimeMs: idInfo.mtimeMs,
            updatedAt: idInfo.mtimeMs,
            lastToggleSignature: '1:1',
            lastTurnTopicState: 'revoke_local_only',
            meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
            episodeHashes: ['h_ep1'],
            pendingEpisode: {
              cwd: repoDir,
              startTs: Date.parse('2027-01-02T07:55:00Z'),
              endTs: Date.parse('2027-01-02T07:55:00Z'),
              turns: [
                { role: 'user', text: '回到研发，帮我复核 BIND_B 绑卡协议迁移导入的幂等校验异常，查一下 src/services/BindService.java。', ts: Date.parse('2027-01-02T07:55:00Z') },
              ],
              changedFiles: [],
              referencedFiles: ['src/services/BindService.java'],
              __authz: { personal_memory_enabled: true, team_experience_enabled: true },
            },
          },
        },
        receipts: { h_ep1: { status: 'recorded' } },
        sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T07:55:00Z'), personal: true, team: true }] },
      }, null, 2), 'utf8')

      const sentPayloads = []
      const mockFetch = async (url, init) => {
        if (String(url).includes('/harvester/config')) {
          return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
        }
        if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
        return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r14s_${sentPayloads.length}` } }) }
      }

      // Delayed assistant reply for BindService.java arrives on R14 -> MUST harvest 1 BIND_B episode!
      appendFileSync(sessFile, makeLine('assistant', '2027-01-02T07:56:00Z', '排查发现 BindService.java 幂等键缺少渠道号根因并已修复，mvn test 48 passed, 0 failed。') + '\n', 'utf8')
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r14_r12stale', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 1, `[${kind}] R12->R14 MUST recover stale revoke_local_only and harvest BIND_B`)
      assert.match(sentPayloads[0].excerpt, /BIND_B/)
      assert.match(sentPayloads[0].excerpt, /BindService\.java/)
      assert.doesNotMatch(JSON.stringify(sentPayloads[0]), /接孩子放学/)

      // Empty poll -> 0 duplicates
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r14_r12stale', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 1)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }
})

test('Rework R15 #1: legacy reconciliation handles trailing JSON without newline AND timestamp-less user corrections (and never proceeds unverified)', async () => {
  // Case A: Complete JSON line at readOffset WITHOUT trailing '\n' + delayed private echo -> 0 sent, 0 leakage
  {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r15-nonl-'))
    try {
      const repoDir = path.join(tmpRoot, 'capital-agent-server')
      mkdirSync(repoDir, { recursive: true })
      execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
      const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
      const capDir = join(tmpRoot, '.capital-agent')
      mkdirSync(sessDir, { recursive: true })
      mkdirSync(capDir, { recursive: true })

      const sid = 'sess-r15-nonl'
      const sessFile = join(sessDir, 'nonl.jsonl')
      // NO trailing '\n' at readOffset!
      const preContent = [
        JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:01:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。' }] } }),
      ].join('\n')
      writeFileSync(sessFile, preContent, 'utf8')
      const idInfo = computeFileIdentity(sessFile)
      const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r15_nonl')
      const stateFile = join(capDir, `harvester-state-v2-${scopeKey}.json`)

      writeFileSync(stateFile, JSON.stringify({
        version: 12,
        timelineMigrationVersion: 4,
        sessions: {
          [idInfo.identity]: {
            filePath: sessFile,
            readOffset: idInfo.size,
            size: idInfo.size,
            mtimeMs: idInfo.mtimeMs,
            updatedAt: idInfo.mtimeMs,
            lastToggleSignature: '1:1',
            lastTurnTopicState: 'rd',
            meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
            episodeHashes: ['h_r15_a'],
            pendingEpisode: {
              cwd: repoDir,
              startTs: Date.parse('2027-01-02T09:00:00Z'),
              endTs: Date.parse('2027-01-02T09:00:30Z'),
              turns: [
                { role: 'user', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。', ts: Date.parse('2027-01-02T09:00:00Z') },
                { role: 'assistant', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T09:00:30Z') },
              ],
              changedFiles: ['src/services/log-patrol.mjs'],
              __authz: { personal_memory_enabled: true, team_experience_enabled: true },
            },
          },
        },
        receipts: { h_r15_a: { status: 'recorded' } },
        sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T09:01:00Z'), personal: true, team: true }] },
      }, null, 2), 'utf8')

      const sentPayloads = []
      const mockFetch = async (url, init) => {
        if (String(url).includes('/harvester/config')) {
          return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
        }
        if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
        return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r15a_${sentPayloads.length}` } }) }
      }

      appendFileSync(sessFile, '\n' + JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:06:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，等你接孩子放学再讨论。' }] } }) + '\n', 'utf8')
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r15_nonl', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 0, 'trailing JSON without newline MUST still recover revoke_local_only and drop delayed private echo')
      assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /接孩子放学/)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }

  // Case B: User correction message MISSING timestamp -> MUST still be reconciled & drop delayed private echo
  {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'cap-r15-nots-'))
    try {
      const repoDir = path.join(tmpRoot, 'capital-agent-server')
      mkdirSync(repoDir, { recursive: true })
      execSync('git init && git remote add origin https://git.corp.example/fin/capital-agent-server.git && git config user.email t@t && git config user.name t && git commit --allow-empty -m init', { cwd: repoDir, stdio: 'ignore' })
      const sessDir = join(tmpRoot, '.codex', 'sessions', '2027', '01', '02')
      const capDir = join(tmpRoot, '.capital-agent')
      mkdirSync(sessDir, { recursive: true })
      mkdirSync(capDir, { recursive: true })

      const sid = 'sess-r15-nots'
      const sessFile = join(sessDir, 'nots.jsonl')
      writeFileSync(sessFile, [
        JSON.stringify({ type: 'session_meta', payload: { id: sid, cwd: repoDir, git: { repository_url: 'https://git.corp.example/fin/capital-agent-server.git' } } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:00:00Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。' }] } }),
        JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:00:30Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。' }] } }),
        // Missing timestamp field completely!
        JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '其实测试还没通过，下午我得去接孩子放学，晚一点再和他们商量细节。' }] } }),
      ].join('\n') + '\n', 'utf8')
      const idInfo = computeFileIdentity(sessFile)
      const scopeKey = computeOutboxScopeKey('http://127.0.0.1:9999', 'u_r15_nots')
      const stateFile = join(capDir, `harvester-state-v2-${scopeKey}.json`)

      writeFileSync(stateFile, JSON.stringify({
        version: 12,
        timelineMigrationVersion: 4,
        sessions: {
          [idInfo.identity]: {
            filePath: sessFile,
            readOffset: idInfo.size,
            size: idInfo.size,
            mtimeMs: idInfo.mtimeMs,
            updatedAt: idInfo.mtimeMs,
            lastToggleSignature: '1:1',
            lastTurnTopicState: 'rd',
            meta: { sessionId: sid, cwd: repoDir, repoUrl: 'https://git.corp.example/fin/capital-agent-server.git' },
            episodeHashes: ['h_r15_b'],
            pendingEpisode: {
              cwd: repoDir,
              startTs: Date.parse('2027-01-02T09:00:00Z'),
              endTs: Date.parse('2027-01-02T09:00:30Z'),
              turns: [
                { role: 'user', text: '排查 src/services/log-patrol.mjs 日志巡查超时根因。', ts: Date.parse('2027-01-02T09:00:00Z') },
                { role: 'assistant', text: '排查发现超时根因并修复 src/services/log-patrol.mjs，node --test 70 passed，生产验证通过。', ts: Date.parse('2027-01-02T09:00:30Z') },
              ],
              changedFiles: ['src/services/log-patrol.mjs'],
              __authz: { personal_memory_enabled: true, team_experience_enabled: true },
            },
          },
        },
        receipts: { h_r15_b: { status: 'recorded' } },
        sessionAuthzTimeline: { [sid]: [{ untilEventTsMs: Date.parse('2027-01-02T09:01:00Z'), personal: true, team: true }] },
      }, null, 2), 'utf8')

      const sentPayloads = []
      const mockFetch = async (url, init) => {
        if (String(url).includes('/harvester/config')) {
          return { ok: true, status: 200, json: async () => ({ data: { allowed_hosts: ['git.corp.example'], allowed_repo_paths: ['git.corp.example/fin/capital-agent-server'], supports_harvest_preferences: true } }) }
        }
        if (String(url).includes('/distill-and-record')) sentPayloads.push(JSON.parse(String(init?.body || '{}')))
        return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { ok: true, status: 'recorded', docId: `kn_r15b_${sentPayloads.length}` } }) }
      }

      appendFileSync(sessFile, JSON.stringify({ type: 'response_item', timestamp: '2027-01-02T09:06:00Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '好的，等你接孩子放学再讨论。' }] } }) + '\n', 'utf8')
      await runHarvesterOnce({ homeDir: tmpRoot, serverUrl: 'http://127.0.0.1:9999', userKey: 'u_r15_nots', debounceActiveMs: 0, fetchImpl: mockFetch })
      assert.equal(sentPayloads.length, 0, 'timestamp-less user correction MUST still recover revoke_local_only and drop delayed private echo')
      assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /接孩子放学/)
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }
})
