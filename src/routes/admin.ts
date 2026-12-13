import type { AdminRow, CategoryRow, Env, FriendLinkRow, LinkRow, Role, SessionAdmin } from '../types';
import { rows } from '../types';
import { requireAdmin, requireRoles } from '../lib/auth';
import { assertStrongPassword, hashPassword, resolveIterations } from '../lib/crypto';
import { purgeBootstrapCache } from './public';
import { purgeSiteCache } from './site';
import {
  cleanTags,
  fail,
  json,
  noContent,
  optionalInt,
  optionalString,
  parseId,
  readJson,
  requireBool,
  requireInt,
  requireRole,
  requireString,
  validateColor,
  validateHttpUrl,
} from '../lib/http';

const SETTINGS_KEYS = ['site_title', 'site_subtitle', 'site_description', 'announcement'] as const;

export async function handleAdmin(request: Request, env: Env, path: string): Promise<Response> {
  const admin = await requireAdmin(request, env);
  const parts = path.split('/').filter(Boolean); // ['api','admin',<resource>,<id>,<action>]
  const response = await dispatchAdmin(request, env, admin, parts);
  // 任何成功的写操作都清一次公开数据缓存，改完即时生效
  if (request.method !== 'GET' && response.ok) {
    await purgeBootstrapCache();
    // 条目的详情页是服务端渲染缓存，改动后要一起失效
    if (parts[2] === 'links') await purgeSiteCache(Number(parts[3]));
  }
  return response;
}

async function dispatchAdmin(
  request: Request,
  env: Env,
  admin: SessionAdmin,
  parts: string[],
): Promise<Response> {
  const resource = parts[2] ?? '';

  switch (resource) {
    case 'dashboard':
      return dashboard(request, env, admin);
    case 'categories':
      return handleCategories(request, env, admin, parts);
    case 'links':
      return handleLinks(request, env, admin, parts);
    case 'friend-links':
      return handleFriendLinks(request, env, admin, parts);
    case 'admins':
      return handleAdmins(request, env, admin, parts);
    case 'settings':
      return handleSettings(request, env, admin);
    default:
      return fail(404, '接口不存在', 'not_found');
  }
}

async function dashboard(request: Request, env: Env, admin: SessionAdmin): Promise<Response> {
  if (request.method !== 'GET') fail(405, '方法不允许', 'method_not_allowed');
  const results = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM categories'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM links'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM links WHERE visible = 1'),
    env.DB.prepare('SELECT COUNT(*) AS n FROM admins'),
  ]);
  const count = (index: number) => Number((results[index].results as { n: number }[])[0]?.n ?? 0);
  return json({
    categories: count(0),
    links: count(1),
    visible_links: count(2),
    admins: admin.role === 'editor' ? null : count(3),
  });
}

/* ------------------------------ 分类 ------------------------------ */

async function getCategory(env: Env, id: number): Promise<CategoryRow> {
  const row = await env.DB.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first<CategoryRow>();
  if (!row) fail(404, '分类不存在', 'not_found');
  return row;
}

async function handleCategories(
  request: Request,
  env: Env,
  admin: SessionAdmin,
  parts: string[],
): Promise<Response> {
  const method = request.method;

  if (method === 'GET' && parts.length === 3) {
    const result = await env.DB.prepare(
      `SELECT c.*, (SELECT COUNT(*) FROM links l WHERE l.category_id = c.id) AS link_count
         FROM categories c ORDER BY c.sort_order ASC, c.id ASC`,
    ).all<CategoryRow>();
    return json({ categories: rows(result) });
  }

  if (parts[3] === 'reorder' && method === 'PATCH') {
    requireRoles(admin, 'owner', 'admin');
    return reorder(env, 'categories', await readJson(request));
  }

  requireRoles(admin, 'owner', 'admin');

  if (method === 'POST' && parts.length === 3) {
    const body = await readJson(request);
    const name = requireString(body.name, '分类名称', 40);
    let slug = optionalString(body.slug, '标识', 60);
    if (!slug) slug = `cat-${Date.now().toString(36)}`;
    if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(slug)) {
      fail(400, '标识只能使用小写字母、数字和连字符，且至少 2 位');
    }
    const duplicate = await env.DB.prepare('SELECT id FROM categories WHERE slug = ?')
      .bind(slug)
      .first();
    if (duplicate) fail(409, '该标识已存在', 'duplicate_slug');

    const maxRow = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM categories')
      .first<{ n: number }>();
    const result = await env.DB.prepare(
      `INSERT INTO categories (name, slug, description, icon, color, sort_order, visible)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        name,
        slug,
        optionalString(body.description, '描述', 300),
        optionalString(body.icon, '图标', 8, '✦') || '✦',
        validateColor(body.color, '#09568a'),
        optionalInt(body.sort_order, '排序', Number(maxRow?.n ?? 0) + 10),
        requireBool(body.visible, '是否显示', true) ? 1 : 0,
      )
      .run();
    return json({ id: Number(result.meta?.last_row_id ?? 0), ok: true }, 201);
  }

  if (parts[3] && parts.length === 4) {
    const id = parseId(parts[3], '分类 ID');
    const current = await getCategory(env, id);

    if (method === 'PUT') {
      const body = await readJson(request);
      const slug = body.slug === undefined ? current.slug : requireString(body.slug as string, '标识', 60, 2);
      if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(slug)) fail(400, '标识格式不正确');
      const duplicate = await env.DB.prepare('SELECT id FROM categories WHERE slug = ? AND id <> ?')
        .bind(slug, id)
        .first();
      if (duplicate) fail(409, '该标识已存在', 'duplicate_slug');

      await env.DB.prepare(
        `UPDATE categories
            SET name = ?, slug = ?, description = ?, icon = ?, color = ?, sort_order = ?, visible = ?,
                updated_at = datetime('now')
          WHERE id = ?`,
      )
        .bind(
          body.name === undefined ? current.name : requireString(body.name, '分类名称', 40),
          slug,
          body.description === undefined
            ? current.description
            : optionalString(body.description, '描述', 300),
          body.icon === undefined ? current.icon : optionalString(body.icon, '图标', 8) || '✦',
          validateColor(body.color, current.color),
          optionalInt(body.sort_order, '排序', current.sort_order),
          requireBool(body.visible, '是否显示', current.visible === 1) ? 1 : 0,
          id,
        )
        .run();
      return json({ ok: true });
    }

    if (method === 'DELETE') {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM links WHERE category_id = ?').bind(id),
        env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(id),
      ]);
      return json({ ok: true, message: '分类及其下条目已删除' });
    }
  }

  fail(404, '接口不存在', 'not_found');
}

/* ------------------------------ 导航条目 ------------------------------ */

async function getLink(env: Env, id: number): Promise<LinkRow> {
  const row = await env.DB.prepare('SELECT * FROM links WHERE id = ?').bind(id).first<LinkRow>();
  if (!row) fail(404, '导航条目不存在', 'not_found');
  return row;
}

async function assertCategoryExists(env: Env, id: number): Promise<void> {
  const row = await env.DB.prepare('SELECT id FROM categories WHERE id = ?').bind(id).first();
  if (!row) fail(400, '分类不存在', 'invalid_category');
}

/** 封面图：允许留空，填写时必须是 http/https 的图片地址 */
function optionalCover(value: unknown, fallback = ''): string {
  const raw = optionalString(value, '封面图', 500, fallback);
  if (!raw) return '';
  return validateHttpUrl(raw);
}

async function handleLinks(
  request: Request,
  env: Env,
  admin: SessionAdmin,
  parts: string[],
): Promise<Response> {
  const method = request.method;

  if (method === 'GET' && parts.length === 3) {
    const result = await env.DB.prepare(
      `SELECT l.*, c.name AS category_name
         FROM links l LEFT JOIN categories c ON c.id = l.category_id
        ORDER BY COALESCE(c.sort_order, 9999) ASC, l.sort_order ASC, l.id ASC`,
    ).all<LinkRow>();
    return json({ links: rows(result) });
  }

  if (parts[3] === 'reorder' && method === 'PATCH') {
    requireRoles(admin, 'owner', 'admin', 'editor');
    const body = await readJson(request);
    const categoryId =
      body.category_id === undefined ? undefined : requireInt(body.category_id, '分类 ID', 1);
    if (categoryId !== undefined) await assertCategoryExists(env, categoryId);
    return reorder(env, 'links', body, categoryId);
  }

  requireRoles(admin, 'owner', 'admin', 'editor');

  if (method === 'POST' && parts.length === 3) {
    const body = await readJson(request);
    const categoryId = requireInt(body.category_id, '分类', 1);
    await assertCategoryExists(env, categoryId);
    const maxRow = await env.DB.prepare(
      'SELECT COALESCE(MAX(sort_order), 0) AS n FROM links WHERE category_id = ?',
    )
      .bind(categoryId)
      .first<{ n: number }>();
    const result = await env.DB.prepare(
      `INSERT INTO links (category_id, title, url, description, icon, color, tags, cover, highlights, detail, sort_order, visible)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        categoryId,
        requireString(body.title, '名称', 80),
        validateHttpUrl(requireString(body.url, '链接地址', 2000, 4)),
        optionalString(body.description, '描述', 500),
        optionalString(body.icon, '图标', 8, '◈') || '◈',
        validateColor(body.color, '#3472a1'),
        cleanTags(body.tags),
        optionalCover(body.cover),
        optionalString(body.highlights, '核心亮点', 1000),
        optionalString(body.detail, '详情正文', 20000),
        optionalInt(body.sort_order, '排序', Number(maxRow?.n ?? 0) + 10),
        requireBool(body.visible, '是否显示', true) ? 1 : 0,
      )
      .run();
    return json({ id: Number(result.meta?.last_row_id ?? 0), ok: true }, 201);
  }

  if (parts[3] && parts.length === 4) {
    const id = parseId(parts[3], '条目 ID');
    const current = await getLink(env, id);

    if (method === 'PUT') {
      const body = await readJson(request);
      const categoryId =
        body.category_id === undefined ? current.category_id : requireInt(body.category_id, '分类', 1);
      await assertCategoryExists(env, categoryId);
      await env.DB.prepare(
        `UPDATE links
            SET category_id = ?, title = ?, url = ?, description = ?, icon = ?, color = ?,
                tags = ?, cover = ?, highlights = ?, detail = ?, sort_order = ?, visible = ?,
                updated_at = datetime('now')
          WHERE id = ?`,
      )
        .bind(
          categoryId,
          body.title === undefined ? current.title : requireString(body.title, '名称', 80),
          body.url === undefined
            ? current.url
            : validateHttpUrl(requireString(body.url, '链接地址', 2000, 4)),
          body.description === undefined
            ? current.description
            : optionalString(body.description, '描述', 500),
          body.icon === undefined ? current.icon : optionalString(body.icon, '图标', 8) || '◈',
          validateColor(body.color, current.color),
          body.tags === undefined ? current.tags : cleanTags(body.tags),
          body.cover === undefined ? current.cover : optionalCover(body.cover),
          body.highlights === undefined
            ? current.highlights
            : optionalString(body.highlights, '核心亮点', 1000),
          body.detail === undefined ? current.detail : optionalString(body.detail, '详情正文', 20000),
          optionalInt(body.sort_order, '排序', current.sort_order),
          requireBool(body.visible, '是否显示', current.visible === 1) ? 1 : 0,
          id,
        )
        .run();
      return json({ ok: true });
    }

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM links WHERE id = ?').bind(id).run();
      return noContent();
    }
  }

  if (parts[3] && parts[4] === 'toggle' && method === 'PATCH') {
    const id = parseId(parts[3], '条目 ID');
    await env.DB.prepare("UPDATE links SET visible = 1 - visible, updated_at = datetime('now') WHERE id = ?")
      .bind(id)
      .run();
    return json({ ok: true });
  }

  fail(404, '接口不存在', 'not_found');
}

async function reorder(
  env: Env,
  table: 'categories' | 'links',
  body: Record<string, unknown>,
  categoryId?: number,
): Promise<Response> {
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 500) {
    fail(400, 'ids 必须是 1-500 个 ID 的数组');
  }
  const ordered = ids.map((value, index) => requireInt(value, `第 ${index + 1} 个 ID`, 1));
  if (new Set(ordered).size !== ordered.length) fail(400, 'ID 不可重复');

  const statements = ordered.map((id, index) => {
    if (table === 'links') {
      return env.DB.prepare(
        "UPDATE links SET sort_order = ?, category_id = COALESCE(?, category_id), updated_at = datetime('now') WHERE id = ?",
      ).bind((index + 1) * 10, categoryId ?? null, id);
    }
    return env.DB.prepare(
      "UPDATE categories SET sort_order = ?, updated_at = datetime('now') WHERE id = ?",
    ).bind((index + 1) * 10, id);
  });
  await env.DB.batch(statements);
  return json({ ok: true, count: ordered.length });
}

/* ------------------------------ 管理员 ------------------------------ */

async function assertNotLastOwner(
  env: Env,
  id: number,
  nextRole?: Role,
  nextStatus?: number,
): Promise<void> {
  const target = await env.DB.prepare('SELECT role, status FROM admins WHERE id = ?')
    .bind(id)
    .first<{ role: Role; status: number }>();
  if (!target) fail(404, '管理员不存在', 'not_found');
  const role = nextRole ?? target.role;
  const status = nextStatus ?? target.status;
  if (target.role === 'owner' && target.status === 1 && !(role === 'owner' && status === 1)) {
    const countRow = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM admins WHERE role = 'owner' AND status = 1",
    ).first<{ n: number }>();
    if (Number(countRow?.n ?? 0) <= 1) fail(409, '必须至少保留一名启用状态的所有者', 'last_owner');
  }
}

async function handleAdmins(
  request: Request,
  env: Env,
  admin: SessionAdmin,
  parts: string[],
): Promise<Response> {
  requireRoles(admin, 'owner');
  const method = request.method;

  if (method === 'GET' && parts.length === 3) {
    const result = await env.DB.prepare(
      'SELECT id, username, display_name, role, status, created_at, updated_at FROM admins ORDER BY id ASC',
    ).all<AdminRow>();
    return json({ admins: rows(result) });
  }

  if (method === 'POST' && parts.length === 3) {
    const body = await readJson(request);
    const username = requireString(body.username, '用户名', 32, 3).toLowerCase();
    if (!/^[a-z0-9_]{3,32}$/.test(username)) fail(400, '用户名只能包含小写字母、数字和下划线');
    const displayName = requireString(body.display_name, '显示名称', 40);
    const password = requireString(body.password, '初始密码', 128, 1);
    try {
      assertStrongPassword(password);
    } catch (error) {
      fail(400, error instanceof Error ? error.message : '密码不符合要求', 'weak_password');
    }
    const role = requireRole(body.role ?? 'editor');
    const duplicate = await env.DB.prepare('SELECT id FROM admins WHERE lower(username) = ?')
      .bind(username)
      .first();
    if (duplicate) fail(409, '用户名已存在', 'duplicate_username');

    const result = await env.DB.prepare(
      `INSERT INTO admins (username, display_name, password_hash, role, status)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(username, displayName, await hashPassword(password, resolveIterations(env.PBKDF2_ITERATIONS)), role, 1)
      .run();
    return json({ id: Number(result.meta?.last_row_id ?? 0), ok: true }, 201);
  }

  if (parts[3]) {
    const id = parseId(parts[3], '管理员 ID');

    if (parts[4] === 'password' && method === 'PUT' && parts.length === 5) {
      const body = await readJson(request);
      const password = requireString(body.new_password, '新密码', 128, 1);
      try {
        assertStrongPassword(password);
      } catch (error) {
        fail(400, error instanceof Error ? error.message : '密码不符合要求', 'weak_password');
      }
      const target = await env.DB.prepare('SELECT id FROM admins WHERE id = ?').bind(id).first();
      if (!target) fail(404, '管理员不存在', 'not_found');
      await env.DB.batch([
        env.DB.prepare("UPDATE admins SET password_hash = ?, updated_at = datetime('now') WHERE id = ?")
          .bind(await hashPassword(password, resolveIterations(env.PBKDF2_ITERATIONS)), id),
        env.DB.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id),
      ]);
      return json({ ok: true, message: '密码已重置' });
    }

    if (method === 'PUT' && parts.length === 4) {
      const body = await readJson(request);
      const current = await env.DB.prepare('SELECT * FROM admins WHERE id = ?')
        .bind(id)
        .first<AdminRow>();
      if (!current) fail(404, '管理员不存在', 'not_found');
      const role = body.role === undefined ? current.role : requireRole(body.role);
      const status = requireBool(body.status, '状态', current.status === 1) ? 1 : 0;
      if (id === admin.id && status === 0) fail(409, '不能停用当前登录账号', 'self_disable');
      await assertNotLastOwner(env, id, role, status);
      await env.DB.prepare(
        "UPDATE admins SET display_name = ?, role = ?, status = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(
          body.display_name === undefined
            ? current.display_name
            : requireString(body.display_name, '显示名称', 40),
          role,
          status,
          id,
        )
        .run();
      if (status === 0) await env.DB.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id).run();
      return json({ ok: true });
    }

    if (method === 'DELETE' && parts.length === 4) {
      if (id === admin.id) fail(409, '不能删除当前登录账号', 'self_delete');
      await assertNotLastOwner(env, id, 'editor', 0);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(id),
        env.DB.prepare('DELETE FROM admins WHERE id = ?').bind(id),
      ]);
      return noContent();
    }
  }

  fail(404, '接口不存在', 'not_found');
}

/* ------------------------------ 友情链接 ------------------------------ */

async function getFriendLink(env: Env, id: number): Promise<FriendLinkRow> {
  const row = await env.DB.prepare('SELECT * FROM friend_links WHERE id = ?')
    .bind(id)
    .first<FriendLinkRow>();
  if (!row) fail(404, '友情链接不存在', 'not_found');
  return row;
}

async function handleFriendLinks(
  request: Request,
  env: Env,
  admin: SessionAdmin,
  parts: string[],
): Promise<Response> {
  requireRoles(admin, 'owner', 'admin');
  const method = request.method;

  if (method === 'GET' && parts.length === 3) {
    const result = await env.DB.prepare(
      'SELECT * FROM friend_links ORDER BY sort_order ASC, id ASC',
    ).all<FriendLinkRow>();
    return json({ friends: rows(result) });
  }

  if (method === 'PATCH' && parts[3] === 'reorder') {
    const body = await readJson(request);
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200) {
      fail(400, 'ids 必须是 1-200 个 ID 的数组');
    }
    const ordered = ids.map((value, index) => requireInt(value, `第 ${index + 1} 个 ID`, 1));
    await env.DB.batch(
      ordered.map((id, index) =>
        env.DB.prepare(
          "UPDATE friend_links SET sort_order = ?, updated_at = datetime('now') WHERE id = ?",
        ).bind((index + 1) * 10, id),
      ),
    );
    return json({ ok: true, count: ordered.length });
  }

  if (method === 'POST' && parts.length === 3) {
    const body = await readJson(request);
    const url = validateHttpUrl(requireString(body.url, '链接地址', 2000, 4));
    const duplicate = await env.DB.prepare('SELECT id FROM friend_links WHERE url = ?')
      .bind(url)
      .first<{ id: number }>();
    if (duplicate) fail(409, '该友情链接已存在', 'duplicate_url');
    const maxRow = await env.DB.prepare(
      'SELECT COALESCE(MAX(sort_order), 0) AS n FROM friend_links',
    ).first<{ n: number }>();
    const result = await env.DB.prepare(
      `INSERT INTO friend_links (name, url, description, logo, sort_order, visible)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        requireString(body.name, '名称', 40),
        url,
        optionalString(body.description, '描述', 200),
        optionalString(body.logo, '图标', 300),
        optionalInt(body.sort_order, '排序', Number(maxRow?.n ?? 0) + 10),
        requireBool(body.visible, '是否显示', true) ? 1 : 0,
      )
      .run();
    return json({ id: Number(result.meta?.last_row_id ?? 0), ok: true }, 201);
  }

  if (parts[3] && parts.length === 4) {
    const id = parseId(parts[3], '友情链接 ID');
    const current = await getFriendLink(env, id);

    if (method === 'PUT') {
      const body = await readJson(request);
      const url =
        body.url === undefined
          ? current.url
          : validateHttpUrl(requireString(body.url, '链接地址', 2000, 4));
      if (url !== current.url) {
        const duplicate = await env.DB.prepare(
          'SELECT id FROM friend_links WHERE url = ? AND id <> ?',
        )
          .bind(url, id)
          .first<{ id: number }>();
        if (duplicate) fail(409, '该友情链接已存在', 'duplicate_url');
      }
      await env.DB.prepare(
        `UPDATE friend_links
            SET name = ?, url = ?, description = ?, logo = ?, sort_order = ?,
                visible = ?, updated_at = datetime('now')
          WHERE id = ?`,
      )
        .bind(
          body.name === undefined ? current.name : requireString(body.name, '名称', 40),
          url,
          body.description === undefined
            ? current.description
            : optionalString(body.description, '描述', 200),
          body.logo === undefined ? current.logo : optionalString(body.logo, '图标', 300),
          optionalInt(body.sort_order, '排序', current.sort_order),
          requireBool(body.visible, '是否显示', current.visible === 1) ? 1 : 0,
          id,
        )
        .run();
      return json({ ok: true });
    }

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM friend_links WHERE id = ?').bind(id).run();
      return noContent();
    }
  }

  if (parts[3] && parts[4] === 'toggle' && method === 'PATCH') {
    const id = parseId(parts[3], '友情链接 ID');
    await getFriendLink(env, id);
    await env.DB.prepare(
      "UPDATE friend_links SET visible = 1 - visible, updated_at = datetime('now') WHERE id = ?",
    )
      .bind(id)
      .run();
    return json({ ok: true });
  }

  fail(404, '接口不存在', 'not_found');
}

/* ------------------------------ 站点设置 ------------------------------ */

async function handleSettings(request: Request, env: Env, admin: SessionAdmin): Promise<Response> {
  requireRoles(admin, 'owner', 'admin');
  if (request.method === 'GET') {
    const result = await env.DB.prepare('SELECT key, value FROM settings').all<{
      key: string;
      value: string;
    }>();
    const settings: Record<string, string> = {};
    for (const row of rows<{ key: string; value: string }>(result)) settings[row.key] = row.value;
    return json({ settings });
  }
  if (request.method === 'PUT') {
    const body = await readJson(request);
    const statements = SETTINGS_KEYS.filter((key) => body[key] !== undefined).map((key) =>
      env.DB.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).bind(key, optionalString(body[key], key, 500)),
    );
    if (statements.length) await env.DB.batch(statements);
    return json({ ok: true });
  }
  fail(405, '方法不允许', 'method_not_allowed');
}
