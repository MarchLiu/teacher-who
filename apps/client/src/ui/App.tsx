/**
 * App —— 页面装配：Phaser 画布 + 状态角标 + React 详情面板。
 *
 * 数据流一眼看懂（里程碑 3 的学生视角版）：
 *   后端个人地图 API → store.loadMap → store.nodes/edges（含探索状态）→ Phaser 迷雾渲染
 *   Phaser 点击 → bridge.emit('node:select') → store.selectNode → 面板出现
 *   面板「探索」按钮 → store.exploreNode（乐观更新）→ 服务端确认 → bridge.emit('explore:success') → 点亮动画
 */
import { useEffect } from "react";
import { gameBridge } from "../bridge";
import { GameCanvas } from "../game/GameCanvas";
import { bindGameBridgeToStore } from "./bindGameBridge";
import { BattleOverlay } from "./BattleOverlay";
import { NodeDetailPanel } from "./NodeDetailPanel";
import { WrongBookPanel } from "./WrongBookPanel";
import { useMapStore } from "./store";

export function App() {
  const status = useMapStore((state) => state.status);
  const error = useMapStore((state) => state.error);
  const nodes = useMapStore((state) => state.nodes);
  const wrongStats = useMapStore((state) => state.wrongBook.stats);
  const openWrongBook = useMapStore((state) => state.openWrongBook);

  useEffect(() => {
    // 页面首次进入即加载 demo 学生的个人地图。
    void useMapStore.getState().loadMap();
    // 错题本同步首载：详情面板的「本知识点错题 N 道」与入口徽标都依赖它。
    void useMapStore.getState().loadWrongBook();
  }, []);

  useEffect(() => {
    // 桥监听器的安装/卸载与 React 生命周期绑定，避免热更新或重挂载后重复订阅。
    return bindGameBridgeToStore(gameBridge);
  }, []);

  const exploredCount = nodes.filter((n) => n.state === "explored").length;
  const explorableCount = nodes.filter((n) => n.state === "explorable").length;

  const statusText =
    status === "loading"
      ? "正在展开个人地图…"
      : status === "error"
        ? `加载失败：${error ?? "未知错误"}`
        : status === "success"
          ? `已点亮 ${exploredCount} · 可探索 ${explorableCount}`
          : "准备加载";

  return (
    <main className="app-shell">
      <GameCanvas />
      <div className={`status-pill status-pill--${status}`} role="status">
        {statusText}
      </div>
      <button type="button" className="wrongbook-entry" onClick={openWrongBook} aria-label="打开错题本">
        📕 错题本
        {wrongStats && wrongStats.unresolved > 0 && <span className="wrongbook-entry__badge">{wrongStats.unresolved}</span>}
      </button>
      <div className="gesture-hint">拖拽平移 · 滚轮/双指缩放 · 点击发光节点开始探索</div>
      <NodeDetailPanel />
      <WrongBookPanel />
      <BattleOverlay />
    </main>
  );
}
