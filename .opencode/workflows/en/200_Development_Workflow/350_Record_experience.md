# Record diagnosis experience

Review this development and self-verification session:

- If this task involved a long problem-localization process (for example: repeated failed attempts, multiple hypotheses investigated, tracing across several modules, or taking a long time to find the root cause), record the core investigation and solution approach in the docs repo experience directory:
  - Locate the experience directory from the "docs repo" path in the context: it is usually the solution directory (`<docs-repo-root>/docs/version`) and the experience directory is its sibling `memory` directory (`<docs-repo-root>/docs/memory`). If the docs repo path is not `docs/version`, follow the docs repo layout convention to locate the experience directory (usually `docs/memory`); create it if missing.
  - New file name: `YYYY-MM-DD-<short-topic>.md`; if a same-topic file already exists for today, append to it instead of creating a duplicate.
  - Include: symptom, root cause, investigation/reasoning steps, final fix, reusable lessons and preventive points.
  - Use relative paths; never include secrets (tokens, passwords, private keys, URLs with credentials) or absolute machine paths.
- If localization was quick and there is nothing worth capturing, do not create or modify any experience file, and do not change other files.
- Only create/update that experience document in the experience directory; do not modify code files.
