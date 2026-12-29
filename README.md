# capital-agent-skills

把 Coding Agent 的需求、实现、测试、评审、发布和经验复用变成一条可恢复、可验证、可移植的研发主线。

<!-- release-version: 0.14.10 -->

[![CI](https://github.com/RainFlashPoint/capital-agent-skills/actions/workflows/ci.yml/badge.svg)](https://github.com/RainFlashPoint/capital-agent-skills/actions/workflows/ci.yml)
[![Release Check](https://github.com/RainFlashPoint/capital-agent-skills/actions/workflows/release-check.yml/badge.svg)](https://github.com/RainFlashPoint/capital-agent-skills/actions/workflows/release-check.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 公开状态与证据

当前候选版本：`v0.14.10`。版本单一事实源是 [`.claude-plugin/plugin.json`](.claude-plugin/plugin.json)；marketplace、README、CHANGELOG、Tag 与 GitHub Release 的关系由 `scripts/release-contract.mjs` 确定性检查。

公开证据按入口区分：

| 证据 | 能证明什么 | 不能证明什么 |
|---|---|---|
| 定向 Node/Python + `bash scripts/validate-skills` + `git diff --check` | 普通维护的受影响行为、结构和补丁卫生；按需补 E2E/eval | 全量发版门禁已通过 |
| `node scripts/node-test-runner.mjs` | 显式全量 Node 自查；逐文件显示进度、限制并发并设置单文件超时 | 发布前 40 次并发写入压力覆盖 |
| `bash scripts/release-check` | 正式 Skills 发版的完整本地门禁；默认不含压力测试 | GitHub 上已经运行或已经发布 |
| `node scripts/node-test-runner.mjs --stress` | 显式执行 Outbox 的 40 次并发写入压力覆盖 | 常规回归已通过 |
| GitHub Actions | 提交到 GitHub 后，各公开 runner 的真实结果 | 私有 Server/Harness 的状态 |
| Tag + GitHub Release | 某个公开 Commit 已按发布 workflow 建立版本关系 | 尚未创建的候选版本已发布 |

`v0.14.9` 支持同一会话连续处理多个仓库。直接描述需求即可，Agent 会根据文件和调用关系定位需要修改的仓库。只读参考不创建任务。各仓保留自己的任务、验证结果和提交记录，遇到歧义或改动冲突才询问。

`v0.14.8` 完成了 **Headless SDLC Harness 内核抽离** 与 **Trajectory → Evolution → Runtime 自进化闭环**：抽离零依赖的 `runtime/headless/runner-harness.mjs` 供本地 IDE 与无人值守 Runner 复用；默认采集脱敏任务轨迹并支持非阻塞上报至私有 Server `/api/evolution/skills-events`；支持运行时加载已验证的 Evolution Active Capabilities；补齐 SKL-001～SKL-008（负向信号、指标、知识对账、漂移控制、不可变版本注册表、历史重放、Converge Oracle、受控灰度/回滚）以及工厂级契约守卫与 4 并发有界全量回归。正式发布仍以目标 Commit、Tag、GitHub Actions 与 Release API 回读为准。

普通维护按影响面选择定向测试，例：修改版本契约时执行对应 Node 测试；修改 Python 工具时选择对应 unittest。测试文件需按实际改动替换，未涉及的语言无需运行：

```bash
node --test scripts/test-release-contract.mjs
python3 -m unittest scripts.test_contrast_check
bash scripts/validate-skills
git diff --check
```

只有用户明确要求本仓**正式 Skills 发版**交付时，才必须执行完整 `bash scripts/release-check`，详见 [发布流程](docs/releasing.md)。普通维护、行为变更、提交、推送或 `release` 阶段名不自动触发该门禁；相关 E2E/eval 按改动类型补齐。`.cap/PROFILE.md` 要求先显式选择定向命令，复用现有 `cap-execute`，不默认发现整库测试。

显式全量 Node 自查默认以最多 4 个文件并发执行，每个文件限时 900 秒，输出开始、完成、耗时和汇总；常规集合不含 `stress-cap-outbox.mjs`。每个子进程仍使用独立会话锁目录，避免共享状态串扰。只有修改 Outbox 并发、锁或测试编排器时，才额外显式运行：

本仓 canonical full Cap 证据使用 `node scripts/cap-execute.mjs run --stage test --test-scope full --timeout-ms 900000 -- node scripts/node-test-runner.mjs --timeout-ms 900000`；外层和单文件预算一致，避免长时间锁/恢复测试被错误分类为代码失败。

历史重放与 Skill 配对变体遵循 [SKL-006 replay contract](docs/contracts/skill-replay.md)：数据集必须是脱敏合成数据，注册到不可变版本路径，并在 baseline/candidate 的每个 case 上记录 artifact digest、结果、耗时和 safety 证据。重放 fixture 不得放入真实 `.evolution-data`。

配对结果由 [SKL-007 Converge Oracle](docs/contracts/converge-oracle.md) 评估；它要求安全和正确性硬门禁，显式报告样本不确定性，并把 verdict 绑定到可复现的 replay 与 artifact 证据。

发布候选的 shadow/canary 路由遵循 [SKL-008 rollout contract](docs/contracts/skill-rollout.md)：必须有 runtime 能力声明和独立批准，promotion 不修改 production default，rollback 始终恢复清晰记录的 baseline digest。

```bash
node scripts/node-test-runner.mjs --stress
```

该入口单独执行 40 次写入，最多 4 个活跃子进程，每个子进程限时 15 秒，整个压力文件限时 90 秒。

上下文准备复用已有检查点：Task、Session、Commit、阶段、源码与语义绑定、恢复事件和预算均未变化时，`prepareContext` 返回 `reused: true`，不重复生成 manifest、原子日志或恢复回执。绑定变化后重新校验并更新相应证据。

## 快速安装

### 本地模式（推荐先试）

本地模式不需要 Cap Server、账号或 MCP：

```bash
git clone https://github.com/RainFlashPoint/capital-agent-skills.git
cd capital-agent-skills
bash scripts/setup.sh --local
```

Windows 10/11：

```powershell
git clone https://github.com/RainFlashPoint/capital-agent-skills.git
Set-Location capital-agent-skills
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 --local
```

安装后完全退出并重新打开 Codex、Claude Code 或 Cursor，再在任意 Git 仓库中直接描述开发任务。已有客户端不会可靠地热加载新 Skill。

升级与诊断：

```bash
bash scripts/setup.sh --local --upgrade
bash scripts/setup.sh --local --doctor
```

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 --local --upgrade
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 --local --doctor
```

安装清单位于 `~/.capital-agent/install-manifest.json`。状态检查会区分：

- `current`：本地安装、源码、工作树和已知远端状态一致；
- `remote_update_available`：发现远端默认分支已有新 Commit，并在隔离临时图谱中证明可快进；
- `local_ahead` / `diverged`：本地默认分支领先或已与远端分叉，不会自动 pull；
- `branch_mismatch`：当前位于 feature 等非远端默认分支，不会把默认分支更新错误地拉进当前分支；
- `remote_default_unknown` / `remote_relation_unknown`：无法证明默认分支或祖先关系，升级失败关闭；
- `install_drifted`：安装清单与本地源码版本、Commit 或文件摘要不一致；
- `working_tree_modified`：源码目录有改动，自动升级会拒绝执行，避免 `pull` 混入或覆盖现场；
- `offline_unknown`：缓存过期且远端离线/超时，不阻塞普通研发，也不冒充 `current`。

远端检查使用短超时和 TTL 缓存，不会在每个普通任务中无限等待网络；缓存只保存成功观察到的 remote HEAD，超时或离线结果不会占用完整 TTL，网络恢复后的下一次检查会重试。若 `ls-remote` 返回的新 Commit 尚未存在于安装副本，祖先关系只在自动清理的临时 bare 仓中取证，不改安装副本的 refs、对象库或工作树。只有当前分支与远端默认分支一致、且本地 HEAD 可证明是远端 HEAD 的祖先时，`safeToUpgrade` 才为 true；升级显式拉取该默认分支并要求 `--ff-only`。

### 团队增强模式

已有私有 Cap Server 的团队可运行：

```bash
git clone https://github.com/RainFlashPoint/capital-agent-skills.git
cd capital-agent-skills
bash scripts/setup.sh --server "https://your-server"
bash scripts/setup.sh --server "https://your-server" --doctor
```

```powershell
git clone https://github.com/RainFlashPoint/capital-agent-skills.git
Set-Location capital-agent-skills
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 --server "https://your-server"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup.ps1 --server "https://your-server" --doctor
```

#### 常驻研发会话自动经验采集（可选）

团队模式下可开启轻量后台常驻采集器，自动从本地 Codex CLI / Claude Code 研发会话中提取可复用的排障与避坑经验。采集器**零硬编码任何企业域名**，白名单由 Cap Server 通过 `/api/experience/harvester/config` 动态下发；非 Git 目录、个人仓库与非研发闲聊会在本机直接跳过，敏感凭证在本机脱敏后再交由服务端模型提炼入库：

```bash
node scripts/cap-session-harvester.mjs --once            # 单次试跑验证
node scripts/cap-session-harvester.mjs --install-daemon  # macOS 安装后台常驻（每 5 分钟增量扫描）
node scripts/cap-session-harvester.mjs --status          # 查看运行状态与最近统计
node scripts/cap-session-harvester.mjs --uninstall-daemon
```

从 `0.14.10` 起，日常研发入口和安装诊断会自动核对已链接的 Codex、Claude、Cursor 托管规则。即使代码已经最新或命中版本缓存，旧规则也会自动更新，新会话生效。内容一致时不写文件。离线时只有本地安装清单与源码一致才会更新。

自动检查保留个人指令、登录、MCP 和运行模式。Skills 仓库有未提交变更、安装来源不匹配时跳过。客户端标记残缺或重复时保留原文并报告。需要手动排查时，仍可在安装仓库的干净主干上执行以下命令。

```bash
git pull --ff-only && node scripts/setup.mjs --refresh-rules
```

已有安装切换 Server 地址或原地重注册（拉取最新主干后**不加 `--upgrade`**）：

```bash
git fetch origin && git checkout main && git pull --ff-only
bash scripts/setup.sh --server "https://your-server"
bash scripts/setup.sh --server "https://your-server" --doctor
```

> 说明：
> - `--upgrade` 仅在本地落后于远端默认分支（`remote_update_available`）时执行自动 `--ff-only` 拉取；本地已是 `current` 或源目录变化（`install_drifted`）时，直接运行不带 `--upgrade` 的 `setup.sh --server ...` 即可完成重注册与清单刷新。
> - 安装或升级后请**完全退出并重新打开** Codex / Claude Code / Cursor，已有会话不会热加载新 Skill 与 MCP 配置。
> - 个人开发机只需保留 `setup.sh` 自动配置的 MCP 与按需 `test-only` 本地 Test Provider；自动改码与提 Draft MR 由团队托管的集中式 Runner 统一承担，无需在个人机常驻旧版 loop-runner。

团队模式需要服务方提供地址和访问权限。Server/Platform 源码、托管服务和账号不包含在本开源仓库中；详见[本地与私有平台边界](#本地模式与私有-serverplatform-边界)。

## Cap 能拦住什么

Cap 不替 Agent 做所有判断；它把容易被聊天摘要、旧证据或仓库串台掩盖的风险变成显式门禁：

- 错仓库、错分支、错 worktree 或旧 Task 继续写入；
- 需求、计划、测试面或外部操作边界缺失；
- 旧 Commit 的 PASS 被串到新 Commit；
- 本地 PASS 被描述成 Server Gate PASS；
- 高风险改动缺少 fresh-context 独立复核；
- 上下文恢复后继续沿用已失效授权；
- 历史经验与本次规则冲突却未说明范围和决策；
- 发布版本、Tag、Release、README 与 CHANGELOG 互相漂移；
- 工作区有改动时自动 `pull`，或离线时错误显示“已是最新”。

简单任务走短路径；发布、安全、数据、外部接口和大范围改动保留完整调查、计划、验证、评审和交付证据。

## 本地模式与私有 Server/Platform 边界

| 能力 | 本地开源 Skills | 私有 Server/Platform |
|---|---:|---:|
| 结构化研发主线与 `.cap/` 状态 | ✓ | ✓ |
| 本地测试、评审、发布门禁 | ✓ | ✓ |
| 本地经验原稿与历史索引 | ✓ | ✓ |
| 统一团队 Task / 看板 | — | ✓ |
| 中心知识库与跨成员归因 | — | ✓ |
| 独立 Test / Review Harness Gate | — | ✓ |
| 托管运行状态与组织权限 | — | ✓ |

本地证据永远只称 `local-observed`。只有私有 Server 针对同一 Task、同一 Commit 返回独立 Action/Gate，才能称为团队 Gate。

本仓不会发布私有 Server 源码、内部地址、凭据或客户数据。可公开的产品截图/录屏需要维护者另行提供并脱敏；当前只维护[素材占位与拍摄边界](docs/private-platform-evidence.md)，不虚构未提供的界面。

## 测试与评测

### CI 拆分

- `Fast PR gate`：版本契约、结构 lint 和关键可信边界回归；
- `Node regression`：全部 `scripts/test-*.mjs`；
- `Python regression`：全部 `scripts/test_*.py`；
- `Portability`：Linux、macOS、Windows 的真实 Node/CLI 可执行范围；
- `Release Check`：每周与手动触发的完整 Linux 发布门禁；
- `Publish Release`：仅 `v*` Tag 触发，先校验版本/Commit，再创建 GitHub Release。

Windows runner 不执行 Bash-only 门禁，也不把模拟结果宣传成原生平台验证。

### 本地端到端 fixture

```bash
node examples/e2e-local/run.mjs
```

它在临时 Git 仓库中真实覆盖 `current → remote_update_available → working_tree_modified`，不访问私有 Server，也不修改用户项目。

### Agent/eval 基础框架

```bash
node scripts/eval-cap.mjs --markdown
```

当前确定性核心场景覆盖：旧 Commit 证据串用、错误 worktree、漏回归门禁、高风险独立评审、恢复后旧授权失效、历史规则复用。报告明确写出 `liveModel: not-run`；更多真实模型、宿主压缩和私有 Harness 评测见 [eval 文档](docs/evals.md)，没有运行的数据不会被填成成绩。

## 架构与案例

```text
用户目标
  ↓
cap（唯一公开入口）
  ↓
项目了解 → 需求确认 → 开发计划 → 编码实现 → 测试验证 → 代码评审 → 发布上线
  ↓                         ↑
.cap/ 持久状态、证据、检查点、历史经验
  ↓
本地 Git/CI，或可选的私有 Server/Platform
```

核心结构：

- `runtime/headless/runner-harness.mjs`：**轻量无头 SDLC Harness 内核**（本地 IDE 与无人值守 Runner 共享同一套分支/worktree 预检、Commit 绑定验证回执、Fresh-Context 独立 Review 门禁与经验/轨迹上报契约，零外部依赖）；
- `skills/cap-flow`：Orient → Route → Handoff 编排、需求树和共享方法论；
- 7 个流程 Skill：understand / define / plan / implement / test / review / release；
- `roles/` 与 `cap-test/checks/`：按改动面加载视角与验证方法，不增加流程阶段；
- `.cap/`：任务状态、规格、计划、执行、验证、评审、经验与语义检查点；
- `scripts/`：跨平台确定性门禁、安装、状态、发布和 eval 工具。

> 边界说明：`scripts/intake.py`、`scripts/board.py`、`DESIGN.md` 以及本地 `ontology/` 属于可选/历史兼容模块，不属于核心 SDLC Harness 最小依赖面；中央任务管理、知识治理与业务本体由独立 Server/Ticket 服务承载。

更完整的流程与恢复案例：

- [研发流程总览](docs/研发流程总览.md)
- [故障恢复手册](docs/故障恢复手册.md)
- [Ontology 语义底座](ontology/README.md)
- [本地效率升级说明](docs/local-efficiency-upgrade.md)

## 当前版本摘要

### `v0.14.8` 主要变更

1. **轻量 Headless SDLC Harness 内核抽离（`runtime/headless/runner-harness.mjs`）**：
   - 抽离零外部依赖的确定性 SDLC Harness 内核，本地 IDE 与远端无人值守 Runner 共享同一套分支/worktree 预检、Commit 绑定验证回执、Fresh-Context 独立 Review 门禁与轨迹上报契约；明确 `intake.py` / `board.py` / 本地 `ontology/` 为可选兼容模块，核心最小依赖面保持轻量干净。
2. **研发轨迹采集、负向信号与远程上报（SKL-001 / SKL-002 / Milestone 1）**：
   - `cap-execute` 默认输出脱敏、幂等、重试稳定的结构化任务轨迹（含任务级指标、负向信号事件与缺失依赖环境失败诊断），`cap-status` 透出本地历史对账提示。
   - 新增非阻塞远程轨迹下沉通道，团队模式下可同步上报至私有 Server `/api/evolution/skills-events`，不影响本地研发主流程。
3. **Evolution 能力运行时加载与知识对账（SKL-003 / SKL-004 / Milestone 3）**：
   - 支持运行时加载经校验的 Evolution Active Capabilities，并在轨迹中记录 `loaded_capability` 回执。
   - 新增本地历史 ↔ 中心知识库对账协议（receipt-first 崩溃恢复）及规则归属表 / 漂移控制检查。
4. **不可变版本注册、历史重放、收敛评审与受控灰度（SKL-005 ～ SKL-008）**：
   - 建立不可变版本清单注册表、合成脱敏历史重放契约（含 discovery/holdout 防泄漏与 holdout oracle 语义）、Capability 级 Converge Oracle（安全/正确性硬门禁）及受控 shadow/canary 灰度与回滚契约。
5. **工厂级契约守卫与全量回归加速**：
   - 测试阶段加入工厂级契约守卫（检查新增契约的生产引用与禁止 opt-in 安全开关）；常规全量 Node 回归改为最多 4 隔离子进程并发并明确 900 秒预算；修复旧 Task 快照引用漏检并收敛 `.cap` 垃圾清理计划。

`v0.14.7` 减少未引用上下文文件的重复存储，同时保留有效审计链；恢复继续保留完整回执、来源绑定与逐页校验。

`v0.14.2` 为运行完整 Node 与发布回归的 GitHub Ubuntu Job 安装并实际探测 bubblewrap，使 Linux CI 与本地 macOS `sandbox-exec` 使用同一“真实沙箱可用后才执行 Provider 回归”的门禁，不把沙箱缺失误报成业务回归失败，也不放宽 Provider 隔离要求。

`v0.14.1` 在 `v0.14.0` 的本地 `cap-test` 硬状态机上增加失败关闭的环境恢复通道：首次 full 的 canonical evidence 只有在确定性证明为执行器、依赖解析/网络/证书、沙箱/共享内存，或“manifest 已声明但尚未安装的 Node 外部依赖”时，才能显式授权同一候选、同一命令的一次恢复重试。首次失败证据与第二次 action 分开保留；代码/断言/未知失败、身份或源码漂移、第二次失败/超时/中断仍关闭该快照。候选 Delivery 只绑定真实 PASS 的 action，不因授权本身放行。

历史版本与完整变更只维护在 [CHANGELOG.md](CHANGELOG.md)。发布步骤见 [docs/releasing.md](docs/releasing.md)。

## 维护与安全

- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全报告：[SECURITY.md](SECURITY.md)
- License：[MIT](LICENSE)
