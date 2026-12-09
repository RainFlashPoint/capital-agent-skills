import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { appendTrajectoryEvent } from '../runtime/trajectory/event-producer.mjs'
import { pushTrajectoryEventsRemote, resolveRemoteTrajectoryConfig } from '../runtime/trajectory/remote-sink.mjs'

test('resolveRemoteTrajectoryConfig respects local mode and reads ~/.config/capital-agent/env format', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'skills-remote-cfg-'))
  try {
    const envFile = join(dir, 'env')
    await writeFile(envFile, 'CAPITAL_AGENT_MODE=server\nCAPITAL_AGENT_SERVER_URL=https://agent.zhongkeyunjing.top\nCAPITAL_AGENT_USER_KEY=uk_test_123\n', 'utf8')

    const enabled = await resolveRemoteTrajectoryConfig({ env: {}, configPath: envFile })
    assert.equal(enabled.enabled, true)
    assert.equal(enabled.serverUrl, 'https://agent.zhongkeyunjing.top')

    const localOnly = await resolveRemoteTrajectoryConfig({ env: { CAPITAL_AGENT_MODE: 'local' }, configPath: envFile })
    assert.equal(localOnly.enabled, false)
    assert.equal(localOnly.reason, 'local_or_disabled')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('appendTrajectoryEvent pushes redacted event to Server when remoteConfig is supplied and fails open on network error', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'skills-remote-push-'))
  try {
    const calls = []
    const res = await appendTrajectoryEvent(repo, {
      eventType: 'test.failed',
      eventCategory: 'test',
      nativeEventId: 'test-fail-001',
      scope: { tenantId: 'default', repositoryId: 'repo_vcc_quota', projectId: 'vcc-quota-service' },
      correlation: { taskId: 'task-101', sessionId: 'sess-101' },
      evidenceRefs: [{ kind: 'test_log', uri: 'file://.cap/verify.log', authority: 'source_authoritative' }],
      payload: { summary: 'unit test failed' },
      remoteConfig: { enabled: true, serverUrl: 'https://agent.zhongkeyunjing.top', userKey: 'uk_demo' },
      fetchImpl: async (url, init) => {
        calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
        return { ok: true, json: async () => ({ code: 0, data: { accepted: 1, rejected: 0 } }) }
      },
    })
    assert.equal(res.remote.sent, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://agent.zhongkeyunjing.top/api/evolution/skills-events')
    assert.equal(calls[0].headers['x-user-key'], 'uk_demo')
    assert.equal(calls[0].body.events[0].event_type, 'test.failed')

    // Network failure never blocks local append
    const failPush = await pushTrajectoryEventsRemote([res.event], {
      config: { enabled: true, serverUrl: 'https://agent.zhongkeyunjing.top', userKey: 'uk_demo' },
      fetchImpl: async () => { throw new Error('network down') },
    })
    assert.equal(failPush.sent, false)
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})
