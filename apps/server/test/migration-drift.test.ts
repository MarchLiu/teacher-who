/**
 * 迁移漂移检查单元测试。
 *
 * 这里不连数据库：漂移判定是纯差集 + 失败归约，数据库读取通过 readApplied
 * 注入模拟。真实读取路径由启动实证/集成环境覆盖（本检查的约束恰恰是
 * 「数据库挂掉也不能让应用启动失败」）。
 */
import { describe, expect, it } from "vitest";
import {
  findMissingMigrations,
  inspectMigrationDrift,
  listMigrationFiles,
} from "../src/plugins/migration-drift.js";

describe("迁移漂移检查", () => {
  it("目录文件齐全登记时无缺失", () => {
    const files = ["0001_init.sql", "0002_students.sql"];
    const applied = new Set(files);
    expect(findMissingMigrations(files, applied)).toEqual([]);
  });

  it("目录中存在未登记迁移时按顺序列出缺失文件", async () => {
    const files = ["0001_init.sql", "0002_students.sql", "0003_student_answer.sql"];
    const report = await inspectMigrationDrift(files, async () => new Set(["0001_init.sql"]));

    expect(report.status).toBe("drift");
    expect(report).toMatchObject({
      missing: ["0002_students.sql", "0003_student_answer.sql"],
    });
  });

  it("全部登记时报告 ok", async () => {
    const files = ["0001_init.sql", "0002_students.sql"];
    const report = await inspectMigrationDrift(files, async () => new Set(files));
    expect(report).toEqual({ status: "ok", missing: [] });
  });

  it("_migrations 表不存在（42P01）时视为全部迁移缺失而不抛错", async () => {
    const err = new Error("relation \"_migrations\" does not exist") as Error & { code: string };
    err.code = "42P01";
    const files = ["0001_init.sql", "0002_students.sql"];
    const report = await inspectMigrationDrift(files, async () => {
      throw err;
    });

    expect(report).toEqual({ status: "drift", missing: files });
  });

  it("数据库连接失败同样归约为不可用而不抛错", async () => {
    const report = await inspectMigrationDrift(["0001_init.sql"], async () => {
      throw new Error("connect ECONNREFUSED 127.0.0.1:5432");
    });

    expect(report.status).toBe("unavailable");
    if (report.status === "unavailable") {
      expect(report.reason).toContain("ECONNREFUSED");
    }
  });

  it("仓库迁移目录扫描只含版本化 SQL 文件并按字典序排序", () => {
    const files = listMigrationFiles();
    expect(files).toEqual([
      "0001_init.sql",
      "0002_students.sql",
      "0003_student_answer.sql",
      "0004_users.sql",
      "0005_user_disabled.sql",
      "0006_build_level_numeric.sql",
      "0007_knowledge_content.sql",
    ]);
    expect(files).not.toContain("seed.sql");
  });
});
