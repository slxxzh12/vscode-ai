# demo_plugins

「AI 小工具」默认从这里读取插件（当前目录下的 `demo_plugins/`）。每个子目录是一个插件，必须包含 `manifest.json`。

`manifest.json` 字段：

- `name`：显示名称
- `description`：说明
- `workflow`：相对插件目录的提示词文件路径（如 `workflow.md`），作为 `opencode run <prompt>` 的内容
- `fields`：表单字段数组，每项 `{ key, label, type, required?, options?, default?, placeholder? }`，`type` 支持 `text / textarea / select / number / checkbox / date / color / password / email / url / tel / range`
- `logo`：可选，插件目录下的图片文件名（png/jpg/jpeg/gif/webp/svg）

运行时会把插件目录复制到本次运行的临时目录，并写入 `input.json`（表单值）；提示词可读取当前目录的 `input.json`，产物写到 `output/`。

## 多文件工作流

`workflow` 可以指向一个「入口 Markdown」，把同一个工作流拆成多个子文件来描述。运行时会把**入口文件所在目录整体复制**到运行目录，因此入口里可以直接引用同目录下的子文件。

示例见 `fs-stats/`：

```
fs-stats/workflow/
  workflow.md        # 入口：按顺序串联下面的步骤
  01-count-js.md     # 第一步
  02-total-size.md   # 第二步
  samples/           # 示例数据
```

入口 `workflow.md` 里写明「读取并执行 01-count-js.md、再执行 02-total-size.md」，AI 会按顺序读取这些子文件完成任务。

## 消息通道 JS（代理 → 消息接入）

- `demo_plugins/dingtalk.js`：钉钉 Stream 通道默认实现（AppKey/AppSecret 从「代理 → 消息接入」配置或环境变量读取），用户可覆盖本文件替换实现。
- `demo_plugins/channel.js`：自定义消息通道模板，用户可覆盖实现：
  - `start({ onMessage, config, logger })`：获取消息后调用 `await onMessage({ userId, conversationId, text, extra })`；
  - `send({ conversationId, userId, text, extra })`：发送回复/任务结果；
  - `implemented: true` 表示已实现（模板为 `false` 时不会启动）。
- 设置页可修改插件路径（默认 `demo_plugins/dingtalk.js` / `demo_plugins/channel.js`）。
