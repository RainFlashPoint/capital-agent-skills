import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, mkdir, readFile, writeFile } from 'fs/promises'
import { mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { execFileSync, spawnSync } from 'child_process'
import { fileURLToPath } from 'url'
import { handoffRepositoryIdentity } from './cap-history-recon.mjs'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))
const sessionRootScript = join(root, 'scripts/cap-session-root.mjs')
const portableEnv = () => {
  const env = { ...process.env }
  for (const key of ['CAPITAL_AGENT_RUNTIME_SESSION_ID', 'CAPITAL_AGENT_SESSION_LOCK_DIR', 'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'CLAUDE_CODE_SESSION_ID']) delete env[key]
  return env
}
const run = (cwd, command, args) => execFileSync(command, args, { cwd, encoding: 'utf8', env: portableEnv() })
const runPrePush = (repo, branch, state = '') => {
  const hook = join(root, 'skills/cap-flow/references/templates/hooks/pre-push')
  if (state) {
    mkdirSync(join(repo, '.cap'), { recursive: true })
    writeFileSync(join(repo, '.cap/STATE.md'), state)
  }
  const sha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  return execFileSync('sh', [hook], { cwd: repo, input: `refs/heads/${branch} ${sha} refs/heads/${branch} 0000000000000000000000000000000000000000\n`, encoding: 'utf8' })
}

test('project hook preserves existing hook and appends task metadata without blocking commit style', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'cap-hook-'))
  run(repo, 'git', ['init', '-b', 'main'])
  run(repo, 'git', ['config', 'user.name', 'test'])
  run(repo, 'git', ['config', 'user.email', 'test@example.com'])
  const hooks = join(repo, '.git/hooks'); await mkdir(hooks, { recursive: true })
  const original = join(hooks, 'prepare-commit-msg')
  await writeFile(original, '#!/bin/sh\nprintf original > .original-hook-ran\n'); await chmod(original, 0o755)
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo123\nsession-id: session_demo456\n')
  await writeFile(join(repo, 'sample.txt'), 'ok\n')
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  run(repo, 'git', ['add', 'sample.txt', '.cap'])
  run(repo, 'git', ['commit', '-m', 'small change'])
  const message = run(repo, 'git', ['log', '-1', '--pretty=%B'])
  assert.match(message, /Task: task_demo123/)
  assert.match(message, /Session: session_demo456/)
  assert.equal(await readFile(join(repo, '.original-hook-ran'), 'utf8'), 'original')
})

test('governance installer refreshes an opted-in Capital Agent pre-push hook', async () => {
  const repo = await fixtureRepo('cap-hook-refresh-')
  const hooks = join(repo, '.git/hooks')
  await writeFile(join(hooks, 'pre-push'), '#!/bin/sh\n# cap-flow pre-push 检查\necho old\n')
  await chmod(join(hooks, 'pre-push'), 0o755)
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const refreshed = await readFile(join(hooks, 'pre-push'), 'utf8')
  assert.match(refreshed, /开发\/测试分支允许先交付代码/)
  assert.doesNotMatch(refreshed, /echo old/)
})

test('project hook blocks code commit when cap delivery artifacts are not staged', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'cap-hook-artifacts-'))
  run(repo, 'git', ['init', '-b', 'main'])
  run(repo, 'git', ['config', 'user.name', 'test'])
  run(repo, 'git', ['config', 'user.email', 'test@example.com'])
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo123\nsession-id: session_demo456\n')
  await writeFile(join(repo, '.cap/spec.md'), '# spec\n')
  await writeFile(join(repo, 'sample.txt'), 'ok\n')
  run(repo, 'git', ['add', 'sample.txt'])
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  assert.throws(() => run(repo, 'git', ['commit', '-m', 'small change']), /可见 \.cap 活动态/)
})

test('project hook allows recommended ignored in-flight state while preserving task trailers', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'cap-hook-ignored-state-'))
  run(repo, 'git', ['init', '-b', 'main'])
  run(repo, 'git', ['config', 'user.name', 'test'])
  run(repo, 'git', ['config', 'user.email', 'test@example.com'])
  await writeFile(join(repo, '.gitignore'), '.cap/*\n!.cap/archive/\n!.cap/EVOLUTION.md\n!.cap/PROFILE.md\n')
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo123\nsession-id: session_demo456\n')
  await writeFile(join(repo, '.cap/spec.md'), '# local in-flight spec\n')
  await writeFile(join(repo, 'sample.txt'), 'ok\n')
  run(repo, 'git', ['add', '.gitignore', 'sample.txt'])
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  run(repo, 'git', ['commit', '-m', 'small change'])
  const message = run(repo, 'git', ['log', '-1', '--pretty=%B'])
  assert.match(message, /Task: task_demo123/)
  assert.match(message, /Session: session_demo456/)
})

test('ignored active state requires a committed, exact team handoff before development push', async () => {
  const repo = await fixtureRepo('cap-team-handoff-')
  const base = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  run(repo, 'git', ['switch', '-c', 'feature/team-handoff'])
  await writeFile(join(repo, '.gitignore'), '.cap/*\n!.cap/HANDOFF.md\n')
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo\n')
  await writeFile(join(repo, 'sample.txt'), 'changed\n')
  await writeFile(join(repo, 'task-reconnaissance.md'), 'a normal source path\n')
  run(repo, 'git', ['add', '.gitignore', 'sample.txt', 'task-reconnaissance.md'])
  run(repo, 'git', ['commit', '-m', 'code change'])
  const source = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  const push = () => spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo, input: `HEAD ${run(repo, 'git', ['rev-parse', 'HEAD']).trim()} refs/heads/feature/test 0000000000000000000000000000000000000000\n`,
    encoding: 'utf8', env: { ...portableEnv(), CAPITAL_AGENT_PACKAGE_ROOT: root },
  })
  assert.equal(push().status, 1)
  const samplePrivateIp = ['10', '66', '19', '1'].join('.')
  await writeFile(join(repo, '.cap/draft.json'), JSON.stringify({
    intent: 'Share the current change with the team', decisions: 'Keep runtime state local',
    nextActions: `Deploy to ${samplePrivateIp}`, verification: 'Pending independent verification',
    invalidatesOn: 'Source commit, tree, branch, scope, or conditions change',
  }))
  const badCreate = spawnSync(process.execPath, [join(root, 'scripts/cap-team-handoff.mjs'), 'create', repo, '--base', base, '--input', '.cap/draft.json'], { cwd: repo, encoding: 'utf8' })
  assert.notEqual(badCreate.status, 0, 'private IPv4 in handoff draft must be rejected before commit')
  await writeFile(join(repo, '.cap/draft.json'), JSON.stringify({
    intent: 'Share the current change with the team', decisions: 'Keep runtime state local',
    nextActions: 'Recreate Task and verify implementation', verification: 'Pending independent verification',
    invalidatesOn: 'Source commit, tree, branch, scope, or conditions change',
  }))
  run(repo, process.execPath, [join(root, 'scripts/cap-team-handoff.mjs'), 'create', repo, '--base', base, '--input', '.cap/draft.json'])
  assert.equal(push().status, 1, 'uncommitted handoff cannot authorize push')
  run(repo, 'git', ['add', '.cap/HANDOFF.md'])
  run(repo, 'git', ['commit', '-m', 'docs: add team handoff'])
  assert.equal(push().status, 0)
  const handoff = JSON.parse(await readFile(join(repo, '.cap/HANDOFF.md'), 'utf8'))
  assert.equal(handoff.sourceCommit, source)
  assert.deepEqual(handoff.changedFiles, ['.gitignore', 'sample.txt', 'task-reconnaissance.md'])
  const originalHandoff = JSON.stringify(handoff)
  handoff.sourceTree = '0'.repeat(40)
  const { summarySha256: ignoredHash, ...body } = handoff
  handoff.summarySha256 = createHash('sha256').update(JSON.stringify(body)).digest('hex')
  await writeFile(join(repo, '.cap/HANDOFF.md'), `${JSON.stringify(handoff)}\n`)
  run(repo, 'git', ['add', '.cap/HANDOFF.md'])
  run(repo, 'git', ['commit', '-m', 'tamper handoff'])
  assert.equal(push().status, 1)
  await writeFile(join(repo, '.cap/HANDOFF.md'), `${originalHandoff}\n`)
  run(repo, 'git', ['add', '.cap/HANDOFF.md'])
  run(repo, 'git', ['commit', '-m', 'restore handoff'])
  assert.equal(push().status, 0)
  await writeFile(join(repo, 'sample.txt'), 'changed again\n')
  run(repo, 'git', ['add', 'sample.txt'])
  run(repo, 'git', ['commit', '-m', 'code after handoff'])
  assert.equal(push().status, 1)
})

test('managed pre-push preserves ref input for an existing project hook and the team gate', async () => {
  const repo = await fixtureRepo('cap-team-existing-push-')
  run(repo, 'git', ['switch', '-c', 'feature/old-hook'])
  await writeFile(join(repo, '.gitignore'), '.cap/*\n!.cap/HANDOFF.md\n')
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo\n')
  run(repo, 'git', ['add', '.gitignore'])
  run(repo, 'git', ['commit', '-m', 'ignore active state'])
  await writeFile(join(repo, '.gitignore'), '.cap/*\n!.cap/STATE.md\n')
  const hook = join(repo, '.git/hooks/pre-push')
  await writeFile(hook, '#!/bin/sh\ncat > .received-push-refs\n')
  await chmod(hook, 0o755)
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const sha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  const line = `refs/heads/feature/old-hook ${sha} refs/heads/feature/old-hook 0000000000000000000000000000000000000000\n`
  const result = spawnSync('sh', [hook], { cwd: repo, input: line, encoding: 'utf8', env: portableEnv() })
  assert.equal(result.status, 1)
  assert.equal(await readFile(join(repo, '.received-push-refs'), 'utf8'), line)
  assert.match(`${result.stdout}${result.stderr}`, /HANDOFF\.md/)
})

test('pre-push checks every ref even when a protected ref appears first', async () => {
  const repo = await fixtureRepo('cap-team-multi-ref-')
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo\n')
  run(repo, 'git', ['add', '.cap/STATE.md'])
  run(repo, 'git', ['commit', '-m', 'tracked state on main'])
  const mainSha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  run(repo, 'git', ['switch', '-c', 'feature/no-handoff', 'HEAD~1'])
  await writeFile(join(repo, '.gitignore'), '.cap/*\n!.cap/HANDOFF.md\n')
  await writeFile(join(repo, 'sample.txt'), 'new code\n')
  run(repo, 'git', ['add', '.gitignore', 'sample.txt'])
  run(repo, 'git', ['commit', '-m', 'code without handoff'])
  const featureSha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  const input = `refs/heads/main ${mainSha} refs/heads/main 0000000000000000000000000000000000000000\nrefs/heads/feature/no-handoff ${featureSha} refs/heads/feature/no-handoff 0000000000000000000000000000000000000000\n`
  const result = spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo, input, encoding: 'utf8', env: { ...portableEnv(), CAPITAL_AGENT_PACKAGE_ROOT: root },
  })
  assert.equal(result.status, 1)
  assert.match(`${result.stdout}${result.stderr}`, /HANDOFF\.md/)
})

test('metadata-only branch push does not require a fabricated code handoff', async () => {
  const repo = await fixtureRepo('cap-team-metadata-only-')
  run(repo, 'git', ['switch', '-c', 'feature/profile-only'])
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/PROFILE.md'), '# Reviewed project profile\n')
  run(repo, 'git', ['add', '.cap/PROFILE.md'])
  run(repo, 'git', ['commit', '-m', 'docs: project profile'])
  const sha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  const result = spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo, input: `refs/heads/feature/profile-only ${sha} refs/heads/feature/profile-only 0000000000000000000000000000000000000000\n`,
    encoding: 'utf8', env: { ...portableEnv(), CAPITAL_AGENT_PACKAGE_ROOT: root },
  })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  const unknownRemote = spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo, input: `refs/heads/feature/profile-only ${sha} refs/heads/feature/profile-only ${'1'.repeat(40)}\n`,
    encoding: 'utf8', env: { ...portableEnv(), CAPITAL_AGENT_PACKAGE_ROOT: root },
  })
  assert.equal(unknownRemote.status, 1)
  assert.match(`${unknownRemote.stdout}${unknownRemote.stderr}`, /先 fetch 目标分支/)
})

test('governance installer leaves a replaced custom pre-push Hook intact when an old backup exists', async () => {
  const repo = await fixtureRepo('cap-team-hook-conflict-')
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const hook = join(repo, '.git/hooks/pre-push')
  const custom = '#!/bin/sh\necho newer-project-policy\n'
  await writeFile(hook, custom)
  await writeFile(`${hook}.capital-agent-original`, '#!/bin/sh\necho older-policy\n')
  const result = spawnSync(process.execPath, [join(root, 'scripts/install-git-governance.mjs')], { cwd: repo, encoding: 'utf8', env: portableEnv() })
  assert.equal(result.status, 1)
  assert.match(`${result.stdout}${result.stderr}`, /pre_push_hook_conflict/)
  assert.equal(await readFile(hook, 'utf8'), custom)
})

test('project hook blocks commit in a self-consistent sibling worktree from another Codex session root', async () => {
  const repoA = await fixtureRepo('cap-hook-session-root-a-')
  const repoB = `${repoA}-sibling`
  const lockRoot = `${repoA}-session-locks`
  run(repoA, 'git', ['worktree', 'add', '-q', '-b', 'feature/sibling', repoB])
  await mkdir(join(repoB, '.cap'), { recursive: true })
  await writeFile(join(repoB, '.cap/STATE.md'), `task-id: task_wrong_b\nbranch: feature/sibling\nworktree: ${repoB}\nstage: implement\nstatus: in-progress\n`)
  await writeFile(join(repoB, '.gitignore'), '.cap/\n')
  await writeFile(join(repoB, 'sibling.txt'), 'wrong target\n')
  run(repoB, 'git', ['add', '.gitignore', 'sibling.txt'])
  run(repoB, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const env = { ...process.env, CODEX_THREAD_ID: 'git-hook-a-b', CAPITAL_AGENT_SESSION_LOCK_DIR: lockRoot }
  execFileSync(process.execPath, [sessionRootScript, 'capture', repoA], { cwd: repoA, env })

  const result = spawnSync('git', ['commit', '-m', 'must not land in sibling'], { cwd: repoB, encoding: 'utf8', env })
  assert.notEqual(result.status, 0)
  assert.match(`${result.stdout}${result.stderr}`, /未登记当前工作目录.*拒绝/)
  const amend = spawnSync('git', ['commit', '--amend', '-m', 'must not amend sibling'], { cwd: repoB, encoding: 'utf8', env })
  assert.notEqual(amend.status, 0)
  assert.match(`${amend.stdout}${amend.stderr}`, /未登记当前工作目录.*拒绝/)
  assert.equal(run(repoB, 'git', ['rev-list', '--count', 'HEAD']).trim(), '1')
})

test('an explicit independent-project switch allows target commits and blocks the old root', async () => {
  const repoA = await fixtureRepo('cap-hook-project-switch-a-')
  const repoB = await fixtureRepo('cap-hook-project-switch-b-')
  const lockRoot = `${repoA}-session-locks`
  const env = { ...process.env, CODEX_THREAD_ID: 'git-hook-project-switch', CAPITAL_AGENT_SESSION_LOCK_DIR: lockRoot }
  execFileSync(process.execPath, [sessionRootScript, 'capture', repoA], { cwd: repoA, env })
  const outgoing = join(repoA, '.cap/handoff/outgoing/project-switch.md')
  await mkdir(join(repoA, '.cap/handoff/outgoing'), { recursive: true })
  const fields = {
    source: `${handoffRepositoryIdentity(repoA)} @ main / ${run(repoA, 'git', ['rev-parse', 'HEAD']).trim()}`,
    target: handoffRepositoryIdentity(repoB),
    intent: 'continue in target',
    confirmed: 'source commit exists; evidence sample.txt',
    'to-verify': 'target behavior',
    scope: 'sample.txt; target.txt',
    'target-work': 'commit target file',
    'invalidates-on': 'source commit, contract or scope changes',
    'non-transferable': 'Task / Session / Gate / Delivery / Outbox / PASS',
  }
  const body = `${Object.entries(fields).map(([key, value]) => `${key}: ${value}`).join('\n')}\n`
  await writeFile(outgoing, `${body}summary-sha256: ${createHash('sha256').update(body).digest('hex')}\n`)
  execFileSync(process.execPath, [sessionRootScript, 'switch', repoA, repoB, '--handoff', outgoing], { cwd: repoA, env })

  await writeFile(join(repoB, '.gitignore'), '.cap/\n')
  await mkdir(join(repoB, '.cap'), { recursive: true })
  await writeFile(join(repoB, '.cap/STATE.md'), `task-id: task_b\nsession-id: session_b\nbranch: main\nworktree: ${repoB}\n`)
  await writeFile(join(repoB, 'target.txt'), 'target project\n')
  run(repoB, 'git', ['add', '.gitignore', 'target.txt'])
  run(repoB, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const targetCommit = spawnSync('git', ['commit', '-m', 'target change'], { cwd: repoB, encoding: 'utf8', env })
  assert.equal(targetCommit.status, 0, `${targetCommit.stdout}${targetCommit.stderr}`)

  await writeFile(join(repoA, 'old-root.txt'), 'must stay blocked\n')
  run(repoA, 'git', ['add', 'old-root.txt'])
  run(repoA, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const oldCommit = spawnSync('git', ['commit', '-m', 'wrong old root'], { cwd: repoA, encoding: 'utf8', env })
  assert.notEqual(oldCommit.status, 0)
  assert.match(`${oldCommit.stdout}${oldCommit.stderr}`, /未登记当前工作目录.*拒绝/)
})

test('project hook requires cap-status to establish a stable Codex session root before commit', async () => {
  const repo = await fixtureRepo('cap-hook-session-root-uninitialized-')
  const lockRoot = `${repo}-session-locks`
  await writeFile(join(repo, 'pending.txt'), 'pending\n')
  run(repo, 'git', ['add', 'pending.txt'])
  run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
  const env = { ...process.env, CODEX_THREAD_ID: 'git-hook-uninitialized', CAPITAL_AGENT_SESSION_LOCK_DIR: lockRoot }

  const result = spawnSync('git', ['commit', '-m', 'must handshake first'], { cwd: repo, encoding: 'utf8', env })
  assert.notEqual(result.status, 0)
  assert.match(`${result.stdout}${result.stderr}`, /尚未从用户当前打开的仓库运行 cap-status/)
  assert.equal(run(repo, 'git', ['rev-list', '--count', 'HEAD']).trim(), '1')
})

test('pre-push allows development branch while environment verification is pending', async () => {
  const repo = await fixtureRepo('cap-pre-push-dev-')
  await mkdir(join(repo, '.cap'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo\n')
  run(repo, 'git', ['add', '.cap/STATE.md'])
  run(repo, 'git', ['commit', '-m', 'tracked active state'])
  const output = runPrePush(repo, 'feature/example', 'task-id: task_demo\nstatus: gated\ndelivery-status: ENV_PENDING\ncap-gate: BLOCK\n')
  assert.match(output, /开发\/测试分支代码交付放行/)
})

test('pre-push blocks protected branch without a complete review gate', async () => {
  const repo = await fixtureRepo('cap-pre-push-main-')
  const state = 'task-id: task_demo\nstatus: gated\ndelivery-status: ENV_PENDING\ncap-gate: BLOCK\n'
  mkdirSync(join(repo, '.cap'), { recursive: true })
  writeFileSync(join(repo, '.cap/STATE.md'), state)
  run(repo, 'git', ['add', '.cap/STATE.md'])
  run(repo, 'git', ['commit', '-m', 'tracked active state'])
  const sha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  const result = spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo,
    input: `refs/heads/main ${sha} refs/heads/main 0000000000000000000000000000000000000000\n`,
    encoding: 'utf8',
  })
  assert.equal(result.status, 1)
  assert.match(`${result.stdout}${result.stderr}`, /受保护分支/)
})

test('team mode rejects a protected push even when STATE self-signs PASS', async () => {
  const repo = await fixtureRepo('cap-pre-push-self-signed-'); const home = await mkdtemp(join(tmpdir(), 'cap-pre-push-home-'))
  await mkdir(join(repo, '.cap'), { recursive: true }); await mkdir(join(home, '.config/capital-agent'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo\n')
  run(repo, 'git', ['add', '.cap/STATE.md'])
  run(repo, 'git', ['commit', '-m', 'tracked active state'])
  const sha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  await writeFile(join(repo, '.cap/STATE.md'), `task-id: task_demo\ncap-gate: PASS reviewed-head=${sha}\n`)
  await writeFile(join(home, '.config/capital-agent/env'), 'CAPITAL_AGENT_MODE=server\n')
  const result = spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo,
    input: `refs/heads/main ${sha} refs/heads/main 0000000000000000000000000000000000000000\n`,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CAPITAL_AGENT_MODE: 'server' },
  })
  assert.equal(result.status, 1)
  assert.match(`${result.stdout}${result.stderr}`, /Server Gate/)
})

test('explicit local mode may use an exact reviewed HEAD for protected push', async () => {
  const repo = await fixtureRepo('cap-pre-push-local-'); const home = await mkdtemp(join(tmpdir(), 'cap-pre-push-local-home-'))
  await mkdir(join(repo, '.cap'), { recursive: true }); await mkdir(join(home, '.config/capital-agent'), { recursive: true })
  await writeFile(join(repo, '.cap/STATE.md'), 'task-id: task_demo\n')
  run(repo, 'git', ['add', '.cap/STATE.md'])
  run(repo, 'git', ['commit', '-m', 'tracked active state'])
  const sha = run(repo, 'git', ['rev-parse', 'HEAD']).trim()
  await writeFile(join(repo, '.cap/STATE.md'), `task-id: task_demo\ncap-gate: PASS reviewed-head=${sha}\n`)
  await writeFile(join(home, '.config/capital-agent/env'), 'CAPITAL_AGENT_MODE=local\n')
  const result = spawnSync('sh', [join(root, 'skills/cap-flow/references/templates/hooks/pre-push')], {
    cwd: repo,
    input: `refs/heads/main ${sha} refs/heads/main 0000000000000000000000000000000000000000\n`,
    encoding: 'utf8', env: { ...process.env, HOME: home, CAPITAL_AGENT_MODE: 'local' },
  })
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`)
  assert.match(result.stdout, /verify \+ review 均通过/)
})

async function fixtureRepo(prefix) {
  const repo = await mkdtemp(join(tmpdir(), prefix))
  run(repo, 'git', ['init', '-b', 'main'])
  run(repo, 'git', ['config', 'user.name', 'test'])
  run(repo, 'git', ['config', 'user.email', 'test@example.com'])
  await writeFile(join(repo, 'sample.txt'), 'ok\n')
  run(repo, 'git', ['add', 'sample.txt'])
  run(repo, 'git', ['commit', '-m', 'fixture'])
  return repo
}

test('ordinary status enables A/B/A commits with only each repository’s own task', async () => {
  const a = await fixtureRepo('cap-route-a-')
  const b = await fixtureRepo('cap-route-b-')
  const env = { ...portableEnv(), HOME: a, USERPROFILE: a, CODEX_THREAD_ID: 'hook-automatic', CAPITAL_AGENT_SESSION_LOCK_DIR: a + '-locks', CAPITAL_AGENT_MODE: 'local' }
  for (const [repo, id] of [[a, 'a'], [b, 'b']]) {
    await mkdir(join(repo, '.cap'))
    await writeFile(join(repo, '.gitignore'), '.cap/\n')
    await writeFile(join(repo, '.cap/STATE.md'), `task-id: task_${id}\nsession-id: session_${id}\nbranch: main\nworktree: ${repo}\n`)
    run(repo, process.execPath, [join(root, 'scripts/install-git-governance.mjs')])
    execFileSync(process.execPath, [join(root, 'scripts/cap-status.mjs'), '--offline', '--json'], { cwd: repo, env })
  }
  for (const [index, repo] of [a, b, a].entries()) {
    const id = repo === a ? 'a' : 'b'
    await writeFile(join(repo, 'sample.txt'), 'round ' + index)
    execFileSync('git', ['commit', '-am', 'test route'], { cwd: repo, env })
    const trailers = run(repo, 'git', ['log', '-1', '--pretty=%B']).trim().split('\n').filter(line => /^(Task|Session):/.test(line))
    assert.deepEqual(trailers, ['Task: task_' + id, 'Session: session_' + id])
  }
  await writeFile(join(b, '.cap/STATE.md'), await readFile(join(a, '.cap/STATE.md')))
  const blocked = spawnSync('git', ['commit', '--allow-empty', '-m', 'wrong task'], { cwd: b, env, encoding: 'utf8' })
  assert.notEqual(blocked.status, 0)
  assert.match(blocked.stderr, /task_state_worktree_mismatch/)
  const amend = spawnSync('git', ['commit', '--amend', '--no-edit'], { cwd: b, env, encoding: 'utf8' })
  assert.notEqual(amend.status, 0)
  assert.match(amend.stderr, /task_state_worktree_mismatch/)
  // No host session, no actual client configuration or remote.
  const manual = { ...portableEnv(), HOME: a, USERPROFILE: a, CAPITAL_AGENT_MODE: 'server' }
  execFileSync('git', ['commit', '--allow-empty', '-m', 'ordinary git'], { cwd: b, env: manual })
  await assert.rejects(readFile(join(b, '.cap/outbox.jsonl')), { code: 'ENOENT' })
  assert.doesNotMatch(run(b, 'git', ['log', '-1', '--pretty=%B']), /^(Task|Session):/m)
})
