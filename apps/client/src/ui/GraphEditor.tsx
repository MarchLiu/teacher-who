/**
 * GraphEditor —— 教师图谱编辑器（里程碑 7）。
 *
 * 为什么用 DOM/SVG 而不是 Phaser？
 *   编辑器是「表单 + 表格 + 轻量示意」的管理工具，不是游戏场景：
 *   Phaser 的文本输入/表格能力几乎为零，硬凹进去只会既难写又难测。
 *   学生侧的沉浸式地图仍然是 Phaser 的主场——两套渲染各归其位。
 *   编辑器里的 SVG 只是拓扑示意图（圆形布局），真正的编辑动作在表格/表单里完成。
 *
 * 视图分区：
 *   - 顶部：图谱版本 + 最近保存结果（版本 +1 / 重算行数）；
 *   - 左侧：SVG 拓扑示意图（节点按圆周布局，边以线段表示；
 *           w=0 不画线——与孤岛检测同一语义；点击节点选中编辑）；
 *   - 右侧：三个页签——节点 CRUD / 边 CRUD / 孤岛检测。
 *
 * 数据流：编辑操作 → API → 成功后整体 reload。
 *   编辑器是低频管理工具，每次操作后拉一次全量状态（百级节点毫无压力），
 *   换来的是「前端永远没有本地状态与服务端漂移」这一条硬保证。
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  graphEditorStateSchema,
  type EditorEdge,
  type EditorNode,
  type GraphComponent,
  type GraphEditResult,
} from "@teacher/shared";
import { apiFetch } from "../lib/api";
import { useAuthStore } from "./auth-store";

interface Props {
  graphKey: string;
  onBack: () => void;
}

type Tab = "nodes" | "edges" | "islands";

/** 圆周布局：节点按 id 顺序均布在圆上（编辑器只需要拓扑示意，不需要美观力导向）。 */
function circleLayout(nodes: EditorNode[], width: number, height: number): Map<number, { x: number; y: number }> {
  const positions = new Map<number, { x: number; y: number }>();
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) / 2 - 46;
  const sorted = [...nodes].sort((a, b) => a.id - b.id);
  sorted.forEach((node, index) => {
    const angle = (2 * Math.PI * index) / Math.max(sorted.length, 1) - Math.PI / 2;
    positions.set(node.id, { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  });
  return positions;
}

export function GraphEditor({ graphKey, onBack }: Props) {
  const logout = useAuthStore((s) => s.logout);
  const user = useAuthStore((s) => s.user);
  const [state, setState] = useState<{
    graph: { id: number; key: string; version: number };
    nodes: EditorNode[];
    edges: EditorEdge[];
    components: GraphComponent[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("nodes");
  const [selectedNodeId, setSelectedNodeId] = useState<number | null>(null);

  const load = useCallback(async () => {
    const result = await apiFetch(`/api/graphs/${graphKey}/editor`);
    if (!result.ok) {
      setError(result.message ?? "加载编辑器失败");
      return;
    }
    try {
      setState(graphEditorStateSchema.parse(result.data));
      setError(null);
    } catch {
      setError("编辑器数据格式异常");
    }
  }, [graphKey]);

  useEffect(() => {
    void load();
  }, [load]);

  /** 所有写操作共用：成功后提示版本/重算并整体重载。 */
  async function mutate(promise: Promise<{ ok: boolean; data: unknown; message: string | null }>): Promise<boolean> {
    const result = await promise;
    if (!result.ok) {
      setError(result.message ?? "操作失败");
      return false;
    }
    const edit = result.data as GraphEditResult;
    setNotice(`已保存：图谱版本 v${edit.version}，相关度重算 ${edit.recomputedRows} 行`);
    setError(null);
    await load();
    return true;
  }

  // ── 节点表单状态 ──────────────────────────────────────────────
  const emptyNodeForm = { key: "", name: "", module: "", moduleName: "", description: "", frequencyCount: "" };
  const [nodeForm, setNodeForm] = useState(emptyNodeForm);
  const [editingNodeId, setEditingNodeId] = useState<number | null>(null);
  const [confirmingDeleteNode, setConfirmingDeleteNode] = useState<EditorNode | null>(null);

  function startEditNode(node: EditorNode) {
    setEditingNodeId(node.id);
    setNodeForm({
      key: node.key,
      name: node.name,
      module: node.module,
      moduleName: node.moduleName,
      description: node.description,
      frequencyCount: node.frequencyCount === null ? "" : String(node.frequencyCount),
    });
  }

  async function onSubmitNode(event: FormEvent) {
    event.preventDefault();
    const body: Record<string, unknown> = {
      key: nodeForm.key.trim(),
      name: nodeForm.name.trim(),
      module: nodeForm.module.trim(),
      moduleName: nodeForm.moduleName.trim(),
      description: nodeForm.description,
    };
    if (nodeForm.frequencyCount.trim() !== "") {
      body.frequencyCount = Number(nodeForm.frequencyCount);
    }
    const ok = await mutate(
      editingNodeId === null
        ? apiFetch(`/api/graphs/${graphKey}/nodes`, { method: "POST", body })
        : apiFetch(`/api/graphs/${graphKey}/nodes/${editingNodeId}`, { method: "PATCH", body }),
    );
    if (ok) {
      setNodeForm(emptyNodeForm);
      setEditingNodeId(null);
    }
  }

  async function onDeleteNode(node: EditorNode) {
    const ok = await mutate(apiFetch(`/api/graphs/${graphKey}/nodes/${node.id}`, { method: "DELETE" }));
    if (ok) setConfirmingDeleteNode(null);
  }

  // ── 边表单状态 ────────────────────────────────────────────────
  const emptyEdgeForm = { src: "", dst: "", weight: "0.5", relation: "related", rationale: "" };
  const [edgeForm, setEdgeForm] = useState(emptyEdgeForm);
  const [editingEdge, setEditingEdge] = useState<{ src: number; dst: number } | null>(null);
  const [confirmingDeleteEdge, setConfirmingDeleteEdge] = useState<EditorEdge | null>(null);

  async function onSubmitEdge(event: FormEvent) {
    event.preventDefault();
    const body = {
      weight: Number(edgeForm.weight),
      relation: edgeForm.relation,
      rationale: edgeForm.rationale,
    };
    const ok = await mutate(
      editingEdge === null
        ? apiFetch(`/api/graphs/${graphKey}/editor-edges`, {
            method: "POST",
            body: { ...body, src: Number(edgeForm.src), dst: Number(edgeForm.dst) },
          })
        : apiFetch(`/api/graphs/${graphKey}/editor-edges/${editingEdge.src}/${editingEdge.dst}`, {
            method: "PATCH",
            body,
          }),
    );
    if (ok) {
      setEdgeForm(emptyEdgeForm);
      setEditingEdge(null);
    }
  }

  async function onDeleteEdge(edge: EditorEdge) {
    const ok = await mutate(
      apiFetch(`/api/graphs/${graphKey}/editor-edges/${edge.src}/${edge.dst}`, { method: "DELETE" }),
    );
    if (ok) setConfirmingDeleteEdge(null);
  }

  const positions = useMemo(
    () => (state ? circleLayout(state.nodes, 460, 420) : new Map<number, { x: number; y: number }>()),
    [state],
  );

  const nodeById = useMemo(() => new Map((state?.nodes ?? []).map((n) => [n.id, n])), [state]);

  return (
    <main className="panel-page panel-page--wide">
      <header className="panel-header">
        <h1>
          图谱编辑器 <span className="panel-dim">（{graphKey}）</span>
        </h1>
        <div className="panel-user">
          {user?.displayName}（教师）
          <button type="button" className="link-button" onClick={onBack}>
            ← 返回学生列表
          </button>
          <button type="button" onClick={() => void logout()} className="link-button">
            退出
          </button>
        </div>
      </header>

      {error && (
        <p className="auth-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="panel-notice" role="status">
          {notice}
        </p>
      )}

      {state === null ? (
        <p>加载中…</p>
      ) : (
        <div className="editor-layout">
          {/* 左侧：SVG 拓扑示意 */}
          <section className="editor-canvas" aria-label="图谱拓扑示意">
            <svg viewBox="0 0 460 420" className="editor-svg">
              {state.edges
                .filter((edge) => edge.weight > 0)
                .map((edge) => {
                  const a = positions.get(edge.src);
                  const b = positions.get(edge.dst);
                  if (!a || !b) return null;
                  return (
                    <line
                      key={`${edge.src}-${edge.dst}`}
                      x1={a.x}
                      y1={a.y}
                      x2={b.x}
                      y2={b.y}
                      stroke={edge.relation === "prerequisite" ? "#c0392b" : "#7a8db0"}
                      strokeWidth={Math.max(1, edge.weight * 4)}
                      strokeOpacity={0.65}
                      markerEnd="url(#editor-arrow)"
                    />
                  );
                })}
              <defs>
                <marker id="editor-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" fill="#7a8db0" />
                </marker>
              </defs>
              {state.nodes.map((node) => {
                const pos = positions.get(node.id);
                if (!pos) return null;
                const isIsland = node.edgeCount === 0;
                const selected = selectedNodeId === node.id;
                return (
                  <g
                    key={node.id}
                    transform={`translate(${pos.x},${pos.y})`}
                    onClick={() => {
                      setSelectedNodeId(node.id);
                      startEditNode(node);
                      setTab("nodes");
                    }}
                    style={{ cursor: "pointer" }}
                  >
                    <circle
                      r={20}
                      fill={selected ? "#ffe9a8" : isIsland ? "#fde2e0" : "#e3ecff"}
                      stroke={isIsland ? "#c0392b" : "#4a6fb5"}
                      strokeWidth={selected ? 3 : 1.5}
                    />
                    <text textAnchor="middle" dy="4" fontSize="11" fill="#2c3a55">
                      {node.name.length > 4 ? `${node.name.slice(0, 4)}…` : node.name}
                    </text>
                  </g>
                );
              })}
            </svg>
            <p className="editor-canvas-hint">
              红圈 = 孤岛节点（没有任何有效边）；红边 = 先修关系；线宽 ∝ 权重。点击节点进入编辑。
            </p>
            <p className="panel-dim">
              图谱版本 v{state.graph.version} · {state.nodes.length} 节点 · {state.edges.length} 边 ·{" "}
              {state.components.length} 个连通分量
            </p>
          </section>

          {/* 右侧：页签工作区 */}
          <section className="editor-workbench">
            <nav className="editor-tabs">
              {(
                [
                  ["nodes", "知识点"],
                  ["edges", "关联边"],
                  ["islands", `孤岛检测（${state.components.filter((c) => c.size === 1).length}）`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={tab === key ? "editor-tab editor-tab--active" : "editor-tab"}
                  onClick={() => setTab(key)}
                >
                  {label}
                </button>
              ))}
            </nav>

            {tab === "nodes" && (
              <>
                <form className="editor-form" onSubmit={onSubmitNode}>
                  <h3>{editingNodeId === null ? "新建知识点" : `编辑知识点 #${editingNodeId}`}</h3>
                  <label>
                    key（唯一标识）
                    <input value={nodeForm.key} onChange={(e) => setNodeForm({ ...nodeForm, key: e.target.value })} required />
                  </label>
                  <label>
                    中文名
                    <input value={nodeForm.name} onChange={(e) => setNodeForm({ ...nodeForm, name: e.target.value })} required />
                  </label>
                  <label>
                    模块 key
                    <input value={nodeForm.module} onChange={(e) => setNodeForm({ ...nodeForm, module: e.target.value })} />
                  </label>
                  <label>
                    模块名
                    <input
                      value={nodeForm.moduleName}
                      onChange={(e) => setNodeForm({ ...nodeForm, moduleName: e.target.value })}
                    />
                  </label>
                  <label>
                    考频次数
                    <input
                      value={nodeForm.frequencyCount}
                      onChange={(e) => setNodeForm({ ...nodeForm, frequencyCount: e.target.value })}
                      inputMode="numeric"
                      placeholder="留空表示未知"
                    />
                  </label>
                  <label>
                    说明
                    <textarea
                      value={nodeForm.description}
                      onChange={(e) => setNodeForm({ ...nodeForm, description: e.target.value })}
                      rows={2}
                    />
                  </label>
                  <div className="editor-form-actions">
                    <button type="submit">{editingNodeId === null ? "创建" : "保存修改"}</button>
                    {editingNodeId !== null && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          setEditingNodeId(null);
                          setNodeForm(emptyNodeForm);
                        }}
                      >
                        取消编辑
                      </button>
                    )}
                  </div>
                </form>

                <table className="panel-table">
                  <thead>
                    <tr>
                      <th>key</th>
                      <th>中文名</th>
                      <th>模块</th>
                      <th>考频</th>
                      <th>边数</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.nodes.map((node) => (
                      <tr key={node.id}>
                        <td>{node.key}</td>
                        <td>{node.name}</td>
                        <td>{node.moduleName || node.module || "—"}</td>
                        <td>{node.frequencyCount ?? "—"}</td>
                        <td className={node.edgeCount === 0 ? "panel-warn" : ""}>{node.edgeCount}</td>
                        <td>
                          <button type="button" className="link-button" onClick={() => startEditNode(node)}>
                            编辑
                          </button>
                          {confirmingDeleteNode?.id === node.id ? (
                            <>
                              <button type="button" className="link-button panel-warn" onClick={() => void onDeleteNode(node)}>
                                确认删除（连带 {node.edgeCount} 条边失效）
                              </button>
                              <button type="button" className="link-button" onClick={() => setConfirmingDeleteNode(null)}>
                                取消
                              </button>
                            </>
                          ) : (
                            <button type="button" className="link-button" onClick={() => setConfirmingDeleteNode(node)}>
                              删除
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {tab === "edges" && (
              <>
                <form className="editor-form" onSubmit={onSubmitEdge}>
                  <h3>
                    {editingEdge === null ? "新建关联边" : `编辑边 ${editingEdge.src} → ${editingEdge.dst}`}
                  </h3>
                  {editingEdge === null && (
                    <div className="editor-form-row">
                      <label>
                        起点
                        <select value={edgeForm.src} onChange={(e) => setEdgeForm({ ...edgeForm, src: e.target.value })} required>
                          <option value="">选择…</option>
                          {state.nodes.map((node) => (
                            <option key={node.id} value={node.id}>
                              {node.name}（{node.key}）
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        终点
                        <select value={edgeForm.dst} onChange={(e) => setEdgeForm({ ...edgeForm, dst: e.target.value })} required>
                          <option value="">选择…</option>
                          {state.nodes.map((node) => (
                            <option key={node.id} value={node.id}>
                              {node.name}（{node.key}）
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  )}
                  <label>
                    权重（0..1，0 视为无边）
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step={0.05}
                      value={edgeForm.weight}
                      onChange={(e) => setEdgeForm({ ...edgeForm, weight: e.target.value })}
                      required
                    />
                  </label>
                  <label>
                    类型
                    <select value={edgeForm.relation} onChange={(e) => setEdgeForm({ ...edgeForm, relation: e.target.value })}>
                      <option value="related">相关</option>
                      <option value="prerequisite">先修</option>
                    </select>
                  </label>
                  <label>
                    依据说明
                    <textarea
                      value={edgeForm.rationale}
                      onChange={(e) => setEdgeForm({ ...edgeForm, rationale: e.target.value })}
                      rows={2}
                    />
                  </label>
                  <div className="editor-form-actions">
                    <button type="submit">{editingEdge === null ? "创建" : "保存修改"}</button>
                    {editingEdge !== null && (
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => {
                          setEditingEdge(null);
                          setEdgeForm(emptyEdgeForm);
                        }}
                      >
                        取消编辑
                      </button>
                    )}
                  </div>
                </form>

                <table className="panel-table">
                  <thead>
                    <tr>
                      <th>起点 → 终点</th>
                      <th>权重</th>
                      <th>类型</th>
                      <th>依据</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.edges.map((edge) => (
                      <tr key={`${edge.src}-${edge.dst}`}>
                        <td>
                          {edge.srcName} → {edge.dstName}
                        </td>
                        <td>{edge.weight}</td>
                        <td>{edge.relation === "prerequisite" ? "先修" : "相关"}</td>
                        <td className="cell-ellipsis" title={edge.rationale}>
                          {edge.rationale || "—"}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="link-button"
                            onClick={() => {
                              setEditingEdge({ src: edge.src, dst: edge.dst });
                              setEdgeForm({
                                src: String(edge.src),
                                dst: String(edge.dst),
                                weight: String(edge.weight),
                                relation: edge.relation,
                                rationale: edge.rationale,
                              });
                            }}
                          >
                            编辑
                          </button>
                          {confirmingDeleteEdge?.src === edge.src && confirmingDeleteEdge.dst === edge.dst ? (
                            <>
                              <button type="button" className="link-button panel-warn" onClick={() => void onDeleteEdge(edge)}>
                                确认删除
                              </button>
                              <button type="button" className="link-button" onClick={() => setConfirmingDeleteEdge(null)}>
                                取消
                              </button>
                            </>
                          ) : (
                            <button type="button" className="link-button" onClick={() => setConfirmingDeleteEdge(edge)}>
                              删除
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}

            {tab === "islands" && (
              <>
                <p className="panel-note">
                  连通分量按无向图计算（w=0 视为无边）。大小为 1 的分量就是孤岛——
                  学生永远无法通过探索到达这些知识点，需要为它们补边。
                </p>
                {state.components.map((component) => (
                  <div key={component.index} className={component.size === 1 ? "island-card island-card--lonely" : "island-card"}>
                    <h4>
                      分量 {component.index}：{component.size} 个节点
                      {component.size === 1 && <span className="panel-warn">（孤岛）</span>}
                    </h4>
                    <ul className="island-node-list">
                      {component.nodes.map((node) => (
                        <li key={node.id}>
                          {node.name}
                          <span className="panel-dim">
                            （{node.key} · {node.moduleName || "未分模块"}）
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </>
            )}
          </section>
        </div>
      )}
    </main>
  );
}
