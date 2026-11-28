# 方案统计（文档贡献统计）设计

- 日期：2026-11-28
- 状态：已确认，待写实现计划
- 关联代码：`web/src/components/CodeStats.vue`、`server/doc-update-store.js`、`server/pipeline/doc-defaults.js`、`server/git-log.js`、`server/pipeline/us-detect.js`

## 背景与问题

统计页现有顶层页签：代码生成流水线、Agent集群、Token统计、代码统计。缺少一个按时间统计**文档产出**的视图：团队写了多少版本方案、规则、知识、经验、流程规范，分别由谁贡献。

## 目标

在统计页新增一个顶层页签「方案统计」，按 git 提交时间统计各类文档的**新增条目数**与**改动次数**，并按人汇总贡献，支持概览、排名、明细、趋势四种视图。

## 非目标

- 不做代码统计（已有「代码统计」页签）。
- 不做数据库落库或定时物化，全部实时从 git 计算。
- 不引入人工填报的贡献数据；作者信息一律取 git 提交作者。

## 已确认的需求决策

| 决策点 | 结论 |
| --- | --- |
| 时间口径 | git 提交时间（所选区间内被新增/修改的提交） |
| 计数指标 | 新增条目数 + 改动次数（提交数） |
| 人的归集 | 直接按 git 提交作者（姓名 + 邮箱，邮箱优先合并同一人） |
| 数据来源 | 「代码生成流水线」里已配置并勾选的文档目录（`doc-update.json` 槽位），排除 `code` 槽位 |
| 类别范围 | 由已配置的文档槽位动态决定；现有方案/规则/知识/经验/流程/技能 |
| 展示 | 概览卡片、按人排名表、明细列表、时间趋势图，四个都要 |
| 位置 | 统计页新增顶层页签「方案统计」 |

## 数据来源

读取 `doc-update.json`（`server/doc-update-store.js` 的 `createDocUpdateStore().read()`），其 7 个槽位默认映射（`server/pipeline/doc-defaults.js`）：

| 槽位 | 默认目录 | 展示名 |
| --- | --- | --- |
| `solution` | `docs/version` | 方案 |
| `rules` | `docs/rules` | 规则 |
| `knowledge` | `docs/knowledge` | 知识 |
| `experience` | `docs/memory` | 经验 |
| `workflow` | `docs/learn` | 流程 |
| `skills` | `skills` | 技能 |
| `code` | 代码仓根 | 排除（非文档） |

- 只统计 `selected === true` 且 `path` 非空的槽位；未配置的槽位不出现。
- 每个槽位目录即一个统计类别；路径改了、勾选变了，统计结果自动随之变化。
- 槽位目录必须是 git 工作树（或位于 git 工作树内）才能按提交作者/时间统计。

## 统计口径

设区间为 `[since, until]`（`YYYY-MM-DD`）。

- **改动次数（提交数）**：区间内 `git log` 命中的、触及该类别目录下文件的提交数，按提交去重。
- **新增条目数**：
  - 方案类（`solution`）：一个 **US 方案文件夹**在区间内首次被「新增」提交命中 → 记 1 条。使用 `listUsDirs`（`server/pipeline/us-detect.js`）识别两种布局：`US\d{6}-YYYYMMDD-名称/` 或 `F\d{4}-特性/US\d{6}-.../`。
  - 其他类（`rules`/`knowledge`/`experience`/`workflow`/`skills`）：一个**文件**在区间内首次被「新增」提交命中 → 记 1 条。
- **条目作者与日期**：取该条目「首次新增提交」的作者与提交时间。
- **人的归集**：以 `email` 为主键（缺失时退回 `name`），合并同一人的多次提交。
- **排除**：`.gitkeep`、`.devflow-monitor.json` 等非文档标记文件不计入新增条目。

## 后端设计

### 新文件 `server/doc-stats.js`

纯统计模块，职责单一、可单测。

```
collectDocStats({ since, until, categories, runGit = runGitRaw, listUs = listUsDirs })
  -> {
       range: { since, until },
       categories: [{ key, label, dir, ok, error? }],
       entries: [{ category, entry, isVersion, date, author, email }],
       commits: [{ category, hash, short, author, email, date, subject, files: [path] }]
     }
```

- `categories` 由调用方（http 层）从 `docUpdateStore.read()` 生成并传入，避免模块耦合存储。
- 对每个类别目录执行 `git -C <dir> -c core.quotepath=false log --since=<since>T00:00:00 --until=<until>T23:59:59 --no-merges -M --name-status --pretty=format:@@%x01%H%x01%an%x01%ae%x01%aI%x01%s`，复用 `server/git-log.js` 里已有的 `runGitRaw`。
- 从输出解析每个提交的作者/时间/主题与文件状态（A/M/D/R），再：
  - 提交数 = 命中的提交条数。
  - 对 `added`（A）文件：方案类按 `listUsDirs` 的 US 引用把文件路径归并成 US 条目（同一条目多次新增只算一次，取最早新增提交）；其他类按文件路径成为条目。
  - 非 git 目录 / 非仓库：该类别 `ok:false` 并写 `error`，不影响其他类别。
- 行数不需要（本功能只统计条目与提交数），避免 numstat 额外开销。

### 端点 `server/http-api.js`

新增 `POST /api/doc-stats`，body `{ since, until }`：

1. 校验日期（复用 `DATE_RE`、`since <= until`）。
2. `docUpdateStore.read()` → `DOC_SLOTS` 中排除 `code`、保留 `selected && path` 的槽位 → 组装 `categories`。
3. 调 `collectDocStats`，返回 JSON。
4. 错误码沿用现有风格（`bad-date` / `bad-range` / `no-dirs`）。

`docUpdateStore` 需在该路由可访问（`server/index.js` 已有实例，按现有方式注入或从上下文取）。

## 前端设计

### 新文件

- `web/src/components/DocStat.vue`：页签内容（表单 + 四种视图 + CSV 导出）。
- `web/src/docStat.ts`：纯函数与类型，便于单测：
  - `defaultDocRange()`：复用 `gitStat.ts` 的 `defaultRange()` 思路（本月 1 号至今天）。
  - `aggregateByAuthor(commits, entries)` → 每人 `{ author, email, entries, commits, byCategory }`。
  - `summarize(entries, commits, categories)` → 概览卡片数据（总数 + 每类）。
  - `bucketTrend(entries|commits, granularity)` → 日/周/月分桶序列。
  - `fetchDocStats({ since, until })`。
- `web/src/i18n`：调用 `t()`，模板用 `$t()`。

### `CodeStats.vue` 接线

- `type StatTab = 'code' | 'group' | 'token' | 'docs' | 'docstats'`。
- `topTabs` 增加 `'docstats'`，渲染 `<DocStat />`。
- 新页签与「代码统计」页签相互独立，不复用 `dirs` 输入（数据来源是流水线配置）。

### 视图

1. **概览卡片**：区间内总新增条目数、总提交数；再按类别各一张卡（新增条目 / 提交）。
2. **按人排名表**：列 = 作者、所属类别（可展开）、新增条目数、提交数；默认按提交数降序，可切换排序；顶部类别筛选。
3. **明细列表**：每条新增条目一行：类别、条目名（US 文件夹或文件名）、作者、日期；支持按类别/人筛选，可折叠。
4. **时间趋势图**：横轴按 日/周/月 分桶，指标可切「新增条目 / 提交数」，按类别堆叠/多色展示。
5. 顶部表单：起始/结束日期 + 查询按钮；导出 CSV（概览、按人、明细各一个 sheet，走现有 `web/src/csv.ts` 的 `toCsv`/`downloadZip`）。

### i18n 词条（中英同步）

新增 `docstat.*` 命名空间：标题、各视图标题、表头（类别/条目/作者/日期/新增/提交）、日期标签、查询/导出/筛选/空态/未配置提示/非仓库警告等。`npm run check:i18n` 必须通过。

## 边界情况

- 未配置任何文档目录：页面提示「请先在『代码生成流水线』配置文档目录」，不报错。
- 某目录非 git 仓库：该类别标记警告并跳过，其余类别照常。
- 空区间或无提交：展示空态。
- 方案目录一层/两层布局均识别；同一 US 多个文件新增只算 1 个条目。
- `skills` 等目录可能含非 md 文件：按文件计条目（排除 `.gitkeep`、`.devflow-monitor.json`）。
- 大仓库/长区间：沿用 `git-log.js` 的提交上限思路（如 `MAX_COMMITS`），超限标注截断。

## 测试

- `server/test/doc-stats.test.js`：用临时 git 仓库 fixture（参考 `server/test/helpers/git-fixture.js`）构造多作者、多日期提交，验证：
  - 区间内新增条目数与提交数；
  - 方案目录一层/两层布局归并；
  - 按人归属（邮箱优先合并）；
  - 区间外提交被排除；
  - 非 git 目录标记失败不影响其他类别。
- `server/test/http-api` 增补：`POST /api/doc-stats` 正常返回与 `bad-date`/`bad-range`/`no-dirs`。
- `web/src/docStat.test.ts`：聚合、分桶、概览纯函数。
- 全量 `npm.cmd test`、`npm.cmd run typecheck`、`npm.cmd run check:i18n` 通过。

## 验收清单

- [ ] 统计页出现「方案统计」顶层页签。
- [ ] 区间内各类文档的新增条目数、提交数正确。
- [ ] 按人排名与明细的作者/日期与 git 一致（邮箱合并同名）。
- [ ] 趋势图能按日/周/月、按指标切换。
- [ ] 数据来源跟随「代码生成流水线」配置，改配置后结果随之变化。
- [ ] 未配置目录、非 git 目录、空区间均有合理提示。
- [ ] 中英文案齐全，i18n 检查通过。

## 影响面

- 后端：新增 `server/doc-stats.js`、`server/http-api.js` 加一条路由、`server/index.js` 注入 store（如需要）。
- 前端：新增 `web/src/components/DocStat.vue`、`web/src/docStat.ts`，改 `web/src/components/CodeStats.vue`。
- i18n：`shared/i18n/zh-CN.js`、`shared/i18n/en.js`。
- 不新增数据表、不改 `void.db`。
