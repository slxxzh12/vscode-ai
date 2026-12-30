Plan submission gate

Before committing/pushing any `docs/version/**/US*/` plan, invoke the `doc-gate` skill to run the gate check:

1) Read through `方案设计.md` + `验收清单.md`, plus any `api.yaml` / `db.sql` / `安全设计.md` / `UI设计.md`.
2) Verify the acceptance checklist maps one-to-one to requirements/design; blocking / must-fix issues must be zero; N/A items require a reason.
3) When passed, run `node scripts/doc-gate-hash.js <US-dir> --write` to write `pregate.json` (`status:"pass"`, `openIssues:0`).
4) Do not commit/push if the gate fails; re-run and update `pregate.json` after plan changes.
