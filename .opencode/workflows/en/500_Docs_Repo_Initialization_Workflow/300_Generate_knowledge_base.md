# Step: Generate the knowledge base

Based on the previous analysis of the code repositories, generate real knowledge documents corresponding to the repositories under `{{docsPath}}`. **Do not generate demo / example / placeholder content.**

## Write scope

- `{{docsPath}}/knowledge/`: long-lived domain knowledge, terms, architecture and module descriptions, data models, dependencies and background.
- `{{docsPath}}/learn/`: only when real development, review, release or troubleshooting processes explicitly exist in the repositories/existing docs, write the corresponding process documents.
- `{{docsPath}}/memory/`: only write when there are troubleshooting records, root causes and preventive measures with real evidence.
- **Do not** create or rewrite any plan documents under `{{docsPath}}/version/`.

## Content requirements

- One topic per Markdown file, clear filenames, optionally two-digit numeric prefixes; content must come from real implementation in the code repositories.
- Cover: project overview and business domain, system architecture and module responsibilities, core data flows/call chains, glossary, key dependencies, build/test/lint/type-check commands, coding conventions and directory structure, etc. (choose based on the actual project).
- Do not create a `demo/` directory, example files or generic template content; do not leave TODO/placeholders pretending to be finished content.
- Existing files may only be appended to/merged with new content; never delete, truncate or overwrite existing content. If existing content conflicts with the repositories, you may append an "update/correction" note while keeping the original text.
- Only write to `{{docsPath}}/knowledge/`, `{{docsPath}}/learn/` and `{{docsPath}}/memory/`; do not modify code repository files.
- Do not write sensitive information or absolute paths; do not commit/push.
