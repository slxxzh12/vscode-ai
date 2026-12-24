Publish Gitee+GitHub

Push the current version's release package to:

- Gitee: https://gitee.com/slxxzh12/vscode-ai/releases
- GitHub: https://github.com/slxxzh12/vscode-ai/releases

Take the version from the latest version.txt under dist-portable/; upload only the standard package void-ai-windows-x64-<version>.zip (do not upload the -opencode package).

The Release body must describe this version's main changes; do not just write "standard package":
- All Gitee descriptions must be in **Chinese** (including the Release notes); README.zh-CN.md in Chinese.
- All GitHub descriptions must be in **English** (including the Release notes); README.md in English.
- Both creating and updating a Release must update the description.
- Echo both Chinese and English summaries when done.

Reuse the tag if it exists; update the asset if the Release exists. Read credentials only from env/; never echo or commit them.

When done, echo both Release links, asset name, and size.
