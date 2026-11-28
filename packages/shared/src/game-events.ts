/**
 * game-events.ts —— 游戏层（Phaser）与 UI 层（React）之间的事件契约。
 *
 * 为什么放在 shared？
 *   事件名和 payload 是「跨层公共协议」：Phaser 场景只发事件、React 只处理事件，
 *   两边都必须对齐同一份类型。放在共享包里，未来如果后端或其他工具也要理解
 *   这些交互事件，不必复制定义。
 *
 * 注意：这里不是 zod schema——事件发生在前端进程内部，边界可信，TS 类型就足够；
 * zod 校验留给真正跨进程/跨网络的 HTTP 输入。
 */

/** 所有事件名到 payload 类型的映射。新增交互事件时先在这里登记。 */
export interface GameEventMap {
  /** 用户在地图上点选了一个知识点节点。 */
  "node:select": {
    knowledgePointId: number;
  };
  /** 用户悬停/移出一个知识点节点；null 表示没有任何节点处于悬停态。 */
  "node:hover": {
    knowledgePointId: number | null;
  };
  /** 请求关闭详情面板（预留：未来游戏层/快捷键也可以触发关闭）。 */
  "panel:close": Record<string, never>;
}

export type GameEventName = keyof GameEventMap;
export type GameEventPayload<E extends GameEventName> = GameEventMap[E];
