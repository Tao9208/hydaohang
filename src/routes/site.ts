import type { Env, LinkRow } from '../types';
import { rows } from '../types';
import { renderMarkdown } from '../lib/markdown';

/**
 * 站点详情页（服务端渲染）。
 *
 * 为什么不用前端 SPA 渲染：
 * 1. 详情页要能被搜索引擎和分享卡片直接读到正文，SSR 才有 title / description / OG；
 * 2. 首屏不需要额外 API 往返，弱网下体验更稳；
 * 3. 渲染结果写进 Cache API，重复访问不消耗 D1 读取。
 *
 * 路由：/sites/{id} 与 /sites/{id}.html（与主流导航站的 URL 形态一致）。
 * 后台改条目后会调用 purgeSiteCache(id)，保证改完即生效。
 */

// 模板结构变更时递增版本号，避免部署后仍命中旧模板的缓存
const CACHE_ORIGIN = 'https://nav-cache.internal/site/v3/';

type DetailLink = LinkRow & { category_name: string | null; category_slug: string | null };

type SiteSettings = Record<string, string>;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

const TINTS = ['#09568a', '#3472a1', '#2b7a78', '#5f8f6a', '#7a5ea8', '#a86b8a', '#b07a3d', '#4a7c94', '#6d6f9f', '#3d8f8a'];

function hashOf(text: string): number {
  let hash = 0;
  for (const char of text) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return hash;
}

function tintOf(title: string): string {
  return TINTS[hashOf(title) % TINTS.length];
}

function avatarOf(title: string): string {
  const text = String(title || '?').trim();
  const latin = text.match(/[A-Za-z0-9]/);
  return (latin ? latin[0] : text.slice(0, 1)).toUpperCase();
}

function safeColor(value: string, fallback: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

function safeCover(value: string): string {
  return /^https?:\/\//i.test(value.trim()) ? value.trim() : '';
}

function formatDate(value: string): string {
  // D1 里存的是 datetime('now') 的 UTC 文本，直接取日期段，避免边缘节点时区差异
  const matched = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return matched ? `${matched[1]}-${matched[2]}-${matched[3]}` : '';
}

function tagList(tags: string): string[] {
  return tags
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 10);
}

function splitHighlights(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12);
}

/** 把 Markdown 压成纯文本，用于在描述过短时补充 meta description */
function plainText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ') // 表格整行丢弃，避免分隔线混进摘要
    .replace(/^\s*[-:|\s]{3,}$/gm, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^[>\-*+]\s+/gm, '')
    .replace(/^\d+[.)]\s+/gm, '')
    .replace(/[|*`_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 取正文第一个普通段落，作为 meta description 的补充 */
function firstParagraph(markdown: string): string {
  for (const block of markdown.split(/\n\s*\n/)) {
    const text = block.trim();
    if (!text) continue;
    if (/^(#{1,6}\s|[|>]|[-*+]\s|\d+[.)]\s|```)/.test(text)) continue;
    const plain = plainText(text);
    if (plain.length >= 20) return plain.slice(0, 160);
  }
  return '';
}

function buildDescription(link: DetailLink): string {
  const base = (link.description || '').trim();
  if (base.length >= 30) return base;
  const fromDetail = firstParagraph(link.detail || '');
  if (fromDetail.length > base.length + 5) return fromDetail;
  return base || `${link.title} 的介绍、功能与使用入口`;
}

export async function handleSite(request: Request, env: Env, path: string): Promise<Response> {
  const match = path.match(/^\/sites\/(\d{1,10})(?:\.html)?\/?$/);
  if (!match) return notFoundPage('页面不存在');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
  }

  const id = Number(match[1]);
  const url = new URL(request.url);
  const cacheKey = `${CACHE_ORIGIN}${id}`;

  if (!url.searchParams.has('fresh')) {
    const cached = await readCache(cacheKey);
    if (cached) {
      const hit = new Response(cached.body, cached);
      hit.headers.set('X-Site-Cache', 'HIT');
      return hit;
    }
  }

  const link = await env.DB.prepare(
    `SELECT l.*, c.name AS category_name, c.slug AS category_slug
       FROM links l LEFT JOIN categories c ON c.id = l.category_id
      WHERE l.id = ? AND l.visible = 1 AND COALESCE(c.visible, 1) = 1`,
  )
    .bind(id)
    .first<DetailLink>();
  if (!link) return notFoundPage('这个站点不存在或已下架');

  const [relatedResult, settingsResult, friendsResult] = await env.DB.batch([
    env.DB.prepare(
      `SELECT id, title, description FROM links
        WHERE category_id = ? AND id <> ? AND visible = 1
        ORDER BY clicks DESC, sort_order ASC, id ASC LIMIT 8`,
    ).bind(link.category_id, link.id),
    env.DB.prepare('SELECT key, value FROM settings'),
    env.DB.prepare(
      'SELECT name, url FROM friend_links WHERE visible = 1 ORDER BY sort_order ASC, id ASC LIMIT 20',
    ),
  ]);

  const settings: SiteSettings = {};
  for (const row of rows<{ key: string; value: string }>(settingsResult)) {
    settings[row.key] = row.value;
  }

  const html = renderDetailPage({
    origin: url.origin,
    link,
    related: rows<{ id: number; title: string; description: string }>(relatedResult),
    settings,
    friends: rows<{ name: string; url: string }>(friendsResult),
  });

  const response = new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // 与 bootstrap 同策略：浏览器每次回边缘校验，边缘缓存 10 分钟。
      // 不用 public/max-age，是为了避开 Zone 的 Browser Cache TTL 把页面放大成数小时。
      'Cache-Control': 'no-cache',
      'CDN-Cache-Control': 'max-age=600, stale-while-revalidate=86400',
      'X-Content-Type-Options': 'nosniff',
      'X-Site-Cache': 'MISS',
    },
  });
  await writeCache(cacheKey, response.clone());
  return response;
}

/** 后台改动条目后清掉对应详情页缓存 */
export async function purgeSiteCache(id: number): Promise<void> {
  if (!Number.isInteger(id) || id <= 0) return;
  try {
    await caches.default.delete(`${CACHE_ORIGIN}${id}`);
  } catch (error) {
    console.warn('[prism-nav] 详情页缓存清理失败：', error);
  }
}

async function readCache(key: string): Promise<Response | null> {
  try {
    return (await caches.default.match(key)) ?? null;
  } catch {
    return null;
  }
}

async function writeCache(key: string, response: Response): Promise<void> {
  try {
    // 客户端拿 no-cache（每次回边缘校验），缓存副本用可缓存头，保证 Cache API 真的存下来
    const cached = new Response(response.body, response);
    cached.headers.set('Cache-Control', 'public, max-age=600');
    await caches.default.put(key, cached);
  } catch (error) {
    console.warn('[prism-nav] 详情页缓存写入失败：', error);
  }
}

/* ------------------------------ 页面模板 ------------------------------ */

function renderDetailPage({
  origin,
  link,
  related,
  settings,
  friends,
}: {
  origin: string;
  link: DetailLink;
  related: { id: number; title: string; description: string }[];
  settings: SiteSettings;
  friends: { name: string; url: string }[];
}): string {
  const siteTitle = settings.site_title || '混元导航';
  const siteDesc = settings.site_description || '';
  const title = link.title;
  const description = buildDescription(link);
  const snippet = description.length > 150 ? `${description.slice(0, 150)}…` : description;
  const categoryName = link.category_name || '未分类';
  const heroDesc = link.description || `${categoryName}收录的站点，点击右侧按钮可直接访问官网。`;
  const categorySlug = link.category_slug || '';
  const tint = safeColor(link.color, tintOf(title));
  const cover = safeCover(link.cover);
  const highlights = splitHighlights(link.highlights);
  const tags = tagList(link.tags).filter((tag) => tag !== categoryName);
  const body = renderMarkdown(link.detail);
  const canonical = `${origin}/sites/${link.id}.html`;
  // 标题优先用一句话简介（短、稳定）；没有简介时才退回正文首段的截断版本
  const titleSuffix = ((link.description || '').trim() || description).slice(0, 70);

  const breadcrumb = `<nav class="detail-crumb" aria-label="面包屑">
      <a href="/">首页</a><span aria-hidden="true">/</span>
      ${categorySlug ? `<a href="/?cat=${esc(categorySlug)}">${esc(categoryName)}</a><span aria-hidden="true">/</span>` : `<span>${esc(categoryName)}</span><span aria-hidden="true">/</span>`}
      <span aria-current="page">${esc(title)}</span>
    </nav>`;

  const hero = `<section class="detail-hero">
    <div class="detail-hero__top">
      <div class="detail-avatar" style="--item-color:${esc(tint)}" aria-hidden="true">${esc(avatarOf(title))}</div>
      <div class="detail-hero__meta">
        <h1 class="detail-hero__title">${esc(title)}</h1>
        <p class="detail-hero__desc">${esc(heroDesc)}</p>
        <div class="detail-chips">
          ${categorySlug ? `<a class="detail-chip" href="/?cat=${esc(categorySlug)}">${esc(categoryName)}</a>` : `<span class="detail-chip">${esc(categoryName)}</span>`}
          ${tags.map((tag) => `<span class="detail-chip detail-chip--soft">${esc(tag)}</span>`).join('')}
        </div>
      </div>
      <div class="detail-actions">
        <a class="btn btn-primary detail-visit" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer nofollow" data-track="${link.id}">访问官网 <span aria-hidden="true">↗</span></a>
      </div>
    </div>
    ${cover ? `<div class="detail-cover"><img src="${esc(cover)}" alt="${esc(title)} 界面预览" loading="lazy" decoding="async" /></div>` : ''}
    ${
      highlights.length
        ? `<ul class="detail-highlights">${highlights
            .map((item) => `<li><span aria-hidden="true">✦</span>${esc(item)}</li>`)
            .join('')}</ul>`
        : ''
    }
  </section>`;

  const article = `<article class="detail-article md">
    ${body || `<div class="detail-empty">
      <div class="detail-empty__icon" aria-hidden="true">✎</div>
      <h2>详情整理中</h2>
      <p>这个站点还没有补充详细介绍。你可以先通过右侧「访问官网」直达，或进入后台补充简介、亮点与介绍正文。</p>
    </div>`}
  </article>`;

  const metaList = `<div class="detail-panel">
    <h2 class="detail-panel__title">站点信息</h2>
    <dl class="detail-meta">
      <div><dt>分类</dt><dd>${esc(categoryName)}</dd></div>
      <div><dt>访问次数</dt><dd>${Number(link.clicks || 0)}</dd></div>
      ${formatDate(link.created_at) ? `<div><dt>收录时间</dt><dd>${esc(formatDate(link.created_at))}</dd></div>` : ''}
      <div><dt>官网</dt><dd class="detail-meta__url">${esc(link.url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</dd></div>
    </dl>
  </div>`;

  const recPanel = related.length
    ? `<div class="detail-panel">
      <h2 class="detail-panel__title">同类推荐</h2>
      <div class="detail-rec">
        ${related
          .map(
            (item) => `<a class="detail-rec__item" href="/sites/${item.id}.html" style="--item-color:${tintOf(item.title)}">
              <span class="detail-rec__avatar" aria-hidden="true">${esc(avatarOf(item.title))}</span>
              <span class="detail-rec__body">
                <span class="detail-rec__title">${esc(item.title)}</span>
                <span class="detail-rec__desc">${esc(item.description || '查看详情')}</span>
              </span>
            </a>`,
          )
          .join('')}
      </div>
    </div>`
    : '';

  const visibleFriends = friends.slice(0, 12);

  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#fbf8f1" />
  <title>${esc(title)} - ${esc(titleSuffix)} | ${esc(siteTitle)}</title>
  <meta name="description" content="${esc(snippet)}" />
  <link rel="canonical" href="${esc(canonical)}" />
  <meta property="og:type" content="article" />
  <meta property="og:site_name" content="${esc(siteTitle)}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(snippet)}" />
  <meta property="og:url" content="${esc(canonical)}" />
  ${cover ? `<meta property="og:image" content="${esc(cover)}" />` : ''}
  <meta name="twitter:card" content="summary" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="/styles.css" />
  <script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: title,
    url: link.url,
    description,
    applicationCategory: 'WebApplication',
    operatingSystem: 'Web',
  }).replace(/</g, '\\u003c')}</script>
  <script>
    (function () {
      try {
        var saved = localStorage.getItem('prism-theme');
        var dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        var theme = saved || (dark ? 'dark' : 'light');
        document.documentElement.dataset.theme = theme;
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta && theme === 'dark') meta.setAttribute('content', '#0c151b');
      } catch (e) {}
    })();
  </script>
</head>
<body class="page-detail">
  <header class="site-header">
    <div class="site-header__inner">
      <a class="logo" href="/">
        <span class="logo__mark" aria-hidden="true">✦</span>
        <span class="logo__text">
          <span class="logo__name">${esc(siteTitle)}</span>
          <span class="logo__sub">Navigation</span>
        </span>
      </a>
      <form class="header-search" action="/" method="get" role="search">
        <span class="header-search__icon" aria-hidden="true">⌕</span>
        <input type="search" name="q" autocomplete="off" placeholder="搜索工具、类别或网址…" aria-label="搜索站点" />
      </form>
      <div class="header-actions">
        <button class="icon-btn" type="button" data-theme-toggle aria-label="切换深浅主题" title="切换深浅主题">◐</button>
        <a class="btn btn-outline" href="/admin">管理</a>
      </div>
    </div>
  </header>

  <main class="detail-wrap">
    ${breadcrumb}
    ${hero}
    <div class="detail-layout">
      ${article}
      <aside class="detail-aside">
        ${recPanel}
        ${metaList}
      </aside>
    </div>

    <footer class="site-footer">
      ${
        visibleFriends.length
          ? `<div class="friend-links">
        <span class="friend-links__label">友情链接</span>
        ${visibleFriends.map((friend) => `<a href="${esc(friend.url)}" target="_blank" rel="noopener noreferrer">${esc(friend.name)}</a>`).join('')}
      </div>`
          : ''
      }
      <div class="site-footer__meta">
        <span>${esc(siteDesc)}</span>
        <span><a href="/">返回目录</a></span>
        <span>Edge by Cloudflare Workers</span>
      </div>
    </footer>
  </main>

  <script>
    (function () {
      var id = ${JSON.stringify(link.id)};
      document.addEventListener('click', function (event) {
        var toggle = event.target.closest('[data-theme-toggle]');
        if (toggle) {
          var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
          document.documentElement.dataset.theme = next;
          var meta = document.querySelector('meta[name="theme-color"]');
          if (meta) meta.setAttribute('content', next === 'dark' ? '#0c151b' : '#fbf8f1');
          try { localStorage.setItem('prism-theme', next); } catch (e) {}
          return;
        }
        var visit = event.target.closest('[data-track]');
        if (visit) {
          try {
            var payload = JSON.stringify({ ids: [id] });
            if (navigator.sendBeacon) {
              navigator.sendBeacon('/api/public/clicks', new Blob([payload], { type: 'application/json' }));
            } else {
              fetch('/api/public/clicks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true });
            }
          } catch (e) {}
        }
      });
    })();
  </script>
</body>
</html>`;
}

function notFoundPage(message: string): Response {
  const html = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(message)} | 混元导航</title>
  <meta name="robots" content="noindex" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="stylesheet" href="/styles.css" />
</head>
<body class="page-detail">
  <main class="detail-wrap">
    <div class="detail-empty detail-empty--page">
      <div class="detail-empty__icon" aria-hidden="true">◌</div>
      <h1>${esc(message)}</h1>
      <p>链接可能已失效，或者该站点已被移出目录。</p>
      <p><a class="btn btn-primary" href="/">返回导航首页</a></p>
    </div>
  </main>
</body>
</html>`;
  return new Response(html, {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
