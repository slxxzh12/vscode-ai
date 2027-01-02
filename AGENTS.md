<!-- devflow:docs-agents -->
# 文档仓规范（DevFlow 代码生成流水线）

> 系统提示（最高优先级）：写文档或生成文档时，必须先看下面的目录结构，按内容类型放进对应目录，把方案放到 `docs/version/`；不要新建平行目录，也不要把方案正文散落到代码仓或仓库根目录。

本仓库是**文档仓**，与**代码仓**分工不同：

- 代码仓：存放可运行的代码、构建脚本与产物，由流水线自动修改、编译、提交。
- 文档仓：存放知识、方案、经验、流程、技能与规则，供人与 AI 阅读；流水线从方案仓读取需求。

不要把可运行代码放进文档仓；也不要把方案正文散落到代码仓。

### 几个目录的区别与归档位置

| 目录 | 定位 | 放什么 | 不放什么 |
| --- | --- | --- | --- |
| `docs/version/` | 方案仓 | 每个 US 一个文件夹的完整方案，流水线据此开发 | 长期知识、踩坑复盘 |
| `docs/knowledge/` | 知识库 | 长期稳定的领域知识、术语、模型、背景 | 单个需求的方案 |
| `docs/memory/` | 经验库 | 已发生的踩坑、根因、解决方案与预防 | 稳定知识、通用流程 |
| `docs/learn/` | 工作流 | 团队研发/评审/发布/排障等流程规范 | 需求方案、一次性的复盘 |
| `.opencode/skills/` | 技能仓库 | 可复用的能力说明与可执行步骤（`<skill-name>/SKILL.md`） | 背景知识、硬性规则 |
| `.opencode/rules/` | 规则仓库 | 必须遵守、尽量可自动检查的约束 | 流程叙述、经验记录 |

归档判断：

1. 需求、方案、验收 → `docs/version/`。
2. 长期有效的事实与术语 → `docs/knowledge/`。
3. 踩坑与复盘 → `docs/memory/`。
4. 做事步骤与协作流程 → `docs/learn/`。
5. 可被重复调用的能力 → `.opencode/skills/`。
6. 不能违反的硬性约束 → `.opencode/rules/`。

技能与 agent 格式：
- 技能：`.opencode/skills/<skill-name>/SKILL.md`，文件必须以 YAML frontmatter 开头（`name`、`description`），正文写清适用场景、输入、可执行步骤、输出与检查清单。
- agent：`.opencode/agents/<name>.md`，文件以 YAML frontmatter 开头（`name`、`description`、`mode`）。

### 规范要求与规则索引

根 `AGENTS.md`（本文件）是总入口，必须写清规范要求与规则位置：
- 目录规范：各目录放什么/不放什么见上表与归档判断。
- 规则（必须遵守、可自动检查的约束）：`.opencode/rules/`（代码仓 `AGENTS.md` 引用的规则文件同步到此）。
- 技能（可复用能力说明）：`.opencode/skills/<skill-name>/SKILL.md`。
- Agent 定义：`.opencode/agents/<name>.md`。
- 工作流提示词：`.opencode/workflows/`、`.opencode/workflows_timer/`。
- 工作流英文内容：`workflows`、`workflows_timer` 里 `en/` 的英文内容由 `zh-CN/` 中文相关内容调用大模型翻译生成，且 `en/` 下的文件名、文件夹名也使用英文；修改中文后同步翻译更新英文，保持中英一致，不要另行手写。

### 编码与提交要求（根 `AGENTS.md` 与各代码仓 `AGENTS.md` 必须写清）

- 编码要求：动手前先读 `.opencode/rules/` 与仓库规范；沿用现有目录结构、命名与代码风格；只做需求相关改动，不做无关重构；补齐或更新单元测试；完成后运行项目规定的 typecheck / test / lint / build；用户可见文案支持国际化（中英词条同步）；禁止写死密钥、令牌、口令与绝对路径；代码改动同步更新相关文档。
- 提交要求：提交前先看 `git status` / `git diff`，只暂存本次改动涉及的文件，不提交临时文件、构建产物、日志、敏感信息与 `env/`；提交前执行测试、类型检查、i18n/敏感信息扫描等检查清单；提交信息简洁说明单一改动（如 `feat(scope): ...`、`fix(scope): ...`）；未经明确要求不自动 `commit` / `push`；不强制推送、不改写历史；遵守仓库的提交钩子、分支与 PR/MR 合并门禁。

拿不准时优先放知识库或经验库，并在文档里链接到对应方案；不要新建平行目录。

### 方案文档规范

所有方案统一放在 `docs/version/` 下，一个方案一个文件夹，不要把多个方案混在一起，也不要放到其他目录。

- 目录：`docs/version/<特性编号-特性名>/<方案编号>-<日期>-<方案名称>/`（新方案一律用「特性 → 方案」两级；兼容旧的平铺 `docs/version/<方案编号>-.../`）
- 命名格式：
  - 特性文件夹：`<特性编号>-<特性名>`，特性编号 `F` + 4 位数字（如 `F0001-用户管理`），必须在 `docs/version/features.md` 登记；
  - 方案编号：`US` + 6 位数字，例如 `US000001`；
  - 日期：`YYYYMMDD`，例如 `20260315`；
  - 方案名称：简短中文或英文，不能包含 `/ \ : * ? " < > |`。
- 示例：`docs/version/F0001-用户管理/US000001-20260315-增加一个用户管理系统/`

方案文件夹内按以下顺序编写，缺少的章节要显式写「无」并说明原因：

| 文件 | 内容要求 |
| --- | --- |
| `README.md` | 方案概览、目录说明、变更历史 |
| `01-需求分析.md` | 背景、目标、范围、验收标准 |
| `02-方案设计.md` | 总体架构、数据模型、接口设计、权限与安全、异常处理、风险与取舍 |
| `03-任务拆分.md` | 可执行任务、依赖关系、排期 |
| `04-验收清单.md` | 验收项、验收结果、回归范围 |
| `05-构建发布.md` | 构建、测试、打包命令（`test` / `build` / `package`），供流水线执行 |

### 特性编号与特性清单

同一特性可包含一个或多个方案，统一用「特性编号」登记，便于归档与检索：

- 清单文件：`docs/version/features.md`
- 表格列：`| 特性编号 | 方案目录 | 名称 | 说明 |`
  - 特性编号：`F` + 4 位数字，例如 `F0001`；
  - 方案目录：`docs/version/` 下的方案目录（含一层特性文件夹，如 `F0001-用户管理/US000001-...`），可填多个，用英文逗号分隔；
  - 名称/说明：给人阅读。
- 新增特性先在清单登记，再写方案文档；特性编号一经使用不要复用。
- 在应用内保存方案文档时，从该清单选择特性编号，文档会保存到对应方案目录。

示例：

| 特性编号 | 方案目录 | 名称 | 说明 |
| --- | --- | --- | --- |
| F0001 | F0001-用户管理/US000001-20260315-增加一个用户管理系统 | 用户管理 | 账号、角色与权限管理 |

### 自动检测的硬性要求（流水线据此识别方案）

流水线按**目录位置 + 目录命名**自动识别方案。以下规则必须严格遵守，否则新方案不会被检测到，或被当成新方案重复开发：

1. 方案目录位于 `docs/version/` 下：可直接是 `US…/`，也可放在一层特性文件夹 `<特性编号-特性名>/US…/` 内（如 `F0001-用户管理/US000001-20260315-增加一个用户管理系统/`，特性编号在 `docs/version/features.md` 登记）；不要再多套层级。
2. 目录名必须匹配 `^US\d{6}-(\d{8}|\d{4})-`（大小写不敏感）：
   - `US` + 6 位数字编号；
   - 用半角连字符 `-` 分隔（禁止全角「－」、空格、下划线）；
   - 日期用 `YYYYMMDD`（兼容旧的 `YYYY`）；
   - 示例：`US000001-20260315-增加一个用户管理系统`。
3. 一个 US 一个文件夹；编号与日期确定后不要改名，改名会被识别为新的 US。
4. 方案名称不要以 `US` 开头，也不要加额外前缀；不能包含 `/ \ : * ? " < > |`。
5. 自动检测只认默认目录（`docs/version`、`docs/knowledge`、`docs/memory`、`docs/learn`、`.opencode/skills`、`.opencode/rules`）。若改用自定义目录，必须在「代码统计 → 代码生成流水线」里勾选并填写对应路径。
6. 代码生成依赖构建命令：`05-构建发布.md` 必须给出 `test` / `build`（`package` 可选）的命令代码块；也可用方案根目录的 `pipeline.json`（`{"test":"...","build":"...","package":"..."}`）或 `01-需求分析.md` 的 frontmatter 提供。缺少 `build` 会导致该方案开发失败。

### 编写要求

- 方案编号与日期一旦确定不要修改；需求变更时更新对应文件，并在文末追加变更记录。
- 方案内容必须能指导开发：接口写清方法/路径/参数/返回/错误码，数据模型写清表名/字段/索引。
- 涉及权限、安全、数据迁移、兼容性的改动必须单独成节说明。
- 引用其他文档使用仓库内相对路径，禁止写本机绝对路径。

# AGENTS.md

## 默认模板声明（换基础环境必读）

- 本文件是**默认模板**：同事在任何项目 / 换到新的基础环境检查时，**必须保留本默认表述**，并在「环境」节补齐本机特异项（Node 路径/版本、shell、端口、远端等）。
- 环境特异内容只增改「环境」节，不要删除或另起一份 AGENTS.md；本仓库其余规范（启动、i18n、计划执行、提问方式、提交等）保持不变。
- 未确认的基础环境差异，先检查再补充，不要默认假设。

## 环境

- Windows + PowerShell 5.1；**无 bash**；`npm.ps1` 受执行策略拦截 → 一律用 `npm.cmd`。
- Node v24.18.0（`D:\soft\node-v24.18.0-win-x64\node.exe`）；bun 1.3.14 仅作参考（勿用于本项目运行）。
- 本仓库运行时**必须用 Node，不能用 bun**：node-pty 原生插件（已实测 bun 编译成 exe 时 `conpty.node` 无法加载；bun 运行时下 pty 交互流不可用）。
- 本机 dev 数据目录通过 `DEVFLOW_DATA_HOME=D:\root\victoria\env`（已写入用户环境变量）；`ports/33333` 存放通道/邮箱等开发配置，启动 dev 时必须保留该环境变量。
- **opencode 可执行文件**：本机为绿色包 `D:\soft\void-ai-windows-x64-<日期>-opencode\opencode\opencode.exe`（`soft/` 出包时打进包内 `opencode/`）。它**不在用户/系统 PATH**，只有 opencode 会话进程的 PATH 才有。dev 下若启动 `npm run dev` 的终端没有它，用量采集会 `spawn opencode ENOENT`、机器用量显示为空。解析顺序（`server/collaboration/agent-stats.js` 的 `resolveAgentBin`）：`DEVFLOW_OPENCODE` 环境变量 → PATH → 应用根下 `opencode/`、`env/`；命中后 `ensureAgentOnPath` 把其目录插到 PATH 最前（终端与采集共用）。所以要 dev 下能看到本机用量：用带 opencode 的终端起 dev，或设 `DEVFLOW_OPENCODE=<opencode 可执行文件路径>`（`scripts/dev.js` 启动时会探测并提示）。
- **界面测试/验证用 agent-browser（必须 headed 模式，浏览器窗口可见）**：本机全局装有 `agent-browser`（v0.31.1，PowerShell 用 `agent-browser.cmd`）；做页面/UI 测试与验证时 **`open` 必须显式加 `--headed`**（headed 模式浏览器窗口可见，用户能看到；**不加 `--headed` 是无头模式、页面看不到，等于没按要求验证，必须关闭后重新用 `--headed` 打开**）。**禁止在工具里直接调用 `agent-browser.cmd`（Chrome 子进程会继承 stdout 句柄导致工具一直卡住）**，一律走包装脚本 `node scripts/ab.js <session> <command> [args...]`（WMI 脱离进程执行、输出落文件、强制最多等待 20s 后返回）。例如：`node scripts/ab.js nv open "http://localhost:5173/#tools/navicat" --headed`、`node scripts/ab.js nv open "http://127.0.0.1:34444" --headed`。常用：`snapshot -i -c`（取交互元素 refs）、`click '@eX'`（PowerShell 里 ref 必须加单引号，避免 `@` 被当数组语法）、`fill`/`wait`/`screenshot <路径>`/`reload`。dev 前端为 `http://localhost:5173`（代理后端 33333），`22222` 是旧绿色包不会自动更新。若页面被设置弹窗等遮罩盖住导致点不到元素，先关闭遮罩（如点「确定」或按 Escape）。
  - **防卡住/最多等待 20 秒**：每次调用都必须通过 `node scripts/ab.js`（内部设 `AGENT_BROWSER_DEFAULT_TIMEOUT=20000`），工具调用 timeout 也不得超过 20000ms，等待一律用显式 `wait <sel|ms>` 且不得超过 20000ms；同一 session 禁止并发命令，启动命令返回后再 `snapshot`/`get`/`eval`。
  - 用完必须 `node scripts/ab.js <session> close` 关闭；若超时或卡住，直接 `close --all` / 结束残留 daemon/chrome 进程后换新 `--session` 重试，不要在坏连接的 session 上反复重试。
- Git 远端：Gitee `origin`（`https://gitee.com/wglj/devflow.git`）。默认分支 `master`。
- **所有敏感信息（令牌、口令/密码、密钥、私钥、任何带凭据的 URL 等）一律只放 `env/` 目录**（如 `env/gitee-release.ini`、`env/github.ini`、`env/git-credentials`）；`env/` 已在 `.gitignore`，**禁止 `git add`/提交**。
- **流水线自动发 PR/MR 的 Gitee 令牌**：`server/pipeline/us-merge.js` 按 `DEVFLOW_ENV_DIR/env/gitee-release.ini` → 进程 cwd → 服务包根 `env/gitee-release.ini` 的顺序查找；绿色包需手动把 `env/gitee-release.ini` 放到包根 `env/`（不随包发布）。Gitee API v5 不接受账号密码，只有 git 凭据口令时会报 `gitee-token-invalid`。
- **代码、脚本、配置模板、README、以及 `docs/` 下的设计/计划文档中，一律禁止出现任何明文敏感信息**；需要引用时只用占位符（如 `https://<user>:<token>@gitee.com/...`），真实值从 `env/` 读取。提交前用 `git grep -n -I -E "https?://[^/]+:[^/]+@|ghp_|github_pat_|glpat_|-----BEGIN [A-Z ]*PRIVATE KEY-----"` 自查。
- **代码中一律禁止写死绝对路径**（如 `D:\...`、`C:/...`、`/Users/...`）或本机用户名/主机名；路径只能来自运行时推导（`__dirname`、`process.cwd()`、数据目录、配置项/环境变量）或写成占位符（如 `<数据目录>/void.db`）。本「环境」节记录本机特异路径属例外。
- **代码仓位置记录在 `env/code.ini` 的 `code_dir`**（本机特异项，`env/` 不入库）。首次环境检查或换基础环境时**必须先询问用户「代码仓是不是当前目录」**：回答是 → 在 `env/code.ini` 写入 `code_dir=<当前目录>`；回答否 → 按用户给出的实际路径写入。该绝对路径只允许出现在 `env/` 配置里，代码/文档中一律用占位符。

### 敏感信息（强制）

- **敏感信息只能放在 `env/`**：令牌、口令/密码、密钥、私钥、带凭据的 URL、连接串中的密码等，**任何其他位置都不得出现真实值**，包括代码、脚本、配置模板、文档、测试、日志、提交信息、Release 说明；需要引用时只用占位符（如 `https://<user>:<token>@gitee.com/...`），真实值从 `env/` 读取。
- **每次代码写完后、提交前必须做敏感信息扫描**（未通过不得提交/推送）：
  ```powershell
  git grep -n -I -E "https?://[^/]+:[^/]+@|ghp_|github_pat_|glpat_|-----BEGIN [A-Z ]*PRIVATE KEY-----"
  git grep -n -I -i -E "passwd|password|passphrase|secret|api[_-]?key|token"
  git ls-files env
  ```
  第二条命中需人工确认非真实值；`git ls-files env` 必须为空。
- 若清理结果为空但历史里曾出现过真实凭据：**必须轮换该凭据**，并按需重写 git 历史；强推（`--force`）前必须获得确认。
- 提交/推送前仍要执行 `docs/learn/git仓库提交检查和提交事项.md` 的完整清单。

## 服务启动规范（严格遵守，违规即返工）

- **所有常驻进程必须异步（非阻塞）启动**，严禁前台阻塞式命令。
- **单次命令/等待最多 20 秒（强制）**：任何工具调用的 timeout 不得超过 20000ms，命令里的 `Start-Sleep` / `sleep` / `wait` 等等待也不得超过 20 秒；需要等待更久（服务启动、任务运行）一律用「短等待（≤20s）+ 多次轮询」的方式，禁止一次阻塞超过 20 秒（包括 `Start-Sleep -Seconds 50` 这类长等待）。
- **启动开发环境（`npm.cmd run dev` / `dev:server` / `dev:web`）严禁同步/阻塞方式**：禁止直接前台运行并等待、禁止 `-Wait`、禁止在启动命令里 `Start-Sleep` 等待启动完成；也必须避免只靠 `Start-Process` 从工具调用拉起——opencode 工具会等待其子进程/句柄结束，表现为命令卡住超时。
- **固定启动方式（已验证不会卡住）**：只用 `node scripts/dev-bg.js` 启动，命令立即返回；重启用 `node scripts/dev-bg.js --restart`；查询端口状态另起 `node scripts/dev-bg.js --status` 轮询。禁止用 `Start-Process` 直接拉起、禁止前台等待、禁止在启动命令里 `Start-Sleep` 等待启动完成。**启动/重启/等待就绪的任意单次命令也不得超过 20 秒**：启动命令必须立即返回，未就绪就每 ≤20s 短轮询一次状态（`--status`/HTTP 探测/日志尾部），禁止一次阻塞等待 30 秒以上。
- 实现原理：Windows 下 `dev-bg.js` 通过 WMI `Win32_Process.Create` 启动独立 `cmd`（经 `logs/dev-bg-launch.cmd` 显式写入 `DEVFLOW_DATA_HOME`/`DEVFLOW_PORT` 等环境变量，因为 WMI 不继承调用方环境），完全脱离当前工具调用/进程树；非 Windows 回落 `spawn(..., { detached: true, stdio: 'ignore', windowsHide: true }).unref()`。日志仍由 `scripts/dev.js` 写入 `logs/`（`dev-server.log` / `dev-web.log`），不要依赖父进程重定向句柄。
- 另：`demo_plugins/` 不在 dev 后端 `--watch` 路径里，改通道插件后需 `node scripts/dev-bg.js --restart` 重启生效。
- 通用异步启动：同理必须完全脱离（WMI 或 `detached:true` + `stdio:'ignore'` + `unref()`），启动后另起查询，不能等待子进程退出。
- 开发：两个终端分别 `npm.cmd run dev:server`（= `set DEVFLOW_PORT=33333&& node --watch server/index.js`，dev 固定端口 **33333**，与 release 的 22222 区分；改后端自动重启）与 `npm.cmd run dev:web`（Vite :5173，代理 `/api`、`/ws` 到 33333）。访问 http://localhost:5173。dev 与绿色包各用各的数据目录（`ports/33333` 与 `ports/22222`），互不干扰。也可一条命令 `npm.cmd run dev`（= `node scripts/dev.js`）同时起两者，Ctrl-C 一并结束。
- **dev 日志一律写 `logs\`**（`npm run dev` 固定写 `logs\dev-server.log` / `logs\dev-web.log`；手工重定向也必须指到 `logs\`）；**严禁把日志丢在仓库根目录**（`logs/` 已在 `.gitignore`）。
- 生产/绿色包：`node server/index.js`（静态托管 `web/dist`，端口取 `data/port.txt`，默认 22222，访问 http://127.0.0.1:22222）。
- 绿色包默认隐藏服务后台；设置面板「启动 → 启动后隐藏服务后台」可取消隐藏，下次启动/重启由 `launch.ps1` 以可见控制台直接运行 `runtime\node.exe`。偏好存 `<数据目录>/ports/<端口>/startup-prefs.json`（默认 `hide=true`）。
- 改 `projects.json` 后需重启后端才生效（dev:server 的 `--watch` 不监听 json）。

## 已验证教训（勿再犯）

- **PowerShell 5.1 不解析 `"\u001b"`**（是 6 字符字面量）；构造 ESC 必须 `[char]27`（如 `buildMarkerCmd` 的 win 分支）。
- **PowerShell 5.1 读无 BOM 的 UTF-8 `.ps1` 会按 ANSI 解码** → 含中文即语法错误；生成 `.ps1`（如 `scripts/launcher.js` 的 `launch.ps1`）**必须写 BOM**（`"\uFEFF" + text`），单测写临时 `.ps1` 同理。
- **Node 24 `node --test` 不接受目录参数**：用 glob `node --test "server/test/*.test.js"`（见根 `package.json` test:server）。
- **npm 新版 `allow-scripts` 默认拦截原生安装脚本**：新克隆后必须先 `npm.cmd approve-scripts node-pty esbuild`，否则 node-pty/esbuild 无产物（node-pty 冒烟见下）。
- **node-pty 原生可用性验证**：`node -e` spawn powershell 后 `echo df-pty-ok` 能收到即 OK。ConPTY 对 OSC 完成标记**透传已实测通过**（`[char]27` 构造 `ESC]777;dfdone;...BEL` 会原样回流）→ workflow auto 步在 Windows 可用。
- **`import.meta.url` 在单文件打包/内嵌环境是虚拟路径**（如 bun exe 内 `B:/~BUN/root/...`）→ 依赖 `__dirname` 的配置/静态路径会坏；不要把服务做成无磁盘资源的单文件 exe。
- **会话列表排序**：`createdAt` 同毫秒会并列，必须带单调 `seq` 二级排序。
- **数据库只有一个文件**：`<数据目录>/void.db`，十张表 `usage`/`seed`/`member`/`member_command`/`message`/`task`/`task_cursor`/`navicat_profile`/`navicat_folder`/`navicat_history` + 调度队列 `t_sched_job`/`t_work_status`/`t_sched_config`/`t_sched_prompt`（Navicat 连接档案/文件夹/查询历史存 `navicat_*` 表，旧 `tools/navicat/profiles.json`、`history.json` 首次启动自动迁移）；`usage` 一表两粒度——`agent='*'` 是该机器当天合计（原独立的 `peer_daily` 表已合并进来，30 天只是趋势图的**读取窗口**，不再删数据），其余为 agent 明细。`task` 是成员侧「分发任务」的本机任务表（群主发布后按 `kind='skills'|'workflow'` 各一条，唯一键 `(group_id,kind,hash)`），`task_cursor` 记录各群已扫到的消息位置。调度队列也可用 MySQL（配置在 `scheduler/queue.json`，密码加密落盘）；未配置时回落到同一 `void.db` 的 SQLite 表。`GET /api/usage` 不带 agent 时自动排除合计行。改名/改结构（`usage.db`→`void.db`、老 camelCase `usage`→snake_case、`peer_daily`→合计行）都在 `createUsageStore` 里一次性幂等迁移，勿再新增 `.db` 文件。
- **xterm v5**：`term.onData(cb)` 返回 IDisposable（`offData` 已不存在）；卸载用 `dispose()`。
- **绿色包「重启后端」的助手必须跑在独立控制台**：`spawnRestart` 的助手若带 `windowsHide:true`（=CREATE_NO_WINDOW），它仍挂在服务的控制台上，服务一退/控制台一关助手即被杀 → 旧实例退了、新实例起不来（实测复现过）。必须走 `cmd /c start "" /min powershell -WindowStyle Hidden ...` 让助手拥有自己的新控制台。
- **Master 远程访问与用量上报（统一 JWT）**：入口在「代理 → Master 模式」页签（与 LLM 中转站平级），远程访问开关默认关闭（`<数据目录>/collab/remote.json`），开启为限时授权（默认 30 分钟、最长 4 小时，到期自动关闭）；开启后才允许远程页面/子主机用统一授权 JWT 访问与连接（本机 127.0.0.1 不受限制）。JWT 统一来自「用户授权」（`/api/auth/*`，一个 token 同时用于 AI 工具网站、LLM 中转站、Master 远程访问与子主机连接）；远程页面访问时必须在登录页手动输入有效 JWT Token（`?access=` 不自动登录；用户授权页可复制邀请链接），子主机在 Master 模式页粘贴邀请链接入群，群主从 JWT `sub` 读取并显示工号。自动采集每 4 小时一次（0/4/8/12/16/20 点各一个窗口；其他时间不主动调用 `stats`，手动「立即上报」与图片识别除外），`POST /api/usage/report` 等 peer 端点带 JWT（`X-DF-Token` 或 `Authorization: Bearer`）；旧的 invite/轮换密码/`remote-users` 已移除。旧的「群内 Ed25519 签名信封上报」已删除（`/api/collab/stats`、`CollabPeer.STATS`、`store.heartbeats` 都不复存在）。
- **`ws.data` 只在服务端**：客户端拿不到；验证用服务端 Conn（`gateway.conns`）。
- WS 消息 type 一律引用 `shared` 的 `C2S`/`S2C` 常量，禁止在 server/web 里写死字符串。
- **绿色包必须带齐 `server/package.json` 的全部运行时依赖**：`server/http-api.js` 顶层 `import { transformSync } from 'esbuild'`，而打包脚本曾只拷 `node-pty`/`ws`/`@devflow/shared` → 包一启动就 `ERR_MODULE_NOT_FOUND: Cannot find package 'esbuild'` 退出（22222 根本起不来，v20260914 起就带着这个缺陷，开发环境因为有根 `node_modules` 才没暴露）。现在两个打包脚本都按 `createRequire('server/package.json')` 的**真实解析结果**拷依赖（npm workspaces 会把它提升到根或嵌套在 `server/node_modules`，位置不固定），且 platform 二进制包 `@esbuild/<platform>-<arch>` 必须与 esbuild 同版本一起带；打包末尾还会做「以包内 `server/` 视角 import 全部 dependencies + 真跑一次 `transformSync`」自检，之后新增运行时依赖只要写进 `server/package.json`，自检会覆盖。

## 打包顺序（先构建前端，再打绿色包）

- **默认「几个版本一起打」**：`node scripts/build-all.js`（等价 `npm.cmd run build:portable:all`，支持 `--no-zip`、`--force-web`）。它会先检查 `web/dist` 是否最新（比 `web/src`、`shared`、`markdown-viewer/src`、相关配置/package 文件新），已最新则跳过 `build:web`，否则先跑 `build:web`，再按平台出全套——Windows 出「内置 opencode 包 + 标准包」，macOS 一次出 arm64 + x64；只有明确只要某个变体时才用下面的分项脚本。`--force-web` 可强制重跑前端构建。
- Windows 下 build-all 先组装标准包（`build.js --no-zip`），随即后台压标准包，同时用 `build-opencode.js --base <标准包目录> --no-zip` 组装内置 opencode 包，组装完再压它；两个 zip 由 `scripts/zip-dir.js` 并行执行。缺 `soft/opencode-windows-x64.zip` 时只告警跳过 opencode 变体，标准包照出。
- macOS 的 `build-mac.js` 默认把 arm64 / x64 两个包放到两个子进程并行构建（`--arch` 为内部单架构入口）；两者写不同产物目录、各自准备架构相关的 Node/esbuild。
- 单独打绿色包前必须先 `npm.cmd run build:web`（产物 `web/dist`）。
- `build:mdv` 走 `scripts/build-mdv.js`：按 `markdown-viewer/src` 与构建配置的 mtime 跳过未变化的重建；默认不生成 `.d.ts`（`npm.cmd run typecheck` 会带 `--dts` 生成）。`DEVFLOW_FORCE_BUILD_MDV=1` 强制重建。
- zip 默认用 .NET `CompressionLevel::Fastest`（可用 `DEVFLOW_ZIP_LEVEL=Optimal|NoCompression` 覆盖）；`--no-zip` 仍可只出目录。
- Windows / macOS **各用各的脚本，互不交叉**：node-pty 原生模块与 Node 运行时都按平台/架构绑定，禁止交叉组装。

### Windows

- 一键打包：`node scripts/build.js`（等价 `npm.cmd run build:portable`），产物 `dist-portable/void-ai-windows-<arch>-<version>/`（目录）+ `void-ai-windows-<arch>-<version>.zip`（`<arch>` 由 `process.arch` 定，x64/arm64；`<version>` 为打包当天 `vYYYYMMDD_HHmmss`，精确到秒）。产物根写入 `version.txt`，服务端启动日志与 `/api/version` 均读取该冻结版本。
- 内置 opencode 的包（独立一套，仅 Windows x64）：`node scripts/build-opencode.js`（等价 `npm.cmd run build:portable:opencode`）。它先跑 `build.js --no-zip`（或 `--base <标准包目录>` 直接复用已打好的标准包，不再重复组装），再把 `soft/opencode-windows-x64.zip` 的 `opencode.exe` 打进 `opencode/`，重写 `launch.ps1` 把包内目录插到 `PATH` 最前（web 终端/调度器/用量统计/远程执行都命中包内版本），产物 `void-ai-windows-x64-<version>-opencode/` + 同名 `.zip`。缺该 zip 会直接报错退出；直启 `runtime\node.exe server\index.js` 不注入 PATH。
- 绿色包原理：`env/node.exe` 自带运行时 + 拷贝已编译的 node-pty 原生 `.node` → 目标机免装 Node、免编译。**Node 与 node-pty ABI 必须同大版本**；`env/node.exe` 缺失时 build.js 会自动复制当前 node 过去。

### macOS

- **必须在 macOS 上执行**：`npm install` + `npm run build:web` 后跑 `node scripts/build-mac.js`（等价 `npm run build:portable:mac`）。
- **分架构出包**，一次产出两个：`dist-portable/void-ai-macos-arm64-<version>/` 与 `void-ai-macos-x64-<version>/`（各含同名 `.zip`）；`--no-zip` 只出目录。产物命名对齐 opencode release 风格 `<name>-<os>-<arch>-<version>`，`<version>` 为打包当天 `vYYYYMMDD_HHmmss`，精确到秒，各目录根写入 `version.txt`。
- 本机架构的 Node 取 `process.execPath`（缓存到 `env/node`），另一架构从 nodejs.org 下同版本官方 tarball（同样缓存进 `env/`，需联网一次）；node-pty 的 `prebuilds/darwin-<arch>/` 随 npm 包自带，无需在 Mac 上编译。
- 启动器为 `start.command`（双击；探测端口：已在运行只开浏览器，否则前台起服务，关窗即停）；用 `ditto` 压包以保留 `spawn-helper`、`runtime/node` 等的可执行位。
- 已知 Mac 限制：端口冲突弹窗不可用；`native-dialog`（文件/文件夹选择）在非 Windows 返回 `unsupported`；首次运行可能被 Gatekeeper 拦（右键→打开，或 `xattr -dr com.apple.quarantine <目录>`）。

- `env/`、`dist-portable/`、`node_modules/`、`dist/` 均不入库（.gitignore）。

## 目录速览

- `shared/` — WS 协议常量/类型（唯一事实源）；`server/` — Node ESM 后端（ws + node-pty，测试在 `server/test/`，`node --test`）；`web/` — Vue3+Vite+TS+xterm（vitest + vue-tsc）。
- `markdown-viewer/` — Markdown 渲染独立包（Vue 3 组件库）：`src/core/` 为框架无关内核（解析、Mermaid/ECharts、表格提取、流程图、PPT、词条），`src/vue/` 为 ElTable/主题/词条适配，`src/standalone.ts` 供静态页自举。`shared/markdown*` 仅保留兼容 re-export，新代码直接引用本包。
- Postman 小工具：`server/postman-history.js`（curl 记录/目录树，存 `<端口数据目录>/tools/postman/`）；前端 `web/src/tools/postman/`（`usePostmanHistory.ts` 数据层 + `usePostmanWorkbench.ts` 模块级共享状态 + `postmanTreeSource.ts` 树适配器 + `PostmanSidebarBar.vue` 批量执行条 + `PostmanTool.vue` 右侧面板）。已迁到统一壳子（见下条）。
- 小工具统一壳子（进行中）：小工具不再弹窗，而是作为主页面（explorer）的「工具页签」（`web/src/useCenter.ts` 的 `kind:'tool'`、id `t:<tool>`）——左侧 `aside` 显示该工具固定目录树、中央显示内容；入口为市场页/欢迎页磁贴 + 活动栏图标（`web/src/uiIntents.ts` 的 `pendingToolTab` → `App.vue` 切 rail + `center.openTool`）。
  - 统一树：`web/src/components/TreeView.vue`（唯一树组件，取代原 `FileTree`/`TreeNode`/`ItemTree`），数据源契约 `web/src/tree/treeSource.ts`，可见行纯函数 `treeRows.ts`，文件图标 `fileIcon.ts`；适配器 `projectTreeSource.ts`（项目文件）、`toolFileTreeSource.ts`（工具文件）。主页面「目录」页签已迁移（`HistoryList.vue` → `TreeView` + `projectTreeSource`）。
  - 文档查看器：`web/src/components/DocViewer.vue`（从原 `FilePreview` 抽出，注入 `DocSource`：读/写/树/详情/哈希/定位/运行等能力可选，缺省即隐藏对应 UI）；`FilePreview.vue` 退化为项目适配层；`web/src/tools/doc/`（`docSource.ts` 契约 + `toolDocSource.ts` 工具来源 + `ToolDocPane.vue` 主区内容）。
  - 工具工作台共享状态：`web/src/tools/useToolWorkbench.ts`（按 tool 共享 `files/activeId/treeSource/docSource`，供 `ToolSidebar.vue` 与主区内容共用）。
  - 已迁移：notepad / yaml / translate / markdown / postman / navicat / base64。postman/navicat 各配一份模块级共享状态（`usePostmanWorkbench.ts` / `useNavicatWorkbench.ts`）与树适配器（`postmanTreeSource.ts` / `navicatTreeSource.ts`）；markdown 为文档型工具（与 notepad 一致，新建文件默认 `.md`，经 `DEFAULT_EXT` 注入）；base64 为独立工具（无文件树，`ToolSidebar` 空侧栏 + `tools/base64/Base64Tool.vue` 上下两栏编解码）；左侧树上方小工具栏：postman「▶ 批量执行」（跑当前目录含子目录的全部用例，未选目录=全部）、navicat「＋新建连接」；搜索复用首页 `FileSearchPanel`（`TreeSource.search`/`openHit`，名字+内容，客户端实现）。`MiniTools.vue` 现仅剩磁贴（点击统一 `requestToolTab`）。Postman 批量执行经 `usePostmanWorkbench.runFolder`/`batchRun` 逐条跑并更新左树状态点。
  - 文件层：`server/notepad-store.js`（通用纯文本文件树 + 防路径穿越）；yaml/translate 各用独立目录，**notepad / markdown / js 共用 `<端口数据目录>/tools/notepad/`**（旧 `tools/markdown/`、`tools/js/` 不再读取），统一路由 `/api/files/<tool>/*`（`/api/notepad/*` 为 notepad 兼容别名），接线在 `server/http-api.js`/`server/index.js`。数据层 `web/src/tools/files/useToolFiles.ts`。新建文件未命名时用「当前日期+时间」自动命名（如 `20260920-153012.txt`）；notepad/markdown/js 工具首次打开会自动新建 `.txt`/`.md`/`.js` 并直接打开；编辑器自动保存 + Ctrl+S；`DocViewer` 提供排序/去重/「压缩」（`/api/format`，js/mjs/cjs/jsx/json）/「格式化」（Prettier）/Base64。
- 记事本的两块可复用能力已抽成共享模块，`DocViewer.vue`（原 `FilePreview`/`NotepadTool`）等共用：`web/src/base64.ts`（`encodeB64`/`decodeB64` 纯函数）+ `web/src/components/Base64Panel.vue`（编码/解码两栏面板，props `getText`，暴露 `refresh`/`reset`）；`web/src/formatText.ts`（`PARSER_BY_EXT`/`canFormatExt`/`formatText`，懒加载 Prettier 插件）。剪贴板统一走 `web/src/clipboard.ts` 的 `copyText`。
- Markdown 增强：`web/src/markdown-enhance/`（`enhanceMarkdown` 在 v-html 后把简单表格换成 `el-table`、把 Mermaid `xychart-beta`/`pie` 换成 ECharts，其余 Mermaid 仍走 `renderMermaid`；`useMarkdownEnhance` 供各 Markdown 展示位置接入）。
- 协作模块只保留群成员、群聊与用量上报：技能/工作流分发、同步种子、资产导入导出、分发任务均已移除；机器用量统计并入「代码统计」页的「用量统计」页签。
- Nginx 反代（内置反向代理）：所有代理公共代码统一放在 `server/proxy/`；Nginx/静态网站/LLM 中转与 JS代理共用 `server/proxy/access-log.js` 把访问 URL、用户 id、状态码、请求/响应长度、耗时等按 JSON Lines 写入 `<端口数据目录>/logs/proxy-access.log`。`server/proxy/proxy-store.js`（规则 `<端口数据目录>/proxy/rules.json`）+ `server/proxy/proxy-capture.js`（抓包 `<端口数据目录>/proxy/captures/<ruleId>/`）+ `server/proxy/proxy-engine.js`（HTTP/WS/SSE 转发引擎，路径规则接入主 server 分发与 `upgrade`）+ `server/proxy/proxy-mount.js`（`/api/nginx/*`）；LLM 中转站：`server/proxy/llm-proxy.js`、`server/proxy/llm-mount.js`、`server/proxy/relay-plugins.js`、`server/proxy/llm-cache.js`、`server/proxy/llm-keypool.js`、`server/proxy/js-proxy.js`；「模型配置（本机）」支持添加一个「JS代理」供应商（仅填 id/名称，不填 baseURL/key，共享 `demo_plugins/llm_proxy/default.mjs`，`ctx.providerId` 为供应商 id，可与普通 LLM 中转供应商共存；全部模型由 JS 导出的 `models(providerId)` 按类型分组返回（如 `{ chat: [...], embedding: [...] }`），网页按类型展示在 `endpoints`（类型/方法/路径/模型）表中，请求由 `proxy(ctx)` 用 `ctx.forward(...)` 流式转发上游）；前端 `web/src/tools/nginx/`（`NginxTool.vue` 自包含左规则列表 + 右表单/访问日志/抓包，空侧栏）。代理页有三个页签：静态网站（`StaticSitesView.vue` + `StaticSiteCard.vue`，管理 `staticDir` 规则：选目录即设为访问根路径，可选网站前缀（如 `index/`、`compute/`，访问根路径自动跳转）、SPA 回退与左侧文件树（图标复用 `shared/file-icon`）；`.md` 用 `shared/markdown` 渲染成与文件预览一致的 HTML（Mermaid 分组/渲染与 xychart/pie 的 ECharts 增强统一走 `shared/markdown-client` + `shared/markdown-charts`，Web 与静态页同一套；静态页直接加载 `@devflow/markdown-viewer` 的 standalone 产物 `/_mdv/index.js` + `/_mdv/style.css`，由 `server/markdown-viewer-assets.js` 直出），`.csv` 用 `shared/csv` 渲染成表格页）、反向代理（`NginxTool.vue`，只列非静态规则）、LLM 中转站。两种接入：独立监听端口 / 挂 devflow 路径；上游 https 默认不校验证书；抓包默认关、手动开、落盘、不设条数上限。规则可设置 `staticDir` 直接托管本地目录（目录优先 index.html，否则文件列表；支持 Range/HEAD），设置后不再请求上游。
- 报表导出到静态网站（方案统计 / Token 统计）：后端 `server/report-mount.js`（`POST /api/report/static`，按 `siteId` 取静态网站规则写入其 `staticDir`，文件名仅 `[A-Za-z0-9._-]` 且必须 `.md`，仅本机可调用）；前端 `web/src/report/`（`mdReport.ts` 表格转义、`docStatReport.ts` / `tokenReport.ts` 生成 Markdown、`staticSiteUrl.ts` 算访问链接、`ReportExportDialog.vue` 选静态网站并写入）；入口为代码统计→方案统计、Token 统计页签的「导出报表」按钮。
- 提示词收藏（prompts）：`web/src/prompts/`（`promptCollect.ts` 纯函数追加/去重、`usePromptCollect.ts` 模块级共享状态、`PromptCollectAddon.vue` 可复用「+」控件）；左侧历史「消息」行与终端阶段提示 chips 的「＋」都走它，点选即追加进目标工作流的提示词并保存（`GET /api/workflows-xml?sessionId=…` 读合并列表 → 去重 → `POST /api/workflows-prompt-add` / `workflows-prompt-update` 只提交单条；服务端按「项目本地 `.void/workflows` 优先、同名回落到默认工作流目录」定位，直接落成工作流目录下的 `.md` 提示词文件，不再全量重写所有工作流）。无工作流时点「＋」自动建「我的工作流 / 常用提示词」并写入（`collectToMyWorkflow`）；工作流编辑器（`WorkflowEditor.vue`）现为「左侧导航列出所有工作流名 + 右侧编辑选中工作流」布局，`WorkflowFormTab.vue` 支持 `active-id` 单选渲染。
- 工作流存储（2 级）：`<数据目录>/workflows/<100_工作流>/<200_提示词.md>`；文件夹名（含数字前缀）就是工作流 id，同一层按数字前缀升序，每个提示词一个 Markdown 文件。旧的多级目录（工作流/小组/阶段/*.md）会在启动时自动压平成 2 级（各级数字前缀拼到文件名，如 `100_组/200_阶段/300_提示.md` → `100_200_300_提示.md`）。默认工作流种子在 `config/workflows/`（随绿色包发布），启动时按工作流名补齐到数据目录：同名工作流只解压一次（不覆盖、不重复），没有的新工作流才复制；**不再用 XML/JSON 描述工作流**。
- 数据按端口隔离在 `%USERPROFILE%\.local\share\void\ports\<端口>\`；宿主端口文件在仓库根/绿色包根的 `data/port.txt`。
- 测试：`npm.cmd test`（server + web）；类型：`npm.cmd run typecheck`；代码行统计：`npm.cmd run count:code`（去注释/空行/纯括号/无英文行，输出每文件实际代码行）。

## 文档仓

`docs/` 存放团队与项目文档，现有结构：

- `docs/learn/`：流程与操作规范（提交/发布/环境等），相关规范的唯一事实源。
- `docs/knowledge/`：模块知识，按模块平铺，文件名「模块名.md」。
- `docs/memory/`：经验教训，平铺，文件名「YYYY-MM-DD-主题.md」。
- `docs/version/`：版本文档，采用「特性 → 方案」两级目录：`<特性编号-特性名>/<US编号-日期-名称>/`（特性编号 `F`+4 位数字，方案 `US`+6 位数字-`YYYYMMDD`-名称，如 `F0003-工作流编辑器/US000003-20261126-编辑工作流展示工作流路径/`）。每个方案文件夹固定两个基础文件：`方案设计.md`（需求背景/范围、总体设计、任务拆分、构建发布、变更历史）与 `验收清单.md`；涉及接口/数据库/安全/UI 时按需加 `api.yaml`（接口设计，OpenAPI 3）/`db.sql`（DDL/迁移）/`安全设计.md`/`UI设计.md`，不涉及不建，`方案设计.md` 只做引用；特性→方案映射登记在 `docs/version/features.md`。流水线按此自动识别（见 `server/pipeline/us-detect.js`）。
- `docs/superpowers/`：计划与设计草稿（specs/plans）。

**初始化/新增文档强制**：写方案走 `doc_write_plan` skill（`.opencode/skills/doc_write_plan/SKILL.md`）——登记特性编号 → 建 US 目录 → 写 `方案设计.md` + `验收清单.md`（按需分层）→ 自查，详见该 skill。硬性底线不变：必须先到 `docs/version/features.md` 登记/复用特性编号；方案正文只落在对应 `<特性编号-特性名>/<US...>/`，不得散落到代码仓、仓库根或 `docs/superpowers/`；`验收清单.md` 必须与方案需求/设计一一对应（`方案设计.md` 用「验收对应」表或同等方式标明映射），缺对应或验收不可验证视为方案未完成。

每个知识/经验/版本目录保留 `README.md`（用途与命名规范）与 `.gitkeep` 占位；新增或调整目录时同步更新本节。

### 方案（US）目录名的 TraceId / Timer 标记

方案的**目录名**会自动成为流水线任务标题（`代码生成 · <目录名>`，见 `server/pipeline/us-dev.js`）。调度器从标题里的 `【...】` 标记解析两个字段（`server/scheduler/trace-id.js` 的 `parseTitleMarkers`，最终落到任务的 `traceId` / `timerAt`）：

- `【TraceId：<标识>】` → 任务 `traceId`。同 `traceId` 会复用/续接上次成功的会话（`previousSessionForTrace`），并用于 trace 维度的串行/统计。**建议显式写**：不写时取标题里第一个 `【...】` 的内容（例如只写 Timer 时，`Timer：...` 会被当成 traceId，属旧兼容行为）。
- `【Timer：YYYYMMDDHHmmss】` → 任务 `timerAt`（**本地时间**，严格 14 位全数字，精确到秒）。未来时间会以 `createTime=timerAt` **延迟入队**，到点才被消费执行，执行后清除标记（`server/scheduler/engine.js`），用于「方案定时/延迟执行」。

写法示例（目录名）：

```
docs/version/F0010-活动栏图标调整/US000012-20261128-名称【TraceId：US000012】【Timer：20261128203800】/
```

约束与注意：

- **Windows 文件名不允许半角冒号 `:`**，标记里必须用**全角冒号 `：`**；`parseTitleMarkers` 的正则 `[:：]` 两种都认，但半角 `:` 会让目录建不出来（实测 `Rename-Item` 报错）。Linux/macOS 可用半角。
- US 目录名仍须以 `US`+6 位数字-`YYYYMMDD` 开头（`server/pipeline/us-detect.js` 的 `US_RE`），标记追加在名称末尾即可，不影响识别。
- 流水线自动建任务（`runAiViaTask`）已支持：`uniqueKey` 取**方案目录绝对地址**（`path.resolve` 归一化），同一方案已有排队/运行/待审作业时复用、不重复入队；任务解析出的 `timerAt`（未来时间）作为 `notBefore` 延迟入队，并在入队后清掉任务上的 `timerAt`，避免调度引擎再排一次造成重复执行。**代码生成流水线默认 `autoMerge=true`（`autoDev` 开启后生效）**：US 测试/构建通过后自动合并到目标分支；需要人工审核时在页面关闭「自动合并」，此时只发起 PR/MR。

## 目录组织（强制）

- **一个独立功能放一个独立文件夹，不要把不相关的代码平铺到同一个目录下**：新功能优先新建自己的模块文件/子目录（必要时含各自的测试文件），按职责聚合，而不是往现有大文件或根目录里堆。
- 参照现有做法：`server/` 顶层只放与应用装配/HTTP 面相关的少量文件，功能模块各自成文件（如 `usage-store.js`、`usage-peers.js`、`usage-report.js`、`usage-mount.js`、`task-store.js`、`seed-store.js`、`collab-db.js`）；协作子系统的多个文件集中在 `server/collaboration/`；前端同理由 `web/src/collaboration/`、`web/src/components/` 分域存放。
- 定时任务类型只有 `shell`（普通命令）和 `ai`（AI 命令）；**两者最终都执行 AI 命令**：`shell` 先运行命令，把 stdout 作为 prompt 再调用 AI；脚本/工作流类型已彻底删除（启动时自动清理旧任务及其队列作业）。报告：`server/scheduler/report.js`（运行上下文 `run.json`、兜底报告）+ `web/src/scheduler/SchedulerReportView.vue`；每次运行落在 `scheduler/tasks/<taskId>/<runId>/`，通过 `DEVFLOW_RUN_CONTEXT` 注入上下文。报告唯一 ID 取任务的 `uniqueKey`：未设置时报告只留在临时运行目录；设置后复制到 `scheduler/reports/<uniqueKey>/report.md`（同目录 `meta.json`），供后续 RAG 使用。
- 调度作业队列：后端 `server/scheduler/queue/`（`partition`/`config`/`schema`/`driver-sqlite`/`driver-mysql`/`repository`/`service`/`workers`/`consumer`/`index`）+ `server/scheduler/jobs-mount.js`；前端 `web/src/jobs/`（`useJobs.ts`/`format.ts`/`JobsView.vue`），作为「定时任务」页内的「任务队列」页签，不再单独占活动栏 rail。定时器只入队，worker 按 partition 领取执行；状态码 `0排队 1成功 2失败 3调度中 4待审`；不再读写 `runs.json`，作业与报告正文都在队列表。AI 进程通过环境变量 `DEVFLOW_JOB_ID`/`DEVFLOW_JOB_TOKEN`/`DEVFLOW_JOB_CALLBACK` 调用 `POST /api/scheduler/jobs/<jobId>/callback` 自动回写状态与结果（请求头 `X-DF-Job-Token` 或 body.token），回调成功后 consumer 不再覆盖最终状态。AI 提示词版本存 `t_sched_prompt`（`id`/`taskId`/`prompt`/`hash`/`createIP`/`employeeId`/`createdAt`），创建或内容变化时追加一条，`GET /api/scheduler/tasks/<id>/prompts?hash=<sha256>` 取历史并按 hash 选中。编辑 AI 任务时可按提示词 ID/Hash 加载历史原文；深链 `?editTask=<id>&prompt=<base64原文>&promptId=<id>&promptHash=<sha256>` 可直接打开编辑，三个提示词参数只取一个，优先级 原文 > 提示词 ID > Hash。新建 AI 任务 URL 支持 `?aiPrompt=<base64>&run=1&hideInput=1`：`run=1` 立即执行，`hideInput=1` 隐藏聊天页左侧输入区。**skill 往任务队列加任务**：`POST /api/scheduler/agent/tasks`（`server/scheduler/agent-tasks.js`，仅本机 + 请求头 `X-DF-Job-Id`/`X-DF-Job-Token` 校验当前运行中作业 token，body 同 `/api/scheduler/tasks` 且可选 `run:true` 立即入队，全部任务类型原样透传，一次性任务可省略 schedule）；配套内置 skill `.opencode/skills/void_queue_task/`（`SKILL.md` + `scripts/queue-add.mjs`，自动读 `DEVFLOW_JOB_*` 环境变量），创建逻辑抽到 `server/scheduler/task-create.js`。**消息接入（钉钉 / 企微 / WeLink / JS 接口）**：`server/channels/`（`store.js` 配置与绑定点、`plugin.js` 动态加载 JS 通道、`core.js` 访问控制/斜杠指令/PTY 对话/任务通知、`mount.js` 路由 `/api/channels/*`、`queue-cli.mjs` 供对话 Agent 调任务接口）；消息接入通道全部在 `demo_plugins/msg/`，一个通道一个 JS 文件（自动发现，无额外清单/配置 helper；邮件通道实现集中在 `demo_plugins/email/`：`email.js` 通道实现 + `common.js` 公共逻辑 + `qq.js`/`163.js`/`126.js` 服务商预设 + `welink_email.js` WeLink 邮件发送，`msg/email.js` 仅作自动发现转发入口）：`dingtalk.js` 单文件包含钉钉 Stream 收发、`resolveConfig`（界面/环境变量/`<用户目录>/env/gitee-release.ini` 的 `[dingtalk]` 块，无配置默认不启用）与界面 `meta` 字段；`interface.js` 基类参考（自定义模板已移除，新通道直接复制 `dingtalk.js` 改名即可）；换其他平台复制 `dingtalk.js` 改名改即可，核心 `server/channels/` 与 `web/src/channels/` 不含钉钉绑定；LLM 中转站默认代理转换逻辑在 `demo_plugins/llm_proxy/default.mjs`（`onRequest`/`onUpstream` 等钩子，可直接修改后重载），用户数据目录 `downloads/relay-plugins/` 插件同时加载；前端入口为代理页「消息接入」页签 `web/src/channels/ChannelsView.vue`；对话通过 `SessionManager` 创建真实 PTY 会话（kind=agent，Web 终端可见可接管），整轮回答完成（完成标记/空闲兜底）后一次性回发；调度任务结束通过 `handleSchedulerEvent` 回发结果；通道令牌通过请求头 `X-DF-Channel-Token` 调用 `/api/scheduler/agent/tasks`。**JS邮件**：邮件接入配置打开 `jsEmail` 开关后，所有发信（通道回复 / `sendEmailReport` / 结构化 `type=email`）先经 `server/channels/js-email.js` 加载 `demo_plugins/email/*.mjs`（`send(ctx)`，按 priority 排序 + `match`），`ctx` 带收件人/标题/正文/富文本 `html`/附件/邮件配置，`ctx.sendDefault(opts)` 调用默认邮件发送能力（现有 SMTP 配置与 HTML 渲染）；未配置插件时回落默认发送；`demo_plugins/email/default.mjs` 为默认模板，修改后下一次发信自动生效；前端开关在「消息接入 → 邮件接入」卡片。**WeLink 邮件发送渠道**：邮件接入卡片里「WeLink邮件」与 QQ/163/126/JS邮件 是平级页签；选中后自动启用邮件渠道并切换到 WeLink 发送（配置项 `sendVia: 'welink'`），页签内配置 `welinkCliPath`（留空回落 WeLink 渠道/环境变量/ini 的 `cli_path`，默认 `welink-cli`），发信执行 `welink-cli mail send --to <收件人> --subject <标题> --body <内容> [--attachment <文件>...]`，无需 SMTP 授权码；切回 QQ/163/126 页签时恢复 `sendVia: 'smtp'`。
- 同一功能的后端/前端/词条/测试改动尽量落在一起，便于一个 commit 说清一件事；新增目录时同步在「目录速览」补一行说明。
- 拆分判据：一个文件只承担一件清晰的事、能被单独理解与测试；文件明显变大且混了多种职责时，先拆再改（但不要为拆分而重构无关代码）。

## 配置（端口 + XML）

- **监听端口**存 `<应用目录>/data/port.txt`（单行纯数字；应用目录 = 仓库根 / 绿色包根，即 `server/` 的上一级，与启动 cwd 无关）。优先级：`DEVFLOW_PORT` 环境变量 > `data/port.txt` > 默认 `22222`。设置面板保存端口只写该文件，**需重启后端**才生效；`devflow.xml` 不再有 `port` 属性。
- **改端口后如何生效**：绿色包在设置面板保存端口后点「重启后端」即可；或关闭服务窗口后重新双击 `start.bat`（启动器比对 `data/port.txt`（期望端口）与 `data/runtime-port.txt`（上次运行端口），不一致时结束旧实例并按新端口启动）。dev 环境端口由 `DEVFLOW_PORT=33333` 固定，界面改端口无效、重启按钮禁用。
- **数据目录按端口隔离**：`<dataHome>/ports/<端口>/`（Windows：`%USERPROFILE%\.local\share\void\ports\<端口>\`），内含 `projects.json`、`workflows/`、`scheduler/`、`collab/`、`upload/`、`download/`、`downloads/devflow.xml` + `relay-plugins/`、`message-history.jsonc`、`skills-opencode/`、`tools/postman/`（小工具 Postman 的 curl 记录，按 curl 去重）、`void.db`（单一 SQLite 表：`usage`/`seed`/`member`/`member_command`/`message`/`task`/`task_cursor`/`navicat_profile`/`navicat_folder`/`navicat_history` + `t_sched_job`/`t_work_status`/`t_sched_config`/`t_sched_prompt`；其中 `usage` 一表两粒度——`agent='*'` 是该机器当天合计，其余为 agent 明细；Navicat 连接信息/查询历史已在 `navicat_*` 表，旧 `tools/navicat/profiles.json`、`history.json` 启动时自动迁移）、`input-stats.json`（按用户/日/月记录输入框消息条数的精确计数，不去重不截断；Master 月度统计以它为准）、`llm.vault.json`。**一个端口一份档案，端口之间零共享；换端口 = 换一份数据。**
- 活动配置文件：`<dataHome>/ports/<端口>/downloads/devflow.xml`（只含 `<server language host>` + `<agents>`）；首次启动从仓库模板 `config/devflow.xml` 复制生成，**已存在则不覆盖**。
- 语言可在 UI 设置面板修改，服务端就改写该文件的 `<server language>`；**Agent 列表直接编辑该文件，改完刷新页面即生效**（`/api/agents`、`/api/settings` 每次请求都重新 `loadDevflowConfig`，服务端不缓存 xml）。**例外——语言**：服务端语言是启动时读进内存的（`server/i18n.js` 的 `currentLocale`），手改 xml 的 `<server language>` 需**重启后端**才生效；走 UI 设置面板改则即时生效（`POST /api/settings/language` 会同时 `setLocale`）。仓库 `config/devflow.xml` 仅作首次 seed 模板，**改它不影响既有实例，需同步改活动配置**。
- 运行时端口记录写 `<应用目录>/data/runtime-port.txt`（供启动器打开浏览器用）。
- **不做自动迁移**：旧 `%USERPROFILE%\.local\share\devflow` 的数据不会被读取；需要时手动把 `...\devflow\ports\22222\` 内容复制到 `...\void\ports\<新端口>\`。
- `config/server.json`、`config/workflow.xml` 已废弃。

## 前端 UI 控件（Element Plus，强制）

- 前端界面控件**一律优先用 Element Plus**（`el-table`/`el-pagination`/`el-tag`/`el-button`/`el-tabs`/`el-dialog`/`el-select` 等），**禁止用原生 `<table>` 或自造原生分页/下拉/弹窗**重复造轮子；表格/列表类展示统一用 `el-table`，分页统一用 `el-pagination`（`small`、`background`，参考 `web/src/components/CsvTable.vue`）。
- Element Plus 已在 `web/src/main.ts` 全局注册（`app.use(ElementPlus)`），组件内直接用 `<el-xxx>`，无需再 `import ElementPlus`；按需引入的 API（如 `ElMessage`/`ElMessageBox`）再从 `element-plus` 引入。
- 确无对应控件或样式无法满足时才写自定义原生控件，并在就近注释说明原因。

## 国际化（i18n，强制）

- **后续所有提示/文案用语必须支持国际化，至少中文（zh-CN）与英文（en）**；禁止在代码里写死单语言（含中文）的用户可见文案。
- 单一词条源：`shared/i18n/zh-CN.js` + `shared/i18n/en.js`；运行时 `@devflow/shared/i18n` 的 `translate(locale, key, params)`（`{name}` 插值；缺失回退 当前语言→en→key）。
- 前端：`web/src/i18n.ts` 的 `t()`／模板 `$t()`；`<script setup>` 用 `import { t } from '<相对路径>/i18n'`。顶栏「中/EN」开关即时生效并同步服务端。
- 服务端：`server/i18n.js` 的 `t()`（全局语言存 `config/server.json` 的 `language`，默认 `zh-CN`）；系统消息、API `message` 等用户可见文案走 `t()`。
- 新增词条**中英必须同时补齐**（两文件键集合保持对称）。
- 提交前跑 `npm.cmd run check:i18n`；`web/src` 与 `server` 用户可见范围内必须零中文命中。排除项：代码注释、`console`/logger 日志、`*.test.*`、配置内容（如 `config/workflow.xml`、用户数据）。

## 临时/生成文件（禁止入库）

- 提交前先看 `git status`，**未跟踪的临时/生成文件不要 `git add -A` 一把梭**；只 `git add` 本次改动涉及的文件。
- 明确禁止入库（同时写入 `.gitignore`）：
  - IDE/编辑器：`.idea/`、`.vscode/`、`*.iml`、`*.swp`、`*.swo`；
  - OS：`Thumbs.db`、`desktop.ini`、`.DS_Store`；
  - 构建产物/依赖：`node_modules/`、`dist/`、`dist-portable/`、`env/`、`*.log`；
  - 宿主端口文件与运行时记录：`data/`（含 `data/port.txt`、`data/runtime-port.txt`）；
  - 运行时数据/密钥：`server/collaboration/*.json`（含 Ed25519 私钥）、`server/collaboration/inbox/`、`.env`、`.env.*`；
  - superpowers 本地状态：`.superpowers/`。
- 若不慎已入库：`git rm -r --cached <路径>` 移出版本库（保留本地文件），补进 `.gitignore` 后再提交。

## 计划执行方式（强制）

- 执行实现计划（writing-plans / executing-plans）时**默认使用 inline（本会话内执行）**，**不要用 subagent 驱动**。
- 后续演进**不必再就「用哪种执行方式」提问**，直接按 inline 执行。

## 提问方式（强制）

- 需要澄清时**允许分多轮聊天提问**：一轮只问一个问题，按需连续追问，直到问清楚。
- **禁止在同一轮里并列多个问题（多个 tab/面板）**：一次只呈现一个问题，让用户一次只做一个决定。
- **禁止使用 TUI 上下选择的交互式提问组件**；问题一律以纯文本列出编号选项（1、2、3、4…），由用户在聊天里手动回复所选编号。
- **方案/选项默认用「1、2、3、4、5」阿拉伯数字编号，禁止用「A、B、C、D」字母编号**；用户输入的方案选择也默认按数字理解（用户回 A/B/C/D 时才按字母处理）。
- 能自行判断且风险可控的，不要问；有歧义或影响方向时，问，但一次只问一个。

## 提交/推送

- **每次提交/推送前，自动触发并执行 `docs/learn/git仓库提交检查和提交事项.md` 的检查清单（尤其敏感信息扫描）；未通过一律不得 commit / push。** 该文件是提交规范的唯一事实源，更新流程只改它。
- 团队/流程类知识统一沉淀到 `docs/learn/`；提交、发布、环境等操作规范都放这里，由本节挂钩。
- 一律在 `master` 操作（无远程 PR 需求时）。`git push origin master`。
- **发布 Gitee Release 只挂标准包**（`void-ai-windows-x64-<version>.zip`）：内置 opencode 离线包（`void-ai-windows-x64-<version>-opencode.zip`，约 113 MB）超出 Gitee 附件单文件 100 MB 限制，**不上传**（仅本地保留/另行分发）。发版先推 tag 再建 Release，附件只能走远端 API。
- 仓库远端残留 `feat/web-terminal` 分支，已合并删除需求时：`git push origin --delete feat/web-terminal`。
