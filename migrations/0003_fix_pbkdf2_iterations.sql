-- 修复迁移：把旧版 15 万次迭代的默认管理员哈希改成 10 万次
--
-- 背景：Cloudflare Workers 的 WebCrypto 对 PBKDF2 迭代次数有硬上限，
-- 超过 100000 会抛 NotSupportedError，导致登录一律 500。
-- 本迁移只命中「仍然是 seed/seed.sql 原始哈希」的行，密码不变（admin / Admin@123456），
-- 已自行改过密码或自建账号的库不受影响。

UPDATE admins
   SET password_hash = 'pbkdf2$100000$cb3ea060268deb716fa848fb128d5c44$d893486ecd147876760578064faf9054f79d619d9984b82489e63ad97e383972',
       updated_at    = datetime('now')
 WHERE password_hash = 'pbkdf2$150000$3258ff5e101dad53d753f1409e9c0775$656d51ffc057a7f100c83be4bd1059df68363749dcb046e4e1473ff9bc6a35c4';
