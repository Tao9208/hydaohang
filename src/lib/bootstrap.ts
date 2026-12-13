import type { Env } from '../types';
import { assertStrongPassword, hashPassword, resolveIterations } from './crypto';

/**
 * 首次部署引导：当 admins 表为空时，用部署环境变量创建一个 owner 账号。
 * 这样部署者无需进 D1 控制台手工粘贴 SQL 种子。
 *
 * 需要的变量：
 *   BOOTSTRAP_ADMIN_USERNAME  用户名，3-32 位字母/数字/下划线/连字符
 *   BOOTSTRAP_ADMIN_PASSWORD  密码，10-128 位且同时含字母与数字（建议设为 Secret）
 *
 * 未配置变量或已存在账号时立即返回，不产生额外查询开销。
 */
export async function ensureBootstrapAdmin(env: Env): Promise<boolean> {
  const password = env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  if (!password) return false;

  const username = (env.BOOTSTRAP_ADMIN_USERNAME ?? 'admin').trim().toLowerCase();
  if (!/^[a-z0-9_-]{3,32}$/.test(username)) {
    console.warn('[prism-nav] BOOTSTRAP_ADMIN_USERNAME 不合法，已跳过引导创建');
    return false;
  }
  try {
    assertStrongPassword(password);
  } catch {
    console.warn('[prism-nav] BOOTSTRAP_ADMIN_PASSWORD 不满足强度要求，已跳过引导创建');
    return false;
  }

  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM admins').first<{ n: number }>();
  if (Number(row?.n ?? 0) > 0) return false;

  const hash = await hashPassword(password, resolveIterations(env.PBKDF2_ITERATIONS));
  const result = await env.DB.prepare(
    `INSERT OR IGNORE INTO admins (username, display_name, password_hash, role, status)
     VALUES (?, ?, ?, 'owner', 1)`,
  )
    .bind(username, username, hash)
    .run();

  const created = Number(result.meta?.changes ?? 0) > 0;
  if (created) console.log(`[prism-nav] 已根据环境变量创建初始所有者账号：${username}`);
  return created;
}
