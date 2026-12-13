import type { Env, Role, SessionAdmin } from '../types';
import { randomToken, sha256Hex } from './crypto';
import { fail, getCookie } from './http';

export const SESSION_COOKIE = 'nav_session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LIMIT = 10;

export async function currentAdmin(request: Request, env: Env): Promise<SessionAdmin | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT a.id, a.username, a.display_name, a.role, a.status, s.expires_at
       FROM sessions s JOIN admins a ON a.id = s.admin_id
      WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(tokenHash, Date.now())
    .first<SessionAdmin>();
  if (!row || row.status !== 1) return null;
  return row;
}

export async function requireAdmin(request: Request, env: Env): Promise<SessionAdmin> {
  const admin = await currentAdmin(request, env);
  if (!admin) fail(401, '请先登录管理后台', 'auth_required');
  return admin;
}

export function requireRoles(admin: SessionAdmin, ...roles: Role[]): void {
  if (!roles.includes(admin.role)) fail(403, '当前账号无权执行此操作', 'forbidden');
}

export async function assertLoginAllowed(env: Env, ip: string): Promise<void> {
  // 限流是附加防护：若 login_attempts 表缺失或查询异常，降级为放行而不是让登录整体 500
  let row: { n: number } | null = null;
  try {
    row = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND success = 0 AND created_at > ?',
    )
      .bind(ip, Date.now() - LOGIN_WINDOW_MS)
      .first<{ n: number }>();
  } catch (error) {
    console.warn('[prism-nav] 登录限流不可用（请检查 login_attempts 表）：', error);
    return;
  }
  if (Number(row?.n ?? 0) >= LOGIN_LIMIT) {
    fail(429, '登录尝试次数过多，请 15 分钟后再试', 'rate_limited');
  }
}

export async function recordLoginAttempt(
  env: Env,
  ip: string,
  username: string,
  success: boolean,
): Promise<void> {
  try {
    if (success) {
      await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
      return;
    }
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO login_attempts (ip, username, success, created_at) VALUES (?, ?, 0, ?)',
      ).bind(ip, username, now),
      env.DB.prepare('DELETE FROM login_attempts WHERE created_at < ?').bind(now - 24 * 60 * 60 * 1000),
    ]);
  } catch (error) {
    console.warn('[prism-nav] 登录记录写入失败（不影响本次登录）：', error);
  }
}

export async function createSession(env: Env, adminId: number): Promise<string> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const expiresAt = Date.now() + SESSION_MAX_AGE * 1000;
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO sessions (admin_id, token_hash, expires_at) VALUES (?, ?, ?)',
    ).bind(adminId, tokenHash, expiresAt),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
  ]);
  return token;
}

export async function destroySession(request: Request, env: Env): Promise<void> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return;
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
    .bind(await sha256Hex(token))
    .run();
}
