#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { parseJson } from '../runtime/ontology/json.mjs'
import { field, git, repoRoot, textFile } from '../runtime/execution/local-support.mjs'
import { appendSignalEvent, SIGNAL_EVENT_TYPES } from '../runtime/trajectory/event-producer.mjs'

export function parseArguments(argv) {
  const out = { repo: '.', payload: {} }
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]
    if (key === '--help' || key === '-h') { out.help = true; continue }
    const value = argv[++i]
    if (value === undefined) throw new Error('trajectory_signal_cli_missing_value')
    if (key === '--repo') out.repo = value
    else if (key === '--event-type') out.eventType = value
    else if (key === '--native-id') out.nativeEventId = value
    else if (key === '--tenant') out.tenantId = value
    else if (key === '--repository') out.repositoryId = value
    else if (key === '--project') out.projectId = value
    else if (key === '--domain') out.domainId = value
    else if (key === '--trace-id') out.traceId = value
    else if (key === '--actor-type') out.actorType = value
    else if (key === '--actor-id') out.actorId = value
    else if (key === '--evidence-kind') out.evidenceKind = value
    else if (key === '--evidence-uri') out.evidenceUri = value
    else if (key === '--evidence-authority') out.evidenceAuthority = value
    else if (key === '--evidence-digest') out.evidenceDigest = value
    else if (key === '--payload') out.payload = parseJson(value)
    else throw new Error('trajectory_signal_cli_unknown_option')
  }
  return out
}

export async function recordRepositorySignal(options) {
  const repo = await repoRoot(options.repo || '.')
  const state = await textFile(repo, '.cap/STATE.md')
  const taskId = field(state, 'task-id')
  const sessionId = field(state, 'session-id')
  const stage = field(state, 'stage')
  const branch = git(repo, ['branch', '--show-current'])
  const commit = git(repo, ['rev-parse', 'HEAD'])
  if (!taskId || !commit) throw new Error('trajectory_signal_state_identity_missing')

  const evidenceRef = {
    kind: options.evidenceKind,
    uri: options.evidenceUri,
    authority: options.evidenceAuthority,
    ...(options.evidenceDigest ? { digest: options.evidenceDigest } : {}),
  }
  const actor = options.actorType || options.actorId
    ? { type: options.actorType || '', id: options.actorId || '' }
    : undefined

  return appendSignalEvent(repo, {
    eventType: options.eventType,
    identity: { taskId, sessionId, branch, commit },
    source: { nativeEventId: options.nativeEventId, adapter: 'skills-signal-cli' },
    scope: {
      tenantId: options.tenantId,
      repositoryId: options.repositoryId || '',
      projectId: options.projectId || '',
      domainId: options.domainId || '',
    },
    correlation: {
      taskId,
      ...(sessionId ? { sessionId } : {}),
      ...(options.traceId ? { traceId: options.traceId } : {}),
    },
    ...(actor ? { actor } : {}),
    payload: {
      ...(stage ? { stage } : {}),
      ...(options.payload && typeof options.payload === 'object' && !Array.isArray(options.payload) ? options.payload : {}),
    },
    evidenceRefs: [evidenceRef],
  })
}

export async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArguments(argv)
    if (options.help) {
      process.stdout.write(
        `Record structured trajectory signal into .cap/trajectory/events.jsonl (read-only on .cap/STATE.md).\n` +
        `Supported --event-type values: ${SIGNAL_EVENT_TYPES.join(', ')}\n` +
        `Usage: node scripts/cap-trajectory-signal.mjs --repo <repository> --event-type <type> --native-id <id> --tenant <tenant> [--repository <repo-id>] [--actor-type <type> --actor-id <id>] --evidence-kind <kind> --evidence-uri <uri> --evidence-authority <authority> --payload '<json>'\n`,
      )
      return 0
    }
    const result = await recordRepositorySignal(options)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return 0
  } catch (error) {
    const code = /^(?:trajectory_|execution_|json_)[A-Za-z0-9_]+/.exec(String(error.message))?.[0] || 'trajectory_signal_failed'
    process.stderr.write(`cap-trajectory-signal: ${JSON.stringify({ code })}\n`)
    return 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = await main()
