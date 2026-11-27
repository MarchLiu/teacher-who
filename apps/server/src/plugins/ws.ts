/**
 * plugins/ws.ts —— WebSocket 插件（教师实时进度推送的落点）。
 *
 * 本里程碑只做最薄的接线：
 *   - 注册 @fastify/websocket；
 *   - 暴露一个 /ws echo 端点，验证链路可用。
 *
 * 为什么单独成插件？
 *   WebSocket 与 HTTP 路由共用同一个 Fastify 实例和端口，
 *   @fastify/websocket 通过 fastify.get(path, { websocket: true }, handler)
 *   把一个路由升级为 WS 端点。后续「教师实时看学生进度」会在这里
 *   增加频道订阅与广播逻辑——HTTP 路由（如作答提交）通过
 *   fastify 实例拿到订阅者集合做推送，这就是事件桥的雏形。
 */
import fp from "fastify-plugin";
import type { FastifyInstance } from "fastify";
import fastifyWebsocket from "@fastify/websocket";

async function wsPlugin(fastify: FastifyInstance): Promise<void> {
  await fastify.register(fastifyWebsocket);

  // 连通性验证端点：收到什么原样发回（echo）。
  fastify.get("/ws", { websocket: true }, (socket) => {
    socket.on("message", (raw: Buffer) => {
      socket.send(raw.toString());
    });
  });
}

export default fp(wsPlugin, { name: "ws" });
