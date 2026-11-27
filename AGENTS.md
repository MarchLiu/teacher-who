# AGENTS.md — 胡老师项目

写给编码 agent 的工作约定。规范来源以 spec 为准；本文件与 spec 冲突时以 spec 为准，并向用户报告冲突。

## 1. 项目概述

胡老师项目是一个关注**自主学习**的游戏化应用，仿经典战棋游戏（英雄无敌 Heroes）的“探索 + 采集/战斗”多阶段结构分解学习过程：知识点是地图上的城市/资源点，掌握知识即占领、深入学习即建设；知识点之间是权重在 `[0, 1]` 的关联边，构成知识图谱地图；做习题相当于采集/战斗，做对推进建设与探索，做错进入错题本。用户分学生与教师：教师发布知识图谱与课程地图（图谱子集）、管理知识/习题与学生；学生拥有个人知识地图（已探索 + 可探索部分）、全局/知识点局部错题本和探索记录。面向手机、平板，兼顾 PC/Mac。

### 文档索引

- [需求 spec](documents/spec/index.md) —— 业务与信息模型的唯一权威来源
- [技术选型调研报告 v2](documents/spec/tech-stack-research.md) —— 技术栈、图存储方案、风险与 spike

## 2. 技术栈

spec 中技术选型为调研结论；数据库为用户明确指定。

| 层 | 选型 | 状态 |
|---|---|---|
| 数据库 | PostgreSQL（不考虑其他数据库） | **已定** |
| 游戏层 | Phaser 4（地图/战斗） | 待确认（调研推荐） |
| UI 层 | React 19 + Zustand + Vite（组件库 AntD/移动端组件待选） | 待确认（调研推荐） |
| 分发 | PWA（PC/Mac）+ Capacitor（iOS/Android） | 待确认（调研推荐） |
| 后端 | Node 22 + Fastify + Kysely + node-postgres；WebSocket（@fastify/websocket）做教师实时进度 | **已定** |
| 工程形态 | TypeScript monorepo，pnpm workspace，zod 共享 schema | **已定** |
| 图计算 | graphology + graphology-shortest-path | 待确认 |

## 3. 建议目录结构

> **代码尚未建立**（截至本文件编写，仓库只有 `documents/`）。创建代码时以下列结构为准；结构调整需先问用户。

```
apps/
  client/        # Vite + React + Zustand + Phaser；Capacitor 工程与 PWA 配置
    src/game/    # Phaser 场景（地图、战斗）
    src/ui/      # React 组件、Zustand store
    src/bridge/  # 游戏层 <-> UI 层事件桥
  server/        # 后端 API、WebSocket、图仓储模块、Dijkstra/相关度计算
packages/
  shared/        # zod schema 与由其推导的 TS 类型（API、地图/战斗状态、题目）
db/
  migrations/    # 版本化 SQL 迁移文件（入库）
documents/
  spec/          # 需求与技术调研（修改需用户同意）
```

## 4. 数据与图存储约定

沿用参考项目 knowledge/hypatia 的“节点 + 三元组边”模式，但加强类型约束。

- **节点表 + 边表**：知识点为节点表（如 `knowledge_point`），关联为三元组/边表（如 `knowledge_edge(src, dst, weight, meta, start, end)`）；习题 `question` 与 `question_knowledge(weight)` 关联。
- **业务唯一 key**：节点使用业务唯一 key；边身份为三元组，`(graph_id, src, dst)`（或 SPO）唯一约束 + 外键。
- **谓词为普通文本**，不建谓词表；新增关系优先加谓词，不新建表。
- **JSONB 只放展示/扩展属性**（name、tags 等）；权重、外键、状态一律强类型列。
- **边权**：必须是 `weight numeric NOT NULL DEFAULT 1 CHECK (weight BETWEEN 0 AND 1)`，禁止放进 JSONB。`w = 0` 视为不相干/无边。
- **时间有效性**：用 `start/end` 区间表达“教师标注不再有效”等过期语义，查询默认只取未过期数据。
- **学生业务数据**（进度、建设度、错题、作答记录、探索记录）是高频 OLTP，使用**普通关系表**，不塞进边表。
- **SQL 安全**：所有 SQL 必须参数化（Kysely/`sql` 模板绑定参数），**禁止字符串拼接 SQL**。
- **递归 CTE**（有界邻域，如局部错题/相关习题）：必须有整数绑定的深度上限、路径去环（`NOT dst = ANY(path)` 或 PG14+ `CYCLE`）、成本剪枝，并设置 `statement_timeout`；仅用于小半径（≤3~4 跳）。
- **加权最短路 / 间接相关度**：在应用层按 `graph_id` 加载邻接表跑 Dijkstra，结果写入物化表（如 `question_knowledge_relevance(question_id, knowledge_id, relevance, computed_at, graph_version)`）；图发布/修改时按 `graph_version` 失效重算。pgRouting 仅作后路。
- **不使用** Apache AGE；**不把** hypatia 作为在线图服务（可作教师侧旁路工具）。
- 移植 k-hop 逻辑时以 hypatia PG 写法（`s.head = h.tail` + `UNION` 去重）为准，不要照抄 knowledge `_k_hop_core`。
- 权限沿用 allow-scope 思想（课程/班级 scope），实现方式（参数化 `?|` 或关系表 + RLS）待确认。

## 5. 开发规范

- **TypeScript strict**（`"strict": true`），不使用 `any` 逃逸；外部输入用 zod 校验。
- **前后端共享类型**：API、地图/战斗状态、题目 schema 定义在 `packages/shared`（zod），两端都从这里导入。
- **Fastify 约定**：路由 schema 用 zod（`fastify-type-provider-zod`），与 `packages/shared` 共享；插件化组织（数据库、鉴权等作为 Fastify 插件）。
- **迁移流程**：每次 schema 变更新增迁移文件到 `db/migrations/` 并入库；生产环境只执行迁移，禁止 `push`/自动同步类命令；不改已发布的迁移文件。
- **测试要求**：
  - 图算法（Dijkstra、相关度计算、`graph_version` 失效）必须有单元测试，覆盖环、`w=0`、不连通、多路径等情况；
  - SQL 查询（尤其递归 CTE、约束）必须有连真实 PostgreSQL 的集成测试，覆盖深度上限与环图；
  - 提交前跑通类型检查与测试。
- **分层约定**：Phaser 场景只负责渲染与游戏交互，不直接读写 React/Zustand；React/Zustand 负责 UI 与应用状态。两者**只通过事件桥**（`apps/client/src/bridge`）通信，事件名与 payload 类型在共享代码中定义。网络请求放在 UI/服务层，不放在 Phaser 场景内。
- **移动端优先**：以手机/平板触控为主设计交互（点击、拖拽、缩放手势，足够大的触控目标），兼顾 PC/Mac 鼠标键盘；关注中端安卓机性能（目标参考：100 节点地图 + 战斗动画流畅），控制纹理/对象数量，避免每帧分配。

## 6. 待决问题与 agent 行为约束

已确认的关键决策（**无需再问**）如下；其他未决事项遇到时必须先问用户，不得自行决定或写死实现：

1. **间接相关度定义（已确认，无需再问）**：边距离 `d = 1/w`（`w = 0` 视为无边），路径距离 `D = Σ 1/wᵢ`，相关度 `R = 1 / D_min`，不连通为 0，自身为 1，直接相邻时 `R = w`；应用层 Dijkstra + 物化相关度表。详见 [spec 相关度定义](documents/spec/index.md#相关度定义已确认)。
2. **后端已确认：NodeJS + Fastify（无需再问）**：Node 22 + TypeScript + Fastify + Kysely + node-postgres。

其他约束：

- **修改 `documents/spec/` 下任何文件前须征得用户同意。**
- 不编造 spec 中没有的业务细节（如具体积分、成就规则、战斗数值）；需要时标“待确认”并询问用户。
- 表中标“待确认”的技术选型可按推荐方案推进原型，但引入与推荐方案不同的主要依赖前先问用户。
- 发现 spec 与实现或调研结论矛盾时，停下并报告，不要自行取舍。
