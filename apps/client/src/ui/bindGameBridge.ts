/**
 * bindGameBridge —— 把事件桥上的“用户意图”翻译成 store 状态变更。
 *
 * 单独抽出来的原因：这条链路是 Phaser → React 的关键接缝，
 * 值得用纯单元测试钉住，而不必启动真实 canvas。
 */
import type { GameEventBridge } from "../bridge";
import { useGraphStore } from "./store";

type GraphStoreApi = typeof useGraphStore;

/** 返回解绑函数，便于 React effect 与测试精确清理。 */
export function bindGameBridgeToStore(
  bridge: GameEventBridge,
  store: GraphStoreApi = useGraphStore,
): () => void {
  return bridge.on("node:select", ({ knowledgePointId }) => {
    store.getState().selectNode(knowledgePointId);
  });
}
