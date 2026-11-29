#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath, rename, readdir, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const ID = /^[a-z][a-z0-9._-]{1,127}$/
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const DIGEST = /^sha256:[a-f0-9]{64}$/
const MANIFEST_ID = /^[a-z][a-z0-9._-]{1,127}@[0-9A-Za-z.-]{1,80}$/
const text = (value, max = 3000) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : ''
const sha256 = value => createHash('sha256').update(value).digest('hex')
const stable = value => Array.isArray(value) ? value.map(stable) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value
const canonical = value => JSON.stringify(stable(value))
const safeRelative = value => typeof value === 'string' && value && !isAbsolute(value) && !value.includes('\\') && value.split('/').every(part => part && part !== '.' && part !== '..')
const contained = (root, candidate) => { const rel = relative(root, candidate); return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel) }
const fail = code => { throw new Error(code) }

export function validateSkillVersionManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.schemaVersion !== 1) fail('skill_version_manifest_invalid')
  for (const key of ['manifestId', 'skillId', 'artifactType', 'version', 'sourceCommit', 'artifacts', 'changeSummary', 'evidenceRefs', 'compatibility', 'riskTier', 'createdAt', 'createdBy']) if (!Object.hasOwn(manifest, key)) fail(`skill_version_manifest_missing_${key}`)
  if (!ID.test(manifest.skillId) || !MANIFEST_ID.test(manifest.manifestId) || manifest.manifestId !== `${manifest.skillId}@${manifest.version}`) fail('skill_version_manifest_identity_invalid')
  if (!['skill', 'reference'].includes(manifest.artifactType) || !SEMVER.test(manifest.version) || (manifest.baseVersion !== undefined && !SEMVER.test(manifest.baseVersion))) fail('skill_version_manifest_version_invalid')
  if (!SHA.test(manifest.sourceCommit) || manifest.sourceCommit !== manifest.sourceCommit.toLowerCase()) fail('skill_version_manifest_commit_invalid')
  if (!Array.isArray(manifest.artifacts) || !manifest.artifacts.length || manifest.artifacts.length > 500) fail('skill_version_manifest_artifacts_invalid')
  const paths = new Set()
  for (const artifact of manifest.artifacts) {
    if (!safeRelative(artifact?.path) || paths.has(artifact.path) || !DIGEST.test(artifact?.digest)) fail('skill_version_manifest_artifact_invalid')
    paths.add(artifact.path)
  }
  if (!text(manifest.changeSummary) || !Array.isArray(manifest.evidenceRefs) || !manifest.evidenceRefs.length || manifest.evidenceRefs.some(ref => !text(ref, 500))) fail('skill_version_manifest_evidence_invalid')
  if (!manifest.compatibility || typeof manifest.compatibility !== 'object' || Array.isArray(manifest.compatibility) || !text(manifest.compatibility.contractVersion, 120)) fail('skill_version_manifest_compatibility_invalid')
  if (manifest.compatibility.runtime !== undefined && (!Array.isArray(manifest.compatibility.runtime) || manifest.compatibility.runtime.some(item => !text(item, 200)))) fail('skill_version_manifest_runtime_invalid')
  if (manifest.compatibility.breaking !== undefined && typeof manifest.compatibility.breaking !== 'boolean') fail('skill_version_manifest_breaking_invalid')
  if (!['low', 'medium', 'high', 'critical'].includes(manifest.riskTier)) fail('skill_version_manifest_risk_invalid')
  if (!text(manifest.createdAt, 80) || !Number.isFinite(Date.parse(manifest.createdAt)) || !text(manifest.createdBy, 200)) fail('skill_version_manifest_metadata_invalid')
  return manifest
}

async function safeRoot(root) {
  const resolved = resolve(root)
  await mkdir(resolved, { recursive: true, mode: 0o700 })
  const info = await lstat(resolved)
  if (!info.isDirectory() || info.isSymbolicLink()) fail('skill_version_registry_root_invalid')
  return realpath(resolved)
}

async function lock(path) {
  try { await mkdir(path, { mode: 0o700 }); const owner = await open(join(path, 'owner'), 'wx', 0o600); await owner.writeFile(`${process.pid}\n`); await owner.close(); return () => rm(path, { recursive: true, force: true }) } catch (error) { if (error.code === 'EEXIST') fail('skill_version_registry_lock_busy'); throw error }
}

export class SkillVersionRegistry {
  constructor({ root }) { if (!root) fail('skill_version_registry_root_required'); this.root = resolve(root); this.lockPath = join(this.root, '.registry.lock') }
  pathFor({ skillId, version }) { if (!ID.test(skillId) || !SEMVER.test(version)) fail('skill_version_registry_path_invalid'); return join(this.root, skillId, version, 'manifest.json') }
  async register(manifest) {
    validateSkillVersionManifest(manifest)
    const root = await safeRoot(this.root)
    const canonicalRoot = await realpath(root)
    const path = join(canonicalRoot, manifest.skillId, manifest.version, 'manifest.json')
    if (!contained(canonicalRoot, path)) fail('skill_version_registry_path_escape')
    const release = await lock(join(canonicalRoot, '.registry.lock'))
    try {
      await mkdir(join(canonicalRoot, manifest.skillId, manifest.version), { recursive: true, mode: 0o700 })
      const existing = await lstat(path).catch(() => null)
      const content = `${JSON.stringify(manifest, null, 2)}\n`
      if (existing) {
        if (existing.isSymbolicLink() || !existing.isFile()) fail('skill_version_registry_manifest_invalid')
        const previous = await readFile(path, 'utf8')
        if (previous !== content) fail('skill_version_manifest_immutable_conflict')
        return { created: false, duplicate: true, manifestId: manifest.manifestId, manifestDigest: `sha256:${sha256(content)}` }
      }
      const handle = await open(path, 'wx', 0o600)
      try { await handle.writeFile(content); await handle.sync() } finally { await handle.close() }
      return { created: true, duplicate: false, manifestId: manifest.manifestId, manifestDigest: `sha256:${sha256(content)}` }
    } finally { await release() }
  }
  async get(skillId, version) {
    const root = await safeRoot(this.root)
    const path = join(root, skillId, version, 'manifest.json')
    try {
      const info = await lstat(path)
      if (info.isSymbolicLink() || !info.isFile()) fail('skill_version_registry_manifest_invalid')
      const manifest = JSON.parse(await readFile(path, 'utf8'))
      validateSkillVersionManifest(manifest)
      if (manifest.skillId !== skillId || manifest.version !== version) fail('skill_version_manifest_identity_invalid')
      return manifest
    } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  async list({ skillId, limit = 500 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 2000) fail('skill_version_registry_limit_invalid')
    const root = await safeRoot(this.root)
    const skills = skillId ? [skillId] : (await readdir(root, { withFileTypes: true })).filter(item => item.isDirectory() && !item.isSymbolicLink() && ID.test(item.name)).map(item => item.name).sort()
    const result = []
    for (const id of skills) {
      if (!ID.test(id)) fail('skill_version_registry_skill_invalid')
      const versions = await readdir(join(root, id), { withFileTypes: true })
      for (const item of versions.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && SEMVER.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        if (result.length >= limit) return result
        const manifest = await this.get(id, item.name)
        if (manifest) result.push(manifest)
      }
    }
    return result
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const [root = '', payload = ''] = process.argv.slice(2)
  try { const registry = new SkillVersionRegistry({ root }); process.stdout.write(`${JSON.stringify(await registry.register(JSON.parse(payload)), null, 2)}\n`) } catch (error) { process.stderr.write(`skill-version-registry: ${error.message}\n`); process.exitCode = 1 }
}
