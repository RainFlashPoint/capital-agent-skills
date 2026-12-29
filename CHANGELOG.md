# Changelog

## Unreleased

- 暂无未归档改动。

## 0.14.10

- 日常版本检查自动修复已安装客户端中过期的托管规则。远端版本检查命中缓存时仍核对规则内容，保留个人指令和客户端设置，重复检查不重写文件。
- 支持在状态输出中查看本次更新或未能更新的客户端。保留手动刷新命令。

## 0.14.9

- 同一会话下按任务自动定位独立仓库，支持从子目录进入和跨仓返回。开发者只需描述需求。
- 只读参考、阶段检查、退场检查和提交钩子不新增可写目标。各仓的 Task、Session、提交与交付记录相互隔离。保留同项目副本冲突检查和正式交接功能。
- 更新 Codex、Claude 和 Cursor 的入口说明。已有安装可在拉取主干后用 `node scripts/setup.mjs --refresh-rules` 离线刷新托管规则。

## 0.14.8

### Headless SDLC Harness 与自进化闭环（PR #11 ～ #24）

- **抽离轻量无头 SDLC Harness 内核**（PR #23 / #24）：新增零外部依赖的 `runtime/headless/runner-harness.mjs`，统一本地 IDE 与无人值守 Runner 的分支/worktree 预检、Commit 绑定验证回执与 Fresh-Context 独立 Review 门禁；在 README 明确可选/历史兼容模块边界。
- **非阻塞远程轨迹上报**（PR #22）：新增轨迹远程 sink，团队模式下可将脱敏轨迹事件异步上报至私有 Server `/api/evolution/skills-events`，网络不可用或超时不阻断本地研发。
- **Evolution Active Capabilities 运行时加载**（PR #21）：支持在运行时加载已验证的 Evolution 活跃能力版本，并在轨迹中写入 `loaded_capability` 回执用于效果归因。
- **默认轨迹采集与本地历史对账提示**（PR #20）：`cap-execute` 默认启用脱敏幂等轨迹输出，`cap-status` 透出本地历史经验对账线索。
- **Evolution 对齐的结构化负向信号**（PR #19，SKL-001）：在任务失败、门禁拦截与重试场景输出结构化负向信号轨迹事件，并执行脱敏与路径安全锁定。
- **Holdout Oracle 语义加固**（PR #18，FIX-SKL-001）：严格执行 holdout 集合评审语义，避免 discovery 样本泄漏干扰收敛结论。
- **SKL-008 受控灰度与回滚 + 并发全量回归**（PR #17）：shadow/canary 仅在 runtime 明确支持且有独立批准时建立，candidate 不改 production default，rollback 恢复已知 baseline digest；常规全量 Node 回归改为最多 4 个隔离子进程并发并将 canonical full 预算明确为 900 秒（stress profile 保持单并发）。
- **SKL-007 Capability-level Converge Oracle**（PR #16）：对比 failure/success、first-pass、human correction、runtime 与跨项目回归；安全与正确性作为硬门禁，样本不足返回结构化不确定性。
- **SKL-006 历史重放变体契约**（PR #15）：提供合成版本化 discovery/holdout 数据集、不可变注册与跨 split 泄漏检测，逐 case 记录 outcome/runtime/safety 证据。
- **SKL-005 不可变版本注册表**（PR #14）：新增版本清单 schema 与不可变版本注册校验。
- **SKL-004 规则归属与漂移控制**（PR #13）：新增规则 ownership map、漂移检查器与重试稳定的轨迹事件 ID。
- **SKL-003 本地历史与中心知识对账**（PR #12）：新增本地历史与中心知识库对账协议，保留对账元数据并修复 receipt-first 崩溃恢复窗口。
- **SKL-002 任务级轨迹指标与依赖诊断**（PR #11）：新增任务级轨迹指标汇总，并将缺包/缺可执行文件准确分类为环境失败。

### 契约守卫与上下文收敛

- 校准契约守卫：按排除法发现各目录源码，保守识别不限变量名的 JS/Python 安全开关；full 盘点显式 advisory，不以发现项阻断。分开报告 Git 清单、生产源码和实际读取数，排除已跟踪第三方 schema，并明确文件名接线仅为词法线索。
- 测试阶段增加工厂级契约守卫：检查新增契约是否被生产代码引用，并拦截安全判断 opt-in；独立 guard envelope 先于主命令执行，两者 AND 汇总，最新指针和状态检查绑定并重验 guard 证据。显式命令不能绕过；仅 PROFILE 中带原因的仓级例外可禁用，不提升为 Server Gate。
- 修复旧 Task 快照的引用漏检：隔离区先按旧 STATE、manifest 和哈希重建引用链，列出需恢复文件并阻断 prune；已误隔离的有效链不会被当成可删除候选。
- 收敛 `.cap` 运行时记录：context GC 的保守隔离结果新增精确 `--prune` 计划及摘要绑定的显式清理，锁内复核当前/历史链和隔离文件哈希；输出有效链与当前任务文档的 `reviewForGit` 审阅清单。
- 归档 `feat/stage-experience-wip`（`b45aea8`）并正式退场原挂起的 `task_6892b2bb`（仅脱敏索引留存历史，代码保留在归档分支）。

## 0.14.7

- 修复团队 Git 交接契约：推荐本地忽略原始 `.cap` 活动态，同时跟踪经过审阅的 `.cap/HANDOFF.md`；摘要绑定精确代码 Commit、Git tree、基线和改动路径，开发分支推送前从待推送 Commit 验证。提交 Hook 不再要求把被忽略的原始检查点或无关历史索引一并提交；已有跟踪活动态的项目继续检查未暂存产物。新克隆仅将摘要作为待核验线索，不继承 Task、Session 或 Gate。

- 分页恢复读取可绑定 `--sha256` 校验完整 receipt，逐页返回短输出；恢复指引要求逐页审阅全部 hot 与所需 warm，禁止把拼接后的整份 JSON 再打印到模型上下文，避免真实长会话出现的二次截断。
- 新增 `scripts/cap-context-gc.mjs` 的保守清理计划：分别保留当前链与其他 manifest 的历史链，只隔离两者均未引用的产物；计划和来源在锁内重验，缺失引用、来源漂移、硬链接候选或隔离区符号链接失败关闭。隔离区内完全相同的文件共享物理数据并保留各自文件名，返回实际去重字节；有效审计链不做无证据裁剪。
- Task 边界切换会把 `.cap/context/` 一并隔离到旧 Task 的 stale 快照，避免新任务继承前一任务的 manifest、checkpoint 和 recovery 记录。

## 0.14.6

- 长会话可见恢复改为短摘要与可校验的 4 KiB 分页读取：完整 receipt 仍保存在本地并受 manifest 完整性校验；CLI 不再一次打印全部 hot 原子，逐页提供 SHA-256 和整体 SHA-256，缺页、截断、损坏回执或来源漂移失败关闭。同一事件重复 `resume` 复用已验证回执，不再重写 STATE 或重复生成文件；新模型上下文仍须读取完整分页内容。

## 0.14.5

- 修复长会话清单链固定 64 层上限：改用有节点数、唯一读取字节预算与循环检测的迭代校验，现代清单原始 SHA、前驱、来源与恢复校验保持严格。
- 增加显式 `migrate-legacy` 恢复入口：审阅当前来源、检查点及迁移说明后，将旧格式链与关联文件保留为 SHA 绑定的审计谱系；缺失历史来源字节或旧回执只标记 unverified，不生成历史 PASS。新根必须完整覆盖当前语义、保留受保护原子并重放当前事件。现代完整性损坏、越界路径、循环与摘要不一致不能借迁移放行。

## 0.14.4

- 统一普通检查、前驱校验与可见恢复的摘要格式边界：未知 `entry.semanticsProjection` 在共享 manifest 校验层失败关闭，不得按 legacy 格式重放；未声明该字段的真实旧格式仍按既有兼容规则读取。
- 同步 CLI 回归准备器的 manifest SHA 绑定，并让低层篡改回归通过真实 CLI 和隔离环境验证失败出口，避免宿主会话状态掩盖错误路径。
- 收敛语义检查点重复准备：内容完全相同但文件名不同的候选自动归一到已发布 checkpoint 并返回 compact reuse，不再因临时 `Date.now()` 文件名制造 duplicate 修复循环；`task-context` 的 `inspected-at` 仅作为侦察时间元数据，不再单独改变语义或来源绑定，真实意图、HEAD、源码指纹、授权、范围和阶段变化仍按原门禁失效。任何复用、低层 `create-manifest --bind-entry`、可见 resume 或 successor 发布前都走共享的已发布快照验证；新 manifest 声明 `integrityVersion: 1`，原始字节 SHA-256 写入 STATE，successor 同时绑定直接前驱 manifest SHA，从而区分真实来源漂移与 manifest 内 source hash 被修改。带版本标记的 manifest 不得通过删除 STATE SHA 降级为 legacy，当前或前驱 SHA 缺失/非法均失败关闭；只有真正没有版本标记的旧 manifest 走 legacy 兼容，resume 与普通 gate 使用同一 projected/legacy 语义 hash 规则，并在重放前严格验证全部绑定 source hash，不能把 refresh 用的 source drift 容忍带进旧 evidence replay。递归祖先验证同时强制 checkpoint transition 链与 entry manifest 链在每一层指向同一前驱，不能用自洽但分叉的中间链绕过受保护原子；manifest、祖先 manifest 与 recovery receipt 指针必须是 `.cap/context/` 的规范直接子项，路径穿越或等价别名在读取前失败关闭，prepare 不得先发布非法 receipt 指针再依赖末尾 gate 回滚；旧快照未索引的可选 `spec.md` / `plan.md` 首次出现时，只要 successor 完整覆盖新语义即可作为可验证来源扩展刷新。身份、Session/runtime Session、前驱链、source projection 或 recovery receipt 损坏继续失败关闭，不能借相同或不同候选“洗白”。同一恢复事件下 STATE receipt 指针必须继续等于已发布 entry 且内容有效；只有相对已发布绑定真正更新的可见事件才能重建 receipt。合法 legacy unbound runtime 仍通过既有门禁完成首次绑定。流程同时明确同一轮先收敛 STATE/task-context/spec/plan/源码，再统一 prepare；真实恢复热内容的分段协议留待独立兼容改动。

## 0.14.3

- 修复 CI 测试的跨平台契约：无可用 OS 沙箱时明确跳过依赖沙箱的 Provider 集成，独立验证 missing/unusable 的 remote-only 降级；macOS CI 必须通过预检并执行真实沙箱集成，Linux 门禁移除宿主拒绝 uid map 时必然失败的强制准备步骤。文档检查统一 LF，路径检查采用本机路径和真实目标，compact CLI 使用隔离 fixture，避免宿主 Task 状态污染。
- 为 `cap-test` 增加旧 recorder 失败回执的受控兼容检查：只有归档实现能证明旧 recorder 在原执行时产出可信 anchor，
  才可能通过显式 `--migrate-recorder` 恢复一次既有环境重试资格；迁移必须命中原执行时独占写入、绑定 recorder 与
  full request/receipt/diagnostic hashes、终态及完整 targeted 证据根的共享 reservation/terminal anchor，缺失或不一致
  一律失败关闭。授权侧车已写但活动状态尚未更新的崩溃窗口会在完整重验后幂等恢复；当前 recorder 的 terminal gate
  已完成但 anchor 尚未落盘时，也会在中断协调中补齐相同证据根后再允许环境授权，不再永久吞掉唯一额度或留下半成品。
  历史 recorder hash 由归档 Commit 的真实实现推导，但该实现尚未生成 terminal anchor，因此当前只可诊断、不可迁移；
  即使一致性重写 gate/state/reservation/terminal 也不能事后制造资格。环境分类同时拒绝无 `Error:` 前缀的业务失败与
  bwrap、网络等环境特征混合出现，历史 Node 缺包诊断也不允许迁移。第二次环境重试的终态投影现在会在完成、状态读取
  与最终 Gate 阶段重新核对 canonical terminal evidence，失败重试不能再通过单独篡改 `test-state.json` 伪装成 PASS。

## 0.14.2

- 修复正式发布与 Linux Node 回归环境：GitHub Ubuntu Job 在执行 Provider 测试前安装并实际探测 bubblewrap，确保缺失或不可用的 OS 沙箱在准备阶段明确失败，而不是让整组 Provider 用例静默降级为 `remote-only`。Provider 的隔离、领取与证据契约不变；已公开的 `v0.14.1` 标签保持不可变。

## 0.14.1

- `cap-test` 为首次 full 的确定性环境准备失败增加一次显式恢复额度：原始失败 action、request/receipt/diagnostic hashes 保持不可覆盖；授权与第二次 attempt 以 git-common-dir 共享的独占记录保存，删除活动状态、Task/Session/branch/worktree 轮换、A→B→A 或空提交不能恢复额度。第二次无论 PASS、失败、超时或中断都关闭该快照，候选 Delivery 只绑定真实 PASS 的 action。
- 环境分类保持失败关闭：允许执行器未能启动、依赖解析/制品仓库/DNS/网络/证书、沙箱/共享内存，以及 manifest 已声明但安装树中不存在的 Node 外部依赖；相对模块、未声明包、已安装包缺失子路径、语法/类型/编译/AssertionError、业务、混合或未知错误均要求源码变化。分类从 canonical hashed evidence 与 manifest 重算，手工改状态或授权记录不能自签。
- `runLocalAction`、compact、status 与 nextActions 统一投影环境恢复状态，不再对同一次 full 失败同时建议“直接重跑”和“必须改源码”；新增 `cap-test-state retry-environment` 显式授权入口，不自动安装依赖。

## 0.14.0

- `cap-test` 新增仅作用于本地 `stage=test` 的硬状态机：先登记影响/测试计划和互不重叠的定向/full 命令，定向回归全部通过且 canonical gate evidence 回验有效后冻结候选，再以只绑定 Commit 与 index/worktree/untracked 内容的消费指纹和任务生命周期外的独占账本约束同一源码快照唯一一次最终全量；活动 Task 内单独删除状态或账本仍会失败关闭，源码 A→B→A 往返、Task 切换/Retire、轮换 Task/Session、分支改名或工作树路径变化也不能重置次数，崩溃恢复沿用既有 execution owner 锁，已知长时正式门禁须在冻结前配置足够的显式超时且超时同样消费 full 尝试。状态机证明登记计划的顺序与证据，计划语义完整性仍由 cap-test 路由与评审负责；implement、release、CI、Server Harness 与平台 Test Action 保持原行为。
- 中断的最终全量现在优先返回 `test_full_attempt_incomplete`，明确要求修改源码形成新快照后再登记影响分析，不再给出同一快照更换 Action ID 重试的无效恢复建议；回归覆盖真实 pending evidence、死进程锁恢复和重复执行拒绝。
- full-attempt 账本移入同仓 worktree 共享的 `git-common-dir`，关闭 sibling worktree 重置唯一 full 配额的绕过；terminal evidence 已落盘而 test-state 未完成时，经锁内完整证据重验后幂等补写终态，损坏证据失败关闭。
- impact 计划新增显式 `change` / `baseline-audit` 模式：普通变更继续强制非空改动集，只有真实 index/worktree/untracked 指纹均为空、绑定 `full-chain` 且包含 journey check 的 clean-tree baseline audit 允许空改动集；调用方不能用空 `changedFiles` 隐藏脏快照。
- test 阶段现在以 STATE 为权威拒绝 `--stage implement` / `--action build` 等执行覆盖，避免绕开 impact/freeze/full 账本；普通变更的 `changed-files` 必须精确覆盖 `base-commit...HEAD` 与当前 staged/unstaged/untracked 的并集，登记后漂移也会在冻结前失败关闭。test 命令导致源码变化时，恢复动作直接回到 `refresh_test_impact`，不再建议必然失败的换 Action ID 重跑。
- impact 与测试阶段源码指纹在建档及后续 freshness 检查时拒绝 `assume-unchanged` 和 `skip-worktree` 隐藏条目，防止真实修改逃过影响集、漂移检测和 full-attempt 消费键；严格 hidden-index 拒绝仅作用于 `cap-test`，implement/release 仍兼容合法 sparse checkout。所有 Git diff 显式关闭 rename detection，把重命名稳定视为旧路径删除 + 新路径新增，不再受本机 `diff.renames` 配置影响。
- 独立复核后的收口修复补齐四个精确边界：未跟踪普通文件的 fingerprint 纳入规范化 executable mode；首次 impact 必须读取不可变 Task baseline，且可编辑的 `STATE.base-commit` 只能一致、不能改写真值；冻结后的定向证据损坏必须先形成新源码快照，不能在同一快照重新登记；受影响的 local-efficiency fixture 同步建立 Task baseline。Delivery 与发布证据继续绑定精确 Commit 和源码 fingerprint，不接受 `implementation-equivalent`。
- 候选 Push 与 Delivery 现在要求 canonical test-state 处于同一精确 Commit 的 `full_passed`，从已重验的 full Action 派生 `sourceFingerprint`，并在远端写入前拒绝 staged、unstaged、untracked、executable-mode 漂移；缺失、损坏或属于旧 Commit 的执行证据全部失败关闭。普通 evidence-only Delivery、local-only 仓策略和 Server Harness 保持原行为。
- 同一源码快照一旦任一定向命令产生结果，impact 计划即锁定，不能通过重登记更宽松命令清除失败证据；完全相同计划在未冻结、未消费 full 的 `impact_ready` 状态保持幂等。源码指纹独立对比 index 与可见跟踪文件的规范化 executable bit，即使 `core.fileMode=false` 也能拒绝执行位漂移；`-z` Git 路径通过未裁剪 buffer 解码，前导空白和换行文件名不再失真。
- 最终候选 Delivery 的命令 hash、执行时间与运行时指纹改由 canonical targeted/full Action 和终态 receipt 派生，调用方提供的命令、时间或环境声明不再进入候选证据；源码指纹与 impact diff 显式覆盖被 `submodule.*.ignore=all` / `diff.ignoreSubmodules=all` 隐藏的 submodule 修改和未跟踪内容。`cap-execute` 的异常出口同时读取真实 test phase，冻结或终态证据损坏只返回“修改源码形成新快照”恢复动作，不再建议同快照刷新 impact。
- 最终独立复核收口后，缺失 canonical `gate.json` 会按 test-state 中的 Action 归属与阶段区分定向证据、全量证据和中断尝试；冻结或终态证据丢失只允许修改源码后重建完整测试链。初始化子模块的指纹进一步绑定其 index/worktree/untracked 内容、嵌套子模块与规范化 executable mode，dirty A→dirty B 即使在 ignore-all 配置下也会使旧定向证据失效。

## 0.13.5

- 移除 Capital Agent 全局压缩与工具 Hook，取消旧 native marker 对 cap 阶段的阻断，避免普通会话因共享检查点或未初始化的 session root 无法使用工具。旧脚本保留为无条件继续的空操作兼容入口，不再生成注册配置或读写仓库；文档删除注册指引。压缩由宿主处理，显式 cap 流程保留可见事件后的检查点准备与 Task 隔离。

## 0.13.4

- 精简 cap 公开入口的重复措辞，将其保持在既有 9000 字节预算内；团队绑定、本地模式和正式发版门禁规则不变，维护验证细节引用现有 CONTRIBUTING。

- 修复压缩恢复后并行工具回调立即报 `hook_writer_busy`：会话私有锁有界等待，拿锁后重新校验当前绑定、marker 与送达状态；短暂竞争不要求人工恢复，持续占锁仍明确拒绝并提示重试/检查持有进程。记录同一恢复事件中已注入的工具，允许任一匹配完成回调确认送达，保留旧单工具记录兼容及跨会话/Task 隔离。
- 区分普通维护与正式 Skills 发版：普通改动仅要求受影响的定向 Node/Python、结构与补丁检查，按需补 E2E/eval；只有明确正式发版交付才要求完整 release-check。cap、维护契约、贡献说明和本仓 PROFILE 对齐；复用显式命令入口并阻止自动全量发现，增加路由契约回归，不新增选择框架，压力仍为显式 opt-in。
- `release-check` 默认只运行常规有界回归、结构、eval、fixture 与补丁检查；Outbox 40 次并发写入仅在修改并发、锁或测试编排器时通过 `node scripts/node-test-runner.mjs --stress` 显式执行。补齐默认调度与独立 profile 回归，并验证上下文绑定不变时连续准备复用原检查点、manifest 与恢复回执，不新增运行时机制。
- 集成复核补齐两处边界回归：Node 超时或中断清理不再以主进程退出代替整个进程组退出，并停止调度后续文件；原生压缩 Hook 的已送达记录必须匹配当前恢复事件与 Task/Session，防止第二轮压缩在记录发布前中断时沿用旧放行状态。
- 已送达 Hook 继续允许同一恢复事件下的正常检查点后继替换回执；安装状态回归改用独立临时源码仓构造脏状态，使干净 Commit 上的完整发布检查也可重复运行。
- 合并时保留 v0.13.3 的会话私有恢复实现，旧分支的回归适配当前 marker/deny 契约；恢复测试单文件实际超过原 180 秒限额，将默认限时调整为有界 600 秒，避免误杀正常回归。
- Node 全量回归改为逐文件可观察的有界编排：默认串行运行测试文件（可显式调高上限），每个文件有 600 秒硬超时，超时或中断会终止完整进程组；Outbox 的 40 次多进程竞争从常规回归拆到显式可选压力入口，保留总写入覆盖但默认最多 4 个活跃子进程，并为每个子进程设置 15 秒超时和清理。

## 0.13.3

- 修复全局压缩 Hook 将旧 manifest、会话错绑或恢复失败转成 `continue:false`，导致自动压缩与后续追问反复中断的死循环。准备/恢复失败保留聊天与压缩能力并显示原因；业务工具通过正式 deny 协议阻断，精确受控恢复命令保留修复通道。原生生命周期按会话保存，不再改写共享 STATE；旧检查点经审阅后只在当前会话局部恢复，禁止接管其他会话/Task。普通源码编辑不再误触发压缩恢复门禁。

## 0.13.2

- 本机 Test Provider 改为能力可选：macOS/Linux 在查询或领取正式 Test Action 前真实启动 `sandbox-exec` / `bubblewrap` 做无副作用探测，文件存在但不可执行、namespace 被宿主禁用、未安装/未完成配置或认证的 Provider 与原生 Windows 均安全降级为 `remote-only`；正式 Action 只允许运行当前已安装的 test-only runtime，不再回退到旧 Runner 或 PATH 命令。不阻断安装、Doctor、普通本地代码、`cap-execute` 或本地测试，并继续等待 Server/Linux/Docker Runner。沙箱在探测后失效仍归类 `ENV_BLOCKED`，绝不无沙箱继承宿主权限执行正式 Action；领取请求发送后的断连/超时/5xx 会重新读取 canonical Action/lease，不能再未经证明声称 `claimed:false`。
- 新增 Codex 原生压缩 Hook 适配：压缩前校验、压缩后串行恢复，首次工具前注入保护语义，并等待匹配工具完成后确认送达；绑定原生会话与 Task/源码，拒绝跨会话和过期收据。缺失 `PostCompact`、Hook 记录丢失、Task/Session 错绑、收据篡改或恢复过期时，`PreToolUse` 失败关闭，不再以“修复提示”放行原始副作用工具；不支持宿主仍使用可见摘要降级。
- 语义去重改为版本化重放投影：完全相同且边界一致的语义只重放一次，保留所有原子 ID、来源、coverage 与撤销谱系；预算计入来源和覆盖 ID，旧 manifest/receipt 仍按原规则验证。
- 修复 macOS 本地 Test Provider 的 Homebrew PostgreSQL 路径解析：只补既有允许工具目录的祖先元数据权限；允许同一沙箱内进程发送信号，使 Node/Next 子进程正常退出，同时保留宿主文件和外部进程隔离。
- PostgreSQL 初始化若因沙箱拒绝 SysV 共享内存或宿主共享内存 ID 耗尽而失败，归类为 `ENV_BLOCKED`，不再归咎业务代码；不以放开宿主共享内存或跳过原检查伪造通过。

## 0.13.1

- 增加方案必要性 Gate：迁移、换地址、升级和环境适配先对照既有成功路径与必要差异，明确“重新取证 ≠ 重新实现”；构建工具、基础镜像、源码导出、产物布局或执行拓扑等扩张必须有原始需求或实际失败证据，评审不得让本轮自行生成的 spec/plan 为无关扩张循环背书。
- `cap-history-recon` 现在只从当前锁定仓明确落地的 `.cap/handoff/incoming/*.md` 读取跨项目交接线索；新增来源仓/分支/Commit、摘要 SHA-256、范围和失效条件校验，并将合格摘要标记为待核验本地线索，拒绝损坏、错 hash、路径逃逸、敏感或伪造元数据，且不继承来源 Task/Session/Gate/PASS/Delivery/Outbox 或平台知识。
- 增加跨会话真值与决定对账：会话恢复、状态查询及提交、迁移、CI/CD、部署、发布等外部动作前，按领域刷新 Git、Server、Provider 与原始用户决定；旧聊天摘要、旧 STATE 和旧报告不再作为当前真值。
- `task-context` 对非本地外部动作新增 `Current truth and decisions` 门禁，记录本轮实际来源、有效允许/禁止、外部状态、冲突和失效条件；`unresolved` 决定冲突失败关闭，防止后续会话把“保持关闭”等明确禁止反向执行。
- 相同源码树/Commit、命令、环境和 Gate 版本的测试证据允许复用；只有绑定变化或无法重验时才重跑受影响范围，避免因换会话机械重复完整发布门禁。
- 本地 Test Provider 在 heartbeat 前读取精确 Action 的 canonical repository ID，并与本地 origin、目标 Server 和领取时来源再次核对；setup、doctor 与运行时统一拒绝非 HTTPS/非回环 HTTP、userinfo、query 和 fragment，SCP 远端的 `?/#` 直接失败关闭，避免仓库身份别名碰撞。
- Provider 验证目录改用独立本地 clone，使 `.git` 管理数据留在沙箱内；macOS 只补充必要父路径元数据与 shell 读取权限。失租连续失败后立即停止续租和后续检查，先 TERM、2 秒后 KILL，且不上传 PASS/evidence。
- 跨项目 `switch --handoff` 与新会话召回共用同一摘要校验契约，并把来源仓、完整 Commit 和目标仓稳定身份绑定到实际切换两端；复制使用同一次安全读取已验证的字节快照，避免验证后源路径被替换的 TOCTOU。
- task-context 对必填章节、顶层关键字段及 `Current truth and decisions` 真值字段的重复定义失败关闭，防止旧 clean/none 值遮蔽后续 unresolved 冲突。
- incoming handoff 的 `non-transferable` 现在逐项要求 Task、Session、Gate、Delivery、Outbox 与 PASS，任一缺失都拒绝召回，不再接受部分免责声明。
- handoff 目标文件使用原子 no-clobber 发布；并发同名写入明确冲突，失败回滚核对原始 inode、设备和内容 hash，保留其他会话替换的文件。
- 失租或超时终止时，即使命令主进程先退出，也立即清理同进程组中重定向输出且忽略 TERM 的后代，再取消延迟信号，避免孤儿继续执行及 PID 复用误杀。
- 切仓时重新计算两端仓库身份，不再混用旧版持久锁中的身份格式，防止无 origin 的同仓 worktree 被误识别为独立项目。
## 0.13.0

- 建立公开版本发布契约：以 `plugin.json` 为单一事实源，确定性校验 marketplace、README、CHANGELOG、Tag、Commit 与 GitHub Release；新增 Tag workflow，在完整门禁通过后才创建 Release。
- 安装状态新增远端默认分支只读检查、短超时与 TTL 缓存，明确区分 `current`、`remote_update_available`、`install_drifted`、`working_tree_modified`、`offline_unknown`；工作区有改动时自动升级失败关闭。
- 增加公开 CI：快速 PR 门禁、拆分的 Node/Python 全量回归、Linux/macOS/Windows 原生可执行范围矩阵，以及独立的完整 Release Check，避免单个不透明长任务。
- CI 另设 `Semantic compaction gate` Job，直接展示上下文检查点与语义保护回归；全量 Node 回归与 Release Check 继续保留作为兜底。
- 新增可运行的纯本地端到端 fixture 与确定性 Agent/eval 框架，首批覆盖旧 Commit 证据串用、错误 worktree、漏回归门禁、高风险独立评审、上下文恢复后旧授权失效和历史规则复用；live model 结果明确为 `not-run`。
- README 重排为公开状态与证据、安装、风险门禁、本地/私有平台边界、测试评测、架构案例和当前摘要；新增 CONTRIBUTING、SECURITY、发布、评测及私有平台素材占位文档。历史版本详情只保留在本 CHANGELOG。
- 发布收口修复四项独立复核缺口：缺失 Git Tag 或未通过 GitHub API 回读的非草稿 Release 失败关闭；远端缓存只复用 remote HEAD 并始终相对当前本地 HEAD 重算；eval 场景要求真实命名测试至少执行一项；本地与 CI 发布门禁分别检查未跟踪候选和 Commit 范围的 whitespace 错误。
- 发布复审进一步收紧：稳定版本必须同时是 GitHub 最新公开非草稿、非 prerelease Release；更新只在当前分支匹配远端默认分支且本地可证明落后时允许快进，ahead/diverged/feature/未知关系均失败关闭；未知 eval ID 与空选择集拒绝执行；CHANGELOG 当前版本位于末节时也能正确提取发布说明。
- 发布复审真实环境回归补强：未 fetch 的远端 Commit 使用隔离临时 Git 图谱证明 fast-forward，且不污染安装副本；跳过或 TODO 的命名测试不能计作 eval PASS；公开发布契约明确拒绝 prerelease manifest，避免稳定 Release 元数据错配。
- 最终复审补强：瞬时离线/超时不写入 remote HEAD TTL 缓存，恢复网络后的下一次检查立即重试；稳定发布版本严格限定为 `x.y.z`，build metadata 与包含空标识的非法 SemVer 均失败关闭。
- 修复语义检查点跨 Commit 线性谱系误判：已终止的历史中间 successor 可继续导向当前唯一活跃叶；边的类型、保护等级、权威来源与授权失效条件仍逐段校验，真实双活分叉继续失败关闭。
- 收敛本地证据文件放大：相同语义 atoms 按内容寻址复用；每个新 execution action 只写一个可重验 canonical `gate.json`，并继续兼容读取历史四文件证据。

- 修复真实跨会话回测发现的早期阶段恢复缺口：`understand` / `define` 及对应旧阶段名现可通过统一 `prepare` 的任务上下文预检并绑定可见恢复收据；授权变化仍阻断旧检查点，未知阶段仍拒绝。

- 增加跨人员/Task 的历史规则一致性检查，复用既有知识、Task、需求和 Git 引用；区分兼容、不同范围、明确授权变更、未决冲突与未核实来源。status/阶段/执行前检查当前意图及候选绑定与逐项处置，未决规则提示来源、差异和影响；不建第二知识库，不以历史先后决定规则优先级，也不自动废弃旧知识。

- 后续试用修复：公开入口按真实加载路径绑定唯一 package root，内部资源缺失不再搜索旧 clone/worktree；兼容启动器共享同源解析。
- 独立复核补强：允许 create/delete-only 的合法调查范围；前驱所有原子必须保留，防止已撤销授权经“删除历史→重加原 ID”跨快照复活。
- 来源覆盖新增语义类别与保护下限，授权/禁止/身份/安全/失效边界强制 P0；普通实施细节默认 P2，P0 膨胀给出审阅建议，不自动降级或删除谱系。
- 增加统一 `prepare` 入口，汇总预检、保留前驱、按需重放当前热原子并发布精确绑定收据，避免快照更新后的手工重复绑定；收据核对完整热原子内容与 warm 引用，不能只匹配 ID。
- 公开入口直接暴露可见压缩恢复纪律；提供显式宿主恢复事件输入供 status/阶段/执行门共同阻断。未接入宿主回调时仍不能监听不可见的内部压缩，不冒充自动恢复。

- 修复试用中的四个缺口：拒绝空检查点并按原始任务上下文、STATE 和 spec/plan 清单核对语义覆盖；执行入口和 manifest 发布前均运行完整调查门，旧脏区仅可按 Task/基线/用户授权引用精确认领；可见压缩恢复生成热原子重放收据并绑定新 manifest；调查缺项汇总报告，减少逐项试错与清单重建。旧活动检查点须按新清单刷新后才能继续，无法观测的宿主内部压缩仍不冒充已恢复。
- 已发布检查点换快照必须保留前驱及 P0 转换校验；同快照的 Provider 生命周期重绑定保留前驱 manifest 游标。Provider 成功必须与 STATE 观察事件及恢复收据一致，不能由 manifest 自报成功。
- 补齐实际会话漏执行检查点的落地缺口：status、POSIX/Node Context Guard 和本地执行入口共享只读检测，缺失/过期/身份与源码变化/语义纠正/压力升级时返回自动补齐动作，阶段入口失败关闭。manifest 新增当前阶段、Session、源码和语义输入绑定；无遥测时使用 unknown，恢复请求不冒充成功。
- 授权边界与 spec/plan 全量纳入语义输入绑定；命令的 action 与执行阶段使用同一解析器，Provider 恢复精确匹配事件。STATE 来源采用显式游标投影，避免发布检查点指针后自失效，仍保留授权、决策与 Provider 状态的漂移检测。
- 在 `cap-flow` 内新增生产级混合上下文裁剪协议：Provider 原生 compaction 负责机器态续接，独立的可审计语义检查点负责意图、授权、证据、信任、Commit 绑定和决策谱系。
- 新增 P0–P4 保护等级、动态优先级、hot/warm/cold/dropped 分层与 55%/70%/82% 默认压力触发；P0 热预算溢出失败关闭，不以 Token 节省换取语义漂移。
- 新增 `cap-context-checkpoint.mjs` 和行为回归，稳定阻止 P0 丢失、未知事实无证据升格、本地/Server 证据混淆、旧 Commit 证据串用、授权失效条件丢失、决策谱系断裂及摘要自证。
- Codex adapter 接入 `thread/compact/start` 能力边界：Provider payload 保持 opaque，不写入 `.cap`；STATE 只保存检查点路径、摘要、压力和能力状态。
- 轻入口长会话与 HANDOFF 同步接线；manifest 生成/校验绑定快照、前驱、日志、来源 hashes 和预算计划。结构校验与 SHA 不替代用户原始授权或 Server/runtime 回执；宿主未暴露压缩能力时不声称释放已加载 Token。

## 0.12.6

- 修复宿主按 `skills/cap/SKILL.md` 所在目录解析 `scripts/...` 时无法执行 package 根 CLI 的问题；使用跨平台兼容启动器替代目录软链接，并增加真实进程级回归测试，覆盖状态输出与标准输入转发。

## 0.12.5

- 修复本地/非团队环境的状态路由缺陷：未配置完整团队连接时按本地验证处理，不再等待不存在的 Server Test/Review Action；同时将 `local-only` 作为仓库级 Harness 边界，即使存在远程 Task 元数据也不进入 Server Test/Review Action。

## 0.12.4

- 经验索引新增受限 `codePaths`、`entryPoints`、`symbols`、`invariants` 投影；历史侦察支持 `--anchor`，并报告经验源 Commit 与当前 HEAD 的关系。
- `task-context` 新增 History usage 采用证明，POSIX 与 Node/Windows 门禁都会要求候选、采用结果、原因以及对计划和验证的影响。
- 增加 gu-bei 风格路径/符号召回与历史采用门禁回归，保持远程团队知识库为权威，不新增本地知识搜索系统。
- 历史索引读取拒绝软链越界，兼容 SHA-256 Git 对象标识，并补齐 camelCase 符号的锚点投影。
- 修复独立评审发现的退场安全缺口：strict 模式拒绝未迁移的旧 manifest，历史索引在清理活动态前按全字段白名单、敏感信息失败关闭与 256 KiB 上限完成验证，代码路径只接受仓库相对路径。
- EVOLUTION 只把结构、Task、处置与经验 Schema 均有效的索引视为耐久证明；Task 切换以 Git index lock + 内容 CAS 防止并发暂存被覆盖，且只释放当前进程实际持有的锁。
- 历史侦察在真实 SHA-256 仓库中保留 Commit 路径锚点，并拒绝 archive/stale 根软链或普通文件，对 Task 与快照两层目录分别限制单次枚举规模。
- strict Retire 进一步要求经验原稿的 `task-id` 与完整 `source-commit` 精确绑定当前 Task/Delivery；`pending-sync` 只接受同 Task、同 Commit、幂等键一致且载荷可重放的 Outbox 事件。
- 未处理的 `pending-sync` / `needs-harvest` 债务不再依赖新任务关键词才能被发现；历史索引侦察每次最多读取 1000 项并显式报告截断，避免长期 Git 知识积累拖垮每次代码侦察。
- 历史侦察读取端现在对 index 文件名、Task、artifact root、处置枚举与 experience path 做完整绑定校验；伪造/损坏索引和 stale manifest 不再获得知识债务优先级，`knowledge-audit` 对非字符串处置失败关闭而不崩溃。
- archive、stale Task 与 snapshot 目录改为真正流式有界枚举并报告截断；POSIX 与 Node/Windows Context Guard 统一裁剪 History usage 字段，空白值和 `none` 尾随空格不能绕过采用门禁。
- Retire 在快照前递归拒绝顶层与嵌套软链接，失败保留活动态；历史侦察统一校验 canonical `.cap` 的整条路径链，防止经 `history` / `archive` / `local-state` 父级软链接读取仓库外内容。
- Retire 在 snapshot/cleanup 前验证 `.cap/history/index` 整条写入路径，拒绝软链接与错误目录类型；POSIX 索引原子替换绑定 no-follow 目录句柄，避免向仓库外写入后才发现失败。
- 完成态 Retire 重新绑定归档 manifest 校验并安全修复丢失/损坏的耐久索引；索引读写与审计统一拒绝父级软链，处置状态与知识文档 ID 强制双向一致，敏感投影补齐裸 JWT、GitHub/AWS/API token 和 UNC 路径检测，Node/POSIX Context Guard 统一精确标题语义。
- Task 切换拒绝 stale 父链软链接并连同 `execution/` 隔离；strict Retire 显式区分 local/server Gate 且绑定精确 Commit，恢复元数据、实现锚点与 Evolution 单行输入均失败关闭；历史召回为相关锚点保留容量，Node 校验与 Python 对齐，knowledge audit 增加总读取预算和截断证据。
- Retire 不再接受调用者自签的 Gate 参数：local 必须读取精确 `STATE cap-gate`，server 必须实时读回 canonical Review Action；`EVOLUTION.md` 纳入 no-follow 有界读取与 audit 总预算，身份字段敏感值和占位实现锚点在 Python/Node 两端失败关闭。
- Retire 中断恢复与 complete 幂等路径也会重新验证归档 local Gate 或实时 server Review Action；知识原稿、历史召回和经验载荷统一使用 no-follow 文件描述符读取并复验 inode/containment，audit 按实际打开文件计费，带尾部标点的占位锚点与 stale/payload 敏感 Task ID 全链拒绝。
- 收紧最终并发边界：经验载荷同步拒绝敏感 Session ID；Retire 以独占锁串行化并在清理前复核 Gate 与活动工件 CAS；Task 切换在锁内重验 STATE，预先 fsync 新 context/STATE 并以 STATE 作为原子发布提交点。
- 补齐中断恢复保护：死进程锁按 PID 与 inode 回收，Task 切换使用持久 pending journal 回复半切换，`prepare-next` 拒绝绕过未完成 Retire；knowledge audit 对无效 JSON 也按实际打开字节计费。
- 进一步收敛恢复边界：pending snapshot 强制校验仓内 containment 与目录类型，损坏 journal 失败关闭；POSIX/Node `prepare-next` 对软链根、扫描截断和未完成 Retire 统一阻断；经验载荷兼容 SHA-256 Commit，EVOLUTION 与 audit 严格执行字节上限，Retire 清理前逐工件重验 CAS。
- pending journal 恢复再按旧 Task 与 fingerprint 绑定 stale 快照，拒绝指向 `.cap` 根或其他 Task 快照；journal 采用 fsync 临时文件原子发布，并回收中断后遗留的空快照目录。
- 恢复扫描对子级软链与不可读根失败关闭，并将快照父级和 fingerprint 绑定到原 Task；损坏 EVOLUTION 在累计超限时正确报告 invalid/overBudget。
- Task 切换恢复进一步拒绝 snapshot 与活动目标中的软链、hardlink 和特殊文件，校验 journal 字段类型，并在原子写入前执行有界大小检查，避免半切换状态把仓外 inode 或不可恢复 journal 带入活动态。

## 0.12.3

- 修复 `.cap` 知识生命周期：严格 Retire 必须记录可验证的同步处置，只有脱敏历史索引进入 Git，避免本地经验长期不可见或被误报为已同步。
- Evolution 改为有耐久索引证明保护的 50 条活动窗口，新增只读 `knowledge-audit` 与 pending/local/needs-harvest 历史侦察。
- Task 切换阻止未 Retire 的完成态；tracked 活动态迁移改为显式、ignore 覆盖校验和临时 Git index 原子替换。

## 0.12.2

- Codex 的 Capital Agent MCP 从强制启动迁移为可选启动，平台暂时不可达时不再阻止整个会话和普通对话；安装与升级幂等迁移历史 `required=true`。
- Doctor 将会阻断会话启动的强制 MCP 配置判为失败并提示升级；团队模式仍在每个研发任务入口主动检查 MCP、尝试平台握手，缺失时进入 `restart_required`，禁止静默默认本地。
- `local_fallback_explicit` 从 Task + 分支进一步绑定当前运行会话；新会话、Task/分支变化或 MCP 恢复加载时自动失效并重试团队模式，避免一次本地选择长期残留。

## 0.12.1

- 新增 `cap-execute run --compact` 模型输出投影：成功态只返回 Gate、结果哈希、字节数和 Artifact 引用，默认输出与既有 `--json` 保持兼容。
- 命令失败、超时、输出超限或源码漂移自动返回 `full-fallback`，携带脱敏且有界的头尾诊断；无分隔符的超长单行使用明确的安全投影，避免截断边界泄漏凭据。
- 公开入口增加测试、构建和 Git 输出预算纪律；完整执行证据与 Gate 语义不变，mock A/B 固化决策等价和至少 50% 的正常日志缩减门槛。

## 0.12.0

- 新增 `cap-status --compact` 决策投影，保留安装、平台、仓库、Task/Action、Outbox、边界、纠偏、Push 与下一动作；默认完整 JSON 和文本输出保持兼容。
- 阻断、Server 纠偏、未知 blocker、Outbox 阻塞或无归属事件自动返回 `full-fallback`，避免轻量模式隐藏新协议或异常证据。
- 公开 `cap` 入口改为按复杂度和阶段懒加载：L1/L2 使用最小协议，高风险或未知分类升级完整 `cap-flow`。
- 增加本地 mock full/compact A/B 回归，校验决策签名等价、风险态完整回退及平均 JSON 字节数至少下降 50%。

## 0.11.4

- 同步 GitHub 首页的最新版本章节与插件版本，避免版本文件已升级但 README 仍对外显示 v0.11.0。
- 隔离验证确认旧版安装清单会产生 `version_drift` / `upgrade_local_skills`，重写安装清单后收敛为 `current`。

## 0.11.3

- 团队模式为 Codex 安装原生 Streamable HTTP MCP，用 `http_headers_helper` 动态读取本机 `x-user-key`，不再把 Codex 连到无远程身份的本地 STDIO Server。
- 安装/升级幂等迁移旧版 Codex stdio 条目，保留其它个人配置；Claude/Cursor 继续使用兼容的 stdio 远程代理。
- Doctor 显式区分 HTTP、旧版远程 stdio 和错误本地 stdio，并携带用户身份真实执行 MCP `initialize` / `tools/list`。

## 0.11.2

- 新增受控 Push 候选交付入口：绑定 fetch/push URL、Task、branch、Commit 与授权指纹，依次执行 Push、同目标远端 ref 精确回读、候选登记、CI refresh 和 canonical Task 回读。
- 候选交付改用远端实时 ref 作为真值，失败路径不进入 Outbox；候选已接受但后续刷新失败时返回可重试的 partial 结果。
- 验证证据必须绑定候选 Commit：字段别名重复即拒绝，失败或畸形退出码不可声明 PASS，必须存在成功命令且命令和环境仅上传哈希，质量资产只能作为补充；canonical 回读必须确认同一 Task 与候选。
- Push 前强制校验非空 Task 身份，成功后安全刷新本地远端跟踪分支；远端漂移与 Git 错误只返回脱敏摘要，拒绝 HTTP userinfo 及 URL query/fragment，同时兼容标准 SSH 用户名；本机 Test Provider 如实声明 `public` 网络区。
- `local-only` 仓库策略优先于平台凭据检查，避免误报缺少 `x-user-key`，也避免生产 CLI 提前读取平台配置。
- canonical 回读兼容顶层与 `gates` 投影，并支持 SHA-1/SHA-256 Git 对象 ID，避免远端已写入后被客户端误报为 partial。

## 0.11.1

- 模型自动编排补齐机器可读 `nextActions` / `remediation`，失败、源码变化、锁中断和缺少命令都有可执行修复动作。
- 新 Task 默认要求本地 implement/test/release 执行证据；旧 Task 保持兼容。
- 执行器接入 `.cap/PROFILE.md` 命令、package/pack/prepare 发布入口及 Python、Go、Cargo、Maven、Gradle、Make 项目发现。
- 失败动作保留限长脱敏诊断，修复安装清单漂移提示与本地经验沉淀文案矛盾。

## 0.11.0

- 本地执行升级为无需账号/密钥的 local-observed v2：阶段契约、项目命令发现、doctor、独占执行与中断恢复；正常 `$cap` 由模型自动调用这些内部动作。
- cap-status 自动检查安装清单漂移并返回可执行升级动作，模型可先升级再继续当前研发阶段。
- cap-status 重验请求/bundle 的任务身份、版本、源码快照和结果；最新失败或中断不回退旧 PASS，不再信任独立 gate.json。
- 文档和独立评审保留各自证据要求；命令成功不替代业务验收，新增授权体系与生产隔离延后。
- Ontology 纳入安装清单与 Doctor；execution/release 纳入退场哈希归档；修复无活动 STATE 连续建任务的快照碰撞。
- 新增历史经验只读审计和公开升级指南，保留团队模式与旧任务兼容路径。

## 0.10.0

- 新增本地 Ontology 底座：严格 Schema、租户/项目/渠道/产品/协议版本隔离、来源 hash、有效期、内容准入及显式授权的冲突替代。
- 新增真实 `.cap` 只读导入、受限旧状态迁移、知识草稿来源绑定与 Agent 上下文 CLI；移除硬编码任务/阶段原型。
- 独立 receipt 按完整任务/代码/环境身份校验；知识不能赋予执行权限，本地 PASS 不能提升为 Server Gate。
- 集成 Skills 来源漂移锁、语义反例测试与两套真实支付任务的脱敏验证；未接通 Server 身份/Runner 适配器时默认无授权执行。

## 0.9.7

- README 新增自动升级命令：从 `~/.capital-agent/install-manifest.json` 读取 `sourceRoot`，无需手工填写源码目录。
- 分别提供团队模式与本地模式的 macOS/Linux、Windows PowerShell 升级和 Doctor 命令，避免模式误用。

## 0.9.6

- 收紧 fresh-context 独立复核报告格式：主流程统一写入并校验固定字段、Commit、三段工作区指纹和源码未变证据。
- 非标准状态词、缺失指纹或自然语言完成总结不能再升级为 `satisfied` / Review PASS。

## 0.9.5

- 为 L3/L4 与支付、安全、权限、跨仓、MCP、状态机等高风险改动增加 fresh-context 独立复核门：评审前自动启动恰好 1 个只读 Agent，隔离主会话判断。
- 独立报告绑定 source/base Commit、`cap-context-fingerprint` 和源码未变证据；`unavailable`、`failed`、`stale`、`invalid` 不得冒充 Review PASS。
- L1/L2 未命中风险信号的任务保持原有短路径，不启动额外 Agent；对抗 pass 复用同一独立 Agent，不重复 fan-out。

## 0.9.4

- 跨独立项目切换强制携带已审阅 outgoing 摘要，并将 incoming 落地与会话根替换组成可回滚事务，杜绝目录缺失造成的半切换。
- Task 初始化记录目标仓原有脏路径；Context Guard 对 `modify` 范围执行归属重叠门禁，阻止旧任务改动混入新提交。
- Task 状态切换在移动前检测已跟踪 `.cap` 活动态，失败时保持文件与 Git 状态不变，不再制造批量删除。

## 0.9.3

- 将项目本地 `.cap` 纳入需求确认、开发计划、编码实现、测试验证、代码评审和发布上线的必选前置，核对任务、分支、工作树、范围与门禁状态。
- 明确双模式经验闭环：团队/Server 模式使用 `enrich_context` / `record_experience`；显式本地模式不调用 MCP，改用并校验 `.cap/experience.md`。
- 交付前统一复核改动文件、`git diff --check`、`.cap` 证据、验证结果和提交范围。

## 0.9.1

- 放开同一聊天内的跨独立项目顺序开发：仍保持一个唯一可写主仓，但可通过显式 `cap-session-root.mjs switch` 切换。
- 切换时重新建立目标项目的 Task、Session、分支、HEAD、工作区指纹和验证证据；来源项目只通过带来源 Commit、待验证标记的交接摘要传递业务上下文。
- 同一远程项目的不同 clone/worktree 继续阻断；旧 `.cap`、Gate、Delivery、Outbox 和完成结论不能自动跨项目继承。
- 新增跨项目切换与同项目拒绝的对抗回归，保留切换失败时原主仓锁不变的安全边界。

## 0.9.0

- 新增 Windows 10/11 原生 PowerShell 安装、升级与 Doctor 入口，复用现有 Node 安装真值，不要求 WSL。
- Windows 支持 Codex、Claude Code、Cursor 的 Skill/MCP 配置、Git 交付、团队 Task 和知识闭环；新增 Node 版 branch/worktree、session-root、task-context 与新任务守卫。
- Windows 本机 Test Provider 明确为 `remote-only`，独立 Gate 交给 Server/Linux Runner；Doctor 显示 SKIP 而不伪造 PASS。
- Darwin/Linux 继续强制安装并检查本机 Test Provider，完整既有发布回归保持为升级硬门。

## 0.8.1

- 新增会话级 canonical Git root 锁：首次 `cap-status` 以用户打开的仓库建立唯一目标，旧 `.cap` 的 worktree、task-context 绝对路径和历史元数据只作校验，不能反向导航到 sibling worktree。
- `cap-status` 在读取错误仓 STATE/Outbox 前返回 `session_root_blocked`；`cap-context-guard`、`cap-guard`、Task 状态切换和 `prepare-commit-msg` 在阶段与提交边界再次复核。
- 增加 A/B 双 worktree 对抗回归：覆盖 B 的 STATE 与 B 完全自洽、路径别名、无稳定会话 ID 的兼容降级、锁目录软链和错误目录 Git Commit。

## 0.8.0

- 新增 `.cap/experience.md` 作为人和 AI 共读的唯一经验原稿；`task-context.md` 继续保存调用链和代码事实，生成器不再从 spec/STATE 自动猜经验。
- 经验原稿必须覆盖复用触发与检索线索、问题根因、失败做法、条件化决策、可执行行动、实现锚点、不变量、验证配方、适用前提、反例和失效信号。
- 质量门拒绝只有调用链、宽泛空话、缺失可观察验证结果、Commit/验证证据不一致、绝对路径、软链逃逸和敏感信息；失败时不回退旧式总结。
- 业务源码在 `changed_files` 中优先于 `.cap` 流程文件，避免知识摘要被流程元数据占满；幂等身份同时绑定 canonical 经验内容。
- 显式本地模式也生成并校验经验原稿，但不连接平台、不写 Outbox；Task 切换会隔离旧原稿，Retire 会把原稿纳入历史快照，并把召回线索和决策摘要写进只读索引供下一任务自动发现。
- 增加 25 个经验契约回归，以及 Task 切换和 Retire 生命周期测试；真实汇元支付案例可确定性生成包含定位、决策、验证与失效边界的结构化载荷。

## 0.7.3

- 新增确定性经验载荷生成器，从标准 `.cap` 规格、决策、验证与评审产物生成完整结构化经验，不再把高质量任务交给模型二次萃取。
- 证据不足时 fail closed，不调用旧式 LLM fallback 冒充可复用知识；结构化经验仍由同 Task、同 Commit 的 Server Gate 决定是否发布。
- 增加 Markdown 提取、缺证据、软链逃逸和敏感信息脱敏回归，并将生成器接入 Skills 结构门禁。
- 最终结果摘要排除 TDD RED 与零失败计数，避免被 Server 保守策略误判为交付失败；否定式验证和非 clean Review 不得生成 PASS。

## 0.7.2

- 平台可用时，客户端阶段、状态和下一动作真正以 Server canonical projection 为准，并把纠偏结果安全写回本地游标。
- 没有最终候选 Commit 与对应 Test Action 时不再误报“平台正在测试验证”；普通 Delivery 已由 Server 幂等接收时自动清理对应 Outbox。

## 0.7.1

- 新任务开始时主动运行只读历史侦察，一次定位相关历史分支、Commit、`.cap` 工程记忆与历史索引；不再先反问用户“以前是否做过”。
- 团队知识归因改为冻结快照、Server 实际注入台账与客户端采用声明三方交集；旧会话缺台账时保留兼容统计，但不再冒充精确采纳。
- 团队模式把 Task 冻结知识快照的最小文档 ID 集合返回给客户端，并在注入内容中显示实际知识 ID，让客户端能够明确反馈采用对象。
- 经验发布只接受同一 Task、同一 Commit 的 Server Gate 证据；客户端自报 PASS 仍可保存为 candidate，但不能直接成为 validated。
- 安装升级会迁移旧 `~/.codex/skills` 中确认属于 Capital Agent 的重复 Skill，目录保留在可恢复备份；Doctor 会阻止双版本继续伪装为正常。
- 增加真实 MCP 契约回归，覆盖 Task 创建返回 ID、知识注入标注 ID、Delivery 精确归因与快照外 ID 拒绝。

## 0.7.0

- 新增统一 `scripts/release-check` 发布门禁，在显式本地模式下覆盖结构、行为、并发、安全边界与补丁检查。
- 本地 Test Provider 改为最小环境、临时 HOME 与 fail-closed OS 沙箱；团队模式不再允许 STATE 文本自证 Server Gate。
- Outbox 增加仓库内原子锁、唯一临时文件、损坏阻断与软链 containment，并通过 40 进程并发回归。
- 持久本地模式的 post-commit 完全跳过平台与 Delivery Outbox；MCP user key 不再出现在子进程参数，仓库 URL 外发前统一移除嵌入凭据。
- 安装时记录源码 Commit、插件版本和受管理文件哈希，Doctor 可识别旧安装副本与文件漂移。
- 任务上下文加入 index、worktree、untracked fingerprint；Guard 统一从 canonical Git root 工作，子目录运行不再漏检。
- Retire 使用可重入的分阶段事务，snapshot、cleanup、index、leaf 与 backflow 中断后可幂等恢复；旧归档恢复会校验 Task、Gate、manifest 哈希、路径 containment 与清理白名单。
- 统一 Review → Release → Retire 顺序，Review PASS 不再把任务直接写成 done 而跳过交付收口。

## 0.6.6

- 团队模式新增 `restart_required` 客户端选择门：当前会话未加载 MCP 时，默认建议重启恢复团队链路，也允许用户明确选择本次本地继续，不再让升级问题把研发完全卡死。
- 新增一次性 `local_fallback_explicit`：不修改机器团队配置，仅当前任务跳过平台 Task、经验、Delivery、Server Gate 与 Outbox。
- 本次本地选择持久绑定当前 branch + Task，后续阶段和 Git Hook 共享同一判断；切换 Task 自动失效，避免 `post-commit` 误写 Delivery Outbox。
- `cap-status` 接收 `loaded / missing / unknown` MCP 运行时信号；显式本地模式继续可用，直接探测失败与客户端未重载不再混为同一种故障。
- 安装、升级和 Doctor 明确说明已打开会话不能热加载 Skill/MCP，要求完全重启客户端并新建任务，同时确认现有分支和工作区改动不会丢失。

## 0.6.5

- `record_experience` 增加稳定 `idempotency_key`：结构化经验由 Server 直接入库，旧客户端模型补全失败时降为 candidate，不再整条丢失。
- Outbox 的 `experience.record` envelope 与 payload 共享同一幂等键，恢复重放不会重复累计文档、harvest 事件或数据点。
- Delivery 增加 `knowledge_used_ids` 精确采用集合，只允许引用 Task 冻结知识快照；旧调用标记为 `coarse_legacy`，不得把整个快照当成全部采用。
- 经验结果证据关联来源 Task、后续 Task、实际使用文档、终态成功和首轮通过，支持验证“第一次踩坑，第二次避开”。

## 0.6.4

- 本地与团队模式保持同一最新基线：显式 `--local` 诊断不再被 Server 探测覆盖，未产生首个 Commit 的新仓库可用 `working-tree` 进入研发流程。
- macOS、Linux 与 Windows 的 Node.js 直连探测增加系统 DNS 解析降级；仍执行真实鉴权能力握手与 TLS 主机校验，不以端口连通伪造 PASS。
- Doctor 改为逐个调用 Codex、Claude、Cursor 配置中实际注册的 MCP command/args，旧路径损坏时明确失败，不再由当前 checkout 代测。
- `local-only` Skills、工具链和流程仓创建 Task 时使用 `evidence_only`，只登记普通 Delivery 与本地维护证据，禁止业务 Harness Candidate。

## 0.6.3

- 新增仓库级 `harness-mode`：真实业务仓使用 `server`，Skills、工具链和流程维护仓可声明 `local-only`，不再按 GitHub/GitLab 推断验证方式。
- `local-only` 仓库仍保留 Task、普通 Commit Delivery、本地验证、维护评审和经验闭环，但客户端确定性拒绝 Delivery Candidate 与 Server Test/Review Action。
- capital-agent-skills 自身标记为 `local-only`，避免再次被公司业务 Harness 当作测试项目。

## 0.6.2

- Task 创建因敏感测试元数据被策略拒绝时，客户端改为确定性移除具体配置值并仅重试一次；仍失败则硬阻断，不再静默降级后继续编码。
- `cap-status` 新增 `boundary_blocked`：STATE 与当前 branch/worktree 串台时停止旧 Delivery 补报和所有研发阶段，并返回结构化修复动作。
- 新增原子化 Task 状态切换：旧 `.cap` 活动态先保存到本地 stale 快照，初始化失败自动回滚，业务源码与 Git 状态保持不变。

## 0.6.1

- 修复从 Git worktree 运行 Doctor 时误报 Codex MCP 未注册：已安装的 Capital Agent MCP 可位于另一份有效 checkout，不再要求配置路径必须等于当前 worktree。
- 修复提交 Hook 与 `.cap` 二分策略冲突：允许 `STATE/spec/plan/verify/review` 保持本地忽略，同时继续阻止应跟踪的 `PROFILE/EVOLUTION/archive` 产物遗漏提交。

## 0.6.0

- 客户端改为消费 Server 的当前 Commit、Gate、Action、结构化阻塞和下一动作；平台与 STATE 冲突时明确纠偏，不再让本地游标覆盖业务真值。
- post-commit 永远登记普通 Delivery；最终候选必须绑定精确 repo、Task、branch、HEAD 与一次授权 fingerprint，并确认已推送和本地验证通过。
- 候选 Delivery 只允许在当前授权下实时发送，不进入历史 Outbox 自动重放；remote URL 凭据会在计算授权指纹前移除。
- 固化 Session/Task、local PASS/Server Gate、历史 Outbox/当前授权边界，并增加结构 lint 防止协议回退。
- 状态诊断展示部署 Commit、Schema revision 与 Task store mode，无法证明线上版本时不再宣称已部署。

## 0.5.1

- 收紧 Delivery 候选协议：普通开发 Commit 只登记交付事实，不再自动创建独立 Test Action；仅最终候选 Commit 以 `delivery_candidate=true` 进入 Test → Review 门禁链路。
- 明确候选 Commit 必须已推送到任务声明的远程分支，并保持同一 Task 内幂等补报，减少中间 Commit 造成的 Action 取消风暴。

## 0.5.0

- 新增显式本地安装、升级与诊断入口：`setup.sh --local`、`--local --upgrade`、`--local --doctor`，自动安装公开 Skill 与三种客户端激活规则。
- `CAPITAL_AGENT_MODE=local` 成为一等运行模式：主动跳过平台握手、Task / Session、MCP、Harness、Delivery、Experience 与 Outbox，不再把无 Server 用户误报为平台故障。
- 本地模式支持 Node.js 18+；接入 Server 的 MCP Runtime 继续严格要求 Node.js 20.18.1+。本地测试与评审保留为本地证据，不冒充 Server Gate。

## 0.4.9

- 新增任务入口“分支意图 Gate”：不再只检查是否直写主干，还会识别历史功能、维护、release、客户变体和其他 Task 分支；分支不匹配时要求新建、续用或切换基线，并记录 branch purpose 与 base commit。
- 新增提交出口“Commit scope Gate”：按必须提交、需要确认、明确排除分类完整脏区，保护既有改动和本机配置；回归测试、契约文档与共享配置按实际交付价值判断，禁止按目录一刀切或使用 `git add .` 一锅端。
- STATE 模板、开发计划、编码实现和结构校验同步新增两道 Gate 的持久字段与一致性检查。

## 0.4.8

- 直接 HTTP 探测不可用时不再误报平台 `network_error`，改为等待 Capital Agent MCP 做最终确认。
- MCP 连接成功会覆盖直连探测结果；只有直连与 MCP 都失败时才进入本地降级。
- 区分“执行进程无法直连”和“平台明确拒绝握手”，避免研发误判平台断网。

## 0.4.7

- 根 `.cap` 固定表示当前活动需求；新需求开始前阻止覆盖仍在执行或待退场的 Task。
- 完成需求按 Task 生成可校验历史快照和索引，只有同 Commit 的 Delivery 与 Server Gate 通过后才清理活动产物。
- 历史需求默认不全量注入 AI；续作通过父 Task 或精确索引按需召回，并重新核验当前代码。

## 0.4.6

- 修复 Node 18 下 `mcp-remote` 的 `undici` 启动失败：统一要求并自动寻找 Node 20.18.1+，三种客户端写入同一兼容 Node 绝对路径；不兼容时在覆盖 MCP 配置前 fail-closed。

## 0.4.5

- 新增 Cursor 一键适配：安装唯一 `cap` Skill、注册固定 MCP Runtime，并写入 always-on 研发规则；真实 Git 研发请求自动创建或绑定 Task，纯问答不上传。
- Cursor MCP 配置采用幂等 JSON 合并，只维护 `capital-agent` 条目，保留已有顶层字段和其它 MCP Server；配置损坏时 fail-closed，不覆盖原文件。
- Doctor 增加 `Cursor MCP` 与 `Cursor 自动进入 Cap` 真实配置检查。

## Unreleased

- Outbox 按当前 Task 投影活动待同步事件；显式切换 Task 时自动把可确定归属的历史事件原样归档到本地，不重放、不删除，历史元数据不再反复阻塞新任务。
- README 新增本地模式与团队增强模式：明确 Skills 无需 Cap Server 即可供个人、开源团队和其他公司使用，并分别说明安装方式、能力边界及接入 Server 后获得的统一 Task、中心知识库和独立 Harness Gate。
- 重构 README 产品表达：围绕 Agent 研发主线、可信门禁、持久状态和经验飞轮说明项目价值，精简内部字段与运行细节，同时保留完整安装、升级、诊断和使用入口。
- 更新 README 路线图：标记中心知识库统一出口、owner/runner 归因链路和文件预测 F1 数据契约已经落地，并把尚未完成的个人看板与服务端趋势报告拆成明确后续项。
- Codex MCP 注册改为幂等维护 `~/.codex/config.toml` 受管理区块，不再要求 Codex Desktop 用户额外安装或暴露 `codex` CLI；保留其它 MCP 与个人配置。
- MCP Bridge 改为 setup 时固定安装到本机运行时目录，Codex 启动时不再依赖 `npx`、GUI PATH 或临时联网下载；Doctor 真实执行 MCP initialize 与 tools/list，避免“已注册但不可用”假 PASS。
- 新增 `scripts/setup.sh` 作为统一安装入口，自动发现 PATH、Homebrew、Volta 与 NVM 的 Node.js；Shell 找不到 Node 时不再直接报 `command not found`，而是输出明确的 Node 18+ 修复方式。
- setup 以幂等受管理区块安装 Codex/Claude 全局自动激活规则：Git 仓库中的真实研发请求无需显式 `$cap` 即创建/绑定 Task，纯问答与讨论不上传；用户原有全局指令保持不变。
- 本地 Test Provider 在长测试期间每分钟续租一次，每次仅延长 5 分钟且总生命周期最多 10 小时；连续三次续租失败主动终止测试，避免失联进程无限运行。
- `setup --upgrade` 自动安装并注册按需启动的本地 Test Provider，凭证仅以 `0600` 保存于研发机，不再要求研发理解 Runner ID 或 Token。
- 本地 Provider 只领取当前用户显式指定的 Test Action，在独立 worktree 执行后物理清理；Server 强制 test-only，拒绝无 Action ID、跨用户和 Patch 认领。
- `setup --doctor` 新增本地 Provider 文件、凭证与 Server 鉴权探测。
- 新增开源发布安全门禁，阻止真实凭证、私网地址、固定身份和企业项目细节进入公开仓库。
- 将统一入口中的企业项目示例替换为通用占位仓库，避免项目与分支信息进入公开 Skill。

## 0.3.9 — 2026-07-27

- Harness Action 进入终态后强制同步刷新 STATE 与 Test/Review 阶段报告，旧的“等待 Commit、Action 未创建”描述必须被替换。
- 本地证据统一记录 Action、源 Commit、Provider 终态、Server Gate、机器分类和解除条件；`ENV_BLOCKED` 不得被写成代码失败或 PASS。
- Test Action ready 后自动唤醒本机已注册 Runner，只领取 Harness Action 并继承本机 Maven/npm/SDK 环境；本地 Provider 不可用时不再回退到 Server 猜测研发环境。

## 0.3.8 — 2026-07-27

- 增加精确 Commit 的 Push 门禁：当前 HEAD 未在上游分支可见时明确提示远程、分支和 Commit，授权后连续执行 Push、当前 Delivery 与 Test Action。
- 当前 Task 主线与历史 Outbox 完全解耦；历史元数据补报不再阻塞当前测试与评审。
- Harness 预检错误按 Commit 未推送、仓库认证、分支缺失、Provider 状态和验证命令缺失分类展示；Test 成功后自动接力只读 Review，不再要求用户重复输入“继续”。

## 0.3.7 — 2026-07-26

- 为所有外部系统集成增加四条跨项目安全硬门：环境选择 fail-closed、配置作用域不升级、真实调用显式启用、新配置默认不产生流量。
- 编码与 Review 在命中外部系统或环境配置时共享同一组不变量；支付渠道的表、枚举、字段和接口仍留在专项 Skill、项目画像与经验层。
- 增加结构回归，防止通用角色卡丢失不变量或混入具体项目字段。

- 修复已完成父 Task 的后续任务接续：`cap-status` 自动解析活动 follow-up Task，强制新建 Skills Session、按本轮刷新验证命令，并避免把父 Task 的最后 Commit 误补报到 follow-up。
- `$cap` 握手新增平台 Action 接力：按仓库/分支自动认领 Review 或验证工作项，完成后回写统一证据并由 Server 自动重算 Gate，不再停在“等待 Review”。

## Unreleased

- 经验沉淀携带 Task/Commit，由 Server 根据同 Commit Gate 自动生成可信验证判定；`cap-status` 读取平台 Task，避免本地 STATE 陈旧时仍显示“测试验证”。
- 客户端 Doctor 升级为能力握手，验证身份、Task 写入、Commit 对账与 MCP 注册状态。
- 项目治理新增兼容原 Hook 的 `post-commit` 自动补报；网络失败写入本地待发送队列，并在下一次 `$cap` 状态检查时自动重试。
- Delivery 协议支持知识直接采用、修改采用、未采用与误导反馈，供平台计算真实采纳率。

## Unreleased

- 拆分代码交付与环境验证门禁：开发/测试分支允许在 `ENV_PENDING/ENV_BLOCKED` 时推送，受保护分支仍要求完整 verify/review gate。
- `cap-status` 增加本地 HEAD、upstream HEAD 与 `delivery-head` 对账，自动暴露 IDEA、人工或其它 Agent 产生的未登记 Commit。
- 已选择安装的 Capital Agent `pre-push` Hook 会在治理安装器运行时自动升级到最新门禁语义；非 Capital Agent Hook 不会被覆盖。

## 0.3.6 — 2026-07-23

- 新增确定性 `cap-status.mjs`：一次检查平台配置与身份、Git 仓库、Task/Session、当前阶段和下一动作。
- `$cap` 开场强制输出客户端握手快报；MCP、身份或平台失败时明确进入本地降级，禁止静默丢失平台闭环。
- Artifact 和 STATE 不再被视为流程终点；无人工门禁时，同一会话必须按下一动作继续执行。
- 增加握手、旧阶段归一、门禁停留和产物驱动下一步的回归测试。

## 0.3.5 — 2026-07-21

- Codex 与 Claude 的技能列表只安装唯一入口 `Cap`；经验闭环、内部编排器及七个研发阶段继续保留，由 `Cap` 按意图和复杂度自动调用。
- 升级安装会安全清理旧版本遗留且仍指向本技能包的内部阶段软链接，不删除用户目录或其他来源的同名 Skill。
- 同时清理已从源码退场的 `cap-map`、`cap-shape`、`cap-build`、`cap-verify` 历史软链接。
- 统一公开入口说明：用户只描述要完成的研发工作，`Cap` 自动选择必要步骤并在真实编码会话中执行经验闭环。

## 0.3.4 — 2026-07-21

- 经验生命周期明确为 `candidate → validated → promoted → deprecated`；promoted 要求至少两个不同 Task 证据和管理员批准，deprecated 支持原因与替代关系且不再注入。
- Review finding 蒸馏改为至少 3 个不同 Task/Run，同一轮多个 finding 不重复计数。
- 同一问题与解法使用稳定 fingerprint 去重并累计证据；外部 Skill 必须记录 URL、版本、License 和 fixture/验证引用。
- 指标语义纠正：旧 `reuse_rate` 仅作曝光率兼容，明确新增曝光率、采纳率和误导率。

## 0.3.3 — 2026-07-21

- `record_experience` 改为提交结构化问题、解法、适用条件、反例、证据引用和结果，不再把文件路径摘要等同于经验。
- 未验证或旧客户端产生的内容只能进入 candidate draft；只有带 PASS 证据的经验才能发布并注入当前项目。

## 0.3.2 — 2026-07-21

- 增加 `cap-context-guard`：进入计划、实现、测试、评审或发布前，确定性检查任务调查的 intent、branch、HEAD 与路径证据。
- 增加临时 Git 仓库行为 fixture，证明仅有 PROFILE 不可进入计划、代码变化会使调查过期、缺少测试证据会阻断流程。

## 0.3.1 — 2026-07-21

- 增加强制可见进度协议：每个阶段明确“当前、正在做、完成条件、下一步”，长操作与阶段交接持续播报真实进展。
- 增加任务级代码侦察协议：每个新任务必须从当前仓库代码建立 `.cap/task-context.md`，项目画像只作为搜索索引。
- 七个阶段 Skill 均强制加载两份共享协议，并增加结构回归防止后续绕过。

## 0.3.0 — 2026-07-21

- 阶段协议统一为 `understand → define → plan → implement → test → review → release`。
- Skill 本体同步改名为 `cap-understand`、`cap-define`、`cap-implement`、`cap-test`，不再保留难理解的旧 Skill 名。
- 新生成的 `.cap/STATE.md`、Skills Session、Task Artifact 与平台事件只写新阶段 ID。
- `map/shape/build/verify` 仅作为旧任务读取兼容值，读取后立即归一化，不再继续传播。

## 0.2.1 — 2026-07-21

- 将 `$cap` / `/cap` 明确为研发唯一公开入口，用户无需理解内部阶段名。
- 新增“项目了解、需求确认、开发计划、编码实现、测试验证、代码评审、发布上线”直白动作词，并支持 `/cap 需求`、`/cap 开发`、`/cap 测试` 等表达。
- `cap-shape`、`cap-build`、`cap-verify` 等名称降为内部兼容 ID，保留历史 STATE、平台事件和旧客户端兼容性。
- 增加公开入口词汇回归校验，防止后续文档再次把内部阶段名暴露给研发。

遵循语义化版本。格式参考 Keep a Changelog。

## [0.2.0] — 2026-07-21

### Added
- 新增 L1–L4 研发复杂度路由：小改动使用精简流程，中高风险与生产发布保留完整 map、shape、plan、build、verify、review、release 门禁。
- `PROFILE.md` 新增 `Verification environment` 项目验证环境画像，记录运行时、执行区域、依赖仓库、Secret 引用、可组合服务、企业服务、确认缺口和权威验证阶段；禁止记录密钥明文。
- `cap-verify` 新增 `PASS / CODE_FAILED / ENV_BLOCKED / INCONCLUSIVE` 四类验证归因，环境与依赖问题不再伪装成代码失败。
- Skills 交付证据新增当前 Commit、UTC 执行时间、实际命令与 exit code、质量资产 ID 和脱敏环境指纹，供平台判断证据新鲜度与可信度。
- 新增复杂度路由与 Git Hook 回归测试。

### Changed
- 提交包含业务代码时，`.cap/STATE.md`、spec、plan、verify、review 等当前研发产物必须一并暂存；本地 exclude 或 ignore 隐藏 `.cap` 会阻止提交。
- Commit Hook 继续自动追加 `Task:` / `Session:` trailer，并明确区分“本地已提交”和“已推送、平台可见”。
- 平台只应采用与最新 Commit 匹配的验证证据，旧 Commit 的 PASS 不得替新提交放行。
- `cap-map` 会从 Dockerfile、CI、toolchain、依赖配置和测试文档建立初始环境画像，未知依赖显式记录为 `unknown`，不由 Agent 猜测。

### Fixed
- 修复 `.cap` 研发产物可能因只加入本地 `.git/info/exclude` 而未进入交付提交的问题。
- 修复 Skills 已生成 Task/Session 元数据，但提交说明缺少可靠关联 trailer 的交付断链风险。
- 修复复杂任务与小改动共用同一套重型阶段、导致流程成本过高的问题。

## [0.1.2] — 2026-07-19

### Added
- 普通编码请求自动进入 Task/经验闭环，无需显式 `$cap`；首次进入 Git 项目时静默安装兼容现有 Hook 的 `prepare-commit-msg`，自动把 Task/Session 写入 Commit。

### Changed
- 项目 Hook 不再强制 Commit 格式、不覆盖原 Hook，也不默认生成 GitLab CI 文件。

## [0.1.1] — 2026-07-19

### Added
- cap-flow 在阶段 HANDOFF 后通过可选 `record_task_artifact` 上报 `.cap` Artifact 元数据；仅包含相对路径、哈希、Git ref、阶段、状态和摘要，工具不可用时静默降级。

## [0.1.0] — 2026-07-09

### Added
- **cap 研发流程技能族首个版本**:纯文件 + git 的结构化研发流程,不依赖任何运行时,Claude / Codex 都能跑。
  - **1 driver(`cap-flow`,含 intake 需求树)+ 7 流程 skill**:map / shape / plan / build / verify / review / release。driver 负责 Orient → Route → Handoff,并内联需求树的分叉决策;机械树操作(Seed/Generate/Ingest/Coverage/Lint/Move/Retire)落在 `references/intake.md` + `scripts/intake.py`。
  - **角色卡透镜**:server-dev / client-dev / big-data / qa(baseline)/ architect / design / ai-readiness / skill-maintainer,由 `references/role-routing.md` 按改动 glob 路由加载。
  - **verify 三 checks**:`cap-verify/checks/{logic,journey,model}.md`——logic 基线恒跑,journey/model 按 surface 挂载(journey 含 Web/OpenAPI/App)。
  - **release 按部署目标组织**:`cap-release/targets/{container,static,vps}.md` + 晋级门引擎(dev→staging→canary→full)。
  - **语言包**:python / typescript / go / rust / java-spring / kotlin / swift,记录各语言的 lint/test/build 具体命令。
  - **状态目录 `.cap/`**:PROFILE.md / STATE.md / spec.md / plan.md / requirements/ / verify/ / review/ / archive/ / EVOLUTION.md,单写者纪律。
  - **可移植适配**:`references/runtime-adapters/codex.md`——AskUserQuestion→text_mode、Task 并行→Task-or-sequential 降级。
  - **硬门禁**:`scripts/cap-guard`(pre-commit 并发/边界防串台)、`scripts/validate-skills`(结构 lint)。
- **经验闭环 `harvest-experience`(本项目核心)**:骑在 CLI 上的 `注入 → 编码 → 沉淀`。会话首尾各调一次 `enrich_context` / `record_experience`,连 `capital-agent` 中心知识库,带 operator 归因。接入见 `skills/harvest-experience/references/setup-mcp.md`。
- **护城河改锚**:`references/evolve-loop.md` 与 `references/distillation-loop.md` 的沉淀出口指向中心知识库(不指向任何外部代码仓自更新环);`cap-verify/checks/model.md` 提供 F1 proof-of-value 钩子(接入 KB 后模型预测准确率的可观测回归)。
