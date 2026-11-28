/**
 * main.tsx —— React 入口。
 *
 * Vite 的入口链条：index.html → /src/main.tsx → <App />。
 * Phaser 不是单独启动一个页面，而是作为 App 内的 <GameCanvas /> 被创建。
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/styles.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("index.html 中缺少 #root 挂载点");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
