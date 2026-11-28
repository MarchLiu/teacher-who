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
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3000",
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: "node",
  },
});
