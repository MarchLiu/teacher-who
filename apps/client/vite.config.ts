import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * Vite 开发服务器配置。
 *
 * /api 代理的意义：浏览器里前端跑在 5173，后端跑在 3000；
 * 通过代理让前端代码始终写相对路径 `/api/...`，开发时不必处理 CORS，
 * 也更接近未来生产环境「同源反向代理」的部署形态。
 */
export default defineConfig({
  plugins: [react()],
  server: {
    // 绑定 0.0.0.0：让局域网设备（手机/平板）也能访问开发实例。
    // /api 与 /ws 代理目标仍是本机回环上的后端，局域网暴露只发生在前端入口。
    host: "0.0.0.0",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://127.0.0.1:3000",
        ws: true,
      },
    },
  },
  test: {
    environment: "node",
  },
});
