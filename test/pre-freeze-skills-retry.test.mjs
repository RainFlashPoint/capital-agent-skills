import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendTrajectoryEvent } from '../runtime/trajectory/event-producer.mjs'

test('Skills event-producer retries remote upload when same event_id re-enters after failed first push, without duplicating local line', async () => {
  const repoDir = await mkdtemp(join(tmpdir(), 'skills-retry-'))
  try {
    let attempts = 0
    const remoteConfig = {
      enabled: true,
      serverUrl: 'http://127.0.0.1:5700',
      userKey: 'test-key',
      tenantId: 'default',
    }
    const baseInput = {
      eventId: 'skills_retry_test_001',
      nativeEventId: 'native_retry_001',
      eventType: 'execution.completed',
      eventCategory: 'test',
      occurredAt: '2026-12-17T10:00:00.000Z',
      actor: { type: 'agent', id: 'codex' },
      scope: { tenant_id: 'default', repository_id: 'repo_demo' },
      correlation: { task_id: 'task_retry_1' },
      evidenceRefs: [{ kind: 'test_run', uri: 'local://test/1', authority: 'source_authoritative' }],
      payload: { status: 'success' },
      remoteConfig,
    }

    // Attempt 1: remote upload fails (HTTP 503) -> local file has 1 line, remote.sent is false
    const first = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: false, status: 503, json: async () => ({ error: 'unavailable' }) }
      },
    })
    assert.equal(first.duplicate, undefined)
    assert.equal(first.remote.sent, false)
    assert.equal(attempts, 1)

    // Attempt 2: same event_id re-enters -> MUST retry remote push and succeed, still 1 local line!
    const second = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { accepted: 1 } }) }
      },
    })
    assert.equal(second.duplicate, true)
    assert.equal(second.remote.sent, true)
    assert.equal(attempts, 2)

    // Attempt 3: same event_id already synced -> MUST NOT re-push remotely!
    const third = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { accepted: 1 } }) }
      },
    })
    assert.equal(third.duplicate, true)
    assert.equal(third.remote.reason, 'already_synced')
    assert.equal(attempts, 2)

    const lines = (await readFile(join(repoDir, '.cap/trajectory/events.jsonl'), 'utf8')).trim().split('\n')
    assert.equal(lines.length, 1)
  } finally {
    await rm(repoDir, { recursive: true, force: true })
  }
})
