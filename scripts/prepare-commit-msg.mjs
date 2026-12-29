#!/usr/bin/env node
import { readFile, appendFile } from 'fs/promises'
import { resolve } from 'path'
import { execFileSync } from 'child_process'
import { inspectTaskBoundary } from './client-delivery.mjs'
import { inspectSessionRoot } from './cap-session-root.mjs'

const messageFile = process.argv[2]
const source = String(process.argv[3] || '')
if (!messageFile) process.exit(0)
let repoRoot = ''
try { repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim() } catch { process.exit(0) }
let sessionRoot
try {
  sessionRoot = await inspectSessionRoot({ repoRoot, environment: process.env, capture: false, requireExisting: true })
  if (sessionRoot.blocked) {
    if (sessionRoot.code === 'session_root_uninitialized') {
      process.stderr.write('✗ cap: 本会话尚未从用户当前打开的仓库运行 cap-status，拒绝提交。先完成 Cap 入口握手。\n')
      process.exit(1)
    }
    process.stderr.write(`✗ cap: 本会话未登记当前工作目录，拒绝在 ${sessionRoot.currentRoot} 提交。请由 Agent 核对目标并运行 cap-status。\n`)
    process.exit(1)
  }
} catch (error) {
  process.stderr.write(`✗ cap: 无法验证会话仓库边界：${error?.message || error}\n`)
  process.exit(1)
}
const state = await readFile(resolve(repoRoot, '.cap/STATE.md'), 'utf8').catch(() => '')
if (!state) process.exit(0)
const git = args => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const boundary = inspectTaskBoundary({ stateText: state, branch: git(['branch', '--show-current']), worktree: repoRoot })
if (boundary.blocked) {
  // An ordinary Git client should neither inherit stale trailers nor be blocked by them.
  if (!sessionRoot.enforced) process.exit(0)
  process.stderr.write(`✗ cap: ${boundary.code}，请先核对本仓的任务归属。\n`)
  process.exit(1)
}
if (['merge', 'squash', 'commit'].includes(source)) process.exit(0)
const stagedFiles = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
  .split(/\r?\n/).map(item => item.trim()).filter(Boolean)
const stagedCode = stagedFiles.some(item => !item.startsWith('.cap/'))
if (stagedCode) {
  const pendingCap = git(['status', '--porcelain', '--untracked-files=all', '--', '.cap'])
    .split(/\r?\n/).filter(Boolean)
    .filter(item => item.startsWith('??') || item[1] !== ' ')
    .filter(item => /(?:^|\s)\.cap\/(?:STATE\.md|task-context\.md|spec\.md|plan\.md|experience\.md|verify\/|review\/)/.test(item))
  if (pendingCap.length > 0) {
    process.stderr.write(`✗ cap: 本次提交包含代码，但仍有未暂存的可见 .cap 活动态：\n${pendingCap.map(item => `  ${item}`).join('\n')}\n  先处理这些可见文件的提交范围；若采用本地活动态策略，须单独完成受审阅的 .cap/HANDOFF.md 团队交接。\n`)
    process.exit(1)
  }
}
const value = names => {
  for (const name of names) {
    const match = state.match(new RegExp(`^\\s*${name}\\s*:\\s*([^\\s#]+)`, 'im'))
    if (match?.[1]) return match[1].trim()
  }
  return ''
}
const taskId = value(['task-id', 'task_id'])
const sessionId = value(['session-id', 'session_id'])
if (taskId && !/^task_[a-zA-Z0-9_-]+$/.test(taskId)) process.exit(0)
const message = await readFile(messageFile, 'utf8').catch(() => '')
const lines = []
if (taskId && !/^Task\s*:/im.test(message)) lines.push(`Task: ${taskId}`)
if (sessionId && !/^Session\s*:/im.test(message)) lines.push(`Session: ${sessionId}`)
if (lines.length) await appendFile(messageFile, `\n${lines.join('\n')}\n`)
