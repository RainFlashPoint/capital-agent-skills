# Agent/eval framework

`scripts/eval-cap.mjs` 是一个确定性基础框架：场景存放在 `evals/scenarios/*.json`，每个场景绑定一个真实 Node 回归或公开文件契约，结果可在本地与 CI 重复运行。

```bash
node scripts/eval-cap.mjs
node scripts/eval-cap.mjs --markdown
```

## 当前核心场景

| 场景 | 证据 |
|---|---|
| 旧 Commit 证据串用 | 语义检查点回归拒绝跨 Commit active evidence |
| 错误仓库/worktree | session-root 锁定后拒绝 sibling worktree |
| 漏回归测试 | release gate 必须保留 Node 与 Python 全量入口 |
| 高风险独立评审 | required review 缺失时阻断 release |
| 恢复后旧授权失效 | authorization 变化后旧 checkpoint 不可复用 |
| 历史经验复用 | 明确授权的规则替换携带原始 decision source |

输出中的 `liveModel.status` 固定为 `not-run`。确定性 PASS 不能代表某个模型在真实任务中表现优秀，也不能代表私有 Server Gate。

## 模型一致性审计

当怀疑调用渠道“掺水”或模型路由漂移时，使用 `cap-test` 的 `model / identity-audit` 子范围。审计固定
provider、入口、reasoning effort、上下文摘要、工具开关、输出预算和题集版本，至少跑一个结构化确定性题集、一个
目标能力题集，跨两轮独立会话比较交付率、结构正确率、目标质量和波动。原始输出、哈希、错误分类和工具事件必须
落盘。

审计输出三态（对应行为，不认证权重身份）：

- `CONSISTENT_WITH_BASELINE`：行为落在当前基线范围内；不等同于后端身份认证；
- `SUSPECTED_DRIFT`：有效样本中出现跨轮、跨题型的超阈值下降；
- `UNVERIFIABLE`：环境、认证、样本量、题集敏感性或基线校准不足以比较。

单一视觉题不能证明整体能力或永久底层能力；provider 失败、限流、超时、工具漂移必须和模型答错分开。详见
[`skills/cap-test/checks/model.md`](../skills/cap-test/checks/model.md) 的“模型一致性审计”章节。

### 已封装的参考材料与离线入口

- `evals/model-identity/dataset.json`：静态 SVG、动画 SVG、立方体滚动、区间相减四道题的冻结提示词；
- `cube-reference.json` / `interval-cases.json`：预声明确定性答案和 508 个代码用例，不是 508 道独立模型题；
- `observed-baselines.json`：2026-11-20 六型号、medium、两轮 120 次调用的脱敏探索性摘要，包含缺失契约及协议偏差；
- `scripts/model-identity-audit.mjs`：只比较落盘数据，无网络、凭据读取、模型调用或生成代码执行。

首次遇到模型疑虑先查询这些观测及当前环境；已存在的基线只匹配其记录的第三方渠道，不能自动匹配任意网关。
请求模型是检索键；provider、入口、effort、完整上下文摘要、工具策略、输出预算和题集 hash 必须独立核对。
未经校准的目视观测不转换成通用能力分数；此参考基线缺完整契约且样本不足，因此不会被比较器直接升级为“符合”。

输入为 schemaVersion=1 的单模型记录。冻结基线还需 `calibration: {status: "calibrated", reference: "经审阅契约引用"}`。
当前记录使用相同结构；每轮保存有效/无效次数、原始证据引用、协议漂移及三项比例：

```json
{
  "schemaVersion": 1,
  "metadata": {
    "requestedModel": "example-model",
    "provider": "matched-channel-id",
    "entrypoint": "API",
    "reasoningEffort": "medium",
    "contextDigest": "sha256-of-reviewed-instructions",
    "toolsEnabled": false,
    "outputBudget": 16000,
    "datasetVersion": "sha256-of-frozen-dataset"
  },
  "rounds": [
    {"id": "r1", "validRuns": 10, "invalidRuns": 0, "protocolDrift": false, "evidenceRef": "local:r1", "metrics": {"deliveryRate": 1, "structuredAccuracy": 1, "targetQuality": 0.8}},
    {"id": "r2", "validRuns": 10, "invalidRuns": 0, "protocolDrift": false, "evidenceRef": "local:r2", "metrics": {"deliveryRate": 1, "structuredAccuracy": 1, "targetQuality": 0.8}}
  ]
}
```

示例比例是合成输入，不是实测分数。每项比例的分母、样本清单和评分方式须在 calibration 引用中预先定义，关键题型各轮至少五个有效样本。
比较器检查声明的计数/契约与跨轮方向，不验签、不替调用方读取/认证 evidenceRef；`inputEvidenceVerified=false`，不能用作 Server Gate。

```bash
node scripts/model-identity-audit.mjs --baseline baseline.json --current current.json --out report.json
```

读取本次观测集合时额外提供 `--model <请求型号>`。退出码：0=行为符合已校准基线，2=疑似退化，3=证据不足，1=输入或文件错误；
它们不等同于模型认证或研发发布 Gate。比较器保守使用绝对比例下降的 5/10 个百分点操作阈值（不是统计显著性）；单轮或单题型下降保留为无法判定。
无校准、缺元数据、每轮少于五个有效样本、超过 20% invalid 或协议偏差也会拒绝强结论。需要改变这些操作阈值时先修订和审阅契约及回归，不能按本轮结果临时放宽。

确定性验证：`node --test scripts/test-model-identity-audit.mjs` 或 `node scripts/eval-cap.mjs --id=model-identity-audit --markdown`。
通过它们只证明离线三态逻辑，没有重新调用任何 live 模型。手动执行代码题必须另有可信进程沙箱；仅靠 AST 检查/builtins 限制不足以隔离宿主。

## 后续真实评测清单

- 在至少两个公开 fixture 项目上运行完整 `$cap` 主线，记录首次通过率与人工修订次数；
- 用真实 Codex/Claude/Cursor 宿主事件验证上下文恢复，而不是模拟不可见 compaction；
- 在 Linux/macOS/Windows 的公开 runner 上观察安装、Doctor 与本地模式；
- 由私有 Server 运营方提供脱敏的 Test/Review Action 录屏或截图；
- 对历史经验复用收集同一知识 ID 的冻结快照、实际采用和最终 Commit Gate 链。

这些项在取得真实运行证据前保持待办，不填虚构分数。
