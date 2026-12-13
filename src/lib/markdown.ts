/**
 * 极简 Markdown 渲染器（详情页专用，服务端执行，无第三方依赖）。
 *
 * 安全模型：所有原文先做 HTML 转义，之后只拼接本文件生成的受控标签，
 * 因此正文里写入的 <script> / onerror 等会以文本形式展示，不会被浏览器执行。
 * 支持：标题、段落、无序/有序列表、引用、表格、代码块、行内代码、加粗、斜体、
 *      链接、图片、分隔线。
 */

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

/** 链接白名单：只放行 http(s)、站内绝对路径与锚点，其余一律降级为 # */
function safeUrl(raw: string): string {
  const url = raw.trim();
  if (/^(https?:\/\/|\/|#)/i.test(url)) return url;
  return '#';
}

function inline(text: string): string {
  return text
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(
      /!\[([^\]]*)\]\(([^)\s]+)\)/g,
      (_match, alt: string, url: string) =>
        `<img src="${safeUrl(url)}" alt="${alt}" loading="lazy" decoding="async" />`,
    )
    .replace(
      /\[([^\]]+)\]\(([^)\s]+)\)/g,
      (_match, label: string, url: string) =>
        `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>`,
    )
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|')) row = row.slice(0, -1);
  return row.split('|').map((cell) => cell.trim());
}

function isTableDivider(line: string): boolean {
  return /^\|?[\s:-]*-[\s:|-]*\|?$/.test(line.trim()) && line.includes('-');
}

export function renderMarkdown(source: string): string {
  if (!source || !source.trim()) return '';
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const raw = line.trim();

    if (!raw) {
      index += 1;
      continue;
    }

    // 代码块 ```lang
    if (raw.startsWith('```')) {
      const lang = escapeHtml(raw.slice(3).trim().slice(0, 20));
      const buffer: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        buffer.push(lines[index]);
        index += 1;
      }
      index += 1;
      out.push(
        `<pre class="md-code"${lang ? ` data-lang="${lang}"` : ''}><code>${escapeHtml(buffer.join('\n'))}</code></pre>`,
      );
      continue;
    }

    // 标题：正文从 h2 起，`#` 与 `##` 都渲染为 h2，避免正文出现第二个 h1
    const heading = raw.match(/^(#{1,4})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length <= 2 ? 2 : Math.min(heading[1].length, 5);
      out.push(`<h${level} id="h-${out.length}">${inline(escapeHtml(heading[2]))}</h${level}>`);
      index += 1;
      continue;
    }

    // 分隔线
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(raw)) {
      out.push('<hr />');
      index += 1;
      continue;
    }

    // 表格：首行含 |，次行是 |---|
    if (raw.includes('|') && index + 1 < lines.length && isTableDivider(lines[index + 1])) {
      const head = splitRow(raw);
      index += 2;
      const body: string[][] = [];
      while (index < lines.length && lines[index].trim().includes('|') && lines[index].trim()) {
        body.push(splitRow(lines[index]));
        index += 1;
      }
      out.push(
        `<div class="md-table"><table><thead><tr>${head
          .map((cell) => `<th>${inline(escapeHtml(cell))}</th>`)
          .join('')}</tr></thead><tbody>${body
          .map(
            (cells) =>
              `<tr>${head
                .map((_, cellIndex) => `<td>${inline(escapeHtml(cells[cellIndex] ?? ''))}</td>`)
                .join('')}</tr>`,
          )
          .join('')}</tbody></table></div>`,
      );
      continue;
    }

    // 引用
    if (raw.startsWith('>')) {
      const buffer: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        buffer.push(lines[index].trim().replace(/^>\s?/, ''));
        index += 1;
      }
      out.push(`<blockquote>${buffer.map((item) => `<p>${inline(escapeHtml(item))}</p>`).join('')}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^[-*+]\s+/.test(raw)) {
      const items: string[] = [];
      while (index < lines.length && /^[-*+]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^[-*+]\s+/, ''));
        index += 1;
      }
      out.push(`<ul>${items.map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('')}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\d+[.)]\s+/.test(raw)) {
      const items: string[] = [];
      while (index < lines.length && /^\d+[.)]\s+/.test(lines[index].trim())) {
        items.push(lines[index].trim().replace(/^\d+[.)]\s+/, ''));
        index += 1;
      }
      out.push(`<ol>${items.map((item) => `<li>${inline(escapeHtml(item))}</li>`).join('')}</ol>`);
      continue;
    }

    // 段落：连续普通行合并，单换行转 <br />
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index].trim();
      if (
        !current ||
        current.startsWith('```') ||
        current.startsWith('>') ||
        /^#{1,4}\s+/.test(current) ||
        /^[-*+]\s+/.test(current) ||
        /^\d+[.)]\s+/.test(current) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(current)
      ) {
        break;
      }
      paragraph.push(current);
      index += 1;
    }
    if (paragraph.length) {
      out.push(`<p>${paragraph.map((item) => inline(escapeHtml(item))).join('<br />')}</p>`);
    }
  }

  return out.join('\n');
}
