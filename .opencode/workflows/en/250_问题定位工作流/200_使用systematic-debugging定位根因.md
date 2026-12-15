# Locate root cause with systematic-debugging

Be sure to load and follow the `systematic-debugging` skill (`.opencode/skills/superpowers/systematic-debugging/SKILL.md`) process: Investigate → Analyze → Hypothesize → Implement. Iron rule: **no fix without a root cause**.

Requirements:
1) Trace the evidence chain to the exact code location (`file:line`), explain "why this is it", and rule out neighboring suspects.
2) Give verifiable criteria for each hypothesis (logs / breakpoints / minimal reproduction), and confirm after verification.
3) Distinguish root cause, trigger and amplifying factors; do not stop at symptoms.
4) If you cannot locate it, state what information is missing and what observations to add; never fabricate conclusions.
5) Output: root cause conclusion + evidence (`file:line` / log snippets) + ruled-out items + uncertainties.
