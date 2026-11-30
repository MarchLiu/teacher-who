# 计分规则 v1（用户冻结）

> 本文记录 2026-11-30 用户拍板冻结的间接题计分规则，是 battle/service.ts 计分实现的唯一权威描述。
> 规则分析背景见 [indirect-scoring-design-analysis.md](indirect-scoring-design-analysis.md)；
> 本文件不是 spec（spec 修改需用户单独同意），而是对 spec 未冻结数值规则的落地决策。

## 规则正文（全部为冻结项，改动需用户重新拍板）

### 1. 计分资格阈值

答对题推进建设度的资格 = 以下两者之一：

- `question_knowledge` 存在直接关联行（无论 weight 大小——显式行即教研认可）；
- `question_knowledge_relevance` 物化表中 `relevance ≥ 0.3`。

低于阈值（但 `relevance > 0`）的间接题：

- 仍可出现在战斗中、作答记录照写 `student_answer`、答错照进错题本；
- 答对**不推进建设度**（`buildLevelGain = 0`，响应 `scoring = null`）。

完全无关的 knowledgeId（直接关联与物化表均无行，或 relevance = 0）仍然 404
（A2 双通道校验语义不变，见 service.ts `isValidKnowledgeContext`）。

### 2. 收益按 R 缩放

答对的建设度增量 = 基础增量 × 有效相关度 R_eff。

- 基础增量 = 1（即缩放后增量 ∈ (0, 1]）；
- R_eff 取法：直接关联题用 `question_knowledge.weight`；纯间接题用物化表 `relevance`；
  两者都有时**取较大者**。
- `question_knowledge.weight` 的语义保持「教研认可这题训练此知识点的程度」（spec:65）——
  这与远期方案 3（教师/AI 显式预设分值）同构兼容：方案 3 落地时显式行即预设分值，
  不需要改计分公式。

### 3. 建设度是小数

- `student_exploration.build_level`：`numeric(6,3)`（0006 迁移，由 integer 无损 widening）；
- 上限 cap 5 不变：应用层 `LEAST(build_level + gain, 5)` 原子封顶 + 数据库
  `CHECK (build_level BETWEEN 0 AND 5)` 双保险；
- 前端展示最小适配：星标按 `floor(buildLevel)` 颗数渲染，文本保留 1 位小数（`x.x/5`）；
  教师端建设度分布按 `floor` 整数分桶。

### 4. 重复作答衰减

- 粒度：**(student, question, knowledge)**——同一道题在不同知识点语境各自独立计次；
- 只对**答对次数**计数，答错不计入、不衰减（错后首对仍满分）；
- 第 n 次答对的收益系数 = `0.5^(n-1)`：

  | 第几次答对 | 系数 |
  |---|---|
  | 1 | 100% |
  | 2 | 50% |
  | 3 | 25% |
  | ≥4 | **0**（截断，不是继续几何缩小） |

- 最终增量 = 基础增量 × R_eff × 衰减系数；
- 计数**派生**自 `student_answer` 历史（`count(*) WHERE correct`），不建计数表；
  同一事务内先插作答事实再计数，「此前答对次数」= count − 1（排除本次）。

### 5. 错题重练同规则

`reviewWrongQuestion` 与战斗作答走**同一套计分**：

- 资格阈值、R_eff 缩放、衰减全部一致；
- 重练答对计入该 (q, k) 的答对次数（与战斗共享计数——粒度本来就是三元组，
  不区分作答入口）；
- 防刷由衰减规则本身承担：答错→重练答对循环的收益在第 4 次答对起枯竭为 0，
  不需要额外禁发；
- 销账语义独立于计分：收益为 0 时答对照样销账（`resolved = true`）。

### 6. 方案 3（本次不实现）

教师/AI 显式预设分值是长期方向，本次不实现。`question_knowledge.weight` 作为
R_eff 的取值正好兼容该方向——实现保持这个语义清晰即可。

## 实现锚点

| 规则 | 位置 |
|---|---|
| 资格阈值常量 | `apps/server/src/battle/service.ts` `SCORING_RELEVANCE_THRESHOLD = 0.3` |
| 衰减函数 | 同文件 `decayFactorForCorrectCount`（n0≥3 → 0） |
| 计分主流程 | 同文件 `applyBuildProgress`（submitAnswer 与 reviewWrongQuestion 共用） |
| 小数化迁移 | `db/migrations/0006_build_level_numeric.sql` |
| 响应契约 | `packages/shared` `answerResultSchema` / `reviewResultSchema` 的 `buildLevelGain` / `scoring` |

## 已记录的边缘情况决策

1. **衰减计数的派生口径**：计数在作答事实插入之后、同一事务内执行，`count − 1` 即
   此前答对次数。跨事务并发时各事务看到对方插入与否取决于提交顺序，但最终历史计数
   收敛到真实答对次数（append-only 事实表），不发生持久性的重复计次或漏计。
2. **直接关联恒有资格**：哪怕 weight < 0.3——显式行是教研认可，阈值只管物化传播通道。
3. **衰减耗尽不回退**：第 4 次起答对收益为 0，但建设度不扣减、状态不回退。
4. **未探索节点答题**：沿用既有最小实现（照样记录与推进，是否限制在已点亮节点留给用户决定）。
5. **R_eff 取较大者**而非任一固定通道：直接 weight 反映教研意图、物化 relevance 反映
   图结构，取大者 = 「这题与该知识点的最强合理关联」，避免双通道互相压价。
