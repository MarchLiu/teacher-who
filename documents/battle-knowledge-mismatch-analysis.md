# Bug 分析报告：战斗提交答案报「该习题与指定知识点无关联」

> 现象：学生在「战斗 · 二倍角公式」做题（第 4/10 题，题面为求 sin(π/12) 即 sin15°）时，提交答案弹出
> 「该习题与指定知识点无关联」，弹窗只有「返回地图」按钮，整场战斗流程被强制中断。
>
> 本报告只做分析，未修改任何代码。

## 1. 错误触发链路

```
学生点击答案
  └─ apps/client/src/ui/store.ts:360  submitBattleAnswer()
       POST /api/students/:id/answer  body: { questionId, answer, knowledgeId: <二倍角公式 id> }
  └─ apps/server/src/battle/service.ts:166  submitAnswer()
       ├── 校验学生、习题存在（通过）
       ├── service.ts:190-194  查 question_knowledge 中该题的「直接关联」列表 links
       └── service.ts:200-203  if (!links.some(l => l.knowledge_id === input.knowledgeId))
            throw new BattleError("KNOWLEDGE_NOT_FOUND", "该习题与指定知识点无关联")
  └─ apps/server/src/routes/battle.ts:43-44  KNOWLEDGE_NOT_FOUND → HTTP 404
  └─ 客户端 store.ts:441-448  catch 分支：battle.phase = "error"
  └─ apps/client/src/ui/BattleOverlay.tsx:83-90  error 视图只渲染一个「返回地图」按钮
       → 战斗状态机没有任何恢复路径，做题流程中断
```

## 2. 根因：程序逻辑自相矛盾（不是教研数据错误）

### 出题与提交两道关口的标准不一致

**出题关口（宽）**：`listQuestionsForKnowledge`（service.ts:95-154）的题源是两个通道的并集：

1. `question_knowledge` 的**直接关联**题；
2. `question_knowledge_relevance` 物化表里**经图传播得到的间接关联**题
   （`recompute.ts:71-85`：对每道题的直接知识点跑全图 Dijkstra，相关度按路径衰减传播到全图所有连通知识点）。

并且 `BATTLE_QUESTION_CAP = 10`（service.ts:157）——一场战斗固定取相关度最高的前 10 题。

**提交关口（严）**：`submitAnswer`（service.ts:200-203）只接受 `question_knowledge` 里存在
**直接关联**的 knowledgeId，否则 404。

**矛盾是必然的，不是偶然的**：

- 种子数据 `db/questions-gaokao-starter.json` 共 41 题，**每道题恰好只挂 1 个知识点**（脚本验证：41/41 都是单关联）。
- 「二倍角公式」（`trig-double-angle`）的直接关联题只有 3 道：`q-trig-double-1/2/3`。
- 战斗要凑满 10 题，第 4~10 题**只能**来自物化表的间接传播题。
- 而这些间接题在 `question_knowledge` 里没有到 `trig-double-angle` 的行——**第 4 题起每道题提交都必然 404**。
  学生遇到的「第 4/10 题」正是第一道间接题，与观察完全吻合。

### 触发题的身份确认

题面「求 sin(π/12)」几乎可以肯定就是种子题 `q-trig-sumdiff-1`（stem：「sin15° 的值为」，15° = π/12，
答案 `(√6-√2)/4`）。它只直接关联 `trig-sum-diff`（两角和与差），但图谱中存在边
`trig-sum-diff — trig-double-angle`（weight 0.85，见 documents/knowledge-map-draft.json），
且 Dijkstra 用的是 **UndirectedGraph**（dijkstra.ts:67，边按无向处理），所以从 `trig-sum-diff`
传播到 `trig-double-angle` 的相关度高达 ≈ 0.85 × 衰减，排在间接题最前列——它被选进二倍角战斗的
第 4 题完全合乎现行算法。

### 这是不是教研数据错误？

**不是主要矛盾。** sin(π/12) 用半角/和差公式求解，确实不属于「二倍角公式」的直接考察点，
这道题没有挂到二倍角是**正确**的教研判断。即使教研上认为它该算二倍角（确实有教师会这么归类），
问题的本质也不变：只要任何知识点的直接关联题不足 10 道（当前 16 个知识点全部只有 2~3 道直接题），
**每一场战斗的第 4 题起都必然崩溃**。这是出题/提交两道关口标准不一致的系统性逻辑错误，
修数据（给题补挂知识点）治标不治本。

另外可以排除的次要嫌疑：

- 不是 `graph_version` 失效问题——提交校验压根不查物化表；
- 不是过期时间过滤误伤——`question_knowledge` 查询无 start/end 过滤；
- 不是权重为 0——0 权关联在 `links.some()` 里也算"有关联"，且种子数据权重都是 1.0；
- 物化表数据本身是正常的（传播算法按 spec 工作），问题在消费它的方式。

## 3. 学生端「中断 + 只给返回地图」的交互是否合理

**不合理，且放大了伤害。** store.ts:441-448 把任何提交错误（含网络抖动、超时、业务 404）一视同仁地
推入 `phase: "error"`，BattleOverlay.tsx:83-90 的 error 视图唯一的出路是关闭整场战斗。
学生前 3 题的战绩、做题节奏全部作废，且没有任何提示告诉他这不是他的错。

## 4. 修复建议（按优先级）

### A. 统一出题与提交的口径（根治，二选一或组合）

1. **出题收窄**（改动最小、语义最安全）：`listQuestionsForKnowledge` 只出直接关联题
   （或至少把间接题标记 `indirect: true` 并在提交时放宽）。代码里 service.ts:150 本来就标了
   「待确认：是否需要只出直接关联题留给用户决定」——这个 bug 就是答案：**当前实现下必须收窄**，
   否则战斗不可玩。代价是题量少的知识点战斗题目不足 10 道，需要配合"题量不足按实际数量开局"的规则。
2. **提交放宽**（保留传播出题的教学价值）：`submitAnswer` 接受「直接关联 OR 物化表中 relevance > 0」
   的 knowledgeId，作答语境照记。间接题答对是否推进该知识点建设度需要教研确认
   （建议：可以推进但权重/收益打折，或至少答错进错题本——错题销账粒度 `(question, knowledge)`
   本来就支持任意语境）。同时 `reviewWrongQuestion`（service.ts:424）的同名校验要一并放宽，否则错题重练会再炸一次。
3. 若选 2，需给「物化表重算窗口期」兜底：与出题一致的「直接 + 物化」双通道校验，避免新题导入后、
   重算完成前的窗口里提交失败。

### B. 学生端容错降级（无论选哪个都必须做）

1. **提交失败不中断战斗**：error 不应覆写整个战斗状态。区分错误类型：
   - 业务 404/422（服务端拒绝）：Toast/inline 提示「本题数据异常，已跳过」，自动 `nextBattleQuestion`，
     本场标记该题为 skipped，不中断流程；
   - 网络/5xx：保留当前题，给出「重试 / 跳过本题 / 结束战斗」三个选项。
2. error 视图至少增加「继续战斗（跳过本题）」按钮，而不是只有「返回地图」。
3. 战斗开始时（startBattle）可以预检：题目列表里剔除无直接关联的题（若采用方案 A1 则天然解决）。

### C. 数据层optional补强

- 长期看，教研上确实跨知识点的题（如 sin15° 既可归和差也可弱关联二倍角）应允许挂多个知识点
  （`question_knowledge` 本就支持多行，种子数据全是单关联只是起点覆盖度问题）——但这是内容运营工作，
  不能替代上面的逻辑修复。

## 5. 结论

| 问题 | 判定 |
|---|---|
| (a) 数据错误还是逻辑错误？ | **逻辑错误为主**：出题（含间接传播题）与提交（仅认直接关联）口径不一致，导致任何直接题不足 10 道的知识点战斗从第 4 题起必然 404。教研数据（sin15° 不挂二倍角）本身是对的。 |
| (b) 中断流程只给返回地图是否合理？ | **不合理**：单一 fatal error 状态机把所有提交错误（含可恢复的网络错误）都变成战斗终结，应降级为「提示 + 跳过/重试」。 |

**最小止血组合**：出题端只出直接关联题（A1）+ 提交失败改为可跳过（B）。**完整方案**：提交端放宽到
「直接或物化相关」（A2+A3）+ 前端容错（B），间接题的建设度收益规则提请教研确认。
