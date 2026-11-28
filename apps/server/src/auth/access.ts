/**
 * auth/access.ts —— 「学生数据访问」的权限判定（里程碑 6 权限矩阵核心）。
 *
 * /api/students/:id/* 下的所有路由共享同一条规则：
 *   admin            全通；
 *   学生本人          只能访问自己的数据（:id === currentUser.id）；
 *   教师             只能访问「名下」（teacher_student 关系表内有记录）的学生；
 *   其余情形         403。
 *
 * 为什么单独抽出来而不是散在各路由里？
 *   权限矩阵的正确性依赖「所有入口一致」——六条学生路由任何一条判错
 *   都是越权漏洞。收敛到一个函数后，测试只需要盯紧这一个函数的行为，
 *   路由层只剩一行调用，想写错都难。
 *
 * 返回细粒度错误码而不是布尔：404（学生不存在）与 403（存在但无权访问）
 * 的语义不同，前端处理也不同（404 重新拉数据，403 提示越权）。
 */
import type { Kysely } from "kysely";
import type { Database } from "../db/types.js";

export type StudentAccess =
  | { ok: true }
  | { ok: false; status: 401 | 403 | 404; code: string; message: string };

export async function checkStudentAccess(
  db: Kysely<Database>,
  currentUser: { id: number; role: "student" | "teacher" | "admin" } | null,
  targetStudentId: number,
): Promise<StudentAccess> {
  if (!currentUser) {
    return { ok: false, status: 401, code: "UNAUTHORIZED", message: "请先登录" };
  }
  if (currentUser.role === "admin") return { ok: true };

  // 目标学生必须存在且确为学生角色——把教师/管理员的 id 放进 :id
  // 不应漏出任何学生数据（他们本来就没有探索进度）。
  const target = await db
    .selectFrom("user")
    .select("id")
    .where("id", "=", targetStudentId)
    .where("role", "=", "student")
    .executeTakeFirst();
  if (!target) {
    return { ok: false, status: 404, code: "STUDENT_NOT_FOUND", message: "学生不存在" };
  }

  if (currentUser.role === "student") {
    if (currentUser.id === targetStudentId) return { ok: true };
    return { ok: false, status: 403, code: "FORBIDDEN", message: "只能访问自己的学习数据" };
  }

  // teacher：检查师生关系表。
  const link = await db
    .selectFrom("teacher_student")
    .select("student_id")
    .where("teacher_id", "=", currentUser.id)
    .where("student_id", "=", targetStudentId)
    .executeTakeFirst();
  if (!link) {
    return { ok: false, status: 403, code: "FORBIDDEN", message: "该学生不在你的名下" };
  }
  return { ok: true };
}
