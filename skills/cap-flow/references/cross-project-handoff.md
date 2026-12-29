# 多仓研发与可选的正式交接

同一项目不同开发者通过 Git 共享的 `.cap/HANDOFF.md` 使用 [`team-git-handoff.md`](team-git-handoff.md)，不是本页的 A→B 项目切换摘要；两者都只能提供待核验线索。

从当前需求、工作目录、涉及文件和代码调用关系判断改动落点。无需用户报仓库名或手动切仓。只读参考可直接查看，不登记为开发目标。对任务所需的每个独立仓库分别运行 `scripts/cap-status.mjs`，按实际 Git 根目录各自创建或续接 Task/Session，分别验证、提交和回写。回到先前仓库时复用该仓任务。旧 `.cap` 路径只用来核对，不能替用户选仓。仅当目标仍有歧义或已有改动归属冲突时再询问。

例如，改一个接口并同步修正调用方时，先从调用点找到接口定义。两边确实需要改动时，各在自己的 Git 目录执行入口检查。验证调用方时可以直接返回，无需摘要或再次绑定。仅为理解接口而查看的仓库不写入 `.cap`，不执行其脚本、Skill 或 Hook。

若同一远程项目有多个 clone 或 worktree，先根据任务和分支确定副本。确实需要迁移工作目录时，可由 Agent 使用兼容的 `cap-session-root.mjs switch <A> <B> --quick`，然后重新检查目标。该操作和下面的正式交接都会替换整个登记列表，不用于日常跨仓开发。

## 需要审计记录时的正式交接

切换前由当前 Agent 在来源仓生成一份简短交接摘要，先写入 A 的 `.cap/handoff/outgoing/`；主仓切换成功后，再把同一份脱敏摘要放入 B 的 `.cap/handoff/incoming/`。两处都属于本地活动态，不提交到业务仓。每条事实都带来源：

- 业务目标与未完成问题；
- 跨项目接口/数据契约和依赖关系；
- 来源项目、来源分支和精确 Commit；
- 需要目标项目重新确认的文件、符号和验证动作；
- 明确标记 `confirmed` / `to-verify`，以及失效条件。

交接摘要是**线索，不是事实**。目标项目必须重新侦察代码并刷新自己的 `task-context.md`；不能继承来源项目的 Task、Session、Gate、测试 PASS、Review PASS、Delivery 或 Outbox。

## 正式交接步骤

仅在确需移交项目上下文时由 Agent 执行。

1. 记录 A 的当前状态；未提交改动不搬运、不自动提交。
2. 使用 package 根 `scripts/cap-session-root.mjs switch <A> <B> --handoff <A>/.cap/handoff/outgoing/<name>.md`，把已审阅摘要原子复制到 B 后再切换可写主仓。摘要缺失、冲突或复制失败时保持 A 为主仓。
3. B 重新创建/绑定自己的 Task 和 Skills Session，重新读取 B 的 `.cap` 和代码事实。
4. 交接摘要只作为 B 的侦察输入；所有验证、提交和回写只发生在 B。

目标 Task 初始化时会记录 B 当时已有的非 `.cap` 脏文件。任务侦察声明的 `modify` 路径与这些旧脏文件重叠时，编码门禁必须停止；只能续接旧任务、先形成明确基线 Commit，或改用干净 worktree。不得用“只 add 文件名”冒充改动归属隔离。

若 B 的 `.cap/STATE.md`、`spec.md`、`plan.md`、`verify/` 或 `review/` 已被 Git 跟踪，Task 状态切换不得把它们移动到 ignored `local-state`。先显式完成一次仓库 `.cap` 生命周期迁移；失败时原文件和 Git 状态必须保持不变。

最小摘要结构：

```text
source: <来源仓稳定身份：remote:<host>/<path>，无 origin 时为 local:<sha256>> @ <branch> / <full commit>
target: <目标仓稳定身份：remote:<host>/<path>，无 origin 时为 local:<sha256>>
intent: <为什么切换>
confirmed: <来源仓已由具体文件/符号证明的事实 + 相对证据路径>
to-verify: <目标仓必须重新核对的假设、接口和版本>
scope: <目标仓允许参考的相对路径/符号范围>
target-work: <只属于目标仓的预期修改与验收动作>
invalidates-on: <来源 Commit、接口、范围或环境变化时失效>
non-transferable: Task / Session / Gate / Delivery / Outbox / PASS
summary-sha256: <去除本行后的规范化摘要文本 SHA-256；目标仓仅将其作为待核验完整性线索>
```

`summary-sha256` 不是签名或平台凭证；缺失、错误或无法安全读取的摘要必须被报告为 invalid/跳过。`switch` 会用与召回端相同的解析器核对完整来源 Commit、当前来源分支/仓库身份和实际目标仓身份，任一不一致都在切换前失败。即使 hash 正确，目标仓也只能展示 `pending verification` 线索，不能把它升级为事实、授权、Gate、PASS 或平台知识。

普通多仓研发不读写交接文件。同一项目的不同副本不使用正式跨项目交接。

## 安全不变量

- 仅登记当前任务所需目标。`cd`、历史索引、旧绝对路径、提交和退场检查都不能自行登记。
- 切换后旧 Task/Session 的事件不能进入新项目 Outbox；历史事件仍按原项目边界保留。
- 目标项目的 `HEAD`、branch、工作区指纹和验证命令必须重新建立；来源项目的证据只能作为待验证参考。
- 如果正式交接失败，保留原有登记。
- Codex 界面可能显示启动目录。文件和命令操作均使用此次任务在对应仓库核验的 Git 根目录。
