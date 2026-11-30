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

    // ── HiDPI（视网膜）渲染 ────────────────────────────────────────
    // Phaser 4 的 RESIZE 模式只做 1:1 CSS 像素映射：canvas backing store
    // 不按 devicePixelRatio 放大，浏览器再把 1x 位图拉伸到视网膜屏，
    // 文字与图形整体发虚（用户截图「放到最大也模糊」的根因之一）。
    //
    // 修复配方（NONE 模式 + 手工 DPR 换算）：
    //   1. 游戏尺寸取 CSS 尺寸 × dpr —— backing store 达到物理像素级清晰；
    //   2. scale.zoom = 1/dpr —— canvas 的 CSS 显示尺寸保持父容器大小不变；
    //      ScaleManager 的 displayScale = baseSize/canvasBounds = dpr，
    //      指针输入坐标因此仍能正确换算回游戏坐标；
    //   3. 游戏世界单位因此是「设备像素」：相机 viewport、WebGL 投影矩阵、
    //      输入全链路一致；相机 zoom 语义随之变化，场景内需按 dpr 校正缩放
    //      上下限（见 KnowledgeMapScene 的 zoomRangeFor）。
    //   dpr 封顶 2.5：3x 屏的边际清晰度收益很小，但 backing store 面积
    //   会放大 56%+，中端安卓机 fill-rate 吃不消。
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const cssWidth = host.clientWidth || window.innerWidth;
    const cssHeight = host.clientHeight || window.innerHeight;

    const config: Phaser.Types.Core.GameConfig = {
      type: Phaser.AUTO,
      parent: host,
      width: Math.round(cssWidth * dpr),
      height: Math.round(cssHeight * dpr),
      // zoom 只影响 CSS 显示尺寸，不影响 canvas 分辨率（Phaser 官方语义），
      // 1/dpr 恰好把放大过的 backing store 缩回父容器大小。
      zoom: 1 / dpr,
      backgroundColor: "#101827",
      scene: [KnowledgeMapScene],
      scale: {
        // NONE：禁用 Phaser 自动 1:1 缩放任一模式，尺寸完全由下方
        // ResizeObserver 手工驱动（scale.resize 会正确维护 backing store、
        // CSS 尺寸与 displayScale 三件套）。
        mode: Phaser.Scale.NONE,
        autoCenter: Phaser.Scale.NO_CENTER,
      },
      render: {
        // 中端安卓机性能约束：关闭不清晰的像素缩放，避免额外合成成本。
        pixelArt: false,
        antialias: true,
      },
    };

    const game = new Phaser.Game(config);

    // 开发环境调试钩子：验收/排障脚本需要读取相机状态（生产构建不含）。
    if (import.meta.env.DEV) {
      (window as unknown as { __phaserGame?: Phaser.Game }).__phaserGame = game;
    }

    // 容器尺寸跟随：NONE 模式下 ScaleManager 不再监听窗口，
    // 用 ResizeObserver 驱动 scale.resize(css × dpr)（旋转屏幕/侧边栏折叠都会触发）。
    // resize() 内部会重设 canvas.width/height（backing store）与 style（×zoom），
    // 并派发 RESIZE 事件，渲染器与相机随之更新。
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        const w = host.clientWidth;
        const h = host.clientHeight;
        if (w <= 0 || h <= 0) return;
        const nextW = Math.round(w * dpr);
        const nextH = Math.round(h * dpr);
        if (game.scale.width !== nextW || game.scale.height !== nextH) {
          game.scale.resize(nextW, nextH);
        }
      });
      resizeObserver.observe(host);
    }

    return () => {
      // React StrictMode 会执行「挂载→卸载→再挂载」；
      // destroy 必须完整，否则会留下双份 canvas 与输入监听。
      resizeObserver?.disconnect();
      game.destroy(true);
    };
  }, []);

  return <div ref={hostRef} className="game-canvas" aria-label="知识地图画布" />;
}
