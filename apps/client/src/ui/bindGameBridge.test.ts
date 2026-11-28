import { describe, expect, it } from "vitest";
import { createGameEventBridge } from "../bridge";
import { bindGameBridgeToStore } from "./bindGameBridge";
import { createGraphStore } from "./store";

describe("Phaser → bridge → store 点选链路", () => {
  it("node:select 事件会转换为 store.selectedId，解绑后不再响应", () => {
    const bridge = createGameEventBridge();
    const store = createGraphStore();
    const unbind = bindGameBridgeToStore(bridge, store);

    // Phaser 场景实际发出的是同一种事件；这里绕过 canvas，专注验证接缝语义。
    bridge.emit("node:select", { knowledgePointId: 7 });
    expect(store.getState().selectedId).toBe(7);

    unbind();
    bridge.emit("node:select", { knowledgePointId: 8 });
    expect(store.getState().selectedId).toBe(7);
  });
});
