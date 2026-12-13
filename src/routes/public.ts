import type { CategoryRow, Env, FriendLinkRow, LinkRow } from '../types';
import { rows } from '../types';
import { fail, noContent, parseId } from '../lib/http';

/**
 * 公开数据接口。
 *
 * Cloudflare 免费额度有限（Worker 请求数 / D1 行读取），这里刻意做减法：
 * 1. bootstrap 走 Cache API，每个边缘节点 5 分钟内只真正查一次 D1；
 * 2. 响应带 s-maxage，浏览器与 CDN 可直接复用，刷新不必然产生 Worker 调用；
 * 3. 点击统计改为「一次会话合并上报一条」，不再每点一下打一次接口；
 * 4. 后台任何写操作成功后主动清缓存，保证改完立即生效。
 */
const BOOTSTRAP_CACHE_URL = 'https://nav-cache.internal/bootstrap/v2';

type PublicLink = { id: number; title: string; url: string; description: string };

export async function handlePublic(request: Request, env: Env, path: string): Promise<Response> {
  if (path === '/api/public/bootstrap' && request.method === 'GET') {
    const fresh = new URL(request.url).searchParams.has('fresh');
    if (!fresh) {
      const hit = await readCache();
      if (hit) {
        const response = new Response(hit.body, hit);
        response.headers.set('X-Nav-Cache', 'HIT');
        return response;
      }
    }
    const response = await buildBootstrap(env);
    if (response.ok) await writeCache(response.clone());
    return response;
  }

  // 批量点击上报：{ ids: [1,2,3] }，整段会话只发一次
  if (path === '/api/public/clicks' && request.method === 'POST') {
    const text = await request.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text || '{}');
    } catch {
      fail(400, 'JSON 格式不正确');
    }
    const raw = (parsed as { ids?: unknown })?.ids;
    if (!Array.isArray(raw)) fail(400, 'ids 必须是数组');
    const ids = [...new Set(raw.slice(0, 24).map((value) => Number(value)))]
      .filter((id) => Number.isInteger(id) && id > 0)
      .slice(0, 24);
    if (ids.length === 0) return noContent();
    const placeholders = ids.map(() => '?').join(',');
    await env.DB.prepare(
      `UPDATE links SET clicks = clicks + 1 WHERE id IN (${placeholders}) AND visible = 1`,
    )
      .bind(...ids)
      .run();
    return noContent();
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

async function buildBootstrap(env: Env): Promise<Response> {
  const [settingsResult, categoriesResult, linksResult, friendsResult] = await env.DB.batch([
    env.DB.prepare('SELECT key, value FROM settings'),
    env.DB.prepare('SELECT * FROM categories WHERE visible = 1 ORDER BY sort_order ASC, id ASC'),
    env.DB.prepare(
      'SELECT id, category_id, title, url, description FROM links WHERE visible = 1 ORDER BY sort_order ASC, id ASC',
    ),
    env.DB.prepare(
      'SELECT id, name, url, description, logo FROM friend_links WHERE visible = 1 ORDER BY sort_order ASC, id ASC',
    ),
  ]);

  const site: Record<string, string> = {};
  for (const row of rows<{ key: string; value: string }>(settingsResult)) site[row.key] = row.value;

  const categories = rows<CategoryRow>(categoriesResult);
  const links = rows<PublicLink & { category_id: number }>(linksResult);
  const friends = rows<Pick<FriendLinkRow, 'id' | 'name' | 'url' | 'description' | 'logo'>>(
    friendsResult,
  );

  const grouped = new Map<number, PublicLink[]>();
  for (const link of links) {
    const item: PublicLink = {
      id: link.id,
      title: link.title,
      url: link.url,
      description: link.description,
    };
    const list = grouped.get(link.category_id);
    if (list) list.push(item);
    else grouped.set(link.category_id, [item]);
  }

  const payload = {
    site,
    categories: categories.map((category) => ({
      id: category.id,
      name: category.name,
      slug: category.slug,
      description: category.description,
      icon: category.icon,
      color: category.color,
      links: grouped.get(category.id) ?? [],
    })),
    friends,
    total: links.length,
    generated_at: new Date().toISOString(),
  };

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // 浏览器每次回边缘校验（命中缓存时不会触发 Worker），保证后台改完最多 5 分钟可见；
      // 边缘用 CDN-Cache-Control 单独控制，避免被 Zone 的 Browser Cache TTL 覆盖成数小时。
      'Cache-Control': 'no-cache',
      'CDN-Cache-Control': 'max-age=300, stale-while-revalidate=86400',
      'X-Nav-Cache': 'MISS',
    },
  });
}

async function readCache(): Promise<Response | null> {
  try {
    return (await caches.default.match(BOOTSTRAP_CACHE_URL)) ?? null;
  } catch (error) {
    console.warn('[prism-nav] 缓存读取失败：', error);
    return null;
  }
}

async function writeCache(response: Response): Promise<void> {
  try {
    // 返回给浏览器的副本是 no-cache，存进 Cache API 的副本显式带 max-age，
    // 否则部分情况下 no-cache 响应不会被 Cache API 实质缓存，D1 就会被反复读。
    const cached = new Response(response.body, response);
    cached.headers.set('Cache-Control', 'public, max-age=300');
    await caches.default.put(BOOTSTRAP_CACHE_URL, cached);
  } catch (error) {
    console.warn('[prism-nav] 缓存写入失败：', error);
  }
}

/** 后台写操作后清掉公开数据缓存，避免改完要等 5 分钟才生效 */
export async function purgeBootstrapCache(): Promise<void> {
  try {
    await caches.default.delete(BOOTSTRAP_CACHE_URL);
  } catch (error) {
    console.warn('[prism-nav] 缓存清理失败：', error);
  }
}
