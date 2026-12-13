import type { Env } from './types';
import { errorResponse, fail, json, noContent } from './lib/http';
import { resolveIterations } from './lib/crypto';
import { handlePublic } from './routes/public';
import { handleAuth } from './routes/auth';
import { handleAdmin } from './routes/admin';
import { handleMcp } from './routes/mcp';
import { handleSite } from './routes/site';

const REQUIRED_TABLES = [
  'admins',
  'sessions',
  'categories',
  'links',
  'settings',
  'login_attempts',
  'friend_links',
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
    const payload: Record<string, unknown> = {
      ok: ready,
      service: 'prism-nav-hub',
      time: new Date().toISOString(),
      database,
      tables,
      mcp: Boolean(env.MCP_TOKEN),
    };

    // ?probe=1：诊断用，逐项检查 D1 读写与 WebCrypto 能力（PBKDF2 迭代次数）
    if (new URL(request.url).searchParams.has('probe')) {
      const iterations = resolveIterations(env.PBKDF2_ITERATIONS);
      const probe: Record<string, unknown> = { iterations };
      try {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('probe'));
        probe.sha256 = new Uint8Array(digest).length === 32 ? 'ok' : 'unexpected';
      } catch (error) {
        probe.sha256 = `fail: ${String(error)}`;
      }
      try {
        const key = await crypto.subtle.importKey(
          'raw',
          new TextEncoder().encode('probe'),
          'PBKDF2',
          false,
          ['deriveBits'],
        );
        const started = Date.now();
        await crypto.subtle.deriveBits(
          { name: 'PBKDF2', salt: new Uint8Array(16), iterations, hash: 'SHA-256' },
          key,
          256,
        );
        probe.pbkdf2 = { ok: true, ms: Date.now() - started };
      } catch (error) {
        probe.pbkdf2 = { ok: false, error: String(error) };
      }
      try {
        const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM admins').first<{ n: number }>();
        probe.admins = Number(row?.n ?? 0);
      } catch (error) {
        probe.admins = `fail: ${String(error)}`;
      }
      payload.probe = probe;
    }

    return json(payload, ready ? 200 : 503);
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
      // 内置 MCP 服务：供 WorkBuddy 等 AI 客户端维护站点内容（Bearer 令牌鉴权，无 Cookie）
      if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) {
        return await handleMcp(request, env);
      }
      if (url.pathname.startsWith('/api/')) {
        // CSRF 基础防护：带 Origin 的跨站写请求直接拒绝
        const origin = request.headers.get('origin');
        if (request.method !== 'GET' && request.method !== 'HEAD' && origin && origin !== url.origin) {
          return json({ error: '跨站请求被拒绝', code: 'bad_origin' }, 403);
        }
        return await handleApi(request, env, url.pathname);
      }
      // 站点详情页：服务端渲染 + 边缘缓存（/sites/1001 与 /sites/1001.html 等价）
      if (url.pathname === '/sites' || url.pathname.startsWith('/sites/')) {
        return await handleSite(request, env, url.pathname);
      }
      return await env.ASSETS.fetch(request);
    } catch (error) {
      return errorResponse(error);
    }
  },
} satisfies ExportedHandler<Env>;
