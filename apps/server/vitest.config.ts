/**
 * vitest 配置 —— 集成测试串行执行的关键开关。
 *
 * 为什么 fileParallelism 必须关掉？
 *   test/exploration.test.ts 与 test/integration.test.ts 都连同一个
 *   TEST_DATABASE_URL，且每个用例前都 TRUNCATE 同一批表（graph/student/...
 *   RESTART IDENTITY CASCADE）。vitest 默认并行执行多个测试文件：
 *   一个文件刚 TRUNCATE 完、另一个文件的 HTTP 请求就可能撞上
 *   「学生/图谱不存在」的 404——这不是被测代码的 bug，而是测试间
 *   通过共享数据库互相干扰。观察到的症状：同一套代码全量跑
 *   37/37、36/37、35/37 随机摆动。
 *   正确的长期方案是每个文件独占一个测试库（或 schema），
 *   在测试基建升级前，串行是最小而诚实的修复——总测试规模很小，
 *   串行成本可忽略。
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
