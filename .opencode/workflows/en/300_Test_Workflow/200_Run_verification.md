# Run verification

Run tests and type checks; summarize passes/failures and suspicious points.

Reproduce failing cases and give a root-cause hypothesis with minimal reproduction steps.

You may use ecc/eval-harness (evaluation-driven development, EDD):
1) Define pass criteria for "capability evaluation / regression evaluation".
2) Measure reliability with pass@k (capability) and pass^k (regression): capability pass@3 >= 90%, regression critical path pass^3 = 100%.
3) Output an evaluation report: pass/fail details, root causes of failures and suspicious points.
