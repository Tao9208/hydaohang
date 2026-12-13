import type { Env } from './types';
import { errorResponse, fail, json, noContent } from './lib/http';
import { handlePublic } from './routes/public';
import { handleAuth } from './routes/auth';
import { handleAdmin } from './routes/admin';

const REQUIRED_TABLES = [
  'admins',
  'sessions',
  'categories',
  'links',
  'settings',
  'login_attempts',
] as const;

async function handleApi(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method === 'OPTIONS') return noContent();

  if (path === '/api/health' && request.method === 'GET') {
    // 就绪检查：暴露必需表是否建齐，便于部署后立刻发现迁移遗漏
    const tables: Record<string, boolean> = {};
    let database = 'ok';
    try {
      const result = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{
        name: string;
      }>();
      const names = new Set((result.results ?? []).map((row) => row.name));
      for (const table of REQUIRED_TABLES) tables[table] = names.has(table);
    } catch (error) {
      database = 'unreachable';
      console.error('[prism-nav] health 数据库检查失败：', error);
    }
    const ready = database === 'ok' && REQUIRED_TABLES.every((table) => tables[table]);
    return json(
      {
        ok: ready,
        service: 'prism-nav-hub',
        time: new Date().toISOString(),
        database,
        tables,
      },
      ready ? 200 : 503,
    );
  }
  if (path.startsWith('/api/public/')) return handlePublic(request, env, path);
  if (path.startsWith('/api/auth/')) return handleAuth(request, env, path);
  if (path.startsWith('/api/admin/')) return handleAdmin(request, env, path);
  return fail(404, '接口不存在', 'not_found');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) {
        // CSRF 基础防护：带 Origin 的跨站写请求直接拒绝
        const origin = request.headers.get('origin');
        if (request.method !== 'GET' && request.method !== 'HEAD' && origin && origin !== url.origin) {
          return json({ error: '跨站请求被拒绝', code: 'bad_origin' }, 403);
        }
        return await handleApi(request, env, url.pathname);
      }
      return await env.ASSETS.fetch(request);
    } catch (error) {
      return errorResponse(error);
    }
  },
} satisfies ExportedHandler<Env>;
