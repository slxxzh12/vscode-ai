# 步骤：输出 JSON

把分析结果整理为 JSON，写入 `{{outFile}}`（只允许写这一个文件），并作为最终输出原样给出，不要附带任何解释文字。

结构要求：

```json
{
  "slots": {
    "knowledge": "<目录路径或 null>",
    "solution": "<目录路径或 null>",
    "workflow": "<目录路径或 null>",
    "experience": "<目录路径或 null>",
    "skills": "<目录路径或 null>",
    "rules": "<目录路径或 null>",
    "code": "<目录路径或 null>"
  },
  "repos": [
    {
      "url": "https://<host>/<owner>/<repo>.git",
      "branch": "<分支名或 null>",
      "branchSource": "docs|local|default",
      "name": "<仓库名>",
      "localPath": "<本地已有路径或 null>",
      "targetDir": "{{base}}/code/<仓库名>"
    }
  ]
}
```

说明：

- 未识别到的槽位填 `null`，不要编造路径。
- 没有识别到代码仓时 `repos` 填 `[]`。
- 地址、分支、路径必须来自文档线索或本地真实存在的内容；不要输出文档里不存在的编造值。
- 严格输出合法 JSON（不要 Markdown 代码块包裹输出文件内容）。
