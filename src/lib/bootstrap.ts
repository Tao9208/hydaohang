import type { Env } from '../types';
import {
  MAX_SUPPORTED_ITERATIONS,
  assertStrongPassword,
  hashPassword,
  resolveIterations,
  storedIterations,
} from './crypto';

/**
 * 部署引导：
 *  1) admins 表为空时，用部署环境变量创建一个 owner 账号；
 *  2) 若该用户名已存在但哈希迭代次数超过 Workers 上限（旧版 15 万次），
 *     按当前配置重写哈希，避免“平台不支持该迭代次数”导致永远登录失败。
 *
 * 需要的变量：
 *   BOOTSTRAP_ADMIN_USERNAME  用户名，3-32 位字母/数字/下划线/连字符
 *   BOOTSTRAP_ADMIN_PASSWORD  密码，10-128 位且同时含字母与数字（务必设为 Secret）
 *
 * 未配置密码时立即返回，不产生任何查询。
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

  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n,
            MAX(CASE WHEN lower(username) = ? THEN password_hash END) AS hash
       FROM admins`,
  )
    .bind(username)
    .first<{ n: number; hash: string | null }>();

  const total = Number(row?.n ?? 0);
  const iterations = resolveIterations(env.PBKDF2_ITERATIONS);

  if (total === 0) {
    const hash = await hashPassword(password, iterations);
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

  const existingHash = row?.hash ?? '';
  if (existingHash && storedIterations(existingHash) > MAX_SUPPORTED_ITERATIONS) {
    const hash = await hashPassword(password, iterations);
    await env.DB.prepare(
      "UPDATE admins SET password_hash = ?, updated_at = datetime('now') WHERE lower(username) = ?",
    )
      .bind(hash, username)
      .run();
    console.log(`[prism-nav] 已用 ${iterations} 次迭代重写 ${username} 的密码哈希（原哈希超出平台上限）`);
    return true;
  }

  return false;
}
