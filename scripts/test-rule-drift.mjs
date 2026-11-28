import test from 'node:test'
import assert from 'node:assert/strict'
import { checkRuleDrift, validateRuleMap } from './check-rule-drift.mjs'

const baseMap = {
  schemaVersion: 1,
  rules: [{
    id: 'rule.one', owner: 'source.md', source: { path: 'source.md', marker: 'AUTHORITATIVE' },
    consumers: [{ path: 'consumer.md', marker: 'CONSUMER' }],
  }],
}

test('current ownership map passes and exposes each rule count', async () => {
  const result = await checkRuleDrift(new URL('..', import.meta.url).pathname)
  assert.equal(result.passed, true, JSON.stringify(result.issues))
  assert.equal(result.rules, 4)
})

test('deliberately inconsistent consumer fixture is reported as drift', async () => {
  const docs = new Map([['source.md', 'AUTHORITATIVE'], ['consumer.md', 'edited']])
  const result = await checkRuleDrift('.', { mapPath: 'fixture.json', read: async (_root, path) => {
    if (path === 'fixture.json') return JSON.stringify(baseMap)
    return docs.get(path) || ''
  } })
  assert.equal(result.passed, false)
  assert.deepEqual(result.issues, [{ ruleId: 'rule.one', code: 'consumer_marker_missing', path: 'consumer.md' }])
})

test('malformed ownership maps fail closed before reading documents', () => {
  const issues = validateRuleMap({ schemaVersion: 1, rules: [{ id: 'dup', owner: '../escape', source: { path: 'source.md', marker: 'x' }, consumers: [] }, { id: 'dup' }] })
  assert.ok(issues.some(item => item.code === 'owner_path_invalid'))
  assert.ok(issues.some(item => item.code === 'consumers_missing'))
  assert.ok(issues.some(item => item.code === 'duplicate_rule_id'))
})
