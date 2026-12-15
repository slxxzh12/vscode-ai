# UI 设计：代码生成流水线新增「检测开始时间」

## 1. 位置与布局

- 文件：`web/src/components/CodeStats.vue`，页签「代码统计 → 代码生成流水线」。
- 在现有配置区「目标分支」「代码托管/交付方式」之后新增一行：

```
[检测开始时间]  [ 2026-12-16 ▼ ]   （input[type=date]）
提示：仅检测方案目录名日期不早于该日期的方案；首次开始监控默认当天，运行中修改立即生效。
```

- 复用现有 `.docrow.branchrow` 行布局与 `.docchk` 标签、`.docinput` 输入框样式；原生日期输入作为自定义控件（项目要求确无 Element Plus 对应日期控件需求时使用原生；若现有项目已有 `el-date-picker` 可直接复用则优先 Element Plus）。

## 2. 状态与交互

| 场景 | 表现 |
| --- | --- |
| 加载流水线配置 | 日期框显示 `config.detectStartDate`（空则显示空，点击开始监控后自动填入当天） |
| 修改日期 | `change` 即保存 `POST /api/pipeline/config { detectStartDate }`；成功后回显服务端归一化值；失败回退原值并提示配置失败 |
| 清空日期 | 保存为空；若监控运行中服务端按当天写回并回显当天 |
| 点击「开始监控」 | 成功响应带最新 config 后回显 `detectStartDate`（首次为空时变为当天） |
| 切换流水线 | 重新加载该流水线配置并更新日期框 |
| 监控运行中 | 日期框可用，修改立即保存并下一轮扫描生效（不置灰） |

## 3. 文案（i18n，中英同步）

- `pipeline.detect_start`：检测开始时间 / Detection start date
- `pipeline.detect_start_hint`：仅检测方案目录名日期不早于该日期的方案（首次开始监控默认当天，运行中修改立即生效） / Only plans whose directory-name date is on or after this date are scanned (defaults to today on first start; changes take effect immediately while watching)

## 4. 可访问性与响应式

- 日期输入使用 `<label>` 关联，保留键盘可达性；窄屏沿用现有 `.docrow` 换行/宽度规则。
- 不新增弹窗、不新增独立页面。
