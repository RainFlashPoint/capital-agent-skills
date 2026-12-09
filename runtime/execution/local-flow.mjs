import { lstat, mkdir, rm, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { digest, canonical } from '../ontology/schema.mjs'
import { inspectContextFingerprint } from '../../scripts/cap-context-fingerprint.mjs'
import { inspectSessionRoot } from '../../scripts/cap-session-root.mjs'
import { fail, field, stageName, resolveExecutionStage, git, repoRoot, safePath, jsonFile, textFile, atomicJson, executionContract, GUARD_CONSTRAINTS, verifyRecordedGuard, versions, commandFor, argvCheck, timeoutCheck, observeCommand } from './local-support.mjs'
import { completeTestRun, inspectTestState, reconcileTerminalTestRun, reserveTestRun, testExecutionGate } from './test-state.mjs'
import { appendSignalEvent, appendTrajectoryEvent } from '../trajectory/event-producer.mjs'
export { executionContract } from './local-support.mjs'

async function emitTrajectory(repo, initial, envelope, trajectory, eventType, eventCategory, payload, evidenceRefs = [], { nativeSuffix = '', signal = false } = {}) {
 if (!trajectory) return null
 const enrichedPayload = trajectory.loadedCapability
  ? { ...payload, loaded_capability: trajectory.loadedCapability }
  : payload
 const input = {
  eventType,
  eventCategory,
  identity: { ...initial.identity, sessionId: initial.identity.session },
  source: { nativeEventId: nativeSuffix ? `${envelope.id}:${nativeSuffix}` : envelope.id, adapter: 'skills-execution' },
  scope: trajectory.scope,
  correlation: { taskId: initial.identity.task, sessionId: initial.identity.session, traceId: trajectory.traceId || envelope.id },
  actor: trajectory.actor || { type: 'agent', id: 'capital-agent-skills' },
  payload: enrichedPayload,
  evidenceRefs,
 }
 return signal ? appendSignalEvent(repo, input) : appendTrajectoryEvent(repo, input)
}

const hashPattern=/^[a-f0-9]{64}$/
const idPattern=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/
const same=(a,b)=>canonical(a)===canonical(b)
const validDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString()===value
const diagnosticLimit=16*1024
function redactDiagnostic(value='') {
 let redacted=String(value)
 redacted=redacted.replace(/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/gi,'[REDACTED PRIVATE KEY]')
 redacted=redacted.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^@\s/]+)@/gi,'$1[REDACTED]@')
 const key=String.raw`(?:(?:[a-z0-9]+[_-])*(?:authorization|cookie|password|passwd|token|secret|key(?:[_-]?id)?|credential(?:s)?|session(?:[_-]?id)?|database[_-]?url|db[_-]?url|connection[_-]?string)|accessToken|refreshToken|clientSecret|apiKey|privateKey|userKey|sessionToken|sessionId|databaseUrl|connectionString|secretAccessKey|accessKeyId)`
 redacted=redacted.replace(new RegExp(`(["'])(${key})\\1\\s*:\\s*(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^,}\\n]*)`,'gi'),(_,quote,name)=>`${quote}${name}${quote}: "[REDACTED]"`)
 redacted=redacted.replace(new RegExp(`([?&]${key}=)[^&#\\s]*`,'gi'),'$1[REDACTED]')
 redacted=redacted.replace(new RegExp(`(^|[^a-z0-9_-])(${key})\\s*[:=]\\s*(?:"[^"\\n]*"|'[^'\\n]*'|[^\\n]*)`,'gim'),(_,prefix,name)=>`${prefix}${name}=[REDACTED]`)
 redacted=redacted.replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,match=>`${match.split(/\s/,1)[0]} [REDACTED]`)
 redacted=redacted.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,'[REDACTED]')
 redacted=redacted.replace(/\b(?:sk|ak)-[A-Za-z0-9_-]{12,}\b|\b(?:ghp_|github_pat_|glpat-|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g,'[REDACTED]')
 return redacted
}
function diagnosticText(value='') {
 const redacted=redactDiagnostic(value)
 if(redacted.length<=diagnosticLimit)return redacted
 const marker='\n… [truncated; showing head and tail] …\n',budget=diagnosticLimit-marker.length,head=Math.ceil(budget/2)
 return `${redacted.slice(0,head)}${marker}${redacted.slice(-(budget-head))}`
}
function executionDiagnostic(stdout='',stderr='') {
 return {schemaVersion:1,status:'',stdout:diagnosticText(stdout),stderr:diagnosticText(stderr),truncated:String(stdout).length>diagnosticLimit||String(stderr).length>diagnosticLimit}
}
export function compactExecutionResult(run={}) {
 const gate=run.gate||{},receipt=run.receipt||{},fallback=gate.passed!==true||gate.gate!=='PASS'||receipt.status!=='passed'||receipt.exitCode!==0||Boolean(receipt.signal)
 const projected={schemaVersion:1,outputMode:fallback?'full-fallback':'compact',trust:'local-observed',stage:gate.stage||run.envelope?.stage||'',action:gate.action||run.envelope?.action||'',gate,execution:{envelopeId:receipt.envelopeId||run.envelope?.id||'',status:receipt.status||'',exitCode:receipt.exitCode??null,signal:receipt.signal??null},output:{stdout:{bytes:Buffer.byteLength(String(run.stdout||'')),sha256:receipt.stdoutHash||digest(String(run.stdout||''))},stderr:{bytes:Buffer.byteLength(String(run.stderr||'')),sha256:receipt.stderrHash||digest(String(run.stderr||''))}},artifactDir:run.artifactDir||''}
 if(fallback){const diagnostic=executionDiagnostic(run.stdout,run.stderr);projected.diagnostic={...diagnostic,status:receipt.status||diagnostic.status||''}}
 return projected
}
// Stable, model-facing recovery contract.  These are recommendations for the
// local workflow, not permissions or an execution policy.  A model can carry
// them out without asking the user to memorise cap-execute flags.
export function executionNextActions(reason='', { stage='', action='', testPhase='' } = {}) {
 const code=String(reason||'').split(':')[0]
 if(code==='verified_local_evidence') return []
 const context={stage,action}
 const make=(kind,label,extra={})=>({kind,label,reason:String(reason||''),requiresUser:false,...context,...extra})
 if(code==='execution_guard_missing')return [make('run_contract_guard','补齐契约守卫并重新执行'),make('rerun_with_new_action_id','守卫通过后重跑')]
 if(code==='execution_guard_failed')return [make('fix_contract_guard_findings','按守卫输出修复未接线契约或 opt-in 判定'),make('rerun_with_new_action_id','修复后重跑')]
 if(code==='execution_missing'||code==='execution_command_missing'||code==='execution_command_disabled') return [make('configure_execution_command',code==='execution_command_disabled'?'PROFILE 明确声明当前阶段没有执行套件':'发现或补齐本地执行命令')]
 if(code==='command_failed'||code==='timed_out'||code==='output_limit'||code==='spawn_failed') return [make('diagnose_command_failure','检查失败输出并修复实现或测试命令'),make('rerun_with_new_action_id','修复后重新执行', {requiresSourceChange:false})]
 if(code==='source_changed_during_execution'||code==='execution_source_changed') return stage==='test'
  ? [make('refresh_test_impact','按新源码快照重新登记影响分析')]
  : [make('inspect_source_changes','检查执行期间发生的源码变化'),make('rerun_with_new_action_id','确认代码稳定后重新执行')]
 if(code==='execution_pending_or_interrupted'||code==='execution_in_progress_or_interrupted') return [make('recover_interrupted_execution','恢复或清理中断的本地执行'),make('rerun_with_new_action_id','恢复后重新执行')]
 if(code==='execution_version_changed') return [make('upgrade_local_skills','升级本地 Skills 后重新检查'),make('rerun_with_new_action_id','使用新版本重新执行')]
 if(code==='execution_identity_changed'||code==='execution_contract_mismatch') return [make('rebind_current_task','按当前 Task、分支和阶段重新生成执行证据'),make('rerun_with_new_action_id','绑定完成后重新执行')]
 if(code==='execution_index_invalid'||code==='execution_request_invalid'||code==='execution_bundle_invalid'||code==='execution_artifact_invalid') return [make('repair_execution_evidence','修复损坏或不完整的本地执行证据'),make('rerun_with_new_action_id','修复后重新执行')]
 if(code==='test_impact_missing'||code==='test_impact_changed_files_mismatch'||code==='test_source_changed'||code==='test_identity_changed') return [make('refresh_test_impact','重新登记当前源码快照的影响分析')]
 if(code==='test_impact_ready') return [make('run_targeted_tests','执行影响分析中登记的定向测试')]
 if(code==='test_targeted_passed') return [make('freeze_test_candidate','冻结已通过定向测试的候选快照')]
 if(code==='test_candidate_frozen') return [make('run_full_test_once','对冻结候选执行唯一一次最终全量测试')]
 if(code==='test_environment_retry_available') return [make('authorize_environment_retry','确认环境故障分类并授权同一候选的一次恢复重试', {requiresSourceChange:false})]
 if(code==='test_environment_retry_ready') return [make('run_environment_retry','修复外部环境后以原命令完成唯一一次恢复重试', {requiresSourceChange:false})]
 if(code==='test_full_failed'||code==='test_full_already_attempted') return [make('change_source_then_refresh_test_impact','修复源码形成新快照后重新登记影响分析', {requiresSourceChange:true})]
 if(code==='test_full_command_overlaps_targeted') return [make('refresh_test_impact','将最终全量命令从定向命令集合中移除后重新登记影响分析')]
 if(code==='test_targeted_evidence_invalid') return ['targeted_passed','candidate_frozen','full_passed','full_failed'].includes(testPhase)
  ? [make('change_source_then_refresh_test_impact','修改源码形成新快照后重新登记影响分析', {requiresSourceChange:true})]
  : [make('refresh_test_impact','重新登记影响分析并重跑定向测试')]
 if(code==='test_full_evidence_invalid'||code==='test_full_evidence_mismatch') return [make('change_source_then_refresh_test_impact','修改源码形成新快照后重新登记影响分析', {requiresSourceChange:true})]
 if(code==='test_full_attempt_incomplete') return [make('recover_interrupted_execution','检查并清理中断的全量执行'),make('change_source_then_refresh_test_impact','修改源码形成新快照后重新登记影响分析', {requiresSourceChange:true})]
 return reason? [make('inspect_local_execution','检查本地执行状态')]:[]
}
async function missingTestEvidence(repo,pointer,{stage,action,artifactDir}) {
 const state=await inspectTestState(repo).catch(()=>null)
 if(!state)return null
 let reason=''
 if(Object.values(state.targetedResults||{}).some(result=>result?.actionId===pointer.id))reason='test_targeted_evidence_invalid'
 else if(state.environmentRetry?.attempt?.actionId===pointer.id)reason=state.environmentRetry.attempt.status==='running'?'test_full_attempt_incomplete':'test_full_evidence_invalid'
 else if(state.fullAttempt?.actionId===pointer.id)reason=state.fullAttempt.status==='running'?'test_full_attempt_incomplete':'test_full_evidence_invalid'
 if(!reason)return null
 const recoveryContext={stage,action,testPhase:state.phase||''}
 const nextActions=executionNextActions(reason,recoveryContext)
 return {required:true,stage,action,passed:false,reason,artifactDir,nextActions,remediation:'当前测试证据已丢失；冻结或终态快照必须修改源码后重新登记影响分析'}
}
async function facts(path,options={}) {
 const repo=await repoRoot(path)
 if(options.checkSession){const session=await inspectSessionRoot({repoRoot:repo,environment:options.environment??process.env,capture:false});if(session.blocked)fail(session.code)}
 const state=await textFile(repo,'.cap/STATE.md')
 const task=field(state,'task-id'),session=field(state,'session-id')||null,branch=git(repo,['branch','--show-current']),commit=git(repo,['rev-parse','HEAD'])
 if(!task||!branch||!commit)fail('execution_local_task_identity_missing')
 if(field(state,'branch')&&field(state,'branch')!==branch)fail('execution_state_branch_mismatch')
 if(field(state,'worktree')&&await realpath(resolve(field(state,'worktree'))).catch(()=>null)!==repo)fail('execution_state_root_mismatch')
 const config=await textFile(repo,'.cap/execution-config.json').catch(e=>{if(e.code==='ENOENT')return '';throw e})
 return {state,identity:{repo,task,session,branch,commit},snapshot:{...await inspectContextFingerprint(repo),configuration:digest(config)},stage:stageName(field(state,'stage'))}
}
function makeEnvelope(f,options,stage,contract,command,extra={}) {
 const id=options.id||`action-${randomUUID()}`;if(!idPattern.test(id))fail('execution_id_invalid')
 const testScope=stage==='test'?options.testScope:undefined
 return {schemaVersion:2,trust:'local-observed',id,...f.identity,stage,action:contract.action,constraints:contract.constraints,commandHash:digest(command),...(testScope?{testScope}:{}),versions,snapshot:f.snapshot,startedAt:new Date().toISOString(),...extra}
}
export async function buildLocalEnvelope(repoPath='.',options={}) {
 const f=await facts(repoPath,{...options,checkSession:true})
 const stage=resolveExecutionStage(options,f.stage),contract=executionContract(stage)
 if(f.stage==='test'&&stage!=='test')fail('execution_test_stage_override_forbidden')
 if(!contract.action)fail('execution_stage_uses_artifacts')
 if(options.action&&options.action!==contract.action)fail('execution_action_stage_mismatch')
 if(options.constraints&&!same(options.constraints,contract.constraints))fail('execution_constraints_not_supported')
 const command=await commandFor(f.identity.repo,stage,options.command,contract.action)
 if(!command.argv.length)fail(command.disabled?'execution_command_disabled: PROFILE declares no runner for this stage':'execution_command_missing: configure .cap/execution-config.json or pass argv after --')
 return makeEnvelope(f,options,stage,contract,command.argv,command.guard?{guardPolicyHash:digest(command.guard)}:{})
}
function gateFor(envelope,receipt) {
 const blockers=[]
 if(receipt.status!=='passed'||receipt.exitCode!==0||receipt.signal)blockers.push(receipt.status==='failed'?'command_failed':receipt.status)
 if(!same(envelope.snapshot,receipt.afterSnapshot))blockers.push('source_changed_during_execution')
 const reason=blockers[0]||'verified_local_evidence'
 return {schemaVersion:2,trust:'local-observed',gate:blockers.length?'BLOCKED':'PASS',passed:!blockers.length,stage:envelope.stage,action:envelope.action,envelopeId:envelope.id,blockers,nextActions:executionNextActions(reason,{stage:envelope.stage,action:envelope.action}),remediation:blockers.length?'检查 nextActions 后修复并用新的 action ID 重跑':'证据与当前源码快照一致'}
}
function verifyBundle(bundle,request,expected) {
 if(bundle.schemaVersion!==2||!same(bundle.envelope,request)||bundle.envelopeHash!==digest(request)||bundle.receiptHash!==digest(bundle.receipt))fail('execution_bundle_invalid')
 const e=bundle.envelope,r=bundle.receipt
 if(e.schemaVersion!==2||e.trust!=='local-observed'||r.authority!=='local-observed'||r.schemaVersion!==2||r.envelopeHash!==digest(e)||r.envelopeId!==e.id)fail('execution_bundle_invalid')
 if(!same(e.versions,versions))fail('execution_version_changed')
 for(const k of ['repo','task','session','branch','commit'])if(e[k]!==expected.identity[k]||r[k]!==e[k])fail('execution_identity_changed')
 const contract=executionContract(e.stage)
 if(e.stage!==expected.stage||e.action!==contract.action||!same(e.constraints,contract.constraints))fail('execution_contract_mismatch')
 if(!same(e.snapshot,expected.snapshot))fail('execution_source_changed')
 if(!validDate(e.startedAt)||!validDate(r.finishedAt)||r.finishedAt<e.startedAt||r.finishedAt>new Date().toISOString())fail('execution_time_invalid')
 if(!['passed','failed','timed_out','output_limit','spawn_failed'].includes(r.status)||!(r.exitCode===null||Number.isSafeInteger(r.exitCode))||!(r.signal===null||typeof r.signal==='string'&&r.signal.length>0)||!hashPattern.test(r.stdoutHash)||!hashPattern.test(r.stderrHash)||!hashPattern.test(e.commandHash))fail('execution_result_invalid')
 return gateFor(e,r)
}
function verifyCanonicalEvidence(evidence,pointer,expected) {
 if(evidence.schemaVersion!==3)fail('execution_artifact_invalid')
 if(evidence.status==='pending')fail('execution_pending_or_interrupted')
 if(evidence.status!=='terminal'||evidence.envelopeHash!==digest(evidence.envelope)||pointer.requestHash!==evidence.envelopeHash)fail('execution_artifact_invalid')
 if(evidence.receiptHash!==digest(evidence.receipt)||evidence.diagnosticHash!==digest(evidence.diagnostic))fail('execution_artifact_invalid')
 if(evidence.envelope?.id!==pointer.id)fail('execution_request_invalid')
 const bundle={schemaVersion:2,envelope:evidence.envelope,receipt:evidence.receipt,envelopeHash:evidence.envelopeHash,receiptHash:evidence.receiptHash}
 return verifyBundle(bundle,evidence.envelope,expected)
}
async function executeEnvelope(envelope,initial,repo,argv,{env,timeoutMs}) {
 const artifactDir=join(repo,'.cap/execution',envelope.id)
 try{await mkdir(artifactDir)}catch(e){if(e.code==='EEXIST')fail('execution_id_used');throw e}
  await atomicJson(join(artifactDir,'gate.json'),{schemaVersion:3,status:'pending',envelope,envelopeHash:digest(envelope)},{exclusive:true})
  // The command runs with ordinary host permissions. This is observation, not authorization or an OS sandbox.
  const result=await observeCommand(argv,{cwd:repo,env,timeoutMs})
  let after
  try{after=await facts(repo)}catch{after={snapshot:null,identity:null}}
  const identityChanged=!same(initial.identity,after.identity)
  const receipt={schemaVersion:2,authority:'local-observed',...initial.identity,envelopeId:envelope.id,envelopeHash:digest(envelope),finishedAt:new Date().toISOString(),exitCode:result.exitCode,signal:result.signal,status:result.status,stdoutHash:digest(result.stdout),stderrHash:digest(result.stderr),afterSnapshot:identityChanged?null:after.snapshot,runtime:{node:process.version,platform:process.platform,arch:process.arch}}
  const gate=gateFor(envelope,receipt)
  const diagnostic={...executionDiagnostic(result.stdout,result.stderr),status:result.status}
  const evidence={schemaVersion:3,status:'terminal',envelope,receipt,diagnostic,envelopeHash:digest(envelope),receiptHash:digest(receipt),diagnosticHash:digest(diagnostic),gate}
  // The embedded gate is only a human-facing derivative; readers recompute it from the hashed evidence.
  await atomicJson(join(artifactDir,'gate.json'),evidence)
 return {envelope,receipt,gate,artifactDir,stdout:result.stdout,stderr:result.stderr,diagnostic}
}
function combineGuard(main,guard) {
 if(!guard)return main
 const passed=main.passed&&guard.passed
 const sourceDrift=main.blockers.includes('source_changed_during_execution')
 const reason=sourceDrift?main.blockers[0]:!guard.passed?'execution_guard_failed':main.blockers[0]||'verified_local_evidence'
 return {...main,gate:passed?'PASS':'BLOCKED',passed,guard,blockers:[...new Set([...main.blockers,...(!guard.passed?['execution_guard_failed']:[]),...(guard.blockers||[]).map(value=>`guard:${value}`)])],nextActions:executionNextActions(reason,{stage:main.stage,action:main.action}),remediation:passed?main.remediation:sourceDrift?main.remediation:!guard.passed?'按守卫输出修复并重跑':main.remediation}
}
export async function runLocalAction(repoPath='.',options={}) {
 const initial=await facts(repoPath,{...options,checkSession:true}),repo=initial.identity.repo
 const stage=resolveExecutionStage(options,initial.stage),contract=executionContract(stage)
 if(initial.stage==='test'&&stage!=='test')fail('execution_test_stage_override_forbidden')
 if(!contract.action)fail('execution_stage_uses_artifacts')
 if(options.action&&options.action!==contract.action)fail('execution_action_stage_mismatch')
 if(options.constraints&&!same(options.constraints,contract.constraints))fail('execution_constraints_not_supported')
 const selected=await commandFor(repo,stage,options.command,contract.action)
 if(!selected.argv.length)fail(selected.disabled?'execution_command_disabled: PROFILE declares no runner for this stage':'execution_command_missing: configure .cap/execution-config.json or pass argv after --')
 argvCheck(selected.argv);const timeoutMs=timeoutCheck(options.timeoutMs??120000),env=options.env??process.env
 const mainOptions={...options,id:options.id||`action-${randomUUID()}`}
 const guardEnvelope=selected.guard&&!selected.guard.disabled
  ?makeEnvelope(initial,{...options,id:`guard-${randomUUID()}`,testScope:undefined},stage,contract,selected.guard.argv,{kind:'guard',guardSource:selected.guard.source,guardOf:mainOptions.id})
  :null
 const guardBinding=selected.guard?.disabled
  ?{disabled:true,source:selected.guard.source,reason:selected.guard.reason,policyHash:digest(selected.guard)}
  :guardEnvelope?{id:guardEnvelope.id,requestHash:digest(guardEnvelope),source:selected.guard.source}:null
 const envelope=makeEnvelope(initial,mainOptions,stage,contract,selected.argv,selected.guard?{guardPolicyHash:digest(selected.guard),guard:guardBinding}:{})
 if(options.trajectory) await emitTrajectory(repo,initial,envelope,options.trajectory,'execution.started',stage==='test'?'test':'tool',{stage,action:contract.action,testScope:options.testScope||null},[{kind:'execution_request',uri:`file:.cap/execution/latest-${stage}.json`,authority:'source_asserted'}])
 await safePath(repo,'.cap/execution',{create:true})
 const lock=join(repo,'.cap/execution/.lock')
 try{await mkdir(lock)}catch(e){if(e.code==='EEXIST')fail('execution_in_progress_or_interrupted');throw e}
 try {
  await atomicJson(join(lock,'owner.json'),{schemaVersion:2,pid:process.pid,id:envelope.id,startedAt:envelope.startedAt},{exclusive:true})
  if(await lstat(join(repo,'.cap/execution',envelope.id)).catch(error=>{if(error.code==='ENOENT')return null;throw error}))fail('execution_id_used')
  const testReservation=stage==='test'?await reserveTestRun(repo,{scope:options.testScope,command:selected.argv,actionId:envelope.id}):null
  const pointer={schemaVersion:2,id:envelope.id,requestHash:digest(envelope),guard:null}
  await atomicJson(join(repo,`.cap/execution/latest-${stage}.json`),pointer)
  let guardRun=null,guardSummary=null
  if(selected.guard?.disabled) {
   pointer.guard=guardBinding
   guardSummary={...pointer.guard,passed:true}
  }else if(selected.guard) {
   argvCheck(selected.guard.argv)
   pointer.guard={...guardBinding,gate:'PENDING'}
   await atomicJson(join(repo,`.cap/execution/latest-${stage}.json`),pointer)
   guardRun=await executeEnvelope(guardEnvelope,initial,repo,selected.guard.argv,{env,timeoutMs})
   pointer.guard.gate=guardRun.gate.gate
   guardSummary={...pointer.guard,passed:guardRun.gate.passed,blockers:guardRun.gate.blockers,artifactDir:guardRun.artifactDir}
  }
  await atomicJson(join(repo,`.cap/execution/latest-${stage}.json`),pointer)
  const mainRun=await executeEnvelope(envelope,initial,repo,selected.argv,{env,timeoutMs})
  let gate=combineGuard(mainRun.gate,guardSummary)
  if(testReservation) {
   await completeTestRun(repo,{scope:options.testScope,commandHash:testReservation.commandHash,actionId:envelope.id,passed:gate.passed,resultStatus:mainRun.receipt.status,requestHash:digest(envelope),receiptHash:digest(mainRun.receipt)})
   if(options.testScope==='full') {
    const sequence=await testExecutionGate(repo,envelope)
    if(!sequence.passed) {
     const reason=sequence.reason,recoveryContext={stage,action:contract.action,testPhase:sequence.state?.phase||''}
     gate={...gate,gate:'BLOCKED',passed:false,blockers:[...new Set([...gate.blockers,reason])],nextActions:executionNextActions(reason,recoveryContext),remediation:'按 canonical test 状态处理失败；只有确定性环境阻塞可显式授权一次恢复重试'}
    }
   }
  }
  if(options.trajectory) {
   const receiptRef=[{kind:'execution_receipt',uri:`file:${mainRun.artifactDir}/gate.json`,authority:'source_authoritative'}]
   await emitTrajectory(repo,initial,envelope,options.trajectory,gate.passed?'execution.completed':'execution.failed',stage==='test'?'test':'tool',{stage,action:contract.action,status:mainRun.receipt.status,passed:gate.passed,blockers:gate.blockers||[]},receiptRef)
   if(options.trajectory.emitSignals) {
    if(stage==='test') {
     const primaryFailure=gate.blockers?.[0]||mainRun.receipt.status||'test_failure'
     await emitTrajectory(repo,initial,envelope,options.trajectory,'test.completed','test',{stage,action:contract.action,status:gate.passed?'passed':'failed',test_suite:options.testScope||'default',...(gate.passed?{}:{failure_pattern:primaryFailure,reason_code:primaryFailure}),blockers:gate.blockers||[]},receiptRef,{nativeSuffix:'test',signal:true})
    } else if(!gate.passed) {
     const primaryFailure=gate.blockers?.[0]||mainRun.receipt.status||'execution_failed'
     await emitTrajectory(repo,initial,envelope,options.trajectory,'failure.detected','tool',{stage,action:contract.action,failure_code:primaryFailure,reason_code:primaryFailure,failure_pattern:primaryFailure,status:mainRun.receipt.status,blockers:gate.blockers||[]},receiptRef,{nativeSuffix:'failure',signal:true})
    }
   }
  }
  return {...mainRun,gate,guardRun}
 }finally {await rm(lock,{recursive:true,force:true})}
}
async function inspectGuard(repo,pointer,request,expected,contract) {
 if(!contract.constraints.some(value=>GUARD_CONSTRAINTS.includes(value)))return null
 if(!pointer.guard)fail('execution_guard_missing')
 try {
  const verified=await verifyRecordedGuard(repo,request,pointer.guard)
  if(!verified?.passed||(!verified.disabled&&pointer.guard.gate!=='PASS'))fail('execution_guard_failed')
  return verified
 }catch{fail('execution_guard_failed')}
}
export async function inspectLocalExecution(repoPath='.',options={}) {
 let stage='',required=false,action=null
 try {
  const f=await facts(repoPath),repo=f.identity.repo
  stage=stageName(options.stage||f.stage)
  if(stage==='done')return {required:false,stage,action:null,passed:false,reason:'completed_cursor',artifactDir:''}
  const contract=executionContract(stage);action=contract.action
  if(!action)return {required:false,stage,action:null,passed:false,reason:'artifact_stage',artifactDir:''}
  required=field(f.state,'execution-required').toLowerCase()==='true'
  if(await lstat(join(repo,'.cap/execution/.lock')).catch(e=>{if(e.code==='ENOENT')return null;throw e}))fail('execution_in_progress_or_interrupted')
  const pointer=await jsonFile(repo,`.cap/execution/latest-${stage}.json`).catch(e=>{if(e.code==='ENOENT')return null;throw e})
  if(!pointer){const reason='execution_missing';return {required,stage,action,passed:false,reason,artifactDir:'',nextActions:executionNextActions(reason,{stage,action}),remediation:'发现或补齐本地执行命令'} }
  if(pointer.schemaVersion!==2||!idPattern.test(pointer.id)||!hashPattern.test(pointer.requestHash))fail('execution_index_invalid')
  const dir=`.cap/execution/${pointer.id}`,evidence=await jsonFile(repo,`${dir}/gate.json`).catch(async e=>{
   if(e.code!=='ENOENT')throw e
   if(stage==='test')return {missingTestEvidence:await missingTestEvidence(repo,pointer,{stage,action,artifactDir:dir})}
   fail('execution_pending_or_interrupted')
  })
  if(evidence.missingTestEvidence)return evidence.missingTestEvidence
  if(Object.hasOwn(evidence,'missingTestEvidence'))fail('execution_pending_or_interrupted')
  if(evidence.schemaVersion===3) {
   const request=evidence.envelope
   if(request?.task!==f.identity.task||request?.session!==f.identity.session)return {required,stage,action,passed:false,reason:'execution_identity_changed',artifactDir:dir}
   required=true
   if(stage==='test'&&evidence.status==='pending'&&request?.testScope==='full') {
    const sequence=await testExecutionGate(repo,request)
    if(!sequence.passed&&sequence.reason==='test_full_attempt_incomplete') {
     const reason=sequence.reason,nextActions=executionNextActions(reason,{stage,action})
     return {required:true,stage,action,passed:false,reason,artifactDir:dir,nextActions,remediation:'中断的全量尝试已消耗；修改源码形成新快照后重新登记影响分析'}
    }
   }
   if(stage==='test'&&evidence.status==='terminal'&&request?.testScope==='full') await reconcileTerminalTestRun(repo,request.id)
   const mainGate=verifyCanonicalEvidence(evidence,pointer,{...f,stage})
   const guard=await inspectGuard(repo,pointer,request,{...f,stage},contract)
   const gate=combineGuard(mainGate,guard)
   if(stage==='test') {
    const sequence=await testExecutionGate(repo,request)
    const sequenceOwnsRecovery=gate.passed||['test_full_failed','test_full_attempt_incomplete','test_full_already_attempted','test_targeted_evidence_invalid','test_environment_retry_available','test_environment_retry_ready'].includes(sequence.reason)
    if(!sequence.passed&&sequenceOwnsRecovery){const reason=sequence.reason,recoveryContext={stage,action,testPhase:sequence.state?.phase||''};return {required:true,stage,action,passed:false,reason,artifactDir:dir,gate:{...gate,gate:'BLOCKED',passed:false,blockers:[...new Set([...gate.blockers,reason])],nextActions:executionNextActions(reason,recoveryContext),remediation:'按 test 状态机完成影响分析、定向测试、候选冻结和最终全量'},nextActions:executionNextActions(reason,recoveryContext),remediation:'按 test 状态机完成影响分析、定向测试、候选冻结和最终全量'} }
   }
   const reason=gate.blockers[0]||'verified_local_evidence'
   return {required,stage,action,passed:gate.passed,reason,artifactDir:dir,gate,nextActions:gate.nextActions,remediation:gate.remediation}
  }
  const request=await jsonFile(repo,`${dir}/request.json`)
  const guard=await inspectGuard(repo,pointer,request,{...f,stage},contract)
  // Prior tasks never enroll a new task into mandatory execution.
  if(request.task!==f.identity.task||request.session!==f.identity.session)return {required,stage,action,passed:false,reason:'execution_identity_changed',artifactDir:dir}
  required=true
  if(request.id!==pointer.id||digest(request)!==pointer.requestHash)fail('execution_request_invalid')
  const bundle=await jsonFile(repo,`${dir}/bundle.json`).catch(e=>{if(e.code==='ENOENT')fail('execution_pending_or_interrupted');throw e})
  if(bundle.receipt?.diagnosticPath !== 'diagnostic.json' || !hashPattern.test(bundle.receipt?.diagnosticHash || '')) fail('execution_diagnostic_invalid')
  const diagnostic=await jsonFile(repo,`${dir}/diagnostic.json`).catch(()=>null)
  if(!diagnostic || digest(diagnostic)!==bundle.receipt.diagnosticHash) fail('execution_diagnostic_invalid')
  const gate=combineGuard(verifyBundle(bundle,request,{...f,stage}),guard)
  if(stage==='test') {
   const sequence=await testExecutionGate(repo,request)
   const sequenceOwnsRecovery=gate.passed||['test_full_failed','test_full_attempt_incomplete','test_full_already_attempted','test_targeted_evidence_invalid','test_environment_retry_available','test_environment_retry_ready'].includes(sequence.reason)
   if(!sequence.passed&&sequenceOwnsRecovery){const reason=sequence.reason,recoveryContext={stage,action,testPhase:sequence.state?.phase||''};return {required:true,stage,action,passed:false,reason,artifactDir:dir,gate:{...gate,gate:'BLOCKED',passed:false,blockers:[...new Set([...gate.blockers,reason])],nextActions:executionNextActions(reason,recoveryContext),remediation:'按 test 状态机完成影响分析、定向测试、候选冻结和最终全量'},nextActions:executionNextActions(reason,recoveryContext),remediation:'按 test 状态机完成影响分析、定向测试、候选冻结和最终全量'} }
  }
  const reason=gate.blockers[0]||'verified_local_evidence'
  return {required,stage,action,passed:gate.passed,reason,artifactDir:dir,gate,nextActions:gate.nextActions,remediation:gate.remediation}
 }catch(error){const message=String(error.message),reason=error.code==='ENOENT'?'execution_missing':message.startsWith('execution_')||message.startsWith('test_')?message:'execution_artifact_invalid';return {required:true,stage,action,passed:false,reason,artifactDir:'',nextActions:executionNextActions(reason,{stage,action}),remediation:'检查本地执行证据并按 nextActions 修复'}}
}
export async function doctorLocalExecution(repoPath='.') {
 const f=await facts(repoPath),stage=f.stage,contract=stage==='done'?null:executionContract(stage)
 const command=contract?.action?await commandFor(f.identity.repo,stage,null,contract.action):{argv:[],source:'artifact-stage'}
 const gate=await inspectLocalExecution(repoPath)
 const locked=Boolean(await lstat(join(f.identity.repo,'.cap/execution/.lock')).catch(()=>null))
 return {schemaVersion:2,trust:'local-observed',requiresSecret:false,versions,node:process.version,platform:process.platform,stage,command,locked,gate,ready:!locked&&(!contract?.action||command.argv.length>0)}
}
export async function recoverLocalExecution(repoPath='.',options={}) {
 const repo=await repoRoot(repoPath);await safePath(repo,'.cap/execution/.lock')
 const owner=await jsonFile(repo,'.cap/execution/.lock/owner.json')
 if(!Number.isSafeInteger(owner.pid)||owner.pid<1)fail('execution_lock_owner_invalid')
 try{process.kill(owner.pid,0);fail('execution_process_still_running')}catch(e){if(e.code!=='ESRCH')throw e}
 await rm(join(repo,'.cap/execution/.lock'),{recursive:true})
 if(options.trajectory) {
  const initial=await facts(repo).catch(()=>null)
  if(initial) {
   await emitTrajectory(repo,initial,{id:owner.id},options.trajectory,'execution.recovered',initial.stage==='test'?'test':'tool',{reason_code:'stale_lock_recovered',recovered_action_id:owner.id,stage:initial.stage},[{kind:'execution_recovery',uri:'file:.cap/execution/.lock/owner.json',authority:'source_authoritative'}],{nativeSuffix:'recovered',signal:true})
  }
 }
 return {recovered:true,actionId:owner.id,receiptPreserved:true}
}
