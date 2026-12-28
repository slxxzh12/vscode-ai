# Step: Supplement the knowledge base on top of existing docs

Based on the previous two steps ("inventory existing docs" and "analyze code repositories"), supplement real knowledge documents corresponding to the repositories under `{{docsPath}}`. **Do not generate demo / example / placeholder content.**

## Write scope

- `{{docsPath}}/knowledge/`: long-lived domain knowledge, terms, architecture and module descriptions, data models, dependencies and background.
- `{{docsPath}}/learn/`: only when real development, review, release or troubleshooting processes explicitly exist in the repositories/existing docs, write the corresponding process documents.
- `{{docsPath}}/memory/`: only write when there are troubleshooting records, root causes and preventive measures with real evidence.
- `{{docsPath}}/verify/`: developer self-verification docs (Markdown such as environment startup instructions, dependency setup, verification steps and checks) based only on real evidence, for later self-verification; when referenced from `AGENTS.md`, always use a relative path (such as `docs/verify/`), never an absolute path.
- **Do not** create or rewrite any plan documents under `{{docsPath}}/version/`.

## Content requirements

- Follow the inventory result first: do not regenerate docs that already exist and match the repositories; only fill missing topics, or append an "update/correction" note where existing content conflicts with the repositories.
- One topic per Markdown file, clear filenames, optionally two-digit numeric prefixes; content must come from real implementation in the code repositories.
- Cover: project overview and business domain, system architecture and module responsibilities, core data flows/call chains, glossary, key dependencies, build/test/lint/type-check commands, coding conventions and directory structure, etc. (choose based on the actual project).
- Do not create parallel directories (such as `knowledge-v2`); keep the default directories `knowledge/`, `learn/`, `memory/` and existing filenames unchanged so the code generation pipeline can recognize the corresponding docs.
- Path convention: in architecture, module/directory structure, call chains and doc references, always use **paths relative to the docs repository root** (such as `docs/knowledge/01-architecture.md`, `code/<repo>/src/...`, `.opencode/rules/...`). Never write absolute paths (including the `{{base}}`/`{{docsPath}}`/`{{codeRoot}}` absolute paths in the prompt, drive-letter paths or user directories), so the docs repository still works after being copied to another directory.
- Do not create a `demo/` directory, example files or generic template content; do not leave TODO/placeholders pretending to be finished content.
- Existing files may only be appended to/merged with new content; never delete, truncate or overwrite existing content. If existing content conflicts with the repositories, you may append an "update/correction" note while keeping the original text.
- Only write to `{{docsPath}}/knowledge/`, `{{docsPath}}/learn/`, `{{docsPath}}/memory/` and `{{docsPath}}/verify/`; do not modify code repository files.
- Do not write sensitive information or absolute paths; do not commit/push.
