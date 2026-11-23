import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectContextFingerprint } from './cap-context-fingerprint.mjs'
import { inspectCurrentScope, adoptCurrentScope, checkCurrentScope } from './cap-baseline-adoption.mjs'
import { inspectTaskContext } from './cap-runtime.mjs'
import { inspectCandidateSourceEvidence } from './client-delivery.mjs'

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const sha = value => createHash('sha256').update(value).digest('hex')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'cap-baseline-adoption-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  git(root, 'init', '-b', 'codex/fix-ticket-memory')
  git(root, 'config', 'user.email', 'test@example.invalid')
  git(root, 'config', 'user.name', 'Test')
  await writeFile(join(root, '.gitignore'), '.cap/\n')
  await writeFile(join(root, 'base.txt'), 'base\n')
  git(root, 'add', '.gitignore', 'base.txt'); git(root, 'commit', '-m', 'base')
  const baseCommit = git(root, 'rev-parse', 'HEAD')
  await writeFile(join(root, 'task.txt'), 'task change\n')
  git(root, 'add', 'task.txt'); git(root, 'commit', '-m', 'task change')
  git(root, 'remote', 'add', 'origin', 'https://github.com/RainFlashPoint/capital-agent-ticket.git')
  const taskId = 'task_f5109675-8985-4085-a2ab-e7268df594c6', repositoryId = 'repo_d1235f96-0835-4a14-965b-b7695fe373f1'
  await mkdir(join(root, '.cap'), { recursive: true })
  await mkdir(join(root, '.cap/authorization'), { recursive: true })
  await writeFile(join(root, '.cap/authorization/current-scope-adoption.md'), 'authority: user-message:fixture-allow-both\nadopted-at: 2026-11-23T00:00:00.000Z\n')
  await writeFile(join(root, '.cap/STATE.md'), `task-id: ${taskId}\nsession-id: session-old-task\nbranch: codex/fix-ticket-memory\nworktree: ${root}\n`)
  const task = { id: taskId, repositoryId, repoUrl: 'https://github.com/RainFlashPoint/capital-agent-ticket.git', branch: 'codex/fix-ticket-memory', baseCommit, taskContract: { baseCommit }, createdAt: '2026-11-16T08:54:19.230Z' }
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: task }) })
  const oldUrl = process.env.CAPITAL_AGENT_SERVER_URL, oldKey = process.env.CAPITAL_AGENT_USER_KEY
  process.env.CAPITAL_AGENT_SERVER_URL = 'https://agent.example'; process.env.CAPITAL_AGENT_USER_KEY = 'fixture-secret'
  t.mock.method(globalThis, 'fetch', fetchImpl)
  t.after(() => { if (oldUrl === undefined) delete process.env.CAPITAL_AGENT_SERVER_URL; else process.env.CAPITAL_AGENT_SERVER_URL = oldUrl; if (oldKey === undefined) delete process.env.CAPITAL_AGENT_USER_KEY; else process.env.CAPITAL_AGENT_USER_KEY = oldKey })
  return { root, taskId, repositoryId, baseCommit, fetchImpl }
}

async function reviewFor(root, current) {
  const fp = current.fingerprint
  await mkdir(join(root, '.cap/review'), { recursive: true })
  await writeFile(join(root, '.cap/review/independent.md'), [
    'review-kind: fresh-context-independent',
    `source-commit: ${current.candidateCommit}`,
    `base-commit: ${current.baseCommit}`,
    `context-fingerprint: ${fp.index}:${fp.worktree}:${fp.untracked}`,
    'verdict: CLEAN',
    'independence: fresh-context',
    'source-mutated: false',
    'scope: full-baseline-diff',
    `path-set-sha256: ${current.pathSetSha256}`,
    '',
    'Independent review confirms the complete canonical base-to-candidate path set.',
  ].join('\n'))
}

async function prepare(f) {
  const { migrateLegacyTaskBaseline } = await import('./cap-worktree-baseline.mjs')
  await migrateLegacyTaskBaseline(f.root, f.taskId, { repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  const inspected = await inspectCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  await reviewFor(f.root, inspected.current)
  return inspected.current
}

test('current adoption records the complete canonical diff and keeps history unknown', async t => {
  const f = await fixture(t)
  const current = await prepare(f)
  const result = await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  assert.equal(result.record.historicalOwnership, 'unknown')
  assert.deepEqual(result.record.changedFiles, ['task.txt'])
  assert.equal(result.record.pathSetSha256, current.pathSetSha256)
  assert.equal((await checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })).ok, true)
})

test('adoption requires the entire path set and independent review binding', async t => {
  const f = await fixture(t)
  await prepare(f)
  const reviewPath = join(f.root, '.cap/review/independent.md')
  const review = await readFile(reviewPath, 'utf8')
  await writeFile(reviewPath, review.replace(/path-set-sha256:.*/, 'path-set-sha256: ' + '0'.repeat(64)))
  await assert.rejects(adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_review_path_set_mismatch/)
})

test('adoption fails closed on dirty source, tampering and overwrite', async t => {
  const f = await fixture(t)
  const current = await prepare(f)
  await writeFile(join(f.root, 'dirty.txt'), 'dirty\n')
  await assert.rejects(adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_source_dirty/)
  await rm(join(f.root, 'dirty.txt'))
  await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  const adoptionPath = join(f.root, '.cap/local-state/task-baselines/adoptions', `${f.taskId}.json`)
  const adoption = JSON.parse(await readFile(adoptionPath, 'utf8'))
  await writeFile(adoptionPath, JSON.stringify({ ...adoption, authority: 'user-message:forged', adoptedAt: '2000-01-01T00:00:00.000Z' }))
  await assert.rejects(checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_authorization_mismatch|baseline_adoption_invalid/)
  await writeFile(adoptionPath, JSON.stringify(adoption))
  await assert.rejects(adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_already_exists/)
  await writeFile(join(f.root, '.cap/local-state/task-baselines/adoptions', `${f.taskId}.json`), '{"schema":1,"kind":"current-baseline-adoption/v1","candidateCommit":"bad"}')
  await assert.rejects(checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_review_review_kind_mismatch|baseline_adoption_invalid/)
  assert.equal(current.changedFiles.length, 1)
})

test('adoption requires an active non-empty Task session', async t => {
  const f = await fixture(t)
  await prepare(f)
  await writeFile(join(f.root, '.cap/STATE.md'), `task-id: ${f.taskId}\nbranch: codex/fix-ticket-memory\nworktree: ${f.root}\n`)
  await assert.rejects(inspectCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_session_missing/)
})

test('complete scope ignores diff.ignoreSubmodules and preserves gitlink paths', async t => {
  const f = await fixture(t)
  const nested = await mkdtemp(join(tmpdir(), 'cap-adoption-submodule-'))
  t.after(() => rm(nested, { recursive: true, force: true }))
  git(nested, 'init', '-b', 'main'); git(nested, 'config', 'user.email', 'nested@example.invalid'); git(nested, 'config', 'user.name', 'Nested')
  await writeFile(join(nested, 'module.txt'), 'module\n'); git(nested, 'add', 'module.txt'); git(nested, 'commit', '-m', 'module')
  execFileSync('git', ['-C', f.root, '-c', 'protocol.file.allow=always', 'submodule', 'add', nested, 'module'], { stdio: 'ignore' })
  git(f.root, 'commit', '-am', 'add module')
  git(f.root, 'config', 'diff.ignoreSubmodules', 'all')
  const { migrateLegacyTaskBaseline } = await import('./cap-worktree-baseline.mjs')
  await migrateLegacyTaskBaseline(f.root, f.taskId, { repositoryId: f.repositoryId, serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  const current = await inspectCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  assert.ok(current.current.changedFiles.includes('module'))
})

test('authorization summary drift invalidates current adoption', async t => {
  const f = await fixture(t); await prepare(f)
  await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  await writeFile(join(f.root, '.cap/authorization/current-scope-adoption.md'), 'authority: user-message:fixture-allow-both\nadopted-at: 2026-11-23T00:00:01.000Z\n')
  await assert.rejects(checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_invalid|baseline_adoption_authorization_mismatch/)
})

test('canonical Task drift invalidates current adoption', async t => {
  const f = await fixture(t); await prepare(f)
  await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  await assert.rejects(checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ code: 0, data: { id: f.taskId, repositoryId: f.repositoryId, repoUrl: 'https://github.com/RainFlashPoint/capital-agent-ticket.git', branch: 'codex/fix-ticket-memory', baseCommit: 'a'.repeat(40), taskContract: { baseCommit: 'a'.repeat(40) }, createdAt: '2026-11-16T08:54:19.230Z' } }) }) }), /task_baseline_canonical_evidence_mismatch/)
})

test('stored adoption cannot shrink the complete path set', async t => {
  const f = await fixture(t); await prepare(f)
  await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  const path = join(f.root, '.cap/local-state/task-baselines/adoptions', `${f.taskId}.json`)
  const record = JSON.parse(await readFile(path, 'utf8')); record.changedFiles = []; record.pathSetSha256 = '0'.repeat(64)
  await writeFile(path, JSON.stringify(record))
  await assert.rejects(checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_invalid/)
})

test('Task session and candidate commit drift invalidate current adoption', async t => {
  const f = await fixture(t); await prepare(f)
  await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  await writeFile(join(f.root, '.cap/STATE.md'), `task-id: ${f.taskId}\nsession-id: rotated-session\nbranch: codex/fix-ticket-memory\nworktree: ${f.root}\n`)
  await assert.rejects(checkCurrentScope(f.root, { serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl }), /baseline_adoption_invalid|baseline_adoption_session_missing/)
})

test('implementation and candidate ownership gates accept only a valid current adoption', async t => {
  const f = await fixture(t)
  const current = await prepare(f)
  await mkdir(join(f.root, '.cap'), { recursive: true })
  await writeFile(join(f.root, '.cap/STATE.md'), `stage: implement\nstatus: in-progress\ntask-id: ${f.taskId}\nsession-id: session-old-task\nbranch: codex/fix-ticket-memory\nworktree: ${f.root}\n`)
  await writeFile(join(f.root, '.cap/task-context.md'), `# Task Context\n- intent: Verify baseline ownership boundaries\n- branch: codex/fix-ticket-memory\n- head: ${git(f.root, 'rev-parse', 'HEAD')}\n- profile-used-as: index-only\n- index-fingerprint: ${current.fingerprint.index}\n- worktree-fingerprint: ${current.fingerprint.worktree}\n- untracked-fingerprint: ${current.fingerprint.untracked}\n## Entry points\n- \`task.txt\`\n## Call chain and data flow\n- baseline\n## Similar implementations\n- schema2\n## History usage\n- candidates: none\n- outcome: not_used\n- reason: fixture\n- plan-impact: none\n- verification-impact: none\n## Tests and environment\n- \`task.txt\`\n## Evidence sources\n- \`task.txt\`\n## External operation boundary\n- environment: local-only\n- authorization: fixture\n- minimum-impact: fixture\n- recovery: remove fixture\n- invalidates-on: fixture\n## Impact surface\n- modify: \`task.txt\`\n## Profile drift\n- none\n`)
  await assert.rejects(inspectTaskContext(f.root, { stage: 'implement', checkSemantic: false, environment: {} }), error => error.blockers.some(item => item.code === 'task_baseline_ownership_unverified'))
  await adoptCurrentScope(f.root, { authority: 'user-message:fixture-allow-both', serverUrl: 'https://agent.example', userKey: 'fixture-secret', fetchImpl: f.fetchImpl })
  assert.equal((await inspectTaskContext(f.root, { stage: 'implement', checkSemantic: false, environment: {} })).ok, true)
  const candidate = await inspectCandidateSourceEvidence(f.root, git(f.root, 'rev-parse', 'HEAD'), { serverUrl: 'https://agent.example', userKey: 'fixture-secret' })
  assert.deepEqual(candidate, { ok: false, reason: 'candidate_execution_evidence_missing' })
})
