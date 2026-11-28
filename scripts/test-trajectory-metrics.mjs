import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTaskMetrics } from '../runtime/trajectory/task-metrics.mjs'

const window = { from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' }
const event = (id, type, at, task, payload = {}, extra = {}) => ({
  event_id: id, event_type: type, occurred_at: at,
  scope: { tenant_id: 'tenant-a' },
  correlation: { task_id: task, session_id: 'session-a' },
  source: { commit: 'a'.repeat(40) },
  payload: { skill_version: 'skill-v1', ...payload },
  evidence_refs: [{ kind: 'receipt', uri: `receipt:${id}`, authority: 'source_authoritative' }],
  ...extra,
})

test('computes windowed first-pass, success and retry metrics from explicit evidence', () => {
  const events = [
    event('outside', 'execution.completed', '2025-12-31T23:59:59Z', 't-out', { status: 'passed' }),
    event('a-start', 'execution.started', '2026-01-01T00:01:00Z', 'task-a'),
    event('a-done', 'execution.completed', '2026-01-01T00:02:00Z', 'task-a', { status: 'passed' }),
    event('b-start', 'execution.started', '2026-01-01T00:03:00Z', 'task-b'),
    event('b-retry', 'execution.retry', '2026-01-01T00:04:00Z', 'task-b', { reason: 'timeout' }),
    event('b-done', 'execution.completed', '2026-01-01T00:05:00Z', 'task-b', { passed: true }),
  ]
  const result = buildTaskMetrics(events, { window })
  assert.equal(result.metrics.success.numerator, 2)
  assert.equal(result.metrics.success.denominator, 2)
  assert.equal(result.metrics.first_pass_success.numerator, 1)
  assert.equal(result.metrics.retry.numerator, 1)
  assert.deepEqual(result.source_event_ids, ['a-start', 'a-done', 'b-start', 'b-retry', 'b-done'])
  assert.equal(result.identity.skill_version, 'skill-v1')
})

test('statusless completion is unavailable and never counted as success', () => {
  const result = buildTaskMetrics([
    event('start', 'execution.started', '2026-01-01T00:01:00Z', 'task-a'),
    event('done', 'execution.completed', '2026-01-01T00:02:00Z', 'task-a', {}),
  ], { window })
  assert.equal(result.metrics.success.numerator, 0)
  assert.equal(result.metrics.success.denominator, 0)
  assert.equal(result.metrics.success.rate, null)
  assert.ok(result.metrics.success.unavailable.includes('task_terminal_status_missing:task-a'))
})

test('recovery, correction and repeated investigation remain separate metrics', () => {
  const rows = [
    event('start', 'execution.started', '2026-01-01T00:01:00Z', 'task-a'),
    event('recover', 'execution.recovered', '2026-01-01T00:02:00Z', 'task-a'),
    event('correct', 'human.corrected', '2026-01-01T00:03:00Z', 'task-a'),
    event('i1', 'investigation.started', '2026-01-01T00:04:00Z', 'task-a'),
    event('i2', 'investigation.started', '2026-01-01T00:05:00Z', 'task-a'),
    event('done', 'execution.failed', '2026-01-01T00:06:00Z', 'task-a', { status: 'failed' }),
  ]
  const result = buildTaskMetrics(rows, { window, taskId: 'task-a' })
  assert.equal(result.metrics.recovery.numerator, 1)
  assert.equal(result.metrics.human_correction.numerator, 1)
  assert.equal(result.metrics.repeated_investigation.numerator, 1)
  assert.equal(result.metrics.success.numerator, 0)
})

test('missing identity is explicit and does not silently create a zero denominator', () => {
  const result = buildTaskMetrics([
    event('done', 'execution.completed', '2026-01-01T00:02:00Z', '', { status: 'passed' }),
  ], { window })
  assert.ok(result.unavailable.includes('task_id_missing'))
  assert.equal(result.metrics.retry.rate, null)
  assert.ok(result.metrics.retry.unavailable.includes('task_denominator_missing'))
})
