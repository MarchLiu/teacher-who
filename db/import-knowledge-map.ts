/**
 * import-knowledge-map.ts —— 把知识地图草案 JSON 幂等导入 PostgreSQL。
 *
 * ── 为什么需要「可重入」而不是一次性脚本？─────────────────────
 *   草案（documents/knowledge-map-draft.json）之后由真人教师审阅修订：
 *   教师改考频、调权重、增删节点后，需要重新执行本脚本把最新草案灌入数据库。
 *   因此本脚本的所有写入都是 upsert 语义：
 *     - graph：按 key 复用；每次导入 version +1（图谱内容变化的发布语义，
 *       物化相关度表按 graph_version 失效重算——见 recompute.ts）；
 *     - knowledge_point：按业务 key upsert，meta 整体替换为草案最新值；
 *     - knowledge_edge：按 (graph_id, src, dst) upsert，weight/meta 更新为最新；
 *     - 草案中已删除的节点/边**不自动删除**（审阅场景：可能是教师误删，
 *       需要人工确认），但会在输出中逐条报告，由教师决定手工清理。
 *
 * ── 起始节点选择（可配置）────────────────────────────────────
 *   学生开局的「出生城市」。高考数学图谱有多个并行零基础模块
 *   （集合/复数/函数/三角……），入度为 0 的点有 44 个之多，
 *   不能全部点亮——那就不是「探索」而是「全图已开」。
 *   设计：显式指定 DEFAULT_START_KEYS 为三条主干线的模块入口
 *     - complex-concept（复数的概念）：148 节点细化后复数线的根，先入度 0；
 *     - func-domain-range（函数定义域与值域）：入度 0，整个函数/导数主线的根；
 *     - trig-same-angle（同角三角函数基本关系）：入度 0，三角恒等变换的根。
 *   为什么不按「入度 0 + 考频最高」纯算法选？
 *     考频最高的入度 0 点（充分必要条件 23 题次、新定义理解 23 题次）
 *     是「终态题型/能力点」而非「学习入口」——它们没有前置不是因为基础，
 *     而是因为它们考察的是通用能力。纯算法会把学生开局放在最不像起点的地方。
 *     但每个 key 仍然要求满足「入度 0」的硬校验（见下方校验逻辑），
 *     不满足时回退到算法选择并在输出中给出警告——草案修订后方向可能变化。
 *   覆盖方式：环境变量 START_KEYS="key1,key2,key3"。
 *
 * ── demo 学生进度重置 ─────────────────────────────────────────
 *   student_exploration 引用的是知识点 id。图谱换代（demo-graph → gaokao-math-v1）
 *   后，旧的 demo 进度（kp-addition 等）对新图毫无意义，且这些节点不属于新图、
 *   已从地图视图中过滤——残留行只是垃圾。重置策略：删除该学生的全部进度行，
 *   插入「起始节点 explored + 其相邻节点 explorable」的开局。
 *   注意：只重置 demo-student 这个种子学生；未来真实学生的进度绝不由导入器触碰。
 *   可用环境变量 RESET_DEMO_PROGRESS=0 关闭（教师审阅中途不想重置时）。
 *
 * ── 节点坐标（meta.position）─────────────────────────────────
 *   导入时按「模块分簇」算法计算确定性布局坐标写入 meta.position：
 *     12 个模块按 topicNo 顺序摆成一个环形（簇心），
 *     模块内节点围绕簇心按考频排序后螺旋散布。
 *   为什么是确定性算法而不是随机/力导向？
 *     - 幂等要求：同一草案重复导入必须得到同一坐标，否则教师审阅 diff 全是噪声；
 *     - 可预测：教师修订后重跑，未改动模块的节点位置基本稳定；
 *     - 前端零计算：坐标随 meta 下发，Phaser 直接摆放；
 *       教师未来可视化编辑器保存的坐标也在同一个字段里（先到先得）。
 *   已有 position 的节点（教师手工摆过）默认保留，PRESERVE_POSITIONS=0 可强制重算。
 *
 * 用法：
 *   DATABASE_URL=postgres://user@host/who tsx db/import-knowledge-map.ts [draft.json 路径]
 * 环境变量：
 *   GRAPH_KEY     图谱 key（默认 gaokao-math-v1）
 *   START_KEYS    起始节点 key 列表，逗号分隔（默认见 DEFAULT_START_KEYS）
 *   RESET_DEMO_PROGRESS=0  跳过 demo 学生进度重置
 *   PRESERVE_POSITIONS=0   忽略已有坐标，全部按算法重算
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";

// 复用 server 的表类型地图与 bigint 解析约定（单一事实来源）。
import type { Database } from "../apps/server/src/db/types.js";
import { loadKnowledgeContentDraft, upsertKnowledgeContents } from "./knowledge-content-lib.js";

pg.types.setTypeParser(20, (val) => (val === null ? null : Number(val)));

// ────────────────────────────────────────────────────────────────
// 草案文件类型（机器可读契约见 documents/knowledge-map-draft.md）
// ────────────────────────────────────────────────────────────────

interface DraftNode {
  key: string;
  meta: {
    name: string;
    module?: string;
    moduleName?: string;
    topicNo?: string;
    frequency?: { count?: number };
    description?: string;
    [k: string]: unknown;
  };
}

interface DraftEdge {
  srcKey: string;
  dstKey: string;
  weight: number;
  meta?: {
    relationType?: string;
    rationale?: string;
    [k: string]: unknown;
  };
}

interface Draft {
  schemaVersion: number;
  modules?: Array<{ key: string; name: string; topicNo?: string }>;
  nodes: DraftNode[];
  edges: DraftEdge[];
}

// ────────────────────────────────────────────────────────────────
// 可配置常量
// ────────────────────────────────────────────────────────────────

const GRAPH_KEY = process.env.GRAPH_KEY ?? "gaokao-math-v1";

/**
 * 起始节点（学生开局的出生城市）。选择理由见文件头注释：
 * 三条主干线（复数/集合、函数、三角）的零基础入口，入度必须为 0。
 * 教师审阅后可通过 START_KEYS 环境变量或修改此处调整。
 */
const DEFAULT_START_KEYS = ["complex-concept", "func-domain-range", "trig-same-angle"];

const startKeys = (process.env.START_KEYS?.split(",").map((s) => s.trim()).filter(Boolean) ?? DEFAULT_START_KEYS);

const RESET_DEMO_PROGRESS = process.env.RESET_DEMO_PROGRESS !== "0";
const PRESERVE_POSITIONS = process.env.PRESERVE_POSITIONS !== "0";

// ────────────────────────────────────────────────────────────────
// 模块分簇确定性布局
//
// 算法：
//   1. 模块按 topicNo（数字序）排序，12 个簇心均匀分布在半径 R 的环上；
//      起点在正上方（-90°），顺时针排布——与阅读顺序的直觉一致。
//   2. 簇内节点按考频降序排序（高频节点靠簇心，低频在外圈——
//      呼应 euclid-site「枢纽知识是大城」的视觉语言）。
//   3. 簇内用黄金角螺旋散布：第 i 个节点角度 = i × 137.5°，半径 = 间距 × √i。
//      黄金角是确定性算法中打散相邻节点方向、避免共线重叠的经典选择。
// ────────────────────────────────────────────────────────────────

const CLUSTER_RADIUS = 1500;
const INNER_SPACING = 150;

function computeLayout(draft: Draft): Map<string, { x: number; y: number }> {
  const positions = new Map<string, { x: number; y: number }>();

  // 模块顺序：优先草案 modules 数组的 topicNo 数字序；缺失的模块排在最后按 key 字典序。
  const moduleOrder = new Map<string, number>();
  const declared = (draft.modules ?? [])
    .slice()
    .sort((a, b) => (a.topicNo ?? "99").localeCompare(b.topicNo ?? "99"));
  declared.forEach((m, i) => moduleOrder.set(m.key, i));
  const undeclared = new Set<string>();
  for (const node of draft.nodes) {
    const mod = node.meta.module ?? "_none";
    if (!moduleOrder.has(mod)) undeclared.add(mod);
  }
  let nextIndex = moduleOrder.size;
  for (const mod of [...undeclared].sort()) {
    moduleOrder.set(mod, nextIndex++);
  }

  // 按模块分组。
  const byModule = new Map<string, DraftNode[]>();
  for (const node of draft.nodes) {
    const mod = node.meta.module ?? "_none";
    const bucket = byModule.get(mod) ?? [];
    bucket.push(node);
    byModule.set(mod, bucket);
  }

  const clusterCount = Math.max(1, moduleOrder.size);
  for (const [mod, nodes] of byModule) {
    const clusterIndex = moduleOrder.get(mod) ?? 0;
    const angle = -Math.PI / 2 + (Math.PI * 2 * clusterIndex) / clusterCount;
    const cx = Math.cos(angle) * CLUSTER_RADIUS;
    const cy = Math.sin(angle) * CLUSTER_RADIUS;

    // 簇内按考频降序，考频相同按 key 字典序（确定性：同输入必同输出）。
    const sorted = nodes.slice().sort((a, b) => {
      const fa = a.meta.frequency?.count ?? 0;
      const fb = b.meta.frequency?.count ?? 0;
      if (fb !== fa) return fb - fa;
      return a.key.localeCompare(b.key);
    });

    sorted.forEach((node, i) => {
      if (i === 0) {
        // 簇内第一（考频最高）节点放簇心——模块的「首府」。
        positions.set(node.key, { x: Math.round(cx), y: Math.round(cy) });
      } else {
        const golden = (i - 1) * 137.508 * (Math.PI / 180);
        const r = INNER_SPACING * Math.sqrt(i);
        positions.set(node.key, {
          x: Math.round(cx + Math.cos(golden) * r),
          y: Math.round(cy + Math.sin(golden) * r),
        });
      }
    });
  }

  return positions;
}

// ────────────────────────────────────────────────────────────────
// 主流程
// ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("错误：缺少环境变量 DATABASE_URL（例：postgres://user@host:5432/dbname）");
    process.exit(1);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const draftPath = resolve(process.argv[2] ?? join(here, "../documents/knowledge-map-draft.json"));
  const draft = JSON.parse(readFileSync(draftPath, "utf8")) as Draft;

  // 讲解正文种子与地图种子同目录、同 key 对齐。文件不存在时不阻塞图导入：
  // 早期开发库可能还没有内容资产；存在时则作为同一批种子一并入库。
  const contentDraftPath = resolve(process.env.CONTENT_DRAFT ?? join(here, "../documents/knowledge-content-draft.json"));
  const contentDraft = existsSync(contentDraftPath) ? loadKnowledgeContentDraft(contentDraftPath) : null;

  // ── 输入校验（导入器是数据闸门，垃圾进垃圾出在这里拦住）──────
  if (!Array.isArray(draft.nodes) || !Array.isArray(draft.edges)) {
    throw new Error("草案格式错误：缺少 nodes/edges 数组");
  }
  const nodeKeys = new Set<string>();
  for (const node of draft.nodes) {
    if (!node.key || !node.meta?.name) throw new Error(`节点缺少 key 或 meta.name：${JSON.stringify(node).slice(0, 120)}`);
    if (nodeKeys.has(node.key)) throw new Error(`节点 key 重复：${node.key}`);
    nodeKeys.add(node.key);
  }
  for (const edge of draft.edges) {
    if (!nodeKeys.has(edge.srcKey)) throw new Error(`边引用不存在的 srcKey：${edge.srcKey}`);
    if (!nodeKeys.has(edge.dstKey)) throw new Error(`边引用不存在的 dstKey：${edge.dstKey}`);
    if (typeof edge.weight !== "number" || edge.weight < 0 || edge.weight > 1) {
      throw new Error(`边权重越界 [0,1]：${edge.srcKey} → ${edge.dstKey} w=${edge.weight}`);
    }
    if (edge.srcKey === edge.dstKey) throw new Error(`自环边：${edge.srcKey}`);
  }

  // ── 起始节点硬校验：必须在草案中且（按 prerequisite 语义）入度为 0 ──
  // prerequisite 边方向约定（草案 md §3/§7 已确认）：src 是 dst 的前置，
  // 即「学 dst 先学 src」。入度 = 有多少条 prerequisite 指向我 = 我有多少前置。
  const prereqIndegree = new Map<string, number>([...nodeKeys].map((k) => [k, 0]));
  for (const edge of draft.edges) {
    if ((edge.meta?.relationType ?? "prerequisite") === "prerequisite") {
      prereqIndegree.set(edge.dstKey, (prereqIndegree.get(edge.dstKey) ?? 0) + 1);
    }
  }
  let effectiveStartKeys = [...startKeys];
  const invalid = effectiveStartKeys.filter((k) => !nodeKeys.has(k) || (prereqIndegree.get(k) ?? 0) > 0);
  if (invalid.length > 0) {
    console.warn(`⚠️  配置的起始节点不满足「存在且入度 0」：${invalid.join(", ")}`);
    // 回退算法：入度 0 的节点按考频降序取前 3——见文件头注释，这只是兜底。
    const fallback = [...nodeKeys]
      .filter((k) => (prereqIndegree.get(k) ?? 0) === 0)
      .map((k) => {
        const node = draft.nodes.find((n) => n.key === k)!;
        return { key: k, freq: node.meta.frequency?.count ?? 0 };
      })
      .sort((a, b) => b.freq - a.freq || a.key.localeCompare(b.key))
      .slice(0, 3)
      .map((x) => x.key);
    if (fallback.length === 0) throw new Error("图中没有入度 0 的节点，无法确定起始节点");
    console.warn(`   回退为算法选择（入度 0 × 考频最高前 3）：${fallback.join(", ")}`);
    effectiveStartKeys = fallback;
  }

  const positions = computeLayout(draft);

  const db = new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString: databaseUrl, max: 4 }) }),
  });

  try {
    const report = await db.transaction().execute(async (trx) => {
      // ── 1. graph upsert：key 复用，version 每次导入 +1（内容发布语义）──
      const existingGraph = await trx
        .selectFrom("graph")
        .select(["id", "version"])
        .where("key", "=", GRAPH_KEY)
        .executeTakeFirst();

      let graphId: number;
      let graphVersion: number;
      if (existingGraph) {
        graphVersion = existingGraph.version + 1;
        await trx
          .updateTable("graph")
          .set({
            version: graphVersion,
            meta: {
              name: "高考数学知识地图",
              role: "primary",
              source: draftPath.replace(/^.*\//, ""),
              importedAt: new Date().toISOString(),
              note: "草案待教师审阅；每次导入 version +1",
            },
          })
          .where("id", "=", existingGraph.id)
          .execute();
        graphId = existingGraph.id;
      } else {
        const inserted = await trx
          .insertInto("graph")
          .values({
            key: GRAPH_KEY,
            version: 1,
            meta: {
              name: "高考数学知识地图",
              role: "primary",
              source: draftPath.replace(/^.*\//, ""),
              importedAt: new Date().toISOString(),
              note: "草案待教师审阅；每次导入 version +1",
            },
          })
          .returning(["id", "version"])
          .executeTakeFirstOrThrow();
        graphId = inserted.id;
        graphVersion = inserted.version;
      }

      // ── 2. knowledge_point upsert（按 key）────────────────────
      // meta 整体 = 草案 meta + position。已有手工坐标且 PRESERVE_POSITIONS 时保留。
      const existingPoints = await trx.selectFrom("knowledge_point").select(["id", "key", "meta"]).execute();
      const existingByKey = new Map(existingPoints.map((p) => [p.key, p]));

      let nodesInserted = 0;
      let nodesUpdated = 0;
      const idByKey = new Map<string, number>();

      for (const node of draft.nodes) {
        const pos = positions.get(node.key);
        const existing = existingByKey.get(node.key);
        const existingPos = (existing?.meta as { position?: unknown } | undefined)?.position;
        const keepOldPos = PRESERVE_POSITIONS && existingPos != null;
        const meta = {
          ...node.meta,
          position: keepOldPos ? existingPos : pos ? { x: pos.x, y: pos.y } : undefined,
        };
        // undefined 值会在 JSONB 里变 null，删掉更干净。
        if (meta.position === undefined) delete (meta as { position?: unknown }).position;

        if (existing) {
          await trx
            .updateTable("knowledge_point")
            .set({ meta, updated_at: new Date() })
            .where("id", "=", existing.id)
            .execute();
          idByKey.set(node.key, existing.id);
          nodesUpdated++;
        } else {
          const inserted = await trx
            .insertInto("knowledge_point")
            .values({ key: node.key, meta })
            .returning("id")
            .executeTakeFirstOrThrow();
          idByKey.set(node.key, inserted.id);
          nodesInserted++;
        }
      }

      // ── 3. knowledge_edge upsert（按 graph_id+src+dst 三元组）────────
      const edgeKey = (src: number, dst: number) => `${src}->${dst}`;
      const existingEdges = await trx
        .selectFrom("knowledge_edge")
        .select(["src", "dst"])
        .where("graph_id", "=", graphId)
        .execute();
      const existingEdgeKeys = new Set(existingEdges.map((e) => edgeKey(e.src, e.dst)));

      let edgesInserted = 0;
      let edgesUpdated = 0;
      const draftEdgeKeys = new Set<string>();

      for (const edge of draft.edges) {
        const src = idByKey.get(edge.srcKey)!;
        const dst = idByKey.get(edge.dstKey)!;
        draftEdgeKeys.add(edgeKey(src, dst));
        // 草案字段名归一：relationType → meta.relation（与委托书约定一致），
        // rationale/provenance 原样保留——每条边都有出处（euclid-site 传统）。
        const meta = {
          relation: edge.meta?.relationType ?? "prerequisite",
          rationale: edge.meta?.rationale,
          provenance: edge.meta?.provenance,
        };
        const key = edgeKey(src, dst);
        if (existingEdgeKeys.has(key)) {
          await trx
            .updateTable("knowledge_edge")
            .set({ weight: edge.weight.toString(), meta })
            .where("graph_id", "=", graphId)
            .where("src", "=", src)
            .where("dst", "=", dst)
            .execute();
          edgesUpdated++;
        } else {
          await trx
            .insertInto("knowledge_edge")
            .values({ graph_id: graphId, src, dst, weight: edge.weight.toString(), meta })
            .execute();
          edgesInserted++;
        }
      }

      // ── 3.5 讲解正文 upsert（若存在 knowledge-content-draft.json）────
      // 与节点/边同事务：种子部署要么图结构和讲解一起成功，要么一起失败，
      // 避免新环境出现「有城市但没有说明书」的半初始化状态。
      const contentReport = contentDraft ? await upsertKnowledgeContents(trx, contentDraft) : null;

      // ── 4. 孤儿报告：库里在、草案里不在的节点与边 ──────────────
      // 审阅场景：不自动删除（可能是教师误删草案行），但必须显式报告。
      const orphanNodes = existingPoints.filter((p) => !nodeKeys.has(p.key) && !p.key.startsWith("kp-"));
      // kp-* 前缀是 demo 演示节点（demo-graph），不属于本图谱也不算孤儿——它们保留作开发参考。
      const orphanEdges = existingEdges.filter((e) => !draftEdgeKeys.has(edgeKey(e.src, e.dst)));

      // ── 5. demo 学生进度重置 ───────────────────────────────────
      let resetInfo: { startIds: number[]; explorableIds: number[] } | null = null;
      if (RESET_DEMO_PROGRESS) {
        // 0004 迁移后 student 表已并入 "user"：原 demo-student 由 seed-users 认领为 student1（id 保留）。
        // 重置对象按 username 匹配 student1/demo-student 两者之一，谁存在重置谁。
        const demo = await trx
          .selectFrom("user")
          .select(["id"])
          .where("username", "in", ["student1", "demo-student"])
          .where("role", "=", "student")
          .orderBy("id", "asc")
          .executeTakeFirst();

        if (demo) {
          // 清空旧进度：图谱换代后旧进度（demo-graph 节点）已无意义。
          await trx.deleteFrom("student_exploration").where("student_id", "=", demo.id).execute();

          // 起始节点 → explored。
          const startIds = effectiveStartKeys.map((k) => idByKey.get(k)!);
          const now = new Date();
          for (const id of startIds) {
            await trx
              .insertInto("student_exploration")
              .values({ student_id: demo.id, knowledge_id: id, state: "explored", explored_at: now })
              .execute();
          }

          // 起始节点的未探索邻居 → explorable（与探索时同一套无向邻接语义，w>0）。
          const neighbors = new Set<number>();
          for (const edge of draft.edges) {
            if (edge.weight <= 0) continue;
            const src = idByKey.get(edge.srcKey)!;
            const dst = idByKey.get(edge.dstKey)!;
            if (startIds.includes(src) && !startIds.includes(dst)) neighbors.add(dst);
            if (startIds.includes(dst) && !startIds.includes(src)) neighbors.add(src);
          }
          const explorableIds = [...neighbors];
          for (const id of explorableIds) {
            await trx
              .insertInto("student_exploration")
              .values({ student_id: demo.id, knowledge_id: id, state: "explorable" })
              .execute();
          }
          resetInfo = { startIds, explorableIds };
        }
      }

      return {
        graphId,
        graphVersion,
        nodesInserted,
        nodesUpdated,
        edgesInserted,
        edgesUpdated,
        orphanNodeKeys: orphanNodes.map((p) => p.key),
        orphanEdgeCount: orphanEdges.length,
        contentReport,
        resetInfo,
      };
    });

    // 失效的物化相关度：图谱 version +1 后旧的计算结果全部作废。
    // 重算由 recompute 流程按需执行，这里只报告（导入器不背计算的锅）。
    const relevanceCount = await db
      .selectFrom("question_knowledge_relevance")
      .select((eb) => eb.fn.countAll().as("cnt"))
      .executeTakeFirstOrThrow();

    console.log("── 导入完成 ──────────────────────────────");
    console.log(`图谱：${GRAPH_KEY}（id=${report.graphId}，version=${report.graphVersion}）`);
    console.log(`节点：新增 ${report.nodesInserted}，更新 ${report.nodesUpdated}，合计 ${report.nodesInserted + report.nodesUpdated} / 草案 ${draft.nodes.length}`);
    console.log(`边：  新增 ${report.edgesInserted}，更新 ${report.edgesUpdated}，合计 ${report.edgesInserted + report.edgesUpdated} / 草案 ${draft.edges.length}`);
    if (report.contentReport) {
      console.log(`正文：入库/更新 ${report.contentReport.upserted} / 种子 ${contentDraft?.contents.length ?? 0}`);
      if (report.contentReport.unmatchedKeys.length > 0) {
        console.warn(`⚠️  正文种子有 ${report.contentReport.unmatchedKeys.length} 个 key 未匹配知识点：${report.contentReport.unmatchedKeys.join(", ")}`);
      }
    } else {
      console.log("正文：未发现 knowledge-content-draft.json，跳过");
    }
    console.log(`起始节点（explored）：${effectiveStartKeys.join(", ")}`);
    if (report.resetInfo) {
      console.log(`demo 学生进度已重置：${report.resetInfo.startIds.length} 个 explored，${report.resetInfo.explorableIds.length} 个 explorable`);
    } else {
      console.log("demo 学生进度未重置（RESET_DEMO_PROGRESS=0）");
    }
    if (report.orphanNodeKeys.length > 0) {
      console.warn(`⚠️  孤儿节点（库里有、草案里没有，未自动删除，请教师审阅确认）：${report.orphanNodeKeys.join(", ")}`);
    }
    if (report.orphanEdgeCount > 0) {
      console.warn(`⚠️  孤儿边 ${report.orphanEdgeCount} 条（同上，未自动删除）`);
    }
    const stale = Number((relevanceCount as { cnt: string | number }).cnt);
    if (stale > 0) {
      console.warn(`⚠️  物化相关度表有 ${stale} 行基于旧 graph_version，需要时执行重算（recompute）`);
    }
  } finally {
    await db.destroy();
  }
}

main().catch((err) => {
  console.error("导入失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
