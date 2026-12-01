/**
 * exploration/service.ts —— 探索/点亮核心循环的领域逻辑。
 *
 * 为什么单独成模块而不是直接写进路由？
 *   这是本项目「系列玩法里程碑」的第一个（后续还有习题/战斗、错题本、教师编辑器），
 *   探索状态机将被它们复用（答对题推进 developing、错题解锁 hints 等）。
 *   因此规则集中在这里，路由只做 HTTP 翻译。
 *
 * ── 核心规则（最小合理实现，待定项已标注）─────────────────────
 *   1. 相邻按「无向」理解：边 (src, dst) 无论方向都视为相邻。
 *      待确认：未来课程地图可能要求按方向推进（先修→后继）。
 *   2. 可探索（explorable）= 与任意已探索节点相邻；
 *      特例：学生一个已探索节点都没有时，任意节点都可作为「起始节点」探索。
 *   3. 探索成功后：目标节点置 explored（记录 explored_at），
 *      其所有未探索邻居 upsert 为 explorable（持久化，不靠每次推导——
 *      未来的 developing/mastered 状态机需要落行承载时间维度）。
 *   4. w = 0 的边视为「不相干/无边」（spec 约定），不产生可探索性。
 *   5. 已过期边（end 非空）不参与邻接判断，与读图口径一致。
 *
 * 多步写入全部放在一个事务里：探索不是「写一行」而是状态机迁移，
 * 半完成状态（点亮了但邻居没解锁）对学生就是 bug。
 */
import type { Kysely } from "kysely";
import { sql } from "kysely";
import type { Database, ExplorationStateLiteral } from "../db/types.js";
import type { StudentMap, StudentMapNode, ExploreResult } from "@teacher/shared";

/** 探索失败的业务错误：路由层按 code 映射 HTTP 状态码。 */
export class ExploreError extends Error {
  constructor(
    public readonly code: "STUDENT_NOT_FOUND" | "NODE_NOT_FOUND" | "ALREADY_EXPLORED" | "NOT_EXPLORABLE",
    message: string,
  ) {
    super(message);
    this.name = "ExploreError";
  }
}

interface ExplorationRow {
  knowledge_id: number;
  state: ExplorationStateLiteral;
  explored_at: Date | null;
  /** numeric(6,3)（0006 迁移起小数化）——node-postgres 以 string 返回，出口处 Number() 转换。 */
  build_level: string;
}

/**
 * 加载学生在指定图谱上的探索进度 + 图结构，合成「个人地图」视图。
 * 没有进度行的节点状态为 unexplored（不落行的缺省语义）。
 *
 * 节点成员的界定（多图共存的关键）：
 *   knowledge_point 是全局节点池，「属于哪张图」由边引用界定。
 *   只返回「被本图未过期边引用」或「学生在本图上有进度行」的节点——
 *   其他图谱的节点（如 demo-graph 的 kp-addition）不出现在本图视野里，
 *   否则学生地图会混入不属于这张图的迷雾幽灵点。
 */
export async function loadStudentMap(
  db: Kysely<Database>,
  studentId: number,
  graphId: number,
): Promise<StudentMap> {
  const [allPoints, edges, explorations, graph, practiceRows] = await Promise.all([
    db.selectFrom("knowledge_point").selectAll().where("end", "is", null).execute(),
    db
      .selectFrom("knowledge_edge")
      .selectAll()
      .where("graph_id", "=", graphId)
      .where("end", "is", null)
      .execute(),
    db
      .selectFrom("student_exploration")
      .select(["knowledge_id", "state", "explored_at", "build_level"])
      .where("student_id", "=", studentId)
      .execute(),
    db.selectFrom("graph").select("key").where("id", "=", graphId).executeTakeFirstOrThrow(),
    // 成就计数（里程碑 9）：按「question_knowledge 直接关联的知识点」分组聚合。
    //   - 直接相关 = question_knowledge 表中直连该知识点的题，不含间接相关度
    //     （物化表 question_knowledge_relevance 不参与——委托书的明确口径）；
    //   - 练习数 = 该学生在该知识点语境下作答过（student_answer.knowledge_id 命中）
    //     且与该知识点直接关联的去重题数；
    //   - 做对数 = 「最近一次作答为对」的去重题数（用户裁决口径，非「曾答对」）：
    //     每题按 (answered_at, id) 取最新一条作答，该条 correct 才计入。
    //     实现：PostgreSQL DISTINCT ON 取每题最新作答后再聚合，
    //     参数化走 Kysely 绑定（studentId），无字符串拼接。
    // 注意作答语境过滤：同一题在不同知识点语境下的作答各计各的——
    // student_answer.knowledge_id 必须等于该知识点本身，否则「在别的知识点
    // 战斗里遇到的间接题」会虚增本知识点的练习数。
    db
      .selectFrom("question_knowledge as qk")
      .innerJoin(
        (qb) =>
          qb
            .selectFrom("student_answer as sa")
            .select(["sa.question_id", "sa.knowledge_id", "sa.correct"])
            .distinctOn(["sa.question_id", "sa.knowledge_id"])
            .where("sa.student_id", "=", studentId)
            .orderBy("sa.question_id")
            .orderBy("sa.knowledge_id")
            .orderBy("sa.answered_at", "desc")
            .orderBy("sa.id", "desc")
            .as("latest_answer"),
        (join) =>
          join
            .onRef("latest_answer.question_id", "=", "qk.question_id")
            .onRef("latest_answer.knowledge_id", "=", "qk.knowledge_id"),
      )
      .select([
        "qk.knowledge_id as knowledgeId",
        sql<number>`count(distinct latest_answer.question_id)`.as("practiceTotal"),
        sql<number>`count(distinct latest_answer.question_id) filter (where latest_answer.correct)`.as(
          "practiceCorrect",
        ),
      ])
      .groupBy("qk.knowledge_id")
      .execute(),
  ]);

  const memberIds = new Set<number>();
  for (const edge of edges) {
    memberIds.add(edge.src);
    memberIds.add(edge.dst);
  }
  for (const row of explorations) {
    memberIds.add(row.knowledge_id);
  }
  const points = allPoints.filter((point) => memberIds.has(point.id));

  const stateByKnowledge = new Map<number, ExplorationRow>(explorations.map((r) => [r.knowledge_id, r]));
  const practiceByKnowledge = new Map(practiceRows.map((r) => [r.knowledgeId, r]));

  const nodes: StudentMapNode[] = points.map((point) => {
    const exploration = stateByKnowledge.get(point.id);
    const practice = practiceByKnowledge.get(point.id);
    return {
      id: point.id,
      key: point.key,
      meta: point.meta,
      state: exploration?.state ?? "unexplored",
      exploredAt: exploration?.explored_at?.toISOString() ?? null,
      buildLevel: Number(exploration?.build_level ?? 0),
      practiceCorrect: Number(practice?.practiceCorrect ?? 0),
      practiceTotal: Number(practice?.practiceTotal ?? 0),
    };
  });

  return {
    studentId,
    graphKey: graph.key,
    nodes,
    edges: edges.map((row) => ({
      graphId: row.graph_id,
      src: row.src,
      dst: row.dst,
      weight: Number(row.weight),
      meta: row.meta,
      start: row.start?.toISOString() ?? null,
      end: row.end?.toISOString() ?? null,
    })),
  };
}

/**
 * 从边集合构建无向邻接表（w > 0 才通行）。
 * 返回 Map<nodeId, Set<相邻 nodeId>>——纯粹的数据变换，单独抽出便于单元测试。
 */
export function buildAdjacency(edges: Array<{ src: number; dst: number; weight: number }>): Map<number, Set<number>> {
  const adjacency = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    let bucket = adjacency.get(a);
    if (!bucket) {
      bucket = new Set();
      adjacency.set(a, bucket);
    }
    bucket.add(b);
  };
  for (const edge of edges) {
    // w = 0 视为无边（spec 约定）；自重边也跳过。
    if (edge.weight <= 0 || edge.src === edge.dst) continue;
    link(edge.src, edge.dst);
    link(edge.dst, edge.src);
  }
  return adjacency;
}

/**
 * 探索一个知识点（写模型，事务内执行）。
 *
 * 校验顺序刻意「先存在性、后状态机」：
 * 404 语义（资源不存在）优先于 409/422（状态不允许），客户端才能正确区分两类失败。
 */
export async function exploreKnowledge(
  db: Kysely<Database>,
  studentId: number,
  graphId: number,
  knowledgeId: number,
): Promise<ExploreResult> {
  return db.transaction().execute(async (trx) => {
    // ── 存在性校验 ────────────────────────────────────────────
    const student = await trx
      .selectFrom("user")
      .select("id")
      .where("role", "=", "student")
      .where("id", "=", studentId)
      .executeTakeFirst();
    if (!student) throw new ExploreError("STUDENT_NOT_FOUND", "学生不存在");

    const point = await trx
      .selectFrom("knowledge_point")
      .select(["id", "key", "meta"])
      .where("id", "=", knowledgeId)
      .executeTakeFirst();
    if (!point) throw new ExploreError("NODE_NOT_FOUND", "知识点不存在");

    // ── 读取当前进度与图结构 ─────────────────────────────────
    const [explorations, edges] = await Promise.all([
      trx
        .selectFrom("student_exploration")
        .select(["knowledge_id", "state"])
        .where("student_id", "=", studentId)
        .execute(),
      trx
        .selectFrom("knowledge_edge")
        .select(["src", "dst", "weight"])
        .where("graph_id", "=", graphId)
        .where("end", "is", null)
        .execute(),
    ]);

    const stateByKnowledge = new Map(explorations.map((r) => [r.knowledge_id, r.state]));
    const currentState = stateByKnowledge.get(knowledgeId) ?? "unexplored";

    if (currentState === "explored" || currentState === "developing" || currentState === "mastered") {
      throw new ExploreError("ALREADY_EXPLORED", "该知识点已点亮，无需重复探索");
    }

    // ── 可探索性校验：与已探索节点相邻，或学生尚无起点（起始节点特例）──
    const adjacency = buildAdjacency(edges.map((e) => ({ src: e.src, dst: e.dst, weight: Number(e.weight) })));
    const exploredIds = new Set(
      explorations
        .filter((r) => r.state === "explored" || r.state === "developing" || r.state === "mastered")
        .map((r) => r.knowledge_id),
    );
    const hasStartingPoint = exploredIds.size > 0;
    const adjacentToExplored = [...exploredIds].some((id) => adjacency.get(id)?.has(knowledgeId));

    if (hasStartingPoint && !adjacentToExplored) {
      throw new ExploreError("NOT_EXPLORABLE", "该知识点不在可探索范围内：需要先点亮与其相邻的知识点");
    }

    // ── 状态机迁移（三步写入，同事务）────────────────────────
    // 1. 目标节点 → explored。用 INSERT ... ON CONFLICT 而不是先查再写，
    //    靠主键约束天然防并发双击产生重复行。
    const exploredRow = await trx
      .insertInto("student_exploration")
      .values({
        student_id: studentId,
        knowledge_id: knowledgeId,
        state: "explored",
        explored_at: new Date(),
      })
      .onConflict((oc) =>
        oc.columns(["student_id", "knowledge_id"]).doUpdateSet({
          state: "explored",
          explored_at: new Date(),
          updated_at: new Date(),
        }),
      )
      .returning(["explored_at", "build_level"])
      .executeTakeFirstOrThrow();

    // 2. 未探索的相邻节点 → explorable。已在进阶状态（explored/developing/mastered）的不动。
    const neighbors = adjacency.get(knowledgeId) ?? new Set<number>();
    const newlyExplorableIds: number[] = [];
    for (const neighborId of neighbors) {
      const neighborState = stateByKnowledge.get(neighborId);
      if (neighborState === "explored" || neighborState === "developing" || neighborState === "mastered") {
        continue;
      }
      const wasExplorable = neighborState === "explorable";
      await trx
        .insertInto("student_exploration")
        .values({ student_id: studentId, knowledge_id: neighborId, state: "explorable" })
        .onConflict((oc) =>
          oc.columns(["student_id", "knowledge_id"]).doUpdateSet({ state: "explorable", updated_at: new Date() }),
        )
        .execute();
      if (!wasExplorable) newlyExplorableIds.push(neighborId);
    }

    return {
      node: {
        id: point.id,
        key: point.key,
        meta: point.meta,
        state: "explored",
        exploredAt: (exploredRow.explored_at ?? new Date()).toISOString(),
        buildLevel: Number(exploredRow.build_level),
        // 刚点亮的节点尚无作答事实属正常情形；成就计数以下次拉地图时的聚合为准。
        practiceCorrect: 0,
        practiceTotal: 0,
      },
      newlyExplorableIds,
    };
  });
}
