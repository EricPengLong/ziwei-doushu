-- 紫微命盘 · 自托管 MySQL 存储结构（zhiwei）
-- MySQL 8.4 / InnoDB / utf8mb4；服务端会在首次连接时自动执行本文件（幂等）。
-- 也可以手工执行：
--   docker exec -i local-mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD"' < scripts/mysql-schema.sql
-- 上面仅用于一次性初始化；应用运行期请使用只授权 zhiwei.* 的专用账号
-- zhiwei_app（授权语句见 .env.example），避免依赖 root 口令。
CREATE DATABASE IF NOT EXISTS zhiwei CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE zhiwei;

-- 本机账号（用户名 + 密码 + 会员权益）。密码为 scrypt 加盐摘要，不存明文。
CREATE TABLE IF NOT EXISTS zw_users (
  id CHAR(36) NOT NULL,
  username VARCHAR(64) NOT NULL,
  username_lc VARCHAR(64) NOT NULL,
  salt VARCHAR(64) NOT NULL,
  password_hash VARCHAR(128) NOT NULL,
  member TINYINT(1) NOT NULL DEFAULT 0,
  plan VARCHAR(16) DEFAULT NULL,
  member_expire_at DATETIME(3) DEFAULT NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_zw_users_name (username_lc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 云同步账号（邮箱 + 密码），跨设备登录用。独立于本机账号，互不干扰。
CREATE TABLE IF NOT EXISTS zw_cloud_users (
  id CHAR(36) NOT NULL,
  email VARCHAR(191) NOT NULL,
  email_lc VARCHAR(191) NOT NULL,
  name VARCHAR(64) DEFAULT NULL,
  salt VARCHAR(64) NOT NULL,
  password_hash VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  last_login_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_zw_cloud_email (email_lc)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 云会话：cookie 只带随机令牌，数据库只存 SHA-256 摘要，退出即删除。
CREATE TABLE IF NOT EXISTS zw_cloud_sessions (
  token_hash CHAR(64) NOT NULL,
  user_id CHAR(36) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_zw_sessions_user (user_id),
  CONSTRAINT fk_zw_sessions_user FOREIGN KEY (user_id) REFERENCES zw_cloud_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 免登录 / 本机资产库：owner = u:<uid> 或 v:<vid>，整份 Vault 以 JSON 存放。
CREATE TABLE IF NOT EXISTS zw_local_vault (
  owner VARCHAR(80) NOT NULL,
  vault LONGTEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (owner),
  KEY idx_zw_local_vault_time (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 云端命盘档案：按 (账号, 档案 key) 幂等 upsert，updatedAt 决定合并胜负。
CREATE TABLE IF NOT EXISTS zw_cloud_charts (
  user_id CHAR(36) NOT NULL,
  chart_key VARCHAR(64) NOT NULL,
  payload LONGTEXT NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (user_id, chart_key),
  CONSTRAINT fk_zw_charts_user FOREIGN KEY (user_id) REFERENCES zw_cloud_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 云端足迹 / 积分事件：按 (账号, 事件 id) 去重。
CREATE TABLE IF NOT EXISTS zw_cloud_events (
  user_id CHAR(36) NOT NULL,
  event_key VARCHAR(64) NOT NULL,
  payload LONGTEXT NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (user_id, event_key),
  KEY idx_zw_events_time (user_id, created_at),
  CONSTRAINT fk_zw_events_user FOREIGN KEY (user_id) REFERENCES zw_cloud_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 云端元数据：积分、签到、最后打开档案、会员权益快照。
CREATE TABLE IF NOT EXISTS zw_cloud_meta (
  user_id CHAR(36) NOT NULL,
  payload LONGTEXT NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_zw_meta_user FOREIGN KEY (user_id) REFERENCES zw_cloud_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 公开分享卡：本地匿名与云账号共用一张表，按 token 公开读、按 owner / cloud_user_id 归属管理。
CREATE TABLE IF NOT EXISTS zw_shares (
  token VARCHAR(32) NOT NULL,
  owner VARCHAR(80) NOT NULL,
  cloud_user_id CHAR(36) DEFAULT NULL,
  owner_name VARCHAR(64) DEFAULT NULL,
  title VARCHAR(120) NOT NULL,
  chart_key VARCHAR(64) NOT NULL DEFAULT '',
  kind VARCHAR(24) NOT NULL DEFAULT 'chart',
  snapshot LONGTEXT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (token),
  KEY idx_zw_shares_owner (owner),
  KEY idx_zw_shares_cloud (cloud_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 起盘历史（原 history.json）
CREATE TABLE IF NOT EXISTS zw_history (
  id CHAR(36) NOT NULL,
  owner VARCHAR(80) NOT NULL,
  chart_key VARCHAR(64) NOT NULL DEFAULT '',
  name VARCHAR(80) NOT NULL DEFAULT '',
  label VARCHAR(120) NOT NULL DEFAULT '',
  birth LONGTEXT NOT NULL,
  note VARCHAR(500) DEFAULT NULL,
  tags LONGTEXT,
  favorite TINYINT(1) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_zw_history_owner (owner, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 模拟订单（原 orders.json），不接真实支付
CREATE TABLE IF NOT EXISTS zw_orders (
  id VARCHAR(40) NOT NULL,
  uid CHAR(36) NOT NULL,
  plan VARCHAR(16) NOT NULL,
  title VARCHAR(120) NOT NULL DEFAULT '',
  amount_cents INT NOT NULL DEFAULT 0,
  status VARCHAR(12) NOT NULL DEFAULT 'pending',
  pay_method VARCHAR(12) NOT NULL DEFAULT 'demo',
  created_at DATETIME(3) NOT NULL,
  paid_at DATETIME(3) DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_zw_orders_uid (uid, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 数据库迁移版本记录，便于后续升级（也存放会话签名密钥等一次性生成的配置）
CREATE TABLE IF NOT EXISTS zw_schema_meta (
  `key` VARCHAR(48) NOT NULL,
  value VARCHAR(255) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (`key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ─── 全库化 v2：登录 / 云 / 排盘链路里原本落在文件或内存的数据 ───

-- 本机账号会话：cookie 只带随机令牌，库里只存 SHA-256 摘要；退出即删。
-- 与 zw_cloud_sessions 对称，本地登录也变成可撤销、可审计的数据库会话。
CREATE TABLE IF NOT EXISTS zw_user_sessions (
  token_hash CHAR(64) NOT NULL,
  user_id CHAR(36) NOT NULL,
  expires_at DATETIME(3) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_zw_user_sessions_uid (user_id),
  CONSTRAINT fk_zw_user_sessions_user FOREIGN KEY (user_id) REFERENCES zw_users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 每日接口调用统计与配额：按 (日期, 身份, 接口) 原子累加，替代 data/stats.json。
CREATE TABLE IF NOT EXISTS zw_api_usage (
  `day` DATE NOT NULL,
  owner VARCHAR(80) NOT NULL,
  scope VARCHAR(24) NOT NULL,
  total INT NOT NULL DEFAULT 0,
  errors INT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (`day`, owner, scope),
  KEY idx_zw_api_usage_day (`day`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 分钟级限流窗口：替代进程内 Map，多实例共享同一计数。
CREATE TABLE IF NOT EXISTS zw_rate_limits (
  bucket VARCHAR(160) NOT NULL,
  hits INT NOT NULL DEFAULT 0,
  reset_at BIGINT NOT NULL,
  PRIMARY KEY (bucket),
  KEY idx_zw_rate_limits_reset (reset_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 13 维断语持久化缓存：替代 data/reading-cache.json，容器重建后仍免冷解压。
CREATE TABLE IF NOT EXISTS zw_reading_cache (
  cache_key VARCHAR(64) NOT NULL,
  payload LONGTEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (cache_key),
  KEY idx_zw_reading_cache_time (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 排盘结果快照：完整盘面按 (身份, 盘 key) 保存，刷新 / 跨设备直接读库，不必重算。
CREATE TABLE IF NOT EXISTS zw_chart_snapshots (
  owner VARCHAR(80) NOT NULL,
  chart_key VARCHAR(64) NOT NULL,
  birth LONGTEXT NOT NULL,
  chart LONGTEXT NOT NULL,
  school LONGTEXT,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (owner, chart_key),
  KEY idx_zw_chart_snapshots_time (owner, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 用户设置：排盘流派配置、公告已读版本、其他偏好，替代各组件里的 localStorage。
CREATE TABLE IF NOT EXISTS zw_user_settings (
  owner VARCHAR(80) NOT NULL,
  school_config LONGTEXT,
  ui LONGTEXT,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (owner)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ─── 认证安全 v3：图形验证码 / 邮箱验证码 / 失败锁定 / 审计 ───

-- 图形验证码挑战：库里只存答案的 SHA-256，一次性消费，绑定来源 IP 与场景。
CREATE TABLE IF NOT EXISTS zw_captcha (
  id CHAR(36) NOT NULL,
  scene VARCHAR(32) NOT NULL,
  answer_hash CHAR(64) NOT NULL,
  ip VARCHAR(64) NOT NULL,
  attempts TINYINT NOT NULL DEFAULT 0,
  expires_at BIGINT NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_zw_captcha_exp (expires_at),
  KEY idx_zw_captcha_scene (scene, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 邮箱验证码（OTP）：6 位数字只存哈希，10 分钟有效、最多校验 5 次、用途隔离。
CREATE TABLE IF NOT EXISTS zw_email_codes (
  id CHAR(36) NOT NULL,
  email_lc VARCHAR(191) NOT NULL,
  purpose VARCHAR(24) NOT NULL,
  code_hash CHAR(64) NOT NULL,
  ip VARCHAR(64) NOT NULL,
  attempts TINYINT NOT NULL DEFAULT 0,
  expires_at BIGINT NOT NULL,
  consumed TINYINT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_zw_email_codes_target (email_lc, purpose, created_at),
  KEY idx_zw_email_codes_exp (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 认证失败锁定：账号与 IP 双维度，连续失败后按指数退避锁定。
CREATE TABLE IF NOT EXISTS zw_auth_guard (
  subject VARCHAR(191) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  failures INT NOT NULL DEFAULT 0,
  locked_until BIGINT NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL,
  PRIMARY KEY (subject, kind),
  KEY idx_zw_auth_guard_locked (locked_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 云账号 ↔ 本机身份绑定：云同步账号登录时自动关联一个本机身份，
-- 让会员中心 / 订单 / 每日配额 / 命盘历史这些只认 uid 的功能也识别为已登录。
-- 影子账号仅由服务端创建，密码是随机值，不能用于用户名密码登录。
CREATE TABLE IF NOT EXISTS zw_cloud_bindings (
  cloud_user_id CHAR(36) NOT NULL,
  local_uid CHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (cloud_user_id),
  UNIQUE KEY uk_zw_bind_uid (local_uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 认证审计：记录成功 / 失败、场景、IP、UA 与原因，便于排查撞库与爆破。
CREATE TABLE IF NOT EXISTS zw_auth_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  action VARCHAR(32) NOT NULL,
  subject VARCHAR(191) NOT NULL,
  ip VARCHAR(64) NOT NULL,
  user_agent VARCHAR(255) NOT NULL DEFAULT '',
  ok TINYINT NOT NULL DEFAULT 0,
  reason VARCHAR(128) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  KEY idx_zw_auth_audit_time (created_at),
  KEY idx_zw_auth_audit_subject (subject, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
