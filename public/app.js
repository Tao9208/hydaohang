/* 混元导航 · 单文件前端应用（无构建步骤）
   设计：Apple 流体交互参数（sheet: damping 0.8 / response 0.3s；普通 UI: damping 1.0）
   配色：Cindy萬「北斋浮世绘蓝」语义令牌，见 styles.css */

const app = document.getElementById('app');
const toastStack = document.getElementById('toast-stack');
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  admin: null,
  site: {},
  categories: [],
  friends: [],
  activeCategory: 'all',
  search: '',
  adminTab: 'dashboard',
  adminData: {},
  adminQuery: '',
  dirty: false,
};

const TABS = [
  { id: 'dashboard', label: '概览', icon: '◫' },
  { id: 'links', label: '导航条目', icon: '◇' },
  { id: 'categories', label: '分类', icon: '▤' },
  { id: 'friends', label: '友情链接', icon: '⇄' },
  { id: 'admins', label: '管理员', icon: '◎' },
  { id: 'settings', label: '站点设置', icon: '⚙' },
];
const ROLE_LABEL = { owner: '所有者', admin: '管理员', editor: '编辑' };

/* ------------------------------ 基础工具 ------------------------------ */

const esc = (value = '') =>
  String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);

function toast(message, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast${type === 'error' ? ' toast--error' : ''}`;
  el.textContent = message;
  toastStack.appendChild(el);
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 280);
  }, 2800);
}

/* 点击统计合并上报：一次会话最多产生 1-2 次请求，避免每点一下就调用 Worker */
const pendingClicks = new Set();
let clickTimer = 0;
let searchTimer = 0;

function queueClick(id) {
  const numeric = Number(id);
  if (Number.isInteger(numeric) && numeric > 0) pendingClicks.add(numeric);
  clearTimeout(clickTimer);
  clickTimer = setTimeout(flushClicks, 4000);
}

function flushClicks() {
  clearTimeout(clickTimer);
  if (!pendingClicks.size) return;
  const ids = [...pendingClicks].slice(0, 24);
  pendingClicks.clear();
  const payload = JSON.stringify({ ids });
  try {
    if (navigator.sendBeacon) {
      navigator.sendBeacon('/api/public/clicks', new Blob([payload], { type: 'application/json' }));
      return;
    }
    fetch('/api/public/clicks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    /* 统计失败不影响使用 */
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushClicks();
});
window.addEventListener('pagehide', flushClicks);

function isAdminPath() {
  const path = location.pathname.replace(/\/$/, '');
  return path === '/admin' || path.startsWith('/admin/');
}

function currentTab() {
  const hash = location.hash.replace(/^#\/?/, '');
  return TABS.some((tab) => tab.id === hash) ? hash : 'dashboard';
}

async function api(path, { method = 'GET', body, cache } = {}) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache,
  });
  if (response.status === 204) return null;
  let payload = null;
  try { payload = await response.json(); } catch { /* 空响应 */ }
  if (!response.ok) {
    if (response.status === 401 && path.startsWith('/api/admin/')) {
      state.admin = null;
      renderLogin();
    }
    throw new Error(payload?.error || `请求失败 (${response.status})`);
  }
  return payload;
}

/* Apple 弹簧映射：damping ratio + response time → WAAPI 关键帧 */
function springFrames(from, to, {
  response = 0.3,
  damping = 0.8,
  duration = 0.55,
  fps = 60,
  fromOpacity = 0,
  toOpacity = 1,
} = {}) {
  const w0 = (2 * Math.PI) / response;
  const zeta = damping;
  const wd = w0 * Math.sqrt(Math.max(1e-6, 1 - zeta * zeta));
  const steps = Math.max(2, Math.round(duration * fps));
  const frames = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * duration;
    let progress;
    if (zeta >= 1) {
      progress = 1 - (1 + w0 * t) * Math.exp(-w0 * t);
    } else {
      progress = 1 - Math.exp(-zeta * w0 * t) *
        (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
    }
    const clamped = Math.min(1, Math.max(0, progress));
    frames.push({
      offset: i / steps,
      transform: `translate3d(0, ${from + (to - from) * clamped}px, 0) scale(${0.965 + 0.035 * clamped})`,
      opacity: fromOpacity + (toOpacity - fromOpacity) * clamped,
    });
  }
  return frames;
}

function animateSheet(element, entering) {
  if (motionQuery.matches) {
    element.style.opacity = entering ? '1' : '0';
    return Promise.resolve();
  }
  // 可中断：从屏幕上的实时位置开始新动画，而不是跳回起点
  const computed = getComputedStyle(element);
  let currentY = entering ? 56 : 0;
  try {
    const matrix = new DOMMatrixReadOnly(computed.transform === 'none' ? '' : computed.transform);
    if (Number.isFinite(matrix.m42)) currentY = matrix.m42;
  } catch { /* 老浏览器降级为默认起点 */ }
  const currentOpacity = Number.isFinite(Number(computed.opacity)) ? Number(computed.opacity) : (entering ? 0 : 1);
  element.getAnimations().forEach((animation) => animation.cancel());
  const frames = entering
    ? springFrames(currentY, 0, { response: 0.3, damping: 0.8, duration: 0.55, fromOpacity: currentOpacity, toOpacity: 1 })
    : springFrames(currentY, 36, { response: 0.3, damping: 0.8, duration: 0.3, fromOpacity: currentOpacity, toOpacity: 0 });
  return element.animate(frames, { duration: frames.at(-1).offset * 1000, easing: 'linear', fill: 'forwards' }).finished;
}

/* ------------------------------ 主题 ------------------------------ */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0c151b' : '#fbf8f1');
  localStorage.setItem('prism-theme', theme);
}

function initTheme() {
  const saved = localStorage.getItem('prism-theme');
  const preferred = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  applyTheme(saved || preferred);
}

/* ------------------------------ 启动 ------------------------------ */

async function refreshBootstrap() {
  // cache: 'no-store' 绕过浏览器 HTTP 缓存（Zone 的 Browser Cache TTL 会把 max-age 放大到数小时），
  // 请求仍会命中 Cloudflare 边缘缓存，不会额外消耗 Worker 调用。
  const data = await api('/api/public/bootstrap', { cache: 'no-store' });
  state.site = data.site || {};
  state.categories = data.categories || [];
  state.friends = data.friends || [];
  const title = state.site.site_title || '混元导航';
  document.title = state.site.site_subtitle ? `${title} · ${state.site.site_subtitle}` : title;
}

/* 详情页返回目录时会带 ?cat=分类标识 / ?q=关键词，这里还原到列表状态 */
function applyUrlFilters() {
  const params = new URLSearchParams(location.search);
  const cat = params.get('cat');
  const query = params.get('q');
  if (cat) {
    const matched = state.categories.find((category) => category.slug === cat);
    if (matched) state.activeCategory = String(matched.id);
  }
  if (query) state.search = query;
}

async function init() {
  initTheme();
  try {
    const [me] = await Promise.all([api('/api/auth/me'), refreshBootstrap()]);
    state.admin = me.admin;
  } catch (error) {
    app.innerHTML = `<div class="login-page"><div class="login glass card">
      <h1>暂时无法加载</h1><p>${esc(error.message)}</p>
      <p class="hint">请确认已执行数据库迁移与种子脚本（README 中有完整命令）。</p>
    </div></div>`;
    return;
  }
  await route();
}

async function route() {
  if (isAdminPath()) {
    await renderAdminGate();
  } else {
    await refreshBootstrap();
    applyUrlFilters();
    renderPublic();
  }
}

/* ------------------------------ 用户侧 ------------------------------ */

const TINTS = ['#09568a', '#3472a1', '#2b7a78', '#5f8f6a', '#7a5ea8', '#a86b8a', '#b07a3d', '#4a7c94', '#6d6f9f', '#3d8f8a'];

function hashOf(text) {
  let hash = 0;
  for (const char of String(text)) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return hash;
}

function tintOf(name) {
  return TINTS[hashOf(name) % TINTS.length];
}

function avatarOf(title) {
  const text = String(title || '?').trim();
  const latin = text.match(/[A-Za-z0-9]/);
  return (latin ? latin[0] : text.slice(0, 1)).toUpperCase();
}

function allVisibleLinks() {
  return state.categories.flatMap((category) => category.links || []);
}

function filterLinks(links) {
  const query = state.search.trim().toLowerCase();
  if (!query) return links;
  return links.filter((link) =>
    [link.title, link.description, link.url].join(' ').toLowerCase().includes(query));
}

function detailHref(link) {
  return `/sites/${link.id}.html`;
}

/* 卡片主体进详情页（站内内容），右侧 ↗ 直达外部站点，两种意图分开 */
function dirCard(link) {
  return `<div class="dir-card" style="--item-color:${tintOf(link.title)}">
    <a class="dir-card__main" href="${detailHref(link)}" title="${esc(link.title)} · 查看详情">
      <span class="dir-card__avatar" aria-hidden="true">${esc(avatarOf(link.title))}</span>
      <span class="dir-card__body">
        <span class="dir-card__title">${esc(link.title)}</span>
        <span class="dir-card__desc">${esc(link.description || '查看详情')}</span>
      </span>
    </a>
    <a class="dir-card__go" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer"
       data-action="track-click" data-id="${link.id}"
       title="直接访问 ${esc(link.title)}" aria-label="直接访问 ${esc(link.title)}">↗</a>
  </div>`;
}

function dirGrid(links) {
  if (!links.length) return `<div class="empty"><div class="empty__icon">◌</div><div>这里还没有站点</div></div>`;
  return `<div class="dir-grid">${links.map(dirCard).join('')}</div>`;
}

function sectionBlock(title, meta, links) {
  return `<section class="dir-section">
    <div class="dir-section__head">
      <h2 class="dir-section__title">${esc(title)}</h2>
      <span class="dir-section__meta">${esc(meta)}</span>
    </div>
    ${dirGrid(filterLinks(links))}
  </section>`;
}

function renderPublic() {
  const query = state.search.trim();
  const total = allVisibleLinks().length;
  const categories = state.categories.filter(
    (category) => state.activeCategory === 'all' || String(category.id) === state.activeCategory,
  );

  const sections = query
    ? sectionBlock('搜索结果', `${filterLinks(allVisibleLinks()).length} 个匹配项`, allVisibleLinks())
    : categories
        .map((category) =>
          sectionBlock(
            category.name,
            `${(category.links || []).length} 个站点${category.description ? ` · ${category.description}` : ''}`,
            category.links || [],
          ),
        )
        .join('');

  const navItems = [
    { id: 'all', name: '全部站点', icon: '◈', count: total },
    ...state.categories.map((category) => ({
      id: category.id, name: category.name, icon: category.icon || '·', count: (category.links || []).length,
    })),
  ];

  app.innerHTML = `<header class="site-header">
    <div class="site-header__inner">
      <a class="logo" href="/">
        <span class="logo__mark">✦</span>
        <span class="logo__text">
          <span class="logo__name">${esc(state.site.site_title || '混元导航')}</span>
          <span class="logo__sub">Navigation</span>
        </span>
      </a>
      <label class="header-search">
        <span class="header-search__icon" aria-hidden="true">⌕</span>
        <input id="nav-search" type="search" autocomplete="off" placeholder="搜索工具、类别或网址…" value="${esc(state.search)}" aria-label="搜索站点" />
        <kbd>/</kbd>
      </label>
      <div class="header-actions">
        <button class="icon-btn" data-action="toggle-theme" aria-label="切换深浅主题" title="切换深浅主题">◐</button>
        <a class="btn btn-outline" href="/admin">管理</a>
      </div>
    </div>
  </header>

  <div class="layout">
    <aside class="cat-nav" aria-label="分类导航">
      <div class="cat-nav__title">分类</div>
      <div class="cat-nav__list">
        ${navItems.map((item) => `<button class="cat-nav__item" data-action="filter-category" data-id="${item.id}" aria-pressed="${state.activeCategory === String(item.id)}">
          <span class="cat-nav__ico" aria-hidden="true">${esc(item.icon)}</span>
          <span class="cat-nav__label">${esc(item.name)}</span>
          <span class="cat-nav__count">${item.count}</span>
        </button>`).join('')}
      </div>
    </aside>

    <main class="content">
      ${state.site.announcement ? `<div class="notice"><span class="notice__dot"></span>${esc(state.site.announcement)}</div>` : ''}
      ${sections || `<div class="empty"><div class="empty__icon">◌</div><div>没有找到匹配的站点</div><div class="hint">换个关键词试试</div></div>`}
      <footer class="site-footer">
        ${state.friends.length ? `<div class="friend-links">
          <span class="friend-links__label">友情链接</span>
          ${state.friends.map((friend) => `<a href="${esc(friend.url)}" target="_blank" rel="noopener noreferrer" title="${esc(friend.description || friend.name)}">${esc(friend.name)}</a>`).join('')}
        </div>` : ''}
        <div class="site-footer__meta">
          <span>${esc(state.site.site_description || '')}</span>
          <span>共 ${total} 个站点</span>
          <span>Edge by Cloudflare Workers</span>
        </div>
      </footer>
    </main>
  </div>`;
}

/* ------------------------------ 登录 ------------------------------ */

function renderLogin(message = '') {
  app.innerHTML = `<div class="login-page"><form class="login glass card" data-form="login">
    <div class="login__mark">✦</div>
    <h1>欢迎回来</h1>
    <p>登录以管理导航条目、分类与团队账号。</p>
    <div class="form">
      <div class="field"><label for="login-user">用户名</label><input id="login-user" name="username" autocomplete="username" required maxlength="32" placeholder="admin" /></div>
      <div class="field"><label for="login-pass">密码</label><input id="login-pass" name="password" type="password" autocomplete="current-password" required placeholder="••••••••••" /></div>
      <div class="form-error" role="alert">${esc(message)}</div>
      <div class="form__actions"><button class="btn btn-ghost" type="button" data-action="go-public">返回首页</button><button class="btn btn-primary" type="submit">登录 →</button></div>
    </div>
  </form></div>`;
  document.getElementById('login-user')?.focus();
}

/* ------------------------------ 管理后台 ------------------------------ */

async function renderAdminGate() {
  if (!state.admin) { renderLogin(); return; }
  const tab = currentTab();
  state.adminTab = tab;
  await loadAdminTab(tab);
  renderAdmin();
}

async function loadAdminTab(tab) {
  if (state.adminData[tab] && !state.dirty) return;
  try {
    if (tab === 'dashboard') state.adminData[tab] = await api('/api/admin/dashboard');
    if (tab === 'links') state.adminData[tab] = await api('/api/admin/links');
    if (tab === 'categories') state.adminData[tab] = await api('/api/admin/categories');
    if (tab === 'friends') state.adminData[tab] = await api('/api/admin/friend-links');
    if (tab === 'admins') state.adminData[tab] = await api('/api/admin/admins');
    if (tab === 'settings') state.adminData[tab] = await api('/api/admin/settings');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function reloadAdminTab(tab = state.adminTab) {
  state.adminData = {}; // 任一写操作后清空全部缓存，避免切 Tab 时看到旧数据
  state.dirty = false;
  await loadAdminTab(tab);
  renderAdmin();
}

function renderAdmin() {
  const tab = state.adminTab;
  const meta = TABS.find((item) => item.id === tab) || TABS[0];
  const canManageAdmins = state.admin?.role === 'owner';

  app.innerHTML = `<div class="admin">
    <div class="admin-shell">
      <aside class="sidebar glass">
        <div class="sidebar__brand"><span class="brand__mark">✦</span><span class="brand__name">${esc(state.site.site_title || '混元导航')}</span></div>
        <nav class="nav" aria-label="后台导航">
          ${TABS.filter((item) => item.id !== 'admins' || canManageAdmins).map((item) => `
            <button class="nav__item" data-action="switch-tab" data-tab="${item.id}" aria-current="${item.id === tab ? 'page' : 'false'}">
              <span class="nav__icon">${item.icon}</span>${item.label}
            </button>`).join('')}
        </nav>
        <div class="sidebar__foot">
          <div class="who">
            <span class="who__avatar">${esc((state.admin?.display_name || '?').slice(0, 1))}</span>
            <span style="min-width:0"><span class="who__name">${esc(state.admin?.display_name || '')}</span><br><span class="who__role">@${esc(state.admin?.username || '')}</span></span>
          </div>
          <span class="badge badge--${esc(state.admin?.role || 'editor')}">${esc(ROLE_LABEL[state.admin?.role] || '')}</span>
          <button class="btn btn-outline" data-action="logout">退出登录</button>
        </div>
      </aside>

      <main class="admin-main">
        <header class="admin-top glass">
          <div><h1>${esc(meta.label)}</h1><p>${esc(state.site.site_title || '混元导航')} · 管理控制台</p></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="icon-btn" data-action="toggle-theme" aria-label="切换深浅主题" title="切换深浅主题">◐</button>
            <button class="btn btn-ghost" data-action="change-password">修改密码</button>
            <button class="btn btn-outline" data-action="go-public">查看前台 ↗</button>
          </div>
        </header>
        ${renderPanel(tab)}
      </main>
    </div>
  </div>`;
}

function renderPanel(tab) {
  if (tab === 'dashboard') return renderDashboard();
  if (tab === 'links') return renderLinks();
  if (tab === 'categories') return renderCategories();
  if (tab === 'friends') return renderFriends();
  if (tab === 'admins') return renderAdmins();
  return renderSettings();
}

function renderDashboard() {
  const data = state.adminData.dashboard || {};
  const stats = [
    { label: '导航条目', value: data.links ?? '—', icon: '◇' },
    { label: '展示中', value: data.visible_links ?? '—', icon: '◎' },
    { label: '分类', value: data.categories ?? '—', icon: '▤' },
    { label: '管理员', value: data.admins ?? '—', icon: '⌘' },
  ];
  return `<section class="panel card">
    <div class="panel__head"><div class="panel__title">站点概览</div><span class="hint">实时数据来自 D1</span></div>
    <div class="stats">${stats.map((stat, index) => `<div class="stat" style="animation-delay:${index * 55}ms">
      <div class="stat__label">${stat.icon} ${stat.label}</div>
      <div class="stat__value mono">${esc(stat.value)}</div>
      <div class="stat__bar"><i style="width:${Math.min(100, 24 + index * 18)}%"></i></div>
    </div>`).join('')}</div>
  </section>
  <section class="panel card">
    <div class="panel__head"><div class="panel__title">快速开始</div></div>
    <div class="grid-2">
      <button class="btn btn-primary" data-action="new-link">＋ 新增导航条目</button>
      <button class="btn btn-ghost" data-action="switch-tab" data-tab="categories">维护分类 →</button>
    </div>
    <p class="hint" style="margin-top:16px">提示：在列表左侧拖动 <strong>⠿</strong> 手柄即可调整显示顺序；排序会立即保存到边缘数据库。</p>
  </section>`;
}

function renderLinks() {
  const links = state.adminData.links?.links || [];
  const query = state.adminQuery.trim().toLowerCase();
  const visible = query ? links.filter((link) => [link.title, link.url, link.category_name].join(' ').toLowerCase().includes(query)) : links;
  return `<section class="panel card">
    <div class="panel__head">
      <div class="panel__title">导航条目 <span class="hint">(${links.length})</span></div>
      <div class="panel__tools">
        <input type="search" data-filter="links" placeholder="筛选条目…" value="${esc(state.adminQuery)}" />
        <button class="btn btn-primary" data-action="new-link">＋ 新增</button>
      </div>
    </div>
    <div class="rows" id="link-rows">
      ${visible.map((link) => `<div class="row${link.visible ? '' : ' row--muted'}" data-id="${link.id}" style="--item-color:${esc(link.color || '#3472a1')}">
        <span class="row__handle" data-handle title="拖动排序" aria-label="拖动排序">⠿</span>
        <span class="row__icon">${esc(link.icon || '◈')}</span>
        <div class="row__body">
          <div class="row__title">${esc(link.title)}${link.detail ? ` <span class="badge badge--soft">有详情</span>` : ''}</div>
          <div class="row__meta">${esc(link.category_name || '未分类')} · <span class="row__url">${esc(link.url)}</span></div>
        </div>
        <button class="switch" data-action="toggle-link" data-id="${link.id}" role="switch" aria-checked="${link.visible ? 'true' : 'false'}" title="显示 / 隐藏"><i></i></button>
        <div class="row__actions">
          <a class="icon-btn" href="/sites/${link.id}.html" target="_blank" rel="noopener" title="查看详情页" aria-label="查看详情页">↗</a>
          <button class="icon-btn" data-action="edit-link" data-id="${link.id}" title="编辑" aria-label="编辑">✎</button>
          <button class="icon-btn is-danger" data-action="delete-link" data-id="${link.id}" title="删除" aria-label="删除">⌫</button>
        </div>
      </div>`).join('') || `<div class="empty"><div class="empty__icon">◇</div><div>还没有导航条目</div></div>`}
    </div>
  </section>`;
}

function renderCategories() {
  const categories = state.adminData.categories?.categories || [];
  const canEdit = state.admin?.role !== 'editor';
  return `<section class="panel card">
    <div class="panel__head">
      <div class="panel__title">分类 <span class="hint">(${categories.length})</span></div>
      ${canEdit ? `<button class="btn btn-primary" data-action="new-category">＋ 新增分类</button>` : `<span class="badge">只读</span>`}
    </div>
    <div class="rows" id="category-rows">
      ${categories.map((category) => `<div class="row${category.visible ? '' : ' row--muted'}" data-id="${category.id}" style="--item-color:${esc(category.color || '#09568a')}">
        ${canEdit ? `<span class="row__handle" data-handle title="拖动排序" aria-label="拖动排序">⠿</span>` : ''}
        <span class="row__icon">${esc(category.icon || '✦')}</span>
        <div class="row__body">
          <div class="row__title">${esc(category.name)} <span class="hint mono">/${esc(category.slug)}</span></div>
          <div class="row__meta">${Number(category.link_count || 0)} 个条目${category.description ? ` · ${esc(category.description)}` : ''}</div>
        </div>
        ${canEdit ? `<div class="row__actions">
          <button class="icon-btn" data-action="edit-category" data-id="${category.id}" title="编辑" aria-label="编辑">✎</button>
          <button class="icon-btn is-danger" data-action="delete-category" data-id="${category.id}" title="删除" aria-label="删除">⌫</button>
        </div>` : ''}
      </div>`).join('') || `<div class="empty"><div class="empty__icon">▤</div><div>还没有分类</div></div>`}
    </div>
    ${canEdit ? '' : `<p class="hint" style="margin-top:14px">编辑角色只能维护导航条目，分类由所有者或管理员维护。</p>`}
  </section>`;
}

function renderFriends() {
  const friends = state.adminData.friends?.friends || [];
  return `<section class="panel card">
    <div class="panel__head">
      <div class="panel__title">友情链接 <span class="hint">(${friends.length})</span></div>
      <button class="btn btn-primary" data-action="new-friend">＋ 添加友链</button>
    </div>
    <div class="rows">
      ${friends.map((friend) => `<div class="row${friend.visible ? '' : ' row--muted'}" data-id="${friend.id}" style="--item-color:${tintOf(friend.name)}">
        <span class="row__icon">${esc(avatarOf(friend.name))}</span>
        <div class="row__body">
          <div class="row__title">${esc(friend.name)}</div>
          <div class="row__meta"><span class="row__url">${esc(friend.url)}</span>${friend.description ? ` · ${esc(friend.description)}` : ''}</div>
        </div>
        <button class="switch" data-action="toggle-friend" data-id="${friend.id}" role="switch" aria-checked="${friend.visible ? 'true' : 'false'}" title="显示 / 隐藏"><i></i></button>
        <div class="row__actions">
          <button class="icon-btn" data-action="edit-friend" data-id="${friend.id}" title="编辑" aria-label="编辑">✎</button>
          <button class="icon-btn is-danger" data-action="delete-friend" data-id="${friend.id}" title="删除" aria-label="删除">⌫</button>
        </div>
      </div>`).join('') || `<div class="empty"><div class="empty__icon">⇄</div><div>还没有友情链接</div></div>`}
    </div>
    <p class="hint" style="margin-top:14px">友情链接展示在前台页脚，隐藏后不显示但保留记录。</p>
  </section>`;
}

function renderAdmins() {
  if (state.admin?.role !== 'owner') {
    return `<section class="panel card"><div class="empty"><div class="empty__icon">◎</div><div>仅所有者可管理账号</div></div></section>`;
  }
  const admins = state.adminData.admins?.admins || [];
  return `<section class="panel card">
    <div class="panel__head">
      <div class="panel__title">管理员账号 <span class="hint">(${admins.length})</span></div>
      <button class="btn btn-primary" data-action="new-admin">＋ 新增账号</button>
    </div>
    <div class="rows">
      ${admins.map((admin) => `<div class="row" data-id="${admin.id}">
        <span class="row__icon">${esc((admin.display_name || '?').slice(0, 1))}</span>
        <div class="row__body">
          <div class="row__title">${esc(admin.display_name)} <span class="hint mono">@${esc(admin.username)}</span></div>
          <div class="row__meta">${esc(ROLE_LABEL[admin.role] || admin.role)} · 创建于 ${esc(String(admin.created_at).slice(0, 10))}</div>
        </div>
        <span class="badge badge--${esc(admin.role)}${admin.status ? '' : ' badge--off'}">${admin.status ? ROLE_LABEL[admin.role] : '已停用'}</span>
        <div class="row__actions">
          <button class="icon-btn" data-action="reset-password" data-id="${admin.id}" title="重置密码" aria-label="重置密码">⚿</button>
          <button class="icon-btn" data-action="edit-admin" data-id="${admin.id}" title="编辑" aria-label="编辑">✎</button>
          <button class="icon-btn is-danger" data-action="delete-admin" data-id="${admin.id}" title="删除" aria-label="删除">⌫</button>
        </div>
      </div>`).join('')}
    </div>
    <p class="hint" style="margin-top:14px">角色说明：所有者可管理账号与全部内容；管理员可管理内容、分类与站点设置；编辑仅可维护导航条目。</p>
  </section>`;
}

function renderSettings() {
  const settings = state.adminData.settings?.settings || {};
  const field = (key, label, hint) => `<div class="field"><label for="set-${key}">${label}</label>
    <input id="set-${key}" name="${key}" maxlength="500" value="${esc(settings[key] || '')}" />
    <span class="hint">${hint}</span></div>`;
  return `<section class="panel card"><form data-form="settings" class="form">
    <div class="panel__head"><div class="panel__title">站点设置</div></div>
    ${field('site_title', '站点名称', '展示在首页标题与浏览器标签中')}
    ${field('site_subtitle', '首页副标题', '一句话说明这个导航站的用途')}
    ${field('site_description', '站点描述', '用于页脚与 SEO 描述')}
    ${field('announcement', '公告文案', '留空则不显示公告条')}
    <div class="form__actions"><button class="btn btn-primary" type="submit">保存设置</button></div>
  </form></section>`;
}

/* ------------------------------ 弹层 ------------------------------ */

let activeSheet = null;

function buildSheet({ title, description = '', content, submitText = '保存', danger = false, onSubmit, showForm = true, size = 'default' }) {
  closeSheet(true);
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = `<${showForm ? 'form' : 'div'} class="sheet${size === 'wide' ? ' sheet--wide' : ''}" ${showForm ? 'data-sheet-form' : ''}>
    <div class="sheet__head">
      <div><div class="sheet__title">${esc(title)}</div>${description ? `<div class="sheet__desc">${esc(description)}</div>` : ''}</div>
      <button type="button" class="icon-btn" data-sheet-close aria-label="关闭">✕</button>
    </div>
    ${content}
    <div class="form__actions">
      <button type="button" class="btn btn-ghost" data-sheet-close>取消</button>
      ${submitText ? `<button type="${showForm ? 'submit' : 'button'}" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" ${danger ? 'data-sheet-confirm' : ''}>${esc(submitText)}</button>` : ''}
    </div>
  </${showForm ? 'form' : 'div'}>`;
  document.body.appendChild(backdrop);
  activeSheet = backdrop;
  animateSheet(backdrop.querySelector('.sheet'), true);
  backdrop.addEventListener('click', (event) => { if (event.target === backdrop) closeSheet(); });
  backdrop.querySelectorAll('[data-sheet-close]').forEach((button) => button.addEventListener('click', () => closeSheet()));
  if (danger) backdrop.querySelector('[data-sheet-confirm]').addEventListener('click', () => onSubmit?.());
  if (showForm) backdrop.querySelector('[data-sheet-form]').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    try { await onSubmit?.(values); } finally { submit.disabled = false; }
  });
  backdrop.querySelector('input, select, textarea')?.focus();
  return backdrop;
}

function closeSheet(immediate = false) {
  if (!activeSheet) return;
  const sheet = activeSheet;
  activeSheet = null;
  if (immediate || motionQuery.matches) { sheet.remove(); return; }
  animateSheet(sheet.querySelector('.sheet'), false).then(() => sheet.remove());
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeSheet) closeSheet();
  if (event.key === '/' && !activeSheet && !isAdminPath()) {
    const target = event.target;
    if (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA') {
      event.preventDefault();
      document.getElementById('nav-search')?.focus();
    }
  }
});

function input(name, label, value = '', { type = 'text', required = true, hint = '', maxlength = 200 } = {}) {
  return `<div class="field"><label for="f-${name}">${label}</label>
    <input id="f-${name}" name="${name}" type="${type}" value="${esc(value)}" ${required ? 'required' : ''} maxlength="${maxlength}" />
    ${hint ? `<span class="hint">${hint}</span>` : ''}</div>`;
}

function selectField(name, label, options, selected) {
  return `<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">
    ${options.map(([value, text]) => `<option value="${esc(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${esc(text)}</option>`).join('')}
  </select></div>`;
}

function checkboxField(name, label, checked) {
  return `<div class="field"><label for="f-${name}"><input id="f-${name}" name="${name}" type="checkbox" ${checked ? 'checked' : ''} /> ${label}</label></div>`;
}

function confirmSheet(title, description, onConfirm) {
  buildSheet({ title, description, content: '', submitText: '确认删除', danger: true, showForm: false, onSubmit: async () => { closeSheet(); await onConfirm(); } });
}

/* ------------------------------ 表单与操作 ------------------------------ */

function categoryOptions(selected) {
  return (state.adminData.categories?.categories || []).map((category) => [category.id, category.name]);
}

async function openLinkForm(link) {
  if (!state.adminData.categories) await loadAdminTab('categories');
  const categories = state.adminData.categories?.categories || [];
  const body = `<div class="two-col">
      ${input('title', '名称', link?.title || '', { maxlength: 80 })}
      ${selectField('category_id', '分类', categories.length ? categories.map((c) => [c.id, c.name]) : [['', '请先创建分类']], link?.category_id || categories[0]?.id || '')}
    </div>
    ${input('url', '链接地址', link?.url || 'https://', { type: 'url', maxlength: 2000, hint: '仅支持 http / https' })}
    <div class="field"><label for="f-description">描述</label><textarea id="f-description" name="description" maxlength="500">${esc(link?.description || '')}</textarea></div>
    <div class="two-col">
      ${input('icon', '图标字符', link?.icon || '◈', { maxlength: 8, hint: '可用 emoji 或符号' })}
      <div class="field"><label for="f-color">主题色</label><input id="f-color" name="color" type="color" value="${esc(link?.color || '#3472a1')}" /></div>
    </div>
    ${input('tags', '标签', link?.tags || '', { required: false, hint: '用逗号分隔，最多 10 个' })}

    <div class="form-divider">详情页</div>
    ${link ? `<p class="hint" style="margin-bottom:12px"><a href="/sites/${link.id}.html" target="_blank" rel="noopener">打开详情页预览 ↗</a></p>` : `<p class="hint" style="margin-bottom:12px">保存后即可访问 /sites/{id}.html 详情页，内容越完整越容易被搜索到。</p>`}
    ${input('cover', '封面图地址', link?.cover || '', { type: 'url', required: false, maxlength: 500, hint: '可留空；填写后会作为详情页大图与分享封面' })}
    <div class="field"><label for="f-highlights">核心亮点</label><textarea id="f-highlights" name="highlights" rows="4" maxlength="1000" placeholder="每行一条，例如：&#10;零代码数据分析&#10;可编辑 AI PPT">${esc(link?.highlights || '')}</textarea><span class="hint">每行一条，最多 12 条，展示在详情页头部</span></div>
    <div class="field"><label for="f-detail">详情正文（Markdown）</label><textarea id="f-detail" name="detail" rows="12" maxlength="20000" placeholder="## 这是什么&#10;一段介绍…&#10;&#10;## 主要功能&#10;- 功能一&#10;- 功能二&#10;&#10;> 一句提示或使用建议">${esc(link?.detail || '')}</textarea><span class="hint">支持 <code>## 小标题</code>、<code>- 列表</code>、<code>1. 有序列表</code>、<code>&gt; 引用</code>、<code>| 表格 |</code>、<code>**加粗**</code>、<code>[链接](url)</code></span></div>

    ${checkboxField('visible', '立即显示', link ? link.visible === 1 : true)}`;

  buildSheet({
    title: link ? '编辑导航条目' : '新增导航条目',
    description: link ? '修改后会同步到前台与详情页。' : '添加一个常用站点入口。',
    content: body,
    size: 'wide',
    onSubmit: async (values) => {
      const payload = {
        title: values.title,
        url: values.url,
        category_id: Number(values.category_id),
        description: values.description || '',
        icon: values.icon || '◈',
        color: values.color,
        tags: values.tags || '',
        cover: values.cover || '',
        highlights: values.highlights || '',
        detail: values.detail || '',
        visible: !!values.visible,
      };
      try {
        await api(link ? `/api/admin/links/${link.id}` : '/api/admin/links', {
          method: link ? 'PUT' : 'POST', body: payload,
        });
        closeSheet();
        state.dirty = true;
        await reloadAdminTab('links');
        toast(link ? '条目已更新' : '条目已创建');
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

async function openCategoryForm(category) {
  const body = `<div class="two-col">
      ${input('name', '分类名称', category?.name || '', { maxlength: 40 })}
      ${input('slug', '英文标识', category?.slug || '', { required: false, maxlength: 60, hint: '留空自动生成；小写字母、数字、连字符' })}
    </div>
    <div class="field"><label for="f-description">分类描述</label><textarea id="f-description" name="description" maxlength="300">${esc(category?.description || '')}</textarea></div>
    <div class="two-col">
      ${input('icon', '图标字符', category?.icon || '✦', { maxlength: 8 })}
      <div class="field"><label for="f-color">主题色</label><input id="f-color" name="color" type="color" value="${esc(category?.color || '#09568a')}" /></div>
    </div>
    ${checkboxField('visible', '在前台显示', category ? category.visible === 1 : true)}`;

  buildSheet({
    title: category ? '编辑分类' : '新增分类',
    content: body,
    onSubmit: async (values) => {
      try {
        await api(category ? `/api/admin/categories/${category.id}` : '/api/admin/categories', {
          method: category ? 'PUT' : 'POST',
          body: {
            name: values.name, slug: values.slug || undefined,
            description: values.description || '', icon: values.icon || '✦',
            color: values.color, visible: !!values.visible,
          },
        });
        closeSheet();
        state.dirty = true;
        await reloadAdminTab('categories');
        await refreshBootstrap();
        toast(category ? '分类已更新' : '分类已创建');
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

function openFriendForm(friend) {
  const body = `<div class="two-col">
      ${input('name', '站点名称', friend?.name || '', { maxlength: 40 })}
      ${input('url', '链接地址', friend?.url || 'https://', { type: 'url', maxlength: 2000, hint: '仅支持 http / https' })}
    </div>
    <div class="field"><label for="f-description">描述</label>
      <input id="f-description" name="description" maxlength="200" value="${esc(friend?.description || '')}" placeholder="可选，鼠标悬停时显示" />
    </div>
    ${checkboxField('visible', '在前台页脚显示', friend ? friend.visible === 1 : true)}`;

  buildSheet({
    title: friend ? '编辑友情链接' : '添加友情链接',
    description: friend ? '' : '友情链接展示在前台页脚。',
    content: body,
    onSubmit: async (values) => {
      try {
        await api(friend ? `/api/admin/friend-links/${friend.id}` : '/api/admin/friend-links', {
          method: friend ? 'PUT' : 'POST',
          body: {
            name: values.name,
            url: values.url,
            description: values.description || '',
            visible: !!values.visible,
          },
        });
        closeSheet();
        state.dirty = true;
        await reloadAdminTab('friends');
        await refreshBootstrap();
        toast(friend ? '友情链接已更新' : '友情链接已添加');
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

function openAdminForm(admin) {
  const isNew = !admin;
  const body = `${input('username', '用户名', admin?.username || '', { required: isNew, hint: isNew ? '3-32 位小写字母、数字或下划线' : '' })}
    ${input('display_name', '显示名称', admin?.display_name || '', { maxlength: 40 })}
    ${selectField('role', '角色', [['owner', '所有者'], ['admin', '管理员'], ['editor', '编辑']], admin?.role || 'editor')}
    ${isNew ? input('password', '初始密码', '', { type: 'password', maxlength: 128, hint: '至少 10 位，含字母与数字' }) : checkboxField('status', '启用账号', admin.status === 1)}`;

  buildSheet({
    title: isNew ? '新增管理员' : '编辑管理员',
    content: body,
    onSubmit: async (values) => {
      const payload = isNew
        ? { username: values.username, display_name: values.display_name, role: values.role, password: values.password }
        : { display_name: values.display_name, role: values.role, status: !!values.status };
      try {
        await api(isNew ? '/api/admin/admins' : `/api/admin/admins/${admin.id}`, {
          method: isNew ? 'POST' : 'PUT', body: payload,
        });
        closeSheet();
        state.dirty = true;
        await reloadAdminTab('admins');
        toast(isNew ? '账号已创建' : '账号已更新');
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

function openPasswordForm(userId) {
  buildSheet({
    title: userId ? '重置密码' : '修改我的密码',
    description: userId ? '重置后该账号的所有会话将立即失效。' : '修改后当前会话将失效，需要重新登录。',
    content: input('new_password', '新密码', '', { type: 'password', maxlength: 128, hint: '至少 10 位，含字母与数字' }),
    onSubmit: async (values) => {
      try {
        await api(userId ? `/api/admin/admins/${userId}/password` : '/api/auth/password', {
          method: 'PUT', body: userId ? { new_password: values.new_password } : { current_password: values.current_password || '', new_password: values.new_password },
        });
        closeSheet();
        if (!userId) { state.admin = null; renderLogin(); }
        else { await reloadAdminTab('admins'); }
        toast('密码已更新');
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

function openSelfPasswordForm() {
  buildSheet({
    title: '修改我的密码',
    description: '修改后需要重新登录。',
    content: `${input('current_password', '当前密码', '', { type: 'password', maxlength: 128 })}
      ${input('new_password', '新密码', '', { type: 'password', maxlength: 128, hint: '至少 10 位，含字母与数字' })}`,
    onSubmit: async (values) => {
      try {
        await api('/api/auth/password', { method: 'PUT', body: values });
        closeSheet();
        state.admin = null;
        renderLogin();
        toast('密码已更新，请重新登录');
      } catch (error) { toast(error.message, 'error'); }
    },
  });
}

/* ------------------------------ 事件绑定 ------------------------------ */

app.addEventListener('submit', async (event) => {
  const form = event.target;
  if (form.dataset.form === 'login') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const result = await api('/api/auth/login', { method: 'POST', body: values });
      state.admin = result.admin;
      state.adminData = {};
      state.dirty = true;
      location.hash = 'dashboard';
      await renderAdminGate();
      toast(`欢迎回来，${result.admin.display_name}`);
    } catch (error) {
      form.querySelector('.form-error').textContent = error.message;
      button.disabled = false;
    }
    return;
  }
  if (form.dataset.form === 'settings') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    try {
      await api('/api/admin/settings', { method: 'PUT', body: values });
      state.adminData.settings = null;
      await refreshBootstrap();
      await reloadAdminTab('settings');
      toast('设置已保存');
    } catch (error) { toast(error.message, 'error'); }
  }
});

app.addEventListener('input', (event) => {
  const target = event.target;
  if (target.id === 'nav-search') {
    const caret = target.selectionStart;
    const value = target.value;
    clearTimeout(searchTimer);
    // 456 条卡片重绘较重，输入时做轻量防抖，避免每个字符都整页重排
    searchTimer = setTimeout(() => {
      state.search = value;
      renderPublic();
      const inputEl = document.getElementById('nav-search');
      inputEl?.focus();
      inputEl?.setSelectionRange(caret, caret);
    }, 130);
  }
  if (target.dataset.filter === 'links') {
    const caret = target.selectionStart;
    state.adminQuery = target.value;
    renderAdmin();
    const inputEl = app.querySelector('[data-filter="links"]');
    inputEl?.focus();
    inputEl?.setSelectionRange(caret, caret);
  }
});

app.addEventListener('click', async (event) => {
  const target = event.target.closest('[data-action]');
  if (!target) return;
  const { action, id, tab } = target.dataset;

  if (action === 'track-click') {
    queueClick(id);
    return;
  }
  if (action === 'toggle-theme') {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    return;
  }
  if (action === 'clear-search') { state.search = ''; renderPublic(); return; }
  if (action === 'filter-category') { state.activeCategory = id; renderPublic(); return; }

  if (action === 'go-public') {
    history.pushState({}, '', '/');
    await refreshBootstrap();
    renderPublic();
    return;
  }
  if (action === 'switch-tab') {
    location.hash = tab;
    state.adminTab = tab;
    await loadAdminTab(tab);
    renderAdmin();
    return;
  }
  if (action === 'logout') {
    await api('/api/auth/logout', { method: 'POST' });
    state.admin = null;
    state.adminData = {};
    location.hash = '';
    renderLogin();
    return;
  }
  if (action === 'change-password') { openSelfPasswordForm(); return; }

  if (action === 'new-link') { await openLinkForm(null); return; }
  if (action === 'edit-link') {
    const link = (state.adminData.links?.links || []).find((item) => item.id === Number(id));
    if (link) await openLinkForm(link);
    return;
  }
  if (action === 'delete-link') {
    confirmSheet('删除导航条目', '删除后不可恢复，站点访问记录会一并移除。', async () => {
      try {
        await api(`/api/admin/links/${id}`, { method: 'DELETE' });
        state.dirty = true;
        await reloadAdminTab('links');
        toast('条目已删除');
      } catch (error) { toast(error.message, 'error'); }
    });
    return;
  }
  if (action === 'toggle-link') {
    try {
      await api(`/api/admin/links/${id}/toggle`, { method: 'PATCH' });
      state.dirty = true;
      await reloadAdminTab('links');
    } catch (error) { toast(error.message, 'error'); }
    return;
  }

  if (action === 'new-category') { await openCategoryForm(null); return; }
  if (action === 'edit-category') {
    const category = (state.adminData.categories?.categories || []).find((item) => item.id === Number(id));
    if (category) await openCategoryForm(category);
    return;
  }
  if (action === 'delete-category') {
    confirmSheet('删除分类', '该分类下的所有导航条目也会一起删除，此操作不可恢复。', async () => {
      try {
        await api(`/api/admin/categories/${id}`, { method: 'DELETE' });
        state.dirty = true;
        await reloadAdminTab('categories');
        await refreshBootstrap();
        toast('分类已删除');
      } catch (error) { toast(error.message, 'error'); }
    });
    return;
  }

  if (action === 'new-friend') { openFriendForm(null); return; }
  if (action === 'edit-friend') {
    const friend = (state.adminData.friends?.friends || []).find((item) => item.id === Number(id));
    if (friend) openFriendForm(friend);
    return;
  }
  if (action === 'delete-friend') {
    confirmSheet('删除友情链接', '删除后前台页脚不再展示，此操作不可恢复。', async () => {
      try {
        await api(`/api/admin/friend-links/${id}`, { method: 'DELETE' });
        state.dirty = true;
        await reloadAdminTab('friends');
        await refreshBootstrap();
        toast('友情链接已删除');
      } catch (error) { toast(error.message, 'error'); }
    });
    return;
  }
  if (action === 'toggle-friend') {
    try {
      await api(`/api/admin/friend-links/${id}/toggle`, { method: 'PATCH' });
      state.dirty = true;
      await reloadAdminTab('friends');
      await refreshBootstrap();
    } catch (error) { toast(error.message, 'error'); }
    return;
  }

  if (action === 'new-admin') { openAdminForm(null); return; }
  if (action === 'edit-admin') {
    const admin = (state.adminData.admins?.admins || []).find((item) => item.id === Number(id));
    if (admin) openAdminForm(admin);
    return;
  }
  if (action === 'reset-password') { openPasswordForm(Number(id)); return; }
  if (action === 'delete-admin') {
    confirmSheet('删除管理员', '该账号的会话会被清除，此操作不可恢复。', async () => {
      try {
        await api(`/api/admin/admins/${id}`, { method: 'DELETE' });
        state.dirty = true;
        await reloadAdminTab('admins');
        toast('账号已删除');
      } catch (error) { toast(error.message, 'error'); }
    });
  }
});

window.addEventListener('hashchange', async () => {
  if (isAdminPath() && state.admin) {
    state.adminTab = currentTab();
    await loadAdminTab(state.adminTab);
    renderAdmin();
  }
});

window.addEventListener('popstate', async () => { await route(); });

/* ------------------------------ 拖拽排序 ------------------------------ */

app.addEventListener('pointerdown', (event) => {
  const handle = event.target.closest('[data-handle]');
  if (!handle || event.button !== 0) return;
  const container = handle.closest('.rows');
  if (!container) return;
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);

  const rows = [...container.querySelectorAll('.row')];
  const row = handle.closest('.row');
  const from = rows.indexOf(row);
  let to = from;
  const startY = event.clientY;
  const gap = 10;
  const height = row.offsetHeight + gap;
  row.classList.add('is-dragging');

  const onMove = (moveEvent) => {
    let delta = moveEvent.clientY - startY;
    if ((from === 0 && delta < 0) || (from === rows.length - 1 && delta > 0)) delta *= 0.5; // 橡胶边界
    row.style.transform = `translateY(${delta}px)`;
    let candidate = from;
    for (let index = 0; index < rows.length; index++) {
      if (index === from) continue;
      const rect = rows[index].getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      if (moveEvent.clientY > center && index > from) candidate = Math.max(candidate, index);
      if (moveEvent.clientY < center && index < from) candidate = Math.min(candidate, index);
    }
    if (candidate !== to) {
      to = candidate;
      rows.forEach((other, index) => {
        if (other === row) return;
        let shift = 0;
        if (from < to && index > from && index <= to) shift = -height;
        if (from > to && index < from && index >= to) shift = height;
        other.style.transform = `translateY(${shift}px)`;
        other.classList.add('is-moving');
      });
    }
  };

  const onEnd = async () => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onEnd);
    handle.removeEventListener('pointercancel', onEnd);
    rows.forEach((other) => { other.style.transform = ''; other.classList.remove('is-moving', 'is-dragging'); });
    if (to === from) return;
    const next = [...rows];
    next.splice(from, 1);
    next.splice(to, 0, row);
    const ids = next.map((item) => Number(item.dataset.id));
    const isLinks = container.id === 'link-rows';
    try {
      await api(isLinks ? '/api/admin/links/reorder' : '/api/admin/categories/reorder', {
        method: 'PATCH', body: { ids },
      });
      state.dirty = true;
      await reloadAdminTab(isLinks ? 'links' : 'categories');
      toast('顺序已保存');
    } catch (error) { toast(error.message, 'error'); }
  };

  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onEnd);
  handle.addEventListener('pointercancel', onEnd);
});

init();
