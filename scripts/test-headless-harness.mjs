import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  emitHeadlessEvidence,
  loadHeadlessCapabilities,
  validateIndependentReviewGate,
  verifyHeadlessWorkspace,
} from '../runtime/headless/runner-harness.mjs'

test('verifyHeadlessWorkspace blocks protected branch and accepts feature branch with exact commit/tree', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-headless-wt-'))
  try {
    execFileSync('git', ['init', '-b', 'master'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' })
    writeFileSync(join(dir, 'README.md'), 'hello\n')
    execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })

    const blocked = verifyHeadlessWorkspace({ repoRoot: dir })
    assert.equal(blocked.ok, false)
    assert.equal(blocked.reason, 'protected_branch_blocked')

    execFileSync('git', ['checkout', '-b', 'cap/fix-123'], { cwd: dir, stdio: 'ignore' })
    const ok = verifyHeadlessWorkspace({ repoRoot: dir, expectedBranch: 'cap/fix-123', requireClean: true })
    assert.equal(ok.ok, true)
    assert.match(ok.sourceCommit, /^[0-9a-f]{40}$/)
    assert.match(ok.sourceTree, /^[0-9a-f]{40}$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('validateIndependentReviewGate blocks mutated, stale, or non-independent reviews and passes verified receipts', () => {
  const commit = 'a'.repeat(40)
  const tree = 'b'.repeat(40)
  const base = 'c'.repeat(40)

  const stale = validateIndependentReviewGate({
    report: { independentContext: true, sourceCommit: 'd'.repeat(40), sourceTree: tree, verdict: 'PASS', plainSummary: '修复退款空指针问题' },
    sourceCommit: commit,
    sourceTree: tree,
    baseCommit: base,
  })
  assert.equal(stale.passed, false)
  assert.ok(stale.blockers.includes('source_commit_mismatch'))

  const mutated = validateIndependentReviewGate({
    report: { independentContext: true, sourceCommit: commit, sourceTree: tree, verdict: 'PASS', plainSummary: '修复退款空指针问题' },
    sourceCommit: commit,
    sourceTree: tree,
    workingTreeMutated: true,
  })
  assert.equal(mutated.passed, false)
  assert.ok(mutated.blockers.includes('review_mutated_source_tree'))

  const ok = validateIndependentReviewGate({
    report: {
      independentContext: true,
      reviewerId: 'deepseek-fresh-reviewer',
      sourceCommit: commit,
      sourceTree: tree,
      baseCommit: base,
      verdict: 'PASS',
      plainSummary: '修复 vcc-trade-batch 退款金额为空时的空指针回归缺陷，无越权与数据变更。',
      findings: [{ severity: 'P2', disposition: 'resolved' }],
    },
    sourceCommit: commit,
    sourceTree: tree,
    baseCommit: base,
  })
  assert.equal(ok.passed, true)
  assert.equal(ok.status, 'satisfied')
  assert.match(ok.receipt.receiptSha256, /^sha256:[0-9a-f]{64}$/)
})

test('loadHeadlessCapabilities fails closed to baseline and emitHeadlessEvidence sends structured payload', async () => {
  const caps = await loadHeadlessCapabilities({ evolutionDataDir: '' })
  assert.equal(caps.recon.source, 'baseline')
  assert.equal(caps.receipts.length, 1)

  const posted = []
  const { event, sinkResult } = await emitHeadlessEvidence({
    taskId: 'task_123',
    repositoryId: 'repo_vcc',
    sourceCommit: 'a'.repeat(40),
    loadedCapabilities: caps.receipts,
    summary: 'Headless fix verified',
    env: {
      CAPITAL_AGENT_SERVER_URL: 'http://127.0.0.1:5700',
      CAPITAL_AGENT_USER_KEY: 'test-key',
    },
    fetchImpl: async (url, init) => {
      posted.push({ url, body: JSON.parse(init.body) })
      return { ok: true, status: 200, json: async () => ({ code: 0, ok: true, data: { accepted: 1, rejected: 0 } }) }
    },
  })
  assert.equal(event.source, 'capital-agent-skills-headless')
  assert.equal(sinkResult.sent, true)
  assert.equal(posted.length, 1)
})
