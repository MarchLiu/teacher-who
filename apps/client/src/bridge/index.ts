/**
 * bridge —— Phaser 游戏层与 React UI 层之间的类型安全事件桥。
 *
 * 为什么不让 Phaser 直接 import React store？
 *   1. 游戏场景关注「渲染与输入」，UI/store 关注「应用状态与网络」；
 *      直接互相引用会把两类变化耦合在一起（换个 UI 框架就要改游戏代码）。
 *   2. 循环依赖很难排查：React 组件创建 Phaser Game，Phaser 又反向引用 React 状态。
 *   3. 事件桥把依赖方向变成「双方都依赖一份共享契约」，
 *      这正是 AGENTS.md §5 要求的分层方式。
 *
 * 实现刻意保持简单：同步 pub/sub，无队列、无中间件。
 * 对原型而言，可预测、好测试比“功能多”更重要。
 */
import type { GameEventMap, GameEventName } from "@teacher/shared";

type Handler<E extends GameEventName> = (payload: GameEventMap[E]) => void;

export interface GameEventBridge {
  on<E extends GameEventName>(eventName: E, handler: Handler<E>): () => void;
  emit<E extends GameEventName>(eventName: E, payload: GameEventMap[E]): void;
  clear(): void;
}

/** 创建一个独立事件总线；测试可以创建多个实例互不干扰。 */
export function createGameEventBridge(): GameEventBridge {
  // Map 的 key 是事件名，value 是订阅者集合。
  // 这里使用宽松一点的内部类型，再在公共 API 边界用泛型保证调用方类型安全。
  const listeners = new Map<GameEventName, Set<(payload: never) => void>>();

  return {
    on(eventName, handler) {
      let bucket = listeners.get(eventName);
      if (!bucket) {
        bucket = new Set();
        listeners.set(eventName, bucket);
      }
      // Handler<E> 与内部存储类型的差异只发生在边界处；
      // 运行时它们都是同一个函数，事件系统本身不擦除任何 payload 信息。
      bucket.add(handler as (payload: never) => void);

      // 返回退订函数是 React/Phaser 生命周期里最不容易写漏的清理方式。
      return () => {
        bucket?.delete(handler as (payload: never) => void);
        if (bucket?.size === 0) listeners.delete(eventName);
      };
    },

    emit(eventName, payload) {
      const bucket = listeners.get(eventName);
      if (!bucket) return;
      // 复制一份再遍历：即使 handler 内退订，也不会影响本轮发布的语义。
      for (const handler of [...bucket]) {
        (handler as Handler<typeof eventName>)(payload);
      }
    },

    clear() {
      listeners.clear();
    },
  };
}

/** 应用级单例：游戏层与 UI 层共享同一条“电话线”。 */
export const gameBridge = createGameEventBridge();
