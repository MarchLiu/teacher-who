/**
 * App —— 页面装配：Phaser 画布 + 状态角标 + React 详情面板。
 *
 * 数据流一眼看懂：
 *   后端 API → store.loadGraph → store.nodes/edges → Phaser 重绘
 *   Phaser 点击 → bridge.emit('node:select') → 下方监听器 → store.selectNode → 面板出现
 */
import { useEffect } from "react";
import { gameBridge } from "../bridge";
import { GameCanvas } from "../game/GameCanvas";
import { bindGameBridgeToStore } from "./bindGameBridge";
import { NodeDetailPanel } from "./NodeDetailPanel";
import { useGraphStore } from "./store";

export function App() {
  const status = useGraphStore((state) => state.status);
  const error = useGraphStore((state) => state.error);
  const nodeCount = useGraphStore((state) => state.nodes.length);
  const edgeCount = useGraphStore((state) => state.edges.length);

  useEffect(() => {
    // 页面首次进入即加载 demo 图谱。后端 seed 的图谱 key 是 demo-graph。
    void useGraphStore.getState().loadGraph("demo-graph");
  }, []);

  useEffect(() => {
    // 桥监听器的安装/卸载与 React 生命周期绑定，避免热更新或重挂载后重复订阅。
    return bindGameBridgeToStore(gameBridge);
  }, []);

  const statusText =
    status === "loading"
      ? "正在加载图谱…"
      : status === "error"
        ? `加载失败：${error ?? "未知错误"}`
        : status === "success"
          ? `${nodeCount} 个知识点 · ${edgeCount} 条边`
          : "准备加载";

  return (
    <main className="app-shell">
      <GameCanvas />
      <div className={`status-pill status-pill--${status}`} role="status">
        {statusText}
      </div>
      <div className="gesture-hint">拖拽平移 · 滚轮/双指缩放 · 点击节点查看详情</div>
      <NodeDetailPanel />
    </main>
  );
}
