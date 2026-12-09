import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  ACTIVE_BINDING_SCHEMA,
  DEFAULT_RECON_CAPABILITY_ID,
  DEFAULT_RECON_CAPABILITY_TYPE,
  DEFAULT_RECON_TARGET,
  activeBindingPath,
  loadActiveCapability,
} from '../runtime/rollout/active-capability-loader.mjs'
import { runLocalAction } from '../runtime/execution/local-flow.mjs'

const sha256 = value => createHash('sha256').update(value).digest('hex')
const stable = value => Array.isArray(value)
  ? value.map(stable)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
    : value
const canonicalDigest = value => `sha256:${sha256(JSON.stringify(stable(value)))}`

async function writeSignedBinding(evolutionDataDir, { version, status = 'active', tenantId = 'tenant-m3', policy, approvalRef = 'approval://cap/1' }) {
  const artifactRel = `artifacts/policies/${version}.json`
  const artifactAbs = join(evolutionDataDir, artifactRel)
  await mkdir(dirname(artifactAbs), { recursive: true })
  const artifactText = `${JSON.stringify(policy, null, 2)}\n`
  await writeFile(artifactAbs, artifactText, 'utf8')
  const artifactDigest = `sha256:${sha256(artifactText)}`
  const core = {
    schema_version: ACTIVE_BINDING_SCHEMA,
    status,
    capability_type: DEFAULT_RECON_CAPABILITY_TYPE,
    capability_id: DEFAULT_RECON_CAPABILITY_ID,
    version,
    target: DEFAULT_RECON_TARGET,
    scope: { tenant_id: tenantId, ownership_scope: 'domain', domain_id: 'quota' },
    artifact_path: artifactRel,
    artifact_digest: artifactDigest,
    manifest_digest: `sha256:${'a'.repeat(64)}`,
    proposal_id: 'evo_test_1',
    evaluation_id: 'eval_test_1',
    approved_by: 'release-approver',
    approval_ref: approvalRef,
    approved_at: '2026-12-09T05:00:00.000Z',
    previous_version: status === 'rolled_back' ? '1.1.0' : '1.0.0',
    reason: 'test',
    activated_at: '2026-12-09T05:00:05.000Z',
  }
  const binding = { ...core, binding_digest: canonicalDigest(core) }
  const bPath = activeBindingPath({ evolutionDataDir })
  await mkdir(dirname(bPath), { recursive: true })
  await writeFile(bPath, `${JSON.stringify(binding, null, 2)}\n`, 'utf8')
  return { bindingPath: bPath, artifactAbs, artifactDigest, binding }
}

test('active-capability-loader loads promoted version, fails closed on tamper/wrong-tenant, and restores baseline after rollback', async () => {
  const evoDir = await mkdtemp(join(tmpdir(), 'skills-m3-evo-'))
  const baselinePolicy = { version: '1.0.0', follow_imports: false }
  const promotedPolicy = { version: '1.1.0', follow_imports: true }
  try {
    // 1. No binding -> falls back to baseline
    const initial = await loadActiveCapability({
      evolutionDataDir: evoDir,
      tenantId: 'tenant-m3',
      baselineVersion: '1.0.0',
      baselinePolicy,
    })
    assert.equal(initial.active, false)
    assert.equal(initial.source, 'baseline')
    assert.equal(initial.receipt.version, '1.0.0')

    // 2. Promoted 1.1.0 binding loads promoted policy & receipt
    const promoted = await writeSignedBinding(evoDir, { version: '1.1.0', policy: promotedPolicy })
    const loaded = await loadActiveCapability({
      evolutionDataDir: evoDir,
      tenantId: 'tenant-m3',
      baselineVersion: '1.0.0',
      baselinePolicy,
    })
    assert.equal(loaded.active, true)
    assert.equal(loaded.source, 'evolution_promoted')
    assert.equal(loaded.version, '1.1.0')
    assert.equal(loaded.policy.follow_imports, true)
    assert.equal(loaded.receipt.artifact_digest, promoted.artifactDigest)
    assert.equal(loaded.receipt.approval_ref, 'approval://cap/1')

    // 3. Wrong tenant fails closed to baseline
    const wrongTenant = await loadActiveCapability({
      evolutionDataDir: evoDir,
      tenantId: 'tenant-other',
      baselineVersion: '1.0.0',
      baselinePolicy,
    })
    assert.equal(wrongTenant.active, false)
    assert.equal(wrongTenant.fallbackReason, 'binding_tenant_mismatch')

    // 4. Tampered artifact bytes fail closed to baseline
    await writeFile(promoted.artifactAbs, JSON.stringify({ version: '1.1.0', follow_imports: 'tampered' }), 'utf8')
    const tampered = await loadActiveCapability({
      evolutionDataDir: evoDir,
      tenantId: 'tenant-m3',
      baselineVersion: '1.0.0',
      baselinePolicy,
    })
    assert.equal(tampered.active, false)
    assert.equal(tampered.fallbackReason, 'artifact_digest_mismatch')

    // 5. Rolled-back binding restores 1.0.0 cleanly
    await writeSignedBinding(evoDir, {
      version: '1.0.0',
      status: 'rolled_back',
      policy: baselinePolicy,
      approvalRef: 'approval://rollback/1',
    })
    const rolled = await loadActiveCapability({
      evolutionDataDir: evoDir,
      tenantId: 'tenant-m3',
      baselineVersion: '1.0.0',
      baselinePolicy,
    })
    assert.equal(rolled.active, true)
    assert.equal(rolled.source, 'evolution_rolled_back')
    assert.equal(rolled.version, '1.0.0')
    assert.equal(rolled.policy.follow_imports, false)
  } finally {
    await rm(evoDir, { recursive: true, force: true })
  }
})

test('runLocalAction records loaded_capability receipt in .cap/trajectory/events.jsonl', async () => {
  const repo = await mkdtemp(join(tmpdir(), 'skills-m3-exec-'))
  try {
    execFileSync('git', ['init', '-q'], { cwd: repo })
    execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: repo })
    execFileSync('git', ['config', 'user.name', 'test'], { cwd: repo })
    await mkdir(join(repo, '.cap'), { recursive: true })
    await writeFile(join(repo, '.cap', 'STATE.md'), 'stage: implement\nstatus: in-progress\ntask-id: task-m3-receipt\n')
    await writeFile(join(repo, 'README.md'), 'fixture\n')
    execFileSync('git', ['add', '.'], { cwd: repo })
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: repo })

    const result = await runLocalAction(repo, {
      environment: {},
      action: 'build',
      command: [process.execPath, '-e', 'process.stdout.write("ok")'],
      trajectory: {
        scope: { tenantId: 'tenant-m3', repositoryId: 'repo_vcc_quota' },
        loadedCapability: {
          capability_type: DEFAULT_RECON_CAPABILITY_TYPE,
          capability_id: DEFAULT_RECON_CAPABILITY_ID,
          version: '1.1.0',
          source: 'evolution_promoted',
          artifact_digest: `sha256:${'b'.repeat(64)}`,
          approval_ref: 'approval://cap/m3',
        },
      },
    })
    assert.equal(result.gate.gate, 'PASS')
    const events = (await readFile(join(repo, '.cap', 'trajectory', 'events.jsonl'), 'utf8'))
      .trim().split('\n').map(JSON.parse)
    assert.equal(events.length, 2)
    assert.equal(events[0].payload.loaded_capability.version, '1.1.0')
    assert.equal(events[1].payload.loaded_capability.source, 'evolution_promoted')
    assert.equal(events[1].payload.loaded_capability.approval_ref, 'approval://cap/m3')
  } finally {
    await rm(repo, { recursive: true, force: true })
  }
})
