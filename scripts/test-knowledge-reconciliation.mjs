import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { reconcileKnowledgeRecord, readKnowledgeReconciliation } from './knowledge-reconciliation.mjs'

const commit = 'a'.repeat(40)
const digest = 'sha256:' + 'b'.repeat(64)
const nextDigest = 'sha256:' + 'c'.repeat(64)
const remote = (overrides = {}) => ({
  taskId: 'task_reconcile', commitSha: commit, documentId: 'kn_123', revision: 1,
  digest, state: 'candidate', tenantId: 'tenant_a', projectId: 'project_a', repositoryId: 'repo_a',
  reconciledAt: '2026-11-29T00:00:00Z', ...overrides,
})

async function fixture({ index = {} } = {}) {
  const repo = await mkdtemp(join(tmpdir(), 'knowledge-reconciliation-'))
  await mkdir(join(repo, '.cap/history/index'), { recursive: true })
  await writeFile(join(repo, '.cap/history/index/task_reconcile.json'), JSON.stringify({
    schemaVersion: 1, taskId: 'task_reconcile', deliveryCommit: commit,
    knowledgeDisposition: 'pending-sync', ...index,
  }))
  return repo
}

test('accepts an exact server record, updates the local index and writes a receipt', async () => {
  const repo = await fixture()
  const result = await reconcileKnowledgeRecord(repo, remote())
  assert.equal(result.status, 'accepted')
  assert.equal(result.changed, true)
  const index = JSON.parse(await readFile(join(repo, '.cap/history/index/task_reconcile.json'), 'utf8'))
  assert.equal(index.knowledgeDisposition, 'synced')
  assert.equal(index.knowledgeDocumentId, 'kn_123')
  assert.equal(index.knowledgeRevision, 1)
  assert.equal(index.knowledgeDigest, digest)
  assert.equal(index.knowledgeState, 'candidate')
  const receipts = await readKnowledgeReconciliation(repo)
  assert.equal(receipts.length, 1)
  assert.equal(receipts[0].action, 'accepted')
})

test('replaying the same record is idempotent and concurrent calls deduplicate', async () => {
  const repo = await fixture()
  const first = await reconcileKnowledgeRecord(repo, remote())
  assert.equal(first.status, 'accepted')
  const results = await Promise.all([reconcileKnowledgeRecord(repo, remote()), reconcileKnowledgeRecord(repo, remote())])
  assert.ok(results.every(item => item.status === 'unchanged'))
  assert.equal((await readKnowledgeReconciliation(repo)).length, 1)
})

test('repairs an index after a receipt-first crash without duplicating the receipt', async () => {
  const repo = await fixture()
  await reconcileKnowledgeRecord(repo, remote())
  const indexPath = join(repo, '.cap/history/index/task_reconcile.json')
  const index = JSON.parse(await readFile(indexPath, 'utf8'))
  for (const key of ['knowledgeDisposition', 'knowledgeDocumentId', 'knowledgeRevision', 'knowledgeDigest', 'knowledgeState', 'knowledgeReconciledAt']) delete index[key]
  await writeFile(indexPath, JSON.stringify(index))
  const repaired = await reconcileKnowledgeRecord(repo, remote())
  assert.equal(repaired.status, 'repaired')
  assert.equal((await readKnowledgeReconciliation(repo)).length, 1)
  const restored = JSON.parse(await readFile(indexPath, 'utf8'))
  assert.equal(restored.knowledgeRevision, 1)
})

test('accepts a higher revision and keeps the previous receipt for audit', async () => {
  const repo = await fixture()
  await reconcileKnowledgeRecord(repo, remote())
  const result = await reconcileKnowledgeRecord(repo, remote({ revision: 2, digest: nextDigest, state: 'validated', reconciledAt: '2026-11-29T00:01:00Z' }))
  assert.equal(result.status, 'updated')
  assert.equal(result.previous.revision, 1)
  const index = JSON.parse(await readFile(join(repo, '.cap/history/index/task_reconcile.json'), 'utf8'))
  assert.equal(index.knowledgeRevision, 2)
  assert.equal(index.knowledgeState, 'validated')
  assert.equal((await readKnowledgeReconciliation(repo)).length, 2)
})

test('rejects stale, conflicting and mismatched records fail closed', async () => {
  const repo = await fixture()
  await reconcileKnowledgeRecord(repo, remote({ revision: 2, digest: nextDigest, state: 'validated' }))
  await assert.doesNotReject(async () => {
    const stale = await reconcileKnowledgeRecord(repo, remote())
    assert.equal(stale.status, 'stale_remote')
  })
  await assert.rejects(() => reconcileKnowledgeRecord(repo, remote({ revision: 2, digest })), /knowledge_reconciliation_digest_conflict/)
  await assert.rejects(() => reconcileKnowledgeRecord(repo, remote({ commitSha: 'd'.repeat(40) })), /knowledge_reconciliation_commit_mismatch/)
  await assert.rejects(() => reconcileKnowledgeRecord(repo, remote({ documentId: 'kn_other' })), /knowledge_reconciliation_document_mismatch/)
})

test('rejects malformed state, scope and symlink boundaries', async () => {
  const repo = await fixture()
  await assert.rejects(() => reconcileKnowledgeRecord(repo, remote({ state: 'published' })), /knowledge_reconciliation_state_invalid/)
  await assert.rejects(() => reconcileKnowledgeRecord(repo, remote({ tenantId: 'tenant with spaces' })), /knowledge_reconciliation_tenant_invalid/)
  const outside = await mkdtemp(join(tmpdir(), 'knowledge-reconciliation-outside-'))
  const unsafe = await mkdtemp(join(tmpdir(), 'knowledge-reconciliation-unsafe-'))
  await symlink(outside, join(unsafe, '.cap'))
  await assert.rejects(() => reconcileKnowledgeRecord(unsafe, remote()), /knowledge_reconciliation_cap_symlink/)
})
