/**
 * graph/dijkstra.ts —— 加权知识图谱上的相关度计算。
 *
 * ── 业务语义（spec「相关度定义（已确认）」）────────────────────────
 *   边权 w ∈ (0, 1] 表示两个知识点「有多相关」，越大越近。
 *   但 Dijkstra 求的是「最小代价路径」，所以我们把权转换为距离：
 *       边距离   d = 1 / w      （w 越大 → d 越小 → 越近）
 *       路径距离 D = Σ 1/wᵢ
 *       相关度   R = 1 / D_min   （最短路径距离的倒数）
 *   特例：
 *     - w = 0 的边视为不存在（建图时直接跳过）；
 *     - 节点与自身 R = 1；
 *     - 不连通的节点 R = 0；
 *     - 直接相邻时 D = 1/w，故 R = w —— 与「直接相关度=边权」自然统一。
 *
 *   验证直觉（spec 示例表）：
 *     两跳 w=1,1     → D = 1+1 = 2     → R = 0.5
 *     两跳 w=0.5,0.5 → D = 2+2 = 4     → R = 0.25
 *     两跳 w=0.1,0.1 → D = 10+10 = 20  → R = 0.05
 *
 * ── 为什么在应用层算而不是 SQL 里算？───────────────────────────
 *   图规模（数百~数万节点）一次邻接表 SELECT 就能全量加载进内存，
 *   graphology 的 Dijkstra 是成熟的 O((V+E)logV) 实现，比递归 CTE 快且稳定；
 *   SQL 递归 CTE 只留给小半径（≤3~4 跳）的邻域查询（见 AGENTS.md §4）。
 *   计算结果物化到 question_knowledge_relevance 表，查询时不再算图。
 *
 * ── 关于方向 ─────────────────────────────────────────────────
 *   知识关联在建模上是有向边（src → dst），但相关度按「无向」处理——
 *   两个知识点的远近不随观察方向改变。因此直接用 UndirectedGraph：
 *   每条数据库边对应图里的一条无向边。若未来确认方向语义，
 *   换 DirectedGraph 并决定双向入图策略即可，改动集中在 buildGraph。
 *
 * ── 关于 graphology-shortest-path 的 API ─────────────────────
 *   dijkstra.singleSource() 返回的是「最短路径树」（每个节点的路径数组），
 *   而不是距离表。所以这里的路径距离 = 沿路径逐边把 cost 加起来。
 *   这是库作者的接口取舍：多数用户要的是路径本身，距离只是副产品。
 */
import { UndirectedGraph } from "graphology";
import { dijkstra } from "graphology-shortest-path";

/** 邻接表输入：一条边的最小信息。weight 必须在 (0, 1]；w=0 的边在建图时被剔除。 */
export interface EdgeInput {
  src: number;
  dst: number;
  weight: number;
}

export interface BuiltGraph {
  graph: UndirectedGraph;
  /** 无序节点对 → 最小 cost（重复边取更「近」的那条），供累加路径距离用。 */
  pairCost: Map<string, number>;
}

/** 无序节点对的规范 key：小编号在前，保证 (a,b) 与 (b,a) 同键。 */
function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * 把邻接表建成 graphology 无向图。
 *   - 边属性 cost = 1/w，是 Dijkstra 的最小化目标；
 *   - w = 0 的边不入图（等价于距离无穷大）；
 *   - 自环边无意义，跳过；
 *   - 重复边（含反向重复）保留 cost 更小的那条——「更近」的关联赢。
 */
export function buildGraph(edges: EdgeInput[]): BuiltGraph {
  const graph = new UndirectedGraph();
  const pairCost = new Map<string, number>();

  for (const edge of edges) {
    if (edge.weight <= 0) continue; // w = 0 视为无边
    const src = String(edge.src);
    const dst = String(edge.dst);
    if (src === dst) continue; // 自环无意义
    const cost = 1 / edge.weight;
    const key = pairKey(src, dst);
    const existing = pairCost.get(key);
    if (existing !== undefined && existing <= cost) continue; // 已有更近的边
    pairCost.set(key, cost);
    // mergeEdge：节点/边不存在则自动创建，已存在则合并属性。
    // 注意与 addEdge 的区别：addEdge 要求节点必须先存在，否则抛 NotFoundGraphError。
    graph.mergeEdge(src, dst, { cost });
  }
  return { graph, pairCost };
}

/**
 * 单源最短距离表：source → 所有可达节点的最小路径距离。
 * 不可达节点不在返回的 Map 中；源节点自身距离为 0。
 */
export function singleSourceDistances(built: BuiltGraph, source: number): Map<number, number> {
  const { graph, pairCost } = built;
  const sourceKey = String(source);
  const result = new Map<number, number>();
  if (!graph.hasNode(sourceKey)) return result;

  // 注意：source 统一用 Number 作 Map 键。若调用方传入字符串数字，
  // 这里也必须归一化——否则 "1" 与 1 是两个键，物化时会产生重复行。
  result.set(Number(source), 0);

  // singleSource 返回 { 节点key: 从 source 到它的最短路径（节点 key 数组）}
  const paths = dijkstra.singleSource(graph, sourceKey, "cost") as Record<string, string[]>;
  for (const [key, path] of Object.entries(paths)) {
    // 沿路径逐边累加 cost。重复边取最小 cost（与建图时的取舍一致）。
    let distance = 0;
    for (let i = 1; i < path.length; i++) {
      const cost = pairCost.get(pairKey(path[i - 1]!, path[i]!));
      if (cost === undefined) {
        // 理论上不会发生：路径由同一张图算出。防御式处理。
        distance = Number.POSITIVE_INFINITY;
        break;
      }
      distance += cost;
    }
    result.set(Number(key), distance);
  }
  return result;
}

/**
 * 相关度换算：R = 1 / D_min。
 *   - 自身（D = 0）约定 R = 1；
 *   - 不可达（undefined）返回 0。
 */
export function relevanceFromDistance(distance: number | undefined): number {
  if (distance === undefined || !Number.isFinite(distance)) return 0;
  if (distance === 0) return 1;
  return 1 / distance;
}

/**
 * 一站式计算：给定邻接表与源节点，返回 { 知识点id → 相关度 R }。
 * 这是 recompute.ts 的主要入口；单独导出便于单元测试。
 */
export function computeRelevance(edges: EdgeInput[], source: number): Map<number, number> {
  const built = buildGraph(edges);
  const distances = singleSourceDistances(built, source);
  const result = new Map<number, number>();
  for (const [nodeId, distance] of distances) {
    result.set(nodeId, relevanceFromDistance(distance));
  }
  return result;
}
