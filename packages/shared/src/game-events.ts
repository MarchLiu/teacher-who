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
  /**
   * 探索成功（UI 层在服务端确认后发布；游戏层用它播节点点亮动画）。
   * newlyExplorableIds 是本次探索新解锁的相邻节点——游戏层对它们播「迷雾散开」反馈。
   */
  "explore:success": {
    knowledgePointId: number;
    newlyExplorableIds: number[];
  };
  /**
   * 探索失败（UI 层在乐观更新回滚后发布；游戏层可播抖动/错误反馈）。
   * reason 是给人看的消息，不做机器分支。
   */
  "explore:failed": {
    knowledgePointId: number;
    reason: string;
  };
  /**
   * 战斗胜利：答对习题、建设度上升（UI 层在服务端确认后发布）。
   * 游戏层对目标节点播「建设」动画（升级光环/粒子）；buildLevel 用于表现分级。
   */
  "battle:correct": {
    knowledgePointId: number;
    buildLevel: number;
  };
  /**
   * 战斗失利：答错习题（UI 层发布）。游戏层可播轻微抖动/暗闪反馈。
   */
  "battle:wrong": {
    knowledgePointId: number;
  };
  /**
   * 请求相机聚焦到指定知识点（里程碑 9：深链定位与战斗收尾回归）。
   * 游戏层收到后把该节点平移到屏幕中央（不改变缩放级别——
   * 学生自己调好的视野倍率是Ta的操作财产，聚焦只动中心点）。
   * select 为 true 时同时选中该节点（打开详情面板），深链定位用；
   * 战斗收尾只回焦点不抢选择态。
   */
  "map:focus": {
    knowledgePointId: number;
    select: boolean;
  };
}

export type GameEventName = keyof GameEventMap;
export type GameEventPayload<E extends GameEventName> = GameEventMap[E];
