/**
 * graph/components.ts —— 连通分量（孤岛检测）的纯函数实现（里程碑 7）。
 *
 * 业务语义（spec/AGENTS 约定）：
 *   - 边按无向理解（探索/教学结构都不因存储方向改变可达性）；
 *   - w = 0 视为「不相干/无边」，不参与连通；
 *   - 没有任何有效边的节点本身就是一个大小为 1 的分量——
 *     这正是教师最该看到的「孤岛」。
 *
 * 为什么放在 graph/ 而不是路由里？
 *   连通性是纯图算法，路由只负责 HTTP 翻译；
 *   纯函数可以直接做无数据库单元测试（环、自环、w=0、多分量）。
 */
export interface ComponentNodeInput {
  id: number;
  key: string;
  name: string;
  moduleName: string;
}

export interface ComponentEdgeInput {
  src: number;
  dst: number;
  weight: number;
}

export interface GraphComponentResult {
  index: number;
  size: number;
  nodes: ComponentNodeInput[];
}

/**
 * 计算无向连通分量。
 * 输出排序：大小降序；并列时按分量内最小节点 id 升序（结果稳定，可测试）。
 * 分量内部节点按 id 升序。
 */
export function connectedComponents(
  nodes: ComponentNodeInput[],
  edges: ComponentEdgeInput[],
): GraphComponentResult[] {
  const adjacency = new Map<number, Set<number>>();
  for (const node of nodes) adjacency.set(node.id, new Set());
  for (const edge of edges) {
    if (edge.weight <= 0 || edge.src === edge.dst) continue;
    if (!adjacency.has(edge.src) || !adjacency.has(edge.dst)) continue;
    adjacency.get(edge.src)!.add(edge.dst);
    adjacency.get(edge.dst)!.add(edge.src);
  }

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const visited = new Set<number>();
  const components: GraphComponentResult[] = [];

  for (const node of [...nodes].sort((a, b) => a.id - b.id)) {
    if (visited.has(node.id)) continue;
    //  iterative DFS：分量最大不过节点总数，但递归在极端长链下仍有爆栈风险，
    //  教学图谱虽小，迭代写法成本一样低。
    const stack = [node.id];
    const memberIds: number[] = [];
    visited.add(node.id);
    while (stack.length > 0) {
      const current = stack.pop()!;
      memberIds.push(current);
      for (const neighbor of adjacency.get(current) ?? []) {
        if (!visited.has(neighbor)) {
          visited.add(neighbor);
          stack.push(neighbor);
        }
      }
    }
    memberIds.sort((a, b) => a - b);
    components.push({
      index: 0, // 排序后统一编号
      size: memberIds.length,
      nodes: memberIds.map((id) => byId.get(id)!).filter(Boolean),
    });
  }

  components.sort((a, b) => b.size - a.size || Math.min(...a.nodes.map((n) => n.id)) - Math.min(...b.nodes.map((n) => n.id)));
  return components.map((component, idx) => ({ ...component, index: idx + 1 }));
}
