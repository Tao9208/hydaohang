export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  // 首次部署引导创建 owner（未配置时自动跳过）
  BOOTSTRAP_ADMIN_USERNAME?: string;
  BOOTSTRAP_ADMIN_PASSWORD?: string;
  // 可选：覆盖新密码哈希的 PBKDF2 迭代次数，默认 100000（平台上限）
  PBKDF2_ITERATIONS?: string;
  // 可选：启用 /mcp 端点所需访问令牌（建议设为 Secret）
  MCP_TOKEN?: string;
}

export type Role = 'owner' | 'admin' | 'editor';

export interface AdminRow {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  status: number;
  created_at: string;
  updated_at: string;
}

export interface SessionAdmin {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  status: number;
  expires_at: number;
}

export interface CategoryRow {
  id: number;
  name: string;
  slug: string;
  description: string;
  icon: string;
  color: string;
  sort_order: number;
  visible: number;
  created_at: string;
  updated_at: string;
  link_count?: number;
}

export interface LinkRow {
  id: number;
  category_id: number;
  title: string;
  url: string;
  description: string;
  icon: string;
  color: string;
  tags: string;
  sort_order: number;
  visible: number;
  clicks: number;
  cover: string;
  highlights: string;
  detail: string;
  created_at: string;
  updated_at: string;
  category_name?: string;
  category_slug?: string;
}

export interface FriendLinkRow {
  id: number;
  name: string;
  url: string;
  description: string;
  logo: string;
  sort_order: number;
  visible: number;
  created_at: string;
  updated_at: string;
}

export function rows<T>(result: D1Result): T[] {
  return (result.results ?? []) as unknown as T[];
}
