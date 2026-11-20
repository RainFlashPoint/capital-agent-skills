---
name: cap-test
description: >
  研发主线的**验证中枢**:build 之后、review 之前的独立验证阶段。
  根据本轮改动代码动态解析要跑哪些**验证项**——logic(总跑)/ journey(改用户可见面)/ model(改 AI / 模型 / 策略)——
  依次执行各验证项的厚 playbook,汇总写进 `.cap/verify/` 与 STATE。
  与 build 内的单元 TDD 不同:build 的 TDD 是"边写边红绿",verify 是"成体系地证明它真的能用"。
  触发场景:用户说 "/cap 测试"、"验证一下"、"跑 verify"、"测一遍"、"验收"、"e2e"、"跑端到端"、
  "评估这次模型 / 策略改动"、"模型掺水 / 缩水 / 换模疑虑"、"eval"、"现状审计 / health check"、"baseline 健康检查"、"cap-test";
  cap-flow 判定 stage=test 时也路由进来,或某验证项被单独点名(`/cap 测试 --check=journey --scope=full-chain`)。
  本阶段是**调度层**:自己不实测——它解析改动→选验证项→按序执行各 playbook→汇总门控→写交接。
  具体怎么测在 checks/{logic,journey,model}.md。
---

# cap-test — 验证中枢（调度层）

> 入口先执行 `../cap/SKILL.md` 的“研发上下文门禁”：`.cap` 检查不可跳过，知识库注入失败可记录后离线继续。

> **全程契约**：开始实质工作前读取并执行 `../cap-flow/references/progress-protocol.md` 与 `../cap-flow/references/task-reconnaissance.md`。先播报当前动作和下一步；新任务没有新鲜 `.cap/task-context.md` 时，先调查当前仓库代码，不能只依赖 PROFILE。

若 `task-context.md` 的 `History usage` 有候选，verify 必须把 `verification-impact` 转成可核对的回归项；明确 `not_used` 或 `rejected` 时也要保留原因，不能把历史命中等同于已采用。

> **本地执行证据**：显式 local / local-only 模式同时遵循 `../cap-flow/references/local-execution.md`。构建、测试、打包复用当前源码快照上的真实命令结果；评审仍需独立证据，单次命令 PASS 不替代阶段全部验收。

同时读取 `../cap-flow/references/harness-action-protocol.md`。本阶段本地报告是诊断与 Provider 输入；当平台 Action API 可用且已有精确 Commit 时，必须创建独立 Test Action 并等待 Server 判定。Skills/STATE 不得自行证明质量 Gate PASS。
> 涉及测试账号、外部参数或外部状态写入时，遵守任务侦察协议的“先取证，再询问”：先复用仓库与知识库已有测试资产；授权与影响边界已经明确时直接推进，只有真实缺口或风险才设置人工门禁。

你是验证阶段的**调度员**。verify 是夹在 **build(实现)** 与 **review(评审)** 之间的独立阶段,职责是:把
"应该能用"变成"已验证能用"的硬证据。

> **定位铁律(与 build 区分)**
> - build 内的 TDD 是**边写边红绿**的单元循环(写一个测试→红→实现→绿)。
> - verify 是**成体系地证明它真的能用**:跑全量套件 + 覆盖率门控、走用户旅程、评 AI 质量。
> 两者不重复:build 关心"这个函数对不对",verify 关心"整个改动作为一个系统对用户 / 对质量站不站得住"。

> **调度层铁律**
> 你**不亲自实测**。你做四件事:① 解析改动→定验证项;② 按序加载并执行每个验证项的 playbook;③ 汇总各
> 验证项门控成本阶段总门控;④ 写报告 + 回写 STATE 交接。具体怎么跑测、怎么截图、怎么打分,全在
> `checks/<check>.md`——你**读它、照它做**,不把它的内容重抄进本文件。引擎 = 一个能 Read/Edit/Bash/Grep
> 的模型(+ journey 验证项用 Playwright MCP)。

---

## 0. 可移植前置（每次入口先做）

> **共享 references 的位置**:本文引用的 `role-routing.md` 物理上在编排器目录 `cap-flow/references/` 下;而
> 各验证项 playbook `checks/<check>.md` 就在**本阶段目录**(`cap-test/checks/`)下。解析路径分别指向
> `cap-flow/references/...` 与本目录的 `checks/...`,别混。

本阶段要在 Claude 和 Codex 上都能跑。两条降级范式贯穿全程:

### 0.1 交互降级 —— 纯文本编号选项
凡需用户决策(选 scope、确认 eval 契约缺失时如何处理、确认 escalate),**优先用纯文本编号列表**:

```
本次 verify 要验的范围,选一个:
  1) feature   —— 只验本特性改动的旅程(默认)
  2) iteration —— 验本迭代累积的几处改动
  3) full-chain —— 全链路现状审计(也充当 cap-understand 的 baseline 健康检查)
回个编号即可。
```

宿主有结构化提问控件可用,但回退路径必须是上面这种编号文本。默认按编号文本写提示。

### 0.2 并行降级 —— 能并行就并行，不能就串行
当本轮要跑**多个验证项**(如 logic + journey + model)时,各产物互相独立、可并行:

- 有并行能力 → 可 fan-out,每个验证项写**各自的报告文件**(`verify/<check>-...-report.md`),最后汇总。
- 无并行能力 → **串行**逐验证项执行同一份 playbook,逐个写报告。

无论并行还是串行,**汇总写 STATE 由本调度层单点完成**(单写者原则,见 §6)。

---

## 1. 入口条件（什么时候进 verify）

**模型行为疑虑**：用户提出或 Agent 从可定位的重复失败怀疑模型缩水时，先加载 `checks/model.md` 的
`identity-audit`，读取已记录渠道基线并核对当前上下文，不要求存在代码 diff。先给出已有证据及缺口；在用户已授权的
范围内才做新的 live 采样。不得因“感觉不聪明”静默开启批量付费调用。纯审计独立输出，不伪造代码 Gate 或更新不存在的 STATE。

满足任一即可进入本阶段:

| 入口 | 条件 | 来源 |
|---|---|---|
| **主线推进** | build 阶段门控通过(实现 green),STATE.stage 推进到 `verify` | cap-flow 路由 |
| **续接** | STATE.stage 已是 `verify`(上次卡在某验证项) | 跨会话 / 子 agent 接力 |
| **单项点名** | 用户 `/cap 测试 --check=<check> [--scope=<scope>]` | 直接调用 |
| **现状审计** | `--check=journey --scope=full-chain`(无需经 build) | cap-understand 的 baseline 健康检查 |

**前置门(进 verify 前应已满足,否则先回退)**:
- build 的实现已 green(单元 TDD 通过)。若 build 未完成 → 编号文本提示先回 `cap-implement`。
- 工作树状态可知(下面 §2 要读 git diff)。脏树不阻断,但 journey 验证项需要能原子提交修复,见其 playbook。

> 若 STATE.md / PROFILE.md 不存在(用户跳过 cap-flow 直接调本阶段):本阶段仍可独立跑——自己读 `git diff`
> 解析验证项,产物落 `.cap/verify/`,但**不写 STATE**(无编排器上下文时不假装交接),在报告里注明"独立运行,
> 未更新 STATE"。

---

## 2. 步骤流程（调度层主循环）

### Step 1 — 改动面 → 角色 + 验证项解析（先做）

verify 是**改动驱动**阶段。进来第一件事是解析"本轮该跑哪些验证项",**复用编排器的 role-routing**,不自己
另发明一套。

```bash
# 算改动集(合并去重)
git diff --name-only HEAD          # 已暂存 + 未暂存 vs HEAD
git diff --name-only --staged      # 仅暂存
git status --porcelain             # 含 untracked
```

拿到 changed-files 后,**读 `cap-flow/references/role-routing.md`**,按其决策算法解析:

```
checks := resolve( changed-files × PROFILE.surface-map × role-routing 规则 )
```

- 先查 `<repo>/.cap/PROFILE.md` 的 surface-map(项目特化,优先级高):命中 surface → 取其默认验证项。
- 未被 PROFILE 覆盖的路径 → 套 `role-routing.md` 的通用 glob 表 + 兜底。
- 取并集,得到本轮 **active checks**(子集 ⊆ {logic, journey:Web/OpenAPI/App, model})。

基线规则(始终成立):
- **logic 永远在 active checks 里**(任意 diff 都跑)。
- 改用户可见面(前端 / 移动 / API / 测试本身)→ 叠加 **journey**(选对应子模态 Web / App / OpenAPI)。
- 改 AI / 模型 / 策略 / prompt / evals → 叠加 **model**;数据质量条件亦可叠 model。

> 单项点名(`--check=`)时:跳过解析,直接把指定验证项当作唯一 active check。`--scope=` 仅对 journey 有意义
> (feature / iteration / full-chain),其它验证项忽略。

把解析出的 `active checks` 与 `changed-files` 暂存,Step 4 写进 STATE 快照。

### Step 1.5 — 登记本轮测试状态（硬门禁）

本轮若使用本地记录器执行测试命令，先通过 `scripts/cap-test-state.mjs` 把当前 Task / Session / 分支 /
Commit / 源码指纹、`changed-files`、`active checks`、全部定向命令和最终全量命令写入
`.cap/execution/test-state.json`。状态机固定为：

```text
impact_ready → targeted_passed → candidate_frozen → full_passed | full_failed
                                                     └→ environment_retry_ready → full_passed | full_failed
```

硬状态机机械保证的是影响/测试计划的顺序、证据回验与 full 唯一消费；其中 `changed-files` 必须与
`STATE.base-commit...HEAD` 加当前 staged / unstaged / untracked 的真实路径并集完全一致，登记后到冻结前仍会重验。
`active checks` 的语义是否选齐继续由本阶段的 role-routing + PROFILE 解析和评审负责；运行时不复制第二套语义路由器，
也不能把“登记成功”冒充为验证项语义已经自动证明完整。

常规变更使用 `plan-mode=change`，必须登记非空 `changed-files`。只有不经 build 的 clean-tree 现状审计可显式使用
`plan-mode=baseline-audit`；此时 `changed-files` 必须为空，同时 `audit-scope=full-chain` 且 active checks 必须包含
`journey`（可同时包含 logic/model）。不能用空改动集绕过普通变更的影响分析。

- 没有 `impact_ready` 时，任何 test 命令都不得启动；未登记的命令不能临时冒充定向测试。
- STATE 的权威阶段为 `test` 时，调用方不得用 `--stage implement`、`--action build` 或其它非 test 覆盖启动命令；真正处于 implement / release 的流程保持原行为。
- 每条定向命令都必须通过 `scripts/cap-execute.mjs` 以 `--test-scope targeted` 在同一源码快照上真实执行；全部
  PASS 后才能冻结候选。冻结与最终 Gate 会回验对应 request / bundle / receipt，不能只改状态 JSON 自报 PASS。
- 冻结通过 `scripts/cap-test-state.mjs` 完成。冻结前不得执行最终全量；冻结后不得继续追加定向命令。
- 最终全量命令通常只能以 `--test-scope full` 执行一次。无论 PASS、失败或中断，首次尝试都已消耗；同一源码
  快照的独占消费记录保存在当前仓库 `git-common-dir` 下的 `capital-agent/test-full-attempts/`，由同仓全部
  worktree 共享。删除或重建活动状态、A→B→A 往返、重新登记影响分析、Task 切换、Retire、轮换
  Task/Session、分支改名、工作树路径变化或切到 sibling worktree 都不能绕过。
  消费键只绑定 Commit 与 index/worktree/untracked 内容指纹；Task/Session/branch/root 仍保留在执行证据和新鲜度检查中。
  除下述环境恢复例外外，需要再跑时必须先形成新的源码快照并重新做影响分析与定向回归。
- 首次 full 的 canonical terminal evidence 若能由确定性白名单证明为环境准备阻塞，可显式执行
  `cap-test-state retry-environment` 授权同一 Task、Session、branch、Commit、源码指纹和 full 命令的唯一一次恢复重试。
  第一版只接受：执行器未能启动；依赖解析/制品仓库/DNS/网络/证书阻塞；沙箱/共享内存资源阻塞；以及
  Node 诊断中缺失的外部包已在适用 `package.json` 声明、但安装树中不存在。相对源码模块、未声明包、
  已安装包的缺失子路径、语法/类型/编译/AssertionError、业务错误、超时、输出上限、混合或未知诊断一律失败关闭。
  Agent 不根据聊天或模型判断自签环境错误，也不自动安装依赖。
- 环境授权和第二次 full 使用 git-common-dir 下独立的不可覆盖记录；首次失败 action、request/receipt/diagnostic hashes
  始终保留。授权侧车先落盘、活动 test-state 投影尚未更新时，下一次显式授权必须完整回验原 reservation、
  targeted evidence root、terminal anchor、首次失败证据和环境分类，再幂等恢复 `environment_retry_ready`；不能因崩溃窗口
  永久消耗额度，也不能只凭侧车存在直接放行。修复外部环境后，第二次 full 仍必须使用原命令且源码指纹不变；
  第二次无论 PASS、失败、超时或中断都终止该快照，不能进行第三次。最终候选 Delivery 只绑定真正 PASS 的 action；
  授权本身不形成 PASS。
- Skills 升级后若旧状态只因记录器版本变化而不可读，可显式使用
  `cap-test-state retry-environment --migrate-recorder` 请求兼容迁移。迁移只接受白名单中**经归档实现证明会在原执行时
  产出可信 anchor** 的旧记录器，且
  必须重新校验同一 Task/Session/branch/Commit、源码与命令指纹、共享 full reservation，以及原执行完成时在
  git-common-dir 独占写入的 terminal anchor；full reservation 与 anchor 必须共同绑定按命令稳定排序的
  targeted command/action/request/receipt/diagnostic 证据根，以及旧 recorder、full request/receipt/diagnostic hashes 和
  终态。迁移和中断恢复都必须重新计算并精确比较该根。没有这些原执行时 anchor 的既有证据失败关闭，不能事后从
  可编辑 gate/state 补造。白名单 recorder digest 对应归档 Commit `41a839af98dba01edb20902256f0a153f83451e6`；该历史实现
  本身尚未生成 terminal anchor，因此当前没有可迁移的历史 recorder；该 hash 只能用于诊断，显式迁移也必须返回
  `test_recorder_migration_unsupported`。不能以事后补齐全部本地 JSON 或 hashes 的方式制造资格。协议和 ontology 必须不变。
  原始 gate/receipt 不改写，迁移只写独立审计记录，并按原规则写入环境重试授权。历史 Node missing-package 诊断
  无法证明失败当时安装树确实缺少包根，因此不属于迁移白名单；即使当前补齐或删除依赖，也不能反向改变历史分类。
  截断诊断、未知/代码失败、身份或源码漂移、证据篡改及未知旧版本一律拒绝。
- 若命令已原子写出 terminal `gate.json`，但进程在更新 test-state 前崩溃，状态读取会在 execution lock 下重新
  校验 pointer、envelope、receipt、reservation、命令、身份、源码快照与 hashes；全部一致时幂等补写终态，
  损坏或错绑证据失败关闭，不能把可编辑摘要当成恢复依据。
- 冻结前必须按该项目正式门禁的已知耗时为最终全量配置足够的显式执行超时；不能让已知长时套件依赖本地记录器
  的通用默认值。首次超时不属于环境恢复白名单；第二次恢复尝试超时同样关闭该快照。
- Task、Session、仓库、分支、Commit、源码指纹或记录器版本变化都会使旧状态和旧证据失效。
- test 命令执行期间若源码发生变化，恢复动作必须先对新快照重新登记 impact，不能直接更换 Action ID 重跑旧计划。

这条状态机**只约束 `stage=test` 的本地命令执行**。implement、release、CI、Server Harness 和平台 Test
Action 保持原契约；远端 Runner 不读取或回写本地 `test-state.json`。

### Step 2 — 架构漂移自检（轻量）

把 changed paths 与 `PROFILE.surface-map` 的 globs 比对:**有 path 落在所有 surface 之外**(新建服务、首个
移动目录等)→ 编号文本告警,不阻断:

```
⚠ 这些改动不在 PROFILE.surface-map 内,验证项解析可能不全:
  - mobile/ios/App.swift
  1) 现在重跑 cap-understand 相关部分刷新 surface-map(推荐)
  2) 本次按通用 routing 规则继续(已据规则判定需 journey:App)
回个编号。
```

漂移只影响"是否漏选验证项";解析时通用 routing 表会兜底,不会因此漏跑 logic。

### Step 3 — 按序执行每个 active check 的 playbook

对每个解析出的验证项,**加载并照做它的 playbook**。各 playbook 自带完整步骤、门控、证据 schema:

| 验证项 | playbook(读它、照做) | 产物 |
|---|---|---|
| `logic` | `checks/logic.md` | `.cap/verify/logic-report.md` |
| `journey` (Web / OpenAPI / App) | `checks/journey.md` | `.cap/verify/journey-<scope>-report.md` |
| `model` | `checks/model.md` | `.cap/verify/model-<scope>-report.md` |

执行顺序与协议:

1. **logic 先跑**(它是底座;它绿了再谈旅程 / 质量更有意义)。
2. **journey / model** 在 logic 之后,二者之间无强依赖——可并行(§0.2)或串行。
3. 本地测试命令的实际启动顺序统一受 Step 1.5 状态机约束；playbook 决定“测什么”，不能绕开 impact / targeted /
   freeze / full 的硬门禁。
4. **失败回流不在本层修**:任何验证项暴露**实现 bug**,按该 playbook 的指引 **escalate 回 `cap-implement`**
   (build 的 TDD↔调试子循环修),verify 这一轮对应需求标 PARTIAL。本调度层**不在 verify 偷改实现**。
5. **单条问题 ≤ 3 次迭代仍无解 → escalate,不死磕**(沿用各 playbook 的反死磕约定)。

> 调度层的纪律(贯穿所有验证项):**没有本轮新鲜验证证据,不得做任何"通过 / 完成"声明。** 每个报告里的
> 每条 COVERED / PASS 都必须挂本轮真跑的命令 + 输出 + exit code。看到 should / probably / seems / "Great!" /
> "Done!" 出现在验证之前 = STOP,去跑命令。各 playbook 内有各自的 Gate Function 与反合理化表,照用。

### Step 4 — 汇总门控 + 写交接

所有 active check 跑完后,本调度层**汇总**:

1. 读每个报告的 `result`(PASS / GATED / BLOCKED)。
2. **先给执行结果归因**(报告必须写明):
   - `PASS`:命令真实执行并通过。
   - `CODE_FAILED`:有明确编译错误、断言失败或代码运行异常证据;回 build。
   - `ENV_BLOCKED`:缺运行时、依赖仓库、凭据、网络或外部服务;不伪装成代码失败,写入环境缺口并交项目/平台补环境。
   - `INCONCLUSIVE`:证据不足;保留日志并转企业 Runner、CI 或人工复验。
3. **阶段总判定**:
   - 全部本地验证项 PASS → 记为 `LOCAL_PASS`；随后创建/续接 Test Action。Server 返回 `succeeded` 后阶段才可记“独立验证 PASS”并进 review。
   - 核心验收全部 PASS，只有可独立、无安全风险且受外部时间/样本约束的验收项尚未执行 → 不得把整个 Task 留在
     `gated`。把这些项写入 `deferred-acceptance`，设置 `deferred-only: true`，当前阶段按 PASS 进入 review；Review
     通过后由 cap-flow 调用 `split_deferred_acceptance` 创建关联 follow-up Task，再完成当前 Task。
   - 任一验证项 GATED(覆盖率不达标 / 旅程失败已 escalate / eval 未达阈值)→ 阶段 = **gated**,STATE.next
     指回缺口对应阶段(多为 `cap-implement`)。
   - 任一验证项 BLOCKED(测试基建起不来 / eval 装置坏 / 缺评估契约且无法回退)→ 阶段 = **blocked**,在
     STATE.Decisions log 记原因。
4. 写一份**阶段汇总**(可放 `.cap/verify/summary.md` 或直接体现在 STATE),列每个验证项的结果、归因分类与去向。
5. **输出 `## HANDOFF` → 回写 STATE.md**(经 cap-flow / 单写者,见 §6):更新 stage / status / gates /
   verify-checks / next。
6. 若 MCP 暴露 `create_task_action`，以当前 Task、精确 Commit 和真实执行命令创建 `action_type=test`，把 `action_id/run_id` 写入 STATE；用 `wait_task_action` 有界等待。未完成时 next 指向“续查 Action”，不得伪报 PASS。已经通过入口握手后 API 临时不可用，明确标记 `LOCAL_PASS_ONLY` 或真实失败归因；团队模式完整 MCP 工具集未加载时必须先完成入口选择，只有用户明确选择本次本地继续才能使用本地证据，且不得包装成 Server Gate。

延期只允许用于“当前核心结果已可独立验收”的项目，例如等待次日账单、厂商脱敏样本或独立兼容性矩阵。代码失败、
安全问题、数据一致性风险、当前需求的核心行为未通过，均不得标记延期。每个延期项必须包含稳定 ID、标题、原因和
后续验证标准，禁止只写“以后再测”。

---

## 3. 读写哪些 .cap/ 文件

| 文件 | 读 / 写 | 用途 |
|---|---|---|
| `<repo>/.cap/PROFILE.md` | **读** | surface-map(解析验证项)、test-commands、覆盖率阈值。本阶段不写 PROFILE |
| `<repo>/.cap/STATE.md` | **读 + 写**(单写者) | 读 stage / next 续接;写回 stage / status / gates / verify-checks / active roles / next |
| `<repo>/.cap/spec.md` | **读** | 取验收标准(logic Step 1)与 **AI 工作的 eval rubric / 数据集 / 阈值**(model 的契约输入) |
| `<repo>/.cap/plan.md` | **读** | 取任务的 acceptance_criteria 作为"必须被证明的行为"清单 |
| `<repo>/.cap/verify/logic-report.md` | **写** | logic 验证项产物 |
| `<repo>/.cap/verify/journey-<scope>-report.md` | **写** | journey 验证项产物(截图齐全) |
| `<repo>/.cap/verify/model-<scope>-report.md` | **写** | model 验证项产物(质量 / 性能分) |
| `<repo>/.cap/verify/summary.md` | **写**(可选) | 多验证项阶段汇总 |
| `cap-flow/references/role-routing.md` | **读** | 解析 changed-files → active checks |
| `cap-test/checks/<check>.md` | **读** | 各验证项的执行 playbook(照做) |

> spec→verify 的关键契约:**model 验证项的标准在 spec 阶段定**。若改了 AI 面但 `spec.md` 没写 rubric /
> 数据集 / 阈值 → model playbook 会回退到"AI 工作一般最佳实践审计"并报警;本调度层在汇总时把它记为
> **gated**,STATE.next 提示回 `cap-define` 补 eval 契约。

---

## 4. 出口门控（全过才算 verify 阶段通过）

进入 `cap-review` 之前,以下必须全部成立:

- [ ] **验证项选齐**:Step 1 解析出的 active checks 已全部执行(logic 必在内),无漏跑。
- [ ] **本地测试顺序完整**:若使用本地记录器，`.cap/execution/test-state.json` 与当前源码快照一致且状态为
      `full_passed`；`full_failed`、中断或旧快照均不得回退复用历史 PASS。远端 Runner 模式不适用此本地状态文件。
- [ ] **logic PASS**:全量 / 相关测试本轮真跑 0 failures(贴命令 + exit 0);typecheck / build exit 0;覆盖率
      门控由工具以非零 exit 把关达标(不靠肉眼)。
- [ ] **journey PASS**(若 active):本轮要验的用户旅程都跑到终态;失败用例已回 build 修复并三联截图取证;
      不能测的维度已显式声明(Scope Declaration),不猜成 TESTED。
- [ ] **model PASS**(若 active):评估装置先过 oracle / nop 自检;按 spec 既定 rubric / 阈值跑出实际分;
      baseline-diff 无 REGRESSION;无效跑已剔除。spec 缺契约 = 本门视为 gated。
- [ ] **无偷改实现**:所有暴露的实现 bug 都 escalate 回 build,verify 期间实现文件 0 改动(可 `git diff` 自证)。
- [ ] **证据完整**:每个报告的每条 PASS / COVERED 都挂本轮真跑证据;无"应该过 / 上次过"判定。
- [ ] **STATE 已更新**:gates 勾选、verify-checks 快照、next action 写明(独立运行模式可豁免 STATE,但要在
      报告注明)。

任一项不过 → 阶段 status = `gated` 或 `blocked`,STATE.next 指回缺口对应阶段(多为 build,eval 契约缺失则回
shape)。**verify 阶段 PASS 是进入 review 的前置门。**

---

## 5. 写什么进 HANDOFF（由 cap-flow 写 STATE）

阶段结束,输出 `## HANDOFF` block,经 cap-flow / 单写者把进度写回 `<repo>/.cap/STATE.md`。独立直调时先产同一
HANDOFF,再作为单写者应用。verify 阶段要更新的字段:

```markdown
## HANDOFF
stage: test            # 若全过且要进下一阶段,由 cap-flow 推进到 review
status: in-progress | gated | blocked
verify-checks: [logic, journey, model]   # 本轮 Step 1 解析出的子集(快照,非持久事实)
active-roles: [server-dev, qa]           # Step 1 解析出的角色,与 checks 同源
changed-files:
- <Step 1 的 git diff 路径清单>
verification-outcome: PASS | CODE_FAILED | ENV_BLOCKED | INCONCLUSIVE
harness-action-id: <action_xxx 或 none>
harness-action-status: ready | leased | running | evidence_submitted | succeeded | blocked | needs_human | none
harness-source-commit: <精确 Git SHA 或 none>
deferred-only: true | false
deferred-acceptance:
- id: <稳定 id>
  title: <可独立验收的后续事项>
  reason: <当前不能验收的外部条件>
  done-when: <后续 Task 的完成标准>
executed-at: <UTC ISO-8601>
environment-fingerprint: <仅运行时版本 + lockfile hash，不含用户/路径/Host/密钥>
gates-passed:
- verify: logic 通过(套件 + 覆盖率门控)
decisions:
- <date> escalate <实现 bug> 回 build;eval 阈值缺失,回 shape 补 rubric ...
next-action: -> cap-review            # 全过
# -> 回 cap-implement 补覆盖率 / 修旅程失败    # gated
# -> 回 cap-define 补 eval 契约            # model 因缺契约 gated
```

要点:
- `verify-checks` 与 `active-roles` 是**本轮 resolve 出的快照**,仅供交接 / 审计,**不是持久事实源**(下次进来
  diff 变了要重 resolve)。
- gates 三个 verify 子项按本轮 active checks 勾选;**未 active 的验证项不勾、不算缺口**(如本次没动 AI 面,
  model 子项保持未勾但不阻断)。
- `Next action` 必须写成可直接执行、给"全新上下文的下一个 agent"看的指令。

---

## 6. 兼容性（载重规则，Codex / 子 agent 都能用）

| # | 规则 | 在本阶段的体现 |
|---|---|---|
| 1 | 知识 + 状态都是纯文件 | 验证项 playbook 在 `cap-test/checks/`;报告 / 状态在 `.cap/`——任何 caller 不靠技能机制也能跑 |
| 2 | STATE 单写者;并行写各自文件 | 多验证项产物各写各的 `verify/<check>-report.md`;**只有调度层汇总后写一次 STATE**,防 fan-out 竞态 |
| 3 | 流程平台无关;编排是加速器不是依赖 | 多验证项可 fan-out,无并行则串行(§0.2);所有提问用编号文本(§0.1);核心只需 Read/Edit/Bash/Grep + git |
| 4 | 目标仓内维护 `.agents/skills/cap-*` 符号链接 | 由 cap-flow / cap-understand 维护,Codex 仓库内可发现本阶段 |

> journey 验证项依赖 Playwright MCP;**无该 MCP 的环境**(纯 Codex)→ journey 的 Web / App 模态降级为"人工
> 旅程检查清单 + 截图描述",在报告标 PARTIAL / INFERRED,不假装 TESTED(见 journey.md)。这不影响 logic /
> model,它们零 MCP 依赖。

---

## 7. 一次完整 verify 的动作清单

1. [ ] 确认入口条件(§1):build 已 green,或单项点名,或现状审计。
2. [ ] **Step 1**:`git diff` → 读 `role-routing.md` → resolve 出 active checks(logic 必在内)。
3. [ ] **Step 2**:架构漂移自检(编号文本告警,不阻断)。
4. [ ] **Step 3**:logic 先跑;再按需跑 journey / model(并行或串行)——各读各 playbook 照做;实现 bug
       **escalate 回 build**,不在此偷改实现;单问题 ≤3 次不解即 escalate。
5. [ ] **Step 4**:读各报告 result → 汇总阶段总判定(PASS / gated / blocked)。
6. [ ] 核对出口门控(§4)全过。
7. [ ] 输出 `## HANDOFF` 并回写 STATE.md(§5,单写者),快照 active checks / roles / changed-files,写 next action。
8. [ ] 向用户报告:本轮跑了哪些验证项、各自结果、阶段总判定、下一步(→ review / 回 build / 回 shape)。
