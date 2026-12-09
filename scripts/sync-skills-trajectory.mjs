#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pushTrajectoryEventsRemote, resolveRemoteTrajectoryConfig } from '../runtime/trajectory/remote-sink.mjs'

function arg(flag, fallback = '') {
  const i = process.argv.indexOf(flag)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

async function main() {
  const repoRoot = resolve(arg('--repo', process.cwd()))
  const dryRun = process.argv.includes('--dry-run')
  const filePath = join(repoRoot, '.cap', 'trajectory', 'events.jsonl')
  const raw = await readFile(filePath, 'utf8').catch(() => '')
  const events = raw.split(/\r?\n/).filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)

  const cfg = await resolveRemoteTrajectoryConfig()
  if (dryRun) {
    console.log(JSON.stringify({ dry_run: true, repo: repoRoot, events_found: events.length, remote_enabled: cfg.enabled, server_url: cfg.serverUrl, reason: cfg.reason }, null, 2))
    return
  }
  if (!events.length) {
    console.log(JSON.stringify({ repo: repoRoot, events_found: 0, accepted: 0, status: 'empty' }))
    return
  }
  const res = await pushTrajectoryEventsRemote(events, { config: cfg, timeoutMs: 8000 })
  console.log(JSON.stringify({ repo: repoRoot, events_found: events.length, server_url: cfg.serverUrl, ...res }))
  if (!res.sent) process.exitCode = 1
}

main().catch(err => {
  console.error(JSON.stringify({ error: err?.message || String(err) }))
  process.exitCode = 1
})
