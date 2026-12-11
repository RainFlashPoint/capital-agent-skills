# 可见进度协议

任何阶段都必须让用户知道“现在在哪里、正在做什么、完成标准是什么、随后去哪”。这不是可选文案，而是研发执行契约。

新会话、可见恢复、长时间停顿、另一个会话可能已推进任务、状态查询或任何外部动作前，先执行 [`cross-session-truth.md`](cross-session-truth.md)：按事实领域刷新 Git、Server、Provider 与用户决定。旧聊天摘要、旧 STATE 和旧报告只能定位线索；相同源码树与同绑定测试证据可复用，不得机械重复全量门禁。

## 客户端握手（所有阶段之前）

先检查当前宿主是否实际暴露 Capital Agent MCP 工具，再运行 package 根的 `scripts/cap-status.mjs <target-repo> --json --mcp-runtime <loaded|missing|unknown>`。结合 `create_or_attach_task` 的真实结果，第一条状态必须包含：平台连接、仓库、分支、Task ID、当前阶段、下一动作。

`cap-status.mode=session_root_blocked` 用于防止不同仓库的 `.cap/STATE.md` 与 Task 串台：各仓始终独立读写各自的 `.cap` 与源码。若属于误读错误目录，停止读取并回到原仓；若用户在当前会话自然要求切换到另一仓库或 worktree 继续开发，**不要强迫用户重开新会话或手写交接摘要**，直接运行 `scripts/cap-session-root.mjs switch <源仓> <目标仓> --quick` 轻量切换主根并一句话告知即可，目标仓独立绑定自己的 Task/Session。仅当需要正式跨项目审计交接时才使用 `--handoff <outgoing.md>`。

Codex 的 Capital Agent MCP 使用可选启动配置：平台暂时不可达时允许会话和普通对话启动，但团队模式没有因此变成本地模式。每个新研发任务仍必须检查宿主 MCP 工具并主动尝试团队握手；Skill 不是常驻后台进程，不能靠心跳给已启动会话热插入缺失工具。

`cap-status.mode=restart_required` 是客户端选择门禁：团队模式配置已经落盘，但当前会话没有加载 MCP。此时必须显示“代码修改尚未开始 / 分支和工作区不会丢失”，并提供两个选项：重启后使用团队模式（推荐），或本次明确改用本地模式继续。用户选第二项后，以 `--allow-local-once` 重跑并获得 `local_fallback_explicit`；它只绑定当前运行会话 + 分支 + Task，不修改持久团队配置，不创建平台 Task、Experience、Delivery、Server Gate 或 Outbox。新会话、Task/分支变化或 MCP 恢复加载时该选择自动失效，必须重新尝试团队模式。用户尚未选择时不得继续，也不得静默本地化。

直接 HTTP 探测不是平台连通性的最终判据。`handshake.reason=direct_probe_unavailable` 只表示当前执行进程无法完成直连探测；当 MCP runtime 为 `loaded|unknown` 时必须继续用 Capital Agent MCP 确认，此时禁止向用户报告 `network_error`、平台断网或连接失败。MCP 成功后最终快报必须覆盖直接探测结果并显示“平台已连接”；MCP 已加载且两条通道都失败才进入离线执行。runtime 为 `missing` 时不探测、不发送，进入 `restart_required` 让用户选择重启或本次本地继续。

同时读取 `platform.outbox`。有待同步事件时必须展示：总数、可重放数、阻塞数和下一事件类型。属于当前 Task 的事件按 `scripts/cap-outbox.mjs replay-plan` 补报；历史 Task/旧 Session 事件必须先显示“等待历史元数据补报授权”，说明发送目的地与元数据类型，不能静默发送，也不能阻塞当前新需求。某条失败时记录 attempt/lastError，不得跳过依赖链，也不得把“已写入 Outbox”表述为“平台已完成”。

权限与风险拒绝必须使用真实错误归因。`create_or_attach_task` 因 `rejected due to unacceptable risk` 或敏感元数据策略被拒时属于特殊的可恢复入口：用 `scripts/cap-task-request.mjs` 将具体商户、公司、账号和凭据值替换为“仅本地配置”，保留业务意图与验证命令，串行重试一次；成功后继续，第二次失败则 `task_creation_blocked`，禁止降级后编码。其它 `approval required`、`not authorized` 或外部动作风险拒绝仍报告“需要用户授权该数据发送/外部动作”，不得猜测成工具超时、宿主卡顿或网络异常。多个外部写操作必须串行；首条被拒后立即停止同批无关调用。

`cap-status.mode=boundary_blocked` 是高于阶段路由的硬门禁。STATE 的 branch/worktree 与当前 Git 边界不一致时，不读取旧 Task 推断下一动作、不补报旧 Delivery、不进入任何研发阶段；先用 `scripts/cap-task-state-switch.mjs` 原子移动旧活动态到 `.cap/local-state/stale/<old-task>/...`，再为已经创建成功的新 Task 初始化 STATE。同一分支上显式开始新 Task 时，切换调用还必须传 STATE 中的精确旧 Task ID，禁止无条件覆盖。`stage=done` 必须先完成严格 Retire，切换脚本直接返回 `completed_task_requires_retire`。若活动 `.cap` 已被 Git 跟踪，默认拒绝；只有显式 `--migrate-tracked-active` 且所有路径已被 ignore 覆盖时，才用临时 Git index 缓存移除；替换真实 index 前必须持有 index lock 并以内容 CAS 检查期间漂移，失败保持真实索引、文件和现有 Commit 不变。移动或初始化任一步失败必须回滚并保持阻断，业务源码、暂存区和现有 Commit 不得被修改。

下一动作不是提示语。若 `status=in-progress` 且没有人工门禁，当前会话必须立即路由并执行该动作；只有 `gated/blocked`、不可逆操作或用户明确要求暂停时才能停下。Artifact 登记和 STATE 更新只是证据，不构成阶段完成。

精确 Commit 尚未推送是一个独立、可解释的人工门禁，不得混成“执行前检查未通过”：提示必须包含远程名、分支和短 Commit，并只询问一次是否允许推送。用户同意后，该授权在当前 Task 的同仓库、同分支、同 Commit 范围内连续覆盖 Push、Delivery 元数据回写和 Test/Review Action 创建；任一身份边界变化即重新授权。Push 成功后必须自动续跑，不让用户再次输入“继续”。

Server/MCP 返回预检失败时，优先展示结构化 `reason/preflight.code/detail/remediation`。至少区分 `source_commit_not_remote`、`repo_auth_failed`、`repo_branch_missing`、`provider_not_healthy/provider_at_capacity`、`verification_commands_missing`；不得统一翻译成“环境问题”或“执行失败”。

平台可用时，客户端只消费 Server 的 canonical projection：`currentCommit/currentGate/currentAction/blocker/nextAction`。平台状态与本地 STATE 冲突时，必须输出 `server_canonical_state_overrides_local_state` 并修正本地游标；Session finished、本地 PASS 或 Execution success 都不能越权把 Task 判定为 done。健康接口同时展示 `build.commit/schemaRevision/taskStoreMode`，无法证明运行版本时不得声称新逻辑已部署。

状态结论还必须按领域读取当前外部真值：远端 Git、PR、Tag、Release 读取实时 ref 或 Provider API，CI 与部署读取对应系统，用户授权与禁止回到原始消息和 `Current truth and decisions`。无法刷新就报告 `unknown/unverified`；不得因旧会话曾说“未发布、已开启、已完成”而继续执行。`conflicts: unresolved:<摘要>` 时只暂停受影响的外部动作，不覆盖或猜测用户决定。

阶段名称也属于 canonical projection，不从本地 STATE 猜。业务 Harness 只有在 Server 同时确认 `delivery_candidate=true` 与该候选的 Test Action 后，才可对外称为“平台正在测试验证”；此前统一显示“编码实现 / 等待形成最终候选”。直接探测不可用且 MCP 尚未返回 projection 时显示“等待 MCP 确认”，不复述本地 `test` 冒充平台阶段。`verify_only` Task 不受候选 Commit 条件约束，仍按 Server 验证阶段展示。

普通 Delivery 重放前先对照 Server Task evidence 的 `idempotencyKey`；同一事件已到账就确认并清除本地 Outbox，不再次 POST。候选 Delivery 不参与该自动确认或历史重放，仍受当前 Push 授权约束。

“准备执行”“接下来调用”或一份执行计划不算执行证据。外部操作预检通过后，必须在当前会话真实调用可用工具并取得可观察结果，再以脱敏的命令/请求标识、状态码、终态或错误归因更新验证产物与 STATE；工具不可用或调用失败则据实标为 `ENV_BLOCKED` / `INCONCLUSIVE`，不得停在口头承诺或伪报完成。

## 阶段进入

开始实质工作前先发一条简短状态：

```text
当前：<对外阶段名>
正在做：<本阶段马上执行的 1-3 件事>
完成条件：<本阶段出口证据或门禁>
下一步：<通过后进入的对外阶段名>
```

不得只说“开始处理”“继续执行”，也不得只报告内部 ID。

## 执行中

完成一个有意义的证据批次后更新一次：

```text
已完成：<已获得的事实或产物>
正在做：<当前动作>
随后：<紧接着的动作>
```

以下情况必须更新：

- 连续工具执行接近 60 秒；
- 从代码调查转入写规格、编码、测试或评审；
- 发现范围变化、画像漂移、环境阻塞或需要用户决策；
- 长测试、构建或远程执行开始与结束。

不要逐文件播报，也不要用空泛进度百分比。更新必须包含可核验事实。

## 阶段交接

阶段结束时明确报告：

```text
本阶段结果：<PASS / GATED / BLOCKED + 一句话原因>
新增证据：<产物路径、测试结果或关键代码事实>
下一步：<下一阶段将做什么；若不能继续，说明解除条件>
```

同时把相同语义写入 `STATE.md` 的 status、gates 和 next-action。聊天提示与状态文件冲突时，以真实证据修正两者，不能静默跳阶段。

若阶段由 Harness Action 执行，终态还必须同步刷新对应 `.cap/verify/*.md` 或 `.cap/review/*.md`。STATE、阶段报告和聊天必须引用同一个 Action、Commit、Provider 结论与解除条件；禁止报告仍写“等待 Commit/Action 未创建”，而 STATE 已记录 Action 阻塞或成功。
