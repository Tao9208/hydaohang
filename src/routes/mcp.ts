import type { CategoryRow, Env, LinkRow } from '../types';
import { rows } from '../types';
import {
  HttpError,
  cleanTags,
  json,
  optionalInt,
  optionalString,
  requireBool,
  requireInt,
  requireString,
  validateColor,
  validateHttpUrl,
} from '../lib/http';
import { sha256Hex } from '../lib/crypto';
import { purgeSiteCache } from './site';

/**
 * 内置 MCP 服务（Model Context Protocol，Streamable HTTP / 无状态）
 *
 * 作用：让 WorkBuddy、Claude Desktop、Cursor 等支持 MCP 的 AI 客户端直接维护本站
 * 的导航条目、分类与站点设置，不需要人工点后台。
 *
 * 认证：Authorization: Bearer <MCP_TOKEN>，令牌以 Worker Secret 形式保存。
 * 未配置 MCP_TOKEN 时端点返回 503，不会暴露任何能力。
 */

const SERVER_NAME = 'prism-nav-hub';
const SERVER_VERSION = '1.2.0';
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2025-03-26-2024-11-05', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-06-18';
const SETTING_KEYS = ['site_title', 'site_subtitle', 'site_description', 'announcement'] as const;

type ToolArgs = Record<string, unknown>;
type ToolHandler = (args: ToolArgs, env: Env) => Promise<unknown>;

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: ToolHandler;
}

/* ------------------------------ 工具函数 ------------------------------ */

function equalHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || `cat-${Date.now().toString(36)}`;
}

async function firstCategoryId(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT id FROM categories ORDER BY sort_order ASC, id ASC LIMIT 1',
  ).first<{ id: number }>();
  if (!row) throw new HttpError(400, '当前没有任何分类，请先创建分类再添加条目', 'no_category');
  return row.id;
}

async function assertCategory(env: Env, id: number): Promise<void> {
  const row = await env.DB.prepare('SELECT id FROM categories WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(400, `分类 ${id} 不存在`, 'invalid_category');
}

function linkSummary(link: LinkRow) {
  return {
    id: link.id,
    title: link.title,
    url: link.url,
    description: link.description,
    category_id: link.category_id,
    category: link.category_name ?? null,
    tags: link.tags,
    icon: link.icon,
    color: link.color,
    sort_order: link.sort_order,
    visible: link.visible === 1,
    clicks: link.clicks,
    cover: link.cover || '',
    detail_url: `/sites/${link.id}.html`,
    has_detail: Boolean(link.detail && link.detail.trim()),
    detail_length: (link.detail || '').length,
  };
}

/** 可选封面：空字符串表示清空，其他值必须是 http/https */
function optionalCoverArg(value: unknown): string {
  const raw = optionalString(value, 'cover', 500);
  return raw ? validateHttpUrl(raw) : '';
}

/* ------------------------------ 工具定义 ------------------------------ */

const TOOLS: ToolDefinition[] = [
  {
    name: 'nav_overview',
    title: '站点概览',
    description: '查看分类数、条目数、可见条目数、管理员数与点击最多的条目，用于快速了解站点现状。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, env) => {
      const [categories, links, visible, admins, top] = await env.DB.batch([
        env.DB.prepare('SELECT COUNT(*) AS n FROM categories'),
        env.DB.prepare('SELECT COUNT(*) AS n FROM links'),
        env.DB.prepare('SELECT COUNT(*) AS n FROM links WHERE visible = 1'),
        env.DB.prepare('SELECT COUNT(*) AS n FROM admins WHERE status = 1'),
        env.DB.prepare(
          'SELECT id, title, url, clicks FROM links ORDER BY clicks DESC, id ASC LIMIT 5',
        ),
      ]);
      const count = (result: D1Result) =>
        Number((result.results?.[0] as { n?: number } | undefined)?.n ?? 0);
      return {
        categories: count(categories),
        links: count(links),
        visible_links: count(visible),
        admins: count(admins),
        top_links: rows<{ id: number; title: string; url: string; clicks: number }>(top),
      };
    },
  },
  {
    name: 'nav_list_categories',
    title: '分类列表',
    description: '列出全部分类，含每个分类下的条目数量与显示状态。',
    inputSchema: {
      type: 'object',
      properties: {
        include_hidden: { type: 'boolean', description: '是否包含已隐藏的分类，默认 false' },
      },
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const includeHidden = requireBool(args.include_hidden, 'include_hidden', false);
      const result = await env.DB.prepare(
        `SELECT c.*, (SELECT COUNT(*) FROM links l WHERE l.category_id = c.id) AS link_count
           FROM categories c
          ${includeHidden ? '' : 'WHERE c.visible = 1'}
          ORDER BY c.sort_order ASC, c.id ASC`,
      ).all<CategoryRow>();
      return {
        categories: rows<CategoryRow>(result).map((category) => ({
          id: category.id,
          name: category.name,
          slug: category.slug,
          description: category.description,
          icon: category.icon,
          color: category.color,
          sort_order: category.sort_order,
          visible: category.visible === 1,
          link_count: Number(category.link_count ?? 0),
        })),
      };
    },
  },
  {
    name: 'nav_create_category',
    title: '新增分类',
    description: '创建一个导航分类，名称必填；未提供 slug 时自动生成。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '分类名称，1-40 字' },
        slug: { type: 'string', description: '英文标识，可省略；需唯一' },
        description: { type: 'string', description: '一句话说明' },
        icon: { type: 'string', description: '单个符号图标，如 ⌘ ✦ ⚡' },
        color: { type: 'string', description: '#RRGGBB 颜色' },
        visible: { type: 'boolean', description: '是否在前台显示，默认 true' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const name = requireString(args.name, '分类名称', 40);
      const slug = args.slug ? slugify(requireString(args.slug, 'slug', 40)) : slugify(name);
      const exists = await env.DB.prepare('SELECT id FROM categories WHERE slug = ?')
        .bind(slug)
        .first();
      if (exists) throw new HttpError(400, `slug「${slug}」已被占用，请换一个`, 'slug_taken');
      const maxRow = await env.DB.prepare(
        'SELECT COALESCE(MAX(sort_order), 0) AS n FROM categories',
      ).first<{ n: number }>();
      const result = await env.DB.prepare(
        `INSERT INTO categories (name, slug, description, icon, color, sort_order, visible)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          name,
          slug,
          optionalString(args.description, '说明', 200),
          optionalString(args.icon, '图标', 8, '✦') || '✦',
          validateColor(args.color, '#09568a'),
          Number(maxRow?.n ?? 0) + 10,
          requireBool(args.visible, 'visible', true) ? 1 : 0,
        )
        .run();
      return { ok: true, id: Number(result.meta?.last_row_id ?? 0), slug, name };
    },
  },
  {
    name: 'nav_update_category',
    title: '修改分类',
    description: '按 ID 修改分类的名称、说明、图标、颜色、排序或显示状态，只传要改的字段。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '分类 ID' },
        name: { type: 'string' },
        description: { type: 'string' },
        icon: { type: 'string' },
        color: { type: 'string' },
        sort_order: { type: 'number' },
        visible: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const id = requireInt(args.id, 'id', 1);
      const current = await env.DB.prepare('SELECT * FROM categories WHERE id = ?')
        .bind(id)
        .first<CategoryRow>();
      if (!current) throw new HttpError(404, `分类 ${id} 不存在`, 'not_found');
      await env.DB.prepare(
        `UPDATE categories
            SET name = ?, description = ?, icon = ?, color = ?, sort_order = ?, visible = ?,
                updated_at = datetime('now')
          WHERE id = ?`,
      )
        .bind(
          args.name === undefined ? current.name : requireString(args.name, '分类名称', 40),
          args.description === undefined
            ? current.description
            : optionalString(args.description, '说明', 200),
          args.icon === undefined ? current.icon : optionalString(args.icon, '图标', 8) || '✦',
          args.color === undefined ? current.color : validateColor(args.color, current.color),
          optionalInt(args.sort_order, '排序', current.sort_order),
          requireBool(args.visible, 'visible', current.visible === 1) ? 1 : 0,
          id,
        )
        .run();
      return { ok: true, id };
    },
  },
  {
    name: 'nav_delete_category',
    title: '删除分类',
    description: '删除分类及其下所有导航条目（级联删除，不可恢复），可以先用 nav_list_links 确认。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: '分类 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const id = requireInt(args.id, 'id', 1);
      const current = await env.DB.prepare('SELECT name FROM categories WHERE id = ?')
        .bind(id)
        .first<{ name: string }>();
      if (!current) throw new HttpError(404, `分类 ${id} 不存在`, 'not_found');
      const removed = await env.DB.prepare('DELETE FROM links WHERE category_id = ?')
        .bind(id)
        .run();
      await env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
      return {
        ok: true,
        id,
        name: current.name,
        deleted_links: Number(removed.meta?.changes ?? 0),
        warning: '分类与其下条目已删除，无法恢复',
      };
    },
  },
  {
    name: 'nav_list_links',
    title: '条目列表',
    description: '列出导航条目，可按分类过滤或按关键字搜索标题、描述、标签、网址。',
    inputSchema: {
      type: 'object',
      properties: {
        category_id: { type: 'number', description: '只看某个分类' },
        q: { type: 'string', description: '关键字，匹配标题/描述/标签/网址' },
        include_hidden: { type: 'boolean', description: '是否包含已隐藏条目，默认 false' },
        limit: { type: 'number', description: '返回条数上限，默认 50，最大 200' },
      },
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const limit = Math.min(optionalInt(args.limit, 'limit', 50, 1), 200);
      const where: string[] = [];
      const binds: (string | number)[] = [];
      if (args.category_id !== undefined) {
        where.push('l.category_id = ?');
        binds.push(requireInt(args.category_id, 'category_id', 1));
      }
      if (args.q !== undefined) {
        const keyword = `%${requireString(args.q, 'q', 60)}%`;
        where.push('(l.title LIKE ? OR l.description LIKE ? OR l.tags LIKE ? OR l.url LIKE ?)');
        binds.push(keyword, keyword, keyword, keyword);
      }
      if (!requireBool(args.include_hidden, 'include_hidden', false)) where.push('l.visible = 1');
      const result = await env.DB.prepare(
        `SELECT l.*, c.name AS category_name
           FROM links l LEFT JOIN categories c ON c.id = l.category_id
          ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
          ORDER BY COALESCE(c.sort_order, 9999) ASC, l.sort_order ASC, l.id ASC
          LIMIT ?`,
      )
        .bind(...binds, limit)
        .all<LinkRow>();
      const links = rows<LinkRow>(result).map(linkSummary);
      return { count: links.length, links };
    },
  },
  {
    name: 'nav_create_link',
    title: '新增条目',
    description:
      '新增一条导航条目。title 与 url 必填；category_id 省略时放入排序最前的分类。可用 detail 写入详情正文（Markdown），详情页地址为 /sites/{id}.html。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '名称，1-80 字' },
        url: { type: 'string', description: 'https:// 开头的网址' },
        category_id: { type: 'number', description: '所属分类 ID' },
        description: { type: 'string', description: '一句话说明' },
        icon: { type: 'string', description: '单个符号图标' },
        color: { type: 'string', description: '#RRGGBB 颜色' },
        tags: { type: 'string', description: '标签，逗号或空格分隔，最多 10 个' },
        cover: { type: 'string', description: '封面图地址（http/https），可留空' },
        highlights: { type: 'string', description: '核心亮点，每行一条，最多 1000 字' },
        detail: { type: 'string', description: '详情页正文，Markdown 格式（## 小标题 / - 列表 / > 引用 / 表格）' },
        visible: { type: 'boolean', description: '是否显示，默认 true' },
      },
      required: ['title', 'url'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const categoryId =
        args.category_id === undefined
          ? await firstCategoryId(env)
          : requireInt(args.category_id, 'category_id', 1);
      await assertCategory(env, categoryId);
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
          requireString(args.title, 'title', 80),
          validateHttpUrl(requireString(args.url, 'url', 2000, 4)),
          optionalString(args.description, 'description', 500),
          optionalString(args.icon, 'icon', 8, '◈') || '◈',
          validateColor(args.color, '#3472a1'),
          cleanTags(args.tags),
          optionalCoverArg(args.cover),
          optionalString(args.highlights, 'highlights', 1000),
          optionalString(args.detail, 'detail', 20000),
          optionalInt(args.sort_order, 'sort_order', Number(maxRow?.n ?? 0) + 10),
          requireBool(args.visible, 'visible', true) ? 1 : 0,
        )
        .run();
      const id = Number(result.meta?.last_row_id ?? 0);
      return {
        ok: true,
        id,
        category_id: categoryId,
        title: requireString(args.title, 'title', 80),
        url: validateHttpUrl(requireString(args.url, 'url', 2000, 4)),
        detail_url: `/sites/${id}.html`,
      };
    },
  },
  {
    name: 'nav_update_link',
    title: '修改条目',
    description:
      '按 ID 修改条目的名称、网址、分类、说明、图标、颜色、标签、封面、亮点、详情正文、排序或显示状态。只传需要修改的字段。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '条目 ID' },
        title: { type: 'string' },
        url: { type: 'string' },
        category_id: { type: 'number' },
        description: { type: 'string' },
        icon: { type: 'string' },
        color: { type: 'string' },
        tags: { type: 'string' },
        cover: { type: 'string', description: '封面图地址，传空字符串表示清空' },
        highlights: { type: 'string', description: '核心亮点，每行一条' },
        detail: { type: 'string', description: '详情页正文（Markdown），最长 20000 字' },
        sort_order: { type: 'number' },
        visible: { type: 'boolean' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const id = requireInt(args.id, 'id', 1);
      const current = await env.DB.prepare('SELECT * FROM links WHERE id = ?')
        .bind(id)
        .first<LinkRow>();
      if (!current) throw new HttpError(404, `条目 ${id} 不存在`, 'not_found');
      const categoryId =
        args.category_id === undefined
          ? current.category_id
          : requireInt(args.category_id, 'category_id', 1);
      await assertCategory(env, categoryId);
      await env.DB.prepare(
        `UPDATE links
            SET category_id = ?, title = ?, url = ?, description = ?, icon = ?, color = ?,
                tags = ?, cover = ?, highlights = ?, detail = ?, sort_order = ?, visible = ?,
                updated_at = datetime('now')
          WHERE id = ?`,
      )
        .bind(
          categoryId,
          args.title === undefined ? current.title : requireString(args.title, 'title', 80),
          args.url === undefined
            ? current.url
            : validateHttpUrl(requireString(args.url, 'url', 2000, 4)),
          args.description === undefined
            ? current.description
            : optionalString(args.description, 'description', 500),
          args.icon === undefined ? current.icon : optionalString(args.icon, 'icon', 8) || '◈',
          args.color === undefined ? current.color : validateColor(args.color, current.color),
          args.tags === undefined ? current.tags : cleanTags(args.tags),
          args.cover === undefined ? current.cover : optionalCoverArg(args.cover),
          args.highlights === undefined
            ? current.highlights
            : optionalString(args.highlights, 'highlights', 1000),
          args.detail === undefined ? current.detail : optionalString(args.detail, 'detail', 20000),
          optionalInt(args.sort_order, 'sort_order', current.sort_order),
          requireBool(args.visible, 'visible', current.visible === 1) ? 1 : 0,
          id,
        )
        .run();
      await purgeSiteCache(id);
      return { ok: true, id, detail_url: `/sites/${id}.html` };
    },
  },
  {
    name: 'nav_get_link',
    title: '读取条目详情',
    description:
      '按 ID 读取一条条目的完整内容，包含详情正文（Markdown）、核心亮点与封面，用于改写或补全详情页。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: '条目 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const id = requireInt(args.id, 'id', 1);
      const link = await env.DB.prepare(
        `SELECT l.*, c.name AS category_name
           FROM links l LEFT JOIN categories c ON c.id = l.category_id
          WHERE l.id = ?`,
      )
        .bind(id)
        .first<LinkRow>();
      if (!link) throw new HttpError(404, `条目 ${id} 不存在`, 'not_found');
      return {
        ...linkSummary(link),
        cover: link.cover || '',
        highlights: link.highlights || '',
        detail: link.detail || '',
      };
    },
  },
  {
    name: 'nav_delete_link',
    title: '删除条目',
    description: '按 ID 删除一条导航条目。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: '条目 ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const id = requireInt(args.id, 'id', 1);
      const result = await env.DB.prepare('DELETE FROM links WHERE id = ?').bind(id).run();
      if (Number(result.meta?.changes ?? 0) === 0) {
        throw new HttpError(404, `条目 ${id} 不存在`, 'not_found');
      }
      await purgeSiteCache(id);
      return { ok: true, id };
    },
  },
  {
    name: 'nav_set_link_visible',
    title: '切换条目显隐',
    description: '显示或隐藏某条导航条目，隐藏后前台不再展示但数据保留。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'number', description: '条目 ID' },
        visible: { type: 'boolean', description: 'true 显示，false 隐藏' },
      },
      required: ['id', 'visible'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const id = requireInt(args.id, 'id', 1);
      const visible = requireBool(args.visible, 'visible', true) ? 1 : 0;
      const result = await env.DB.prepare(
        "UPDATE links SET visible = ?, updated_at = datetime('now') WHERE id = ?",
      )
        .bind(visible, id)
        .run();
      if (Number(result.meta?.changes ?? 0) === 0) {
        throw new HttpError(404, `条目 ${id} 不存在`, 'not_found');
      }
      await purgeSiteCache(id);
      return { ok: true, id, visible: visible === 1 };
    },
  },
  {
    name: 'nav_reorder_links',
    title: '条目排序',
    description: '按传入的 ID 顺序重排条目（每项间隔 10）。可选 category_id 限制在同一分类内排序。',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'number' }, description: '条目 ID 数组，按目标顺序排列' },
        category_id: { type: 'number', description: '可选，仅重排该分类下的条目' },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const raw = args.ids;
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > 500) {
        throw new HttpError(400, 'ids 必须是 1-500 个元素的数组', 'invalid_ids');
      }
      const ids = raw.map((value) => requireInt(value, 'ids[]', 1));
      const categoryId =
        args.category_id === undefined ? undefined : requireInt(args.category_id, 'category_id', 1);
      if (categoryId !== undefined) await assertCategory(env, categoryId);
      const statements = ids.map((id, index) =>
        categoryId === undefined
          ? env.DB.prepare(
              "UPDATE links SET sort_order = ?, updated_at = datetime('now') WHERE id = ?",
            ).bind((index + 1) * 10, id)
          : env.DB.prepare(
              "UPDATE links SET sort_order = ?, updated_at = datetime('now') WHERE id = ? AND category_id = ?",
            ).bind((index + 1) * 10, id, categoryId),
      );
      await env.DB.batch(statements);
      return { ok: true, reordered: ids.length };
    },
  },
  {
    name: 'nav_get_settings',
    title: '读取站点设置',
    description: '读取站点名称、副标题、描述与公告。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, env) => {
      const result = await env.DB.prepare('SELECT key, value FROM settings').all<{
        key: string;
        value: string;
      }>();
      const settings: Record<string, string> = {};
      for (const row of rows<{ key: string; value: string }>(result)) settings[row.key] = row.value;
      return { settings };
    },
  },
  {
    name: 'nav_update_settings',
    title: '修改站点设置',
    description: '修改站点名称、副标题、描述或首屏公告，只传需要修改的字段。',
    inputSchema: {
      type: 'object',
      properties: {
        site_title: { type: 'string', description: '站点名称，最多 60 字' },
        site_subtitle: { type: 'string', description: '副标题，最多 120 字' },
        site_description: { type: 'string', description: '站点描述，最多 200 字' },
        announcement: { type: 'string', description: '公告，最多 300 字，留空则不展示' },
      },
      additionalProperties: false,
    },
    handler: async (args, env) => {
      const statements = [];
      const updated: string[] = [];
      for (const key of SETTING_KEYS) {
        if (args[key] === undefined) continue;
        const value = optionalString(args[key], key, key === 'site_title' ? 60 : 300);
        statements.push(
          env.DB.prepare(
            'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          ).bind(key, value),
        );
        updated.push(key);
      }
      if (statements.length === 0) {
        throw new HttpError(400, `没有可更新的字段，支持：${SETTING_KEYS.join('、')}`, 'no_field');
      }
      await env.DB.batch(statements);
      return { ok: true, updated };
    },
  },
  {
    name: 'nav_list_admins',
    title: '管理员列表',
    description: '只读列出管理员账号与其角色、状态，不包含任何密码信息。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, env) => {
      const result = await env.DB.prepare(
        'SELECT id, username, display_name, role, status, created_at, updated_at FROM admins ORDER BY id ASC',
      ).all<{
        id: number;
        username: string;
        display_name: string;
        role: string;
        status: number;
        created_at: string;
        updated_at: string;
      }>();
      return {
        admins: rows<{ status: number }>(result).map((admin) => ({
          ...admin,
          status: admin.status === 1 ? 'active' : 'disabled',
        })),
      };
    },
  },
];

/* ------------------------------ JSON-RPC ------------------------------ */

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function rpcError(id: unknown, code: number, message: string) {
  return { jsonrpc: '2.0' as const, id: id ?? null, error: { code, message } };
}

function errorText(error: unknown): string {
  if (error instanceof HttpError) return error.message;
  if (error instanceof Error) {
    if (/no such table/i.test(error.message)) return `数据库表缺失：${error.message}，请执行 D1 迁移`;
    return error.message;
  }
  return String(error);
}

async function callTool(params: unknown, env: Env) {
  const body = (params ?? {}) as { name?: unknown; arguments?: unknown };
  const name = typeof body.name === 'string' ? body.name : '';
  const tool = TOOLS.find((item) => item.name === name);
  if (!tool) return { ok: false, message: `未知工具：${name || '(空)'}` };
  const args =
    body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
      ? (body.arguments as ToolArgs)
      : {};
  try {
    return { ok: true, data: await tool.handler(args, env) };
  } catch (error) {
    if (!(error instanceof HttpError)) {
      console.error(`[prism-nav] mcp tool "${name}" failed:`, error);
    }
    return { ok: false, message: errorText(error) };
  }
}

async function dispatch(message: JsonRpcMessage, env: Env) {
  const isNotification = message.id === undefined || message.id === null;
  const id = message.id ?? null;

  if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return isNotification ? null : rpcError(id, -32600, 'Invalid Request');
  }

  switch (message.method) {
    case 'initialize': {
      const requested = (message.params as { protocolVersion?: unknown } | undefined)
        ?.protocolVersion;
      const protocolVersion =
        typeof requested === 'string' && SUPPORTED_PROTOCOLS.includes(requested)
          ? requested
          : DEFAULT_PROTOCOL;
      return {
        jsonrpc: '2.0' as const,
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
          instructions:
            '这是「棱镜导航」的内容维护接口。修改前先用 nav_list_categories / nav_list_links 查看现状；删除分类会级联删除其下条目，执行前请与用户确认。',
        },
      };
    }
    case 'notifications/initialized':
    case 'notifications/cancelled':
      return null;
    case 'ping':
      return { jsonrpc: '2.0' as const, id, result: {} };
    case 'tools/list':
      return {
        jsonrpc: '2.0' as const,
        id,
        result: {
          tools: TOOLS.map((tool) => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        },
      };
    case 'tools/call': {
      const outcome = await callTool(message.params, env);
      return {
        jsonrpc: '2.0' as const,
        id,
        result: outcome.ok
          ? {
              content: [{ type: 'text', text: JSON.stringify(outcome.data, null, 2) }],
            }
          : { content: [{ type: 'text', text: `执行失败：${outcome.message}` }], isError: true },
      };
    }
    case 'resources/list':
      return { jsonrpc: '2.0' as const, id, result: { resources: [] } };
    case 'resources/templates/list':
      return { jsonrpc: '2.0' as const, id, result: { resourceTemplates: [] } };
    case 'prompts/list':
      return { jsonrpc: '2.0' as const, id, result: { prompts: [] } };
    case 'logging/setLevel':
      return { jsonrpc: '2.0' as const, id, result: {} };
    default:
      return isNotification ? null : rpcError(id, -32601, `Method not found: ${message.method}`);
  }
}

async function authorize(request: Request, env: Env): Promise<Response | null> {
  const expected = env.MCP_TOKEN ?? '';
  if (!expected) {
    return json(
      { error: 'MCP 端点未启用：请为 Worker 设置 MCP_TOKEN（Secret）后重新部署', code: 'mcp_disabled' },
      503,
    );
  }
  const header = request.headers.get('authorization') ?? '';
  const token = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    return json(
      { error: '缺少访问令牌，请使用 Authorization: Bearer <MCP_TOKEN>', code: 'unauthorized' },
      401,
      { 'WWW-Authenticate': 'Bearer' },
    );
  }
  const [given, wanted] = await Promise.all([sha256Hex(token), sha256Hex(expected)]);
  if (!equalHex(given, wanted)) {
    return json({ error: '访问令牌无效', code: 'unauthorized' }, 401, {
      'WWW-Authenticate': 'Bearer',
    });
  }
  return null;
}

export async function handleMcp(request: Request, env: Env): Promise<Response> {
  const denied = await authorize(request, env);
  if (denied) return denied;

  if (request.method === 'GET' || request.method === 'HEAD') {
    // 无状态实现不提供 SSE 长连接，客户端应使用 POST + JSON 响应
    return json(
      {
        service: SERVER_NAME,
        protocol: DEFAULT_PROTOCOL,
        transport: 'streamable-http (stateless)',
        tools: TOOLS.length,
      },
      200,
    );
  }
  if (request.method === 'DELETE') {
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': new URL(request.url).origin,
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version',
      },
    });
  }
  if (request.method !== 'POST') {
    return json({ error: '仅支持 POST', code: 'method_not_allowed' }, 405, { Allow: 'POST' });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json(rpcError(null, -32700, 'Parse error'), 400);
  }

  const batch = Array.isArray(payload);
  const messages = (batch ? payload : [payload]) as JsonRpcMessage[];
  const responses: unknown[] = [];
  for (const message of messages) {
    if (message === null || typeof message !== 'object') {
      responses.push(rpcError(null, -32600, 'Invalid Request'));
      continue;
    }
    const response = await dispatch(message, env);
    if (response) responses.push(response);
  }

  // 全部是通知（无 id）时按规范返回 202
  if (responses.length === 0) {
    return new Response(null, {
      status: 202,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const body = batch ? responses : responses[0];
  const accept = (request.headers.get('accept') ?? '').toLowerCase();
  if (!accept.includes('application/json') && accept.includes('text/event-stream')) {
    const text = `event: message\ndata: ${JSON.stringify(body)}\n\n`;
    return new Response(text, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
      },
    });
  }
  return json(body);
}
