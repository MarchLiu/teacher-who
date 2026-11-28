/**
 * routes/graph-editor.ts —— 教师图谱编辑器 API（里程碑 7）。
 *
 * 权限矩阵：
 *   teacher/admin  可读写（requireRole 在每条路由显式声明）；
 *   student        一律 403；
 *   未登录          一律 401。
 *
 * 端点形状刻意贴合编辑器交互而不是 REST 纯粹主义：
 *   GET    /api/graphs/:graphKey/editor              编辑器全量状态（节点+边+孤岛）
 *   POST   /api/graphs/:graphKey/nodes               新建知识点
 *   PATCH  /api/graphs/:graphKey/nodes/:id           编辑知识点
 *   DELETE /api/graphs/:graphKey/nodes/:id           删除（软删）知识点
 *   POST   /api/graphs/:graphKey/editor-edges        新建边（避开与旧只读边的路径歧义）
 *   PATCH  /api/graphs/:graphKey/editor-edges/:src/:dst
 *   DELETE /api/graphs/:graphKey/editor-edges/:src/:dst
 *   GET    /api/graphs/:graphKey/islands             孤岛/连通分量视图
 */
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  graphKeyParamsSchema,
  updateKnowledgeEdgeInputSchema,
  updateKnowledgeNodeInputSchema,
  upsertKnowledgeEdgeInputSchema,
  upsertKnowledgeNodeInputSchema,
} from "@teacher/shared";
import {
  GraphEditError,
  createEditorEdge,
  createEditorNode,
  deleteEditorEdge,
  deleteEditorNode,
  loadGraphEditorState,
  updateEditorEdge,
  updateEditorNode,
} from "../graph/editor-service.js";

const nodeParamsSchema = z.object({
  graphKey: z.string().min(1),
  id: z.coerce.number().int().positive(),
});
const edgeParamsSchema = z.object({
  graphKey: z.string().min(1),
  src: z.coerce.number().int().positive(),
  dst: z.coerce.number().int().positive(),
});

function editErrorStatus(err: GraphEditError): number {
  switch (err.code) {
    case "GRAPH_NOT_FOUND":
    case "NODE_NOT_FOUND":
    case "EDGE_NOT_FOUND":
      return 404;
    case "DUPLICATE_KEY":
    case "DUPLICATE_EDGE":
      return 409;
    default:
      return 422;
  }
}

export async function graphEditorRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const editorOnly = [fastify.requireRole("teacher", "admin")];

  app.get(
    "/api/graphs/:graphKey/editor",
    { schema: { params: graphKeyParamsSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await loadGraphEditorState(fastify.db, request.params.graphKey);
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  // 孤岛检测单独成端点：教师可以只刷新这个视图，不必重拉整个编辑器。
  app.get(
    "/api/graphs/:graphKey/islands",
    { schema: { params: graphKeyParamsSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        const state = await loadGraphEditorState(fastify.db, request.params.graphKey);
        return { graphKey: state.graph.key, version: state.graph.version, components: state.components };
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  app.post(
    "/api/graphs/:graphKey/nodes",
    { schema: { params: graphKeyParamsSchema, body: upsertKnowledgeNodeInputSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await createEditorNode(fastify.db, request.params.graphKey, request.body);
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  app.patch(
    "/api/graphs/:graphKey/nodes/:id",
    { schema: { params: nodeParamsSchema, body: updateKnowledgeNodeInputSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await updateEditorNode(fastify.db, request.params.graphKey, request.params.id, request.body);
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  app.delete(
    "/api/graphs/:graphKey/nodes/:id",
    { schema: { params: nodeParamsSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await deleteEditorNode(fastify.db, request.params.graphKey, request.params.id);
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  app.post(
    "/api/graphs/:graphKey/editor-edges",
    { schema: { params: graphKeyParamsSchema, body: upsertKnowledgeEdgeInputSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await createEditorEdge(fastify.db, request.params.graphKey, request.body);
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  app.patch(
    "/api/graphs/:graphKey/editor-edges/:src/:dst",
    { schema: { params: edgeParamsSchema, body: updateKnowledgeEdgeInputSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await updateEditorEdge(
          fastify.db,
          request.params.graphKey,
          request.params.src,
          request.params.dst,
          request.body,
        );
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );

  app.delete(
    "/api/graphs/:graphKey/editor-edges/:src/:dst",
    { schema: { params: edgeParamsSchema }, preHandler: editorOnly },
    async (request, reply) => {
      try {
        return await deleteEditorEdge(fastify.db, request.params.graphKey, request.params.src, request.params.dst);
      } catch (err) {
        if (err instanceof GraphEditError) {
          return reply.code(editErrorStatus(err)).send({ error: { code: err.code, message: err.message } });
        }
        throw err;
      }
    },
  );
}
