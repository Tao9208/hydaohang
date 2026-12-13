const encoder = new TextEncoder();
const ITERATIONS = 150_000;
const MIN_ITERATIONS = 10_000;
const MAX_ITERATIONS = 1_000_000;

/**
 * 新密码哈希使用的 PBKDF2 迭代次数。
 * Workers 免费计划单次请求 CPU 上限 10ms，若登录报 1102 / CPU 超限，
 * 可设置环境变量 PBKDF2_ITERATIONS=10000 降低开销；已有哈希按自身记录值校验，不受影响。
 */
export function resolveIterations(value?: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < MIN_ITERATIONS || parsed > MAX_ITERATIONS) {
    return ITERATIONS;
  }
  return parsed;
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
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) return false;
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
