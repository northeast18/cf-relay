-- 每条进来的通知都记一行：谁发的、验没验过、转没转、各渠道返回什么
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,            -- 收到的时间（毫秒）
  source TEXT NOT NULL,           -- github / website / server / docker ...
  kind TEXT,                      -- push / issues / alert / container ...
  level TEXT DEFAULT 'info',      -- info / warn / error
  status TEXT NOT NULL,           -- sent 全部成功 / partial 部分失败 / bad_sig 鉴权失败 / skip 忽略
  dedup TEXT UNIQUE,              -- GitHub Delivery ID / 签名 / 请求 ID，防重放与去重
  text TEXT,                      -- 格式化后的通知内容
  push TEXT                       -- 各渠道推送结果汇总
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_source ON events(source, ts);

-- 网页后台配置的推送渠道（支持同类型多实例、按来源过滤、凭据独立存储）
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  sources TEXT NOT NULL DEFAULT '*',
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 网页后台配置的监控来源（/in/<slug>）
CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  adapter TEXT NOT NULL DEFAULT 'generic',
  auth_mode TEXT NOT NULL DEFAULT 'token',
  secret TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO sources (slug, name, adapter, auth_mode, secret, enabled, created_at, updated_at) VALUES
  ('github', 'GitHub', 'github', 'github_sig', '', 1, 0, 0),
  ('website', '网站监控', 'website', 'token', '', 1, 0, 0),
  ('server', '服务器', 'server', 'token', '', 1, 0, 0),
  ('docker', '本地 Docker', 'docker', 'token', '', 1, 0, 0);

-- 演示用「模拟飞书群」收到的消息（真用飞书时不需要这张表）
CREATE TABLE IF NOT EXISTS mock_inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, text TEXT, signed INTEGER);
