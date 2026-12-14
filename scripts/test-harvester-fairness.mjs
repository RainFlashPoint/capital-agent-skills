import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadPendingOutboxEpisodes } from './harvester-stream-v2.mjs'

test('P1-1 fairness: 6 slow-failing queued_async items NEVER starve 8 due retry_backoff items over 4 rounds', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-harv-fair-'))
  try {
    const outboxPath = join(dir, 'outbox.jsonl')
    const items = []
    const receipts = {}
    const baseNow = 1_797_200_000_000

    // 6 queued_async items (previously attempted at baseNow - 20m)
    for (let i = 0; i < 6; i += 1) {
      const h = `queued_${i}`
      items.push({ episodeHash: h, valueScore: 90, occurredAt: '2026-12-14T10:00:00Z' })
      receipts[h] = {
        status: 'queued_async',
        failCount: 0,
        asyncRequeueCount: 1,
        lastAttemptAt: baseNow - 20 * 60_000 + i * 1000,
        updatedAt: baseNow - 20 * 60_000 + i * 1000,
        nextRetryAt: baseNow - 10 * 60_000,
      }
    }
    // 8 due retry_backoff items (previously attempted at baseNow - 30m, failCount=2, now due!)
    for (let i = 0; i < 8; i += 1) {
      const h = `backoff_${i}`
      items.push({ episodeHash: h, valueScore: 70, occurredAt: '2026-12-14T09:00:00Z' })
      receipts[h] = {
        status: 'retry_backoff',
        failCount: 2,
        lastAttemptAt: baseNow - 30 * 60_000 + i * 1000,
        updatedAt: baseNow - 30 * 60_000 + i * 1000,
        nextRetryAt: baseNow - 5 * 60_000,
      }
    }
    writeFileSync(outboxPath, items.map(x => JSON.stringify(x)).join('\n') + '\n', 'utf8')

    const backoffHits = new Set()
    const queuedHits = new Set()
    let simNow = baseNow
    for (let round = 0; round < 4; round += 1) {
      const due = loadPendingOutboxEpisodes(outboxPath, receipts, {
        queuedRecheckMs: 10 * 60_000,
        nowMs: simNow,
      })
      const chosen = due.slice(0, 5)
      for (const item of chosen) {
        const prev = receipts[item.episodeHash]
        if (item.episodeHash.startsWith('backoff_')) {
          backoffHits.add(item.episodeHash)
          receipts[item.episodeHash] = {
            ...prev,
            failCount: prev.failCount + 1,
            lastAttemptAt: simNow,
            updatedAt: simNow,
            nextRetryAt: simNow + 10 * 60_000,
          }
        } else {
          queuedHits.add(item.episodeHash)
          const nextReq = Number(prev.asyncRequeueCount || 0) + 1
          receipts[item.episodeHash] = {
            ...prev,
            status: 'queued_async',
            failCount: Math.max(prev.failCount, nextReq - 1),
            asyncRequeueCount: nextReq,
            lastAttemptAt: simNow,
            updatedAt: simNow,
            nextRetryAt: simNow + 10 * 60_000 * Math.pow(2, Math.min(nextReq - 1, 4)),
          }
        }
      }
      simNow += 15 * 60_000
    }
    assert.equal(backoffHits.size, 8, `expected all 8 due retry_backoff items to get scheduled, got ${backoffHits.size}`)
    assert.equal(queuedHits.size, 6, `expected all 6 queued_async items to also get scheduled, got ${queuedHits.size}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P1-1 closing: sendHeartbeat wire payload includes distillConfirmed and stalledAsyncCount', async () => {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  const srcPath = new URL('./cap-session-harvester.mjs', import.meta.url)
  const src = readFileSync(fileURLToPath(srcPath), 'utf8')
  const idx = src.indexOf('/api/experience/harvester/heartbeat')
  assert.ok(idx > 0, 'heartbeat endpoint call should exist')
  const hbSlice = src.slice(idx, idx + 1200)
  assert.ok(hbSlice.includes('stalledAsyncCount: summary.stalledAsyncCount'), 'wire payload must include stalledAsyncCount')
  assert.ok(hbSlice.includes('distillConfirmed: summary.distillConfirmed'), 'wire payload must include distillConfirmed')
})
