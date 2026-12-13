import type { Role } from '../types';

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export function fail(status: number, message: string, code?: string): never {
  throw new HttpError(status, message, code);
}

export function json(data: unknown, status = 200, headers: HeadersInit = {}): Response {
  const h = new Headers(headers);
  h.set('Content-Type', 'application/json; charset=utf-8');
  h.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers: h });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > 64 * 1024) fail(413, '请求体过大');
  const text = await request.text();
  if (text.length > 64 * 1024) fail(413, '请求体过大');
  if (!text.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail(400, '请求体必须是 JSON 对象');
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    fail(400, 'JSON 格式不正确');
  }
}

export function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

export function sessionCookie(token: string, maxAge: number, secure: boolean): string {
  return [
    `nav_session=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${maxAge}`,
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function clearSessionCookie(secure: boolean): string {
  return [
    'nav_session=',
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=0',
    secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

export function requestIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return json({ error: error.message, code: error.code ?? 'request_error' }, error.status);
  }
  console.error('[prism-nav] unexpected error:', error);
  return json({ error: '服务器内部错误', code: 'internal_error' }, 500);
}

export function parseId(raw: string | undefined, name = 'ID'): number {
  const id = Number(raw);
  if (!raw || !Number.isInteger(id) || id <= 0) fail(400, `${name} 无效`);
  return id;
}

export function requireString(value: unknown, name: string, max = 200, min = 1): string {
  if (typeof value !== 'string') fail(400, `${name} 必须是字符串`);
  const s = value.trim();
  if (s.length < min || s.length > max) fail(400, `${name} 长度需在 ${min}-${max} 之间`);
  return s;
}

export function optionalString(value: unknown, name: string, max = 500, fallback = ''): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string') fail(400, `${name} 必须是字符串`);
  const s = value.trim();
  if (s.length > max) fail(400, `${name} 不能超过 ${max} 个字符`);
  return s;
}

export function requireInt(value: unknown, name: string, min = 0, max = 2_000_000_000): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    fail(400, `${name} 必须是 ${min}-${max} 之间的整数`);
  }
  return value;
}

export function optionalInt(value: unknown, name: string, fallback: number, min = 0, max = 2_000_000_000): number {
  if (value === undefined || value === null || value === '') return fallback;
  return requireInt(value, name, min, max);
}

export function requireBool(value: unknown, name: string, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1') return true;
  if (value === 0 || value === '0') return false;
  fail(400, `${name} 必须是布尔值`);
}

export function requireRole(value: unknown): Role {
  if (value !== 'owner' && value !== 'admin' && value !== 'editor') {
    fail(400, '角色只能是 owner / admin / editor');
  }
  return value;
}

export function validateColor(value: unknown, fallback: string): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value)) {
    fail(400, '颜色必须是 #RRGGBB 格式');
  }
  return value;
}

export function validateHttpUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') fail(400, '链接仅支持 http/https');
    return url.href;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    fail(400, '链接格式不正确，请包含 https://');
  }
}

export function cleanTags(value: unknown): string {
  const raw = optionalString(value, '标签', 300);
  const tags = raw
    .split(/[,，\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 10)
    .map((tag) => tag.slice(0, 20));
  return tags.join(',');
}
