#!/usr/bin/env node

import { readFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAP_PATH = 'config/rule-ownership.json'
const SAFE_RELATIVE = value => typeof value === 'string' && value && !isAbsolute(value)
  && !value.split(/[\\/]/).some(part => !part || part === '.' || part === '..')
const readUtf8 = async (root, path) => readFile(resolve(root, path), 'utf8')

function issue(ruleId, code, path = '') {
  return { ruleId, code, ...(path ? { path } : {}) }
}

export function validateRuleMap(map) {
  const issues = []
  if (!map || typeof map !== 'object' || Array.isArray(map) || map.schemaVersion !== 1 || !Array.isArray(map.rules) || !map.rules.length) {
    return [issue('', 'map_invalid')]
  }
  const ids = new Set()
  for (const rule of map.rules) {
    const id = typeof rule?.id === 'string' ? rule.id : ''
    if (!id || ids.has(id)) { issues.push(issue(id, ids.has(id) ? 'duplicate_rule_id' : 'rule_id_invalid')); continue }
    ids.add(id)
    if (typeof rule.owner !== 'string' || !SAFE_RELATIVE(rule.owner)) issues.push(issue(id, 'owner_path_invalid', rule.owner || ''))
    if (!rule.source || typeof rule.source !== 'object' || !SAFE_RELATIVE(rule.source.path) || typeof rule.source.marker !== 'string' || !rule.source.marker.trim()) {
      issues.push(issue(id, 'source_invalid', rule?.source?.path || ''))
    }
    if (!Array.isArray(rule.consumers) || !rule.consumers.length) {
      issues.push(issue(id, 'consumers_missing'))
    } else {
      for (const consumer of rule.consumers) {
        if (!consumer || !SAFE_RELATIVE(consumer.path) || typeof consumer.marker !== 'string' || !consumer.marker.trim()) {
          issues.push(issue(id, 'consumer_invalid', consumer?.path || ''))
        }
      }
    }
  }
  return issues
}

export async function checkRuleDrift(root = '.', { mapPath = MAP_PATH, read = readUtf8 } = {}) {
  const map = JSON.parse(await read(root, mapPath))
  const issues = validateRuleMap(map)
  if (issues.length) return { passed: false, mapPath, rules: map?.rules?.length || 0, issues }
  for (const rule of map.rules) {
    const source = await read(root, rule.source.path).catch(() => '')
    if (!source) issues.push(issue(rule.id, 'source_missing', rule.source.path))
    else if (!source.includes(rule.source.marker)) issues.push(issue(rule.id, 'source_marker_missing', rule.source.path))
    if (rule.owner !== rule.source.path) issues.push(issue(rule.id, 'owner_source_mismatch', rule.owner))
    for (const consumer of rule.consumers) {
      const content = await read(root, consumer.path).catch(() => '')
      if (!content) issues.push(issue(rule.id, 'consumer_missing', consumer.path))
      else if (!content.includes(consumer.marker)) issues.push(issue(rule.id, 'consumer_marker_missing', consumer.path))
    }
  }
  return { passed: issues.length === 0, mapPath, rules: map.rules.length, issues }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const root = process.argv[2] || resolve(fileURLToPath(new URL('..', import.meta.url)))
  try {
    const result = await checkRuleDrift(root)
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.passed) process.exitCode = 1
  } catch (error) {
    process.stderr.write(`rule-drift: ${error.message}\n`)
    process.exitCode = 1
  }
}
