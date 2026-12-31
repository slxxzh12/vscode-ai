# Code optimization

1) Starting from the current repository and its interfaces, pick the 3 most standard interfaces (prefer interfaces with a complete call chain, clear layering, consistent naming and no legacy baggage). Read their code front to back — interface definition/route entry → controller/handler → business logic/service → data access/model → shared utils → frontend calls — and summarize the repository's standard patterns and conventions (naming, layering, parameter validation, error handling, response shape, logging, etc.) as the baseline for optimization.
2) Using those 3 standard interfaces as reference, review the code in scope; when shared classes/logic or duplicated code are found (utility functions, constants, request wrappers, validation, conversion, formatting, etc.), extract them into shared utils and prefer reusing existing repository utils instead of reinventing the wheel.
3) Follow the existing shared utils' conventions (naming, parameters, return values, error handling, directory placement) to simplify and optimize the code: remove duplication and redundancy, merge similar branches, flatten nesting, split overly long functions, delete dead code and unused dependencies, and keep behavior equivalent.
4) Do not nest classes multiple levels deep; one wrapper class per file, keeping class structures flat and clear.
5) Handle thrown exceptions and outward-facing errors only at the top controller layer; minimize redundant validation in lower layers (service/data access, etc.) so validation and error handling converge at the top layer instead of being repeated at every layer.
6) Avoid producing large amounts of duplicated code; extract identical or similar logic into shared functions/utils for reuse.
7) Reuse existing code as much as possible: prefer extracting shared classes/utils from existing code for reuse; do not modify the original code, implement new logic by adding or extending.
8) Only make code-optimization-related changes and avoid unrelated refactoring; do not change API contracts or introduce breaking changes.
9) Follow the repository's existing structure and conventions; never hardcode absolute paths or sensitive data.
10) Run the repository's typecheck / test / lint / build when done; fix and rerun on any failure; summarize changes, extracted shared utils and verification results.
