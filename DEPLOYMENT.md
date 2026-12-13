# 棱镜导航 · 部署步骤与操作要求

适用仓库：**https://github.com/Tao9208/hydaohang**（默认分支 `main`）

本项目是 Cloudflare Workers 全栈应用：`public/` 为静态资源（边缘 CDN 直接分发），`src/` 为 API Worker，数据存于 Cloudflare D1（SQLite）。部署只需「建库 → 配密钥 → 推送代码 → 初始化账号」四步。

---

## 一、前置条件

| 项目 | 要求 |
|---|---|
| Cloudflare 账号 | 免费版即可，需可创建 Workers 与 D1 |
| GitHub 账号 | 对 `Tao9208/hydaohang` 有写权限与管理 Secrets 权限 |
| 本地环境（可选） | Node.js 20+、npm 10+，仅本地开发/CLI 部署需要 |
| 域名（可选） | 可使用 `*.workers.dev` 默认地址，也可绑定自定义域名 |

---

## 二、部署步骤

### 步骤 1：创建 D1 数据库

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → D1** → **Create database**。
2. 名称填写 `prism-nav-db`（与其他地方保持一致），区域任选。
3. 创建后复制页面的 **Database ID**，后续作为 `CLOUDFLARE_D1_DATABASE_ID` 使用。
4. 也可使用 CLI：`npx wrangler d1 create prism-nav-db`，输出中同样包含 database_id。

> 数据库只需创建一次，不要重复创建同名库。

### 步骤 2：创建 Cloudflare API Token

1. Cloudflare 右上角头像 → **My Profile → API Tokens → Create Token**。
2. 选择模板 **Edit Cloudflare Workers**，或在自定义模板中配置以下权限：
   - `Account` → `Workers Scripts`：**Edit**
   - `Account` → `D1`：**Edit**
   - `Account` → `Account Settings`：**Read**
3. 设置合理的 Token TTL（建议 90 天或自定义到期时间），创建后立即复制 Token（只显示一次）。

### 步骤 3：配置 GitHub 仓库

进入仓库 **Settings → Secrets and variables → Actions**，添加：

| 类型 | 名称 | 值 | 说明 |
|---|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | 步骤 2 的 Token | 不会在日志中显示 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare 左侧栏 Account ID | 在 Workers 页面 URL 中也能看到 |
| Variable | `CLOUDFLARE_D1_DATABASE_ID` | 步骤 1 的 Database ID | 非敏感值，CI 会自动注入 wrangler 配置 |

> 仓库中的 `wrangler.jsonc` 保留占位符 `REPLACE_WITH_D1_DATABASE_ID` 即可，CI 会在部署时替换为变量值。请勿把 Token 写入任何代码或配置文件。

### 步骤 4：首次部署

1. 将代码推送到 `main` 分支（或在 Actions 页面点击 **Run workflow**）。
2. 工作流自动执行：
   `npm ci` → `npm run typecheck` → 注入 D1 ID → D1 迁移（建表）→ 部署 Worker 与静态资源。
3. 等待 Actions 显示成功，打开 Cloudflare 给出的 Workers 地址（形如 `https://prism-nav-hub.<account>.workers.dev`）确认导航页可访问。

### 步骤 5：初始化管理员（首次必做）

迁移只创建表结构，不会创建账号。二选一：

- **方式 A（推荐）**：GitHub 仓库 → **Actions** → 选择 **Deploy to Cloudflare Workers** → **Run workflow** → 分支选 `main` → 勾选 `seed_demo_data` → 运行。脚本会写入默认管理员与演示分类/链接。
- **方式 B（本地 CLI）**：

```bash
git clone https://github.com/Tao9208/hydaohang.git
cd hydaohang
npm install
# 在 wrangler.jsonc 中填入真实 database_id
CLOUDFLARE_API_TOKEN=xxx CLOUDFLARE_ACCOUNT_ID=yyy npm run seed:remote
```

默认管理员：`admin` / `Admin@123456`。**登录后立即在「账号设置」修改密码**。种子脚本可重复执行，使用 `INSERT OR IGNORE`，不会覆盖已有数据。

### 步骤 6：验证

| 检查项 | 预期结果 |
|---|---|
| `/api/health` | 返回 JSON，状态正常 |
| `/` | 显示导航页，含演示分类与条目 |
| `/admin` | 显示登录页；刷新不 404 |
| 登录 `/admin` | 使用默认账号可进入后台，概览统计有数据 |
| 新增一条导航 | 保存后用户端刷新可见 |
| 分类筛选与搜索 | 按分类可过滤，输入关键字可搜索 |

---

## 三、本地开发（可选）

```bash
git clone https://github.com/Tao9208/hydaohang.git
cd hydaohang
npm install

# 1. 创建本地或远程 D1，并把 database_id 填入 wrangler.jsonc
npx wrangler d1 create prism-nav-db
# 2. 应用迁移与可选种子数据
npm run migrate:local
npm run seed:local
# 3. 启动开发服务器
npm run dev
```

访问 `http://127.0.0.1:8787/`。本地 HTTP 环境不会下发 `Secure` cookie，属正常现象。修改代码后 `npm run typecheck` 可提前发现问题。

---

## 四、其他部署方式

### CLI 直接部署

```bash
npm install
# wrangler.jsonc 中填入真实 database_id
npm run migrate:remote
npm run seed:remote     # 仅首次
npm run deploy
```

### Cloudflare Dashboard Git 集成

**Workers & Pages → Create → Connect to Git** → 选择 `Tao9208/hydaohang` → 构建命令留空，部署命令填 `npm run deploy`。此方式不会使用仓库 Actions，需先把真实 `database_id` 提交到 `wrangler.jsonc`，并仍需按步骤 5 初始化账号。

---

## 五、操作要求

### 5.1 权限矩阵

| 操作 | owner | admin | editor |
|---|---|---|---|
| 查看导航、修改自己密码 | ✅ | ✅ | ✅ |
| 导航条目增删改、显隐、排序 | ✅ | ✅ | ✅ |
| 分类维护与排序 | ✅ | ✅ | ❌ |
| 站点设置 | ✅ | ✅ | ❌ |
| 管理员账号增删改、重置密码 | ✅ | ❌ | ❌ |

系统强制保留至少一名启用的 owner，不能删除或禁用最后一个 owner。

### 5.2 安全规范

- 首次登录立即修改默认密码，密码建议 12 位以上并包含大小写字母、数字与符号；禁止账号共用。
- 人员变动时先禁用账号，再由 owner 重置密码或删除；定期审查管理员列表。
- API Token 只授予最小权限，不提交到仓库、不写在前端；建议定期轮换，泄露时立即撤销重建。
- 生产环境使用 HTTPS 访问后台；不通过 HTTP 代理降级访问，避免 cookie 安全属性失效。
- 公开导航中不得放置内网地址、接口密钥或敏感信息；条目 URL 仅接受 http/https。

### 5.3 内容与后台操作

- 用户端 `/`，管理端 `/admin`；未登录访问后台会自动跳转到登录页。
- 导航条目：填写标题、URL、分类后保存；列表中可切换显隐、拖拽排序、编辑、删除。
- 分类：维护名称、图标、颜色与顺序；**删除分类会级联删除其下所有导航条目**，操作前请确认或先备份。
- 站点设置：修改站点名称、副标题、描述与公告，刷新用户端即可看到；静态资源有 CDN 缓存，必要时强制刷新。
- 点击计数用于运营参考，不作为审计或计费依据。

### 5.4 备份、更新与回滚

```bash
# 导出生产数据（操作批量删除或账号调整前建议先执行）
npx wrangler d1 export prism-nav-db --remote --output=backup.sql
```

- 代码更新：推送到 `main` 自动迁移并部署；迁移文件只新增、不修改已执行的历史文件。
- 回滚：在 Cloudflare Workers 控制台 **Deployments / Versions** 选历史版本；数据库变更需单独评估，避免应用与 schema 不一致。
- 前端发布后未生效多为 CDN 缓存，强制刷新或为静态资源加版本号。

---

## 六、故障排查

| 现象 | 处理 |
|---|---|
| Actions 报「缺少 Secrets/Variables」 | 回到步骤 3 核对三项配置名称，注意 Secret 与 Variable 类型不要填反 |
| 接口报 `no such table` | 生产库未迁移，或 D1 ID 指向了错误的库；重跑迁移步骤 |
| `/admin` 刷新 404 | 确认 `wrangler.jsonc` 中 `not_found_handling` 为 `single-page-application` |
| 登录后立刻退出 | 确认生产使用 HTTPS；本地 HTTP cookie 不带 `Secure` 属预期行为 |
| 无法登录 | 确认已执行步骤 5；忘记密码可用 owner 账号在后台重置，种子脚本不会覆盖已有账号 |
| 前端未更新 | CDN 缓存，强制刷新（Ctrl/Cmd + Shift + R）或加资源版本号 |
| 登录被限流 | 同一 IP 15 分钟内失败 10 次会锁定，稍后重试并核对密码 |

更多架构、API 契约与设计说明见 [README.md](./README.md)。
