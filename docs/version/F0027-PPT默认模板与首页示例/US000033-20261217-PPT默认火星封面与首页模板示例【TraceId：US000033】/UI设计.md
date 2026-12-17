# UI设计 — US000033-20261217-PPT默认火星封面与首页模板示例

## 1. 位置与布局

- 页面：首页 `WelcomeView.vue` 主内容列（`.winner`）。
- 顺序：hero（品牌/主按钮/静态网站入口）→ **PPT 模板示例区块 `.wppt`** → 小工具 `.wtools`。
- 宽度：与 `.wtools` 一致，`width:100%; max-width:760px`；卡片网格 `repeat(auto-fit, minmax(200px, 1fr))`，窄屏自动单列。

## 2. 组件结构

```
section.wppt (aria-label=PPT 模板示例)
  div.wpthead              标题：PPT 模板示例
  div.wpthint              提示：参考 demo_ppt/ppt 模板，文件名关键词自动选择封面
  div.wptcards
    div.wptcard × 3
      div.wptfile           模板文件名（等宽字体、可换行）
      div.wptrow × 3        键（汇报人/部门/小组）+ 值（demo 用户/部门/小组）
  div.wptfoot
    div.wptdefault         默认模板说明（astro-mars / cool-cover-astronomy-mars.md）
    button.wptopen         查看 demo_ppt 模板（复用 openStaticSite）
```

## 3. 交互与状态

| 交互 | 行为 |
| --- | --- |
| 点击「查看 demo_ppt 模板」 | 调用 `openStaticSite()`，按现有逻辑打开静态站点展示页（指向 `demo_ppt` 所在 `/void/` 或已配置静态站点地址） |
| 语言切换 | 标题、提示、字段键名、示例汇报人/部门/小组、默认说明与按钮文案随中/英文 i18n 即时切换 |
| 模板文件名 | 固定展示实际文件名（`cool-cover-astronomy-mars.md` / `-saturn.md` / `-moon.md`），不翻译 |

## 4. 样式

- 区块：1px `--bd` 边框、14px 圆角、`--bg1` 背景、12px 14px 内边距。
- 卡片：1px `--bd` 边框、10px 圆角、`--bg2` 背景、8px 10px 内边距；文件名为 `--ac2` 等宽小字；键 `--tx4`、值 `--tx2`，允许换行不溢出。
- 底部：说明文本 `--tx3` 小字，按钮沿用页内次级按钮风格（透明底、边框、`--ac2` 文字/hover 高亮）。
- 响应式：`auto-fit` 网格在窄屏自动单列；底部 `flex-wrap` 允许按钮换行；不产生横向滚动。

## 5. 可访问性

- 区块使用 `<section>` + `aria-label`（标题文案）。
- 示例卡片为静态文本展示，不添加多余交互焦点；按钮为原生 `<button>` 可键盘操作。
- 状态色不单独承载信息；所有信息均有文本标签（汇报人/部门/小组）。

## 6. 国际化

- 新增 `welcome.ppt_demo_*` 词条在 `shared/i18n/zh-CN.js` 与 `shared/i18n/en.js` 对称补齐；组件内不写死中文示例文案。
