import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

function parseEnvFile(raw = '') {
  const out = {}
  for (const line of String(raw || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)=(.*)$/)
    if (!m) continue
    out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2')
  }
  return out
}

export async function resolveRemoteTrajectoryConfig({
  env = process.env,
  configPath = join(homedir(), '.config', 'capital-agent', 'env'),
} = {}) {
  const fileValues = await readFile(configPath, 'utf8').then(parseEnvFile).catch(() => ({}))
  const mode = String(env.CAPITAL_AGENT_MODE || fileValues.CAPITAL_AGENT_MODE || '').trim().toLowerCase()
  const remoteFlag = String(env.CAP_TRAJECTORY_REMOTE || fileValues.CAP_TRAJECTORY_REMOTE || '').trim().toLowerCase()
  if (mode === 'local' || remoteFlag === '0' || remoteFlag === 'false' || remoteFlag === 'off') {
    return { enabled: false, reason: 'local_or_disabled', serverUrl: '', userKey: '' }
  }
  const serverUrl = String(env.CAPITAL_AGENT_SERVER_URL || fileValues.CAPITAL_AGENT_SERVER_URL || '').trim().replace(/\/+$/, '')
  const userKey = String(env.CAPITAL_AGENT_USER_KEY || fileValues.CAPITAL_AGENT_USER_KEY || '').trim()
  if (!serverUrl || !userKey) {
    return { enabled: false, reason: 'credentials_unconfigured', serverUrl: '', userKey: '' }
  }
  let parsed
  try {
    parsed = new URL(serverUrl)
  } catch {
    return { enabled: false, reason: 'server_url_invalid', serverUrl: '', userKey: '' }
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return { enabled: false, reason: 'server_url_invalid', serverUrl: '', userKey: '' }
  }
  return { enabled: true, reason: '', serverUrl, userKey }
}

export async function pushTrajectoryEventsRemote(events, {
  config = null,
  env = process.env,
  configPath = join(homedir(), '.config', 'capital-agent', 'env'),
  fetchImpl = globalThis.fetch,
  timeoutMs = 2500,
} = {}) {
  const list = (Array.isArray(events) ? events : [events]).filter(Boolean)
  if (!list.length || typeof fetchImpl !== 'function') return { sent: false, accepted: 0, reason: 'empty_or_no_fetch' }
  const resolved = config || await resolveRemoteTrajectoryConfig({ env, configPath })
  if (!resolved.enabled) return { sent: false, accepted: 0, reason: resolved.reason }

  let accepted = 0
  let rejected = 0
  for (let i = 0; i < list.length; i += 50) {
    const batch = list.slice(i, i + 50)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(200, Number(timeoutMs) || 2500))
    try {
      const res = await fetchImpl(`${resolved.serverUrl}/api/evolution/skills-events`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-key': resolved.userKey,
        },
        body: JSON.stringify({ events: batch }),
        signal: controller.signal,
      })
      if (!res?.ok) {
        rejected += batch.length
        continue
      }
      const body = await res.json().catch(() => ({}))
      accepted += Number(body?.data?.accepted ?? batch.length)
      rejected += Number(body?.data?.rejected ?? 0)
    } catch {
      rejected += batch.length
    } finally {
      clearTimeout(timer)
    }
  }
  return { sent: accepted > 0, accepted, rejected, reason: accepted > 0 ? '' : 'remote_push_failed' }
}
