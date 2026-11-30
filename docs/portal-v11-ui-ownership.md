# Portal V1.1 · Skills 工作区归属契约

这份契约说明 `capital-agent-skills` 在 Capital Agent Unified Portal V1.1 中的边界。

## 结论

`capital-agent-skills` 是可移植的 CLI / MCP 研发协议仓库，不包含 Web 路由、React/Vite 页面或浏览器静态资源。因此它不重复实现 Portal 页面。Skills 的“研发执行”工作区由 `capital-agent-server/web` 承载，Server 通过真实 Task、Session、Delivery、Test/Review 和经验 API 展示 Skills 产生的研发事实。

## 原型页面映射

| V1.1 原型能力 | UI 归属 | Skills 真实数据来源 | 接入状态 |
| --- | --- | --- | --- |
| 研发执行首页 / Overview | Server `/tasks` | Task API、运行环境摘要、事件摘要 | 已有真实入口 |
| 我的工作 / 当前会话 | Server `/tasks`、`/tasks/session/[id]` | Skills `.cap/STATE.md`、Session 与事件 API | 已有接口，需逐页视觉验收 |
| 跨系统流转 | Server `/overview` 与后续聚合页面 | Task Delivery、Experience Usage、Ticket/Evolution 事件 | 聚合 API 待接入，必须保持空态 |
| 研发任务详情 | Server `/tasks/[id]` 及详情子路由 | Task、Commit、Delivery、Gate、Evidence API | 已有真实详情路由 |
| CI/CD / 交付证据 | Server `/cicd` | Harness Action、Pipeline、Evidence API | 已有真实入口 |
| Agent / 能力入口 | Server `/agents`、`/loop-agents` | Agent Run、Harness、Provider API | 已有真实入口 |
| 季节/宣传式展示 | Server Portal 首页或产品页 | 不直接从 Skills 生成演示数据 | 仅允许明确标记的产品演示 |

## 约束

1. Skills 只负责研发协议、状态、轨迹、交付元数据和可移植命令；不引入 Portal 专属 React/Vite 依赖。
2. Server 页面只能读取真实 Skills 事实。没有统一聚合接口时显示“待接入”或空态，不生成任务、运行、经验或 Gate 演示数据。
3. UI 视觉基准来自 `capital-agent-unified-portal-design-v1.1` ZIP；Server 的共享 tokens、导航和页面组件是唯一 Web 实现来源。
4. Skills 页面验收以 Server 路由为准：桌面 1440×900 和移动端截图必须在 Server 仓重新生成；本仓只验证协议和数据契约。
5. 本文不继承任何 Server Task、Session、Delivery、Gate 或测试结果。切换到 Server 后必须重新读取其状态并重新验证。

## 当前可验证事实

- 本仓当前没有 `web/`、`src/app/`、`vite.config.*`、`next.config.*` 或浏览器页面入口。
- `scripts/`、`skills/`、`runtime/` 和 `.cap/` 是 Skills 的实现边界。
- 因此在本仓新增 Portal 页面会违反职责边界；正确动作是维护本契约，并在 Server 进行 UI 实现和截图验收。
