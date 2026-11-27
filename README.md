# 胡老师项目（teacher-who）

关注自主学习的游戏化应用：知识图谱 × 战棋式探索。详见 [AGENTS.md](AGENTS.md) 与 [需求 spec](documents/spec/index.md)。

## 环境要求

- Node.js ≥ 22（建议用 `corepack enable` 启用 pnpm）
- pnpm ≥ 9
- PostgreSQL ≥ 15（开发可用本机实例或仓库自带 docker-compose）

## 安装

```bash
pnpm install
```

## 准备数据库

方式一：docker-compose（只含一个 postgres:17 服务）

```bash
pnpm db:up
export DATABASE_URL="postgres://teacher:teacher@127.0.0.1:5432/teacher_who"
```

方式二：本机 PostgreSQL

```bash
createdb teacher_who
export DATABASE_URL="postgres://$(whoami)@127.0.0.1:5432/teacher_who"
```

## 运行迁移（建表）

```bash
export DATABASE_URL="postgres://mars@127.0.0.1:5432/teacher_who"   # 按你的环境改
pnpm migrate
```

可选：灌入开发用示例数据（6 个知识点的小图 + 2 道题）

```bash
pnpm seed
```

## 启动后端开发服务

```bash
cp apps/server/.env.example apps/server/.env   # 或直接 export DATABASE_URL
pnpm dev
# 服务监听 http://127.0.0.1:3000，健康检查 GET /healthz
```

## 运行测试

```bash
pnpm test
```

- 单元测试（图算法）不需要数据库，永远会跑；
- 集成测试需要真实 PostgreSQL：设置 `TEST_DATABASE_URL`（未设置时自动跳过并提示）。例如：

```bash
createdb teacher_who_test
export TEST_DATABASE_URL="postgres://mars@127.0.0.1:5432/teacher_who_test"
pnpm test
```

## 类型检查与构建

```bash
pnpm typecheck
pnpm build
```

## 目录结构

```
apps/server/        Fastify 后端（API / WebSocket / 图算法 / 相关度计算）
packages/shared/    zod schema 与共享 TS 类型
db/migrations/      版本化 SQL 迁移 + 手写迁移器 + 开发 seed
documents/spec/     需求与技术调研（改动需用户同意）
```
