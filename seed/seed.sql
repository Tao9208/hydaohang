-- 可选演示数据。默认管理员：admin / Admin@123456（首次登录后请立即修改）
-- 密码哈希格式：pbkdf2$迭代次数$salt(hex)$derivedKey(hex)，与 src/lib/crypto.ts 一致。

INSERT OR IGNORE INTO admins (username, display_name, password_hash, role, status)
VALUES (
  'admin',
  '站点所有者',
  'pbkdf2$150000$3258ff5e101dad53d753f1409e9c0775$656d51ffc057a7f100c83be4bd1059df68363749dcb046e4e1473ff9bc6a35c4',
  'owner',
  1
);

INSERT OR IGNORE INTO categories (id, name, slug, description, icon, color, sort_order, visible) VALUES
  (1, '效率工具', 'productivity', '写作、协作与自动化', '⌘', '#09568a', 10, 1),
  (2, '设计灵感', 'design', '素材、字体与参考', '✦', '#3472a1', 20, 1),
  (3, '开发资源', 'dev', '文档、部署与代码托管', '⌁', '#8d9ca1', 30, 1);

INSERT OR IGNORE INTO links (category_id, title, url, description, icon, color, tags, sort_order, visible) VALUES
  (1, 'Cloudflare Dashboard', 'https://dash.cloudflare.com/', '边缘网络、Workers 与 D1 控制台', '☁', '#09568a', '边缘,部署', 10, 1),
  (1, 'GitHub', 'https://github.com/', '代码托管与 GitHub Actions', '⌥', '#09568a', '代码,CI', 20, 1),
  (1, 'Notion', 'https://www.notion.so/', '文档、知识库与项目协作', '▤', '#3472a1', '文档', 30, 1),
  (2, 'Figma', 'https://www.figma.com/', '界面设计与协作原型', '◈', '#3472a1', '设计', 10, 1),
  (2, 'Apple Human Interface Guidelines', 'https://developer.apple.com/design/human-interface-guidelines/', '平台设计准则与流体交互参考', '❋', '#09568a', '规范,交互', 20, 1),
  (3, 'Workers 文档', 'https://developers.cloudflare.com/workers/', 'Workers、静态资源与绑定官方文档', '⚡', '#09568a', '文档,边缘', 10, 1),
  (3, 'D1 文档', 'https://developers.cloudflare.com/d1/', 'SQLite 边缘数据库使用说明', '▦', '#3472a1', '数据库', 20, 1);
