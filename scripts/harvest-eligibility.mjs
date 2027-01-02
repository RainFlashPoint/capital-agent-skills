/**
 * Enterprise R&D Harvest Eligibility & Positive-Association Topic Segmentation (P0-1 / P0-2)
 *
 * Strictly separates:
 *   1. Raw-content enterprise R&D eligibility (evaluated BEFORE template formatting & value scoring)
 *   2. Positive-association topic-switch segmentation (unrelated topics NEVER merge into R&D clusters,
 *      without relying on an endless private-topic keyword blacklist)
 *   3. Outbox pre-send / retry eligibility re-verification (hard-blocks inseparable mixed legacy items)
 *
 * Zero LLM calls, zero client API keys, zero private-text retention on rejection.
 */

const INJECTED_BLOCK_RE = /<(?:system|instructions|user_rules|skills|CONTEXT_SUMMARY|SYSTEM_MESSAGE|RULE\[[^\]]*\])[^>]*>[\s\S]*?<\/(?:system|instructions|user_rules|skills|CONTEXT_SUMMARY|SYSTEM_MESSAGE|RULE)>/gi

const TEMPLATE_LINE_RE = /^\s*(?:\[(?:研发问题元数据|人工纠正与业务规则|问题背景与根因证据|最终方案与验证|被否决\/失败路径)\]|(?:主仓库|实际改动仓库|会话启动仓库|关联仓库|验证等级|关联单号|变更文件|提交说明|研发纠正|业务边界\/红线|AI 确认调整|验证证据(?:\([^)]*\))?)\s*[:：]|https?:\/\/\S+\.git\b)/gim

const BARE_REPO_URL_RE = /https?:\/\/[^\s"'<>]+(?:\.git\b|\/(?:capital-agent|finance|vcc-|xyqb|acs-)[^\s"'<>]*)/gi

// Strong raw engineering operations / artifacts (even with zero git diff)
const RAW_CODE_FILE_RE = /\b[a-zA-Z0-9_./-]+\.(?:java|kt|scala|go|py|ts|tsx|js|mjs|cjs|rs|cpp|c|h|sql|xml|ya?ml|sh|toml|dockerfile|gradle|properties)\b/i
const RAW_STACK_OR_HTTP_RE = /(?:\b(?:NullPointerException|BusinessException|LockedDownException|OperationalError|IntegrityError|TypeError|ValueError|SyntaxError|ReferenceError|TimeoutError|SQLException|RuntimeException|Traceback\s*\(most recent call last\)|HTTP\s*[45]\d{2}|status(?:_code)?\s*[=:]\s*[45]\d{2})\b|\/(?:api|vcc|ops|internal)\/[a-zA-Z0-9_/-]{2,})/i
const RAW_CLI_OR_DB_OP_RE = /(?:\b(?:pytest|mvn\s+\w+|npm\s+(?:test|run)|node\s+--test|git\s+(?:diff|commit|status|log|revert|cherry-pick|worktree)|kubectl\s+\w+|systemctl\s+\w+|docker\s+(?:build|compose|ps|logs)|curl\s+https?:\/\/(?:127\.0\.0\.1|localhost|10\.)|EXPLAIN\s+SELECT|SHOW\s+CREATE\s+TABLE)\b|\b(?:SELECT|UPDATE|INSERT|DELETE)\b[\s\S]{1,120}\bFROM\s+[a-zA-Z0-9_`]+\.[a-zA-Z0-9_`]+|\bpro-zt-[a-z0-9-]+\b|\b(?:acsdb|xyqb_user|vcc_talos|vcc_quota|payment_center|risk_control)\.[a-z0-9_]+\b)/i
const RAW_TASK_OR_JIRA_RE = /\b(?:YFGDZZ-\d+|TASK-[A-Z0-9_-]{3,}|PR\s*#\d+)\b/

// Concrete enterprise system / service / business-domain signals
// Note: avoid overly generic consumer words ("同步", "账户") that match "同步手机账户家庭相册"
const ENTERPRISE_SYSTEM_SIGNAL_RE = /(?:排查|报错|异常|堆栈|根因|修复|上线|发版|回滚|回归|单测|测试通过|接口|回调|校验|幂等|并发|死锁|加锁|状态机|重试|超时|网关|路由|签名|证书|配置|数据同步|主从同步|异步|账号表|资金账户|虚拟账户|开户|数据库|表结构|索引|字段|事务|\b(?:SQL|UPDATE|INSERT|DELETE|SELECT)\b|内存溢出|OOM|限流|熔断|日志巡查|告警|去重|快照|向量|召回|注入|工单|自动关单|对账|销账|入账|代扣|放款|授信|额度恢复|占用额度|备用金|绑卡|解绑|预绑卡|联登|注销|资方|宝付|新网|智度|陕国投|分账|代付|退款|账期|风控|签章|人脸|脱敏|审计|布局|按钮|组件|样式|兼容|前端|页面|表单|构建|打包|Outbox|Harvester|Reconciler|MCP|PostgreSQL|MySQL|Redis|SLS|Jira|GitLab|vcc-talos|vcc-quota|vcc-trade|acs-service|acs-batch|gu-bei|black-hole|xyqb|capital-agent)/i

// Structural non-work / personal / presentation signals (used as an explicit red-flag layer,
// NOT as the sole defense — positive R&D topic association handles unknown personal topics too!)
const NON_RD_PERSONAL_OR_PRESENTATION_RE = /(?:年度述职|述职报告|述职\s*PPT|汇报\s*PPT|PPT\s*(?:页数|模板|排版|大纲|第[一二三四五六七八九十\d]+页)|三页模板|绩效自评|晋升答辩|年终总结|周末(?:行程|旅游|出游|去哪|安排)|旅游(?:攻略|行程|路线)|机票|酒店预订|景点|美食推荐|Blender|Mixamo|骨骼绑定|蒙皮|关键帧|动画制作|渲染农场|视频剪辑|自媒体|小红书|公众号文章|写一篇(?:散文|小说|游记|情书|演讲稿)|菜谱|做饭|健身计划|减肥|相亲|买车|装修|租房|生日(?:贺信|祝福|快乐|礼物)|家庭相册|手机相册|相册同步)/i

// Explicit short contextual follow-ups that legitimately continue an active R&D topic
const SHORT_RD_CONTINUATION_RE = /^(?:继续|好的|可以|行|认可|同意|通过|没问题|上线|合并|发版|再看看|再试试|验证一下|跑一下|改一下|处理一下|修一下|不对[，,。!！\s]*(?:先别改|再看看|换个思路|不是这样|你漏了|重新看)?|先别改|先别动|这个不对|还有问题吗|没有别的问题了)[？?。!！\s]*$/i

export const CONTENT_ELIGIBILITY_VERSION = 2

// Family / personal-life relation guard (no open-ended private-noun keyword list, no "我的" possessive heuristic!)
const FAMILY_OR_HOUSEHOLD_RE = /(?:我(?:妈|爸|姐|妹|弟|哥|老婆|老公|孩子|儿子|女儿)|妈妈的|爸爸的|家里的|家人的)/

// New-topic help-seeking question phrasing (e.g. "...怎么办？", "...什么时候能重新申请？")
const PERSONAL_HELP_QUESTION_RE = /(?:怎么办|怎么弄|怎么搞|怎么约|什么时候能(?:约|重新申请|办|去)|去哪里|怎么重新申请)[？?。!！\s]*$/

// Unambiguous engineering/release subjects paired directly with a negation/failure predicate in the same clause
// (works naturally after discourse fillers like "我的意思是，生产还没验证，先不要发。" or "我的CI没通过，先不要发。")
const UNAMBIGUOUS_ENG_SUBJECT_RE = /(?:生产|单测|单元测试|回归|(?<![A-Za-z0-9_])(?:CI|PR|MR|CR|pipeline)(?![A-Za-z0-9_])|代码评审|流水线|构建|发版|上线|部署|发布|工单|用例|脚本|代码|补丁|接口|服务|后端|前端|数据库|测试环境|预发|灰度)/i
const UNAMBIGUOUS_ENG_REVOCATION_RE = /(?:(?:生产|单测|单元测试|回归|(?<![A-Za-z0-9_])(?:CI|PR|MR|CR|pipeline)(?![A-Za-z0-9_])|代码评审|流水线|构建|发版|上线|部署|发布|工单|用例|脚本|代码|补丁|接口|服务|测试环境|预发|灰度)[^。！？!?\n，,]{0,12}(?:(?:还没|还未|没有|没|未|不)(?:验证|测试|验收|通过|生效|修复|解决|上线|成功|完成|确认)|(?:验证|验收|测试|单测|回归|构建|发布|上线)(?:失败|报错|挂了|不通过|未通过|没通过)|失败|不通过|未通过|没通过)|(?:还没|还未|没有|没|未)(?:验证|验收|通过)(?:生产|测试|单测|回归|CI|用例))/i

// Clause-boundary engineering subjects ("线上", "测试", "验证", "验收", "环境"):
// MUST appear at a clause boundary or after a discourse/temporal modifier — NEVER directly after an arbitrary
// unknown Chinese noun (e.g. "签证线上验证" / "驾照测试" / "护照线上核验" where "线上" is just an adverbial modifier!).
const CLAUSE_BOUNDARY_ENG_SUBJECT_RE = /(?:^|[，,。；;！!？?\s]|(?:你搞错了|搞错了|不对|错了|不是这样|我的意思是|意思是|其实|但是|不过|现在|目前|这边|刚才|刚刚|这个|那个|本次|这次|当前|还是|依然|仍然|确实|真的)[，,。!！:：\s]*)(?:线上|测试|验证|验收|环境)(?=[^。！？!?\n，,]{0,12}(?:(?:还没|还未|没有|没|未|不)(?:验证|测试|验收|通过|生效|修复|解决|上线|成功|完成|确认)|(?:验证|验收|测试|单测|回归|构建|发布|上线)(?:失败|报错|挂了|不通过|未通过|没通过)|失败|不通过|未通过|没通过))/i

// Split unambiguously engineering stop actions from generic hold phrases ("先别发" / "先不要发"):
// Generic hold phrases in a longer sentence MUST be paired with an engineering subject/signal/anchor,
// so "婚礼请柬先别发，日期还没定。" is NEVER misread as a release hold while "先别发" and "上线包先别发，测试还没验收。" work!
const EXPLICIT_ENG_STOP_ACTION_RE = /(?:别上线|暂停上线|回滚|不要关单|误关|漏查|先别合|不能直接(?:上线|发版|合入|关闭|关单))/i
const GENERIC_STOP_HOLD_RE = /(?:先不要发|先别发|不要发|别发)/i

export const PURE_SHORT_NEGATION_RE = /^(?:(?:你搞错了|搞错了|不对|错了|我的意思是)[，,。\s]*)?(?:(?:验证|验收|测试|单测|回归|生产|线上)?(?:没通过|未通过|没有通过|没过|失败了?|还没验证|未验证|还没验收|未验收)|(?:先)?(?:别发|不要发|先不要发|别改|先别改|先别动|暂停|回滚|再看看|重新查|换个思路))(?:[，,。\s]*(?:先)?(?:别发|不要发|先不要发|别改|先别改|再看看))?[，,。!！\s]*$/i

/**
 * Separates two decisions cleanly (without relying on "我的" or private-noun blacklists):
 *   1. revokeVerification: should an earlier R&D verified_outcome (L1/L2/L3) be downgraded to L0_unverified?
 *   2. allowRawTextUpload: is this turn proven to be R&D text safe to upload into excerpt/humanCorrections?
 */
export function assessVerificationRevocation(text, activeRdAnchors = null) {
  const s = stripInjectedAndTemplateNoise(text)
  if (!s) return { revokeVerification: false, allowRawTextUpload: false, reason: 'empty' }
  if (NON_RD_PERSONAL_OR_PRESENTATION_RE.test(s) || FAMILY_OR_HOUSEHOLD_RE.test(s)) {
    return { revokeVerification: false, allowRawTextUpload: false, reason: 'explicit_non_rd' }
  }
  if (PURE_SHORT_NEGATION_RE.test(s)) {
    return { revokeVerification: true, allowRawTextUpload: true, reason: 'pure_short_revocation' }
  }

  const sig = countDistinctEngineeringSignals(s)
  const hasActiveAnchor = Boolean(
    activeRdAnchors
    && activeRdAnchors.size > 0
    && [...extractAnchorTokens(s)].some(tok => tok !== '__active_rd__' && activeRdAnchors.has(tok)),
  )

  const hasUnambiguousEngSubject = UNAMBIGUOUS_ENG_SUBJECT_RE.test(s)
  const hasUnambiguousEngRevocation = UNAMBIGUOUS_ENG_REVOCATION_RE.test(s)
  const hasClauseBoundaryEngSubject = CLAUSE_BOUNDARY_ENG_SUBJECT_RE.test(s)
  const hasExplicitEngStop = EXPLICIT_ENG_STOP_ACTION_RE.test(s)
  const hasGenericHold = GENERIC_STOP_HOLD_RE.test(s)
  const hasStopAction = hasExplicitEngStop || hasGenericHold

  // A new-topic help-seeking question ("...怎么办？" / "...什么时候能重新申请？") with ZERO concrete
  // R&D artifacts, ZERO unambiguous engineering subject, and ZERO active R&D anchor is NEVER a revocation!
  if (PERSONAL_HELP_QUESTION_RE.test(s) && !hasUnambiguousEngSubject && !hasExplicitEngStop && sig.strongOps === 0 && sig.systemHits === 0 && !hasActiveAnchor) {
    return { revokeVerification: false, allowRawTextUpload: false, reason: 'unrelated_help_question' }
  }

  // Case A: Explicit unambiguous engineering subject paired with negation/failure (or stop/hold action)
  if (hasUnambiguousEngRevocation || (hasUnambiguousEngSubject && hasStopAction)) {
    return { revokeVerification: true, allowRawTextUpload: true, reason: 'unambiguous_eng_revocation' }
  }

  // Case B: Clause-boundary engineering environment/verification subject + negation (e.g. "线上还没验证，先不要发。")
  if (hasClauseBoundaryEngSubject) {
    // Allow raw text upload when accompanied by stop-action / concrete R&D signal / active anchor or concise phrasing;
    // otherwise revoke verification via structured signal while keeping uncertain prose local!
    const provenRdUpload = hasStopAction || sig.strongOps >= 1 || sig.systemHits >= 1 || hasActiveAnchor || s.length <= 24
    return {
      revokeVerification: true,
      allowRawTextUpload: provenRdUpload,
      reason: provenRdUpload ? 'clause_boundary_eng_revocation' : 'uncertain_revocation_local_text_only',
    }
  }

  // Case C: Unambiguously engineering stop action (e.g. "别上线", "回滚", "不要关单")
  // Generic "先别发" in a multi-word sentence with an unknown subject (e.g. "婚礼请柬先别发，日期还没定。")
  // requires positive R&D signals or active task anchor overlap!
  if (hasExplicitEngStop && !PERSONAL_HELP_QUESTION_RE.test(s)) {
    return { revokeVerification: true, allowRawTextUpload: true, reason: 'release_stop_action' }
  }
  if (hasGenericHold && !PERSONAL_HELP_QUESTION_RE.test(s) && (sig.strongOps >= 1 || sig.systemHits >= 1 || hasActiveAnchor)) {
    return { revokeVerification: true, allowRawTextUpload: true, reason: 'anchored_stop_hold_action' }
  }

  return { revokeVerification: false, allowRawTextUpload: false, reason: 'no_eng_revocation' }
}

// Shared single-source-of-truth engineering verification revocation check (used by BOTH
// topic segmentation AND scoreAndFormatEpisode so revocation & upload eligibility never drift!)
export function isEngineeringVerificationRevocation(text, activeRdAnchors = null) {
  return assessVerificationRevocation(text, activeRdAnchors).revokeVerification
}

// Generic correction opener ("你搞错了...", "不对...") — NEVER attaches by short length alone!
// Remainder after stripping the opener MUST either be a pure stop-command OR carry positive R&D signals / anchors!
const GENERIC_CORRECTION_OPENER_RE = /^(?:你搞错了|搞错了|不对|错了|不是这样)[，,。!！:：\s]*/i

function isRdLinkedCorrection(cleanText, activeRdAnchors = null) {
  const s = String(cleanText || '').trim()
  if (!s) return false
  const rev = assessVerificationRevocation(s, activeRdAnchors)
  if (rev.revokeVerification && rev.allowRawTextUpload) return true
  if (NON_RD_PERSONAL_OR_PRESENTATION_RE.test(s) || FAMILY_OR_HOUSEHOLD_RE.test(s)) return false
  if (!GENERIC_CORRECTION_OPENER_RE.test(s)) return false
  const remainder = s.replace(GENERIC_CORRECTION_OPENER_RE, '').trim()
  if (!remainder || PURE_SHORT_NEGATION_RE.test(remainder)) return true
  const remSig = countDistinctEngineeringSignals(remainder)
  if (remSig.strongOps >= 1 || remSig.systemHits >= 1) return true
  if (activeRdAnchors && activeRdAnchors.size > 0) {
    for (const tok of extractAnchorTokens(remainder)) {
      if (tok !== '__active_rd__' && activeRdAnchors.has(tok)) return true
    }
  }
  return false
}

// New-topic pivot markers ("另外帮我...", "顺便帮我...", "再帮我写...")
const TOPIC_PIVOT_RE = /(?:^|[，,。；;!\s])(?:另外|顺便|换个话题|对了|还有一件事|(?:同时|再)?帮我(?:给|写一封|写份|写篇|写个|写|安排|规划|推荐))/

// Split a single message on an explicit topic pivot to detect inseparable R&D + non-R&D mixing
function hasInseparableMixedPivot(cleanText) {
  const s = String(cleanText || '').trim()
  if (s.length < 20) return false
  const m = s.match(/(?:[，,。；;\n\s])(?:另外|顺便|换个话题|对了|还有一件事|(?:同时|再)?帮我(?:给|写一封|写份|写篇|写个|写|安排|规划|推荐))/)
  if (!m || m.index === undefined || m.index < 6) return false
  const before = s.slice(0, m.index).trim()
  const after = s.slice(m.index).trim()
  if (after.length < 10) return false
  const beforeSig = countDistinctEngineeringSignals(before)
  const afterSig = countDistinctEngineeringSignals(after)
  const beforeHasRd = beforeSig.strongOps >= 1 || beforeSig.systemHits >= 1
  const afterHasZeroRd = afterSig.strongOps === 0 && afterSig.systemHits === 0
  return beforeHasRd && afterHasZeroRd
}

const GENERIC_TECH_ONLY_RE = /\b(?:GitHub|API|AI|ChatGPT|LLM|GPT|Python|JSON|HTTP|URL|App|PPT)\b/i

export function stripInjectedAndTemplateNoise(text) {
  let s = String(text || '')
  s = s.replace(INJECTED_BLOCK_RE, ' ')
  s = s.replace(TEMPLATE_LINE_RE, ' ')
  s = s.replace(BARE_REPO_URL_RE, ' ')
  return s.replace(/\s+/g, ' ').trim()
}

function extractAnchorTokens(cleanText) {
  const tokens = new Set()
  const lower = String(cleanText || '').toLowerCase()
  for (const m of lower.matchAll(/\b[a-z][a-z0-9_.-]{3,40}\b/g)) {
    const t = m[0]
    if (!['this', 'that', 'with', 'from', 'have', 'will', 'just', 'like', 'some', 'make', 'more'].includes(t)) {
      tokens.add(t)
    }
  }
  return tokens
}

function countDistinctEngineeringSignals(cleanText) {
  if (!cleanText) return { strongOps: 0, systemHits: 0, hasTask: false, hasCodeFile: false, hasStackOrHttp: false, hasCliOrDb: false }
  const hasTask = RAW_TASK_OR_JIRA_RE.test(cleanText)
  const hasCodeFile = RAW_CODE_FILE_RE.test(cleanText)
  const hasStackOrHttp = RAW_STACK_OR_HTTP_RE.test(cleanText)
  const hasCliOrDb = RAW_CLI_OR_DB_OP_RE.test(cleanText)
  const strongOps = [hasTask, hasCodeFile, hasStackOrHttp, hasCliOrDb].filter(Boolean).length

  const sysMatches = new Set(
    (cleanText.match(new RegExp(ENTERPRISE_SYSTEM_SIGNAL_RE.source, 'gi')) || [])
      .map(m => m.toLowerCase()),
  )
  return {
    strongOps,
    systemHits: sysMatches.size,
    hasTask,
    hasCodeFile,
    hasStackOrHttp,
    hasCliOrDb,
  }
}

/**
 * Positive-association exchange classifier:
 * - 'rd': concrete enterprise R&D signals present
 * - 'continuation': short contextual follow-up ("继续", "不对", "改一下", or shares active R&D anchor tokens)
 * - 'non_rd': explicit non-work/personal/presentation OR unrelated substantive new topic lacking positive R&D link
 * - 'mixed_inseparable': single exchange inseparably mixes personal/presentation and concrete R&D
 */
function classifyExchange(userRaw, assistantRaw, activeRdAnchors = null) {
  const cleanUser = stripInjectedAndTemplateNoise(userRaw)
  const cleanAssist = stripInjectedAndTemplateNoise(assistantRaw)
  const combined = `${cleanUser}\n${cleanAssist}`.trim()

  const userSig = countDistinctEngineeringSignals(cleanUser)
  const combSig = countDistinctEngineeringSignals(combined)
  const userPersonal = NON_RD_PERSONAL_OR_PRESENTATION_RE.test(cleanUser)
  const combPersonal = NON_RD_PERSONAL_OR_PRESENTATION_RE.test(combined)

  const hasConcreteRd = (
    userSig.strongOps >= 1
    || (userSig.systemHits >= 2 && combSig.systemHits >= 2)
    || (userSig.systemHits >= 1 && combSig.strongOps >= 1)
    || (userSig.systemHits >= 1 && combSig.systemHits >= 2 && cleanUser.length <= 24)
    || (!TOPIC_PIVOT_RE.test(cleanUser) && combSig.strongOps >= 1 && (combSig.systemHits >= 1 || combSig.hasCodeFile))
  )

  if ((userPersonal && hasConcreteRd) || hasInseparableMixedPivot(cleanUser)) {
    return 'mixed_inseparable'
  }
  if (userPersonal || (combPersonal && !hasConcreteRd)) {
    return 'non_rd'
  }
  if (hasConcreteRd) {
    return 'rd'
  }

  // Explicit engineering/release verification negation or R&D-linked correction stays attached to active R&D!
  // If verification is revoked by an uncertain/ambiguous natural-language turn, return 'revoke_local_only' so
  // the structured L0 downgrade is preserved while the raw text stays strictly local!
  if (activeRdAnchors && activeRdAnchors.size > 0 && !TOPIC_PIVOT_RE.test(cleanUser)) {
    const rev = assessVerificationRevocation(cleanUser, activeRdAnchors)
    if (rev.revokeVerification && !rev.allowRawTextUpload) {
      return 'revoke_local_only'
    }
    if (isRdLinkedCorrection(cleanUser, activeRdAnchors)) {
      return 'continuation'
    }
  }
  if (GENERIC_CORRECTION_OPENER_RE.test(cleanUser)) {
    return 'non_rd'
  }

  // Positive-association check: only attach a non-R&D-signaling turn if it is a genuine short
  // contextual continuation of the active R&D topic (NEVER attach an unrelated new request!).
  if (SHORT_RD_CONTINUATION_RE.test(cleanUser)) {
    return 'continuation'
  }
  if (cleanUser.length <= 24 && !TOPIC_PIVOT_RE.test(cleanUser)) {
    // Check if assistant reply performs concrete R&D work (e.g. user said "把超时修一下" / "改一下" and AI edited Java)
    if (combSig.strongOps >= 1 && combSig.systemHits >= 1) {
      return 'rd'
    }
    if (activeRdAnchors && activeRdAnchors.size > 0) {
      const turnTokens = extractAnchorTokens(combined)
      for (const tok of turnTokens) {
        if (activeRdAnchors.has(tok)) return 'continuation'
      }
    }
  }

  // Any other substantive turn with ZERO positive R&D signals and ZERO link to active R&D topic
  // is treated as an unrelated/non-R&D topic and isolated locally (zero topic-keyword blacklist needed!).
  return 'non_rd'
}

/**
 * Split a long episode on clear topic switches (e.g. R&D -> Birthday Letter / Annual Review -> R&D)
 * so unrelated turns are isolated and NEVER inherit R&D repo/file/commitHints/verification evidence.
 */
export function segmentEpisodeByTopic(ep) {
  const turns = Array.isArray(ep?.turns) ? ep.turns : []
  if (turns.length === 0) {
    return { segments: [], droppedSegments: [], lastExchangeLabel: 'unknown' }
  }
  if (turns.length === 1) {
    const t = turns[0]
    const label = t.role === 'user'
      ? classifyExchange(t.text || '', '', null)
      : classifyExchange('', t.text || '', null)
    if (label === 'non_rd' || label === 'mixed_inseparable') {
      return {
        segments: [],
        droppedSegments: [{ reason: label === 'mixed_inseparable' ? 'mixed_inseparable_local_only' : 'non_rd_or_unrelated_topic', turnCount: 1 }],
        lastExchangeLabel: label,
      }
    }
    return { segments: [ep], droppedSegments: [], lastExchangeLabel: label }
  }

  const exchanges = []
  let activeAnchors = new Set()
  let i = 0
  while (i < turns.length) {
    const startIdx = i
    const group = [turns[i]]
    i += 1
    while (i < turns.length && turns[i].role !== 'user') {
      group.push(turns[i])
      i += 1
    }
    const uText = group.filter(t => t.role === 'user').map(t => t.text || '').join('\n')
    const aText = group.filter(t => t.role !== 'user').map(t => t.text || '').join('\n')
    const label = classifyExchange(uText, aText, activeAnchors)
    if (label === 'rd') {
      // Ensure activeAnchors is non-empty whenever an R&D exchange is active (even for Chinese-only R&D turns!)
      activeAnchors.add('__active_rd__')
      for (const tok of extractAnchorTokens(stripInjectedAndTemplateNoise(`${uText}\n${aText}`))) {
        activeAnchors.add(tok)
      }
    } else if (label === 'non_rd' || label === 'mixed_inseparable') {
      activeAnchors = new Set()
    }
    exchanges.push({ startIdx, turns: group, label })
  }

  const existingRevocations = Array.isArray(ep?.localVerificationRevocations) && ep.localVerificationRevocations.length > 0
    ? ep.localVerificationRevocations
        .filter(r => r && typeof r === 'object')
        .map(r => ({
          ts: Number(r.ts || 0),
          afterTurnCount: Number(r.afterTurnCount || 0),
          reason: String(r.reason || 'revocation_signal_only_local_text'),
        }))
    : (ep?.verificationRevokedByLocalSignal === true
        ? [{
            ts: Number(ep.endTs || turns[turns.length - 1]?.ts || 0),
            afterTurnCount: turns.length,
            reason: 'migrated_legacy_bool_revocation',
          }]
        : [])

  const lastExchangeLabel = exchanges.length > 0 ? exchanges[exchanges.length - 1].label : 'unknown'
  const hasAnyNonRd = exchanges.some(ex => ex.label === 'non_rd' || ex.label === 'mixed_inseparable' || ex.label === 'revoke_local_only')
  if (!hasAnyNonRd) {
    return {
      segments: [existingRevocations.length > 0 ? { ...ep, localVerificationRevocations: existingRevocations } : ep],
      droppedSegments: [],
      lastExchangeLabel,
    }
  }

  const segments = []
  const droppedSegments = []
  let currentRdExchanges = []
  let currentSegmentRevocations = []

  const flushRdSegment = () => {
    if (currentRdExchanges.length === 0) {
      currentSegmentRevocations = []
      return
    }
    const segTurns = currentRdExchanges.flatMap(ex => ex.turns)
    const segTextLower = segTurns.map(t => String(t.text || '')).join('\n').toLowerCase()
    const segStartIdx = currentRdExchanges[0]?.startIdx ?? 0
    const segEndIdx = (currentRdExchanges[currentRdExchanges.length - 1]?.startIdx ?? 0)
      + (currentRdExchanges[currentRdExchanges.length - 1]?.turns?.length ?? 0)

    // Scope files/jira/exceptions/commitHints strictly to evidence belonging to THIS segment!
    const filterMentioned = (arr) => (Array.isArray(arr) ? arr : []).filter(item => {
      const s = String(item || '').trim()
      if (!s) return false
      const base = s.split('/').pop()?.toLowerCase() || s.toLowerCase()
      return segTextLower.includes(base) || segTextLower.includes(s.toLowerCase())
    })

    const segChanged = filterMentioned(ep.allChangedFiles || ep.changedFiles)
    const segReferenced = filterMentioned(ep.referencedFiles)
    const segJira = filterMentioned(ep.jiraKeys)
    const segExceptions = filterMentioned(ep.exceptionNames)
    const segModPaths = filterMentioned(ep.modifiedLocalPaths)
    const segInspPaths = filterMentioned(ep.inspectedLocalPaths)
    const segCommits = filterMentioned(ep.commitHints)

    // Preserve any inherited local revocation metadata overlapping this segment, adjusted to segment-local turn indices
    const inheritedRevs = existingRevocations
      .filter(r => r.afterTurnCount > segStartIdx && r.afterTurnCount <= segEndIdx)
      .map(r => ({ ...r, afterTurnCount: Math.max(0, r.afterTurnCount - segStartIdx) }))
    const mergedMap = new Map()
    for (const r of [...inheritedRevs, ...currentSegmentRevocations]) {
      mergedMap.set(`${r.ts}:${r.afterTurnCount}`, r)
    }
    const mergedRevs = [...mergedMap.values()]
      .sort((a, b) => (a.ts - b.ts) || (a.afterTurnCount - b.afterTurnCount))
      .slice(-16)

    segments.push({
      ...ep,
      turns: segTurns,
      changedFiles: segChanged.slice(0, 15),
      allChangedFiles: segChanged,
      referencedFiles: segReferenced,
      jiraKeys: segJira,
      exceptionNames: segExceptions,
      modifiedLocalPaths: segModPaths,
      inspectedLocalPaths: segInspPaths,
      commitHints: segCommits,
      topicSegmented: true,
      ...(mergedRevs.length > 0 ? { localVerificationRevocations: mergedRevs } : {}),
    })
    currentRdExchanges = []
    currentSegmentRevocations = []
  }

  for (const ex of exchanges) {
    if (ex.label === 'non_rd' || ex.label === 'mixed_inseparable') {
      flushRdSegment()
      droppedSegments.push({
        reason: ex.label === 'mixed_inseparable' ? 'mixed_inseparable_local_only' : 'non_rd_or_unrelated_topic',
        turnCount: ex.turns.length,
      })
    } else if (ex.label === 'revoke_local_only') {
      // Preserve ordered structured verification revocation metadata (ts + turn position, zero raw prose!)
      if (currentRdExchanges.length > 0) {
        const prevTurnsCount = currentRdExchanges.reduce((sum, x) => sum + x.turns.length, 0)
        const lastPrevTurn = currentRdExchanges[currentRdExchanges.length - 1]?.turns?.slice(-1)?.[0]
        const revTs = Number(ex.turns[0]?.ts || lastPrevTurn?.ts || 0)
        currentSegmentRevocations.push({
          ts: revTs,
          afterTurnCount: prevTurnsCount,
          reason: 'revocation_signal_only_local_text',
        })
      }
      droppedSegments.push({
        reason: 'revocation_signal_only_local_text',
        turnCount: ex.turns.length,
      })
    } else if (ex.label === 'rd') {
      currentRdExchanges.push(ex)
    } else {
      // 'continuation': attach ONLY when continuing an active R&D cluster
      if (currentRdExchanges.length > 0) {
        currentRdExchanges.push(ex)
      } else {
        droppedSegments.push({ reason: 'orphan_short_turn', turnCount: ex.turns.length })
      }
    }
  }
  flushRdSegment()

  return { segments, droppedSegments, lastExchangeLabel }
}

/**
 * Primary Enterprise R&D Eligibility Gate (runs BEFORE value scoring & template formatting).
 * Checks real engineering operations FIRST so valid short user directives ("修复回调超时")
 * with verified code edits / files / tests are NEVER falsely rejected!
 */
export function assessEnterpriseRdEligibility(ep, repoRes = null) {
  const turns = Array.isArray(ep?.turns) ? ep.turns : []
  const userTurns = turns.filter(t => t.role === 'user')
  const assistantTurns = turns.filter(t => t.role === 'assistant')
  if (userTurns.length === 0 || assistantTurns.length === 0) {
    return { eligible: false, reason: 'incomplete_conversation', evidenceBasis: [] }
  }

  const cleanUserText = userTurns.map(t => stripInjectedAndTemplateNoise(t.text || '')).join('\n').trim()
  const cleanAssistText = assistantTurns.map(t => stripInjectedAndTemplateNoise(t.text || '')).join('\n').trim()
  const cleanAll = `${cleanUserText}\n${cleanAssistText}`.trim()

  if (!cleanUserText) {
    return { eligible: false, reason: 'empty_raw_user_content', evidenceBasis: [] }
  }

  const evidenceBasis = []

  // 1) Strong verified operational evidence (valid even for short user prompts like "修复回调超时" or 0-diff reviews!)
  const hasBoundTask = Boolean(String(ep?.taskId || '').trim()) || (Array.isArray(ep?.jiraKeys) && ep.jiraKeys.length > 0)
  const hasVerifiedModifiedRepo = Array.isArray(repoRes?.modifiedRepositories) && repoRes.modifiedRepositories.length > 0
  const hasVerifiedCodeFiles = [
    ...(Array.isArray(ep?.allChangedFiles) ? ep.allChangedFiles : []),
    ...(Array.isArray(ep?.changedFiles) ? ep.changedFiles : []),
    ...(Array.isArray(ep?.referencedFiles) ? ep.referencedFiles : []),
    ...(Array.isArray(ep?.modifiedLocalPaths) ? ep.modifiedLocalPaths : []),
    ...(Array.isArray(ep?.inspectedLocalPaths) ? ep.inspectedLocalPaths : []),
  ].some(p => RAW_CODE_FILE_RE.test(String(p || '')))

  if (hasBoundTask) evidenceBasis.push('bound_task_or_jira')
  if (hasVerifiedModifiedRepo) evidenceBasis.push('verified_modified_repo')
  if (hasVerifiedCodeFiles) evidenceBasis.push('verified_engineering_files')

  const userSig = countDistinctEngineeringSignals(cleanUserText)
  const allSig = countDistinctEngineeringSignals(cleanAll)
  if (userSig.hasCliOrDb || allSig.hasCliOrDb) evidenceBasis.push('raw_cli_or_db_operation')
  if (userSig.hasStackOrHttp || (allSig.hasStackOrHttp && (userSig.systemHits >= 1 || hasVerifiedCodeFiles))) evidenceBasis.push('raw_stack_or_http_error')
  if (userSig.hasCodeFile) evidenceBasis.push('user_referenced_code_file')
  if (userSig.hasTask) evidenceBasis.push('user_referenced_task_or_jira')

  const hasPersonalOrPresentation = NON_RD_PERSONAL_OR_PRESENTATION_RE.test(cleanUserText)
  const hasStrongOperationalProof = hasBoundTask || hasVerifiedModifiedRepo || hasVerifiedCodeFiles

  // Hard guard: personal / presentation / creative intent without strong verified operational R&D proof
  if (hasPersonalOrPresentation && !hasStrongOperationalProof) {
    return { eligible: false, reason: 'non_rd_personal_or_presentation', evidenceBasis: [] }
  }
  if (hasPersonalOrPresentation && userSig.strongOps === 0 && userSig.systemHits < 2) {
    return { eligible: false, reason: 'non_rd_personal_or_presentation', evidenceBasis: [] }
  }

  // Qualify via strong operational evidence (allows concise R&D prompts like "修复回调超时"!)
  if (hasStrongOperationalProof) {
    return { eligible: true, reason: 'verified_engineering_operations', evidenceBasis }
  }

  // Only enforce minimum raw text length AFTER verifying there is no strong operational proof
  if (cleanUserText.length < 4) {
    return { eligible: false, reason: 'empty_raw_user_content', evidenceBasis: [] }
  }

  if (userSig.strongOps >= 1 && (userSig.systemHits >= 1 || allSig.systemHits >= 2)) {
    evidenceBasis.push('raw_user_engineering_context')
    return { eligible: true, reason: 'raw_engineering_investigation', evidenceBasis }
  }
  if (userSig.systemHits >= 1 && allSig.strongOps >= 1 && allSig.systemHits >= 2) {
    evidenceBasis.push('raw_user_system_with_engineering_artifact')
    return { eligible: true, reason: 'raw_engineering_investigation', evidenceBasis }
  }
  if (userSig.systemHits >= 2 && (allSig.strongOps >= 1 || allSig.systemHits >= 3)) {
    evidenceBasis.push('raw_enterprise_business_or_system_context')
    return { eligible: true, reason: 'raw_enterprise_rd_discussion', evidenceBasis }
  }

  if (GENERIC_TECH_ONLY_RE.test(cleanUserText)) {
    return { eligible: false, reason: 'generic_tech_without_enterprise_rd_evidence', evidenceBasis: [] }
  }

  return { eligible: false, reason: 'non_rd_conversation', evidenceBasis: [] }
}

/**
 * Pre-send / Outbox-retry Eligibility Gate (runs on cached/legacy outbox items before HTTP POST).
 * Strips all harvester template scaffolding before evaluating raw content.
 * HARD RULE: if a legacy outbox item contains mixed non-work/personal/presentation content
 * that cannot be reliably separated (even if it also has engineering files), block outbound send!
 */
export function assessOutboxItemEligibility(item) {
  if (!item || typeof item !== 'object') {
    return { eligible: false, reason: 'invalid_outbox_item' }
  }
  const strippedExcerpt = stripInjectedAndTemplateNoise(item.excerpt || '')
  const strippedCorrections = (Array.isArray(item.humanCorrections) ? item.humanCorrections : [])
    .map(stripInjectedAndTemplateNoise)
    .join('\n')
  const strippedConstraints = (Array.isArray(item.businessConstraints) ? item.businessConstraints : [])
    .map(stripInjectedAndTemplateNoise)
    .join('\n')
  const strippedVer = stripInjectedAndTemplateNoise(item.verificationEvidence || '')
  const rawBody = [strippedExcerpt, strippedCorrections, strippedConstraints, strippedVer].filter(Boolean).join('\n').trim()

  if (rawBody.length < 40) {
    return { eligible: false, reason: 'empty_after_template_strip' }
  }

  // Hard rule for legacy cached outbox items: if private/personal/presentation text OR an inseparable
  // non-R&D topic pivot is mixed in (even if the item also has a code filename!), block outbound send!
  if (NON_RD_PERSONAL_OR_PRESENTATION_RE.test(rawBody)) {
    return { eligible: false, reason: 'outbox_mixed_or_non_rd_personal_or_presentation' }
  }
  if (hasInseparableMixedPivot(strippedExcerpt)) {
    return { eligible: false, reason: 'outbox_mixed_inseparable_topic' }
  }
  // Build anchor tokens from non-correction R&D lines of the excerpt so genuine R&D corrections
  // sharing identifiers with the engineering solution (e.g. TRUNC_RECOVERED_RULE) are preserved,
  // while unrelated personal corrections ("你搞错了，我妈妈的寿宴...") are blocked!
  const rawExcerptLines = String(item.excerpt || '').split(/\n+/)
  const nonCorrRdText = rawExcerptLines
    .filter(l => !/^\s*(?:研发纠正|\[研发纠偏\])/.test(l) && !GENERIC_CORRECTION_OPENER_RE.test(l.replace(/^(?:\[用户\]|用户\s*[:：])\s*/i, '').trim()))
    .map(stripInjectedAndTemplateNoise)
    .join('\n')
  const excerptAnchors = extractAnchorTokens(nonCorrRdText)

  // Re-verify every humanCorrections / businessConstraints entry individually:
  // if a legacy outbox item carries an unrelated personal correction, personal help question,
  // or unanchored generic stop-hold ("婚礼请柬先别发..."), block it!
  const isUnanchoredPersonalLine = (cleanStr) => {
    const lineSig = countDistinctEngineeringSignals(cleanStr)
    const hasAnchor = [...extractAnchorTokens(cleanStr)].some(tok => tok !== '__active_rd__' && excerptAnchors.has(tok))
    if (PERSONAL_HELP_QUESTION_RE.test(cleanStr) && !UNAMBIGUOUS_ENG_SUBJECT_RE.test(cleanStr) && !EXPLICIT_ENG_STOP_ACTION_RE.test(cleanStr) && lineSig.strongOps === 0 && lineSig.systemHits === 0 && !hasAnchor) {
      return 'outbox_unverified_non_rd_question'
    }
    if (GENERIC_STOP_HOLD_RE.test(cleanStr) && !PURE_SHORT_NEGATION_RE.test(cleanStr) && !UNAMBIGUOUS_ENG_SUBJECT_RE.test(cleanStr) && !CLAUSE_BOUNDARY_ENG_SUBJECT_RE.test(cleanStr) && !EXPLICIT_ENG_STOP_ACTION_RE.test(cleanStr) && lineSig.strongOps === 0 && lineSig.systemHits === 0 && !hasAnchor) {
      return 'outbox_unverified_non_rd_stop_hold'
    }
    return ''
  }

  for (const corr of [...(Array.isArray(item.humanCorrections) ? item.humanCorrections : []), ...(Array.isArray(item.businessConstraints) ? item.businessConstraints : [])]) {
    const cleanCorr = stripInjectedAndTemplateNoise(corr).replace(/^(?:研发纠正|业务边界\/红线)\s*[:：]\s*/i, '').trim()
    if (cleanCorr.length < 6) continue
    if (NON_RD_PERSONAL_OR_PRESENTATION_RE.test(cleanCorr) || FAMILY_OR_HOUSEHOLD_RE.test(cleanCorr) || hasInseparableMixedPivot(cleanCorr)) {
      return { eligible: false, reason: 'outbox_mixed_personal_correction' }
    }
    if (GENERIC_CORRECTION_OPENER_RE.test(cleanCorr) && !isRdLinkedCorrection(cleanCorr, excerptAnchors)) {
      return { eligible: false, reason: 'outbox_unverified_non_rd_correction' }
    }
    const nonRdReason = isUnanchoredPersonalLine(cleanCorr)
    if (nonRdReason) {
      return { eligible: false, reason: nonRdReason }
    }
  }
  // Check individual excerpt lines/clauses for piggybacked non-R&D personal questions or corrections
  for (const line of rawExcerptLines) {
    const cleanLine = stripInjectedAndTemplateNoise(line).replace(/^(?:\[(?:用户|AI|助手|研发纠偏)\]|(?:用户|AI|助手|研发纠正)\s*[:：])\s*/i, '').trim()
    if (cleanLine.length < 8) continue
    if (NON_RD_PERSONAL_OR_PRESENTATION_RE.test(cleanLine) || FAMILY_OR_HOUSEHOLD_RE.test(cleanLine) || hasInseparableMixedPivot(cleanLine)) {
      return { eligible: false, reason: 'outbox_mixed_inseparable_line' }
    }
    if (GENERIC_CORRECTION_OPENER_RE.test(cleanLine) && !isRdLinkedCorrection(cleanLine, excerptAnchors)) {
      return { eligible: false, reason: 'outbox_unverified_non_rd_correction_line' }
    }
    const nonRdReason = isUnanchoredPersonalLine(cleanLine)
    if (nonRdReason) {
      return { eligible: false, reason: `${nonRdReason}_line` }
    }
    if (TOPIC_PIVOT_RE.test(cleanLine)) {
      const lineSig = countDistinctEngineeringSignals(cleanLine)
      if (lineSig.strongOps === 0 && lineSig.systemHits === 0) {
        return { eligible: false, reason: 'outbox_mixed_non_rd_pivot_line' }
      }
    }
  }

  const hasStrongOp = (
    (Array.isArray(item.modifiedRepositories) && item.modifiedRepositories.length > 0)
    || (Array.isArray(item.jiraKeys) && item.jiraKeys.length > 0)
    || (Array.isArray(item.changedFiles) && item.changedFiles.some(f => RAW_CODE_FILE_RE.test(String(f || ''))))
  )

  const sig = countDistinctEngineeringSignals(rawBody)
  if (hasStrongOp) {
    return { eligible: true, reason: 'outbox_verified_engineering_operations' }
  }
  if (sig.strongOps >= 1 && sig.systemHits >= 1) {
    return { eligible: true, reason: 'outbox_raw_engineering_signals' }
  }
  if (sig.systemHits >= 2 && (sig.strongOps >= 1 || sig.systemHits >= 3)) {
    return { eligible: true, reason: 'outbox_enterprise_rd_context' }
  }
  return { eligible: false, reason: 'outbox_non_rd_conversation' }
}
