import type { CategoryRow, Env, LinkRow } from '../types';
import { rows } from '../types';
import { fail, json, noContent, parseId } from '../lib/http';

export async function handlePublic(request: Request, env: Env, path: string): Promise<Response> {
  if (path === '/api/public/bootstrap' && request.method === 'GET') {
    const [settingsResult, categoriesResult, linksResult] = await env.DB.batch([
      env.DB.prepare('SELECT key, value FROM settings'),
      env.DB.prepare('SELECT * FROM categories WHERE visible = 1 ORDER BY sort_order ASC, id ASC'),
      env.DB.prepare('SELECT * FROM links WHERE visible = 1 ORDER BY sort_order ASC, id ASC'),
    ]);

    const site: Record<string, string> = {};
    for (const row of rows<{ key: string; value: string }>(settingsResult)) site[row.key] = row.value;

    const categories = rows<CategoryRow>(categoriesResult);
    const links = rows<LinkRow>(linksResult);
    const categoryIds = new Set(categories.map((category) => category.id));

    return json({
      site,
      categories: categories.map((category) => ({
        ...category,
        links: links.filter((link) => link.category_id === category.id),
      })),
      uncategorized: links.filter((link) => !categoryIds.has(link.category_id)),
      total: links.length,
    });
  }

  const clickMatch = path.match(/^\/api\/public\/click\/(\d+)$/);
  if (clickMatch && request.method === 'POST') {
    const id = parseId(clickMatch[1], '条目 ID');
    await env.DB.prepare('UPDATE links SET clicks = clicks + 1 WHERE id = ? AND visible = 1')
      .bind(id)
      .run();
    return noContent();
  }

  fail(404, '接口不存在', 'not_found');
}
