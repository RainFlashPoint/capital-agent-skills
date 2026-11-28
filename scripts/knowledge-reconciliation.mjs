#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const KNOWLEDGE_STATES = new Set(['received', 'candidate', 'validated', 'promoted', 'deprecated', 'rejected'])
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const TASK = /^[A-Za-z0-9][A-Za-z0-9._-]{0,191}$/
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i
const DIGEST = /^sha256:[a-f0-9]{64}$/
const text = (value, max = 500) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''
const sha256 = value => createHash('sha256').update(value).digest('hex')
const iso = value => {
  if (!text(value, 80) || !Number.isFinite(Date.parse(value))) throw new Error('knowledge_reconciliation_timestamp_invalid')
  return new Date(value).toISOString()
}
const contained = (root, candidate) => {
  const rel = relative(root, candidate)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.includes(`..${sep}`) && !rel.startsWith(sep))
}

function fail(code) { throw new Error(code) }

export function normalizeKnowledgeRecord(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('knowledge_reconciliation_record_invalid')
  const taskId = text(input.taskId, 192)
  const commitSha = text(input.commitSha, 64).toLowerCase()
  const documentId = text(input.documentId, 128)
  const revision = input.revision
  const digest = text(input.digest, 80).toLowerCase()
  const state = text(input.state, 32).toLowerCase()
  const tenantId = text(input.tenantId, 120)
  if (!TASK.test(taskId) || taskId !== input.taskId) fail('knowledge_reconciliation_task_invalid')
  if (!COMMIT.test(commitSha)) fail('knowledge_reconciliation_commit_invalid')
  if (!ID.test(documentId)) fail('knowledge_reconciliation_document_invalid')
  if (!Number.isSafeInteger(revision) || revision < 1) fail('knowledge_reconciliation_revision_invalid')
  if (!DIGEST.test(digest)) fail('knowledge_reconciliation_digest_invalid')
  if (!KNOWLEDGE_STATES.has(state)) fail('knowledge_reconciliation_state_invalid')
  if (!ID.test(tenantId)) fail('knowledge_reconciliation_tenant_invalid')
  const reconciledAt = input.reconciledAt ? iso(input.reconciledAt) : new Date().toISOString()
  const scope = {}
  for (const [source, target] of [['projectId', 'project_id'], ['repositoryId', 'repository_id']]) {
    if (input[source] !== undefined) {
      const value = text(input[source], 160)
      if (!ID.test(value)) fail(`knowledge_reconciliation_${source}_invalid`)
      scope[target] = value
    }
  }
  return { schemaVersion: 1, taskId, commitSha, documentId, revision, digest, state, tenantId, ...(Object.keys(scope).length ? { scope } : {}), reconciledAt }
}

async function resolvePaths(repoRoot, taskId) {
  const repo = await realpath(resolve(repoRoot)).catch(() => fail('knowledge_reconciliation_repo_not_found'))
  const cap = join(repo, '.cap')
  const capInfo = await lstat(cap).catch(() => null)
  if (capInfo?.isSymbolicLink()) fail('knowledge_reconciliation_cap_symlink')
  await mkdir(cap, { recursive: true, mode: 0o700 })
  const canonicalCap = await realpath(cap)
  if (!contained(repo, canonicalCap)) fail('knowledge_reconciliation_cap_escape')
  const indexRoot = join(canonicalCap, 'history', 'index')
  const indexInfo = await lstat(indexRoot).catch(() => null)
  if (indexInfo?.isSymbolicLink() || (indexInfo && !indexInfo.isDirectory())) fail('knowledge_reconciliation_index_unsafe')
  const indexPath = join(indexRoot, `${taskId}.json`)
  const indexFile = await lstat(indexPath).catch(() => null)
  if (!indexFile || indexFile.isSymbolicLink() || !indexFile.isFile()) fail('knowledge_reconciliation_history_missing')
  const receipts = join(canonicalCap, 'knowledge-reconciliation.jsonl')
  const receiptInfo = await lstat(receipts).catch(() => null)
  if (receiptInfo?.isSymbolicLink() || (receiptInfo && !receiptInfo.isFile())) fail('knowledge_reconciliation_receipts_unsafe')
  return { repo, cap: canonicalCap, indexPath, receipts, lock: join(canonicalCap, '.knowledge-reconciliation.lock') }
}

async function lock(path, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      await mkdir(path, { mode: 0o700 })
      const owner = await open(join(path, 'owner'), 'wx', 0o600)
      await owner.writeFile(`${process.pid}\n`); await owner.close()
      return async () => rm(path, { recursive: true, force: true })
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      await new Promise(resolvePromise => setTimeout(resolvePromise, 10))
    }
  }
  fail('knowledge_reconciliation_lock_timeout')
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { fail('knowledge_reconciliation_history_invalid') }
}

function localIdentity(index, record) {
  if (!index || typeof index !== 'object' || Array.isArray(index)) fail('knowledge_reconciliation_history_invalid')
  if (index.taskId !== record.taskId) fail('knowledge_reconciliation_history_task_mismatch')
  if (!COMMIT.test(String(index.deliveryCommit || '').toLowerCase())) fail('knowledge_reconciliation_history_commit_missing')
  if (String(index.deliveryCommit).toLowerCase() !== record.commitSha) fail('knowledge_reconciliation_commit_mismatch')
  if (index.knowledgeDocumentId && index.knowledgeDocumentId !== record.documentId) fail('knowledge_reconciliation_document_mismatch')
  if (index.knowledgeRevision !== undefined && (!Number.isSafeInteger(index.knowledgeRevision) || index.knowledgeRevision < 1)) fail('knowledge_reconciliation_local_revision_invalid')
  if (index.knowledgeDigest !== undefined && !DIGEST.test(String(index.knowledgeDigest).toLowerCase())) fail('knowledge_reconciliation_local_digest_invalid')
  return index
}

async function readReceipts(path) {
  const raw = await readFile(path, 'utf8').catch(error => error?.code === 'ENOENT' ? '' : Promise.reject(error))
  return raw.split(/\r?\n/).filter(Boolean).map(line => { try { return JSON.parse(line) } catch { fail('knowledge_reconciliation_receipts_invalid') } })
}

async function writeAtomic(path, rows) {
  const temp = `${path}.${process.pid}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try { await handle.writeFile(rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : '')); await handle.sync() } finally { await handle.close() }
  try { await rename(temp, path) } finally { await rm(temp, { force: true }).catch(() => {}) }
}

async function writeJsonAtomic(path, value) {
  const temp = `${path}.${process.pid}.tmp`
  const handle = await open(temp, 'wx', 0o600)
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync() } finally { await handle.close() }
  try { await rename(temp, path) } finally { await rm(temp, { force: true }).catch(() => {}) }
}

export async function reconcileKnowledgeRecord(repoRoot = '.', input = {}) {
  const record = normalizeKnowledgeRecord(input)
  const paths = await resolvePaths(repoRoot, record.taskId)
  const release = await lock(paths.lock)
  try {
    const index = localIdentity(await readJson(paths.indexPath), record)
    const receipts = await readReceipts(paths.receipts)
    const key = `${record.taskId}:${record.commitSha}:${record.documentId}`
    const previous = receipts.filter(row => row.key === key).sort((a, b) => a.remote.revision - b.remote.revision).at(-1)
    const localRevision = Number.isSafeInteger(index.knowledgeRevision) ? index.knowledgeRevision : 0
    const localDigest = typeof index.knowledgeDigest === 'string' ? index.knowledgeDigest.toLowerCase() : ''
    const currentRevision = Math.max(localRevision, previous?.remote?.revision || 0)
    const currentDigest = previous?.remote?.digest || localDigest
    if (currentRevision > record.revision) return { status: 'stale_remote', changed: false, record, previous: previous?.remote || null }
    if (currentRevision === record.revision && currentDigest && currentDigest !== record.digest) fail('knowledge_reconciliation_digest_conflict')
    const indexAlreadyApplied = localRevision === record.revision && localDigest === record.digest
      && index.knowledgeDocumentId === record.documentId && index.knowledgeState === record.state
    const duplicate = currentRevision === record.revision && currentDigest === record.digest && previous && indexAlreadyApplied
    if (duplicate) return { status: 'unchanged', changed: false, duplicate: true, record, previous: previous.remote }
    const updated = { ...index, knowledgeDisposition: 'synced', knowledgeDocumentId: record.documentId, knowledgeRevision: record.revision, knowledgeDigest: record.digest, knowledgeState: record.state, knowledgeReconciledAt: record.reconciledAt }
    if (previous && currentRevision === record.revision && currentDigest === record.digest) {
      await writeJsonAtomic(paths.indexPath, updated)
      return { status: 'repaired', changed: true, duplicate: true, record, previous: previous.remote }
    }
    const receipt = { schemaVersion: 1, key, taskId: record.taskId, commitSha: record.commitSha, remote: record, previous: previous?.remote || (localRevision ? { revision: localRevision, digest: localDigest } : null), action: currentRevision ? 'updated' : 'accepted', reconciledAt: record.reconciledAt, receiptDigest: `sha256:${sha256(JSON.stringify({ key, remote: record, previous: previous?.remote || null }))}` }
    await writeJsonAtomic(paths.indexPath, updated)
    await writeAtomic(paths.receipts, [...receipts, receipt])
    return { status: receipt.action, changed: true, duplicate: false, record, previous: receipt.previous }
  } finally { await release() }
}

export async function readKnowledgeReconciliation(repoRoot = '.') {
  const repo = await realpath(resolve(repoRoot)).catch(() => fail('knowledge_reconciliation_repo_not_found'))
  const path = join(repo, '.cap', 'knowledge-reconciliation.jsonl')
  return readReceipts(path)
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [repo = '.', payload = ''] = process.argv.slice(2)
  try { process.stdout.write(`${JSON.stringify(await reconcileKnowledgeRecord(repo, JSON.parse(payload || '{}')), null, 2)}\n`) } catch (error) { process.stderr.write(`knowledge-reconciliation: ${error.message}\n`); process.exitCode = 1 }
}
