const encoder = new TextEncoder();
// Cloudflare Workers 的 WebCrypto 对 PBKDF2 迭代次数有硬上限：超过 100000 会抛
// NotSupportedError（Pbkdf2 failed: iteration counts above 100000 are not supported），
// 因此这里把默认值设为平台允许的最大值，而不是常见的 15 万 / 60 万。
const ITERATIONS = 100_000;
export const MAX_SUPPORTED_ITERATIONS = 100_000;
const MIN_ITERATIONS = 10_000;
const MAX_ITERATIONS = MAX_SUPPORTED_ITERATIONS;

/**
 * 新密码哈希使用的 PBKDF2 迭代次数。
 * 如需更低开销（免费计划 CPU 紧张），可设置环境变量 PBKDF2_ITERATIONS=10000；
 * 超过 10 万会被平台拒绝，这里统一夹到上限内。已有哈希按自身记录值校验。
 */
export function resolveIterations(value?: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_ITERATIONS || parsed > MAX_ITERATIONS) {
    return ITERATIONS;
  }
  return parsed;
}

/** 读取哈希里记录的迭代次数，无法解析时返回 0 */
export function storedIterations(stored: string): number {
  const iterations = Number(stored.split('$')[1]);
  return Number.isInteger(iterations) ? iterations : 0;
}

function toHex(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

function fromHex(hex: string): Uint8Array {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0) throw new Error('invalid hex');
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    key,
    256,
  );
  return toHex(bits);
}

export async function hashPassword(password: string, iterations = ITERATIONS): Promise<string> {
  const strong = resolveIterations(String(iterations));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${strong}$${toHex(salt)}$${await derive(password, salt, strong)}`;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algorithm, iterationText, saltHex, hashHex] = stored.split('$');
  if (algorithm !== 'pbkdf2' || !saltHex || !hashHex) return false;
  const iterations = Number(iterationText);
  if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS) return false;
  // 旧版本用 15 万次生成过哈希，Workers 无法校验（平台上限 10 万）：直接判为不匹配，
  // 由迁移脚本或引导逻辑换成 10 万次的哈希，避免抛异常导致登录 500。
  if (iterations > MAX_SUPPORTED_ITERATIONS) return false;
  let salt: Uint8Array;
  try {
    salt = fromHex(saltHex);
  } catch {
    return false;
  }
  const candidate = await derive(password, salt, iterations);
  return timingSafeEqualHex(candidate, hashHex.toLowerCase());
}

export function assertStrongPassword(password: string): void {
  if (password.length < 10 || password.length > 128) {
    throw new Error('密码长度需在 10-128 位之间');
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new Error('密码需同时包含字母和数字');
  }
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return toHex(digest);
}

export function randomToken(bytes = 32): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}
