# 混元导航 · AI 工具目录

面向 **Cloudflare Workers** 的全栈导航站：前台为 AI 工具目录（分类侧栏 + 分组卡片 + 搜索 + 友情链接页脚），后台覆盖条目/分类/友链/账号/站点设置，并内置 MCP 供 AI 维护内容。前端原生 HTML/CSS/ES Module（零构建），后端单个 TypeScript Worker + D1(SQLite)，静态资源由 Workers Static Assets 边缘分发。

站内已预置 **456 个站点 / 18 个分类**（数据来源 [ai-bot.cn](https://ai-bot.cn/) 首页目录，随迁移 `0004` 一次写入）。

## 1. 架构与数据流

```
浏览器 ── / , /admin ──────────> Workers Static Assets（public/index.html，SPA 回退）
       └─ /api/* ──────────────> Worker（src/index.ts 路由）
                                   ├─ /api/public/*  目录数据（边缘缓存）、点击合并上报
                                   ├─ /api/auth/*    登录、登出、会话、改密
                                   └─ /api/admin/*   鉴权 + 角色校验 + D1 CRUD
                                          │
                                          ▼
                                   D1: prism-nav-db
                        admins / sessions / categories / links / settings / login_attempts
```

- `wrangler.jsonc` 中 `assets.run_worker_first: ["/api/*"]`：只有 API 触发 Worker 计费调用，页面与静态资源直接走边缘 CDN。
- `assets.not_found_handling: "single-page-application"`：`/admin` 等前端路由自动回退到 `index.html`。
- 会话：随机 32 字节 token 仅以 **SHA-256 摘要** 入库，cookie `HttpOnly + SameSite=Lax + Secure(HTTPS)`，7 天有效。
- 密码：Web Crypto PBKDF2-SHA256，**100,000 次迭代**（Workers 平台上限，超过会直接抛错），每账号独立 16 字节盐，恒定时间比较。
- 登录限流：同一 IP 15 分钟内失败 10 次即锁定，成功登录后清空失败记录。
- 角色：`owner`（全部权限）> `admin`（内容/分类/站点设置）> `editor`（仅导航条目），并强制保留至少一名启用的所有者。
- 跨站写请求：携带 `Origin` 且来源不一致的 API 写操作直接返回 403，配合 SameSite cookie 构成基础 CSRF 防护。

## 2. 文件结构

```
cf-nav-hub/
├── wrangler.jsonc                  # Worker + 静态资源 + D1 绑定（部署配置）
├── package.json / tsconfig.json    # 依赖与脚本
├── .assetsignore / .gitignore
├── .github/workflows/deploy.yml    # GitHub 推送 main 自动部署
├── scripts/
│   └── prepare-deploy.mjs          # 用环境变量生成 wrangler.deploy.jsonc（注入 D1 ID / Worker 名）
├── migrations/
│   ├── 0001_init.sql               # D1 表结构与索引（首次部署必执行）
│   ├── 0002_repair_login_attempts.sql
│   ├── 0003_fix_pbkdf2_iterations.sql
│   └── 0004_nav_directory.sql      # 目录数据：18 分类 / 456 站点 + friend_links 表
├── seed/
│   └── seed.sql                    # 仅默认管理员（目录数据由迁移写入）
├── src/
│   ├── index.ts                    # 请求入口：API 路由 / 静态资源回退
│   ├── types.ts                    # Env 与数据行类型
│   ├── lib/
│   │   ├── http.ts                 # JSON 响应、校验、错误、cookie
│   │   ├── crypto.ts               # PBKDF2 / SHA-256 / token（迭代次数可由变量调整）
│   │   ├── bootstrap.ts            # 首次部署用环境变量自动创建 owner
│   │   └── auth.ts                 # 会话、角色、登录限流
│   └── routes/
│       ├── public.ts               # 目录数据（Cache API）+ 批量点击
│       ├── auth.ts                 # 登录/登出/会话/修改密码
│       ├── admin.ts                # 概览/条目/分类/友链/账号/设置 CRUD
│       └── mcp.ts                  # 内置 MCP 服务（供 AI 客户端维护站点）
└── public/
    ├── index.html                  # SPA 外壳
    ├── styles.css                  # 设计系统：北斋蓝令牌 + 目录式布局
    ├── app.js                      # 目录前台 + 后台 + 拖拽排序 + 弹层
    └── favicon.svg
```

## 3. 数据模型（D1 / SQLite）

| 表 | 关键字段 | 说明 |
|---|---|---|
| `admins` | id, username(unique), display_name, password_hash, role, status | 管理员账号；角色 owner/admin/editor |
| `sessions` | admin_id, token_hash(unique), expires_at | 只存 token 摘要，登出即删除 |
| `categories` | name, slug(unique), icon, color, sort_order, visible | 分类与展示顺序 |
| `links` | category_id, title, url, description, icon, color, tags, sort_order, visible, clicks | 导航条目；外键级联删除 |
| `settings` | key, value | 站点名称/副标题/描述/公告 |
| `login_attempts` | ip, username, success, created_at | 登录限流与清理 |
| `friend_links` | name, url(unique), description, logo, sort_order, visible | 友情链接，前台页脚展示 |

索引覆盖 `links(category_id, sort_order)`、`links(visible, sort_order)`、`categories(visible, sort_order)`、`sessions(token_hash)` 等高频查询。

## 4. API 契约

| 方法 | 路径 | 权限 | 用途 |
|---|---|---|---|
| GET | `/api/health` | 公开 | 健康检查 |
| GET | `/api/public/bootstrap` | 公开 | 站点设置 + 可见分类/条目 + 友情链接（边缘缓存 5 分钟，`?fresh=1` 跳过缓存） |
| POST | `/api/public/clicks` | 公开 | `{ids:[1,2,3]}` 批量点击上报（一次会话一条请求） |
| POST | `/api/public/click/:id` | 公开 | 单条点击 +1（兼容保留） |
| POST | `/api/auth/login` | 公开 | 登录并下发 cookie |
| POST | `/api/auth/logout` | 公开 | 销毁会话 |
| GET | `/api/auth/me` | 公开 | 当前登录状态 |
| PUT | `/api/auth/password` | 已登录 | 修改自己的密码 |
| GET | `/api/admin/dashboard` | 已登录 | 统计概览 |
| GET/POST | `/api/admin/links` | 已登录 | 条目列表 / 新增 |
| PUT/DELETE | `/api/admin/links/:id` | 已登录 | 编辑 / 删除 |
| PATCH | `/api/admin/links/:id/toggle` | 已登录 | 显示切换 |
| PATCH | `/api/admin/links/reorder` | 已登录 | `{ids, category_id?}` 批量排序 |
| GET/POST | `/api/admin/categories` | 已登录 | 分类列表 / 新增 |
| PUT/DELETE | `/api/admin/categories/:id` | owner/admin | 编辑 / 删除（级联删条目） |
| PATCH | `/api/admin/categories/reorder` | owner/admin | `{ids}` 批量排序 |
| GET/POST | `/api/admin/admins` | owner | 账号列表 / 新增 |
| PUT/DELETE | `/api/admin/admins/:id` | owner | 编辑 / 删除 |
| PUT | `/api/admin/admins/:id/password` | owner | 重置密码 |
| GET/POST | `/api/admin/friend-links` | owner/admin | 友链列表 / 新增 |
| PUT/DELETE | `/api/admin/friend-links/:id` | owner/admin | 编辑 / 删除 |
| PATCH | `/api/admin/friend-links/:id/toggle` | owner/admin | 显示切换 |
| PATCH | `/api/admin/friend-links/reorder` | owner/admin | `{ids}` 批量排序 |
| GET/PUT | `/api/admin/settings` | owner/admin | 站点设置 |
| POST | `/mcp` | Bearer 令牌 | MCP 服务（JSON-RPC，14 个工具） |

所有写接口均使用 D1 预编译语句绑定参数；URL 仅允许 http/https；前端输出统一转义。

## 5. 调用配额与性能（免费额度友好）

Cloudflare 免费额度是 **Worker 10 万请求/天、D1 500 万行读取/天**。456 条数据一次全量读取约 460 行，若每次都回源，10 万次访问就会打满 D1。为此做了四件事：

| 措施 | 效果 |
|---|---|
| `Cache API` 缓存 bootstrap 5 分钟 | 每个边缘节点每 5 分钟才查一次 D1，命中时零 D1 读取 |
| 响应头 `s-maxage=300, stale-while-revalidate` | 浏览器/CDN 直接复用，刷新不必回源 |
| 点击统计改为会话级合并上报 | 从「每次点击 1 次 Worker 调用」降到「一次会话 1–2 次」 |
| 分类筛选用前端过滤 | 切分类、搜索都不发请求 |

- 页面与静态资源走 Static Assets，**不消耗 Worker 调用**；只有 `/api/*` 与 `/mcp` 计费。
- 后台任何写操作成功后自动 `caches.default.delete()`，改完立即生效，不用等 5 分钟。
- 需要绕过缓存调试数据时可访问 `/api/public/bootstrap?fresh=1`。

## 6. 本地运行

环境要求：Node.js 20+、npm 10+。

```bash
cd cf-nav-hub
npm install

# 1) 应用迁移（本地 SQLite，无需真实 D1 数据库）
npm run migrate:local
npm run seed:local     # 可选：演示数据 + 默认 admin

# 2) 启动开发服务器（默认 http://127.0.0.1:8787）
npm run dev
```

打开 `http://127.0.0.1:8787/` 查看导航页，`/admin` 进入后台。默认管理员：**admin / Admin@123456**（请登录后立即修改）。`npm run typecheck` 可检查 TypeScript。

本地也可新建 `.dev.vars` 模拟线上引导变量：`BOOTSTRAP_ADMIN_USERNAME=admin` + `BOOTSTRAP_ADMIN_PASSWORD=Admin@123456`，首次登录即自动建号。

## 7. 部署到 Cloudflare Workers（仓库：Tao9208/hydaohang）

> 完整逐步操作、权限矩阵与运维要求见 **[DEPLOYMENT.md](./DEPLOYMENT.md)**。

**仓库代码不含环境专属信息**：Worker 名称、D1 ID、初始管理员全部由部署变量注入，克隆后无需改代码。

### 8.1 一次性准备

1. Cloudflare 控制台创建 D1 数据库，复制 **Database ID**（UUID，不是库名）。
2. 创建 API Token：**My Profile → API Tokens → Create Token**，使用 `Edit Cloudflare Workers` 模板并追加 `D1:Edit`、`Account:Read`。
3. 仓库 **Settings → Secrets and variables → Actions** 添加：
   - Secrets：`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`
   - Variable：`CLOUDFLARE_D1_DATABASE_ID`（第 1 步复制的 ID；若已直接写进 `wrangler.jsonc` 可跳过，设了则以变量为准）
   - 可选 Secrets：`BOOTSTRAP_ADMIN_USERNAME`、`BOOTSTRAP_ADMIN_PASSWORD`（首次登录自动建 owner）
   - 可选 Variables：`CLOUDFLARE_WORKER_NAME`、`CLOUDFLARE_D1_DATABASE_NAME`
4. `wrangler.jsonc` 保持占位符；CI 用 `scripts/prepare-deploy.mjs` 生成 `wrangler.deploy.jsonc` 后再部署。

### 8.2 GitHub Actions 部署（推荐）

推送到 `main` 自动执行：安装依赖 → 类型检查 → 注入 D1 ID → D1 迁移 → 部署 → 写入引导凭据。

**首次部署后初始化账号**：配了 `BOOTSTRAP_ADMIN_*` 就直接用该账号密码登录 `/admin`，系统会自动创建 owner（只执行一次）；没配则手动运行 Action 勾选 `seed_demo_data`，或用 CLI 执行 `npm run seed:remote`（默认 **admin / Admin@123456**）。登录后立即改密。

### 8.3 CLI 部署

```bash
npm install
export CLOUDFLARE_API_TOKEN=xxx CLOUDFLARE_ACCOUNT_ID=yyy
export D1_DATABASE_ID=<Database ID>   # 若 wrangler.jsonc 已填真实 ID 可省略
npm run migrate:remote   # 自动生成 wrangler.deploy.jsonc
npm run deploy
```

### 8.4 Cloudflare Dashboard Git 集成

**Workers & Pages → Create → Connect to Git** 选择仓库；构建命令留空，部署命令填：
`node scripts/prepare-deploy.mjs --require-d1 && npx wrangler d1 migrations apply DB --remote --config wrangler.deploy.jsonc && npx wrangler deploy --config wrangler.deploy.jsonc`，并在该项目的 Variables 中配置 `D1_DATABASE_ID`。此方式与 GitHub Actions 二选一，避免重复部署。

### 8.5 内置 MCP 服务（让 AI 维护站点）

Worker 内置了一个 MCP（Model Context Protocol）端点 `POST /mcp`，装到 WorkBuddy / Claude Desktop / Cursor 后，可以直接用自然语言增删改导航、分类和站点设置，不用点后台。

**启用**：给 Worker 加一个 Secret `MCP_TOKEN`（任意足够长的随机串），然后重新部署。未设置时 `/mcp` 返回 503，不会暴露任何能力。

**客户端配置**（WorkBuddy 的 `~/.workbuddy/mcp.json` 或设置里的自定义 MCP）：

```json
{
  "mcpServers": {
    "nav-hub": {
      "url": "https://prism-nav-hub.mywell.workers.dev/mcp",
      "headers": { "Authorization": "Bearer <你的 MCP_TOKEN>" }
    }
  }
}
```

**可用工具（14 个）**

| 工具 | 用途 |
|---|---|
| `nav_overview` | 分类/条目/管理员数量与点击 Top5 |
| `nav_list_categories` / `nav_create_category` / `nav_update_category` / `nav_delete_category` | 分类维护（删除会级联删条目） |
| `nav_list_links` / `nav_create_link` / `nav_update_link` / `nav_delete_link` | 条目维护，列表支持分类过滤与关键字搜索 |
| `nav_set_link_visible` / `nav_reorder_links` | 显隐切换、批量排序 |
| `nav_get_settings` / `nav_update_settings` | 站点名称/副标题/描述/公告 |
| `nav_list_admins` | 管理员只读列表（不含密码） |

**说明**

- 传输为 Streamable HTTP、无状态：只支持 `POST`，通知返回 202，需要 SSE 的客户端会自动降级为 `text/event-stream` 单事件。
- 鉴权只认 `Authorization: Bearer <MCP_TOKEN>`，与后台 Cookie 会话完全隔离；令牌泄露时换一个 Secret 即可失效。
- MCP 不提供创建/删除管理员的能力，避免 AI 误操作导致提权。

## 8. 设计与交互说明

- **前台主体**：参照 AI 工具目录的成熟信息结构——顶部固定搜索栏、左侧分类侧栏（移动端转为横向滚动胶囊）、右侧按分类分组的卡片网格。卡片由「首字母色块 + 名称 + 一行描述」构成，长文自动两行截断，悬停抬升 2px 并给主色描边。
- **配色**：Cindy萬「北斋浮世绘蓝」。浅底 `#f6f7f9` / 卡片 `#ffffff` / 主色 `#09568a` / 强调 `#3472a1`；深色模式主色反转为 `#7ebde7`。卡片色块按名称哈希取色，同站恒定，不额外请求图片。
- **Apple 流体交互**：弹层 `damping 0.8 / response 0.3s`，普通 UI 临界阻尼 `1.0 / 0.4s`，由 `springFrames()` 生成 WAAPI 关键帧、可被新交互中断；按钮按下 `scale(0.96)`；行拖拽带 0.5 阻尼橡胶边界。
- **性能取向**：图标用 CSS 渐变字母块而非外链 favicon，456 张卡片不产生任何图片请求；搜索输入 130ms 防抖，避免逐字重排整页。
- **无障碍**：`prefers-reduced-motion` 关闭动效、`prefers-contrast: more` 加粗描边、完整 `:focus-visible` 焦点环；触摸目标 ≥ 44px，输入框 16px 防 iOS 缩放。
- **跨端**：断点 480/860px；`env(safe-area-inset-*)` 适配刘海屏；PC、移动 H5、App WebView 通用。

## 9. 常见问题

- **`no such table`**：生产库未执行 `npm run migrate:remote`，或 Worker 的 `DB` 绑定指向了错误的库（核对 Deployments 时注入的 `D1_DATABASE_ID`）。
- **登录提示「服务器内部错误」**：先访问 `/api/health?probe=1` 看诊断（表是否齐全、PBKDF2 能否计算、账号数）。若 `pbkdf2` 报 `iteration counts above 100000 are not supported`，是旧版 15 万次哈希超出 Workers 上限，执行迁移 0003 或按 DEPLOYMENT.md 重置哈希；若 `tables` 出现 false，补建对应表。
- **登录后立刻退出**：本地 HTTP 环境下 cookie 不带 `Secure`（代码按协议自动判断）；生产 HTTPS 会自动带上，确认浏览器未禁用第三方/站点 cookie。
- **`/admin` 刷新 404**：确认 `assets.not_found_handling` 为 `single-page-application` 且 compatibility_date ≥ 2025-04-01。
- **改了前端没生效**：静态资源有 CDN 缓存，强制刷新；文件名加版本号可彻底规避。
- **忘记管理员密码**：用 D1 控制台重新执行种子脚本不会覆盖已有账号；可临时新增一个 owner 账号，再用其重置原账号密码。

## 10. 操作要求与运维规范

### 10.1 角色权限

| 操作 | owner | admin | editor |
|---|---|---|---|
| 查看导航 / 修改自己密码 | ✅ | ✅ | ✅ |
| 导航条目增删改、显隐、排序 | ✅ | ✅ | ✅ |
| 分类维护与排序 | ✅ | ✅ | ❌ |
| 站点设置 | ✅ | ✅ | ❌ |
| 管理员账号管理 / 重置密码 | ✅ | ❌ | ❌ |

系统强制保留至少一名启用的 owner；禁用或删除最后一个 owner 会被拒绝。

### 10.2 安全要求

- 首次登录后**立即修改默认密码**，建议使用 12 位以上大小写字母、数字与符号组合；不同管理员不得共用账号。
- 人员变动时先禁用账号，再由 owner 重置密码或删除；定期清理长期未登录账号。
- `CLOUDFLARE_API_TOKEN` 仅授予所需最小权限（Workers Scripts:Edit / D1:Edit / Account:Read），不得提交到仓库或写在前端代码中；建议定期轮换。
- 生产环境必须使用 HTTPS；会话 cookie 为 HttpOnly + SameSite=Lax，写操作带 Origin 校验，不要用 HTTP 反向代理降级访问后台。
- 公开导航内容不得包含内部系统地址、凭据或敏感信息；条目 URL 仅允许 http/https。

### 10.3 日常操作

- 入口：站点根路径 `/` 为用户导航，`/admin` 为管理后台（未登录自动跳转登录页）。
- 导航条目：新增时填写标题、URL、分类；列表可切换显隐、拖拽排序、编辑与删除；删除分类会级联删除其下条目，操作前请确认。
- 分类：维护名称、图标、颜色与展示顺序；隐藏分类下所有条目不会在用户侧展示。
- 站点设置：修改名称、副标题、描述与公告后，用户端刷新即可生效；静态资源有 CDN 缓存，必要时强制刷新。
- 点击计数仅供运营参考，不用于计费或审计。

### 10.4 备份与恢复

```bash
# 导出生产 D1 数据（本地留档）
npx wrangler d1 export prism-nav-db --remote --output=backup.sql

# 需要时按迁移脚本重建结构并导入
npm run migrate:remote
```

建议在进行批量删除、账号调整前先导出备份。种子脚本使用 `INSERT OR IGNORE`，重复执行不会覆盖现有数据。

### 10.5 更新与回滚

- 代码更新：推送到 `main` 触发 CI，自动迁移并部署；迁移文件只可新增，不要修改已执行的历史迁移。
- 回滚：在 Cloudflare Workers 控制台 **Deployments / Versions** 选择历史版本回滚；数据库变更需单独评估，避免回退应用与 schema 不一致。
- 前端发布后如用户侧未更新，多为 CDN 缓存，强制刷新或为静态资源加版本号。
