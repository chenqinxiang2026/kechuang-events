-- V8.0 赛事智能运营中心增量迁移（version = 9）
-- 幂等：可重复执行；只追加表与索引，不修改、不删除既有业务数据。
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS ops_alert_acks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL DEFAULT 1,
  alert_key TEXT NOT NULL,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  state TEXT NOT NULL DEFAULT 'acked' CHECK(state IN ('acked','resolved')),
  note TEXT,
  handled_by INTEGER REFERENCES users(id),
  handled_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, alert_key)
);

CREATE INDEX IF NOT EXISTS idx_ops_alert_acks_school ON ops_alert_acks(school_id, handled_at);

INSERT OR IGNORE INTO schema_migrations(version, name) VALUES (9, 'v8.0-ops-intelligence-center');
