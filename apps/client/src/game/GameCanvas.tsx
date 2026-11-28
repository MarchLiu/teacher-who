/**
 * GameCanvas —— 把 Phaser canvas 嵌入 React 组件树的适配器。
 *
 * React 与 Phaser 共存的关键认知：
 *   - React 管理 DOM 容器（这个 div）与组件生命周期；
 *   - Phaser 在容器内创建 canvas，并接管 canvas 内部的绘制；
 *   - React 绝不逐节点操作 Phaser 对象，二者通过 bridge/store 间接协作。
 */
import { useEffect, useRef } from "react";
import Phaser from "phaser";
import { KnowledgeMapScene } from "./KnowledgeMapScene";

export function GameCanvas() {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const config: Phaser.Types.Core.GameConfig = {
      type: Phaser.AUTO,
      parent: host,
      width: host.clientWidth || window.innerWidth,
      height: host.clientHeight || window.innerHeight,
      backgroundColor: "#101827",
      scene: [KnowledgeMapScene],
      scale: {
        // RESIZE 让 canvas 跟随父容器尺寸；移动端旋转屏幕时尤其重要。
        mode: Phaser.Scale.RESIZE,
        autoCenter: Phaser.Scale.CENTER_BOTH,
      },
      render: {
        // 中端安卓机性能约束：关闭不清晰的像素缩放，避免额外合成成本。
        pixelArt: false,
        antialias: true,
      },
    };

    const game = new Phaser.Game(config);
    return () => {
      // React StrictMode 会执行「挂载→卸载→再挂载」；
      // destroy 必须完整，否则会留下双份 canvas 与输入监听。
      game.destroy(true);
    };
  }, []);

  return <div ref={hostRef} className="game-canvas" aria-label="知识地图画布" />;
}
