/**
 * BattleOverlay —— 战斗（答题）全屏覆盖层（里程碑 4）。
 *
 * 交互流：
 *   详情面板点「开始战斗」→ store.startBattle 拉题 → 全屏覆盖层逐题作答；
 *   选择题点选项即提交、填空题输入后提交 → 即时反馈正误+解析；
 *   答对：发 battle:correct（Phaser 播建设动画）+ 提示建设度上升；
 *   答错：发 battle:wrong + 提示已录入错题本；
 *   「下一题」循环题库；「结束战斗」关闭覆盖层。
 *
 * 为什么是 React 覆盖层而不是 Phaser 场景？
 *   答题是表单密集型交互（选项按钮/文本输入/滚动长解析），
 *   React 的 DOM 表单在可访问性、输入法、移动端键盘适配上全面优于
 *   canvas 手绘；分层约定也规定 Phaser 只负责渲染地图与游戏反馈。
 */
import { useEffect, useState } from "react";
import { gameBridge } from "../bridge";
import { useMapStore } from "./store";

const DIFFICULTY_LABELS = ["", "★", "★★", "★★★", "★★★★", "★★★★★"];

export function BattleOverlay() {
  const battle = useMapStore((state) => state.battle);
  const nodes = useMapStore((state) => state.nodes);
  const submitBattleAnswer = useMapStore((state) => state.submitBattleAnswer);
  const nextBattleQuestion = useMapStore((state) => state.nextBattleQuestion);
  const retryPendingAnswer = useMapStore((state) => state.retryPendingAnswer);
  const skipBattleQuestion = useMapStore((state) => state.skipBattleQuestion);
  const closeBattle = useMapStore((state) => state.closeBattle);

  const [fillInput, setFillInput] = useState("");
  /** 已选/已提交锁：防止反馈前双击重复提交。 */
  const [submitting, setSubmitting] = useState(false);

  // 换题时清空填空输入（currentIndex 变化即新一题）。
  useEffect(() => {
    setFillInput("");
    setSubmitting(false);
  }, [battle.currentIndex, battle.phase]);

  if (battle.phase === "idle") return null;

  const knowledgeNode = nodes.find((n) => n.id === battle.knowledgeId);
  const knowledgeName =
    typeof knowledgeNode?.meta.name === "string" && knowledgeNode.meta.name.length > 0
      ? knowledgeNode.meta.name
      : knowledgeNode?.key ?? "未知知识点";

  const handleSubmit = async (answer: string) => {
    if (submitting || answer.trim().length === 0) return;
    setSubmitting(true);
    const result = await submitBattleAnswer(answer);
    setSubmitting(false);
    if (result && battle.knowledgeId !== null) {
      // 动画事件由 UI 层编排（与探索同一纪律）：store 只管状态，表现反馈走事件桥。
      if (result.correct) {
        gameBridge.emit("battle:correct", { knowledgePointId: result.knowledgeId, buildLevel: result.buildLevel });
      } else {
        gameBridge.emit("battle:wrong", { knowledgePointId: result.knowledgeId });
      }
    }
  };

  const question = battle.questions[battle.currentIndex];
  const difficulty = question?.content.difficulty ?? 1;

  return (
    <div className="battle-overlay" role="dialog" aria-label="战斗答题">
      <div className="battle-overlay__topbar">
        <div>
          <p className="battle-overlay__eyebrow">
            {battle.mode === "review" ? "📕 错题重练" : "⚔️ 战斗"} · {knowledgeName}
          </p>
          <p className="battle-overlay__score">
            第 {battle.currentIndex + 1} / {battle.questions.length} 题 · 战绩 {battle.correctCount}/{battle.answeredCount}
            {battle.skippedQuestionIds.length > 0 && ` · 已跳过 ${battle.skippedQuestionIds.length} 题`}
          </p>
        </div>
        <button type="button" className="icon-button" onClick={closeBattle} aria-label={battle.mode === "review" ? "结束重练" : "结束战斗"}>
          ×
        </button>
      </div>

      {battle.phase === "loading" && <p className="battle-overlay__status">正在集结习题…</p>}

      {/* 一次性提示（如「本题数据异常，已跳过」）：inline 展示，下一次作答/推进后清除。 */}
      {battle.notice && battle.phase !== "error" && (
        <p className="battle-overlay__notice" role="status">
          {battle.notice}
        </p>
      )}

      {battle.phase === "error" && (
        <div className="battle-overlay__error" role="alert">
          <p>{battle.error ?? "战斗加载失败"}</p>
          {battle.errorKind === "recoverable" ? (
            // 网络错误/5xx：题目与进度都在，给学生完整的三选项——
            // 重试（重发暂存答案）/ 跳过本题 / 结束战斗。
            <div className="battle-feedback__actions">
              <button type="button" className="primary-button" onClick={() => void retryPendingAnswer()}>
                重试
              </button>
              <button type="button" className="primary-button" onClick={skipBattleQuestion}>
                跳过本题
              </button>
              <button type="button" className="primary-button" onClick={closeBattle}>
                结束战斗
              </button>
            </div>
          ) : (
            <div className="battle-feedback__actions">
              {/* fatal 错误（拉题失败/无题/契约异常）：若战斗已有题（如中途异常），
                  仍给出「继续战斗」的出路——不再只有返回地图一条路。 */}
              {battle.questions.length > 0 && (
                <button type="button" className="primary-button" onClick={skipBattleQuestion}>
                  继续战斗（跳过本题）
                </button>
              )}
              <button type="button" className="primary-button" onClick={closeBattle}>
                返回地图
              </button>
            </div>
          )}
        </div>
      )}

      {(battle.phase === "answering" || battle.phase === "feedback") && question && (
        <div className="battle-card">
          <p className="battle-card__meta">
            {question.content.type === "choice" ? "单选题" : "填空题"} · 难度 {DIFFICULTY_LABELS[difficulty] ?? "★"}
          </p>
          <h3 className="battle-card__stem">{question.content.stem}</h3>

          {question.content.type === "choice" && question.content.options && (
            <div className="battle-options">
              {Object.entries(question.content.options).map(([letter, text]) => {
                const chosen = battle.phase === "feedback" && battle.lastResult;
                const isCorrectOption = chosen && letter.toUpperCase() === battle.lastResult!.correctAnswer.toUpperCase();
                return (
                  <button
                    key={letter}
                    type="button"
                    className={[
                      "battle-option",
                      battle.phase === "feedback" && isCorrectOption ? "battle-option--correct" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    disabled={battle.phase === "feedback" || submitting}
                    onClick={() => void handleSubmit(letter)}
                  >
                    <span className="battle-option__letter">{letter}</span>
                    <span>{text}</span>
                  </button>
                );
              })}
            </div>
          )}

          {question.content.type === "fill" && (
            <form
              className="battle-fill"
              onSubmit={(event) => {
                event.preventDefault();
                void handleSubmit(fillInput);
              }}
            >
              <input
                className="battle-fill__input"
                value={fillInput}
                onChange={(event) => setFillInput(event.target.value)}
                placeholder="输入答案…"
                disabled={battle.phase === "feedback" || submitting}
                autoComplete="off"
              />
              {battle.phase === "answering" && (
                <button type="submit" className="primary-button" disabled={submitting || fillInput.trim().length === 0}>
                  {submitting ? "提交中…" : "提交"}
                </button>
              )}
            </form>
          )}

          {battle.phase === "feedback" && battle.lastResult && (
            <div className={`battle-feedback ${battle.lastResult.correct ? "battle-feedback--correct" : "battle-feedback--wrong"}`}>
              <p className="battle-feedback__verdict">
                {battle.mode === "review"
                  ? battle.lastResult.correct
                    ? "🎉 重练成功——本题已销账！"
                    : "❌ 仍留在错题本——再看看解析，稍后重试"
                  : battle.lastResult.correct
                    ? battle.lastResult.buildLevelGain > 0
                      ? `✅ 战斗胜利！建设度 +${battle.lastResult.buildLevelGain.toFixed(2)}（${battle.lastResult.buildLevel.toFixed(1)}/${battle.lastResult.buildLevelCap}）`
                      : "✅ 回答正确！（本题收益已衰减为 0 或相关度不足，建设度不变）"
                    : "❌ 战斗失利——本题已录入错题本"}
              </p>
              {battle.mode === "review" && battle.lastResult.correct && (
                <p className="battle-feedback__review-note">
                  {battle.lastResult.buildLevelGain > 0
                    ? `重练答对同样推进建设度 +${battle.lastResult.buildLevelGain.toFixed(2)}（受重复作答衰减约束）`
                    : "重练答对（收益已衰减为 0 或相关度不足，建设度不变）"}
                </p>
              )}
              <p className="battle-feedback__answer">参考答案：{battle.lastResult.correctAnswer}</p>
              <p className="battle-feedback__analysis">{battle.lastResult.analysis}</p>
              {battle.mode === "review" ? (
                <div className="battle-feedback__actions">
                  {!battle.lastResult.correct && (
                    // 重练答错允许原地再试（单题会话里 nextBattleQuestion 循环回本题）。
                    <button type="button" className="primary-button" onClick={nextBattleQuestion}>
                      再试一次
                    </button>
                  )}
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => {
                      closeBattle();
                      // 回到错题本看最新列表（销账回写已在 store 本地完成）。
                      useMapStore.getState().openWrongBook();
                    }}
                  >
                    返回错题本
                  </button>
                </div>
              ) : (
                <button type="button" className="primary-button" onClick={() => void nextBattleQuestion()}>
                  {battle.currentIndex + 1 < battle.questions.length ? "下一题 →" : "完成本轮，返回地图 ✓"}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
