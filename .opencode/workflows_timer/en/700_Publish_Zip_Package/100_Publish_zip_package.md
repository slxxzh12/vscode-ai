Publish Zip Package to Gitee Release

Read the latest `version.txt` under `dist-portable/` as the version, then publish the standard package `void-ai-windows-x64-<version>.zip` to Gitee Release:

- Target repo: `https://gitee.com/slxxzh12/vscode-ai/releases`
- Upload only the standard package `void-ai-windows-x64-<version>.zip`; do not upload `-opencode` packages.
- Reuse the tag if it exists; update the release body and replace the same-named asset if the release exists; create the release otherwise.
- The release body must describe the main changes of this version in Chinese.

Chinese encoding requirement: the notes file must be written as UTF-8 (no BOM) (Node `fs.writeFileSync(path, text, 'utf8')` or PowerShell `[System.IO.File]::WriteAllText(path, text, [System.Text.UTF8Encoding]::new($false))`); do not write Chinese with PowerShell 5.1 `Out-File` / `Set-Content` defaults, or it will be garbled on Gitee.

Usage: write the Chinese release notes to a temporary file first, then run the bundled script in the same folder:

```powershell
node "<script path>" --body-file "<release notes file>"
```

The script reads credentials from `env/gitee-release.ini` (never echo or commit them) and prints the release URL, asset name and size as JSON. Optional flags: `--version <version>`, `--owner <owner>`, `--repo <repo>`, `--body "<text>"`.
