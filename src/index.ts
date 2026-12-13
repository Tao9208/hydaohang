import type { Env } from './types';
import { errorResponse, fail, json, noContent } from './lib/http';
import { handlePublic } from './routes/public';
import { handleAuth } from './routes/auth';
import { handleAdmin } from './routes/admin';

async function handleApi(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method === 'OPTIONS') return noContent();

  if (path === '/api/health' && request.method === 'GET') {
    return json({ ok: true, service: 'prism-nav-hub', time: new Date().toISOString() });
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
