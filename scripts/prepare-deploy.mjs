#!/usr/bin/env node
/**
 * 生成部署用配置 wrangler.deploy.jsonc
 *
 * 目的：仓库里的 wrangler.jsonc 只保留占位符，任何人部署时通过环境变量
 * （Cloudflare Builds 变量 / GitHub Actions 变量 / 本地 shell）注入自己的
 * D1 数据库 ID、库名与 Worker 名称，无需修改仓库代码。
 *
 * 可用环境变量：
 *   D1_DATABASE_ID    可选；wrangler.jsonc 仍是占位符时为必填，D1 的 Database ID（UUID）
 *   D1_DATABASE_NAME  可选，默认沿用 wrangler.jsonc 中的 prism-nav-db
 *   WORKER_NAME       可选，覆盖 Worker 名称（需与 Cloudflare 项目名一致）
 *
 * 用法：
 *   node scripts/prepare-deploy.mjs            # 本地部署，缺省不改库 ID
 *   node scripts/prepare-deploy.mjs --require-d1  # CI 部署，缺 D1 ID 直接失败
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SOURCE = resolve('wrangler.jsonc');
const TARGET = resolve('wrangler.deploy.jsonc');
const PLACEHOLDER = 'REPLACE_WITH_D1_DATABASE_ID';
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

const requireD1 = process.argv.includes('--require-d1');
const databaseId = (process.env.D1_DATABASE_ID ?? '').trim();
const databaseName = (process.env.D1_DATABASE_NAME ?? '').trim();
const workerName = (process.env.WORKER_NAME ?? '').trim();

function die(message) {
  console.error(`[prepare-deploy] ✗ ${message}`);
  process.exit(1);
}

/** 精确替换 "key": "value" 中的值，同时保留原文件注释与缩进 */
function replaceField(text, key, value) {
  const pattern = new RegExp(`("${key}"\\s*:\\s*")[^"]*(")`);
  if (!pattern.test(text)) die(`wrangler.jsonc 中找不到 "${key}" 字段`);
  return text.replace(pattern, (_match, head, tail) => `${head}${value}${tail}`);
}

let config = readFileSync(SOURCE, 'utf8');
const changes = [];
const notes = [];

if (databaseId) {
  if (!UUID.test(databaseId)) {
    die('D1_DATABASE_ID 格式不正确，应为形如 f8114a31-1130-4de0-8264-e1794ac78086 的 UUID');
  }
  config = replaceField(config, 'database_id', databaseId);
  changes.push(`database_id = ${databaseId}`);
} else if (config.includes(PLACEHOLDER)) {
  // 仓库里仍是占位符，且没有通过变量提供 ID
  if (requireD1) {
    die(
      'D1 绑定未配置：wrangler.jsonc 仍是占位符，且未提供环境变量 D1_DATABASE_ID。请在部署环境（Cloudflare Builds 变量 / GitHub Actions 变量）中填入 D1 的 Database ID。',
    );
  }
  console.warn(
    '[prepare-deploy] ⚠ 未提供 D1_DATABASE_ID，wrangler.deploy.jsonc 仍含占位符，仅可用于本地 dev。',
  );
} else {
  notes.push('沿用 wrangler.jsonc 中已配置的 database_id');
}

if (databaseName) {
  config = replaceField(config, 'database_name', databaseName);
  changes.push(`database_name = ${databaseName}`);
}

if (workerName) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(workerName)) {
    die('WORKER_NAME 只能包含字母、数字与连字符，且不超过 63 个字符');
  }
  config = replaceField(config, 'name', workerName);
  changes.push(`name = ${workerName}`);
}

const banner = `// 由 scripts/prepare-deploy.mjs 于 ${new Date().toISOString()} 自动生成，请勿提交到仓库\n`;
writeFileSync(TARGET, banner + config, 'utf8');

console.log(`[prepare-deploy] ✓ 已生成 ${TARGET}`);
if (changes.length) console.log(`[prepare-deploy]   注入项：${changes.join('；')}`);
for (const note of notes) console.log(`[prepare-deploy]   ${note}`);
