/**
 * NodeDetailPanel —— 知识点详情面板（React 负责 UI，Phaser 不画表单/按钮）。
 *
 * 里程碑 3 的关键变化：「探索」从本地占位升级为真实服务端动作。
 *   - 只有 explorable 状态的节点显示「探索」按钮；
 *   - 点击后走 store.exploreNode（乐观更新+失败回滚）；
 *   - 成功后通过事件桥发 explore:success，游戏层播点亮动画。
 *
 * 为什么动画事件在 UI 层发而不是 store 里发？
 *   store 是纯粹的状态容器，不知道「动画」这种表现层概念；
 *   面板（React）是「用户意图 → 领域动作 → 表现反馈」的编排者，
 *   这正是分层约定里 UI 层的本职。
 */
import { useEffect, useRef, useState } from "react";
import { knowledgeContentResultSchema, type KnowledgeContentResult } from "@teacher/shared";
import { gameBridge } from "../bridge";
import { apiFetch } from "../lib/api";
import { renderKnowledgeMarkdown } from "../lib/markdown";
import { useMapStore } from "./store";

function displayName(metaName: unknown, fallback: string): string {
  return typeof metaName === "string" && metaName.length > 0 ? metaName : fallback;
}

/** 讲解正文的加载状态机：折叠未加载 → 展开即懒加载一次。 */
type ContentState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "loaded"; content: KnowledgeContentResult; html: string }
  | { kind: "error"; message: string };

/**
 * 知识点讲解正文折叠区。
 *
 * 设计决策：
 *   - 懒加载：正文是长文本，只有用户显式展开才发请求（知识点会话内缓存）；
 *   - markdown 走 lib/markdown.ts：先转义 raw HTML 再用 marked 渲染后 innerHTML 注入，
 *     避免教师可编辑正文带来 HTML 注入面，同时正确显示数学不等号；
 *   - AI 补写且未审核的内容挂「AI 补充·待教师审核」角标， provenance 对学生透明。
 */
function KnowledgeContentSection({ studentId, knowledgeId }: { studentId: number; knowledgeId: number }) {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<ContentState>({ kind: "idle" });
  // 防止竞态：展开-收起-换节点后旧响应落地覆盖新节点内容。
  const requestSeq = useRef(0);

  useEffect(() => {
    // 换节点时重置折叠区：内容跟着知识点走，不串台。
    setExpanded(false);
    setState({ kind: "idle" });
  }, [knowledgeId]);

  useEffect(() => {
    if (!expanded || state.kind !== "idle") return;
    const seq = ++requestSeq.current;
    setState({ kind: "loading" });
    void (async () => {
      const result = await apiFetch<unknown>(`/api/students/${studentId}/knowledge/${knowledgeId}/content`);
      if (seq !== requestSeq.current) return;
      if (!result.ok || result.data === null) {
        setState({ kind: "error", message: result.message ?? "讲解正文加载失败" });
        return;
      }
      const parsed = knowledgeContentResultSchema.safeParse(result.data);
      if (!parsed.success) {
        setState({ kind: "error", message: "内容格式异常" });
        return;
      }
      const html = await renderKnowledgeMarkdown(parsed.data.body_md);
      setState({ kind: "loaded", content: parsed.data, html });
    })();
  }, [expanded, state.kind, studentId, knowledgeId]);

  return (
    <section className="knowledge-content" aria-label="知识点讲解">
      <button
        type="button"
        className="knowledge-content__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className={`knowledge-content__chevron${expanded ? " is-open" : ""}`} aria-hidden>
          ▸
        </span>
        {expanded ? "收起详细讲解" : "展开查看详细讲解"}
      </button>
      {expanded && (
        <div className="knowledge-content__body">
          {state.kind === "loading" && <p className="knowledge-content__status">讲解加载中…</p>}
          {state.kind === "error" && <p className="knowledge-content__status is-error">{state.message}</p>}
          {state.kind === "loaded" && (
            <>
              {state.content.source === "ai" && state.content.review_status === "pending" && (
                <span className="knowledge-content__ai-badge" role="note">
                  AI 补充 · 待教师审核
                </span>
              )}
              <div
                className="knowledge-content__markdown"
                // raw HTML 已在 lib/markdown.ts 中转义，见组件头注释。
                dangerouslySetInnerHTML={{ __html: state.html }}
              />
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** 状态的中文展示名。迷雾中的节点不给任何信息（连名字都是「？」）。 */
const STATE_LABELS: Record<string, string> = {
  unexplored: "未知区域",
  explorable: "可探索",
  explored: "已点亮",
  developing: "建设中",
  mastered: "已掌握",
};

export function NodeDetailPanel() {
  // selector 订阅是 zustand 性能模型的核心：字段不变时本组件不重渲染。
  const selectedId = useMapStore((state) => state.selectedId);
  const nodes = useMapStore((state) => state.nodes);
  const edges = useMapStore((state) => state.edges);
  const exploringId = useMapStore((state) => state.exploringId);
  const exploreError = useMapStore((state) => state.exploreError);
  const clearSelection = useMapStore((state) => state.clearSelection);
  const exploreNode = useMapStore((state) => state.exploreNode);
  const clearExploreError = useMapStore((state) => state.clearExploreError);
  const startBattle = useMapStore((state) => state.startBattle);
  const openWrongBookForKnowledge = useMapStore((state) => state.openWrongBookForKnowledge);
  const studentId = useMapStore((state) => state.studentId);
  // 本知识点的错题数（局部错题本徽标）——全局错题本在首载时已拉取，
  // 这里只做纯前端计数，不为每个节点详情发请求。
  const wrongEntries = useMapStore((state) => state.wrongBook.entries);

  if (selectedId === null) return null;
  const node = nodes.find((n) => n.id === selectedId);
  if (!node) return null;

  const localWrongCount = wrongEntries.filter(
    (entry) => entry.knowledgeId === selectedId && entry.unresolved,
  ).length;

  const isFog = node.state === "unexplored";
  const canExplore = node.state === "explorable";
  const isExploring = exploringId === selectedId;
  // 战斗入口：已点亮族（explored/developing/mastered）的节点才能开战——
  // 「习题基于已经点开的知识点构建」（spec）。
  const canBattle = node.state === "explored" || node.state === "developing" || node.state === "mastered";

  // 关联边统计对迷雾节点隐藏——信息遮蔽也是战争迷雾体验的一部分。
  const relatedEdges = isFog
    ? []
    : edges.filter((edge) => edge.src === selectedId || edge.dst === selectedId);

  const handleExplore = async () => {
    clearExploreError();
    const success = await exploreNode(selectedId);
    if (success) {
      // 探索成功：用服务端校准后的状态通知游戏层播动画。
      // newlyExplorableIds 从 store 当前快照推导——与服务端确认一致。
      const confirmed = useMapStore.getState().nodes;
      const newly = confirmed
        .filter(
          (n) =>
            n.state === "explorable" &&
            useMapStore
              .getState()
              .edges.some(
                (edge) =>
                  (edge.src === selectedId && edge.dst === n.id) || (edge.dst === selectedId && edge.src === n.id),
              ),
        )
        .map((n) => n.id);
      gameBridge.emit("explore:success", { knowledgePointId: selectedId, newlyExplorableIds: newly });
    } else {
      const reason = useMapStore.getState().exploreError ?? "探索失败";
      gameBridge.emit("explore:failed", { knowledgePointId: selectedId, reason });
    }
  };

  return (
    <aside className="detail-panel" aria-label="知识点详情">
      <div className="detail-panel__header">
        <div>
          <p className="detail-panel__eyebrow">{STATE_LABELS[node.state] ?? node.state}</p>
          <h2>{isFog ? "？？" : displayName(node.meta.name, node.key)}</h2>
        </div>
        <button type="button" className="icon-button" onClick={clearSelection} aria-label="关闭详情面板">
          ×
        </button>
      </div>

      {isFog ? (
        <p className="detail-panel__fog-hint">迷雾笼罩的区域。点亮相邻的知识点后，这里才会显现。</p>
      ) : (
        <>
          {typeof node.meta.description === "string" && node.meta.description.length > 0 && (
            <p className="detail-panel__description">{node.meta.description}</p>
          )}
          <KnowledgeContentSection studentId={studentId} knowledgeId={selectedId} />
          <dl className="detail-list">
          <div>
            <dt>业务 key</dt>
            <dd>{node.key}</dd>
          </div>
          <div>
            <dt>直接关联</dt>
            <dd>{relatedEdges.length} 条边</dd>
          </div>
          <div>
            <dt>建设度</dt>
            <dd>
              {"★".repeat(Math.floor(node.buildLevel)) || "—"} {node.buildLevel.toFixed(1)}/5
              <span className="detail-panel__tbc">（答对习题推进，收益按相关度缩放）</span>
            </dd>
          </div>
          <div>
            <dt>成就</dt>
            <dd>
              {node.practiceTotal > 0 ? (
                <>
                  <strong className="detail-panel__achievement">
                    {node.practiceCorrect}/{node.practiceTotal}
                  </strong>
                  <span className="detail-panel__tbc">（做对/练习 · 仅计直接关联题，做对按最近一次作答判定）</span>
                </>
              ) : (
                <>
                  — <span className="detail-panel__tbc">（还没有练过本知识点的习题）</span>
                </>
              )}
            </dd>
          </div>
          {node.exploredAt && (
            <div>
              <dt>点亮于</dt>
              <dd>{new Date(node.exploredAt).toLocaleString("zh-CN")}</dd>
            </div>
          )}
          </dl>
        </>
      )}

      {canExplore && (
        <button type="button" className="primary-button" disabled={isExploring} onClick={() => void handleExplore()}>
          {isExploring ? "探索中…" : "🔦 探索这个知识点"}
        </button>
      )}
      {canBattle && (
        <>
          <button type="button" className="primary-button battle-button" onClick={() => void startBattle(selectedId)}>
            ⚔️ 开始战斗（做习题）
          </button>
          <p className="detail-panel__hint">
            做习题相当于采集/战斗：答对推进建设度（收益按相关度缩放，上限 5 级），答错录入错题本。练完一轮即回到本地图节点。
          </p>
        </>
      )}

      {!isFog && localWrongCount > 0 && (
        <button
          type="button"
          className="wrongbook-link"
          onClick={() => openWrongBookForKnowledge(selectedId)}
        >
          📕 本知识点错题 {localWrongCount} 道 →
        </button>
      )}

      {exploreError && (
        <p className="detail-panel__error" role="alert">
          {exploreError}
        </p>
      )}
    </aside>
  );
}
