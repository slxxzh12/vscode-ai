# 使用 systematic-debugging 定位根因

务必加载并遵循 `systematic-debugging` skill（`.opencode/skills/superpowers/systematic-debugging/SKILL.md`）的流程：Investigate → Analyze → Hypothesize → Implement。铁律：**没有找到根因，不提出修复**。

要求：
1) 顺着证据链定位到具体代码位置（`文件:行`），解释「为什么是它」，并排除相邻嫌疑。
2) 每个假设给出可验证的判据（日志 / 断点 / 最小改动复现），验证通过后再确认。
3) 区分「根因」「诱因」「放大因素」，不要停留在表象。
4) 无法定位时，明确还缺哪些信息、需要补什么观测，禁止编造结论。
5) 输出：根因结论 + 证据（`文件:行` / 日志片段）+ 已排除项 + 不确定点。
