#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, writeFile, link, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readJson } from '../runtime/ontology/json.mjs'
import { inspectContextFingerprint } from './cap-context-fingerprint.mjs'
import { readTaskBaseline } from './cap-worktree-baseline.mjs'

const EMPTY_FINGERPRINT = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const SHA256 = /^[a-f0-9]{64}$/
const SHA1 = /^[a-f0-9]{40}$/
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/

const git = (repo, args, encoding = 'utf8') => execFileSync('git', ['-C', repo, ...args], { encoding, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).toString().trim()
const sha = value => createHash('sha256').update(value).digest('hex')
const safeSegment = value => String(value).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || (() => { throw new Error('task_id_invalid') })()
const fieldValues = (text, name) => [...String(text).matchAll(new RegExp(`^(?:- )?${name}:[ \\t]*(.*)$`, 'gmi'))].map(match => match[1].trim())
const field = (text, name) => fieldValues(text, name)[0] || ''
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
const validAuthority = value => typeof value === 'string' && /^(?:user-message|server-decision):[A-Za-z0-9._:-]{1,200}$/.test(value)

async function repoRoot(candidate = '.') {
  return realpath(git(resolve(candidate), ['rev-parse', '--show-toplevel']))
}

async function readState(repo) { return readFile(join(repo, '.cap', 'STATE.md'), 'utf8').catch(() => '') }

async function safeReadJson(repo, path) {
  const relative = path.slice(`${repo}/`.length).replace(/\\/g, '/')
  let current = repo
  for (const part of relative.split('/').slice(0, -1)) {
    current = join(current, part)
    const info = await lstat(current)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('baseline_adoption_path_invalid')
  }
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('baseline_adoption_path_invalid')
  return readJson(path)
}

async function safeReadText(repo, path) {
  const relative = path.slice(`${repo}/`.length).replace(/\\/g, '/')
  let current = repo
  for (const part of relative.split('/').slice(0, -1)) {
    current = join(current, part)
    const info = await lstat(current)
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('baseline_adoption_path_invalid')
  }
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isFile() || info.size > 1024 * 1024) throw new Error('baseline_adoption_path_invalid')
  return readFile(path, 'utf8')
}

function fullChangedFiles(repo, baseCommit) {
  if (!SHA1.test(baseCommit)) throw new Error('baseline_adoption_base_invalid')
  try { git(repo, ['cat-file', '-e', `${baseCommit}^{commit}`]); git(repo, ['merge-base', '--is-ancestor', baseCommit, 'HEAD']) }
  catch { throw new Error('baseline_adoption_base_not_ancestor') }
  const raw = execFileSync('git', ['-C', repo, 'diff', '--no-renames', '--name-only', '-z', '--diff-filter=ACDMRTUXB', '--ignore-submodules=none', `${baseCommit}...HEAD`], { encoding: 'buffer', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })
  return [...new Set(raw.toString('utf8').split('\0').filter(Boolean))].sort()
}

function pathSetDigest(files) { return sha(files.join('\n') + (files.length ? '\n' : '')) }

function parseReview(text, { sourceCommit, baseCommit, fingerprint, pathDigest }) {
  const body = String(text).replace(/\r\n/g, '\n')
  const required = {
    'review-kind': 'fresh-context-independent',
    'source-commit': sourceCommit,
    'base-commit': baseCommit,
    'context-fingerprint': `${fingerprint.index}:${fingerprint.worktree}:${fingerprint.untracked}`,
    verdict: 'CLEAN',
    independence: 'fresh-context',
    'source-mutated': 'false',
  }
  for (const key of [...Object.keys(required), 'scope', 'path-set-sha256']) if (fieldValues(body, key).length !== 1) throw new Error(`baseline_adoption_review_${key.replaceAll('-', '_')}_duplicate`)
  for (const [key, expected] of Object.entries(required)) if (field(body, key) !== expected) throw new Error(`baseline_adoption_review_${key.replaceAll('-', '_')}_mismatch`)
  if (field(body, 'scope') !== 'full-baseline-diff') throw new Error('baseline_adoption_review_scope_invalid')
  if (field(body, 'path-set-sha256') !== pathDigest) throw new Error('baseline_adoption_review_path_set_mismatch')
  return { pathSetSha256: pathDigest }
}

function scope(repo, taskId, baseline, state, fingerprint) {
  const branch = git(repo, ['branch', '--show-current'])
  const candidateCommit = git(repo, ['rev-parse', 'HEAD'])
  const files = fullChangedFiles(repo, baseline.head)
  if ([fingerprint.index, fingerprint.worktree, fingerprint.untracked].some(value => value !== EMPTY_FINGERPRINT)) throw new Error('baseline_adoption_source_dirty')
  if (!ID.test(field(state, 'session-id') || field(state, 'session_id'))) throw new Error('baseline_adoption_session_missing')
  return {
    taskId,
    sessionId: field(state, 'session-id') || field(state, 'session_id'),
    repo: String(git(repo, ['remote', 'get-url', 'origin'])).trim(),
    branch,
    baseCommit: baseline.head,
    candidateCommit,
    changedFiles: files,
    pathSetSha256: pathSetDigest(files),
    fingerprint: { ...fingerprint },
    historicalOwnership: baseline.ownershipStatus || 'verified',
  }
}

async function baselineRecordRoot(repo) {
  const root = join(repo, '.cap', 'local-state', 'task-baselines', 'adoptions')
  await mkdir(root, { recursive: true, mode: 0o700 })
  const info = await lstat(root)
  if (info.isSymbolicLink() || !info.isDirectory() || (await realpath(root)) !== root) throw new Error('baseline_adoption_path_invalid')
  return root
}

function validateRecord(record, current, reviewText, authority, authorizationText) {
  if (record?.schema !== 1 || record.kind !== 'current-baseline-adoption/v1' || !validDate(record.adoptedAt)
      || record.authority !== authority || !validAuthority(record.authority) || record.historicalOwnership !== 'unknown'
      || record.taskId !== current.taskId || record.sessionId !== current.sessionId || record.repo !== current.repo
      || record.branch !== current.branch || record.baseCommit !== current.baseCommit || record.candidateCommit !== current.candidateCommit
      || JSON.stringify(record.changedFiles) !== JSON.stringify(current.changedFiles) || record.pathSetSha256 !== current.pathSetSha256
      || JSON.stringify(record.fingerprint) !== JSON.stringify(current.fingerprint)
      || record.review?.path !== '.cap/review/independent.md' || record.review?.sha256 !== sha(reviewText)
      || record.authorization?.path !== '.cap/authorization/current-scope-adoption.md' || record.authorization?.sha256 !== sha(authorizationText)) throw new Error('baseline_adoption_invalid')
  const authorizedAuthority = fieldValues(authorizationText, 'authority')
  const authorizedAt = fieldValues(authorizationText, 'adopted-at')
  if (authorizedAuthority.length !== 1 || authorizedAt.length !== 1 || authorizedAuthority[0] !== record.authority || authorizedAt[0] !== record.adoptedAt || !validAuthority(authorizedAuthority[0]) || !validDate(authorizedAt[0])) throw new Error('baseline_adoption_authorization_mismatch')
  return record
}

export async function inspectCurrentScope(repoCandidate = '.', { serverUrl = '', userKey = '', fetchImpl = fetch } = {}) {
  const repo = await repoRoot(repoCandidate)
  const state = await readState(repo)
  const taskId = field(state, 'task-id')
  if (!taskId) return { repo, taskId: '', applicable: false }
  const baseline = (await readTaskBaseline(repo, taskId, { serverUrl, userKey, fetchImpl })).baseline
  if (!baseline) throw new Error('baseline_adoption_baseline_missing')
  const fingerprint = await inspectContextFingerprint(repo)
  const current = scope(repo, taskId, baseline, state, fingerprint)
  if (current.historicalOwnership !== 'unknown') throw new Error('baseline_adoption_requires_unknown_history')
  const path = join(repo, '.cap', 'local-state', 'task-baselines', 'adoptions', `${safeSegment(taskId)}.json`)
  let record = null
  try { record = await safeReadJson(repo, path) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  const reviewPath = join(repo, '.cap', 'review', 'independent.md')
  const reviewText = await safeReadText(repo, reviewPath).catch(() => '')
  const authorizationPath = join(repo, '.cap', 'authorization', 'current-scope-adoption.md')
  const authorizationText = await safeReadText(repo, authorizationPath).catch(() => '')
  if (!record) return { repo, taskId, applicable: true, adopted: false, current, path, reviewPath, reviewText }
  validateRecord(record, current, reviewText, record.authority, authorizationText)
  parseReview(reviewText, { sourceCommit: current.candidateCommit, baseCommit: current.baseCommit, fingerprint, pathDigest: current.pathSetSha256 })
  return { repo, taskId, applicable: true, adopted: true, current, path, record, reviewPath }
}

export async function adoptCurrentScope(repoCandidate = '.', { authority = '', serverUrl = '', userKey = '', fetchImpl = fetch } = {}) {
  if (!validAuthority(authority)) throw new Error('baseline_adoption_authority_invalid')
  const inspected = await inspectCurrentScope(repoCandidate, { serverUrl, userKey, fetchImpl })
  if (!inspected.applicable) throw new Error('baseline_adoption_task_missing')
  const { current, repo, path, reviewText } = inspected
  if (await readFile(path, 'utf8').then(() => true).catch(error => error?.code !== 'ENOENT' ? Promise.reject(error) : false)) throw new Error('baseline_adoption_already_exists')
  parseReview(reviewText, { sourceCommit: current.candidateCommit, baseCommit: current.baseCommit, fingerprint: current.fingerprint, pathDigest: current.pathSetSha256 })
  const authorizationText = await safeReadText(repo, join(repo, '.cap', 'authorization', 'current-scope-adoption.md')).catch(() => '')
  const authorities = fieldValues(authorizationText, 'authority'), adoptionTimes = fieldValues(authorizationText, 'adopted-at')
  if (authorities.length !== 1 || adoptionTimes.length !== 1 || authorities[0] !== authority || !validDate(adoptionTimes[0])) throw new Error('baseline_adoption_authorization_mismatch')
  const record = {
    schema: 1, kind: 'current-baseline-adoption/v1', taskId: current.taskId, sessionId: current.sessionId,
    repo: current.repo, branch: current.branch, baseCommit: current.baseCommit, candidateCommit: current.candidateCommit,
    changedFiles: current.changedFiles, pathSetSha256: current.pathSetSha256, fingerprint: current.fingerprint,
    historicalOwnership: 'unknown', authority, adoptedAt: adoptionTimes[0],
    review: { path: '.cap/review/independent.md', sha256: sha(reviewText) },
    authorization: { path: '.cap/authorization/current-scope-adoption.md', sha256: sha(authorizationText) },
  }
  const root = await baselineRecordRoot(repo)
  const temporary = `${path}.${process.pid}.tmp`
  await writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  try { await link(temporary, path) } catch (error) { if (error?.code === 'EEXIST') throw new Error('baseline_adoption_already_exists'); throw error } finally { await rm(temporary, { force: true }) }
  return { path, record, root }
}

export async function checkCurrentScope(repoCandidate = '.', options = {}) {
  const inspected = await inspectCurrentScope(repoCandidate, options)
  return { ok: inspected.applicable && inspected.adopted, ...(inspected.current ? { taskId: inspected.taskId, current: inspected.current } : {}), reason: inspected.applicable ? (inspected.adopted ? '' : 'baseline_adoption_missing') : 'not_applicable' }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [command = 'check', repo = '.', authority = ''] = process.argv.slice(2)
  const result = command === 'prepare-scope' ? await inspectCurrentScope(repo)
    : command === 'adopt-current' ? await adoptCurrentScope(repo, { authority })
      : await checkCurrentScope(repo)
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  if (command === 'check' && !result.ok) process.exitCode = 2
}
