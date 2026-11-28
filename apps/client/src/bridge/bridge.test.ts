import { describe, expect, it, vi } from "vitest";
import { createGameEventBridge } from "./index";

describe("游戏事件桥", () => {
  it("按事件名发布并订阅类型化 payload", () => {
    const bridge = createGameEventBridge();
    const handler = vi.fn();

    bridge.on("node:select", handler);
    bridge.emit("node:select", { knowledgePointId: 7 });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ knowledgePointId: 7 });
  });

  it("支持退订，退订后不再收到事件", () => {
    const bridge = createGameEventBridge();
    const handler = vi.fn();
    const unsubscribe = bridge.on("node:hover", handler);

    bridge.emit("node:hover", { knowledgePointId: 1 });
    unsubscribe();
    bridge.emit("node:hover", { knowledgePointId: null });

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ knowledgePointId: 1 });
  });

  it("不同事件名互不串扰", () => {
    const bridge = createGameEventBridge();
    const selectHandler = vi.fn();
    const hoverHandler = vi.fn();

    bridge.on("node:select", selectHandler);
    bridge.on("node:hover", hoverHandler);
    bridge.emit("node:select", { knowledgePointId: 42 });

    expect(selectHandler).toHaveBeenCalledTimes(1);
    expect(hoverHandler).not.toHaveBeenCalled();
  });
});
