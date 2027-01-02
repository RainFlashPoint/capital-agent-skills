#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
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
import {
  CONTENT_ELIGIBILITY_VERSION,
  PURE_SHORT_NEGATION_RE,
  assessEnterpriseRdEligibility,
  assessOutboxItemEligibility,
  isEngineeringVerificationRevocation,
  segmentEpisodeByTopic,
  stripInjectedAndTemplateNoise,
} from './harvest-eligibility.mjs'

export {
  CONTENT_ELIGIBILITY_VERSION,
  PURE_SHORT_NEGATION_RE,
  assessEnterpriseRdEligibility,
  assessOutboxItemEligibility,
  isEngineeringVerificationRevocation,
  segmentEpisodeByTopic,
  stripInjectedAndTemplateNoise,
}

const nativeZstdDecompress = typeof zlib.createZstdDecompress === 'function' ? zlib.createZstdDecompress : null

export const HARVESTER_V2_VERSION = 12

// ── Signal & classification regexes ─────────────────────────────────────────
const JIRA_KEY_RE = /\b([A-Z][A-Z0-9]{1,12}-\d{1,7})\b/g
const FILE_REF_RE = /[A-Za-z0-9_./-]+\.(?:java|kt|ts|tsx|js|mjs|cjs|py|go|sql|xml|ya?ml|sh|json)/g
const EXCEPTION_SIG_RE = /\b([A-Za-z0-9_]+(?:Exception|Error))\b(?:\s*:\s*([^\n]{4,120}))?/
const COMMIT_SHA_RE = /\b([0-9a-f]{40})\b/

const HUMAN_CORRECTION_RE = /(?:(?<!对)不对|不是这样|(?<!能)不能这么|(?<!能)不能直接|搞错了|理解错|方向不对|别这么|别改|别动|不要直接|不要改|先别|重新看|换个思路|不是这个|不应该|你漏了|其实不是|实际上是|错在|误判|不要用|别用|(?<!能)不能用|不行[，,。!！]|有问题[，,。!！]|不需要考虑|你是不是理解错)/i
const CLI_PROMPT_PASTE_RE = /^(?:[A-Za-z0-9._-]+:[^\n]{0,40}[#$]\s+|error:\s+the\s+argument|Usage:\s+)/m
const BUSINESS_CONSTRAINT_RE = /(?:业务上|业务规则|业务边界|口径|红线|禁止|绝对不能|必须|只能|老数据|历史数据|财务|对账|幂等|状态机|资金方|渠道|清结算|兜底|兼容|灰度|风控|开户|还款|额度|注销|首次交易|不能覆盖|不能按|要按|约定|原则)/i
const BUSINESS_DOMAIN_RE = /(?:支付|退款|退货|绑卡|解绑|代付|放款|还款|分账|清结算|对账|账单|账期|授信|风控|决策引擎|特征|额度|注销|开户|资方|资金方|渠道|回调|通知应答|幂等|防重|DTS|双向同步|数据迁移|状态机|查单|短信|送达回执)/i
const ROOT_CAUSE_RE = /(?:根因|根本原因|原因在于|定位到|排查发现|实际是因为|问题出在|fixed|root cause|bug|exception|stacktrace|timeout|503|502|500|NullPointer|IllegalState|OutOfBounds|SQLSyntax|Deadlock|Connection refused)/i
const VERIFIED_L3_PROD_RE = /(?:线上验证通过|生产验证通过|生产已验证|线上已恢复|生产无回归|线上无回归|(?<![a-zA-Z0-9_])prod(?:uction)?\s+verified\b|verified\s+in\s+prod)/i
const VERIFIED_L2_CI_RE = /(?:(?:GitHub\s+Actions|GitLab\s+CI|\bCI\b|(?<![a-zA-Z0-9_])pipeline\b|流水线)[^\n。；;，,失败报错异常退出但不过未尚]{0,30}(?:全绿|均通过|已通过|运行通过|执行通过|构建通过|通过(?=$|[，,。；;！!）)\s、]|了|检查|验证)|(?<![a-zA-Z0-9_])green\b|(?<![a-zA-Z0-9_])passed\b)|已合入\s*(?:main|master)|merged\s+(?:to|into)\s+(?:main|master)|已上线并验证|发布验证通过)/i
const VERIFIED_L1_LOCAL_RE = /(?:验证通过|测试通过|单测通过|回归通过|(?<![a-zA-Z0-9_])passed\b|\b0\s+failed\b|all\s+green|exit\s+code\s+0|(?<![a-zA-Z0-9_])verified\b(?![a-zA-Z0-9_]))/i
const CI_LINT_ONLY_RE = /(?:gitlab[-_ ]?ci\s*lint|\bci\s*lint\b|\.gitlab-ci\.ya?ml[^\n。]{0,24}(?:lint|语法|校验|检查)|语法检查|配置校验|依赖预检|yaml\s*lint)/i
const CI_OR_BUILD_FAILURE_RE = /(?:变为失败|运行失败|流水线失败|构建(?:在[^\n。]{0,28})?(?:失败|退出|报错|异常|卡住)|(?:job|pipeline|任务|镜像|探针|stage|阶段)[^\n。]{0,28}(?:失败|退出|异常|未完成|尚未执行|未执行)|没有发布镜像|未发布镜像|未推送镜像|处失败)/i
const UNDEPLOYED_CAVEAT_RE = /(?:尚未部署|还未部署|未部署|未上线|还未上线|未发布|仅本地|待上线|待发布|正在构建|还没有[^\n。]{0,16}(?:验收|启动|上线|验证)|尚未验收|待验收|未验收|尚未执行|not\s+yet\s+deployed|not\s+deployed)/i
const CONDITIONAL_VERIFIED_RE = /(?:只有[^\n。]{0,48}(?:验证通过|测试通过|通过后)|(?:验证|测试|回归)通过后(?:才|再|方)|(?:^|[，,、\s])(?:如果|假如|假设|若是|倘若)[^\n。]{0,48}(?:通过|全绿|passed|green)|(?:如果|若|待|需|需要|要求|必须|应当|建议|计划|打算|考虑)[^\n。]{0,30}(?:验证通过|测试通过|通过后)|通过后方可|only\s+after[^\n.]{0,30}(?:pass|verified))/i
const NEGATED_VERIFIED_RE = /(?:(?:未|未能|没有|没|不|并非|尚未|还没|仍未|失败|无法)\s*(?:验证通过|测试通过|回归通过|完全修复|修复|上线|通过|生效|验证)|(?:未确认|尚未确认|还未确认|没确认|没有确认|待确认|无法确认)[^\n。]{0,20}(?:通过|全绿|成功|修复|验证|passed|verified)|(?:不能说|仍不能|尚不能|不可说|不能宣称|不能算|不算|不代表|不能证明|无法证明)[^\n。]{0,24}(?:通过|全绿|验证|修复|passed|verified)|最后报[^\n。]{0,30}(?:失败|错误|无镜像|binding|error)|(?:not|never|didn'?t|did\s+not|failed\s+to|hasn'?t|have\s+not|cannot\s+claim)\s+(?:pass|passed|verify|verified|fix|fixed)|(?:验证|测试|单测|回归|构建|部署|流水线)\s*(?:失败|未通过|不通过|没通过)|(?:tests?|verification|build|deploy|pipeline)\s+failed|\b0\s+passed\b)/i
const USER_REFUTE_VERIFIED_RE = /(?:还是报错|仍然报错|依然报错|没修好|未修好|没生效|不通过|未通过|没通过|验证失败|测试失败|回归失败|不对|搞错了|不是这样|推翻|回滚了|still\s+fail|not\s+fixed|still\s+broken|did\s+not\s+pass|didn'?t\s+pass)/i
const REJECTED_RE = /(?:否决|放弃|回退|回滚|不可行|行不通|失败了|还是报错|没生效|不采纳|revert|rolled back|failed)/i
const ENGINEERING_SIGNAL_RE = /(?:error|exception|stack|bug|fix|patch|commit|sql|select|update|docker|nginx|systemd|k8s|redis|mysql|postgres|rabbitmq|git|api|http|50[0-4]|40[0-9]|timeout|nullpointer|排查|报错|异常|修复|上线|发版|回滚|根因|日志|接口|配置|权限|数据库|代码|单测|回归|脚本|构建|部署|对账|额度|还款|绑卡|开户|注销|业务规则|口径|分账|代付|退款|账期|DTS|授信)/i
const TEMP_COMMAND_ONLY_RE = /^(?:今天先别部署|先停一下|稍等|继续|好的|可以|ok|行|嗯|谢谢|收到|明白|没问题|再看看|等等|先这样)[。！!.？?\s]*$/i

const BOILERPLATE_PREFIX_RE = /^(?:#\s*AGENTS\.md|<(?:environment_context|permissions instructions|collaboration_mode|user_instructions|INSTRUCTIONS|TURN_ABORTED|turn_aborted|system_instruction|CONTEXT_SUMMARY|SYSTEM_MESSAGE|subagent_notification|heartbeat|automation_id|skill|cap_handoff)\b|\[external_agent_tool_result\]|=== TASK HANDOFF ===|The following is a <SYSTEM_MESSAGE>|This session is being continued from a previous conversation that ran out of context)/i
const AUTOMATION_TEMPLATE_TURN_RE = /(?:<heartbeat>|<automation_id>|<skill>\s*<name>|\[external_agent_tool_result\]|cap-team-handoff\/v\d|=== TASK HANDOFF ===|本次为定时自动巡检|请按以下固定模板|你是.*自动化巡检|不要直接执行写操作[\s\S]{0,80}仅只读巡检)/i
const SKILL_INVOCATION_PREFIX_RE = /^\s*\[\$[^\]]+\]\([^)]+SKILL\.md\)\s*/i
const BASE64_BLOB_RE = /(?:data:image\/[a-z0-9+.-]+;base64,[A-Za-z0-9+/=]{120,}|[A-Za-z0-9+/=]{300,})/g

const REDACT_RULES = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_JWT]'],
  // Cloud Access Keys (Alibaba Cloud LTAI*, AWS AKIA*, GitLab, GitHub, OpenAI/Anthropic)
  [/\b(?:LTAI[A-Za-z0-9]{12,30}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED_CLOUD_AK]'],
  [/(\bAccessKey\s+(?:Secret|ID)\s+[`"'']?)[A-Za-z0-9+/=_-]{12,64}([`"'']?)/gi, '$1[REDACTED_CLOUD_AK]$2'],
  [/((?:^|[\s\-*(])(?:token|secret|api_?key|access_?token|private_?token)\s+[`"'']?)(?=[A-Za-z0-9._+/=-]{16,80})(?=[A-Za-z0-9._+/=-]*\d)[A-Za-z0-9._+/=-]{16,80}([`"'']?)/gim, '$1[REDACTED_TOKEN]$2'],
  [/((?:密码|口令|密钥|私钥|证书密码|keystore密码|pfx密码)(?:是否(?:仍)?为|仍为|目前为|当前为|为|是)\s*[`"'“‘]?)[A-Za-z0-9!@#$%^&*._+-]{4,64}([`"'”’]?)/gi, '$1[REDACTED]$2'],
  [/((?:\b(?:SignSN|sign_?sn|cert_?sn|serial_?no)\s*[:=]\s*|(?:证书序列号|签名证书序列号)(?:\s*(?:是|为|[:=：]))?\s*)[`"'“‘]?)[0-9A-Fa-f]{8,48}([`"'”’]?)/gi, '$1[REDACTED_CERT_SN]$2'],
  [/glpat-[A-Za-z0-9_-]{12,}/g, '[REDACTED_GITLAB_TOKEN]'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB_TOKEN]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_GITHUB_PAT]'],
  [/sk-[A-Za-z0-9_-]{16,}/g, '[REDACTED_API_KEY]'],
  // Full-line & quoted-JSON redaction for HTTP auth & multi-field Cookie / Set-Cookie / custom token headers
  [/((?:["'](?:(?:set-)?cookie|authorization|proxy-authorization|x-auth-token|x-user-key|x-api-key|x-internal-token|private-token)["'])\s*:\s*["'])[^"'\r\n]+(["'])/gi, '$1[REDACTED_HEADER]$2'],
  [/^(\s*(?:(?:Set-)?Cookie|Authorization|Proxy-Authorization|X-Auth-Token|X-User-Key|X-Api-Key|X-Internal-Token|Private-Token)\s*:\s*)[^\r\n]+/gim, '$1[REDACTED_HEADER]'],
  [/(\b(?:(?:Set-)?Cookie|Authorization|Proxy-Authorization|X-Auth-Token|X-User-Key|X-Api-Key|X-Internal-Token|Private-Token)\s*:\s*)[^\r\n"'}]+/gi, '$1[REDACTED_HEADER]'],
  // URL query parameter credentials (?auth=..., &token=..., &sign=..., &key=...)
  [/([?&](?:auth|token|access_?token|refresh_?token|key|api_?key|secret|sign|sig|signature|password|passwd|pwd|session|session_?id|sid|cookie|ticket)=)[^&\s"'<>]+/gi, '$1[REDACTED_PARAM]'],
  [/Bearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [REDACTED_TOKEN]'],
  [/Basic\s+[A-Za-z0-9+/=]{12,}/gi, 'Basic [REDACTED_BASIC_AUTH]'],
  [/([a-z][a-z0-9+.-]*:\/\/[^:\s/@"']+:)\S+?(@[^\s"']+)/gi, '$1[REDACTED]$2'],
  // Structured secrets, crypto keys, channel signing/cert creds, and Chinese/JSON/kv credentials
  [/((?:["'`]?(?:password|passwd|pwd|secret|app_?secret|client_?secret|private_?key|public_?key|aes_?key|des_?key|rsa_?key|mch_?key|app_?key|sign_?key|signature|sign|cipher|salt|cert_?pwd|pfx_?pwd|keystore_?pwd|token|access_?token|refresh_?token|auth_?token|api[_-]?key|access[_-]?key|secret[_-]?key|cookie|set-cookie|authorization|x-auth-token|x-user-key|x-api-key|db_?pass|mysql_?pwd|redis_?pwd|jdbc_?password|jsessionid|session_?id|csrftoken|密钥|私钥|密码|口令)["'`]?)\s*[:=：]\s*["'`]?)[^\r\n"';}{\\&\s`]+/gi, '$1[REDACTED]'],
  // SQL `user_id IN (...)` numeric ID lists
  [/(\b(?:user_?id|uid|cust_?id|account_?id)\s+in\s*\()[0-9,\s'"]{5,}(\))/gi, '$1[REDACTED_ID_LIST]$2'],
  // Structured & Chinese natural-language user / customer / merchant / bank-card / account identifiers
  [/((?:["'`]?(?:用户(?:ID|id|编号|号)?|user_?id|userid|uid|open_?id|openid|cust_?id|customer_?id|account_?id|acct_?id|card_?no|bank_?card(?:_?no)?|cert_?no|id_?no|id_?card|merchant_?id|mch_?id|mchid|mobile|phone_?no)["'`]?)\s*(?:[:=：]|(?:\s+(?:为|是|is|=)\s+)|\s+)\s*["'`（(]?)(?:\d{6,14}|[A-Za-z0-9_+/@.-]{6,80})(?![A-Za-z0-9_./-]*\.(?:java|py|js|mjs|ts|json|sql|xml|yml))/gi, '$1[REDACTED_ID]'],
  // RFC1918 private IPv4 addresses (internal network topology)
  [/(?<![.\d])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?![.\d])/g, '[REDACTED_IP]'],
  // Non-example email addresses / account handles (e.g. account@digits or corp@domain)
  [/\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|invalid)\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi, '[REDACTED_EMAIL]'],
  [/\b[A-Za-z0-9._%+-]+@\d{10,24}\b/g, '[REDACTED_ACCOUNT]'],
  // Standalone Chinese mobile, ID card, and 15-24 digit bank-card / account / snowflake IDs
  [/(?<![0-9])1[3-9]\d{9}(?![0-9])/g, '[REDACTED_PHONE]'],
  [/(?<![0-9])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9])/g, '[REDACTED_IDNO]'],
  [/(?<![0-9])\d{15,24}(?![0-9])/g, '[REDACTED_NUM_ID]'],
]

export function sanitizeRepoDisplayUrl(url = '') {
  const s = String(url || '').trim()
  if (!s) return ''
  return s.replace(/(?<![.\d])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?::\d+)?(?![.\d])/g, 'internal-git')
}

export function assessRedactionRisk(input = '') {
  const txt = String(input || '')
  const reasons = []
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(txt)) reasons.push('private_key_pem')
  if (/\b(?:LTAI[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16})\b/.test(txt)) reasons.push('cloud_access_key')
  if (/\bAccessKey\s+(?:Secret|ID)\s+[`"'']?(?!\[REDACTED)[A-Za-z0-9+/=_-]{12,64}/i.test(txt)) reasons.push('cloud_access_secret')
  if (/(?:^|[\s\-*(])(?:token|secret|api_?key|access_?token|private_token)\s+[`"'']?(?!\[REDACTED)(?=[A-Za-z0-9._+/=-]{16,80})(?=[A-Za-z0-9._+/=-]*\d)[A-Za-z0-9._+/=-]{16,80}/im.test(txt)) reasons.push('unredacted_inline_token')
  if (/(?:密码|口令|密钥|私钥|证书密码|keystore密码|pfx密码)(?:是否(?:仍)?为|仍为|目前为|当前为|为|是)\s*[`"'“‘]?(?!\[REDACTED)[A-Za-z0-9!@#$%^&*._+-]{4,64}/i.test(txt)) reasons.push('unredacted_password_literal')
  if (/(?:\b(?:SignSN|sign_?sn|cert_?sn)\s*[:=]\s*|(?:证书序列号|签名证书序列号)(?:\s*(?:是|为|[:=：]))?\s*)[`"'“‘]?(?!\[REDACTED)[0-9A-Fa-f]{8,48}/i.test(txt)) reasons.push('unredacted_cert_sn')
  if (/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(txt)) reasons.push('jwt_token')
  if (/[?&](?:auth|token|secret|sign|key|password)=[^&\s\[]/i.test(txt)) reasons.push('url_query_secret')
  if (/(?<![.\d])(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(?![.\d])/.test(txt)) reasons.push('private_ip')
  if (/(?:用户(?:ID|id|编号|号)|user_?id|userId|uid)(?:\s*(?:[:=：]|为|是)\s*|\s+)[`"']?(?!\[REDACTED)\d{6,14}\b/i.test(txt)) reasons.push('unredacted_user_id')
  if (/(?<![0-9a-f])(?:[0-9a-f]{32}|[0-9a-f]{64})(?![0-9a-f])/i.test(txt) && !/(?:commit|sha|hash|head|md5|trace)/i.test(txt)) reasons.push('uncontextualized_hex_token')
  return { highRisk: reasons.length > 0, reasons }
}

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

// ── Shared event contract: identify real user turns across Codex & Claude ──
export function isUserTurnEvent(ev) {
  return Boolean(ev && (ev.kind === 'user_turn' || ev.role === 'user'))
}

// ── Unified numeric/ISO event timestamp parser (avoids Date.parse("1798765200000") === NaN!) ──
export function parseEventTsMs(ev) {
  const raw = ev?.ts ?? ev?.timestamp
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (/^\d{12,15}$/.test(trimmed)) return Number(trimmed)
    const parsed = Date.parse(trimmed)
    if (Number.isFinite(parsed)) return parsed
  }
  return NaN
}

// ── Session-level logical authorization timeline (zero conversation text stored) ──
// Records non-overlapping historical toggle regimes [{ untilEventTsMs, personal, team }] so
// forceRescan and .jsonl.zst archive replay ALWAYS split & intersect by the original segment authz!
export function recordSessionAuthzRange(timelineMap, sessionId, { untilEventTsMs, personal, team, migratedLegacy = false }) {
  const sid = String(sessionId || '').trim()
  if (!sid || !Number.isFinite(untilEventTsMs) || untilEventTsMs <= 0) return
  const list = Array.isArray(timelineMap[sid]) ? timelineMap[sid] : []
  const p = Boolean(personal)
  const t = Boolean(team)
  const last = list[list.length - 1]
  if (last && untilEventTsMs <= last.untilEventTsMs) {
    // Never widen an already-recorded historical range; if same timestamp boundary, intersect!
    if (untilEventTsMs === last.untilEventTsMs) {
      last.personal = last.personal && p
      last.team = last.team && t
    }
    timelineMap[sid] = list
    return
  }
  if (last && last.personal === p && last.team === t && Boolean(last.migratedLegacy) === Boolean(migratedLegacy)) {
    last.untilEventTsMs = untilEventTsMs
  } else {
    list.push({ untilEventTsMs, personal: p, team: t, ...(migratedLegacy ? { migratedLegacy: true } : {}) })
  }
  timelineMap[sid] = list
}

export function partitionEventsBySessionAuthz(events, timeline, currentAuthz) {
  if (!Array.isArray(events) || events.length === 0) return []
  const segments = Array.isArray(timeline) ? timeline : []
  const curP = Boolean(currentAuthz?.personal)
  const curT = Boolean(currentAuthz?.team)

  const resolveEventAuthz = (ev) => {
    const tsMs = parseEventTsMs(ev)
    if (segments.length === 0) {
      return { personal: curP, team: curT, fromHistory: false }
    }
    if (!Number.isFinite(tsMs)) {
      // Unknown timestamp when historical restrictions exist -> fail-closed (do not auto-widen)
      const hasAnyDisabled = segments.some(s => !s.personal && !s.team)
      if (hasAnyDisabled) return { personal: false, team: false, fromHistory: true }
      return { personal: curP, team: curT, fromHistory: false }
    }
    for (const seg of segments) {
      if (tsMs <= seg.untilEventTsMs) {
        // Historical event: strictly intersect original segment authz with current authz!
        return {
          personal: Boolean(seg.personal) && curP,
          team: Boolean(seg.team) && curT,
          fromHistory: true,
          segBoundaryMs: seg.untilEventTsMs,
        }
      }
    }
    return { personal: curP, team: curT, fromHistory: false, segBoundaryMs: Infinity }
  }

  const slices = []
  let curSlice = null
  for (const ev of events) {
    const authz = resolveEventAuthz(ev)
    if (!authz.personal && !authz.team) {
      // Disabled-period event -> drop & break continuity so adjacent slices never merge across it!
      curSlice = null
      continue
    }
    const key = `${authz.personal ? 1 : 0}:${authz.team ? 1 : 0}:${authz.segBoundaryMs}`
    if (!curSlice || curSlice.key !== key) {
      curSlice = {
        key,
        authz: { personal_memory_enabled: authz.personal, team_experience_enabled: authz.team },
        events: [],
      }
      slices.push(curSlice)
    }
    curSlice.events.push(ev)
  }
  return slices
}

// ── Lightweight non-content header reader (cwd / repoUrl / sessionId ONLY; zero conversation text) ──
// Supports long session_meta lines (up to 512 KiB) AND compressed .jsonl.zst archives!
export function readSessionHeaderMetaOnly(filePath, kind = 'codex') {
  try {
    const isZst = String(filePath || '').toLowerCase().endsWith('.jsonl.zst')
    const MAX_HEADER_BYTES = 512 * 1024
    let raw = ''
    if (isZst) {
      if (typeof zlib.zstdDecompressSync === 'function') {
        try {
          const decompressed = zlib.zstdDecompressSync(readFileSync(filePath))
          raw = decompressed.subarray(0, MAX_HEADER_BYTES).toString('utf8')
        } catch {
          raw = ''
        }
      }
      if (!raw) {
        const res = spawnSync('zstd', ['-dc', filePath], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 6000 })
        if (res.stdout) raw = String(res.stdout).slice(0, MAX_HEADER_BYTES)
        else return null
      }
    } else {
      const st = statSync(filePath)
      const sampleSize = Math.min(MAX_HEADER_BYTES, Math.max(0, st.size))
      if (sampleSize === 0) return null
      const fd = openSync(filePath, 'r')
      try {
        const buf = Buffer.alloc(sampleSize)
        readSync(fd, buf, 0, sampleSize, 0)
        raw = buf.toString('utf8')
      } finally {
        closeSync(fd)
      }
    }
    const meta = { sessionId: '', cwd: '', currentCwd: '', repoUrl: '', branch: '', commitSha: '', isInternalSubagent: false, isNonInteractiveExec: false }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
      let obj
      try { obj = JSON.parse(trimmed) } catch { continue }
      if (kind === 'codex' && obj?.type === 'session_meta' && obj.payload) {
        const p = obj.payload
        if (p.id) meta.sessionId = String(p.id)
        if (p.cwd) { meta.cwd = String(p.cwd); meta.currentCwd = String(p.cwd) }
        if (p.git?.repository_url) meta.repoUrl = String(p.git.repository_url)
        if (p.git?.branch) meta.branch = String(p.git.branch)
        if (p.git?.commit_hash) meta.commitSha = String(p.git.commit_hash)
        if (p.source === 'subagent' || p.originator === 'codex_exec') {
          meta.isInternalSubagent = p.source === 'subagent'
          meta.isNonInteractiveExec = p.originator === 'codex_exec'
        }
        break
      }
      if (kind === 'claude' && (obj?.cwd || obj?.sessionId)) {
        if (obj.sessionId) meta.sessionId = String(obj.sessionId)
        if (obj.cwd) { meta.cwd = String(obj.cwd); meta.currentCwd = String(obj.cwd) }
        if (obj.gitBranch) meta.branch = String(obj.gitBranch)
        break
      }
    }
    return meta.cwd || meta.sessionId || meta.repoUrl ? meta : null
  } catch {
    return null
  }
}

// ── File identity (survives rename / archive AND short-file growth from <1KiB -> >1KiB!) ──
export function computeFileIdentity(filePath) {
  const st = statSync(filePath)
  const fd = openSync(filePath, 'r')
  try {
    const sampleSize = Math.min(1024, Math.max(0, st.size))
    const buf = Buffer.alloc(sampleSize)
    if (sampleSize > 0) readSync(fd, buf, 0, sampleSize, 0)
    // Hash ONLY the immutable first line (up to first '\n') so short files (<1KiB) keep a stable identity as they grow!
    const nlIdx = buf.indexOf(0x0a)
    const stablePrefix = nlIdx > 0 ? buf.subarray(0, nlIdx) : buf
    const headHash = createHash('sha256').update(stablePrefix).digest('hex').slice(0, 16)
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
  // Parse file-modifying tool calls AND cross-repo read/shell tool calls that reference explicit local paths
  // (tool outputs remain fast-skipped at Buffer level above, keeping memory/CPU fast!)
  if (line.includes('"custom_tool_call"') || line.includes('"function_call"')) {
    return (
      line.includes('apply_patch')
      || line.includes('edit_file')
      || line.includes('write_file')
      || line.includes('read_file')
      || line.includes('git commit')
      || line.includes('git -C')
      || line.includes('workdir')
      || line.includes('Update File:')
      || line.includes('Add File:')
      || line.includes('"/')
      || line.includes(' /')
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
  // Strip embedded system / skill / heartbeat automation blocks so they never pollute human corrections
  if (
    clean.includes('<permissions instructions>')
    || clean.includes('<environment_context>')
    || clean.includes('<heartbeat>')
    || clean.includes('<skill>')
  ) {
    clean = clean
      .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, '')
      .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
      .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/gi, '')
      .replace(/<heartbeat>[\s\S]*?<\/heartbeat>/gi, '')
      .replace(/<skill>[\s\S]*?<\/skill>/gi, '')
      .trim()
  }
  if (SKILL_INVOCATION_PREFIX_RE.test(clean)) {
    clean = clean.replace(SKILL_INVOCATION_PREFIX_RE, '').trim()
  }
  if (!clean || BOILERPLATE_PREFIX_RE.test(clean) || AUTOMATION_TEMPLATE_TURN_RE.test(clean)) return ''
  return clean
}

function extractToolFileHints(payload = {}) {
  const name = String(payload?.name || '').toLowerCase()
  const raw = String(payload?.input || payload?.arguments || '')
  if (!raw) return { files: [], modifiedLocalPaths: [], inspectedLocalPaths: [], commitHint: '' }
  const isWriteTool = /patch|edit|write/.test(name)
  const isShellOrReadTool = /exec|shell|bash|run_command|terminal|read|view|grep|find|search/.test(name)
  if (!isWriteTool && !isShellOrReadTool) return { files: [], modifiedLocalPaths: [], inspectedLocalPaths: [], commitHint: '' }
  // Decode both single- and double-escaped newlines inside tool JSON/JS inputs
  // Scan up to 200KB so multi-file single-patch edits (e.g. 8+9 files across 2 repos) are NEVER truncated!
  const slice = raw.slice(0, 200_000).replace(/\\+r?\\+n/g, '\n')
  const cleanFilePath = (rawPath) => {
    let p = String(rawPath || '').trim().split(/[\\"'`\s]/)[0] || ''
    // Strip local machine home/worktree prefix to keep clean repo-relative paths (and no local username!)
    p = p.replace(/^\/(?:private\/)?(?:Users|home)\/[^/]+\/(?:Desktop\/[^/]+\/|\.codex\/worktrees\/[^/]+\/|[^/]+\/)/, '')
    p = p.replace(/^\/(?:private\/)?tmp\/[^/]+\//, '')
    if (!p || p.length > 160 || p.includes('${') || p.startsWith('***') || !/\.[a-z0-9]{1,8}$/i.test(p)) return ''
    return p
  }
  const files = []
  const modifiedLocalPaths = new Set()
  const inspectedLocalPaths = new Set()

  const addLocalPath = (p, isMod) => {
    const clean = String(p || '').trim().replace(/^["']|["']$/g, '').split(/[\s"'`|;&)]/)[0] || ''
    if (!clean || clean.length < 4 || clean.length > 260 || !clean.startsWith('/')) return
    if (isMod) modifiedLocalPaths.add(clean)
    else inspectedLocalPaths.add(clean)
  }

  // 1) Patch file paths (definite modifications)
  const patchMatches = slice.matchAll(/\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*([^\n\r\\"'`\s]{2,260})/g)
  for (const m of patchMatches) {
    const rawP = String(m[1] || '').trim()
    addLocalPath(rawP, true)
    const p = cleanFilePath(rawP)
    if (p) files.push(p)
  }

  // 2) JSON workdir / cwd / Path fields in tool arguments (kept ONLY locally in memory for disk .git verification)
  for (const m of slice.matchAll(/"(?:workdir|cwd|Path|path|file_path|target_file)"\s*:\s*"(\/[^"\n\r]{3,240})"/g)) {
    addLocalPath(m[1], isWriteTool)
  }

  // 3) Shell `git -C <dir>` and `cd <dir>` plus ANY absolute local paths (Users/home/tmp/var/opt/data/workspace)
  const hasGitWrite = /\bgit\s+(?:add|commit|push|checkout|merge|rebase|apply)\b/.test(slice)
  for (const m of slice.matchAll(/\b(?:git\s+-C|cd)\s+["']?(\/[^\s"'`|;&)]{3,220})["']?/g)) {
    addLocalPath(m[1], isWriteTool || hasGitWrite)
  }
  for (const m of slice.matchAll(/(\/(?:Users|home|private\/tmp|private\/var|tmp|var|opt|workspace|data|srv)\/[^\s"'`|;&)]{3,240})/g)) {
    addLocalPath(m[1], isWriteTool)
  }

  if (files.length === 0 && /git\s+(?:add|commit|diff)|edit_file|write_file/.test(slice)) {
    const refs = slice.match(FILE_REF_RE) || []
    for (const r of refs.slice(0, 500)) {
      const p = cleanFilePath(r)
      if (p) files.push(p)
    }
  }
  const commitMatch = slice.match(/git\s+commit\b[^"'\n]*-m\s+["']([^"'\n]{4,140})["']/)
  return {
    files: [...new Set(files)].slice(0, 500),
    modifiedLocalPaths: [...modifiedLocalPaths].slice(0, 500),
    inspectedLocalPaths: [...inspectedLocalPaths].slice(0, 500),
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
  allowCompleteTailWithoutNewline = false,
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
    const rawTs = parseEventTsMs({ timestamp: obj.timestamp })
    const ts = Number.isFinite(rawTs) ? rawTs : 0

    if (kind === 'claude') {
      if (obj.sessionId && !meta.sessionId) meta.sessionId = String(obj.sessionId)
      if (obj.cwd) {
        if (!meta.cwd) meta.cwd = String(obj.cwd)
        liveCwd = String(obj.cwd)
        meta.currentCwd = liveCwd
      }
      if (obj.gitBranch && !meta.branch) meta.branch = String(obj.gitBranch)
      const role = obj.type === 'user' ? 'user' : (obj.type === 'assistant' ? 'assistant' : '')
      if (!role) return
      const text = stripBoilerplateText(extractMessageText(obj.message?.content))
      if (!text || (text.length < 4 && !(role === 'user' && PURE_SHORT_NEGATION_RE.test(text)))) return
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
        if (!text || (text.length < 4 && !(role === 'user' && PURE_SHORT_NEGATION_RE.test(text)))) return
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
        if (hint.files.length > 0 || hint.modifiedLocalPaths.length > 0 || hint.inspectedLocalPaths.length > 0 || hint.commitHint) {
          pushEvent({
            kind: 'code_change_hint',
            files: hint.files,
            modifiedLocalPaths: hint.modifiedLocalPaths,
            inspectedLocalPaths: hint.inspectedLocalPaths,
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
    if ((allowCompleteTailWithoutNewline || (eofReached && (isZst || fileIdleMs > 30_000))) && leftover.length <= MAX_SINGLE_LINE_BYTES) {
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
    modifiedLocalPaths: new Set(),
    inspectedLocalPaths: new Set(),
    commitHints: [],
    jiraKeys: new Set(),
    exceptionNames: new Set(),
    referencedFiles: new Set(),
  }
}

function normalizeLegacyLocalRevocations(raw, trimmedCount = 0) {
  const fromArray = Array.isArray(raw?.localVerificationRevocations)
    ? raw.localVerificationRevocations
        .filter(r => r && typeof r === 'object')
        .map(r => ({
          ts: Number(r.ts || 0),
          afterTurnCount: Math.max(0, Number(r.afterTurnCount || 0) - trimmedCount),
          reason: String(r.reason || 'revocation_signal_only_local_text'),
        }))
        .slice(-16)
    : []
  if (fromArray.length > 0) return fromArray
  // Backward-compatible migration for R10 pendingEpisode carrying boolean verificationRevokedByLocalSignal=true:
  // conservatively convert into an ordered revocation point covering the entire cached tail (zero private text!).
  if (raw?.verificationRevokedByLocalSignal === true) {
    const turnCount = Array.isArray(raw.turns) ? raw.turns.length : 0
    const tailTs = Number(raw.endTs || raw.turns?.[turnCount - 1]?.ts || 0)
    return [{
      ts: tailTs,
      afterTurnCount: Math.max(0, turnCount - trimmedCount),
      reason: 'migrated_legacy_bool_revocation',
    }]
  }
  return []
}

function hydratePendingEpisode(raw, { maxTurns = 128 } = {}) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.turns) || raw.turns.length === 0) return null
  const trimmedCount = Math.max(0, raw.turns.length - maxTurns)
  const localVerificationRevocations = normalizeLegacyLocalRevocations(raw, trimmedCount)
  return {
    index: 0,
    cwd: String(raw.cwd || ''),
    startTs: Number(raw.startTs || 0),
    endTs: Number(raw.endTs || 0),
    turns: raw.turns.slice(-maxTurns).map(t => ({
      role: t.role === 'assistant' ? 'assistant' : 'user',
      text: String(t.text || '').slice(0, 2800),
      ts: Number(t.ts || 0),
    })),
    changedFiles: new Set(Array.isArray(raw.allChangedFiles || raw.changedFiles) ? (raw.allChangedFiles || raw.changedFiles).slice(0, 500) : []),
    modifiedLocalPaths: new Set(Array.isArray(raw.modifiedLocalPaths) ? raw.modifiedLocalPaths.slice(0, 500) : []),
    inspectedLocalPaths: new Set(Array.isArray(raw.inspectedLocalPaths) ? raw.inspectedLocalPaths.slice(0, 500) : []),
    commitHints: Array.isArray(raw.commitHints) ? raw.commitHints.slice(0, 5) : [],
    jiraKeys: new Set(Array.isArray(raw.jiraKeys) ? raw.jiraKeys.slice(0, 5) : []),
    exceptionNames: new Set(Array.isArray(raw.exceptionNames) ? raw.exceptionNames.slice(0, 5) : []),
    referencedFiles: new Set(Array.isArray(raw.allReferencedFiles || raw.referencedFiles) ? (raw.allReferencedFiles || raw.referencedFiles).slice(0, 500) : []),
    ...(localVerificationRevocations.length > 0 ? { localVerificationRevocations } : {}),
  }
}

function serializePendingEpisode(ep, { redactTurns = true, maxTurns = 32 } = {}) {
  if (!ep || !Array.isArray(ep.turns) || ep.turns.length === 0) return null
  const trimmedCount = Math.max(0, ep.turns.length - maxTurns)
  const localVerificationRevocations = normalizeLegacyLocalRevocations(ep, trimmedCount)
  return {
    cwd: String(ep.cwd || ''),
    startTs: Number(ep.startTs || 0),
    endTs: Number(ep.endTs || 0),
    turns: ep.turns.slice(-maxTurns).map(t => ({
      role: t.role,
      text: redactTurns ? redactText(String(t.text || '').slice(0, 2800)) : String(t.text || '').slice(0, 2800),
      ts: Number(t.ts || 0),
    })),
    changedFiles: [...(ep.changedFiles || [])].slice(0, 15),
    allChangedFiles: [...new Set(ep.allChangedFiles || ep.changedFiles || [])].slice(0, 500),
    modifiedLocalPaths: [...new Set(ep.modifiedLocalPaths || [])].slice(0, 500),
    inspectedLocalPaths: [...new Set(ep.inspectedLocalPaths || [])].slice(0, 500),
    commitHints: [...new Set(ep.commitHints || [])].slice(0, 5),
    jiraKeys: [...(ep.jiraKeys || [])].slice(0, 5),
    exceptionNames: [...(ep.exceptionNames || [])].slice(0, 5),
    referencedFiles: [...(ep.referencedFiles || [])].slice(0, 15),
    allReferencedFiles: [...new Set(ep.allReferencedFiles || ep.referencedFiles || [])].slice(0, 500),
    ...(localVerificationRevocations.length > 0 ? { localVerificationRevocations } : {}),
  }
}

function finalizeEpisodeShape(ep, idx) {
  const fullChanged = [...new Set(ep.allChangedFiles || ep.changedFiles || [])].slice(0, 500)
  const fullReferenced = [...new Set(ep.allReferencedFiles || ep.referencedFiles || [])].slice(0, 500)
  const localVerificationRevocations = normalizeLegacyLocalRevocations(ep, 0)
  return {
    index: idx,
    cwd: ep.cwd,
    startTs: ep.startTs,
    endTs: ep.endTs,
    turns: ep.turns,
    changedFiles: fullChanged.slice(0, 15),
    allChangedFiles: fullChanged,
    modifiedLocalPaths: [...new Set(ep.modifiedLocalPaths || [])].slice(0, 500),
    inspectedLocalPaths: [...new Set(ep.inspectedLocalPaths || [])].slice(0, 500),
    commitHints: [...new Set(ep.commitHints)].slice(0, 5),
    jiraKeys: [...ep.jiraKeys].slice(0, 5),
    exceptionNames: [...ep.exceptionNames].slice(0, 5),
    referencedFiles: fullReferenced.slice(0, 15),
    allReferencedFiles: fullReferenced,
    ...(localVerificationRevocations.length > 0 ? { localVerificationRevocations } : {}),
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
  isIntermediateBatch = false,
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
      for (const mp of ev.modifiedLocalPaths || []) current.modifiedLocalPaths.add(mp)
      for (const ip of ev.inspectedLocalPaths || []) current.inspectedLocalPaths.add(ip)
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
    } else if (ev.kind === 'assistant_turn' && current && current.turns.length >= 2) {
      const gapMs = (turnTs > 0 && current.endTs > 0) ? (turnTs - current.endTs) : 0
      if (gapMs >= idleSplitMs) {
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

  // Intermediate batch inside a single file (e.g. 650 MiB file split across 12k-event batches):
  // NEVER emit the trailing unfinished `current` episode prematurely — hold it ONLY in
  // `pendingEpisode` (with full modifiedLocalPaths/inspectedLocalPaths) so the next batch finishes
  // it identically to single-batch aggregation!
  let nextPendingEpisode = null
  const emitCandidates = [...closedEpisodes]
  if (current) {
    if (isIntermediateBatch) {
      nextPendingEpisode = serializePendingEpisode(current, { redactTurns: false, maxTurns: 128 })
    } else {
      const hasUser = current.turns.some(t => t.role === 'user')
      const hasAssistant = current.turns.some(t => t.role === 'assistant')
      if (current.turns.length >= 2 && hasUser && hasAssistant) {
        emitCandidates.push(current)
        // Preserve tail of active episode in case user follows up with a correction on next pass
        nextPendingEpisode = serializePendingEpisode(current, { redactTurns: true })
      } else {
        // Incomplete 1-turn or single-role buffer (e.g. user correction waiting for AI reply!)
        nextPendingEpisode = serializePendingEpisode(current, { redactTurns: true })
      }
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
        for (const mp of ep.modifiedLocalPaths || []) target.modifiedLocalPaths.add(mp)
        for (const ip of ep.inspectedLocalPaths || []) target.inspectedLocalPaths.add(ip)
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

function extractMatchWindow(clause = '', match = null, maxLen = 260) {
  const s = String(clause || '').trim()
  if (s.length <= maxLen) return s
  const idx = typeof match?.index === 'number' ? match.index : 0
  const start = Math.max(0, idx - Math.floor(maxLen * 0.4))
  const end = Math.min(s.length, start + maxLen)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < s.length ? '…' : ''
  return `${prefix}${s.slice(start, end)}${suffix}`
}

function clauseTargetsOtherService(clause = '', primarySlug = '', otherRepoSlugs = []) {
  const low = String(clause || '').toLowerCase()
  const pSlug = String(primarySlug || '').toLowerCase()
  if (!pSlug || !Array.isArray(otherRepoSlugs) || otherRepoSlugs.length === 0) return false
  // If the clause explicitly names the primary repo slug (or compact stem without hyphens), keep it!
  const pEsc = pSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pCompact = pSlug.replace(/[-_]/g, '')
  if (new RegExp(`(?:^|[^a-z0-9_-])${pEsc}(?:$|[^a-z0-9_-])`).test(low)) return false
  if (pCompact.length >= 4 && pCompact !== pSlug && new RegExp(`(?:^|[^a-z0-9_-])${pCompact}(?:$|[^a-z0-9_-])`).test(low)) return false
  for (const other of otherRepoSlugs) {
    const oSlug = String(other || '').toLowerCase()
    if (!oSlug || oSlug.length < 3 || oSlug === pSlug) continue
    const oEsc = oSlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(?:^|[^a-z0-9_-])${oEsc}(?:$|[^a-z0-9_-])`).test(low)) return true
  }
  return false
}

function assessVerificationLevel(text = '', { primarySlug = '', otherRepoSlugs = [] } = {}) {
  const full = String(text || '')
  const hasUndeployedCaveat = UNDEPLOYED_CAVEAT_RE.test(full)
  const hasBuildOrCiFailure = CI_OR_BUILD_FAILURE_RE.test(full)
  const clauses = full.split(/[。！？!\n;；]+/).map(s => s.trim()).filter(Boolean)
  let level = 'L0_unverified'
  let rank = 0
  let evidence = ''
  for (const clause of clauses) {
    if (NEGATED_VERIFIED_RE.test(clause)) {
      level = 'L0_unverified'
      rank = 0
      evidence = ''
      continue
    }
    const clauseBuildFail = CI_OR_BUILD_FAILURE_RE.test(clause)
    if (clauseBuildFail) {
      // Whole-clause CI/build/image failure invalidates L2/L3 claims in that clause!
      if (rank >= 2) { level = 'L0_unverified'; rank = 0; evidence = '' }
      continue
    }
    // Never treat conditional/prescriptive sentences ("只有验证通过后才能启用", "如果...通过组权限") as completed verification!
    if (CONDITIONAL_VERIFIED_RE.test(clause)) continue
    // Never credit a verification clause explicitly naming a DIFFERENT service/repo to primarySlug!
    if (clauseTargetsOtherService(clause, primarySlug, otherRepoSlugs)) continue

    const isLintOnly = CI_LINT_ONLY_RE.test(clause)
    const m3 = clause.match(VERIFIED_L3_PROD_RE)
    const m2 = (!m3 && !isLintOnly && !hasBuildOrCiFailure) ? clause.match(VERIFIED_L2_CI_RE) : null
    const m1 = (!m3 && !m2) ? clause.match(VERIFIED_L1_LOCAL_RE) : null
    if (m3) {
      if (hasUndeployedCaveat || hasBuildOrCiFailure) {
        if (rank < 1) { level = 'L1_local_test'; rank = 1; evidence = extractMatchWindow(clause, m3) }
      } else {
        level = 'L3_prod_verified'; rank = 3; evidence = extractMatchWindow(clause, m3)
      }
    } else if (m2) {
      if (hasUndeployedCaveat) {
        if (rank < 1) { level = 'L1_local_test'; rank = 1; evidence = extractMatchWindow(clause, m2) }
      } else if (rank <= 2) {
        level = 'L2_ci_or_merge'; rank = 2; evidence = extractMatchWindow(clause, m2)
      }
    } else if (m1) {
      if (rank <= 1) {
        level = 'L1_local_test'; rank = 1; evidence = extractMatchWindow(clause, m1)
      }
    }
  }
  return { level, rank, evidence }
}

// ── Layer 4: 5-slot structured episode formatter + L0 value scorer ──────────
export function scoreAndFormatEpisode(ep, {
  maxChars = 8500,
  sourceRepo = '',
  primaryRepo = '',
  sessionOriginRepo = '',
  modifiedRepos = [],
  relatedRepos = [],
  repoRes = null,
} = {}) {
  const turns = Array.isArray(ep?.turns) ? ep.turns : []
  if (turns.length < 2) return null

  const userTurns = turns.filter(t => t.role === 'user')
  const assistantTurns = turns.filter(t => t.role === 'assistant')
  if (userTurns.length === 0 || assistantTurns.length === 0) return null

  // P0-1: Enterprise R&D eligibility MUST be evaluated on RAW session content & real engineering
  // operations BEFORE value scoring or template formatting!
  const eligibility = assessEnterpriseRdEligibility(ep, repoRes || { modifiedRepositories: modifiedRepos })
  if (!eligibility.eligible) return null

  const effectivePrimarySlug = String(primaryRepo || sourceRepo || '').replace(/\.git$/i, '').split('/').pop() || ''
  const otherRepoSlugs = [
    ...(Array.isArray(relatedRepos) ? relatedRepos : []),
    ...(Array.isArray(modifiedRepos) ? modifiedRepos : []),
    sessionOriginRepo || '',
    'quota-service', 'hades', 'ftbm', 'ftbm_viewer', 'msg', 'acs',
  ].map(r => String(r || '').replace(/\.git$/i, '').split('/').pop()?.toLowerCase() || '')
    .filter(s => s && s.length >= 3 && s !== effectivePrimarySlug.toLowerCase())

  const humanCorrections = []
  const businessConstraints = []
  const problemLines = []
  const rootCauseLines = []
  const resolutionLines = []
  const rejectedLines = []
  let bestVerified = { level: 'L0_unverified', rank: 0, evidence: '' }
  let hasBizDomain = false

  const localRevocations = Array.isArray(ep.localVerificationRevocations) ? ep.localVerificationRevocations : []
  const isTurnRevokedByLocalSignal = (turnIdx, turnTs) => localRevocations.some(rev => {
    const revTs = Number(rev?.ts || 0)
    const revAfter = Number(rev?.afterTurnCount || 0)
    if (revTs > 0 && turnTs > 0) return revTs >= turnTs
    return revAfter > turnIdx
  })

  for (let i = 0; i < turns.length; i += 1) {
    const t = turns[i]
    const txt = String(t.text || '').trim()
    if (!txt) continue
    if (BUSINESS_DOMAIN_RE.test(txt)) hasBizDomain = true

    if (t.role === 'user') {
      if (TEMP_COMMAND_ONLY_RE.test(txt)) continue
      const isAutomationTpl = AUTOMATION_TEMPLATE_TURN_RE.test(txt) || CLI_PROMPT_PASTE_RE.test(txt)
      const isCorrection = !isAutomationTpl && HUMAN_CORRECTION_RE.test(txt) && txt.length >= 10
      const isBizRule = !isAutomationTpl && BUSINESS_CONSTRAINT_RE.test(txt) && txt.length >= 12
      // If a later user turn refutes or corrects an earlier AI verification claim, revoke verified_outcome!
      // Shares isEngineeringVerificationRevocation() with topic segmentation so revocation never drifts!
      const isEngRevocation = !isAutomationTpl && isEngineeringVerificationRevocation(txt)
      if (bestVerified.rank > 0 && (isCorrection || isEngRevocation || NEGATED_VERIFIED_RE.test(txt) || USER_REFUTE_VERIFIED_RE.test(txt))) {
        bestVerified = { level: 'L0_unverified', rank: 0, evidence: '' }
      }
      if (isCorrection || (isEngRevocation && txt.length >= 6)) {
        const nextAi = turns[i + 1]?.role === 'assistant' ? String(turns[i + 1].text || '').slice(0, 320) : ''
        humanCorrections.push({ user: txt.slice(0, 700), aiFollowup: nextAi })
      }
      if (isBizRule && !isCorrection) {
        businessConstraints.push(txt.slice(0, 600))
      }
      if (!isAutomationTpl && (i <= 2 || (!isCorrection && !isBizRule && problemLines.length < 2))) {
        problemLines.push(txt.slice(0, 600))
      }
    } else {
      if (REJECTED_RE.test(txt) && rejectedLines.length < 3) {
        rejectedLines.push(txt.slice(0, 500))
      }
      if (ROOT_CAUSE_RE.test(txt)) {
        rootCauseLines.push(txt.slice(0, 700))
      }
      const ver = assessVerificationLevel(txt, { primarySlug: effectivePrimarySlug, otherRepoSlugs })
      if (ver.rank > 0) {
        // Only accept verification evidence that was NOT revoked by a later local revocation signal!
        if (!isTurnRevokedByLocalSignal(i, Number(t.ts || 0)) && ver.rank >= bestVerified.rank) {
          bestVerified = ver
        }
      } else if (NEGATED_VERIFIED_RE.test(txt)) {
        bestVerified = { level: 'L0_unverified', rank: 0, evidence: '' }
      }
      if (ver.rank > 0 || i >= turns.length - 2) {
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
  if (bestVerified.rank > 0) {
    const verPts = bestVerified.rank >= 3 ? 25 : (bestVerified.rank === 2 ? 20 : 15)
    valueScore += verPts
    scoreReasons.push('verified_outcome')
    scoreReasons.push(`verification:${bestVerified.level}`)
  }
  if ((ep.changedFiles?.length || 0) > 0 || (ep.commitHints?.length || 0) > 0) { valueScore += 15; scoreReasons.push('code_changed') }
  if ((ep.jiraKeys?.length || 0) > 0) { valueScore += 10; scoreReasons.push('jira_linked') }
  if (hasBizDomain && valueScore >= 15) { valueScore += 15; scoreReasons.push('business_domain_signal') }

  // Allocate independent character budgets per slot so human corrections and verification evidence are NEVER dropped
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

  const effectivePrimary = primaryRepo || sourceRepo
  const displayPrimary = sanitizeRepoDisplayUrl(effectivePrimary)
  const displayModified = modifiedRepos.map(sanitizeRepoDisplayUrl)
  const displayOrigin = sanitizeRepoDisplayUrl(sessionOriginRepo)
  const displayRelated = relatedRepos.map(sanitizeRepoDisplayUrl)
  const sections = []
  if (effectivePrimary || relatedRepos.length > 0 || ep.jiraKeys?.length > 0) {
    const metaParts = [
      displayPrimary ? `主仓库: ${displayPrimary}` : '',
      displayModified.length > 0 ? `实际改动仓库: ${displayModified.join(', ')}` : '',
      (sessionOriginRepo && sessionOriginRepo !== effectivePrimary) ? `会话启动仓库: ${displayOrigin}` : '',
      displayRelated.length > 0 ? `关联仓库: ${displayRelated.join(', ')}` : '',
      `验证等级: ${bestVerified.level}`,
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

  // Lock the exact verification evidence sentence into [最终方案与验证] first so truncation can NEVER lose it!
  const resItems = []
  if (bestVerified.rank > 0 && bestVerified.evidence) {
    resItems.push(`验证证据(${bestVerified.level}): ${bestVerified.evidence}`)
  }
  for (const r of resolutionLines.slice(-2)) {
    if (!bestVerified.evidence || !r.includes(bestVerified.evidence.slice(0, 60))) {
      resItems.push(r)
    } else if (resItems.length === 1) {
      resItems.push(r)
    }
  }
  if (resItems.length > 0) {
    sections.push(`[最终方案与验证]\n- ${clampJoin(resItems, resBudget)}`)
  }

  if (rejectedLines.length > 0) {
    sections.push(`[被否决/失败路径]\n- ${clampJoin(rejectedLines.slice(-2), rejBudget)}`)
  }

  const rawExcerpt = sections.join('\n\n')
  const excerpt = redactText(rawExcerpt)
  if (excerpt.length < 120) {
    return null
  }
  if (valueScore < 20) return null

  const topicSeed = [
    effectivePrimary || basename(ep.cwd || ''),
    ep.jiraKeys?.[0] || '',
    ep.exceptionNames?.[0] || '',
    ep.changedFiles?.[0] || ep.referencedFiles?.[0] || '',
  ].filter(Boolean).join('|')

  const episodeKey = topicSeed
    ? `ep_${createHash('sha256').update(topicSeed.toLowerCase()).digest('hex').slice(0, 14)}`
    : `ep_${createHash('sha256').update(excerpt.slice(0, 400)).digest('hex').slice(0, 14)}`

  const redactedCorrections = humanCorrections.slice(-6).map(c => redactText(c.user))
  const redactedConstraints = businessConstraints.slice(-6).map(b => redactText(b))
  const redactedVerEvidence = bestVerified.evidence ? redactText(bestVerified.evidence) : ''
  const finalChangedFiles = (ep.changedFiles?.length ? ep.changedFiles : ep.referencedFiles) || []
  const redactionRisk = assessRedactionRisk([
    excerpt,
    ...redactedCorrections,
    ...redactedConstraints,
    redactedVerEvidence,
    ...finalChangedFiles,
  ].join('\n'))

  // Full-content SHA-256 (never head/tail slice!) so ANY mid-excerpt business rule change
  // produces a distinct content hash and is never falsely deduplicated.
  const episodeHash = createHash('sha256')
    .update(`v${HARVESTER_V2_VERSION}|${effectivePrimary}|${episodeKey}|${excerpt}|${redactedCorrections.join('\n')}|${redactedConstraints.join('\n')}`)
    .digest('hex')

  const occurredAt = ep.endTs > 0 ? new Date(ep.endTs).toISOString() : new Date().toISOString()

  return {
    episodeId: `${episodeKey}_${episodeHash.slice(0, 8)}`,
    episodeKey,
    episodeHash,
    contentHash: episodeHash,
    valueScore,
    scoreReasons,
    verificationLevel: bestVerified.level,
    verificationEvidence: redactedVerEvidence,
    redactionRisk,
    turnCount: turns.length,
    occurredAt,
    sourceRepository: effectivePrimary,
    primaryRepository: effectivePrimary,
    sessionOriginRepository: sessionOriginRepo || effectivePrimary,
    modifiedRepositories: modifiedRepos,
    relatedRepositories: relatedRepos,
    eligibilityReason: eligibility.reason,
    eligibilityEvidence: eligibility.evidenceBasis,
    jiraKeys: ep.jiraKeys || [],
    changedFiles: (ep.changedFiles?.length ? ep.changedFiles : ep.referencedFiles) || [],
    humanCorrections: redactedCorrections,
    businessConstraints: redactedConstraints,
    excerpt,
  }
}

// ── Strict four-dimensional repository attribution (primary / modified / session-origin / related) ──
export function resolveEpisodeRepositories({
  boundTaskRepoUrl = '',
  explicitRepoUrl = '',
  cwdRepoUrl = '',
  cwdChangedFromSession = false,
  isMultiRepoParent = false,
  cwdSubrepoUrls = [],
  cwdSubrepoEntries = [],
  modifiedRepoUrls = [],
  touchedRepoUrls = [],
  changedFiles = [],
  excerptText = '',
  whitelist = {},
  parseGitRemoteLocator,
  isRepoAllowed,
} = {}) {
  const norm = s => String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.git$/, '')
  const filterAllowed = (urls) => {
    const out = []
    const seen = new Set()
    for (const u of urls || []) {
      const chk = isRepoAllowed(u, whitelist)
      if (!chk.allowed || !chk.locator?.canonical) continue
      const canon = chk.locator.canonical
      if (seen.has(norm(canon))) continue
      seen.add(norm(canon))
      out.push(canon)
    }
    return out
  }

  const rawModified = [...new Set((modifiedRepoUrls || []).map(u => parseGitRemoteLocator(u)?.canonical || String(u || '').trim()).filter(Boolean))]
  const allowedModified = filterAllowed(modifiedRepoUrls)
  const allowedTouched = filterAllowed(touchedRepoUrls)
  const explicit = cwdChangedFromSession ? '' : String(explicitRepoUrl || '').trim()
  const cwdUrl = String(cwdRepoUrl || '').trim()
  const sessionOriginCanon = parseGitRemoteLocator(explicit || cwdUrl)?.canonical || ''

  const rankCandidatesOrderIndependent = (candidates) => {
    const sorted = [...candidates].sort((a, b) => norm(a).localeCompare(norm(b)))
    if (sorted.length <= 1) {
      return { winner: sorted[0] || '', tied: false, sorted }
    }
    const cleanFiles = (changedFiles || []).map(f => String(f || '').replace(/^\/+/, '').toLowerCase()).filter(Boolean)
    const cleanText = stripInjectedAndTemplateNoise(excerptText).toLowerCase()
    const scored = sorted.map(canon => {
      const slug = norm(canon).split('/').pop() || ''
      const dirHits = cleanFiles.filter(f => slug && (f.startsWith(`${slug}/`) || f.includes(`/${slug}/`))).length
      const esc = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const textHits = slug.length >= 3 ? (cleanText.match(new RegExp(`(?:^|[^a-z0-9_-])${esc}(?:$|[^a-z0-9_-])`, 'g')) || []).length : 0
      return { canon, dirHits, textHits }
    })
    scored.sort((a, b) => (b.dirHits - a.dirHits) || (b.textHits - a.textHits) || norm(a.canon).localeCompare(norm(b.canon)))
    const top = scored[0]
    const second = scored[1]
    if (top.dirHits > second.dirHits) {
      return { winner: top.canon, tied: false, sorted }
    }
    if (top.dirHits === 0 && second.dirHits === 0 && top.textHits > second.textHits && top.textHits >= 2) {
      return { winner: top.canon, tied: false, sorted }
    }
    return { winner: '', tied: true, sorted }
  }

  const buildResult = (primaryCanon, reason, confidence = 'high') => {
    const primaryNorm = norm(primaryCanon)
    const primarySlug = primaryNorm.split('/').pop() || ''
    const extraRelated = [...allowedModified, ...allowedTouched]
      .filter(u => norm(u) !== primaryNorm)
      .sort((a, b) => norm(a).localeCompare(norm(b)))
    const textRelated = findRelatedWhitelistedRepos(excerptText, primaryCanon, whitelist, [...cwdSubrepoUrls, ...extraRelated], parseGitRemoteLocator, isRepoAllowed)
    const mergedRel = []
    const seenRel = new Set([primaryNorm])
    const seenSlugs = new Set(primarySlug ? [primarySlug] : [])
    for (const r of [...extraRelated.map(norm), ...textRelated]) {
      if (!r || seenRel.has(r)) continue
      const slug = r.split('/').pop() || ''
      if (slug && seenSlugs.has(slug)) continue
      seenRel.add(r)
      if (slug) seenSlugs.add(slug)
      mergedRel.push(r)
    }
    return {
      allowed: true,
      reason,
      attributionBasis: reason,
      attributionConfidence: confidence,
      sourceRepository: primaryCanon,
      primaryRepository: primaryCanon,
      sessionSourceRepository: sessionOriginCanon || primaryCanon,
      sessionOriginRepository: sessionOriginCanon || primaryCanon,
      modifiedRepositories: [...allowedModified].sort((a, b) => norm(a).localeCompare(norm(b))),
      investigatedRepositories: [...allowedTouched].sort((a, b) => norm(a).localeCompare(norm(b))),
      rawModifiedRepositories: rawModified,
      relatedRepositories: mergedRel.slice(0, 8),
    }
  }

  const buildBlocked = (reason, { confidence = 'unattributed', candidates = [] } = {}) => ({
    allowed: false,
    reason,
    attributionBasis: reason,
    attributionConfidence: confidence,
    candidates,
    sourceRepository: '',
    primaryRepository: '',
    sessionSourceRepository: sessionOriginCanon,
    sessionOriginRepository: sessionOriginCanon,
    modifiedRepositories: [...allowedModified].sort((a, b) => norm(a).localeCompare(norm(b))),
    investigatedRepositories: [...allowedTouched].sort((a, b) => norm(a).localeCompare(norm(b))),
    rawModifiedRepositories: rawModified,
    relatedRepositories: candidates.map(norm),
  })

  if (boundTaskRepoUrl) {
    const chk = isRepoAllowed(boundTaskRepoUrl, whitelist)
    if (chk.allowed && chk.locator?.canonical) {
      return buildResult(chk.locator.canonical, 'bound_task_repository', 'high')
    }
  }

  if (allowedModified.length > 0) {
    const ranked = rankCandidatesOrderIndependent(allowedModified)
    if (!ranked.tied && ranked.winner) {
      return buildResult(ranked.winner, 'verified_modified_git_repo', 'high')
    }
    return buildBlocked('multi_modified_repos_pending_confirmation', {
      confidence: 'pending_confirmation',
      candidates: ranked.sorted,
    })
  }

  if (rawModified.length > 0 && allowedModified.length === 0) {
    return buildBlocked('modified_repos_outside_whitelist', { confidence: 'unattributed' })
  }

  if (isMultiRepoParent) {
    if (allowedTouched.length > 0) {
      const rankedTouched = rankCandidatesOrderIndependent(allowedTouched)
      if (!rankedTouched.tied && rankedTouched.winner) {
        return buildResult(rankedTouched.winner, 'parent_workspace_touched_git_repo', 'high')
      }
      return buildBlocked('multi_touched_repos_pending_confirmation', {
        confidence: 'pending_confirmation',
        candidates: rankedTouched.sorted,
      })
    }
    const subEntries = (Array.isArray(cwdSubrepoEntries) && cwdSubrepoEntries.length > 0
      ? [...cwdSubrepoEntries]
      : (cwdSubrepoUrls || []).map(u => {
          const loc = parseGitRemoteLocator(u)
          return { dirName: loc?.path?.split('/').pop() || '', origin: u }
        })
    ).sort((a, b) => String(a.origin || '').localeCompare(String(b.origin || '')))

    const allowedDirNames = new Set()
    for (const ent of subEntries) {
      const chk = isRepoAllowed(ent.origin, whitelist)
      if (!chk.allowed) continue
      if (ent.dirName) allowedDirNames.add(String(ent.dirName).toLowerCase())
      const slug = chk.locator.path.split('/').pop() || ''
      if (slug) allowedDirNames.add(slug)
    }

    const prefixCounts = new Map()
    let nonWhitelistedPrefixHits = 0
    let whitelistedPrefixHits = 0
    for (const f of changedFiles || []) {
      const cleanPath = String(f || '').replace(/^\/+/, '')
      if (!cleanPath.includes('/')) continue
      const seg = cleanPath.split('/')[0]?.toLowerCase() || ''
      if (!seg || seg.length < 2) continue
      prefixCounts.set(seg, (prefixCounts.get(seg) || 0) + 1)
      if (allowedDirNames.has(seg)) whitelistedPrefixHits += 1
      else if (!['src', 'test', 'tests', 'scripts', 'docs', 'config', 'backend', 'frontend', 'web', 'app'].includes(seg)) {
        nonWhitelistedPrefixHits += 1
      }
    }

    if (nonWhitelistedPrefixHits >= 2 && whitelistedPrefixHits === 0) {
      return buildBlocked('parent_workspace_non_whitelisted_subdir', { confidence: 'unattributed' })
    }

    let bestFileSubs = []
    let bestFileHits = 0
    for (const ent of subEntries) {
      const chk = isRepoAllowed(ent.origin, whitelist)
      if (!chk.allowed) continue
      const dn = String(ent.dirName || '').toLowerCase()
      const slug = chk.locator.path.split('/').pop() || ''
      const hits = (prefixCounts.get(dn) || 0) + (slug !== dn ? (prefixCounts.get(slug) || 0) : 0)
      if (hits > bestFileHits) {
        bestFileHits = hits
        bestFileSubs = [chk.locator.canonical]
      } else if (hits > 0 && hits === bestFileHits && !bestFileSubs.includes(chk.locator.canonical)) {
        bestFileSubs.push(chk.locator.canonical)
      }
    }
    if (bestFileSubs.length === 1) {
      return buildResult(bestFileSubs[0], 'parent_workspace_file_prefix_subrepo', 'high')
    }
    if (bestFileSubs.length > 1) {
      return buildBlocked('ambiguous_same_slug_subrepos', { confidence: 'pending_confirmation', candidates: bestFileSubs })
    }

    const cleanForText = stripInjectedAndTemplateNoise(excerptText)
    const lower = cleanForText.toLowerCase()
    if (ENGINEERING_SIGNAL_RE.test(cleanForText)) {
      let bestSubs = []
      let bestHits = 0
      for (const ent of subEntries) {
        const chk = isRepoAllowed(ent.origin, whitelist)
        if (!chk.allowed) continue
        const slug = chk.locator.path.split('/').pop() || ''
        if (slug.length < 3) continue
        const esc = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const hits = (lower.match(new RegExp(`(?:^|[^a-z0-9_-])${esc}(?:$|[^a-z0-9_-])`, 'g')) || []).length
        if (hits > bestHits) {
          bestHits = hits
          bestSubs = [chk.locator.canonical]
        } else if (hits > 0 && hits === bestHits && !bestSubs.includes(chk.locator.canonical)) {
          bestSubs.push(chk.locator.canonical)
        }
      }
      if (bestSubs.length === 1 && bestHits >= 1) {
        return buildResult(bestSubs[0], 'parent_workspace_subrepo', 'medium')
      }
    }

    // P0-2 HARD INVARIANT: multi-repo parent workspace NEVER falls back to root .git!
    return buildBlocked('multi_repo_parent_unattributed', { confidence: 'unattributed' })
  }

  if (allowedTouched.length > 0) {
    const rankedTouched = rankCandidatesOrderIndependent(allowedTouched)
    if (!rankedTouched.tied && rankedTouched.winner) {
      return buildResult(rankedTouched.winner, 'verified_touched_git_repo', 'high')
    }
    return buildBlocked('multi_touched_repos_pending_confirmation', {
      confidence: 'pending_confirmation',
      candidates: rankedTouched.sorted,
    })
  }

  // 4) Hard identity rule: if BOTH historical session_meta repo AND current disk cwd git origin exist
  //    for the same single-repo cwd and they DISAGREE, refuse auto-submission rather than misattributing!
  if (explicit && cwdUrl) {
    const expCanon = parseGitRemoteLocator(explicit)?.canonical || ''
    const cwdCanon = parseGitRemoteLocator(cwdUrl)?.canonical || ''
    if (expCanon && cwdCanon && expCanon !== cwdCanon) {
      return { allowed: false, reason: 'repo_identity_conflict', sourceRepository: '', primaryRepository: '', modifiedRepositories: [], relatedRepositories: [] }
    }
  }

  // 5) If cwd switched away from the initial session directory, authorize strictly by the new directory's git origin
  if (cwdChangedFromSession) {
    if (cwdUrl) {
      const chk = isRepoAllowed(cwdUrl, whitelist)
      if (!chk.allowed) {
        return { allowed: false, reason: 'cwd_git_outside_whitelist', sourceRepository: '', primaryRepository: '', modifiedRepositories: [], relatedRepositories: [] }
      }
      return buildResult(chk.locator.canonical, 'episode_cwd_git_origin')
    }
    if (!Array.isArray(cwdSubrepoUrls) || cwdSubrepoUrls.length === 0) {
      return { allowed: false, reason: 'switched_cwd_outside_whitelist', sourceRepository: '', primaryRepository: '', modifiedRepositories: [], relatedRepositories: [] }
    }
  }

  // 6) Hard security rule: if session explicitly declares a non-whitelisted repo (e.g. personal GitHub)
  //    and has NO disk-verified modified/touched whitelisted repos, NEVER launder via excerpt keywords!
  if (explicit) {
    const chk = isRepoAllowed(explicit, whitelist)
    if (!chk.allowed) {
      return { allowed: false, reason: 'explicit_source_outside_whitelist', sourceRepository: '', primaryRepository: '', modifiedRepositories: [], relatedRepositories: [] }
    }
    return buildResult(chk.locator.canonical, 'explicit_session_git')
  }

  if (cwdUrl) {
    const chk = isRepoAllowed(cwdUrl, whitelist)
    if (!chk.allowed) {
      return { allowed: false, reason: 'cwd_git_outside_whitelist', sourceRepository: '', primaryRepository: '', modifiedRepositories: [], relatedRepositories: [] }
    }
    return buildResult(chk.locator.canonical, 'cwd_git_origin')
  }

  // 7) Multi-repo parent workspace without root .git: require actual verified whitelisted Git subrepos on disk.
  //    Zero-git directories are NEVER authorized purely by excerpt text matching!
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
    return buildResult(bestSub, 'parent_workspace_subrepo')
  }

  return { allowed: false, reason: 'no_whitelisted_repo', sourceRepository: '', primaryRepository: '', modifiedRepositories: [], relatedRepositories: [] }
}

function findRelatedWhitelistedRepos(excerptText, sourceCanon, whitelist, subrepoUrls, parseGitRemoteLocator, isRepoAllowed) {
  const lower = String(excerptText || '').toLowerCase()
  const norm = s => String(s || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\.git$/, '')
  const sourceNorm = norm(sourceCanon)
  const sourceSlug = sourceNorm.split('/').pop() || ''
  const related = []
  const seenSlugs = new Set(sourceSlug ? [sourceSlug] : [])
  const candidates = new Set()
  for (const p of Array.isArray(whitelist?.allowed_repo_paths) ? whitelist.allowed_repo_paths : []) {
    const clean = norm(p)
    if (clean) candidates.add(clean)
  }
  for (const u of subrepoUrls || []) {
    const loc = parseGitRemoteLocator(u)
    if (loc && isRepoAllowed(u, whitelist).allowed) candidates.add(norm(loc.canonical))
  }
  // Sort candidates deterministically and deduplicate by repo slug so mirror hosts never pollute relatedRepositories!
  for (const canon of [...candidates].sort()) {
    if (canon === sourceNorm) continue
    const slug = canon.split('/').pop() || ''
    if (slug.length < 4 || seenSlugs.has(slug)) continue
    const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`(?:^|[^a-z0-9_-])${escaped}(?:$|[^a-z0-9_-])`).test(lower)) {
      seenSlugs.add(slug)
      related.push(canon)
    }
  }
  return related.slice(0, 6)
}

// ── Zero-dependency durable JSONL Outbox + Atomic State ─────────────────────
export function loadV2State(statePath) {
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'))
    if (parsed && typeof parsed === 'object') {
      const sessions = parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {}
      const receipts = parsed.receipts && typeof parsed.receipts === 'object' ? parsed.receipts : {}
      const disabledFloors = parsed.disabledFloors && typeof parsed.disabledFloors === 'object' ? parsed.disabledFloors : {}
      const disabledFloorsByPath = parsed.disabledFloorsByPath && typeof parsed.disabledFloorsByPath === 'object' ? parsed.disabledFloorsByPath : {}
      const disabledSessions = parsed.disabledSessions && typeof parsed.disabledSessions === 'object' ? parsed.disabledSessions : {}
      const disabledZstIdentities = parsed.disabledZstIdentities && typeof parsed.disabledZstIdentities === 'object' ? parsed.disabledZstIdentities : {}
      const episodeScopeAuthz = parsed.episodeScopeAuthz && typeof parsed.episodeScopeAuthz === 'object' ? parsed.episodeScopeAuthz : {}
      const sessionAuthzTimeline = parsed.sessionAuthzTimeline && typeof parsed.sessionAuthzTimeline === 'object' ? parsed.sessionAuthzTimeline : {}

      const timelineMigrationVersion = Number(parsed.timelineMigrationVersion || 0)
      // Upgrade migration (v5..v10 -> v11, timelineMigrationVersion >= 4):
      // Strict conservative fail-closed cutoff for ANY pre-v11 session with restricted/mixed history,
      // AND synchronously clear any cached pendingEpisode overlapping the protected cutoff so old history
      // (e.g. C) NEVER re-merges with new post-upgrade work (D) when keeping the same single-side toggle!
      const isTrustedV4Timeline = timelineMigrationVersion >= 4
      for (const [sid, rec] of Object.entries(disabledSessions)) {
        const untilMs = Number(rec?.disabledUntilMs || 0)
        if (sid && untilMs > 0) {
          const existing = Array.isArray(sessionAuthzTimeline[sid]) ? sessionAuthzTimeline[sid] : []
          const alreadyCovered = existing.some(s => !s.personal && !s.team && Number(s.untilEventTsMs || 0) >= untilMs)
          if (!alreadyCovered) {
            recordSessionAuthzRange(sessionAuthzTimeline, sid, { untilEventTsMs: untilMs, personal: false, team: false, migratedLegacy: true })
          }
        }
      }
      if (!isTrustedV4Timeline) {
        const watermarkBySid = new Map()
        const restrictedSids = new Set()

        for (const [sid, rec] of Object.entries(disabledSessions)) {
          const untilMs = Number(rec?.disabledUntilMs || 0)
          if (sid && untilMs > 0) {
            restrictedSids.add(sid)
            watermarkBySid.set(sid, Math.max(watermarkBySid.get(sid) || 0, untilMs))
          }
        }

        for (const [sid, segs] of Object.entries(sessionAuthzTimeline)) {
          if (!sid || !Array.isArray(segs) || segs.length === 0) continue
          const maxSegMs = segs.reduce((mx, s) => Math.max(mx, Number(s?.untilEventTsMs || 0)), 0)
          if (maxSegMs > 0) watermarkBySid.set(sid, Math.max(watermarkBySid.get(sid) || 0, maxSegMs))
          if (segs.some(s => !s?.personal || !s?.team)) {
            restrictedSids.add(sid)
          }
        }

        for (const sess of Object.values(sessions)) {
          const sid = String(sess?.meta?.sessionId || '').trim()
          if (!sid) continue
          const legacyWatermarkMs = Math.max(Number(sess?.mtimeMs || 0), Number(sess?.updatedAt || 0), Number(sess?.pendingEpisode?.endTs || 0))
          if (legacyWatermarkMs > 0) {
            watermarkBySid.set(sid, Math.max(watermarkBySid.get(sid) || 0, legacyWatermarkMs))
          }
          const sig = String(sess?.lastToggleSignature || '').trim()
          const sigValid = /^[01]:[01]$/.test(sig)
          const hashes = Array.isArray(sess?.episodeHashes) ? sess.episodeHashes : []
          const distinctHashSigs = new Set()
          for (const h of hashes) {
            const a = episodeScopeAuthz[h]
            if (a && typeof a === 'object') {
              distinctHashSigs.add(`${a.personal_memory_enabled === true ? 1 : 0}:${a.team_experience_enabled === true ? 1 : 0}`)
            }
          }
          if (
            (sigValid && sig !== '1:1')
            || distinctHashSigs.size > 1
            || [...distinctHashSigs].some(s => s !== '1:1')
          ) {
            restrictedSids.add(sid)
          }
        }

        for (const sid of restrictedSids) {
          const cutoffMs = watermarkBySid.get(sid) || 0
          if (cutoffMs <= 0) continue
          sessionAuthzTimeline[sid] = [
            { untilEventTsMs: cutoffMs, personal: false, team: false, migratedLegacy: true },
          ]
        }

        // Synchronously clear any cached pendingEpisode overlapping a protected cutoff!
        for (const sess of Object.values(sessions)) {
          const sid = String(sess?.meta?.sessionId || '').trim()
          if (!sid || !sess?.pendingEpisode) continue
          if (restrictedSids.has(sid)) {
            sess.pendingEpisode = null
          }
        }
      }

      const pendingStateVersion = Number(parsed.pendingStateVersion || 0)
      const isPreV3PendingState = pendingStateVersion < 3

      // Always upgrade any legacy R10 boolean verificationRevokedByLocalSignal=true on retained pendingEpisode
      // into ordered localVerificationRevocations (covers R10->R14 and R10->R11/R12/R13->R14 upgrades!).
      // For pre-v3 states (R10/R11/R12/R13), also:
      //   1) Restore lastTurnTopicState='revoke_local_only' when the cached tail ends on a local revocation;
      //   2) Mark pre-v3 pendingEpisodes without localVerificationRevocations (including 1-turn R&D questions saved
      //      with stale R12 lastTurnTopicState='revoke_local_only') for multi-batch read-only local reconciliation.
      for (const sess of Object.values(sessions)) {
        const pe = sess?.pendingEpisode
        if (!pe || typeof pe !== 'object') continue
        if (pe.verificationRevokedByLocalSignal === true) {
          const migrated = normalizeLegacyLocalRevocations(pe, 0)
          if (migrated.length > 0) {
            pe.localVerificationRevocations = migrated
          }
          delete pe.verificationRevokedByLocalSignal
        }
        if (isPreV3PendingState) {
          const revs = Array.isArray(pe.localVerificationRevocations) ? pe.localVerificationRevocations : []
          const turnCount = Array.isArray(pe.turns) ? pe.turns.length : 0
          const lastRev = revs.length > 0 ? revs[revs.length - 1] : null
          if (lastRev && turnCount > 0 && Number(lastRev.afterTurnCount || 0) >= turnCount) {
            if (sess.lastTurnTopicState !== 'non_rd') {
              sess.lastTurnTopicState = 'revoke_local_only'
            }
          } else if (revs.length === 0 && turnCount >= 1) {
            pe.__needsLegacyRevocationReconcile = true
          }
        }
      }

      return {
        version: HARVESTER_V2_VERSION,
        timelineMigrationVersion: 4,
        pendingStateVersion: 3,
        sessions,
        receipts,
        disabledFloors,
        disabledFloorsByPath,
        disabledSessions,
        disabledZstIdentities,
        episodeScopeAuthz,
        sessionAuthzTimeline,
        lastRunAt: parsed.lastRunAt || '',
      }
    }
  } catch {}
  return {
    version: HARVESTER_V2_VERSION,
    timelineMigrationVersion: 4,
    pendingStateVersion: 3,
    sessions: {},
    receipts: {},
    disabledFloors: {},
    disabledFloorsByPath: {},
    disabledSessions: {},
    disabledZstIdentities: {},
    episodeScopeAuthz: {},
    sessionAuthzTimeline: {},
    lastRunAt: '',
  }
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
  'quarantined_sensitive_risk',
  'quarantined_non_rd',
  'quarantined_unproven_legacy_authz',
  'quarantined_legacy_content_rules',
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
      // When merging duplicate episodeHash entries (e.g. forceRescan after toggle expansion),
      // ALWAYS intersect enqueuedPreferences so the STRICTER authorization wins (never widen!).
      const prev = byHash.get(obj.episodeHash)
      if (prev) {
        const pPref = prev.enqueuedPreferences && typeof prev.enqueuedPreferences === 'object' ? prev.enqueuedPreferences : null
        const nPref = obj.enqueuedPreferences && typeof obj.enqueuedPreferences === 'object' ? obj.enqueuedPreferences : null
        const mergedPref = (pPref && nPref)
          ? {
              personal_memory_enabled: pPref.personal_memory_enabled === true && nPref.personal_memory_enabled === true,
              team_experience_enabled: pPref.team_experience_enabled === true && nPref.team_experience_enabled === true,
            }
          : (pPref || nPref || undefined)
        byHash.set(obj.episodeHash, { ...obj, ...(mergedPref ? { enqueuedPreferences: mergedPref } : {}) })
      } else {
        byHash.set(obj.episodeHash, obj)
      }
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
  // Fair round-robin scheduling:
  // 1) Never-attempted fresh episodes (attemptCount === 0 && !rcpt) go first by valueScore/recency;
  // 2) Among all previously attempted due items (both queued_async rechecks and due retry_backoff),
  //    order strictly by least-recently-attempted (lastAttemptAt || updatedAt ascending) so slow-failing
  //    queued_async items can NEVER starve due retry_backoff items!
  pending.sort((a, b) => {
    const ra = receipts[a.episodeHash] || null
    const rb = receipts[b.episodeHash] || null
    const aFresh = !ra ? 0 : 1
    const bFresh = !rb ? 0 : 1
    if (aFresh !== bFresh) return aFresh - bFresh
    if (aFresh === 0) {
      return (Number(b.valueScore || 0) - Number(a.valueScore || 0))
        || (Date.parse(b.occurredAt || '') - Date.parse(a.occurredAt || ''))
    }
    const aAttempt = Number(ra.lastAttemptAt || ra.updatedAt || 0)
    const bAttempt = Number(rb.lastAttemptAt || rb.updatedAt || 0)
    if (aAttempt !== bAttempt) return aAttempt - bAttempt
    const fa = Number(ra.failCount || 0)
    const fb = Number(rb.failCount || 0)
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
