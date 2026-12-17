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

test('Skills event-producer does NOT mark synced on HTTP 200 with unparseable body or business code 500, and retries cleanly on real ack', async () => {
  const repoDir = await mkdtemp(join(tmpdir(), 'skills-unverified-ack-'))
  try {
    let attempts = 0
    const remoteConfig = {
      enabled: true,
      serverUrl: 'http://127.0.0.1:5700',
      userKey: 'test-key',
      tenantId: 'default',
    }
    const baseInput = {
      eventId: 'skills_unverified_ack_001',
      nativeEventId: 'native_unverified_001',
      eventType: 'execution.completed',
      eventCategory: 'test',
      occurredAt: '2026-12-17T10:05:00.000Z',
      actor: { type: 'agent', id: 'codex' },
      scope: { tenant_id: 'default', repository_id: 'repo_demo' },
      correlation: { task_id: 'task_ack_1' },
      evidenceRefs: [{ kind: 'test_run', uri: 'local://test/2', authority: 'source_authoritative' }],
      payload: { status: 'success' },
      remoteConfig,
    }

    // Attempt 1: HTTP 200 with unparseable HTML/non-JSON body -> MUST NOT mark synced!
    const r1 = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <') } }
      },
    })
    assert.equal(r1.remote.sent, false)
    assert.equal(r1.remote.verified, false)
    assert.equal(r1.remote.reason, 'remote_ack_unverified')
    assert.equal(attempts, 1)

    // Attempt 2: HTTP 200 with business error code 500 -> MUST retry AND MUST NOT mark synced!
    const r2 = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: true, status: 200, json: async () => ({ code: 500, msg: 'internal_error' }) }
      },
    })
    assert.equal(r2.duplicate, true)
    assert.equal(r2.remote.sent, false)
    assert.equal(r2.remote.verified, false)
    assert.equal(attempts, 2)

    // Attempt 3: HTTP 200 with real verified acceptance { code: 0, data: { accepted: 1, rejected: 0 } } -> synced!
    const r3 = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { accepted: 1, rejected: 0 } }) }
      },
    })
    assert.equal(r3.duplicate, true)
    assert.equal(r3.remote.sent, true)
    assert.equal(r3.remote.verified, true)
    assert.equal(attempts, 3)

    // Attempt 4: now genuinely synced -> skipped cleanly!
    const r4 = await appendTrajectoryEvent(repoDir, {
      ...baseInput,
      fetchImpl: async () => {
        attempts += 1
        return { ok: true, status: 200, json: async () => ({ code: 0, data: { accepted: 1, rejected: 0 } }) }
      },
    })
    assert.equal(r4.remote.reason, 'already_synced')
    assert.equal(attempts, 3)
  } finally {
    await rm(repoDir, { recursive: true, force: true })
  }
})
