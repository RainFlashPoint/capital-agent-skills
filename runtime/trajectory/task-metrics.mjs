/**
 * Deterministic Task-level metrics over normalized trajectory events.
 *
 * The calculator is intentionally evidence-first: a missing terminal status,
 * task identity, scope or artifact version makes the affected metric
 * unavailable. It never turns missing observations into zero or success.
 */

const VERSION = 'task-metrics-1.0.0'
const TERMINAL_SUCCESS = new Set(['passed', 'success', 'succeeded'])
const TERMINAL_FAILURE = new Set(['failed', 'failure', 'unsuccessful', 'rejected'])
const EVENT_TYPES = {
  started: new Set(['execution.started']),
  completed: new Set(['execution.completed']),
  failed: new Set(['execution.failed']),
  retry: new Set(['execution.retry', 'execution.retried']),
  recovered: new Set(['execution.recovered']),
  correction: new Set(['human.corrected', 'human.correction']),
  investigation: new Set(['investigation.started', 'investigation.repeated']),
}

const text = (value, max = 300) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : ''
const asArray = value => Array.isArray(value) ? value : []
const digestRef = ref => text(ref?.uri || ref?.id || ref?.kind, 600)

function parseDate(value, code) {
  const date = new Date(value)
  if (!value || !Number.isFinite(date.getTime())) throw new Error(code)
  return date
}

function eventTaskId(event) {
  return text(event?.correlation?.task_id || event?.correlation?.taskId)
}

function eventSessionId(event) {
  return text(event?.correlation?.session_id || event?.correlation?.sessionId)
}

function eventCommit(event) {
  return text(event?.payload?.commit || event?.source?.commit || event?.identity?.commit)
}

function eventSkillVersion(event) {
  const payload = event?.payload || {}
  return text(payload.skill_version || payload.skillVersion || payload.skill_version_id || payload.skillVersionId)
}

function explicitTerminal(event) {
  if (!EVENT_TYPES.completed.has(event.event_type) && !EVENT_TYPES.failed.has(event.event_type)) return null
  const payload = event.payload && typeof event.payload === 'object' ? event.payload : {}
  const status = text(payload.status || payload.result_status || payload.resultStatus).toLowerCase()
  const passed = payload.passed === true || payload.success === true
  if (EVENT_TYPES.completed.has(event.event_type) && (passed || TERMINAL_SUCCESS.has(status))) return 'success'
  if (EVENT_TYPES.failed.has(event.event_type) || TERMINAL_FAILURE.has(status) || payload.passed === false || payload.success === false) return 'failure'
  return null
}

function eventKinds(events, key) {
  return events.filter(event => EVENT_TYPES[key]?.has(event.event_type))
}

function evidenceRefs(events) {
  return [...new Set(events.flatMap(event => asArray(event.evidence_refs).map(digestRef).filter(Boolean)))].sort()
}

function metric(numerator, denominator, unavailable, refs) {
  return {
    numerator,
    denominator,
    rate: denominator > 0 ? numerator / denominator : null,
    unavailable: [...new Set(unavailable)].sort(),
    evidence_refs: [...new Set(refs)].sort(),
  }
}

function identityValue(values, name, unavailable) {
  const nonEmpty = [...new Set(values.filter(Boolean))]
  if (nonEmpty.length === 1) return nonEmpty[0]
  unavailable.push(nonEmpty.length ? `${name}_ambiguous` : `${name}_missing`)
  return null
}

function normalizeEvents(events, window) {
  if (!Array.isArray(events)) throw new Error('task_metrics_events_invalid')
  const from = parseDate(window.from, 'task_metrics_window_from_invalid')
  const to = parseDate(window.to, 'task_metrics_window_to_invalid')
  if (to <= from) throw new Error('task_metrics_window_invalid')
  return events.map((event, index) => {
    if (!event || typeof event !== 'object' || !text(event.event_id) || !text(event.event_type)) throw new Error(`task_metrics_event_invalid:${index}`)
    const occurred = parseDate(event.occurred_at, `task_metrics_event_time_invalid:${index}`)
    return { event, occurred }
  }).filter(item => item.occurred >= from && item.occurred < to)
    .sort((left, right) => left.occurred - right.occurred || text(left.event.event_id).localeCompare(text(right.event.event_id)))
    .map(item => item.event)
}

export function buildTaskMetrics(events, { window, taskId = '', sessionId = '', commit = '', skillVersion = '' } = {}) {
  if (!window || !window.from || !window.to) throw new Error('task_metrics_window_required')
  const filtered = normalizeEvents(events, window)
  const unavailable = []
  const tenantId = identityValue(filtered.map(event => text(event.scope?.tenant_id || event.scope?.tenantId)), 'tenant_id', unavailable)
  const scoped = filtered.filter(event => !taskId || eventTaskId(event) === taskId)
  if (taskId && !scoped.length) unavailable.push('task_no_events_in_window')
  const groups = new Map()
  for (const event of scoped) {
    const id = eventTaskId(event)
    if (!id) continue
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(event)
  }
  if (!groups.size) unavailable.push('task_id_missing')
  const identities = {
    tenant_id: tenantId,
    task_id: taskId || identityValue([...groups.keys()], 'task_id', unavailable),
    session_id: sessionId || identityValue(scoped.map(eventSessionId), 'session_id', unavailable),
    commit: commit || identityValue(scoped.map(eventCommit), 'commit', unavailable),
    skill_version: skillVersion || identityValue(scoped.map(eventSkillVersion), 'skill_version', unavailable),
  }
  const taskGroups = [...groups.entries()].map(([id, rows]) => ({ id, rows }))
  const terminalGroups = taskGroups.map(({ id, rows }) => ({ id, rows, terminal: rows.map(explicitTerminal).filter(Boolean).at(-1) }))
  const terminal = terminalGroups.filter(item => item.terminal)
  const refs = evidenceRefs(scoped)
  const success = terminal.filter(item => item.terminal === 'success')
  const firstPass = success.filter(item => {
    const started = eventKinds(item.rows, 'started').length
    const retry = eventKinds(item.rows, 'retry').length
    const failed = eventKinds(item.rows, 'failed').length
    return started === 1 && retry === 0 && failed === 0
  })
  const missingTerminal = taskGroups.filter(item => !item.terminal).map(item => `task_terminal_status_missing:${item.id}`)
  const retryGroups = taskGroups.filter(item => eventKinds(item.rows, 'retry').length > 0)
  const recoveryGroups = taskGroups.filter(item => eventKinds(item.rows, 'recovered').length > 0)
  const correctionGroups = taskGroups.filter(item => eventKinds(item.rows, 'correction').length > 0)
  const investigationGroups = taskGroups.filter(item => eventKinds(item.rows, 'investigation').length > 1)
  const metricUnavailable = [...unavailable, ...missingTerminal]
  const output = {
    schema_version: VERSION,
    window: { from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() },
    identity: identities,
    metrics: {
      first_pass_success: metric(firstPass.length, terminal.length, metricUnavailable, refs),
      success: metric(success.length, terminal.length, metricUnavailable, refs),
      retry: metric(retryGroups.length, taskGroups.length, taskGroups.length ? unavailable : [...unavailable, 'task_denominator_missing'], refs),
      recovery: metric(recoveryGroups.length, taskGroups.length, taskGroups.length ? unavailable : [...unavailable, 'task_denominator_missing'], refs),
      human_correction: metric(correctionGroups.length, taskGroups.length, taskGroups.length ? unavailable : [...unavailable, 'task_denominator_missing'], refs),
      repeated_investigation: metric(investigationGroups.length, taskGroups.length, taskGroups.length ? unavailable : [...unavailable, 'task_denominator_missing'], refs),
    },
    source_event_ids: scoped.map(event => event.event_id),
    unavailable: [...new Set(unavailable)].sort(),
  }
  return output
}

export const taskMetricsVersion = VERSION
