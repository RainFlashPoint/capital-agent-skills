import { existsSync, mkdtempSync, rmSync } from 'fs'
import { chmod, copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, rename, symlink, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { basename, dirname, join, relative, resolve } from 'path'
import { execFileSync, spawnSync } from 'child_process'
import { createRequire } from 'module'
import { createHash, randomUUID } from 'crypto'

const require = createRequire(import.meta.url)
export const { resolveSystemAddresses } = require('./system-dns.cjs')

export const publicSkillNames = ['cap']
export const legacySkillNames = ['cap-map', 'cap-shape', 'cap-build', 'cap-verify']
export const minimumMcpNodeVersion = '20.18.1'
export const minimumLocalNodeVersion = '18.0.0'
export const clientRestartNotice = () => '重要：已经打开的客户端不会热加载新 Skill/MCP。请完全退出并重新打开 ChatGPT/Codex/Claude/Cursor，然后新建任务继续；现有分支和工作区改动不会丢失。'

function sandboxProbeArgs(platform) {
  if (platform === 'darwin') return ['-p', '(version 1)(deny default)(allow process*)(allow file-read*)', '/usr/bin/true']
  if (platform === 'linux') {
    const args = ['--die-with-parent', '--new-session', '--unshare-all', '--share-net', '--proc', '/proc', '--dev', '/dev']
    for (const path of ['/usr', '/bin', '/sbin', '/lib', '/lib64']) if (existsSync(path)) args.push('--ro-bind', path, path)
    return [...args, '/bin/true']
  }
  return []
}

function sandboxProbe(platform, executable) {
  return spawnSync(executable, sandboxProbeArgs(platform), { encoding: 'utf8', stdio: 'pipe', timeout: 5000 })
}

function sandboxProbeDetail(result = {}) {
  return String(result.stderr || result.stdout || result.error?.message || '').trim().slice(0, 500)
}

export function localTestProviderSandboxCapability(platform = process.platform, options = {}) {
  if (platform === 'win32') {
    return { available: false, code: 'windows_remote_only', executable: '', detail: '' }
  }
  const pathExists = options.pathExists || existsSync
  const probe = options.probe || sandboxProbe
  const executable = platform === 'darwin'
    ? '/usr/bin/sandbox-exec'
    : platform === 'linux'
      ? '/usr/bin/bwrap'
      : ''
  if (!executable) throw new Error(`本地 Test Provider 不支持的平台：${platform}`)
  if (!pathExists(executable)) return { available: false, code: 'sandbox_unavailable', executable, detail: '' }
  const result = probe(platform, executable)
  if (result?.status !== 0 || result?.error) return { available: false, code: 'sandbox_unusable', executable, detail: sandboxProbeDetail(result) }
  return { available: true, code: '', executable, detail: '' }
}

export function localTestProviderPolicy(platform = process.platform, options = {}) {
  const capability = options.capability || localTestProviderSandboxCapability(platform, options)
  if (platform === 'win32') {
    return {
      supported: false,
      required: false,
      mode: 'remote-only',
      detail: 'Windows 原生不启用本机 Test Provider；独立验证由 Server/Linux Runner 执行',
    }
  }
  if (platform === 'darwin' || platform === 'linux') {
    if (!capability.available) {
      const sandbox = platform === 'darwin' ? 'sandbox-exec' : 'bubblewrap'
      return {
        supported: false,
        required: false,
        mode: 'remote-only',
        detail: `当前主机没有可实际运行的 ${sandbox} 沙箱${capability.detail ? `（${capability.detail}）` : ''}；普通本地开发不受影响，正式 Test Action 由 Server/Linux/Docker Runner 执行`,
      }
    }
    return {
      supported: true,
      required: false,
      mode: 'local-provider',
      detail: '检测到受支持的 OS 沙箱；本机 Test Provider 可作为可选的 test-only Runner',
    }
  }
  throw new Error(`本地 Test Provider 不支持的平台：${platform}`)
}

export function localTestProviderLaunchPolicy(platform = process.platform, options = {}) {
  const policy = localTestProviderPolicy(platform, options)
  return policy.supported
    ? { allowed: true, code: '', detail: policy.detail }
    : { allowed: false, code: platform === 'win32' ? 'windows_remote_only' : 'sandbox_remote_only', detail: policy.detail }
}

function isCompatibleNode(version = '', minimum = [18, 0, 0]) {
  const parts = String(version).replace(/^v/, '').split('.').map(Number)
  if (parts.length < 3 || parts.some(Number.isNaN)) return false
  const [major, minor, patch] = parts
  const [minimumMajor, minimumMinor, minimumPatch] = minimum
  return major > minimumMajor || (major === minimumMajor && (minor > minimumMinor || (minor === minimumMinor && patch >= minimumPatch)))
}

export function isCompatibleMcpNode(version = '') {
  return isCompatibleNode(version, [20, 18, 1])
}

export const isCompatibleLocalNode = version => isCompatibleNode(version, [18, 0, 0])

export function parseSetupArgs(argv = []) {
  const value = flag => { const index = argv.indexOf(flag); return index >= 0 ? argv[index + 1] || '' : '' }
  return { server: value('--server'), local: argv.includes('--local'), project: argv.includes('--project'), doctor: argv.includes('--doctor'), upgrade: argv.includes('--upgrade'), refreshRules: argv.includes('--refresh-rules'), configOnly: argv.includes('--config-only'), codexOnly: argv.includes('--codex-only'), claudeOnly: argv.includes('--claude-only') }
}

export const skillTargets = home => ({ codex: join(home, '.agents/skills'), claude: join(home, '.claude/skills'), cursor: join(home, '.cursor/skills') })
export const activationRuleTargets = home => ({ codex: join(home, '.codex', 'AGENTS.md'), claude: join(home, '.claude', 'CLAUDE.md'), cursor: join(home, '.cursor', 'rules', 'capital-agent.mdc') })
export const codexConfigPath = home => join(home, '.codex', 'config.toml')
export const cursorMcpConfigPath = home => join(home, '.cursor', 'mcp.json')
export const installManifestPath = home => join(home, '.capital-agent', 'install-manifest.json')
export const updateCachePath = home => join(home, '.capital-agent', 'update-cache.json')
export const legacyCodexSkillRoot = home => join(home, '.codex', 'skills')

const MANAGED_DIRECTORIES = ['skills', 'scripts', 'runtime', 'ontology', '.claude-plugin']
const MANAGED_ROOT_FILES = ['README.md', 'CHANGELOG.md', 'AGENTS.md', 'CLAUDE.md']

async function collectManagedFiles(sourceRoot) {
  const rows = []
  async function walk(absolute) {
    const entries = await readdir(absolute, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.name === '__pycache__' || entry.name === '.DS_Store' || entry.name.endsWith('.pyc')) continue
      const path = join(absolute, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) rows.push(path)
      else if (entry.isSymbolicLink()) rows.push(path)
    }
  }
  for (const directory of MANAGED_DIRECTORIES) await walk(join(sourceRoot, directory))
  for (const name of MANAGED_ROOT_FILES) {
    const path = join(sourceRoot, name)
    if (await lstat(path).then(item => item.isFile() || item.isSymbolicLink()).catch(() => false)) rows.push(path)
  }
  const unique = [...new Set(rows)].sort()
  return Promise.all(unique.map(async path => {
    const stat = await lstat(path)
    const content = stat.isSymbolicLink() ? Buffer.from(`symlink:${await readlink(path)}`) : await readFile(path)
    return { path: relative(sourceRoot, path).split('\\').join('/'), sha256: createHash('sha256').update(content).digest('hex'), size: content.length }
  }))
}

export async function buildInstallManifest(sourceRoot) {
  const root = await realpath(resolve(sourceRoot))
  let sourceCommit = 'working-tree'
  try { sourceCommit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || sourceCommit } catch {}
  const version = await readFile(join(root, '.claude-plugin', 'plugin.json'), 'utf8').then(value => String(JSON.parse(value).version || '')).catch(() => '')
  return { schemaVersion: 1, sourceRoot: root, sourceCommit, version, files: await collectManagedFiles(root) }
}

export async function writeInstallManifest(home, sourceRoot) {
  const path = installManifestPath(home)
  const manifest = await buildInstallManifest(sourceRoot)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, path)
  await chmod(path, 0o600)
  return { path, manifest }
}

export async function inspectInstallManifest(home, sourceRoot) {
  const path = installManifestPath(home)
  const recorded = await readFile(path, 'utf8').then(JSON.parse).catch(() => null)
  if (!recorded) return { ok: false, reason: 'manifest_missing', path, recorded: null, current: null, changedFiles: [] }
  const current = await buildInstallManifest(sourceRoot).catch(() => null)
  if (!current) return { ok: false, reason: 'source_unavailable', path, recorded, current: null, changedFiles: [] }
  if (recorded.sourceRoot !== current.sourceRoot) return { ok: false, reason: 'source_root_mismatch', path, recorded, current, changedFiles: [] }
  const recordedFiles = new Map((recorded.files || []).map(item => [item.path, item]))
  const currentFiles = new Map((current.files || []).map(item => [item.path, item]))
  const changedFiles = [...new Set([...recordedFiles.keys(), ...currentFiles.keys()])]
    .filter(name => recordedFiles.get(name)?.sha256 !== currentFiles.get(name)?.sha256)
    .sort()
  const reason = recorded.version !== current.version ? 'version_drift'
    : recorded.sourceCommit !== current.sourceCommit ? 'source_commit_drift'
      : changedFiles.length ? 'file_manifest_drift' : ''
  return { ok: !reason, reason, path, recorded, current, changedFiles }
}

function gitText(root, args, options = {}) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: options.timeoutMs || 2000 }).trim()
  } catch (error) {
    const reason = error?.code === 'ETIMEDOUT' || error?.signal === 'SIGTERM' ? 'timeout' : 'unavailable'
    const failure = new Error(reason)
    failure.code = reason
    throw failure
  }
}

function parseRemoteHead(output = '') {
  const lines = String(output).split(/\r?\n/).filter(Boolean)
  const ref = lines.find(line => line.startsWith('ref: '))?.match(/^ref:\s+(refs\/heads\/[^\s]+)\s+HEAD$/)?.[1] || ''
  const head = lines.find(line => /^[0-9a-f]{40}\s+HEAD$/i.test(line))?.split(/\s+/)[0] || ''
  if (!head) throw Object.assign(new Error('remote_head_missing'), { code: 'remote_head_missing' })
  return { remoteRef: ref, remoteHead: head }
}

function gitIsAncestor(root, ancestor, descendant) {
  try {
    execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', ancestor, descendant], { stdio: 'ignore', timeout: 2000 })
    return true
  } catch (error) {
    if (error?.status === 1) return false
    throw error
  }
}

function classifyRemoteStateIsolated(root, localHead, remoteHead, remoteRef, remoteUrl, timeoutMs) {
  if (!remoteUrl || !remoteRef) throw new Error('remote_graph_source_missing')
  const graph = mkdtempSync(join(tmpdir(), 'cap-update-graph-'))
  try {
    const run = args => execFileSync('git', ['-C', graph, ...args], { stdio: 'ignore', timeout: timeoutMs })
    run(['init', '--bare', '-q'])
    run(['fetch', '--quiet', '--no-tags', root, `${localHead}:refs/cap-update/local`])
    run(['fetch', '--quiet', '--no-tags', remoteUrl, `${remoteRef}:refs/cap-update/remote`])
    if (gitIsAncestor(graph, localHead, remoteHead)) return 'remote_update_available'
    if (gitIsAncestor(graph, remoteHead, localHead)) return 'local_ahead'
    return 'diverged'
  } finally {
    rmSync(graph, { recursive: true, force: true })
  }
}

function classifyRemoteState(root, localHead, observed, options = {}) {
  const remoteHead = observed?.remoteHead || ''
  const remoteRef = observed?.remoteRef || ''
  if (!remoteHead) return observed
  const localBranch = (() => { try { return gitText(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']) } catch { return '' } })()
  const remoteBranch = remoteRef.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : ''
  if (!remoteBranch) return { ...observed, status: 'remote_default_unknown', localBranch }
  if (localBranch !== remoteBranch) return { ...observed, status: 'branch_mismatch', localBranch, remoteBranch }
  if (remoteHead === localHead) return { ...observed, status: 'current', localBranch, remoteBranch, observedLocalHead: localHead }
  if (observed.source === 'cache' && observed.observedLocalHead === localHead && ['remote_update_available', 'local_ahead', 'diverged', 'remote_relation_unknown'].includes(observed.status)) {
    return { ...observed, localBranch, remoteBranch }
  }
  try {
    if (gitIsAncestor(root, localHead, remoteHead)) return { ...observed, status: 'remote_update_available', localBranch, remoteBranch, observedLocalHead: localHead }
    if (gitIsAncestor(root, remoteHead, localHead)) return { ...observed, status: 'local_ahead', localBranch, remoteBranch, observedLocalHead: localHead }
    return { ...observed, status: 'diverged', localBranch, remoteBranch, observedLocalHead: localHead }
  } catch {
    try {
      const status = classifyRemoteStateIsolated(root, localHead, remoteHead, remoteRef, options.remoteUrl, Number(options.timeoutMs || 10_000))
      return { ...observed, status, localBranch, remoteBranch, observedLocalHead: localHead, graphSource: 'isolated_fetch' }
    } catch {
      return { ...observed, status: 'remote_relation_unknown', localBranch, remoteBranch, observedLocalHead: localHead }
    }
  }
}

export function installationNeedsAttention(state = {}) {
  if (!state.local?.ok || state.workingTreeModified || state.ruleRefresh?.failed.length) return true
  return !['current', 'offline_unknown'].includes(state.status)
}

async function readUpdateCache(home) {
  const cache = await readFile(updateCachePath(home), 'utf8').then(JSON.parse).catch(() => null)
  return cache?.schemaVersion === 1 && cache.entries && typeof cache.entries === 'object' ? cache : { schemaVersion: 1, entries: {} }
}

async function writeUpdateCache(home, cache) {
  const path = updateCachePath(home)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(temporary, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, path)
  await chmod(path, 0o600)
}

export async function inspectInstallationState(home, sourceRoot, options = {}) {
  const local = await inspectInstallManifest(home, sourceRoot)
  if (local.reason === 'manifest_missing') return { status: 'unmanaged', conditions: ['manifest_missing'], local, remote: { status: 'not_checked' }, workingTreeModified: false, safeToUpgrade: false, upgradeRecommended: false, bootstrapRecommended: true }
  const root = local.current?.sourceRoot || local.recorded?.sourceRoot || resolve(sourceRoot)
  const localHead = local.current?.sourceCommit || ''
  let workingTreeModified = false
  let workingTreeClean = false
  try {
    workingTreeModified = Boolean(gitText(root, ['status', '--porcelain']))
    workingTreeClean = !workingTreeModified
  } catch { /* An unreadable checkout cannot authorize a background write. */ }
  const remoteUrl = (() => { try { return gitText(root, ['remote', 'get-url', 'origin']) } catch { return '' } })()
  const cache = await readUpdateCache(home)
  const cacheKey = createHash('sha256').update(`${root}\n${remoteUrl}`).digest('hex')
  const now = Number(options.now ?? Date.now())
  const ttlMs = Number(options.ttlMs || 6 * 60 * 60 * 1000)
  const cached = cache.entries[cacheKey]
  const cacheFresh = Boolean(cached?.remoteHead && now - Number(cached.checkedAtMs || 0) >= 0 && now - Number(cached.checkedAtMs || 0) < ttlMs)
  let remote
  if (cacheFresh) remote = classifyRemoteState(root, localHead, { ...cached, source: 'cache', cacheFresh: true }, { remoteUrl, timeoutMs: options.timeoutMs })
  // A manual pull can move HEAD beyond the cached remote tip. Verify the new
  // head once before treating it as an unpublished local commit.
  const recheckHead = options.repairRules && workingTreeClean && !options.offline &&
    remote?.status === 'local_ahead' && cached.observedLocalHead !== localHead
  if (!cacheFresh && (options.offline || !remoteUrl)) remote = { status: 'offline_unknown', error: options.offline ? 'offline_requested' : 'origin_missing', checkedAtMs: now, source: 'none', cacheFresh: false }
  else if (!cacheFresh || recheckHead) {
    try {
      const resolved = options.remoteResolver
        ? await options.remoteResolver({ root, remoteUrl, timeoutMs: Number(options.timeoutMs || 2000) })
        : parseRemoteHead(gitText(root, ['ls-remote', '--symref', 'origin', 'HEAD'], { timeoutMs: Number(options.timeoutMs || 2000) }))
      remote = classifyRemoteState(root, localHead, { remoteHead: resolved.remoteHead, remoteRef: resolved.remoteRef || '', checkedAtMs: now, source: 'network', cacheFresh: false }, { remoteUrl, timeoutMs: options.timeoutMs })
    } catch (error) {
      remote = { status: 'offline_unknown', error: String(error?.code || error?.message || error), checkedAtMs: now, source: 'network', cacheFresh: false, ...(cached?.remoteHead ? { cachedRemoteHead: cached.remoteHead, cachedCheckedAtMs: cached.checkedAtMs } : {}) }
    }
    if (remote.remoteHead) {
      cache.entries[cacheKey] = remote
      await writeUpdateCache(home, cache).catch(() => {})
    }
  }
  const conditions = []
  if (!local.ok) conditions.push('install_drifted')
  if (workingTreeModified) conditions.push('working_tree_modified')
  if (remote.status === 'remote_update_available') conditions.push('remote_update_available')
  if (['local_ahead', 'diverged', 'branch_mismatch', 'remote_default_unknown', 'remote_relation_unknown'].includes(remote.status)) conditions.push(remote.status)
  if (remote.status === 'offline_unknown') conditions.push('offline_unknown')
  if (!conditions.length) conditions.push('current')
  const status = conditions.includes('working_tree_modified') ? 'working_tree_modified'
    : conditions.includes('install_drifted') ? 'install_drifted'
      : conditions.includes('remote_update_available') ? 'remote_update_available'
        : conditions.includes('local_ahead') ? 'local_ahead'
          : conditions.includes('diverged') ? 'diverged'
            : conditions.includes('branch_mismatch') ? 'branch_mismatch'
              : conditions.includes('remote_default_unknown') ? 'remote_default_unknown'
                : conditions.includes('remote_relation_unknown') ? 'remote_relation_unknown'
        : conditions.includes('offline_unknown') ? 'offline_unknown' : 'current'
  const upgradeRecommended = !local.ok || remote.status === 'remote_update_available'
  const result = { status, conditions, local, remote, workingTreeModified, safeToUpgrade: remote.status === 'remote_update_available' && !workingTreeModified, upgradeRecommended, bootstrapRecommended: false }
  // A direct fast-forward can leave an older manifest. Only a verified remote
  // HEAD may stand in for it. Offline, require an exact local manifest match.
  const trusted = (remote.status === 'current' && (!options.offline || local.ok)) ||
    (remote.status === 'offline_unknown' && local.ok)
  if (options.repairRules && trusted && workingTreeClean && local.current?.sourceRoot === local.recorded.sourceRoot) {
    const { updated, failed } = await syncLinkedActivationRules(home, root)
    if (updated.length || failed.length) result.ruleRefresh = { updated, failed }
  }
  return result
}

async function packageSkillNames(sourceDir) {
  const current = (await readdir(sourceDir, { withFileTypes: true }).catch(() => []))
    .filter(item => item.isDirectory())
    .map(item => item.name)
  return [...new Set([...current, ...legacySkillNames])]
}

function resolvesToCapitalAgentPackage(target, name, { home, sourceDir, linkPath }) {
  const resolved = resolve(dirname(linkPath), target)
  const current = resolve(sourceDir, name)
  const legacy = resolve(home, '.capital-agent', 'capital-agent-skills', 'skills', name)
  const normalized = resolved.split('\\').join('/')
  return resolved === current || resolved === legacy || normalized.endsWith(`/capital-agent-skills/skills/${name}`)
}

export async function inspectLegacyCodexSkills(home, sourceDir) {
  const root = legacyCodexSkillRoot(home)
  const entries = []
  for (const name of await packageSkillNames(sourceDir)) {
    const path = join(root, name)
    const stat = await lstat(path).catch(() => null)
    if (!stat) continue
    if (stat.isSymbolicLink()) {
      const target = await readlink(path).catch(() => '')
      entries.push({ name, path, kind: resolvesToCapitalAgentPackage(target, name, { home, sourceDir, linkPath: path }) ? 'managed_link' : 'unmanaged_conflict', target })
      continue
    }
    if (stat.isDirectory()) {
      const skill = await readFile(join(path, 'SKILL.md'), 'utf8').catch(() => '')
      const declared = skill.match(/^name:\s*([^\r\n]+)$/m)?.[1]?.trim() || ''
      const managed = declared === name && /capital[ -]agent/i.test(skill)
      entries.push({ name, path, kind: managed ? 'managed_directory' : 'unmanaged_conflict', target: '' })
    }
  }
  return { ok: entries.length === 0, root, entries }
}

export async function migrateLegacyCodexSkills(home, sourceDir) {
  const before = await inspectLegacyCodexSkills(home, sourceDir)
  const backupRoot = join(home, '.capital-agent', 'legacy-codex-skills')
  const removed = []
  const backedUp = []
  const conflicts = []
  for (const entry of before.entries) {
    if (entry.kind === 'managed_link') {
      await unlink(entry.path)
      removed.push(entry.name)
      continue
    }
    if (entry.kind === 'managed_directory') {
      const backup = join(backupRoot, entry.name)
      if (await lstat(backup).catch(() => null)) {
        conflicts.push({ ...entry, reason: 'backup_exists', backup })
        continue
      }
      await mkdir(backupRoot, { recursive: true, mode: 0o700 })
      await rename(entry.path, backup)
      backedUp.push({ name: entry.name, backup })
      continue
    }
    conflicts.push({ ...entry, reason: 'not_owned' })
  }
  return { removed, backedUp, conflicts, backupRoot, after: await inspectLegacyCodexSkills(home, sourceDir) }
}

const ACTIVATION_START = '<!-- capital-agent:auto-activation:start -->'
const ACTIVATION_END = '<!-- capital-agent:auto-activation:end -->'
export const activationRuleBlock = `${ACTIVATION_START}
## Capital Agent 自动研发入口

当前目录位于 Git 仓库中或包含多个 Git 仓库，且用户意图是实现功能、修复问题、重构、补测试、代码评审或发布交付时，必须在实质分析或修改前加载已安装的 \`cap\` Skill。从当前需求、工作目录、涉及文件和代码调用关系判断改动落点。无需用户报仓库名或手动切仓。在多仓父目录先只读定位，禁止批量登记。只读参考可直接查看，不登记为开发目标。对任务所需的每个独立仓库分别运行 \`scripts/cap-status.mjs\`，按实际 Git 根目录各自创建或续接 Task/Session，分别验证、提交和回写。回到先前仓库时复用该仓任务。旧 \`.cap\` 路径只用来核对，不能替用户选仓。仅当目标仍有歧义或已有改动归属冲突时再询问。

Codex MCP 的磁盘配置允许会话在平台暂时不可达时启动，但这不代表本地模式；团队配置下每个新研发任务仍必须检查当前宿主是否实际暴露 Capital Agent MCP 工具，并把结果作为 \`loaded\` / \`missing\` 传给 \`scripts/cap-status.mjs --mcp-runtime\`，主动尝试平台握手。若返回 \`session_root_blocked\`，先核对同一项目的多个副本和任务归属。若返回 \`restart_required\`，先提示用户选择“重启后使用团队模式”或“本次明确改用本地模式继续”；用户选择本地继续后，使用 \`--allow-local-once\` 重跑状态检查，本次选择只绑定当前运行会话 + 分支 + Task，不创建平台 Task、不回写经验或 Server Gate，也不修改机器的团队模式配置；新会话或 MCP 恢复加载时必须再次走团队尝试。若 \`CAPITAL_AGENT_MODE=local\`，按纯本地流程完成代码侦察、实现和本地证据，不连接平台、不创建 Task、不写 Outbox；否则按 Skill 要求完成平台握手、创建或绑定统一 Task、实现和证据回写。不要等待用户显式输入 \`$cap\` 或 \`/cap\`。

纯问答、概念讨论、调研、翻译、状态查询，以及明确不需要代码或仓库变更的请求，不创建平台 Task。MCP 已加载但远端调用临时失败时，必须明确报告离线降级及影响，不得宣称已经同步；MCP 未加载且团队模式已配置时，必须先取得用户“本次本地继续”的明确选择，不能静默降级。用户的显式指令始终优先。
${ACTIVATION_END}`

export const cursorActivationRuleBlock = activationRuleBlock

export async function installActivationRule(filePath, block = activationRuleBlock) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const existing = await readFile(filePath, 'utf8').catch(() => '')
  const start = existing.indexOf(ACTIVATION_START)
  const end = existing.indexOf(ACTIVATION_END)
  let next
  if (start >= 0 && end >= start) {
    next = `${existing.slice(0, start)}${block}${existing.slice(end + ACTIVATION_END.length)}`
  } else {
    next = `${existing.trimEnd()}${existing.trim() ? '\n\n' : ''}${block}\n`
  }
  await writeFile(filePath, next, { mode: 0o600 })
  return { filePath, changed: next !== existing }
}

export async function hasActivationRule(filePath) {
  const content = await readFile(filePath, 'utf8').catch(() => '')
  return content.includes(ACTIVATION_START) && content.includes(ACTIVATION_END)
}

function windowsComparablePath(value = '') {
  return String(value).replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

async function linkPointsTo(target, source, platform = process.platform) {
  try {
    const linked = await readlink(target)
    if (linked === source) return true
    if (platform !== 'win32') return false
    const [actual, expected] = await Promise.all([realpath(target), realpath(source)])
    return windowsComparablePath(actual) === windowsComparablePath(expected)
  } catch { return false }
}

export async function hasSkillLink(sourceDir, targetDir, name = 'cap', platform = process.platform) {
  try {
    const target = join(targetDir, name)
    const stat = await lstat(target)
    return stat.isSymbolicLink() && await linkPointsTo(target, join(sourceDir, name), platform)
  } catch { return false }
}

// The Git cache says nothing about the instructions copied into each editor.
// Never bootstrap a missing block during a background check.
async function syncManagedBlock(path, block) {
  const info = await lstat(path).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!info) return null
  if (!info.isFile() || info.nlink !== 1) throw new Error('unsafe_rule_file')
  const original = await readFile(path, 'utf8')
  const start = original.indexOf(ACTIVATION_START)
  const end = original.indexOf(ACTIVATION_END)
  if (start < 0 && end < 0) return null
  if (start < 0 || end < start || original.lastIndexOf(ACTIVATION_START) !== start ||
      original.lastIndexOf(ACTIVATION_END) !== end || original.includes('\uFFFD')) {
    throw new Error('ambiguous_rule_block')
  }
  const after = end + ACTIVATION_END.length
  if ((start && original[start - 1] !== '\n' && original.slice(0, start) !== '\uFEFF') ||
      (after < original.length && !/^\r?\n/.test(original.slice(after)))) throw new Error('inline_rule_markers')
  const current = original.slice(start, after)
  if (current.replaceAll('\r\n', '\n') === block) return false
  const replacement = current.includes('\r\n') ? block.replaceAll('\n', '\r\n') : block
  const next = original.slice(0, start) + replacement + original.slice(after)

  const temporary = path + '.' + randomUUID() + '.tmp'
  await writeFile(temporary, next, { flag: 'wx', mode: info.mode & 0o777 })
  try {
    await chmod(temporary, info.mode & 0o777)
    const latest = await lstat(path)
    if (latest.dev !== info.dev || latest.ino !== info.ino || latest.mode !== info.mode || await readFile(path, 'utf8') !== original) {
      throw new Error('client_rules_changed')
    }
    await rename(temporary, path)
    return true
  } finally {
    await unlink(temporary).catch(() => {})
  }
}

async function syncLinkedActivationRules(home, root) {
  const targets = skillTargets(home)
  const managed = [], updated = [], failed = []
  for (const [client, path] of Object.entries(activationRuleTargets(home))) {
    if (!await hasSkillLink(join(root, 'skills'), targets[client])) continue
    try {
      const changed = await syncManagedBlock(path, client === 'cursor' ? cursorActivationRuleBlock : activationRuleBlock)
      if (changed !== null) managed.push(client)
      if (changed) updated.push(client)
    } catch {
      failed.push(client)
    }
  }
  return { managed, updated, failed }
}

export async function refreshActivationRules(home, sourceRoot) {
  const root = await realpath(sourceRoot)
  const manifest = await inspectInstallManifest(home, root)
  if (manifest.recorded?.sourceRoot !== root) throw new Error('请在现有安装链接的 Skills 仓库更新')
  if (gitText(root, ['status', '--porcelain'])) throw new Error('Skills 工作区有未提交改动，未刷新入口规则')
  const { managed, failed } = await syncLinkedActivationRules(home, root)
  if (failed.length) throw new Error('请检查客户端托管标记和文件权限 ' + failed.join('、'))
  if (!managed.length) throw new Error('未找到当前安装的托管规则，请使用原安装方式重新注册')
  if (!manifest.ok) await writeInstallManifest(home, root)
  return managed
}

export async function installCursorActivationRule(filePath) {
  const result = await installActivationRule(filePath, cursorActivationRuleBlock)
  const content = await readFile(filePath, 'utf8')
  if (/^---\r?\n[\s\S]*?\r?\n---\r?\n/.test(content)) return result
  const next = `---\ndescription: Automatically use Capital Agent for real development work\nalwaysApply: true\n---\n\n${content}`
  await writeFile(filePath, next, { mode: 0o600 })
  return { filePath, changed: true }
}

const CODEX_MCP_START = '# capital-agent:mcp:start'
const CODEX_MCP_END = '# capital-agent:mcp:end'
const codexMcpEndpoint = serverUrl => `${normalizeServerUrl(serverUrl)}/api/mcp/message`
const helperCommand = (nodePath, helperPath) => `${JSON.stringify(nodePath)} ${JSON.stringify(helperPath)}`

export async function installCodexMcpConfig(filePath, serverUrl, nodePath, helperPath) {
  await mkdir(join(filePath, '..'), { recursive: true, mode: 0o700 })
  const existing = await readFile(filePath, 'utf8').catch(() => '')
  const block = `${CODEX_MCP_START}\n[mcp_servers.capital-agent]\nurl = ${JSON.stringify(codexMcpEndpoint(serverUrl))}\nhttp_headers_helper = ${JSON.stringify(helperCommand(nodePath, helperPath))}\nrequired = false\n${CODEX_MCP_END}`
  let base = existing
  const managedStart = base.indexOf(CODEX_MCP_START); const managedEnd = base.indexOf(CODEX_MCP_END)
  if (managedStart >= 0 && managedEnd >= managedStart) base = `${base.slice(0, managedStart)}${base.slice(managedEnd + CODEX_MCP_END.length)}`
  const lines = base.split(/\r?\n/); const kept = []; let skipping = false
  for (const line of lines) {
    if (line.trim() === '[mcp_servers.capital-agent]') { skipping = true; continue }
    if (skipping && /^\s*\[/.test(line)) skipping = false
    if (skipping) continue
    kept.push(line)
  }
  base = kept.join('\n')
  const next = `${base.trimEnd()}${base.trim() ? '\n\n' : ''}${block}\n`
  await writeFile(filePath, next, { mode: 0o600 })
  return { filePath, changed: next !== existing }
}

export async function hasCodexMcpConfig(filePath, serverUrl = '', helperPath = '') {
  const state = await inspectCodexMcpConfig(filePath, serverUrl, helperPath)
  return state.registered && state.valid
}

function parseStdioEntry(entry = {}) {
  const command = String(entry.command || '').trim()
  const args = Array.isArray(entry.args) ? entry.args.filter(value => typeof value === 'string') : []
  const wrapperPath = args.find(value => basename(value) === 'mcp-remote.mjs') || ''
  return { registered: Boolean(command && wrapperPath), command, args, wrapperPath }
}

async function withEntryValidity(entry = {}, expectedWrapperPath = '') {
  const valid = entry.registered ? await lstat(entry.wrapperPath).then(stat => stat.isFile() || stat.isSymbolicLink()).catch(() => false) : false
  return { ...entry, ...(expectedWrapperPath ? { current: entry.wrapperPath === expectedWrapperPath } : {}), valid }
}

function tomlString(section, name) {
  const literal = section.match(new RegExp(`^\\s*${name}\\s*=\\s*("(?:\\\\.|[^"])*")`, 'm'))?.[1]
  try { return literal ? JSON.parse(literal) : '' } catch { return '' }
}

function tomlBoolean(section, name, fallback = false) {
  const literal = section.match(new RegExp(`^\\s*${name}\\s*=\\s*(true|false)\\s*(?:#.*)?$`, 'mi'))?.[1]
  return literal ? literal.toLowerCase() === 'true' : fallback
}

function helperScriptPath(command = '') {
  const quoted = [...String(command).matchAll(/"((?:\\.|[^"])*)"/g)].map(match => {
    try { return JSON.parse(`"${match[1]}"`) } catch { return '' }
  })
  return quoted.find(value => basename(value) === 'mcp-http-headers.mjs') || ''
}

export async function inspectCodexMcpConfig(filePath, expectedServerUrl = '', expectedHelperPath = '') {
  const content = await readFile(filePath, 'utf8').catch(() => '')
  const marker = '[mcp_servers.capital-agent]'
  const start = content.indexOf(marker)
  if (start < 0) return { registered: false, transport: 'missing', valid: false, reason: 'not_registered' }
  const remainder = content.slice(start + marker.length)
  const nextSection = remainder.search(/^\s*\[/m)
  const section = nextSection >= 0 ? remainder.slice(0, nextSection) : remainder
  const url = tomlString(section, 'url')
  const headersHelper = tomlString(section, 'http_headers_helper')
  if (url || headersHelper) {
    const required = tomlBoolean(section, 'required', false)
    const helperPath = helperScriptPath(headersHelper)
    const expectedUrl = expectedServerUrl ? codexMcpEndpoint(expectedServerUrl) : url
    const helperAvailable = helperPath ? await lstat(helperPath).then(stat => stat.isFile() || stat.isSymbolicLink()).catch(() => false) : false
    const current = Boolean(url === expectedUrl && (!expectedHelperPath || helperPath === expectedHelperPath))
    const valid = Boolean(url && headersHelper && helperAvailable && current && !required)
    const reason = valid ? '' : required ? 'required_startup_blocks_session' : !helperAvailable ? 'headers_helper_unavailable' : 'http_config_mismatch'
    return { registered: Boolean(url || headersHelper), transport: 'streamable-http', url, headersHelper, helperPath, required, current, valid, reason }
  }
  const command = section.match(/^\s*command\s*=\s*("(?:\\.|[^"])*")/m)?.[1]
  const argsLiteral = section.match(/^\s*args\s*=\s*(\[[^\r\n]*\])/m)?.[1]
  try {
    const entry = parseStdioEntry({ command: command ? JSON.parse(command) : '', args: argsLiteral ? JSON.parse(argsLiteral) : [] })
    const args = argsLiteral ? JSON.parse(argsLiteral) : []
    const local = args.some(value => /mcp-stdio\.(?:sh|mjs|js)$/i.test(value))
    const remote = args.some(value => basename(value) === 'mcp-remote.mjs')
    return { ...entry, registered: Boolean(command), transport: local ? 'stdio-local' : remote ? 'stdio-remote' : 'stdio', current: false, valid: false, reason: local ? 'team_transport_local_stdio' : 'legacy_transport' }
  } catch {
    return { registered: false, transport: 'invalid', current: false, valid: false, reason: 'invalid_config' }
  }
}

export async function probeRemoteMcp(serverUrl, userKey, fetchImpl = fetch) {
  const endpoint = codexMcpEndpoint(serverUrl)
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'x-user-key': userKey }
  const call = async (id, method, params = {}) => {
    const response = await fetchImpl(endpoint, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(10_000) })
    const body = await response.json().catch(() => ({}))
    if (!response.ok || body.error) throw new Error(body.error?.message || `MCP HTTP ${response.status}`)
    return body.result || {}
  }
  try {
    const initialized = await call(1, 'initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'capital-agent-setup-doctor', version: '1' } })
    const listed = await call(2, 'tools/list')
    const tools = Array.isArray(listed.tools) ? listed.tools.map(tool => String(tool.name || '')).filter(Boolean) : []
    return { ok: Boolean(initialized.serverInfo && tools.length), tools }
  } catch (error) {
    return { ok: false, tools: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export async function installCursorMcpConfig(filePath, nodePath, wrapperPath) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const existing = await readFile(filePath, 'utf8').catch(() => '')
  let config = {}
  if (existing.trim()) {
    try { config = JSON.parse(existing) } catch { throw new Error(`Cursor MCP 配置不是有效 JSON，未覆盖：${filePath}`) }
  }
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error(`Cursor MCP 配置必须是 JSON 对象，未覆盖：${filePath}`)
  const mcpServers = config.mcpServers && !Array.isArray(config.mcpServers) && typeof config.mcpServers === 'object' ? config.mcpServers : {}
  const nextConfig = { ...config, mcpServers: { ...mcpServers, 'capital-agent': { command: nodePath, args: [wrapperPath] } } }
  const next = `${JSON.stringify(nextConfig, null, 2)}\n`
  await writeFile(filePath, next, { mode: 0o600 })
  return { filePath, changed: next !== existing }
}

export async function hasCursorMcpConfig(filePath, wrapperPath = '') {
  const state = await inspectCursorMcpConfig(filePath)
  return state.registered && state.valid && (!wrapperPath || state.wrapperPath === wrapperPath)
}

export async function inspectCursorMcpConfig(filePath) {
  try {
    const config = JSON.parse(await readFile(filePath, 'utf8'))
    return withEntryValidity(parseStdioEntry(config?.mcpServers?.['capital-agent']))
  } catch { return withEntryValidity({}) }
}

export async function inspectClaudeMcpConfig(filePath) {
  try {
    const config = JSON.parse(await readFile(filePath, 'utf8'))
    return withEntryValidity(parseStdioEntry(config?.mcpServers?.['capital-agent']))
  } catch { return withEntryValidity({}) }
}

export async function installClaudeMcpConfig(filePath, nodePath, wrapperPath) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const existing = await readFile(filePath, 'utf8').catch(() => '')
  let config = {}
  if (existing.trim()) {
    try { config = JSON.parse(existing) } catch { throw new Error(`Claude MCP 配置不是有效 JSON，未覆盖：${filePath}`) }
  }
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error(`Claude MCP 配置必须是 JSON 对象，未覆盖：${filePath}`)
  const mcpServers = config.mcpServers && !Array.isArray(config.mcpServers) && typeof config.mcpServers === 'object' ? config.mcpServers : {}
  const nextConfig = { ...config, mcpServers: { ...mcpServers, 'capital-agent': { type: 'stdio', command: nodePath, args: [wrapperPath], env: {} } } }
  const next = `${JSON.stringify(nextConfig, null, 2)}\n`
  await writeFile(filePath, next, { mode: 0o600 })
  return { filePath, changed: next !== existing }
}

export async function installSkillLinks(sourceDir, targetDir, skillNames = publicSkillNames, platform = process.platform) {
  const { readdir } = await import('fs/promises')
  await mkdir(targetDir, { recursive: true })
  const entries = await readdir(sourceDir, { withFileTypes: true })
  const available = new Set(entries.filter(item => item.isDirectory()).map(item => item.name))
  const selected = [...new Set(skillNames)].filter(name => available.has(name))

  // 升级时清理旧版本安装的内部阶段链接。只删除仍指向本技能包 sourceDir 的软链接，
  // 不碰用户自己创建的目录、文件或指向其他来源的同名 Skill。
  for (const entry of entries.filter(item => item.isDirectory() && !selected.includes(item.name))) {
    const target = join(targetDir, entry.name)
    try {
      const stat = await lstat(target)
      if (stat.isSymbolicLink() && await linkPointsTo(target, join(sourceDir, entry.name), platform)) await unlink(target)
    } catch {}
  }
  for (const name of legacySkillNames) {
    const target = join(targetDir, name)
    try {
      const stat = await lstat(target)
      if (stat.isSymbolicLink() && await linkPointsTo(target, join(sourceDir, name), platform)) await unlink(target)
    } catch {}
  }

  const installed = []
  for (const name of selected) {
    const source = join(sourceDir, name); const target = join(targetDir, name)
    try {
      const stat = await lstat(target)
      if (!stat.isSymbolicLink()) continue
      if (await linkPointsTo(target, source, platform)) { installed.push(name); continue }
      await unlink(target)
    } catch {}
    await symlink(source, target, platform === 'win32' ? 'junction' : 'dir')
    installed.push(name)
  }
  return installed
}

export const normalizeServerUrl = value => {
  const url = new URL(String(value || '').trim())
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('平台地址必须是 HTTP(S)')
  if (url.username || url.password || url.search || url.hash) throw new Error('平台地址不能包含用户信息、查询参数或片段')
  if (url.protocol !== 'https:' && !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)) {
    throw new Error('非回环平台地址必须使用 HTTPS')
  }
  return url.toString().replace(/\/+$/, '')
}

export async function pollDeviceAuthorization(serverUrl, secret, { fetchImpl = fetch, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), expiresIn = 600, interval = 2 } = {}) {
  serverUrl = normalizeServerUrl(serverUrl)
  const deadline = Date.now() + expiresIn * 1000
  while (Date.now() < deadline) {
    const response = await fetchImpl(`${serverUrl}/api/device-auth/token`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_secret: secret }) })
    const body = await response.json()
    if (response.ok && body.data?.user_key) return body.data.user_key
    if (response.status !== 202) throw new Error(body.msg || '设备授权失败')
    await wait(interval * 1000)
  }
  throw new Error('设备授权已超时，请重新运行安装')
}

export async function checkPlatformConnection(serverUrl, userKey, fetchImpl = fetch) {
  if (!serverUrl || !userKey) return false
  try {
    serverUrl = normalizeServerUrl(serverUrl)
    const response = await fetchImpl(`${serverUrl}/api/auth/heartbeat`, { method: 'PUT', headers: { 'x-user-key': userKey } })
    return response.ok
  } catch { return false }
}

export async function checkPlatformHandshake(serverUrl, userKey, fetchImpl = fetch, client = {}) {
  if (!serverUrl || !userKey) return { ok: false, reason: 'missing_config' }
  try { serverUrl = normalizeServerUrl(serverUrl) } catch { return { ok: false, reason: 'invalid_server_url' } }
  try {
    const response = await fetchImpl(`${serverUrl}/api/auth/handshake`, { method: 'PUT', headers: { 'x-user-key': userKey, 'Content-Type': 'application/json' }, body: JSON.stringify(client && typeof client === 'object' ? client : {}) })
    const body = await response.json().catch(() => ({}))
    const data = body.data || {}
    return { ok: response.ok && data.capabilities?.taskWrite === true && data.capabilities?.commitReconcile === true, status: response.status, reason: response.ok ? '' : 'http_rejected', ...data }
  } catch (error) {
    const fallback = systemCurlJson(`${serverUrl}/api/auth/handshake`, {
      method: 'PUT', headers: { 'x-user-key': userKey, 'Content-Type': 'application/json' }, body: JSON.stringify(client && typeof client === 'object' ? client : {}),
    })
    if (fallback) {
      const data = fallback.body?.data || {}
      return { ok: fallback.ok && data.capabilities?.taskWrite === true && data.capabilities?.commitReconcile === true, status: fallback.status, reason: fallback.ok ? '' : 'http_rejected', transport: 'system_curl', ...data }
    }
    return { ok: false, reason: 'direct_probe_unavailable', errorCode: String(error?.cause?.code || error?.code || '').slice(0, 80) }
  }
}

function curlConfigValue(value = '') { return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '') }

export function systemCurlJson(url, { method = 'GET', headers = {}, body = '' } = {}, { platform = process.platform, execFileSyncImpl = execFileSync } = {}) {
  try {
    const target = new URL(url); const address = resolveSystemAddresses(target.hostname, { platform, execFileSyncImpl })[0]
    const lines = ['silent', 'show-error', 'connect-timeout = 5', 'max-time = 15', `url = "${curlConfigValue(url)}"`, `request = "${curlConfigValue(method)}"`]
    if (address) lines.push(`resolve = "${curlConfigValue(target.hostname)}:${target.port || (target.protocol === 'https:' ? '443' : '80')}:${curlConfigValue(address)}"`)
    for (const [name, value] of Object.entries(headers)) lines.push(`header = "${curlConfigValue(name)}: ${curlConfigValue(value)}"`)
    if (body) lines.push(`data = "${curlConfigValue(body)}"`)
    lines.push('write-out = "\\n%{http_code}"')
    const output = execFileSyncImpl(platform === 'win32' ? 'curl.exe' : 'curl', ['--config', '-'], { input: `${lines.join('\n')}\n`, encoding: 'utf8', timeout: 20_000, stdio: ['pipe', 'pipe', 'ignore'] })
    const split = output.lastIndexOf('\n'); if (split < 0) return null
    const status = Number(output.slice(split + 1).trim()); const rawBody = output.slice(0, split)
    return { ok: status >= 200 && status < 300, status, body: JSON.parse(rawBody || '{}') }
  } catch { return null }
}

export async function bootstrapLocalTestProvider(serverUrl, userKey, client = {}, fetchImpl = fetch) {
  serverUrl = normalizeServerUrl(serverUrl)
  const response = await fetchImpl(`${serverUrl}/api/auth/local-test-provider/bootstrap`, {
    method: 'POST',
    headers: { 'x-user-key': userKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: client.clientId, clientName: client.clientName }),
  })
  const body = await response.json().catch(() => ({}))
  if (!response.ok || !body.data?.runnerId || !body.data?.runnerCredential) throw new Error(body.msg || '本地 Test Provider 注册失败')
  return body.data
}

export async function installLocalTestProvider({ home, source, serverUrl, registration, clientId }) {
  serverUrl = normalizeServerUrl(serverUrl)
  const directory = join(home, '.capital-agent', 'runner')
  const runtimePath = join(directory, 'local-test-provider.mjs')
  const configPath = join(directory, 'config.json')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  await copyFile(source, runtimePath)
  await chmod(runtimePath, 0o700)
  await writeFile(configPath, `${JSON.stringify({
    serverUrl,
    runnerId: registration.runnerId,
    runnerCredential: registration.runnerCredential,
    clientId,
    capabilities: ['test'],
    runtimeVersion: 'skills-local-test-provider-v1',
  }, null, 2)}\n`, { mode: 0o600 })
  await chmod(configPath, 0o600)
  return { runtimePath, configPath }
}

export async function inspectLocalTestProvider(home) {
  const directory = join(home, '.capital-agent', 'runner')
  const runtimePath = join(directory, 'local-test-provider.mjs')
  const configPath = join(directory, 'config.json')
  try {
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    const runtime = await lstat(runtimePath)
    config.serverUrl = normalizeServerUrl(config.serverUrl)
    const credentialsReady = Boolean(config.serverUrl && config.runnerId && config.runnerCredential && Array.isArray(config.capabilities) && config.capabilities.length === 1 && config.capabilities[0] === 'test')
    return { ok: runtime.isFile() && credentialsReady, runtimePath, configPath, config }
  } catch {
    return { ok: false, runtimePath, configPath, config: {} }
  }
}

export async function checkLocalTestProvider(config = {}, fetchImpl = fetch) {
  if (!config.serverUrl || !config.runnerId || !config.runnerCredential) return { ok: false, reason: 'missing_config' }
  try { config = { ...config, serverUrl: normalizeServerUrl(config.serverUrl) } } catch { return { ok: false, reason: 'invalid_server_url' } }
  try {
    const response = await fetchImpl(`${config.serverUrl}/api/execution/runner/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-runner-id': config.runnerId, 'x-runner-token': config.runnerCredential },
      body: JSON.stringify({ capabilities: { doctor: true, test: true, patch: false } }),
    })
    return { ok: response.ok, status: response.status }
  } catch {
    const fallback = systemCurlJson(`${config.serverUrl}/api/execution/runner/heartbeat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-runner-id': config.runnerId, 'x-runner-token': config.runnerCredential },
      body: JSON.stringify({ capabilities: { doctor: true, test: true, patch: false } }),
    })
    if (fallback) return { ok: fallback.ok, status: fallback.status, transport: 'system_curl' }
    return { ok: false, reason: 'network_error' }
  }
}
