import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { captureTaskBaseline, inspectPreexistingDirtyOverlap, migrateLegacyTaskBaseline, readTaskBaseline } from './cap-worktree-baseline.mjs'
import { inspectTaskContext } from './cap-runtime.mjs'
import { inspectContextFingerprint } from './cap-context-fingerprint.mjs'
import { createTestImpact } from '../runtime/execution/test-state.mjs'
import { inspectCandidateSourceEvidence } from './client-delivery.mjs'

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

async function writeContext(f, { task = true } = {}) {
  await mkdir(join(f.root, '.cap'), { recursive: true })
  await writeFile(join(f.root, '.cap/STATE.md'), `${task ? `task-id: ${f.taskId}\n` : ''}branch: codex/fix-ticket-memory\nworktree: ${f.root}\n`)
  const fp = await inspectContextFingerprint(f.root)
  await writeFile(join(f.root, '.cap/task-context.md'), `# Task Context
- intent: Verify baseline ownership boundaries
- branch: codex/fix-ticket-memory
- head: ${git(f.root, 'rev-parse', 'HEAD')}
- profile-used-as: index-only
- index-fingerprint: ${fp.index}
- worktree-fingerprint: ${fp.worktree}
- untracked-fingerprint: ${fp.untracked}
## Entry points
- \`task.txt\` — fixture
## Call chain and data flow
- Baseline to implementation guard
## Similar implementations
- schema 1
## History usage
- candidates: none
- outcome: not_used
- reason: isolated fixture
- plan-impact: none
- verification-impact: none
## Tests and environment
- \`task.txt\` — fixture verification
## Evidence sources
- \`base.txt\` — local fixture
## External operation boundary
- environment: local-only
- authorization: fixture verification only
- minimum-impact: fixture
- recovery: remove fixture
- invalidates-on: fixture changes
## Impact surface
- modify: \`task.txt\` — fixture
## Profile drift
- none
`)
}

test('implementation guard rejects a missing baseline while audit remains read-only', async t => {
  const f = await fixture(t)
  await writeContext(f)
  await assert.rejects(inspectTaskContext(f.root, { stage: 'implement', checkSemantic: false, environment: {} }),
    error => error.blockers.some(item => item.code === 'task_baseline_missing'))
  assert.equal((await inspectTaskContext(f.root, { stage: 'test', checkSemantic: false, environment: {} })).ok, true)
  assert.deepEqual(await inspectCandidateSourceEvidence(f.root, git(f.root, 'rev-parse', 'HEAD')),
    { ok: false, reason: 'candidate_task_baseline_missing' })
})

test('implementation guard rejects migrated unknown ownership', async t => {
  const f = await fixture(t)
  await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  await writeContext(f)
  await assert.rejects(inspectTaskContext(f.root, { stage: 'implement', checkSemantic: false, environment: {} }),
    error => error.blockers.some(item => item.code === 'task_baseline_ownership_unverified'))
})

test('new schema 1 baseline and no-Task context preserve implementation behavior', async t => {
  const f = await fixture(t)
  await writeContext(f, { task: false })
  assert.equal((await inspectTaskContext(f.root, { stage: 'implement', checkSemantic: false, environment: {} })).ok, true)
  await captureTaskBaseline(f.root, f.taskId)
  await writeContext(f)
  assert.equal((await inspectTaskContext(f.root, { stage: 'implement', checkSemantic: false, environment: {} })).ok, true)
})

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cap-legacy-baseline-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'codex/fix-ticket-memory')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'user.name', 'Test')
  await writeFile(join(root, '.gitignore'), '.cap/\n')
  await writeFile(join(root, 'base.txt'), 'base\n')
  git(root, 'add', '.gitignore')
  git(root, 'add', 'base.txt'); git(root, 'commit', '-m', 'base')
  const baseCommit = git(root, 'rev-parse', 'HEAD')
  await writeFile(join(root, 'task.txt'), 'task change\n')
  git(root, 'add', 'task.txt'); git(root, 'commit', '-m', 'task change')
  git(root, 'remote', 'add', 'origin', 'https://github.com/RainFlashPoint/capital-agent-ticket.git')
  const taskId = 'task_f5109675-8985-4085-a2ab-e7268df594c6'
  const repositoryId = 'repo_d1235f96-0835-4a14-965b-b7695fe373f1'
  const task = { id: taskId, repositoryId, repoUrl: 'https://github.com/RainFlashPoint/capital-agent-ticket.git', branch: 'codex/fix-ticket-memory', baseCommit, taskContract: { baseCommit }, createdAt: '2026-11-16T08:54:19.230Z' }
  const fetchImpl = async (url, options) => {
    assert.equal(url, `https://agent.example/api/tasks/${taskId}`)
    assert.equal(options.headers['x-user-key'], 'fixture-secret')
    return { ok: true, status: 200, json: async () => ({ code: 0, data: task }) }
  }
  const oldUrl = process.env.CAPITAL_AGENT_SERVER_URL
  const oldKey = process.env.CAPITAL_AGENT_USER_KEY
  process.env.CAPITAL_AGENT_SERVER_URL = 'https://agent.example'
  process.env.CAPITAL_AGENT_USER_KEY = 'fixture-secret'
  t.after(() => {
    if (oldUrl === undefined) delete process.env.CAPITAL_AGENT_SERVER_URL
    else process.env.CAPITAL_AGENT_SERVER_URL = oldUrl
    if (oldKey === undefined) delete process.env.CAPITAL_AGENT_USER_KEY
    else process.env.CAPITAL_AGENT_USER_KEY = oldKey
  })
  t.mock.method(globalThis, 'fetch', fetchImpl)
  return { root, taskId, repositoryId, baseCommit, fetchImpl }
}

test('legacy migration records canonical base but leaves unavailable ownership unknown', async t => {
  const f = await fixture(t)
  // Preserve the canonical base even though HEAD has already advanced.
  const result = await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  assert.equal(result.created, true)
  assert.equal(result.payload.schema, 2)
  assert.equal(result.payload.baseCommit, f.baseCommit)
  assert.equal(result.payload.head, f.baseCommit)
  assert.equal(result.payload.createdAt, '2026-11-16T08:54:19.230Z')
  assert.equal(Object.hasOwn(result.payload, 'capturedAt'), false)
  assert.equal(result.payload.dirtyPaths, null)
  assert.equal(result.payload.ownershipStatus, 'unknown')
  assert.ok(result.payload.migratedAt)
  const loaded = await readTaskBaseline(f.root, f.taskId)
  assert.equal(loaded.ownershipStatus, 'unknown')
  assert.deepEqual(loaded.baseline.dirtyPaths, null)
})

test('legacy baseline migration rejects Task, repository and evidence mismatches without writing', async t => {
  const f = await fixture(t)
  const cases = [
    { repositoryId: 'repo_other', taskChange: {} },
    { repositoryId: f.repositoryId, taskChange: { id: 'task_other' } },
    { repositoryId: f.repositoryId, taskChange: { baseCommit: 'a'.repeat(40), taskContract: { baseCommit: 'a'.repeat(40) } } },
    { repositoryId: f.repositoryId, taskChange: { taskContract: { baseCommit: 'b'.repeat(40) } } },
  ]
  for (const item of cases) {
    const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: { ...{
      id: f.taskId, repositoryId: f.repositoryId, repoUrl: 'https://github.com/RainFlashPoint/capital-agent-ticket.git', branch: 'codex/fix-ticket-memory', baseCommit: f.baseCommit,
      taskContract: { baseCommit: f.baseCommit }, createdAt: '2026-11-16T08:54:19.230Z',
    }, ...item.taskChange } }) })
    await assert.rejects(migrateLegacyTaskBaseline(f.root, f.taskId, {
      repositoryId: item.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl,
    }))
  }
  const loaded = await readTaskBaseline(f.root, f.taskId)
  assert.equal(loaded.baseline, null)
})

test('unknown legacy ownership blocks planned code overlap', async t => {
  const f = await fixture(t)
  await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  const result = await inspectPreexistingDirtyOverlap(f.root, f.taskId, [
    '## Impact surface\n- modify: `backend/app/example.mjs` — test scope\n',
  ].join(''))
  assert.equal(result.ownershipVerified, false)
  assert.equal(result.ownershipStatus, 'unknown')
  assert.equal(result.overlap, null)
})

test('unknown ownership permits exact-base impact audit but blocks candidate delivery', async t => {
  const f = await fixture(t)
  await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  await mkdir(join(f.root, '.cap'), { recursive: true })
  await writeFile(join(f.root, '.cap/STATE.md'), [
    'stage: test', 'status: in-progress', `task-id: ${f.taskId}`, 'session-id: session-old-task',
    'branch: codex/fix-ticket-memory', `base-commit: ${f.baseCommit}`, `worktree: ${f.root}`, '',
  ].join('\n'))
  const changedFiles = git(f.root, 'diff', '--no-renames', '--name-only', `${f.baseCommit}...HEAD`).split(/\r?\n/).filter(Boolean)
  const impact = await createTestImpact(f.root, {
    changedFiles, activeChecks: ['logic'],
    targetedCommands: [[process.execPath, '-e', 'process.exit(0)']],
    fullCommand: [process.execPath, '-e', 'process.stdout.write("full-pass")'],
  })
  assert.equal(impact.identity.baseCommit, f.baseCommit)
  assert.deepEqual(impact.plan.changedFiles, changedFiles)
  const candidate = await inspectCandidateSourceEvidence(f.root, git(f.root, 'rev-parse', 'HEAD'))
  assert.deepEqual(candidate, { ok: false, reason: 'candidate_task_baseline_ownership_unverified' })
})

test('a migration cannot replace an existing baseline, even with a different canonical response', async t => {
  const f = await fixture(t)
  const first = await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  await assert.rejects(migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: { ...{
      id: f.taskId, repositoryId: f.repositoryId, repoUrl: 'https://github.com/RainFlashPoint/capital-agent-ticket.git', branch: 'codex/fix-ticket-memory', baseCommit: f.baseCommit,
      taskContract: { baseCommit: f.baseCommit }, createdAt: '2026-11-16T08:54:19.230Z',
    }, title: 'changed canonical projection' } }) }),
  }))
  assert.equal((await readTaskBaseline(f.root, f.taskId)).baseline.migration.evidenceSha256, first.payload.migration.evidenceSha256)
})

test('normal capture reuses a migrated baseline without recapturing HEAD or ownership', async t => {
  const f = await fixture(t)
  const first = await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  const original = await readFile(first.path, 'utf8')
  const reused = await captureTaskBaseline(f.root, f.taskId)
  assert.equal(reused.created, false)
  assert.equal(reused.payload.baseCommit, f.baseCommit)
  assert.equal(reused.payload.dirtyPaths, null)
  assert.equal(await readFile(first.path, 'utf8'), original)
})

test('reading a migrated baseline on a different branch fails closed', async t => {
  const f = await fixture(t)
  await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  git(f.root, 'checkout', '-b', 'unrelated')
  await assert.rejects(readTaskBaseline(f.root, f.taskId), /task_baseline_branch_mismatch/)
})

test('baseline reader rejects duplicate keys and symlink files', async t => {
  const f = await fixture(t)
  const path = join(f.root, '.cap/local-state/task-baselines', `${f.taskId}.json`)
  await mkdir(join(f.root, '.cap/local-state/task-baselines'), { recursive: true })
  await writeFile(path, JSON.stringify({ schema: 1, taskId: f.taskId, repo: f.root, branch: 'codex/fix-ticket-memory', head: f.baseCommit, capturedAt: '2026-11-16T08:54:19.230Z', dirtyPaths: [] }).replace('{"schema":1', '{"schema":1,"schema":1'))
  await assert.rejects(readTaskBaseline(f.root, f.taskId), /json_duplicate_key/)
  await rm(path)
  const target = join(f.root, 'baseline-target.json')
  await writeFile(target, '{}')
  await symlink(target, path)
  await assert.rejects(readTaskBaseline(f.root, f.taskId), /task_baseline_invalid/)
})

test('schema downgrade cannot turn migrated unknown ownership into verified schema 1', async t => {
  const f = await fixture(t)
  const result = await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  await writeFile(result.path, JSON.stringify({ ...result.payload, schema: 1, dirtyPaths: [], capturedAt: '2026-11-16T08:54:19.230Z' }))
  await assert.rejects(readTaskBaseline(f.root, f.taskId), /task_baseline_invalid/)
})

test('editing ownership to verified cannot unlock a migrated baseline', async t => {
  const f = await fixture(t)
  const result = await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  await writeFile(result.path, JSON.stringify({ ...result.payload, ownershipStatus: 'verified', dirtyPaths: [] }))
  await assert.rejects(readTaskBaseline(f.root, f.taskId), /task_baseline_invalid/)
})

test('a migrated baseline requires current authenticated canonical verification', async t => {
  const f = await fixture(t)
  await migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  })
  await assert.rejects(readTaskBaseline(f.root, f.taskId, {
    serverUrl: 'https://agent.example', userKey: 'fixture-secret',
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }),
  }), /task_baseline_canonical_verification_unavailable/)
  await assert.rejects(readTaskBaseline(f.root, f.taskId, {
    serverUrl: 'https://agent.example', userKey: 'fixture-secret',
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: {
      id: f.taskId, repositoryId: f.repositoryId, repoUrl: 'https://github.com/RainFlashPoint/capital-agent-ticket.git',
      branch: 'codex/fix-ticket-memory', baseCommit: 'a'.repeat(40), taskContract: { baseCommit: 'a'.repeat(40) },
      createdAt: '2026-11-16T08:54:19.230Z',
    } }) }),
  }), /task_baseline_canonical_evidence_mismatch/)
})

test('canonical repository URL and branch must match the target checkout', async t => {
  const f = await fixture(t)
  git(f.root, 'remote', 'set-url', 'origin', 'https://github.com/example/wrong.git')
  await assert.rejects(migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  }), /legacy_baseline_repository_mismatch/)
  git(f.root, 'remote', 'set-url', 'origin', 'https://github.com/RainFlashPoint/capital-agent-ticket.git')
  git(f.root, 'checkout', '-b', 'other-branch')
  await assert.rejects(migrateLegacyTaskBaseline(f.root, f.taskId, {
    repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl,
  }), /legacy_baseline_branch_mismatch/)
})
