# UI 设计：统一「用户授权」页面（US000026）

## 1. 入口
- 合并为一个「用户授权」管理页：
  - AI 工具网站（现 `CodeStats`/`ai-site` 管理入口）→ 跳转/定位到「用户授权」；
  - LLM 中转站（现令牌管理区）→ 跳转/定位到「用户授权」。
- 两处不再各自维护用户/令牌列表。

## 2. 布局（Element Plus）
- 顶部栏：
  - 标题「用户授权」；
  - `el-button`：刷新、新增用户（primary）、轮换密钥（danger，二次确认 `ElMessageBox.confirm`）；
  - 搜索：`el-input`（按 employeeId/username/name 过滤）。
- 主区：`el-table`（列：employeeId、username/name、状态、有效期 exp、最近登录、最近运行/次数、操作）。
  - 状态用 `el-tag`：启用/停用、已撤销、已过期（`--ok/--warn/--danger` 语义色）；
  - 有效期列：`el-tooltip` 显示本地时间；过期行以弱化样式标注；
  - 分页：`el-pagination`（`small`、`background`）。
- 空态：`el-empty`（提示可点击「新增用户」或等待迁移）。
- 错误态：`el-alert` / `ElMessage.error` 展示接口错误（不展示 secret/token 细节）。

## 3. 交互
- **新增用户**：`el-dialog` + `el-form`：
  - `employeeId`（必填）、`username`（可选）、`name`（可选）、`enabled`（`el-switch`，默认开）、`expiresAt`（`el-date-picker` 或“天数”`el-input-number`，默认 30 天）。
  - 提交调用 `POST /api/auth/users`；成功后展示一次性 `el-dialog`/`el-alert` 含可复制的新 token（`copyText`）。
- **编辑**：同弹窗复用，字段同上（`PATCH /api/auth/users/:id`）。
- **启停**：行内 `el-switch` 或按钮 → `PATCH {enabled}`。
- **撤销/恢复**：按钮 + 二次确认 → `POST /api/auth/users/:id/revoke`。
- **重发 token**：按钮 → `POST /api/auth/users/:id/token`（默认 `revokeOld:true`）；完成后弹窗展示新 token。
- **查看/复制 token**：`GET /api/auth/users/:id/token`（仅本机/管理员）→ 展示 + 复制；列表默认只显示 `hasToken` 标记。
- **删除**：`ElMessageBox.confirm` 二次确认 → `DELETE /api/auth/users/:id`。
- **轮换 secret**：`ElMessageBox.confirm` 二次确认 → `POST /api/auth/rotate-secret`；提示“所有旧 token 失效，已重发/可重发”。

## 4. 组件选型（遵循 AGENTS：优先 Element Plus）
`el-table`、`el-pagination`、`el-button`、`el-tag`、`el-input`、`el-input-number`、`el-switch`、`el-date-picker`、`el-dialog`、`el-form`/`el-form-item`、`el-alert`、`el-empty`、`el-tooltip`、`ElMessage`、`ElMessageBox`。禁止自造原生表格/分页/弹窗。

## 5. 状态与反馈
- 加载中：`el-table` 的 `v-loading`；按钮 loading 防重复提交。
- 成功/失败：`ElMessage.success/error`；不暴露 token/secret。
- 迁移提示：首次迁移后页面顶部 `el-alert` 说明「旧 token 已失效，请用新 token 重新登录/重新生成客户端配置」。

## 6. 响应式与可访问性
- 窄屏：表格横向滚动；工具栏按钮换行；弹窗宽度自适应（`max-width: 92vw`）。
- 键盘可达：按钮/开关/输入可聚焦，弹窗 `Esc` 关闭。
- 颜色不单独承载信息（状态同时有文字 `el-tag`）。

## 7. i18n（中英成对）
新增词条（示意，实现在 `shared/i18n/{zh-CN,en}.js` 成对补齐），如：
- `auth.title` 用户授权 / User Authorization
- `auth.add` 新增用户 / Add User
- `auth.rotate_secret` 轮换密钥 / Rotate Secret
- `auth.col.employee_id` 工号 / Employee ID
- `auth.col.status` 状态 / Status
- `auth.col.expires` 有效期 / Expires
- `auth.action.edit` 编辑 / Edit
- `auth.action.revoke` 撤销 / Revoke
- `auth.action.reissue` 重发 token / Reissue Token
- `auth.action.copy_token` 复制 token / Copy Token
- `auth.migrated_notice` 旧 token 已失效，请用新 token 重新登录/重新生成客户端配置 / Old tokens are invalid now; sign in again or regenerate client config with the new token
