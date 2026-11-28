/**
 * NodeDetailPanel —— 知识点详情面板（React 负责 UI，Phaser 不画表单/按钮）。
 *
 * 这是“游戏层做地图，UI 层做应用界面”的典型例子：
 * Phaser 发出 node:select，store 记录 selectedId，本组件订阅 selectedId 后渲染。
 */
import { useGraphStore } from "./store";

function displayName(metaName: unknown, fallback: string): string {
  return typeof metaName === "string" && metaName.length > 0 ? metaName : fallback;
}

export function NodeDetailPanel() {
  // selector 订阅是 zustand 性能模型的核心：字段不变时本组件不重渲染。
  const selectedId = useGraphStore((state) => state.selectedId);
  const nodes = useGraphStore((state) => state.nodes);
  const edges = useGraphStore((state) => state.edges);
  const exploredIds = useGraphStore((state) => state.exploredIds);
  const clearSelection = useGraphStore((state) => state.clearSelection);
  const markExplored = useGraphStore((state) => state.markExplored);

  if (selectedId === null) return null;
  const point = nodes.find((node) => node.id === selectedId);
  if (!point) return null;

  const relatedEdges = edges.filter((edge) => edge.src === selectedId || edge.dst === selectedId);
  const alreadyExplored = exploredIds.includes(selectedId);

  return (
    <aside className="detail-panel" aria-label="知识点详情">
      <div className="detail-panel__header">
        <div>
          <p className="detail-panel__eyebrow">知识点</p>
          <h2>{displayName(point.meta.name, point.key)}</h2>
        </div>
        <button type="button" className="icon-button" onClick={clearSelection} aria-label="关闭详情面板">
          ×
        </button>
      </div>

      <dl className="detail-list">
        <div>
          <dt>业务 key</dt>
          <dd>{point.key}</dd>
        </div>
        <div>
          <dt>直接关联</dt>
          <dd>{relatedEdges.length} 条边</dd>
        </div>
        <div>
          <dt>关联习题</dt>
          <dd>占位：下一里程碑接入习题 API</dd>
        </div>
      </dl>

      <button
        type="button"
        className="primary-button"
        disabled={alreadyExplored}
        onClick={() => markExplored(selectedId)}
      >
        {alreadyExplored ? "已标记探索" : "标记已探索（本地占位）"}
      </button>
      <p className="detail-panel__hint">当前仅写入内存 store 演示交互，学生进度落库将在后续里程碑实现。</p>
    </aside>
  );
}
