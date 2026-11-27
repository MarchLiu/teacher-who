# 胡老师项目技术选型调研报告 v2（吸收 hypatia / knowledge 图存储经验）

> 本文为 v2，已取代早期 v1 草稿（v1 不再单独保留；其外部来源链接见文末“附录：外部来源”）。本版只读调研了作者两个参考仓库：
> - hypatia：`/Users/mars/jobs/hypatia`（v4.2.2，Rust）
> - knowledge：`/Users/mars/jobs/zgci.ac.cn/knowledge`（git `f8b50c4d`，2026-11-20，FastAPI + React）
>
> 需求依据：`/Users/mars/jobs/teacher-who/documents/spec/index.md`。

## 0. TL;DR

| 维度 | v1 结论 | v2 结论 |
|---|---|---|
| 游戏层 | Phaser 4 | **保留** |
| DOM UI | Vue 3 + Pinia + Element Plus（理由：“延续 knowledge”） | **修改**：knowledge 实际是 **React 19 + Zustand + AntD 6 + ECharts + Vite 7**。推荐改为 **React + Zustand + Phaser**（复用作者现役经验）；Vue 仅作备选 |
| 后端 | NestJS + Drizzle | **修改**：两条路都可行，推荐 **Node TS（Fastify 或 NestJS）+ Kysely/Drizzle 的原生 SQL 写法**，并把作者的“knowledge/statement + 递归 CTE”模式移植为一个小的图仓储模块；若团队想直接复用 knowledge 的 JSE 引擎/权限代码，则选 FastAPI（见 §3.3 决策条件） |
| 图存储 | 普通节点/边表 + 递归 CTE + 应用层 Dijkstra；不建议 AGE | **保留并具体化**：采用作者验证多年的 node/edge(三元组) + JSONB meta 模式，但**边权用强类型 `weight numeric` 列而非 JSONB**；最短路用应用层 Dijkstra（主）+ 递归 CTE（有界深度备选）；AGE 继续不建议 |
| 复用 hypatia 作图层服务 | 未讨论 | **不建议**：hypatia 是单机 AI 记忆 CLI/MCP 进程（无 HTTP 服务、无多租户权限、无边权/最短路），只借鉴其设计 |
| 本地证据 | 路径/栈有误 | **已修正**（§4） |

## 1. 参考项目的“图-on-关系库”经验总结

### 1.1 共同模型：Knowledge（节点）+ Statement（三元组边）

两个项目同源，都把图拆成两张表：

| 项目 | 节点表 | 边表 | 文件 |
|---|---|---|---|
| knowledge (PG16 + pgvector + PostGIS) | `knowledge(id serial, key varchar unique, content jsonb, meta jsonb, start, end, created_at, updated_at)`；索引：`key` unique、`meta` GIN、`start/end` desc | `statement(id, key unique, subject text, predicate text, object text, meta jsonb, start, end, …)`；索引：subject/predicate/object 单列 B-tree，**`(subject,predicate,object)` 唯一联合索引**，`meta` GIN | `backend/src/knowledge/dao/knowledge.py:14-26`，`dao/statement.py:11-26`；早期 DDL `backend/sql/init_db.sql:45-125`（已被 alembic 迁移替代，`backend/src/knowledge/alembic/versions/`，如 `be418233843e_add_start_and_end_field_in_knowledge.py`、`fbad3f5fe55f_support_time_range.py`） |
| hypatia (SQLite 默认 / PG17+pgvector 可选) | `knowledge(name text PK, content jsonb, payload jsonb, tokens jsonb, created_at, content_version, embedding vector)` | `statement(triple text PK, head, relation, tail, content jsonb, payload jsonb, tokens jsonb, tr_start, tr_end, …)`；索引 head/relation/tail 单列 + payload GIN(jsonb_path_ops) + HNSW | PG：`src/storage/postgres_store.rs:343-376`；SQLite：`src/storage/sqlite_store.rs:23-76` |

要点：
- **key 设计**：节点用业务唯一 key（knowledge 中 `key`，hypatia 中直接以 `name` 为 PK）；边的身份是三元组本身（hypatia 的 `triple` 主键即 `head, relation, tail` 可读串；knowledge 用独立 `key` + SPO 唯一索引）。`meta.triple` 仅为可读缓存。
- **谓词是普通文本**，不建谓词表（knowledge 有 `services/predicate.py` 做谓词管理/options）。新业务“先加谓词和 meta，不新建表”（`PROJECT_REFERENCE.md` §7.1）。
- **JSONB 承载半结构化数据**：`meta.name/category/tags/synonyms/allow-scope`、`content.raw_scope/coverage`（`PROJECT_REFERENCE.md` §4.3）。
- **时间有效性**：`start/end`（knowledge）、`tr_start/tr_end`（hypatia）表示历史/过期，查询默认 `$unexpired`。
- hypatia 在 SQLite→重构中把 SPO 改名为 HRT（head/relation/tail），见 `docs/sqlite-refactor-plan.md` §1。

### 1.2 查询语言 JSE → SQL

JSE 是 JSON S-表达式（如 `["$statement", ["$triple", "Rust", "$*", "$*"]]`），解析为 AST 后由算子函数拼出 SQL 片段。

| 算子 | 语义 | SQL 翻译 | 文件 |
|---|---|---|---|
| `$triple s p o` / `$subject` `$object`（statement 语境） | 三元组匹配，`$*` 通配 | `subject = '…'` 或 `meta @@ '$.triple[0] == "…"'` | knowledge `engine/query.py:490-530` |
| `$subject/$object`（knowledge 语境，三槽） | 作为某三元组端点的节点 | `key in (select subject from statement where …)` | `engine/query.py:533-544` |
| `$subject-not` | 不被引用 | `not exists (…)`（注释记录了 NOT IN 遇 NULL 返回空集的坑） | `engine/query.py:582-601` |
| `$chain start [p1..pk] end` | 有序谓词路径（≤8 段），恰一端通配 | **k 次自连接** `statement s1 join s2 on s1.object=s2.subject …`，非递归 | `engine/query.py:604-695` |
| `$k-hop roots pred depth` | 按单谓词扩展 k 跳 | `WITH RECURSIVE root … hop … where depth <= k`，外层 `key in (… limit offset+limit)` | `engine/query.py:390-488` |
| hypatia `$k-hop` | 同上 | SQLite: `WITH RECURSIVE hop … UNION ALL … GROUP BY triple ORDER BY MIN(depth)`；PG: `UNION` 去重 + `nearest(min depth)` 再 join 原表 | `src/storage/sqlite_store.rs:~770-830`，`src/storage/postgres_store.rs:677` |
| `$dangling` | 悬空边检测 | `not exists (select 1 from knowledge …)` | `engine/query.py:547-579` |
| v2 opts | select/groupBy/having/orderBy、jsonpath `$@?` 下推 | 见文档 | knowledge `docs/jse/query-v2.md`, `engine/query_v2.py` |

另有 Python 实现库 `pyjse`（`backend/pyproject.toml`）与 Rust 实现（`hypatia/src/engine/{parser,sql_builder,postgres}.rs`）——**JSE 已有 Python 与 Rust 两个实现，没有 TS 实现**。

### 1.3 权限 scope

- 行级：`meta->'allow-scope' ?| array['*', …user_scope]`，超管/manager 不加约束（`backend/src/knowledge/utils/scope_filter.py:14-31`，默认值 `utils/meta_defaults.py`）。
- 字段级遮盖：`content.coverage` + `content.raw_scope` 不相交时只返回遮盖版本（`scope_filter.py:34-` `is_covered_for_user`）。
- hypatia 无多用户权限：一个 shelf = 一个 PG schema，“schema 名称本身不提供用户权限隔离”（`docs/pgvector-backend.md` Shelf 配置节）。

### 1.4 性能与踩坑经验（作者文档/注释中明确记录的）

1. **深度必须按整数绑定**：SQLite 中 `int < 'text'` 恒真，深度上限失效、环图无限递归（`sqlite_store.rs` k-hop 注释）。
2. **环与高分支**：PG k-hop 用 `UNION` 去重边/深度状态，最大深度 100，并依赖 `statement_timeout`（`docs/pgvector-backend.md` “查询语义”节；`docs/pgvector-backend-analysis.md` §5.2）。
3. **SQLite 裸列 GROUP BY 不能照搬 PG**，需最小深度聚合后回 join（同上 §5.2）。
4. **字符串拼 SQL 是最高风险边界**：`PROJECT_REFERENCE.md` §5.2 自评“部分运算符仍通过字符串组装 SQL”；代码中靠 `escape_sql_value/_jsonpath_in_sql` 转义（`engine/query.py:493-529`）。hypatia 的 PG 方言改为全参数化（`docs/pgvector-backend.md`）。
5. **`$search/$similar` 先取候选 key 再过滤**，不保留相关度排序、也非过滤后 top-k（`pgvector-backend-analysis.md` §5.2）。
6. **选错引擎的代价**：DuckDB（OLAP）用于 OLTP 记忆库，5GB 文件里 98% 死空间、单写者冲突，最终回到 SQLite/PG（`docs/simplify-and-evolve.md`）。结论：“人守住语义契约（算子集），方言可迁移”。
7. **索引最终一致**：FTS 同事务、向量异步补建，需 outbox/可观测（`PROJECT_REFERENCE.md` §5.1、§8 改进项）。
8. 观察（本次阅读发现，未运行验证）：knowledge `_k_hop_core` 递归步写的是 `hop.object = s.object`（`engine/query.py:437`），与“沿 object→subject 前进”的直觉不一致，更像“共现”语义（docstring 称“共现关系的深度”）；且 `union all` 无去重，环图靠 depth 截断。移植时不要照抄，应按 hypatia PG 版（`s.head = h.tail` + `UNION`）实现。

### 1.5 技术栈

| 项目 | 语言/框架 | DB 访问 | 前端 |
|---|---|---|---|
| knowledge | Python, FastAPI ≥0.124, SQLAlchemy 2, psycopg 3, alembic, pyjse（`backend/pyproject.toml`） | ORM + 手拼 SQL（JSE） | **React 19 + Zustand 5 + AntD 6 + ECharts 6 + Vite 7 + TS 5.9**（`frontend/package.json`） |
| hypatia | Rust 2024, rusqlite / postgres 0.19 + pgvector（feature `postgres-backend`）, CLI + REPL + MCP（`src/cli/mcp/`） | 自研 SQL builder | 无（另有 `/Users/mars/jobs/hypatia-ui`：Node TS server + client） |

**这两者都没有：边权重、加权最短路、图上距离计算**（grep `weight|shortest|最短` 于 `docs/jse` 与 hypatia `docs` 无相关命中，只有 FTS 字段权重）。

## 2. 对胡老师项目的再评估

### 2.1 能否直接复用？

| 复用对象 | 评估 |
|---|---|
| **数据模型（node + SPO 边 + JSONB meta + 时间区间）** | ✅ 强烈复用。知识点=knowledge，前置/关联=statement；“教师标注不再有效”直接用 `end`/过期语义；`allow-scope` 思路可映射“课程/班级可见性”。 |
| **但要加强类型** | ⚠️ 本项目核心是加权图与学习进度，需 `weight numeric CHECK (weight between 0 and 1) default 1`、外键、`(graph_id, src, dst)` 唯一约束。不要把权重放在 JSONB（作者自己也在 hypatia PG 版把可查询字段派生为强列/tokens）。学生进度、错题、作答记录是高频 OLTP 业务表，应为普通关系表，不塞进 statement。 |
| **JSE 查询语言** | ⚠️ 可选。本项目查询形态固定（邻居、子图、最短路、进度聚合），不需要面向 AI/用户的通用查询语言。若未来要“AI 出题时按图检索”，可后加；复用需 Python（pyjse/knowledge 引擎）或 Rust（hypatia）。 |
| **knowledge 后端代码** | ⚠️ 领域（人才/文档/AI 探索）差异大，可拷的是 dao 模型、scope_filter、alembic 习惯，不是整体服务。 |
| **hypatia 作为图层服务** | ❌ 不建议：它是单机 shelf 的 CLI/MCP 进程，无 HTTP/多租户/RBAC，无加权最短路；同一 PG 中再引入一个 Rust 服务和独立 schema，会把业务一致性（作答→点亮→建设度）拆到两个系统里。可作为**教师侧知识整理/AI 记忆工具**旁路使用。 |

### 2.2 加权最短路在该模式下的实现

需求：直接相关度 = 边权 w∈[0,1]；间接相关度 = 1 / (最短通路权重和)。
注意语义：w 越大越相关，但“权重和最短”会偏好**弱边**（两条 0.1 边和为 0.2，比一条 1.0 边“更近”），与直觉冲突。建议 spike 时与作者确认，常见替代：距离 d = 1−w 或 d = −ln w（乘积可靠度），相关度 = 1/(1+Σd) 或 Πw。w=0 的边视为不存在。

> 已由作者确认：d=1/w，R=1/D_min，见 [index.md](./index.md#相关度定义已确认)。

实现方案（图规模：单图数百~数万节点）：
1. **主方案：应用层 Dijkstra + 缓存**。按 `graph_id` 一次加载邻接表（一条 `select src,dst,weight from edge where graph_id=$1 and end is null`），内存中跑 Dijkstra/多源 Dijkstra，结果写入 `question_knowledge_relevance(question_id, knowledge_id, relevance, computed_at, graph_version)` 物化表；图发布/修改时按 `graph_version` 失效重算。Node（`graphology` + `graphology-shortest-path`）与 Python（`networkx`/`rustworkx`）都成熟，不影响后端语言选择。
2. **SQL 备选：有界深度递归 CTE**（沿用作者 k-hop 写法加累计成本）：
   ```sql
   WITH RECURSIVE p(node, cost, depth, path) AS (
     SELECT dst, w_cost, 1, ARRAY[src,dst] FROM edge WHERE src = $1 AND graph_id=$2
     UNION ALL
     SELECT e.dst, p.cost + e.w_cost, p.depth+1, p.path || e.dst
     FROM p JOIN edge e ON e.src = p.node AND e.graph_id=$2
     WHERE p.depth < $3 AND NOT e.dst = ANY(p.path) AND p.cost + e.w_cost < $4)
   SELECT node, min(cost) FROM p GROUP BY node;
   ```
   需深度上限（参考作者 100 上限 + `statement_timeout`）、路径去环、成本剪枝；稠密图会组合爆炸，仅适合小半径（≤3~4 跳）“局部错题/相关习题”查询。PG14+ 可用 `CYCLE` 子句。
3. **pgRouting `pgr_dijkstra`**：纯 SQL 批量最短路的后路，需要扩展运维；规模不大时不必上。
4. Apache AGE：维持 v1 判断，不采用（作者两个项目都未使用图扩展，经验全部基于原生 SQL）。

### 2.3 对 FastAPI vs NodeJS 决策的影响

作者原话“后端考虑 fastapi，主要是为了方便拼接一些数据库查询”——参考项目证明作者的“拼接”能力体现在：JSONB 运算符、递归 CTE、自连接链、动态 SQL 生成。这些在 Node 侧用 **Kysely（类型化 query builder + `sql` 模板，参数化）** 或 Drizzle `sql\`\`` 同样可写，且比 knowledge 当前字符串拼接更安全。

决策条件：
- **选 Node TS（推荐默认）**：如果本项目不打算复用 JSE/pyjse 和 knowledge 后端代码；收益是前后端共享类型（地图/战斗状态、题目 schema 用 zod 共享）、WebSocket 实时（教师看进度）同栈、Capacitor 移动端一套工具链。
- **选 FastAPI**：如果希望 (a) 直接复用 knowledge 的 dao/scope_filter/JSE 引擎与 alembic 习惯，或 (b) 出题/批改大量依赖 Python AI 生态（knowledge 的 LLM/OCR/embedding 能力都在 Python）。此时用 SQLAlchemy 2 Core + 原生 SQL，前端用 OpenAPI 生成 TS 类型补足类型共享。
- 折中：Node 主后端 + Python 出题/AI 微服务（v1 已提）。

结论：复用经验指向“**模式**可移植、**代码**不必复用”，因此不改变 v1 的 Node 倾向，但将其从“明确推荐”降为“默认推荐 + 明确的切换条件”。

> 已由作者确认：后端采用 NodeJS + Fastify

## 3. 原报告修订清单

| # | v1 内容 | 状态 | 修订 |
|---|---|---|---|
| 1 | §4 “检查了 `/Users/mars/jobs/knowledge`” | ❌ 修改 | 该目录是旧的非 git 副本（`backend/requirements.txt` fastapi==0.109.2）。用户指定的现役仓库是 `/Users/mars/jobs/zgci.ac.cn/knowledge`（gitee zgca/knowledge，FastAPI ≥0.124 + SQLAlchemy 2 + psycopg3 + alembic） |
| 2 | “knowledge 前端是 Vue3+Pinia+Element Plus，建议首选 Vue 3” | ❌ 修改 | 现役前端为 React 19 + Zustand + AntD 6；推荐改为 React + Zustand（Phaser 嵌入 React 组件） |
| 3 | “knowledge 依赖 ollama” | ⚠️ 修改 | 现役版本 AI 通过 OpenAI/Anthropic 兼容提供商、远程/本地 embedding、MinerU、VLM 等（`PROJECT_REFERENCE.md` §5.4），“AI 能力在 Python”的判断仍成立 |
| 4 | “hypatia 是 Rust 核心，与选型关系不大” | ⚠️ 修改 | Rust 描述**正确**（`Cargo.toml`, v4.2.2）；但“关系不大”错误——hypatia 是作者图-on-关系库经验的另一半（SQLite/PG 双方言、k-hop 递归 CTE、环路防护、DuckDB 教训） |
| 5 | hypatia-ui 为 Node TS 全栈 | ✅ 保留 | 路径 `/Users/mars/jobs/hypatia-ui`（server/ client/ pnpm workspace） |
| 6 | 图存储：节点/边表 + 递归 CTE + 应用层 Dijkstra；不建议 AGE | ✅ 保留 | 补充作者模式细节、强类型边权、物化相关度表、最短路语义澄清 |
| 7 | 后端 NestJS + Drizzle | ⚠️ 修改 | Node 仍为默认，但 ORM 推荐 Kysely（或 Drizzle 大量 `sql` 模板），框架 Fastify/NestJS 皆可；给出切 FastAPI 的条件 |
| 8 | Phaser 4 游戏层 | ✅ 保留 | — |

## 4. 最终推荐栈

```
客户端：Phaser 4（地图/战斗）+ React 19 + Zustand + AntD/移动端组件 + Vite；Capacitor 打包 iOS/Android，PWA 兼顾 PC/Mac
共享：TypeScript monorepo（pnpm workspace，参照 hypatia-ui 结构），zod schema 共享
后端（默认）：Node 22 + Fastify（或 NestJS）+ Kysely + node-postgres；WebSocket（教师实时进度）
图层：PG 内 knowledge_point / knowledge_edge(src,dst,weight numeric[0,1],meta jsonb,start,end) / question / question_knowledge(weight)
      + relevance 物化表；graphology Dijkstra 计算，递归 CTE 做有界邻域
权限：沿用 allow-scope 思想（课程/班级 scope），实现为参数化 `?|` 或 关系表 + RLS
备选后端：FastAPI + SQLAlchemy 2 Core + alembic（复用 knowledge 习惯/代码时）
不采用：Apache AGE；hypatia 作为在线图服务
```

## 5. 风险与 spike 建议

| 风险 | 缓解 / spike |
|---|---|
| “最短通路权重和的倒数”语义偏好弱边 | Spike 0（半天）：构造 3 个反例给作者确认距离定义（已由作者确认：d=1/w，R=1/D_min，见 [index.md](./index.md#相关度定义已确认)） |
| 递归 CTE 在稠密图上爆炸 | Spike 1：生成 5k 节点/50k 边随机图，比较递归 CTE(深度3/4/6)、应用层 Dijkstra、pgRouting 延迟 |
| JSONB 过度使用导致约束缺失 | 权重/外键/状态用强列，JSONB 只放展示与扩展属性 |
| 字符串拼 SQL 注入（knowledge 自评最高风险） | 全部参数化；若引入 JSE，以 hypatia PG 方言为蓝本 |
| 复用 knowledge 代码诱惑导致后端摇摆 | 第一周决定：是否复用 JSE/scope 代码 → 决定 FastAPI 或 Node |
| knowledge k-hop 语义疑点（§1.4-8） | 移植前写对照测试；以 hypatia `postgres_store.rs:677` 写法为准 |
| Phaser 4 + React + Capacitor 移动端性能 | Spike 2：中端安卓机跑 100 节点地图 + 战斗动画 |

---
*证据来源均为本地只读阅读；未运行两个参考项目的测试。外部资料链接见 v1 报告。*

## 附录：外部来源

以下链接来自已被本文取代的 v1 报告：

- <https://generalistprogrammer.com/tutorials/phaser-vs-pixijs-renderer-comparison>
- <https://github.com/phaserjs/phaser/releases>
- <https://phaser.io/news/2025/05/phaser-mega-update>
- <https://pixijs.com/blog/pixi-react-v8-live>
- <https://pixijs.com/8.x/guides/concepts/performance-tips>
- <https://phaser.io/tutorials/bring-your-phaser-game-to-ios-and-android-with-capacitor>
- <https://capacitorjs.com/docs/guides/games>
- <https://bayes-second-brain.vercel.app/game-stack-blog/>
- <https://orenjispark.com/blog/posts/why-i-need-cocos-creator-is-worth-a-look-for-web-games>
- <https://docs.nestjs.com/faq/nest-vs-fastify-express-hono>
- <https://encore.dev/articles/nestjs-vs-fastify-vs-hono>
- <https://medium.com/%40bhagyarana80/fastapi-vs-node-js-a-developers-honest-take-4b2ace82ef83>
- <https://www.nazarboyko.com/articles/building-a-type-safe-full-stack-app-with-openapi-instead-of-trpc>
- <https://oleg.is/blog/ts-rest-trpc-openapi-codegen>
- <https://neon.tech/blog/orms-vs-query-builders-for-your-typescript-application>
- <https://jakerobins.com/blog/database-tooling-that-didn-t-work-out>
- <https://www.ludovictemgoua.com/en/blog/articles/recursive_common_table_expressions_why_and_when_to_908c8473ac694735a96ce8997e8e4a82>
- <https://docs.pgrouting.org/latest/en/pgRouting-concepts.html>
- <http://docs.pgrouting.org/main/en/pgr_dijkstra.html>
- <https://github.com/apache/age/discussions/2150>
- <https://age.apache.org/release-notes>
- <https://dev.to/islamov/apache-age-under-load-how-postgresql-graphs-behave-under-stress-16h3>
- <https://www.baremon.eu/graph-databases-in-practice/>
