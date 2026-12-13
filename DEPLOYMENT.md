# 棱镜导航 · 部署步骤与操作要求

适用仓库：**https://github.com/Tao9208/hydaohang**（默认分支 `main`）

本项目是 Cloudflare Workers 全栈应用：`public/` 为静态资源（边缘 CDN 直接分发），`src/` 为 API Worker，数据存于 Cloudflare D1（SQLite）。

**核心设计：仓库代码不含任何环境专属信息。** Worker 名称、D1 数据库 ID、初始管理员账号全部由部署环境变量注入，任何人克隆仓库后只需填变量即可部署，**不需要修改任何代码文件**。

---

## 一、前置条件

| 项目 | 要求 |
|---|---|
| Cloudflare 账号 | 免费版即可，需可创建 Workers 与 D1 |
| GitHub 账号 | 对目标仓库有写权限与配置 Secrets/Variables 的权限 |
| 本地环境（可选） | Node.js 20+、npm 10+，仅本地开发或 CLI 部署需要 |
| 域名（可选） | 可使用 `*.workers.dev` 默认地址，也可绑定自定义域名 |

---

## 二、部署步骤（GitHub Actions 方式，推荐）

### 步骤 1：创建 D1 数据库

1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages → D1** → **Create database**。
2. 名称可自定义（示例 `prism-nav-db`），区域任选。
3. 创建后复制详情页的 **Database ID**（形如 `f8114a31-1130-4de0-8264-e1794ac78086`），下一步使用。
4. 也可用 CLI：`npx wrangler d1 create prism-nav-db`，输出中同样包含 database_id。

> 同一个库里已有数据时不要重复建库；换库意味着数据从零开始。

### 步骤 2：创建 Cloudflare API Token

1. Cloudflare 右上角头像 → **My Profile → API Tokens → Create Token**。
2. 选择模板 **Edit Cloudflare Workers**，或自定义以下权限：
   - `Account` → `Workers Scripts`：**Edit**
   - `Account` → `D1`：**Edit**
   - `Account` → `Account Settings`：**Read**
3. 设置 TTL（建议 90 天），创建后立即复制（只显示一次）。

### 步骤 3：配置仓库变量

进入仓库 **Settings → Secrets and variables → Actions**。

**Variables（非敏感，明文）**

| 名称 | 必填 | 说明 |
|---|---|---|
| `CLOUDFLARE_D1_DATABASE_ID` | 条件必填 | 步骤 1 的 Database ID。仅当仓库 `wrangler.jsonc` 仍是占位符时需要；已填入真实 ID 时可跳过（设置后以变量为准） |
| `CLOUDFLARE_D1_DATABASE_NAME` | 可选 | 覆盖数据库显示名，默认沿用 `prism-nav-db` |
| `CLOUDFLARE_WORKER_NAME` | 可选 | 覆盖 Worker 名称，默认 `prism-nav-hub`；需与 Cloudflare 项目名一致 |

**Secrets（加密，不在日志显示）**

| 名称 | 必填 | 说明 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | ✅ | 步骤 2 的 Token |
| `CLOUDFLARE_ACCOUNT_ID` | ✅ | Cloudflare 账户 ID（Workers 页面 URL 或右侧栏可见） |
| `BOOTSTRAP_ADMIN_USERNAME` | 建议 | 首次部署后自动创建的 owner 用户名，3-32 位，缺省 `admin` |
| `BOOTSTRAP_ADMIN_PASSWORD` | 建议 | 该账号密码，10-128 位且同时含字母与数字；不填则需手动建号（见步骤 5） |

> `CLOUDFLARE_D1_DATABASE_ID` 填在 Variables 或 Secrets 都能被工作流读取（`vars` 优先，缺失时回退 `secrets`）。
> 仓库中的 `wrangler.jsonc` 保留占位符即可，部署时由 `scripts/prepare-deploy.mjs` 生成 `wrangler.deploy.jsonc`（已加入 `.gitignore`）；若你已把它改成真实 ID 也能正常部署，脚本会沿用。

### 步骤 4：首次部署

1. 推送代码到 `main`，或到 **Actions → Deploy to Cloudflare Workers → Run workflow** 手动触发。
2. 工作流依次执行：
   `校验变量` → `npm ci` → `typecheck` → `生成部署配置（注入 D1 ID）` → `D1 迁移（建表 + 导入目录数据）` → `部署 Worker 与静态资源` → `写入引导管理员凭据`。
3. Actions 全绿后，打开 Cloudflare 给出的地址（形如 `https://<worker-name>.<account>.workers.dev`）。

### 步骤 5：初始化管理员（首次必做）

三选一，**推荐方式 A**：

- **方式 A：引导变量自动创建（推荐）**
  只要步骤 3 里配了 `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD`，首次打开 `/admin` 用这对账号密码登录，系统会自动创建 owner 账号并直接登录成功。创建只发生一次（`admins` 表非空后不再执行），请登录后立即改密。

- **方式 B：写入种子数据**
  在 D1 控制台执行 `seed/seed.sql` 中的 `admins` 那条 `INSERT`（默认 `admin` / `Admin@123456`），或用 CLI（目录数据 456 条已由迁移 0004 自动导入，无需手动灌数据）：
  ```bash
  D1_DATABASE_ID=<你的 Database ID> npm run seed:remote
  ```

- **方式 C：让已有的 owner 在后台创建**
  后台 → **管理员** → 新增账号，角色选 `owner`。

> 忘记密码：用任一 owner 账号在后台重置；若已无可用 owner，重新设置 `BOOTSTRAP_ADMIN_*` 变量不会覆盖已有账号，需在 D1 控制台直接更新 `admins.password_hash`，或临时清空 `admins` 表后重新走方式 A。

### 步骤 6：验证

| 检查项 | 预期结果 |
|---|---|
| `/api/health` | 返回 `{"ok":true,...}` |
| `/` | 显示导航页；有演示数据时含分类与条目 |
| `/admin` 刷新 | 正常显示登录页，不 404 |
| 登录 `/admin` | 进入后台，概览统计有数据 |
| 新增一条导航 | 保存后用户端刷新可见 |
| 分类筛选与搜索 | 按分类可过滤，输入关键字可搜索 |
| 详情页 `/sites/1001.html` | 正常显示标题/简介/正文与同类推荐；未填正文时显示「详情整理中」占位 |
| 卡片交互 | 点卡片主体进详情页，点右侧 ↗ 直接打开官网 |

### 步骤 6.5：详情页字段迁移（已有站点升级时）

`migrations/0005_site_detail.sql` 会为 `links` 增加 `cover` / `highlights` / `detail` 三列，并给「办公小浣熊」写入一份示例详情。GitHub Actions 每次部署都会自动执行未应用的迁移；若是手动 CLI 部署，记得补一句：

```bash
npx wrangler d1 migrations apply DB --remote --config wrangler.deploy.jsonc
```

不执行这一迁移时，后台保存条目会因为缺列而报错，详情页仍可打开但没有正文。

### 步骤 7：启用 MCP（可选，让 AI 维护站点）

站点内置了 MCP 端点 `POST /mcp`，配上令牌后即可在 WorkBuddy / Claude Desktop / Cursor 里用自然语言维护导航、分类与站点设置。

1. **生成令牌**（任选一种）
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   # 或 openssl rand -hex 32
   ```

2. **写入 Worker Secret**
   - 控制台：Worker → **Settings → Variables and secrets** → 添加类型为 **Secret** 的 `MCP_TOKEN`，粘贴令牌，保存后重新部署；
   - 或 CLI：`npx wrangler secret put MCP_TOKEN`（提示时粘贴）。

3. **验证端点已启用**
   ```bash
   curl -H "Authorization: Bearer <令牌>" https://<你的域名>/mcp
   # 预期：{"service":"prism-nav-hub","protocol":"2025-06-18","transport":"streamable-http (stateless)","tools":15}
   ```

4. **在 WorkBuddy 中接入**：打开 `~/.workbuddy/mcp.json`（或连接器页的「自定义 MCP」），加入：
   ```json
   {
     "mcpServers": {
       "nav-hub": {
         "url": "https://<你的域名>/mcp",
         "headers": { "Authorization": "Bearer <令牌>" }
       }
     }
   }
   ```
   保存后在连接器管理页点「信任」启用。之后直接对它说「把这几个网站加到开发资源分类」即可。

> 令牌只认 `Authorization: Bearer`，与后台登录会话互不影响；怀疑泄露就换一个 Secret，旧令牌立即失效。MCP 不提供建号/删号能力，只能维护内容。

---

## 三、本地开发

```bash
git clone https://github.com/Tao9208/hydaohang.git
cd hydaohang
npm install

# 1. 应用迁移（本地 SQLite，无需真实 D1）
npm run migrate:local
npm run seed:local          # 可选：仅创建默认 admin（目录数据由迁移 0004 写入）

# 2. 启动开发服务器
npm run dev                 # http://127.0.0.1:8787
```

本地可在项目根目录新建 `.dev.vars`（已在 `.gitignore` 中）模拟线上变量：

```
BOOTSTRAP_ADMIN_USERNAME=admin
BOOTSTRAP_ADMIN_PASSWORD=Admin@123456
```

本地 HTTP 环境不会下发 `Secure` cookie，属正常现象。改代码后先跑 `npm run typecheck`。

---

## 四、其他部署方式

### 4.1 CLI 部署（不走 CI）

```bash
npm install

export CLOUDFLARE_API_TOKEN=xxx
export CLOUDFLARE_ACCOUNT_ID=yyy
export D1_DATABASE_ID=f8114a31-1130-4de0-8264-e1794ac78086
# 可选：export WORKER_NAME=my-nav

npm run prepare:deploy      # 生成 wrangler.deploy.jsonc
npm run migrate:remote      # 建表
npm run deploy              # 部署
```

三个 `npm run xxx:remote` 脚本会自动先执行 `prepare-deploy.mjs`，缺少 `D1_DATABASE_ID` 时直接报错退出，不会部署出错配置。

### 4.2 Cloudflare Dashboard Git 集成（Workers Builds）

**Workers & Pages → Create → Connect to Git** → 选择仓库，然后按下面填写：

| 字段 | 填写 |
|---|---|
| 项目名称 | 自定义（如 `my-nav`），需与 `CLOUDFLARE_WORKER_NAME` 一致或保持默认 `prism-nav-hub` |
| 构建命令 | 留空（零构建，Cloudflare 会按 `package-lock.json` 自动装依赖） |
| 部署命令 | `node scripts/prepare-deploy.mjs --require-d1 && npx wrangler d1 migrations apply DB --remote --config wrangler.deploy.jsonc && npx wrangler deploy --config wrangler.deploy.jsonc` |
| 预览构建 | 关闭（预览环境不会继承生产 D1 绑定，且预览地址默认公开） |
| Cloudflare Access 保护 | 关闭（这是公开导航站，后台已有自己的登录鉴权） |

在 **Settings → Variables and secrets** 中补上 `D1_DATABASE_ID`（必需）以及 `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD`（建议设为 Secret）。

> 不要同时启用该方式与仓库的 GitHub Actions，否则每次推送会部署两次。二者选一。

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

- 首次登录立即修改初始密码；密码建议 12 位以上并包含大小写字母、数字与符号；禁止账号共用。
- `BOOTSTRAP_ADMIN_PASSWORD` 必须是 Secret，不要写在 Variables、README 或提交记录里；账号建好后可删除该 Secret。
- 人员变动时先禁用账号，再由 owner 重置密码或删除；定期审查管理员列表。
- API Token 只授予最小权限，不提交到仓库、不写在前端；建议定期轮换，泄露时立即撤销重建。
- `MCP_TOKEN` 等同于内容管理权限：只发给可信的 AI 客户端，不写进截图、仓库或共享文档；发现异常立即更换。
- 生产环境使用 HTTPS 访问后台，避免 cookie 安全属性失效。
- 公开导航中不得放置内网地址、接口密钥或敏感信息；条目 URL 仅接受 http/https。

### 5.3 内容与后台操作

- 用户端 `/`，管理端 `/admin`；未登录访问后台自动跳转登录页。
- 导航条目：填标题、URL、分类后保存；列表中可切换显隐、拖拽排序、编辑、删除。
- 分类：维护名称、图标、颜色与顺序；**删除分类会级联删除其下所有条目**，操作前请确认或先备份。
- 站点设置：修改站点名称、副标题、描述与公告，刷新用户端即可看到；静态资源有 CDN 缓存，必要时强制刷新。
- 点击计数用于运营参考，不作为审计或计费依据。

### 5.4 备份、更新与回滚

```bash
# 导出生产数据（批量删除或账号调整前建议先执行）
npx wrangler d1 export DB --remote --config wrangler.deploy.jsonc --output=backup.sql
```

- 代码更新：推送到 `main` 自动迁移并部署；迁移文件只新增、不改已执行过的历史文件。
- 回滚：Cloudflare Workers 控制台 **Deployments / Versions** 选历史版本；数据库变更需单独评估，避免应用与 schema 不一致。
- 前端未生效多为 CDN 缓存，强制刷新或给静态资源加版本号。

---

## 六、故障排查

| 现象 | 处理 |
|---|---|
| Actions 报「缺少 Variables: CLOUDFLARE_D1_DATABASE_ID」 | 到 Settings → Secrets and variables → Actions 补上该 Variable（或同名 Secret） |
| `prepare-deploy` 报「不是合法的 UUID」 | 填的是数据库名而非 Database ID，D1 详情页的 UUID 才是 |
| 接口报 `no such table` | 生产库未迁移，或 D1 ID 指向了别的库；重跑迁移步骤 |
| `/admin` 刷新 404 | 确认 `wrangler.jsonc` 中 `not_found_handling` 为 `single-page-application` |
| 登录提示「服务器内部错误」 | ① 打开 `/api/health?probe=1` 看探针结果；② 若 `pbkdf2` 报 `iteration counts above 100000 are not supported`，说明库里是旧版 15 万次哈希，执行迁移 0003 或下方 SQL 重置哈希；③ 若 `tables` 有 false，补齐该表；④ `database` 非 ok 说明 D1 绑定错误 |
| 日志出现 `exceeded CPU time limit` / 1102 | 免费计划单次请求 CPU 上限 10ms。设 Worker 变量 `PBKDF2_ITERATIONS=10000`（范围 10000-100000）降低哈希开销，或升级 Workers Paid |
| 用引导账号登录提示密码错误 | `BOOTSTRAP_ADMIN_*` 未写入 Worker（Secret 缺失或改了没重新部署）；或 `admins` 表已有账号，引导不再执行 |
| 登录后立刻退出 | 确认生产使用 HTTPS；本地 HTTP 不带 `Secure` cookie 属预期 |
| 登录被限流 | 同一 IP 15 分钟内失败 10 次会锁定，稍后重试并核对密码 |
| `/mcp` 返回 503 | Worker 没有 `MCP_TOKEN`：按步骤 7 添加 Secret 并重新部署 |
| `/mcp` 返回 401 | 请求头缺少或写错 `Authorization: Bearer <MCP_TOKEN>` |
| 前端未更新 | CDN 缓存，强制刷新（Ctrl/Cmd + Shift + R） |

### 排查登录 500 的三步

1. 打开 `/api/health?probe=1`，一次看清三件事：`tables`（表是否齐全）、`probe.pbkdf2`（哈希能否计算）、`probe.admins`（账号数量）。
2. D1 控制台执行 `SELECT id, username, role, status, length(password_hash) FROM admins` 确认账号存在。
3. Worker → **Logs（实时日志）** 点一次登录，看 `[prism-nav] unexpected error:` 的具体报错。

> **Workers 的 PBKDF2 迭代次数上限是 100000**，超过会抛 `NotSupportedError: Pbkdf2 failed: iteration counts above 100000 are not supported`，表现为每次登录都 500。本项目已把默认值改为 10 万次；若你的库是旧版 15 万次哈希，执行迁移 0003，或在 D1 控制台执行：
>
> ```sql
> UPDATE admins
>    SET password_hash = 'pbkdf2$100000$cb3ea060268deb716fa848fb128d5c44$d893486ecd147876760578064faf9054f79d619d9984b82489e63ad97e383972',
>        updated_at = datetime('now')
>  WHERE lower(username) = 'admin';
> ```
>
> 该哈希对应密码 `Admin@123456`，登录后请立即修改。

更多架构、API 契约与设计说明见 [README.md](./README.md)。
