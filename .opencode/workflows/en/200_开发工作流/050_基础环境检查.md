# Basic environment check

Perform a basic environment check and initialization for the current directory; keep it idempotent and do not overwrite existing files:

1) Confirm the working directory: use the current directory as the repository root; if inside a git repository use its root. Stop and confirm if the directory is wrong.
2) Check AGENTS.md: create it from the repository skeleton if missing (environment, startup conventions, directory overview, verified lessons, docs repo); if it exists, only add missing sections.
3) Check the docs repo docs/: it should contain knowledge, memory, version; create missing ones with README.md and .gitkeep.
4) Output the check report and questions requiring confirmation.
