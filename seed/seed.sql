-- 初始化管理员账号（仅首次部署需要）
-- 默认账号：admin / Admin@123456 —— 登录后请立即在后台修改密码。
-- 密码哈希格式：pbkdf2$迭代次数$salt(hex)$derivedKey(hex)；迭代上限 10 万（Workers 限制）。
-- 站点目录数据已随 migrations/0004_nav_directory.sql 写入，此处不再重复导入演示分类。

INSERT OR IGNORE INTO admins (username, display_name, password_hash, role, status)
VALUES (
  'admin',
  '站点所有者',
  'pbkdf2$100000$cb3ea060268deb716fa848fb128d5c44$d893486ecd147876760578064faf9054f79d619d9984b82489e63ad97e383972',
  'owner',
  1
);
