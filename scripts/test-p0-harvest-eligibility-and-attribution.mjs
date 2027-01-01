import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import {
  appendOutboxEpisode,
  computeOutboxScopeKey,
  resolveEpisodeRepositories,
  scoreAndFormatEpisode,
  segmentEpisodeByTopic,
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
