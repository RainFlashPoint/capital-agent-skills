#!/usr/bin/env node
import { chmod, mkdir, readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { homedir } from 'os'
import { execFileSync, spawn } from 'child_process'
import { randomUUID } from 'crypto'
import { hostname } from 'os'
import { activationRuleTargets, bootstrapLocalTestProvider, checkLocalTestProvider, checkPlatformHandshake, clientRestartNotice, codexConfigPath, cursorMcpConfigPath, hasActivationRule, hasSkillLink, inspectClaudeMcpConfig, inspectCodexMcpConfig, inspectCursorMcpConfig, inspectInstallationState, inspectLegacyCodexSkills, inspectLocalTestProvider, installActivationRule, installClaudeMcpConfig, installCodexMcpConfig, installCursorActivationRule, installCursorMcpConfig, installLocalTestProvider, installSkillLinks, installationNeedsAttention, isCompatibleLocalNode, isCompatibleMcpNode, localTestProviderPolicy, migrateLegacyCodexSkills, minimumLocalNodeVersion, minimumMcpNodeVersion, normalizeServerUrl, parseSetupArgs, pollDeviceAuthorization, probeRemoteMcp, refreshActivationRules, skillTargets, writeInstallManifest } from './setup-lib.mjs'

const here = dirname(fileURLToPath(import.meta.url)); const root = resolve(here, '..'); const args = parseSetupArgs(process.argv.slice(2))
if (args.refreshRules) {
  if (process.argv.length !== 3) throw new Error('--refresh-rules 需单独使用')
  const clients = await refreshActivationRules(homedir(), root)
  process.stdout.write(`已更新 ${clients.join('、')} 的托管规则和安装清单，重新打开客户端后新建会话生效。\n`)
  process.exit(0)
}
const configDir = join(homedir(), '.config/capital-agent'); const configFile = join(configDir, 'env')
const mcpRuntimeDir = join(homedir(), '.capital-agent', 'mcp-runtime')
const mcpRuntimePackage = join(mcpRuntimeDir, 'node_modules', 'mcp-remote', 'package.json')
const MCP_REMOTE_VERSION = '0.1.38'
if (args.local && args.server) throw new Error('--local 与 --server 不能同时使用')
const compatibleNode = args.local ? isCompatibleLocalNode(process.versions.node) : isCompatibleMcpNode(process.versions.node)
const minimumNodeVersion = args.local ? minimumLocalNodeVersion : minimumMcpNodeVersion
if (!compatibleNode) {
  const entry = process.platform === 'win32' ? 'PowerShell scripts/setup.ps1' : 'bash scripts/setup.sh'
  throw new Error(`Capital Agent ${args.local ? '本地模式' : 'MCP Runtime'} 需要 Node.js ${minimumNodeVersion}+，当前为 ${process.version}。请改用 ${entry} 并安装兼容 Node。`)
}
const providerPolicy = args.local ? null : localTestProviderPolicy(process.platform)
const existing = await readFile(configFile, 'utf8').catch(() => '')
const config = Object.fromEntries(existing.split(/\r?\n/).map(line => line.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean).map(match => [match[1],match[2]]))
let serverUrl = ''
if (!args.local) serverUrl = normalizeServerUrl(args.server || process.env.CAPITAL_AGENT_SERVER_URL || config.CAPITAL_AGENT_SERVER_URL || '')
let userKey = String(process.env.CAPITAL_AGENT_USER_KEY || config.CAPITAL_AGENT_USER_KEY || '').trim()
let clientId = String(process.env.CAPITAL_AGENT_CLIENT_ID || config.CAPITAL_AGENT_CLIENT_ID || '').trim()
if (!clientId) clientId = `client_${randomUUID()}`

function windowsNpmCli() {
  if (process.platform !== 'win32') return ''
  const candidates = [join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  try {
    const shim = execFileSync('where.exe', ['npm.cmd'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).find(Boolean)
    if (shim) candidates.push(join(dirname(shim.trim()), 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  } catch {}
  return candidates.find(existsSync) || ''
}
function commandExists(command) {
  if (process.platform === 'win32' && command === 'npm') return Boolean(windowsNpmCli())
  try { execFileSync(command,['--version'],{stdio:'ignore'}); return true } catch { return false }
}
function run(command, values, options={}) {
  if (process.platform === 'win32' && command === 'npm') {
    const npmCli = windowsNpmCli()
    if (!npmCli) throw new Error('未找到与 Node 配套的 npm CLI')
    return execFileSync(process.execPath,[npmCli,...values],{stdio:'inherit',...options})
  }
  return execFileSync(command,values,{stdio:'inherit',...options})
}
function reportRuleRefresh(state) {
  if (state.ruleRefresh?.updated.length) process.stdout.write(`已自动更新托管规则 ${state.ruleRefresh.updated.join('、')}，新会话生效。\n`)
  if (state.ruleRefresh?.failed.length) process.stdout.write(`未能更新托管规则 ${state.ruleRefresh.failed.join('、')}，请检查标记和文件权限。\n`)
}
function installStateDetail(state, localMode = false) {
  const local = state.local || {}
  const current = local.current || {}
  if (state.status === 'current') return `PASS（${current.sourceCommit?.slice(0, 12) || 'working-tree'} / v${current.version || 'unknown'}；远端已核对）`
  if (state.status === 'offline_unknown' && local.ok) return `UNKNOWN（本地一致；远端检查离线或超时，未冒充 current）`
  if (state.conditions?.includes('working_tree_modified')) return `BLOCKED（工作区有改动；不会自动 pull。请先提交、转移或明确处理改动）`
  if (state.status === 'remote_update_available') return `UPDATE（远端 ${state.remote?.remoteRef || '默认分支'} 有新 Commit；请运行 ${localMode ? '--local --upgrade' : '--upgrade'}）`
  if (state.status === 'local_ahead') return 'BLOCKED（本地默认分支领先远端；不会自动 pull）'
  if (state.status === 'diverged') return 'BLOCKED（本地默认分支与远端已分叉；不会自动 pull）'
  if (state.status === 'branch_mismatch') return `BLOCKED（当前分支 ${state.remote?.localBranch || 'unknown'} 不是远端默认分支 ${state.remote?.remoteBranch || 'unknown'}；不会自动 pull）`
  if (state.status === 'remote_default_unknown' || state.status === 'remote_relation_unknown') return 'UNKNOWN（无法证明当前分支可安全快进；不会自动 pull）'
  const labels = { manifest_missing: '未找到安装清单', source_unavailable: '安装源码不可用', source_root_mismatch: '运行副本与本次源码目录不一致', version_drift: '版本号漂移', source_commit_drift: '源码 Commit 漂移', file_manifest_drift: '文件内容漂移' }
  return `FAIL（${labels[local.reason] || local.reason || state.status}${local.changedFiles?.length ? `: ${local.changedFiles.slice(0, 5).join(', ')}` : ''}；请运行 ${localMode ? '--local --upgrade' : '--upgrade'}）`
}
function legacySkillDetail(state = {}) {
  if (state.ok) return 'PASS'
  return `FAIL（旧版重复 Skill: ${(state.entries || []).map(item => item.name).join(', ')}；请运行升级命令）`
}
function migrationDetail(result = {}) {
  const moved = [...(result.removed || []), ...(result.backedUp || []).map(item => item.name)]
  return moved.length ? `；已迁移旧版 Codex Skill: ${moved.join(', ')}` : ''
}
function probeInstalledMcp(state = {}) {
  if (!state.registered || !state.valid) return false
  try { return JSON.parse(execFileSync(process.execPath,[join(here,'probe-mcp.mjs'),state.command,...state.args],{encoding:'utf8',timeout:15_000})).ok === true } catch { return false }
}
function openBrowser(url) {
  const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32.exe' : 'xdg-open'
  const values = process.platform === 'win32' ? ['url.dll,FileProtocolHandler',url] : [url]
  try { spawn(command,values,{detached:true,stdio:'ignore'}).unref() } catch {}
}

if (args.doctor && args.local) {
  const targets = skillTargets(homedir())
  const rules = activationRuleTargets(homedir())
  const codexSkill = await hasSkillLink(join(root, 'skills'), targets.codex)
  const claudeSkill = await hasSkillLink(join(root, 'skills'), targets.claude)
  const cursorSkill = await hasSkillLink(join(root, 'skills'), targets.cursor)
  const codexActivation = await hasActivationRule(rules.codex)
  const claudeActivation = await hasActivationRule(rules.claude)
  const cursorActivation = await hasActivationRule(rules.cursor)
  const installState = await inspectInstallationState(homedir(), root, { repairRules: true })
  const legacySkills = await inspectLegacyCodexSkills(homedir(), join(root, 'skills'))
  reportRuleRefresh(installState)
  const installDetail = installStateDetail(installState, true)
  process.stdout.write(`运行模式: 本地（显式）\n安装源码一致性: ${installDetail}\n旧版 Codex Skill 隔离: ${legacySkillDetail(legacySkills)}\nCodex Skill: ${codexSkill?'PASS':'未安装'}\nClaude Skill: ${claudeSkill?'PASS':'未安装'}\nCursor Skill: ${cursorSkill?'PASS':'未安装'}\nCodex 自动进入 Cap: ${codexActivation?'PASS':'FAIL'}\nClaude 自动进入 Cap: ${claudeActivation?'PASS':'FAIL'}\nCursor 自动进入 Cap: ${cursorActivation?'PASS':'FAIL'}\n平台 / MCP / Test Provider: 本地模式跳过\n当前会话加载状态: Doctor 只能验证磁盘配置；已打开的客户端需重启后才会加载更新。\n`)
  if (installationNeedsAttention(installState) || !legacySkills.ok || (!codexSkill && !claudeSkill && !cursorSkill) || !codexActivation || !claudeActivation || !cursorActivation) process.exitCode = 1
  process.exit()
}

if (args.doctor) {
  const health = await checkPlatformHandshake(serverUrl,userKey,fetch,{clientId,clientName:hostname(),clientVersion:'setup',mcpReachable:true,capabilities:{doctor:true}})
  const expectedHelper = join(here,'mcp-http-headers.mjs')
  const codexMcp = await inspectCodexMcpConfig(codexConfigPath(homedir()),serverUrl,expectedHelper)
  const cursorMcp = await inspectCursorMcpConfig(cursorMcpConfigPath(homedir()))
  const claudeMcp = await inspectClaudeMcpConfig(join(homedir(),'.claude.json'))
  const mcpRuntime = await readFile(mcpRuntimePackage,'utf8').then(value=>JSON.parse(value).version===MCP_REMOTE_VERSION).catch(()=>false)
  const clientMcpStates = [codexMcp,claudeMcp,cursorMcp]
  const remoteMcp = codexMcp.valid ? await probeRemoteMcp(serverUrl,userKey) : { ok: false, tools: [] }
  const clientMcpProbes = [remoteMcp.ok, probeInstalledMcp(claudeMcp), probeInstalledMcp(cursorMcp)]
  const mcpRegistered = clientMcpStates.some(state => state.registered && state.valid)
  const mcpTools = mcpRuntime && clientMcpStates.every((state,index) => !state.registered || clientMcpProbes[index])
  const provider = providerPolicy.supported ? await inspectLocalTestProvider(homedir()) : { ok: false, config: {} }
  const providerAuth = providerPolicy.supported && provider.ok ? await checkLocalTestProvider(provider.config) : { ok: false }
  const providerAvailable = providerPolicy.supported && provider.ok && providerAuth.ok
  const providerReady = !providerPolicy.required || providerAvailable
  const providerStatus = providerPolicy.supported
    ? (providerAvailable ? 'PASS' : 'WARN（本机 Provider 未就绪；不阻断安装，正式 Test Action 继续等待远端 Runner）')
    : `SKIP（${providerPolicy.detail}）`
  const providerPermission = providerAvailable ? 'test-only' : 'remote-only'
  const targets = skillTargets(homedir())
  const codexSkill = await hasSkillLink(join(root, 'skills'), targets.codex)
  const claudeSkill = await hasSkillLink(join(root, 'skills'), targets.claude)
  const cursorSkill = await hasSkillLink(join(root, 'skills'), targets.cursor)
  const rules = activationRuleTargets(homedir())
  const codexActivation = await hasActivationRule(rules.codex)
  const claudeActivation = await hasActivationRule(rules.claude)
  const cursorActivation = await hasActivationRule(rules.cursor)
  const installState = await inspectInstallationState(homedir(), root, { repairRules: true })
  const legacySkills = await inspectLegacyCodexSkills(homedir(), join(root, 'skills'))
  reportRuleRefresh(installState)
  const installDetail = installStateDetail(installState)
  const label = (state,index) => {
    if (!state.registered) return '未注册'
    if (state.reason === 'required_startup_blocks_session') return 'FAIL（required=true 会在 MCP 暂时断连时阻止 Codex 会话启动，请运行 --upgrade 迁移为可选启动）'
    if (state.reason === 'team_transport_local_stdio') return 'FAIL（错误地指向本地 STDIO，请运行 --upgrade 迁移到 HTTP）'
    if (state.reason === 'legacy_transport') return 'FAIL（旧版 STDIO 代理，请运行 --upgrade 迁移到 HTTP）'
    if (!state.valid) return 'FAIL（配置 URL 或 Header Helper 不可用）'
    return clientMcpProbes[index] ? 'PASS' : 'FAIL（实际调用失败）'
  }
  process.stdout.write(`安装源码一致性: ${installDetail}\n旧版 Codex Skill 隔离: ${legacySkillDetail(legacySkills)}\n平台身份连接: ${health.ok?'PASS':'FAIL'}\nTask 写能力: ${health.capabilities?.taskWrite?'PASS':'FAIL'}\nCommit 自动补报: ${health.capabilities?.commitReconcile?'PASS':'FAIL'}\nMCP 固定运行时: ${mcpRuntime?'PASS':'FAIL'}\nMCP 工具真实调用: ${mcpTools?'PASS':'FAIL'}\nCodex MCP: ${label(codexMcp,0)}\nClaude MCP: ${label(claudeMcp,1)}\nCursor MCP: ${label(cursorMcp,2)}\nCodex Skill: ${codexSkill?'PASS':'未安装'}\nClaude Skill: ${claudeSkill?'PASS':'未安装'}\nCursor Skill: ${cursorSkill?'PASS':'未安装'}\nCodex 自动进入 Cap: ${codexActivation?'PASS':'FAIL'}\nClaude 自动进入 Cap: ${claudeActivation?'PASS':'FAIL'}\nCursor 自动进入 Cap: ${cursorActivation?'PASS':'FAIL'}\n本机配置: ${existing&&userKey?'PASS':'FAIL'}\n本地 Test Provider: ${providerStatus}\nProvider 权限: ${providerPermission}\n当前会话加载状态: Doctor 已验证磁盘配置与独立 MCP 调用，但不能让已打开的客户端热加载；当前任务仍无 MCP 工具时请完全重启客户端。\n`)
  if (installationNeedsAttention(installState) || !legacySkills.ok || !health.ok || !mcpRuntime || !mcpTools || !mcpRegistered || !providerReady || (!codexSkill && !claudeSkill && !cursorSkill) || !codexActivation || !claudeActivation || !cursorActivation) process.exitCode=1
  process.exit()
}

if (args.upgrade) {
  const updateState = await inspectInstallationState(homedir(), root, { repairRules: true })
  reportRuleRefresh(updateState)
  if (updateState.status === 'current') {
    const detail = installStateDetail(updateState, args.local)
    process.stdout.write(`Skills 源码已是最新版本 ${detail}\n`)
    process.exit(updateState.ruleRefresh?.failed.length ? 1 : 0)
  }
  if (updateState.workingTreeModified) throw new Error('工作区存在未提交或未跟踪改动，已拒绝自动 pull；请先提交、转移或明确处理这些改动。')
  if (!updateState.safeToUpgrade) throw new Error(`当前安装状态 ${updateState.status} 未证明是远端默认分支的可快进落后状态，已拒绝自动 pull。`)
  const remoteBranch = String(updateState.remote?.remoteRef || '').replace(/^refs\/heads\//, '')
  run('git',['pull','--ff-only','origin',remoteBranch],{cwd:root})
  // Use the new setup-lib rather than the module cached before the pull.
  run(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2).filter(arg => arg !== '--upgrade')])
  process.exit(0)
}
if (args.local) {
  await mkdir(configDir,{recursive:true,mode:0o700})
  const retainedConfig = existing.split(/\r?\n/).filter(line => line && !line.startsWith('CAPITAL_AGENT_MODE=')).join('\n')
  await writeFile(configFile,`CAPITAL_AGENT_MODE=local\n${retainedConfig}${retainedConfig ? '\n' : ''}`,{mode:0o600})
  await chmod(configFile,0o600)
  const installed = []
  const legacyMigration = await migrateLegacyCodexSkills(homedir(), join(root, 'skills'))
  const targets = skillTargets(homedir())
  const rules = activationRuleTargets(homedir())
  await installActivationRule(rules.codex)
  await installActivationRule(rules.claude)
  await installCursorActivationRule(rules.cursor)
  if (!args.claudeOnly) installed.push(`Codex: ${(await installSkillLinks(join(root,'skills'),targets.codex)).length}`)
  if (!args.codexOnly) installed.push(`Claude: ${(await installSkillLinks(join(root,'skills'),targets.claude)).length}`)
  if (!args.codexOnly && !args.claudeOnly) installed.push(`Cursor: ${(await installSkillLinks(join(root,'skills'),targets.cursor)).length}`)
  if (args.project) run(process.execPath,[join(here,'install-git-governance.mjs')])
  await writeInstallManifest(homedir(), root)
  process.stdout.write(`Capital Agent 本地模式安装完成。${installed.join('，')}${migrationDetail(legacyMigration)}。不会连接平台、创建 Task、调用 MCP/Harness 或累积 Outbox；测试与评审证据保留在本地。配置保存在 ${configFile}。\n${clientRestartNotice()}\n`)
  process.exit()
}
if (userKey && !args.local && serverUrl) {
  const probe = await checkPlatformHandshake(serverUrl, userKey, fetch, { clientId, clientName: hostname(), clientVersion: 'setup', mcpReachable: true, capabilities: {} }).catch(() => ({ ok: false, status: 0 }))
  if (probe?.status === 401 || probe?.status === 403) {
    process.stdout.write('检测到本机已有登录凭证已失效（401），正在重新发起浏览器设备授权...\n')
    userKey = ''
  }
}
if (!userKey) {
  const response = await fetch(`${serverUrl}/api/device-auth/start`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
  const body = await response.json(); if (!response.ok) throw new Error(body.msg || '无法启动设备授权')
  const data = body.data; const verifyUrl = `${serverUrl}/device/authorize?code=${encodeURIComponent(data.userCode)}`
  process.stdout.write(`请在浏览器确认授权码 ${data.userCode}\n${verifyUrl}\n`); openBrowser(verifyUrl)
  userKey = await pollDeviceAuthorization(serverUrl,data.deviceSecret,{expiresIn:data.expiresIn,interval:data.interval})
}
if (/\r|\n/.test(serverUrl) || /\r|\n/.test(userKey)) throw new Error('平台配置不能包含换行符')
await mkdir(configDir,{recursive:true,mode:0o700}); await writeFile(configFile,`CAPITAL_AGENT_MODE=server\nCAPITAL_AGENT_SERVER_URL=${serverUrl}\nCAPITAL_AGENT_USER_KEY=${userKey}\nCAPITAL_AGENT_CLIENT_ID=${clientId}\n`,{mode:0o600}); await chmod(configFile,0o600)

let localProvider = null
let localProviderIssue = ''
if (providerPolicy.supported) {
  try {
    const registration = await bootstrapLocalTestProvider(serverUrl,userKey,{clientId,clientName:hostname()})
    localProvider = await installLocalTestProvider({ home: homedir(), source: join(root,'runtime','local-test-provider.mjs'), serverUrl, registration, clientId })
  } catch {
    localProviderIssue = '本机 Test Provider 初始化未完成；核心安装继续，正式 Test Action 将等待远端 Runner'
  }
}
const installedMcpVersion = await readFile(mcpRuntimePackage,'utf8').then(value=>JSON.parse(value).version).catch(()=> '')
if (installedMcpVersion !== MCP_REMOTE_VERSION) {
  if (!commandExists('npm')) throw new Error('未找到与 Node 配套的 npm，无法安装固定 MCP 运行时')
  await mkdir(mcpRuntimeDir,{recursive:true,mode:0o700})
  run('npm',['install','--prefix',mcpRuntimeDir,'--no-audit','--no-fund',`mcp-remote@${MCP_REMOTE_VERSION}`])
}

const installed = []
const legacyMigration = await migrateLegacyCodexSkills(homedir(), join(root, 'skills'))
const targets = skillTargets(homedir())
const rules = activationRuleTargets(homedir())
await installActivationRule(rules.codex)
await installActivationRule(rules.claude)
await installCursorActivationRule(rules.cursor)
if (!args.claudeOnly) installed.push(`Codex: ${(await installSkillLinks(join(root,'skills'),targets.codex)).length}`)
if (!args.codexOnly) installed.push(`Claude: ${(await installSkillLinks(join(root,'skills'),targets.claude)).length}`)
if (!args.codexOnly && !args.claudeOnly) installed.push(`Cursor: ${(await installSkillLinks(join(root,'skills'),targets.cursor)).length}`)
const wrapper = join(here,'mcp-remote.mjs')
const httpHeadersHelper = join(here,'mcp-http-headers.mjs')
if (!args.configOnly && !args.claudeOnly) await installCodexMcpConfig(codexConfigPath(homedir()),serverUrl,process.execPath,httpHeadersHelper)
if (!args.configOnly && !args.codexOnly && !args.claudeOnly) await installCursorMcpConfig(cursorMcpConfigPath(homedir()),process.execPath,wrapper)
if (!args.configOnly && !args.codexOnly && process.platform === 'win32') await installClaudeMcpConfig(join(homedir(),'.claude.json'),process.execPath,wrapper)
else if (!args.configOnly && !args.codexOnly && commandExists('claude')) { try { run('claude',['mcp','remove','capital-agent','-s','user']) } catch {}; run('claude',['mcp','add','-s','user','capital-agent','--',process.execPath,wrapper]) }
if (args.project) run(process.execPath,[join(here,'install-git-governance.mjs')])
await writeInstallManifest(homedir(), root)
const providerInstallDetail = localProvider
  ? `本地 Test Provider 已启用（按需运行、test-only）。配置仅保存在 ${configFile} 与 ${localProvider.configPath}`
  : providerPolicy.supported
  ? `${localProviderIssue || '本机 Test Provider 未启用；正式 Test Action 将等待远端 Runner'}。平台配置仅保存在 ${configFile}`
  : `${providerPolicy.detail}。配置仅保存在 ${configFile}`
process.stdout.write(`Capital Agent 安装完成。${installed.join('，')}${migrationDetail(legacyMigration)}。真实研发请求将自动进入 Cap；${providerInstallDetail}。\n${clientRestartNotice()}\n`)
