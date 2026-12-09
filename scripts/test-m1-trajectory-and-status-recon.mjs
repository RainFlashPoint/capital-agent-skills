import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { parseArguments, resolveTrajectoryOptions } from './cap-execute.mjs'
import { inspectCapStatus, compactCapStatus } from './cap-status.mjs'

test('cap-execute enables default local trajectory emission and honors --no-trajectory opt-out', () => {
  const defaultOpts = resolveTrajectoryOptions(parseArguments(['run', '--stage', 'implement']), {})
  assert.equal(defaultOpts.scope.tenantId, 'default')
  assert.equal(defaultOpts.emitSignals, true)
  assert.equal('repositoryId' in defaultOpts.scope, false)

  const customOpts = resolveTrajectoryOptions(
    parseArguments(['run', '--trajectory-tenant', 'tenant-acme', '--trajectory-repository', 'repo-acs']),
    {},
  )
  assert.equal(customOpts.scope.tenantId, 'tenant-acme')
  assert.equal(customOpts.scope.repositoryId, 'repo-acs')

  const optedOutFlag = resolveTrajectoryOptions(parseArguments(['run', '--no-trajectory']), { CAP_TRAJECTORY_TENANT_ID: 'tenant-acme' })
  assert.equal(optedOutFlag, undefined)

  const optedOutEnv = resolveTrajectoryOptions(parseArguments(['run']), { CAP_TRAJECTORY_DISABLED: '1' })
  assert.equal(optedOutEnv, undefined)
})

test('cap-status surfaces deterministic local history recon hints when .cap/history/index exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cap-status-history-hints-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: root })
    await writeFile(join(root, 'README.md'), 'fixture\n')
    execFileSync('git', ['add', '.'], { cwd: root })
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: root })
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()

    await mkdir(join(root, '.cap', 'history', 'index'), { recursive: true })
    await writeFile(
      join(root, '.cap', 'STATE.md'),
      `stage: understand\nstatus: in-progress\ntask-id: task-current\ntask-title: 修复注销工单恢复额度问题\nbranch: ${execFileSync('git', ['branch', '--show-current'], { cwd: root, encoding: 'utf8' }).trim()}\n`,
    )
    await writeFile(
      join(root, '.cap', 'history', 'index', 'task-prev.json'),
      JSON.stringify({
        schemaVersion: 1,
        taskId: 'task-prev',
        title: '注销失败工单恢复额度边界',
        intentSummary: '核查 acs_plan 非终态再恢复 vcc_quota 额度',
        keywords: ['注销', '额度', 'acs_plan'],
        branch: 'feat/cancel-quota',
        baseCommit: head,
        deliveryCommit: head,
        completedAt: '2026-12-08T10:00:00.000Z',
        status: 'done',
        knowledgeDisposition: 'local-only',
        artifactRoot: '.cap/history/task-prev',
        experienceIndex: {
          schema: 'cap-experience-index/v1',
          path: '.cap/history/task-prev/experience.md',
          title: '注销失败工单恢复额度边界',
          sourceCommit: head,
          retrievalCues: ['注销', '额度', 'acs_plan', 'recoverQuota'],
          codePaths: ['src/quota/recover.mjs'],
        },
      }, null, 2),
    )

    const status = await inspectCapStatus({ repoRoot: root, offline: true, allowLocalFallback: true, environment: {} })
    assert.ok(status.historyHints, 'expected historyHints to be populated')
    assert.equal(status.historyHints.indexEntries, 1)
    assert.ok(status.historyHints.matchCount >= 1)
    assert.ok(status.historyHints.topMatches.some(item => item.taskId === 'task-prev'), `expected task-prev in ${JSON.stringify(status.historyHints.topMatches)}`)

    const compact = compactCapStatus(status)
    assert.equal(compact.historyHints.indexEntries, 1)
    assert.ok(compact.historyHints.topMatches.length >= 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
