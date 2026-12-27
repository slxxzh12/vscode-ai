# Self-verification

1) Read the "Development self-verification environment and docs" section in the context: locate the development self-verification (test startup environment) directory from the pipeline-configured paths, read every verification Markdown document listed there, and identify the startup steps, verification steps, and self-verification exit conditions.
2) Follow the startup/verification steps in those documents item by item, and run tests and builds (commands per AGENTS.md / README). When screenshots are needed for verification, save them to the verification screenshots directory (context/env `DEVFLOW_VERIFY_SHOTS_DIR`, default `.devflow/verify/<plan-name>/`); merge requests will attach these screenshots automatically.
3) Use the exit conditions documented in the verification docs as the pass criteria: finish self-verification only when all exit conditions are satisfied; fix and re-run any unmet condition, and if it is still unmet mark self-verification failed and stop before commit.
4) Summarize passes, failures and suspicious points; fix and re-run any failure; never commit with failures.
5) Add tests for critical logic and boundaries; list uncovered/questionable items.
6) After self-verification, if email functionality is configured, send the self-verification result email directly (including the plan, result, verification docs, and exit-condition conclusion).
