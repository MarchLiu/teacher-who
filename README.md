# 胡老师项目（teacher-who）

关注自主学习的游戏化应用：知识图谱 × 战棋式探索。详见 [AGENTS.md](AGENTS.md) 与 [需求 spec](documents/spec/index.md)。

## 环境要求

- Node.js ≥ 22（建议用 `corepack enable` 启用 pnpm）
- pnpm ≥ 9
- PostgreSQL ≥ 15（本机实例即可；docker-compose 仅为可选便利）

## 安装

```bash
pnpm install
```

## 数据库三种用法

数据库连接**只有一个配置入口**：环境变量 `DATABASE_URL`（代码中没有任何硬编码兜底）。
三种场景只是这个变量的三种取值：

### ① 本机已有 PostgreSQL（默认开发路径）

macOS/Homebrew 等 trust/peer 认证下免密。自己建好数据库（如 `who`）后：

```bash
# 连接串必须显式带 OS 用户名——node-postgres 不会像 psql 一样自动补用户名，
# 无用户名的 postgres:///who 对 psql 可用，但对 node-postgres 会报
# "no PostgreSQL user name specified in startup packet"。
export DATABASE_URL="postgres://$(whoami)@localhost/who"
# unix socket 形式亦可：postgres://$(whoami)@/who
```

也可以写进 `apps/server/.env`（`cp apps/server/.env.example apps/server/.env` 后按注释修改；
`.env` 已 gitignore，且 shell 里显式 export 的值优先于 `.env`）。

### ② docker compose（可选便利，不是必须）

仅用于分发、CI、或本机没有 PostgreSQL 的情况。**本机已装 PG 时不需要它。**

```bash
pnpm db:up
export DATABASE_URL="postgresql://postgres:postgres@localhost:5432/who"
```

注意：compose 容器与宿主机本机 PG 都占用 5432，二者只起其一；
docker-compose.yml 里的账号/库名（postgres/postgres/who）只是分发默认值。

### ③ 生产环境

由容器/编排注入完整连接串，按需附加 sslmode 等参数，例如：

```bash
DATABASE_URL="postgresql://user:password@db-host:5432/who?sslmode=require"
```

生产环境**只执行迁移**（`pnpm migrate`），禁止任何 push/自动同步类操作。

## 运行迁移（建表）与示例数据

```bash
export DATABASE_URL="postgres://$(whoami)@localhost/who"   # 按你的场景改
pnpm migrate
```

可选：灌入开发用示例数据（7 个知识点的小图 + 2 道题）：

```bash
pnpm seed
```

灌入高考数学知识地图（80 节点/80 边）与起始区域习题种子（41 题）：

```bash
pnpm import:map         # 知识地图幂等导入（documents/knowledge-map-draft.json）
pnpm import:questions   # 习题幂等导入（db/questions-gaokao-starter.json）+ 自动重算相关度
```

## 启动后端开发服务

```bash
cp apps/server/.env.example apps/server/.env   # 首次；编辑 DATABASE_URL 后使用
pnpm dev
# 服务监听 http://127.0.0.1:3000，健康检查 GET /healthz
```

`pnpm dev` 启动时会自动加载 `apps/server/.env`（若存在）；也可以不用 `.env`，
直接 `export DATABASE_URL=...` 后启动——显式 export 优先。

## 启动前端开发服务

前端是 `apps/client`（Vite + React + Zustand + Phaser）。先确保后端已按上节启动，
再开一个终端运行：

```bash
pnpm dev:client
# 浏览器打开 http://127.0.0.1:5173/
```

Vite 已把 `/api` 代理到 `http://127.0.0.1:3000`，所以前端代码只写相对 API 路径，
开发时不需要处理 CORS。种子数据灌入后，页面会加载 `demo-graph` 的 7 个知识点与 6 条边，
可拖拽平移、滚轮/双指缩放，点击节点打开 React 详情面板。

同时启动前后端（适合本机开发，Ctrl-C 结束整个 shell 进程组）：

```bash
pnpm dev:all
```

也可以保持两个终端分别运行 `pnpm dev` 与 `pnpm dev:client`——这是排障时更清晰的方式。

## 运行测试

```bash
pnpm test
```

- 单元测试（图算法）不需要数据库，永远会跑；
- 集成测试需要真实 PostgreSQL：设置 `TEST_DATABASE_URL`（未设置时自动跳过并提示）。
  **请使用专用测试库，切勿指向开发/生产库**——集成测试每个用例前会 TRUNCATE 清表。例如：

```bash
createdb who_test
export TEST_DATABASE_URL="postgres://$(whoami)@localhost/who_test"
pnpm test
```

## 类型检查与构建

```bash
pnpm typecheck
pnpm build
```

## 目录结构

```
apps/client/        Vite + React + Zustand + Phaser 前端（知识地图原型）
  src/game/         Phaser 场景与 canvas 适配器（只负责渲染/输入）
  src/ui/           React 组件、Zustand store、桥接绑定
  src/bridge/       游戏层 ↔ UI 层类型安全事件桥
apps/server/        Fastify 后端（API / WebSocket / 图算法 / 相关度计算）
packages/shared/    zod schema、共享 TS 类型、前后端事件契约
db/migrations/      版本化 SQL 迁移 + 手写迁移器 + 开发 seed
documents/spec/     需求与技术调研（改动需用户同意）
```
