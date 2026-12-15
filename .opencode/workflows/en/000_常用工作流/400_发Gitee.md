Publish Gitee

Publish the current version's release package to Gitee Releases (Gitee only).

- Read the publish URL and credentials from env/gitee-release.ini; never hardcode the repo URL or token in prompts, code or logs.
- Take the version from the latest version.txt under dist-portable/; upload only the standard package vscode-ai-windows-x64-<version>.zip. The -opencode package exceeds Gitee's 100MB per-file limit and must not be uploaded.
- Push the tag first, then create or update the Release and upload the asset; reuse an existing tag; update the asset if the Release already exists.
- The Release description must be in **Chinese** and describe this version's main features/fixes; all Gitee descriptions must be in Chinese; README.zh-CN.md must be in Chinese. Do not just write "standard package".
- Read credentials only from env/; never echo or commit them.
- Echo the Release link, asset name, size, and a summary.
