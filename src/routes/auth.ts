import type { AdminRow, Env, Role } from '../types';
import {
  assertLoginAllowed,
  createSession,
  currentAdmin,
  destroySession,
  recordLoginAttempt,
  requireAdmin,
  SESSION_MAX_AGE,
} from '../lib/auth';
import { assertStrongPassword, hashPassword, resolveIterations, verifyPassword } from '../lib/crypto';
import { ensureBootstrapAdmin } from '../lib/bootstrap';
import {
  clearSessionCookie,
  fail,
  json,
  readJson,
  requestIp,
  requireString,
  sessionCookie,
} from '../lib/http';

// 用户不存在时也执行一次等量 PBKDF2 校验，降低用户名枚举的时间差（与当前迭代次数一致）
const DUMMY_HASH =
  'pbkdf2$100000$86e5851a9985da9d43289c385285a671$5f4bd9b9e9a384ace53eeac8c563590c2e47e9b0346e11053238f67b3ded0d85';

type AdminWithHash = AdminRow & { password_hash: string };

function publicAdmin(admin: {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  status: number;
}) {
  return {
    id: admin.id,
    username: admin.username,
    display_name: admin.display_name,
    role: admin.role,
    status: admin.status,
  };
}

export async function handleAuth(request: Request, env: Env, path: string): Promise<Response> {
  const secure = new URL(request.url).protocol === 'https:';

  if (path === '/api/auth/login' && request.method === 'POST') {
    const body = await readJson(request);
    const username = requireString(body.username, '用户名', 32, 3).toLowerCase();
    const password = requireString(body.password, '密码', 128, 1);
    const ip = requestIp(request);
    try {
      await ensureBootstrapAdmin(env);
    } catch (error) {
      console.warn('[prism-nav] 引导管理员检查失败（不影响登录）：', error);
    }
    await assertLoginAllowed(env, ip);

    const admin = await env.DB.prepare('SELECT * FROM admins WHERE lower(username) = ?')
      .bind(username)
      .first<AdminWithHash>();
    const valid = await verifyPassword(password, admin?.password_hash ?? DUMMY_HASH);

    if (!admin || !valid || admin.status !== 1) {
      await recordLoginAttempt(env, ip, username, false);
      fail(401, '用户名或密码错误', 'invalid_credentials');
    }

    const token = await createSession(env, admin.id);
    await recordLoginAttempt(env, ip, username, true);
    return json(
      { admin: publicAdmin(admin), expires_in: SESSION_MAX_AGE },
      200,
      { 'Set-Cookie': sessionCookie(token, SESSION_MAX_AGE, secure) },
    );
  }

  if (path === '/api/auth/logout' && request.method === 'POST') {
    await destroySession(request, env);
    return json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie(secure) });
  }

  if (path === '/api/auth/me' && request.method === 'GET') {
    const admin = await currentAdmin(request, env);
    return json({ admin: admin ? publicAdmin(admin) : null });
  }

  if (path === '/api/auth/password' && request.method === 'PUT') {
    const admin = await requireAdmin(request, env);
    const body = await readJson(request);
    const currentPassword = requireString(body.current_password, '当前密码', 128, 1);
    const newPassword = requireString(body.new_password, '新密码', 128, 1);

    const row = await env.DB.prepare('SELECT password_hash FROM admins WHERE id = ?')
      .bind(admin.id)
      .first<{ password_hash: string }>();
    if (!row || !(await verifyPassword(currentPassword, row.password_hash))) {
      fail(400, '当前密码不正确', 'invalid_password');
    }
    try {
      assertStrongPassword(newPassword);
    } catch (error) {
      fail(400, error instanceof Error ? error.message : '密码不符合要求', 'weak_password');
    }

    await env.DB.batch([
      env.DB.prepare("UPDATE admins SET password_hash = ?, updated_at = datetime('now') WHERE id = ?")
        .bind(await hashPassword(newPassword, resolveIterations(env.PBKDF2_ITERATIONS)), admin.id),
      env.DB.prepare('DELETE FROM sessions WHERE admin_id = ?').bind(admin.id),
    ]);
    return json({ ok: true, message: '密码已更新，请重新登录' }, 200, {
      'Set-Cookie': clearSessionCookie(secure),
    });
  }

  fail(404, '接口不存在', 'not_found');
}
