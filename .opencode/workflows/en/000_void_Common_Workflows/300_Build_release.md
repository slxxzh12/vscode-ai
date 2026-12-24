Build release

Build the release according to the packaging scripts:

- First run `npm.cmd run build:web` to avoid a stale web/dist.
- Windows standard package: `node scripts/build.js`; bundled opencode: `node scripts/build-opencode.js`; all variants: `node scripts/build-all.js`.
- After packaging, confirm the latest `version.txt` and standard package `void-ai-windows-x64-<version>.zip` under `dist-portable/`.
- Echo the version, output directory, zip file name and size.
- This prompt only packages; it does not upload. Use the "Publish Gitee" prompt to upload.
