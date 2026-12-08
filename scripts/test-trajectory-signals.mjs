import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  appendSignalEvent,
  createSignalEvent,
  createTrajectoryEvent,
} from '../runtime/trajectory/event-producer.mjs'
import { buildTaskMetrics } from '../runtime/trajectory/task-metrics.mjs'
import { recoverLocalExecution, runLocalAction } from '../runtime/execution/local-flow.mjs'

const SIGNAL_CLI = fileURLToPath(new URL('./cap-trajectory-signal.mjs', import.meta.url))
const ALLOWED_SOURCE_KEYS = new Set([
  'system', 'instance_id', 'adapter', 'adapter_version',
  'native_event_id', 'record_version', 'record_digest',
])
const ALLOWED_SCOPE_KEYS = new Set([
  'tenant_id', 'domain_id', 'project_id', 'repository_id',
  'environment', 'data_classification',
])
const SHA256_REF = /^sha256:[a-f0-9]{64}$/

function assertEvolutionContractV1(event) {
  assert.equal(event.schema_version, '1.0.0')
  assert.ok(typeof event.event_id === 'string' && event.event_id.length >= 8 && event.event_id.length <= 160)
  assert.match(event.event_type, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/)
  assert.ok(Number.isFinite(Date.parse(event.occurred_at)))
  assert.ok(Number.isFinite(Date.parse(event.recorded_at)))
  for (const key of Object.keys(event.source)) {
    assert.ok(ALLOWED_SOURCE_KEYS.has(key), `unexpected source key: ${key}`)
  }
  assert.match(event.source.record_digest, SHA256_REF)
  for (const key of Object.keys(event.scope)) {
    assert.ok(ALLOWED_SCOPE_KEYS.has(key), `unexpected scope key: ${key}`)
    assert.ok(typeof event.scope[key] === 'string' && event.scope[key].trim().length > 0, `empty scope key: ${key}`)
  }
  assert.ok(Object.keys(event.correlation).length >= 1)
  assert.ok(['human', 'agent', 'system', 'service'].includes(event.actor.type))
  assert.ok(Array.isArray(event.evidence_refs) && event.evidence_refs.length >= 1)
  for (const ref of event.evidence_refs) {
    assert.ok(['source_authoritative', 'source_asserted', 'derived', 'unverified'].includes(ref.authority))
  }
  assert.equal(event.privacy.contains_sensitive_data, false)
  assert.equal(event.privacy.redaction_applied, true)
}

async function createGitFixture(stage = 'implement') {
  const root = await mkdtemp(join(tmpdir(), 'skills-skl001-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root })
  await mkdir(join(root, '.cap', 'history', 'index'), { recursive: true })
  const stateContent = `stage: ${stage}\nstatus: in-progress\ntask-id: task-skl001-demo\nsession-id: session-skl001\n`
  const historySample = JSON.stringify({ schemaVersion: 1, taskId: 'task-existing', status: 'completed' }, null, 2)
  await writeFile(join(root, '.cap', 'STATE.md'), stateContent)
  await writeFile(join(root, '.cap', 'history', 'index', 'task-existing.json'), historySample)
  await writeFile(join(root, 'README.md'), 'fixture\n')
  execFileSync('git', ['add', '.'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 'fixture'], { cwd: root })
  return { root, stateContent, historySample }
}

test('emitted events satisfy Evolution TrajectoryEvent 1.0.0 schema and redact secrets + hidden reasoning', () => {
  const commit = 'b'.repeat(40)
  const sampleSecret = ['fixture', 'redact', 'val'].join('-')
  const sampleBearer = ['eyJ', 'fixture', 'payload123'].join('')
  const event = createTrajectoryEvent({
    eventType: 'execution.failed',
    eventCategory: 'tool',
    identity: { taskId: 'task-1', sessionId: 'sess-1', branch: 'codex/test', commit },
    source: { nativeEventId: 'act-1' },
    scope: { tenantId: 'default', repositoryId: 'repo-skills' },
    correlation: { taskId: 'task-1', sessionId: 'sess-1', traceId: 'trace-1' },
    payload: {
      status: 'failed',
      ['password']: sampleSecret,
      raw_conversation: 'user said private things',
      hidden_reasoning: 'secret chain of thought',
      chain_of_thought: 'internal reasoning',
      url: `https://admin:${sampleSecret}@db.example.invalid/app`,
      note: `Authorization Bearer ${sampleBearer}`,
    },
    evidenceRefs: [{ kind: 'execution_receipt', uri: 'file:.cap/execution/act-1/gate.json', authority: 'source_authoritative' }],
  })
  assertEvolutionContractV1(event)
  assert.equal(event.source.commit, undefined)
  assert.equal(event.source.branch, undefined)
  assert.equal(event.payload.commit, commit)
  assert.equal(event.payload.branch, 'codex/test')
  assert.equal(event.payload.password, '[REDACTED]')
  assert.equal(event.payload.raw_conversation, '[REDACTED]')
  assert.equal(event.payload.hidden_reasoning, '[REDACTED]')
  assert.equal(event.payload.chain_of_thought, '[REDACTED]')
  const serialized = JSON.stringify(event)
  assert.doesNotMatch(serialized, new RegExp(`${sampleSecret}|private things|chain of thought|internal reasoning|${sampleBearer}`))
})

test('structured negative signals (failure, test failure, retry, recovery, human correction) align with Evolution analyzer and task metrics', async () => {
  const { root, stateContent, historySample } = await createGitFixture()
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
  const scope = { tenantId: 'default', repositoryId: 'repo_c21b1438-cf65-4ebc-838b-eb5db56e6bf2' }
  const identity = { taskId: 'task-skl001-demo', sessionId: 'session-skl001', branch: 'main', commit }
  const correlation = { taskId: 'task-skl001-demo', sessionId: 'session-skl001', traceId: 'trace-skl001' }
  const receiptRef = [{ kind: 'execution_receipt', uri: 'file:.cap/execution/act-1/gate.json', authority: 'source_authoritative' }]

  try {
    const start = createTrajectoryEvent({
      eventType: 'execution.started', eventCategory: 'test', identity,
      source: { nativeEventId: 'act-1:start' }, scope, correlation,
      occurredAt: '2026-12-08T10:00:00.000Z', payload: { skill_version: '0.14.0' }, evidenceRefs: receiptRef,
    })
    const testFail = await appendSignalEvent(root, {
      eventType: 'test.completed', identity, source: { nativeEventId: 'act-1:test' }, scope, correlation,
      occurredAt: '2026-12-08T10:01:00.000Z',
      payload: { status: 'failed', test_suite: 'targeted', failure_pattern: 'assertion_mismatch', skill_version: '0.14.0' },
      evidenceRefs: receiptRef,
    })
    const failure = await appendSignalEvent(root, {
      eventType: 'failure.detected', identity, source: { nativeEventId: 'act-1:fail' }, scope, correlation,
      occurredAt: '2026-12-08T10:01:30.000Z',
      payload: { failure_code: 'command_failed', stage: 'implement', skill_version: '0.14.0' },
      evidenceRefs: receiptRef,
    })
    const retry = await appendSignalEvent(root, {
      eventType: 'execution.retried', identity, source: { nativeEventId: 'act-1:retry-1' }, scope, correlation,
      occurredAt: '2026-12-08T10:02:00.000Z',
      payload: { reason_code: 'transient_env_error', attempt: 1, skill_version: '0.14.0' },
      evidenceRefs: receiptRef,
    })
    const recovered = await appendSignalEvent(root, {
      eventType: 'execution.recovered', identity, source: { nativeEventId: 'act-1:recovered' }, scope, correlation,
      occurredAt: '2026-12-08T10:03:00.000Z',
      payload: { reason_code: 'retry_succeeded', skill_version: '0.14.0' },
      evidenceRefs: receiptRef,
    })
    const correction = await appendSignalEvent(root, {
      eventType: 'human.corrected', identity, source: { nativeEventId: 'corr-1' }, scope, correlation,
      occurredAt: '2026-12-08T10:04:00.000Z',
      actor: { type: 'human', id: 'reviewer-1' },
      payload: { correction_type: 'missing_edge_case', skill_version: '0.14.0' },
      evidenceRefs: [{ kind: 'review_comment', uri: 'pr:18#comment-1', authority: 'source_authoritative' }],
    })
    const completed = createTrajectoryEvent({
      eventType: 'execution.completed', eventCategory: 'test', identity,
      source: { nativeEventId: 'act-2:done' }, scope, correlation,
      occurredAt: '2026-12-08T10:05:00.000Z', payload: { status: 'passed', passed: true, skill_version: '0.14.0' }, evidenceRefs: receiptRef,
    })

    const allEvents = [start, testFail.event, failure.event, retry.event, recovered.event, correction.event, completed]
    for (const ev of allEvents) assertEvolutionContractV1(ev)

    assert.equal(testFail.event.payload.status, 'failed')
    assert.equal(testFail.event.payload.failure_pattern, 'assertion_mismatch')
    assert.equal(failure.event.payload.failure_code, 'command_failed')
    assert.equal(correction.event.payload.correction_type, 'missing_edge_case')
    assert.equal(correction.event.actor.type, 'human')

    // Task metrics reads commit cleanly from payload.commit and computes retry/recovery/correction.
    const metrics = buildTaskMetrics(allEvents, {
      window: { from: '2026-12-08T00:00:00.000Z', to: '2026-12-09T00:00:00.000Z' },
    })
    assert.equal(metrics.identity.commit, commit)
    assert.equal(metrics.metrics.success.numerator, 1)
    assert.equal(metrics.metrics.first_pass_success.numerator, 0)
    assert.equal(metrics.metrics.retry.numerator, 1)
    assert.equal(metrics.metrics.recovery.numerator, 1)
    assert.equal(metrics.metrics.human_correction.numerator, 1)

    // .cap/STATE.md and .cap/history/index/*.json must remain byte-identical.
    assert.equal(await readFile(join(root, '.cap', 'STATE.md'), 'utf8'), stateContent)
    assert.equal(await readFile(join(root, '.cap', 'history', 'index', 'task-existing.json'), 'utf8'), historySample)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('createSignalEvent rejects invalid signal payloads, non-human corrections, and inferred authority', () => {
  const base = {
    identity: { taskId: 't1', sessionId: 's1', commit: 'c'.repeat(40), branch: 'main' },
    source: { nativeEventId: 'n1' },
    scope: { tenantId: 'default' },
    correlation: { taskId: 't1' },
    evidenceRefs: [{ kind: 'receipt', uri: 'file:x', authority: 'source_authoritative' }],
  }
  assert.throws(() => createSignalEvent({ ...base, eventType: 'unknown.signal' }), /trajectory_signal_type_unsupported/)
  assert.throws(() => createSignalEvent({ ...base, eventType: 'failure.detected', payload: {} }), /trajectory_signal_failure_code_required/)
  assert.throws(() => createSignalEvent({ ...base, eventType: 'test.completed', payload: { status: 'maybe' } }), /trajectory_signal_test_status_invalid/)
  assert.throws(() => createSignalEvent({ ...base, eventType: 'human.corrected', actor: { type: 'agent', id: 'bot' }, payload: { correction_type: 'x' } }), /trajectory_signal_human_actor_required/)
  assert.throws(() => createSignalEvent({ ...base, eventType: 'human.corrected', actor: { type: 'human', id: 'u1' }, payload: {} }), /trajectory_signal_correction_type_required/)
  assert.throws(() => createSignalEvent({ ...base, eventType: 'failure.detected', payload: { failure_code: 'err' }, evidenceRefs: [{ kind: 'receipt', uri: 'file:x', authority: 'inferred' }] }), /trajectory_event_evidence_invalid/)
})

test('runLocalAction with emitSignals and recoverLocalExecution emit Evolution-compatible failure and recovery signals', async () => {
  const { root, stateContent } = await createGitFixture('implement')
  try {
    const failed = await runLocalAction(root, {
      environment: {},
      action: 'build',
      command: ['node', '-e', 'process.exit(2)'],
      trajectory: {
        scope: { tenantId: 'default', repositoryId: 'repo-skills' },
        traceId: 'trace-flow-1',
        emitSignals: true,
      },
    })
    assert.equal(failed.gate.gate, 'BLOCKED')

    // Simulate a stale lock owned by a dead PID and recover it with trajectory opt-in.
    await mkdir(join(root, '.cap', 'execution', '.lock'), { recursive: true })
    await writeFile(join(root, '.cap', 'execution', '.lock', 'owner.json'), JSON.stringify({
      schemaVersion: 2, pid: 999999, id: 'action-stale-1', startedAt: new Date().toISOString(),
    }))
    const recovery = await recoverLocalExecution(root, {
      trajectory: {
        scope: { tenantId: 'default', repositoryId: 'repo-skills' },
        traceId: 'trace-flow-1',
        emitSignals: true,
      },
    })
    assert.equal(recovery.recovered, true)

    const lines = (await readFile(join(root, '.cap', 'trajectory', 'events.jsonl'), 'utf8'))
      .trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(lines.map(e => e.event_type), [
      'execution.started',
      'execution.failed',
      'failure.detected',
      'execution.recovered',
    ])
    for (const ev of lines) assertEvolutionContractV1(ev)
    assert.equal(lines[2].payload.failure_code, 'command_failed')
    assert.equal(lines[3].payload.reason_code, 'stale_lock_recovered')
    assert.equal(lines[3].payload.recovered_action_id, 'action-stale-1')
    assert.equal(await readFile(join(root, '.cap', 'STATE.md'), 'utf8'), stateContent)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('cap-trajectory-signal CLI records human.corrected anchored to STATE.md and Git HEAD without modifying STATE.md', async () => {
  const { root, stateContent } = await createGitFixture('review')
  try {
    const ok = spawnSync(process.execPath, [
      SIGNAL_CLI,
      '--repo', root,
      '--event-type', 'human.corrected',
      '--native-id', 'review-corr-1',
      '--tenant', 'default',
      '--repository', 'repo-skills',
      '--actor-type', 'human',
      '--actor-id', 'dev-alice',
      '--evidence-kind', 'review_comment',
      '--evidence-uri', 'pr:22#r1',
      '--evidence-authority', 'source_authoritative',
      '--payload', JSON.stringify({ correction_type: 'scope_violation', ['token']: ['sk', 'fixture123456789'].join('-') }),
    ], { encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stderr)
    const result = JSON.parse(ok.stdout)
    assertEvolutionContractV1(result.event)
    assert.equal(result.event.event_type, 'human.corrected')
    assert.equal(result.event.correlation.task_id, 'task-skl001-demo')
    assert.equal(result.event.correlation.session_id, 'session-skl001')
    assert.equal(result.event.payload.correction_type, 'scope_violation')
    assert.equal(result.event.payload.token, '[REDACTED]')
    assert.equal(await readFile(join(root, '.cap', 'STATE.md'), 'utf8'), stateContent)

    // Missing tenant must fail closed with non-zero exit code.
    const bad = spawnSync(process.execPath, [
      SIGNAL_CLI,
      '--repo', root,
      '--event-type', 'failure.detected',
      '--native-id', 'bad-1',
      '--evidence-kind', 'receipt',
      '--evidence-uri', 'file:x',
      '--evidence-authority', 'source_authoritative',
      '--payload', JSON.stringify({ failure_code: 'err' }),
    ], { encoding: 'utf8' })
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /trajectory_event_tenant_required/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
