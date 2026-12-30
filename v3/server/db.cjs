// V3.0 数据库层：复用 V2.0 的 SQLite 数据库与赛事表，向同一数据库增量追加 V3.0 账户/报名/团队/指导/通知/审计表。
// 默认数据库文件：仓库 v2/data/events.sqlite（可用环境变量 EVENT_DB 覆盖，测试使用 :memory:）。
const path = require('node:path');
const fs = require('node:fs');
if (!process.env.EVENT_DB) process.env.EVENT_DB = path.join(__dirname, '..', '..', 'v2', 'data', 'events.sqlite');

// v2/db.cjs 打开数据库并创建 V2.0 表（events、schedules、categories 等），V3.0 在其上追加表，保证旧数据兼容。
const v2 = require('../../v2/db.cjs');
const db = v2.db;
const { ROLES, PERMISSIONS, ROLE_PERMISSIONS } = require('./constants.cjs');

db.exec(`
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migrations(
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 1. 用户账户
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  email_verified_at TEXT,
  failed_login_count INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  last_login_at TEXT,
  last_login_ip TEXT,
  last_login_ua TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 2. 用户资料（学号/学院/专业在未接学籍系统前标注“待核验”）
CREATE TABLE IF NOT EXISTS user_profiles(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  student_no TEXT,
  college TEXT,
  major TEXT,
  class_name TEXT,
  grade TEXT,
  title TEXT,
  phone TEXT,
  bio TEXT,
  verify_status TEXT NOT NULL DEFAULT '待核验' CHECK(verify_status IN ('待核验','已核验')),
  verified_by INTEGER REFERENCES users(id),
  verified_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3-5. 角色、权限、角色权限关联、用户角色（同一账号可经审核拥有多个角色）
CREATE TABLE IF NOT EXISTS roles(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT
);
CREATE TABLE IF NOT EXISTS permissions(
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS role_permissions(
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY(role_id, permission_id)
);
CREATE TABLE IF NOT EXISTS user_roles(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  apply_note TEXT,
  scope_college TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, role_id)
);

-- 6. 邮箱验证码（只保存哈希，不保存明文；5 分钟过期、一次性使用、限频、限次）
CREATE TABLE IF NOT EXISTS email_verifications(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL COLLATE NOCASE,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','login','reset_password','change_email')),
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_verifications_lookup ON email_verifications(email, purpose, created_at);

-- 登录会话（Cookie 中只放随机令牌，数据库只存哈希）
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf_token TEXT NOT NULL,
  ip TEXT,
  ua TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen_at TEXT,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- 7-9. 团队、成员、邀请
CREATE TABLE IF NOT EXISTS teams(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id),
  name TEXT NOT NULL,
  captain_user_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','locked','disbanded')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(event_id, name)
);
CREATE TABLE IF NOT EXISTS team_members(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('captain','member')),
  joined_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(team_id, user_id)
);
CREATE TABLE IF NOT EXISTS team_invitations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  inviter_user_id INTEGER NOT NULL REFERENCES users(id),
  invitee_email TEXT NOT NULL COLLATE NOCASE,
  invitee_user_id INTEGER REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','withdrawn','expired')),
  message TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_team_invitations_email ON team_invitations(invitee_email, status);
CREATE TABLE IF NOT EXISTS team_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  actor_user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 10-12. 报名、报名成员、报名附件
CREATE TABLE IF NOT EXISTS competition_registrations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  team_id INTEGER REFERENCES teams(id),
  mode TEXT NOT NULL DEFAULT 'internal' CHECK(mode IN ('internal','external')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_submit','pending_review','approved','returned','cancelled','completed')),
  form_data TEXT NOT NULL DEFAULT '{}',
  external_url TEXT,
  self_confirmed_external INTEGER NOT NULL DEFAULT 0,
  review_note TEXT,
  submitted_at TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- 防止同一用户对同一赛事重复有效报名（已取消的记录不占名额）
CREATE UNIQUE INDEX IF NOT EXISTS uq_reg_event_user ON competition_registrations(event_id, user_id) WHERE status <> 'cancelled';
-- 防止同一团队对同一赛事重复报名
CREATE UNIQUE INDEX IF NOT EXISTS uq_reg_event_team ON competition_registrations(event_id, team_id) WHERE team_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS idx_reg_status ON competition_registrations(status, event_id);

CREATE TABLE IF NOT EXISTS registration_members(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_id INTEGER NOT NULL REFERENCES competition_registrations(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id),
  name TEXT NOT NULL,
  student_no TEXT,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  is_external INTEGER NOT NULL DEFAULT 0,
  UNIQUE(registration_id, email)
);
CREATE TABLE IF NOT EXISTS registration_attachments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  registration_id INTEGER NOT NULL REFERENCES competition_registrations(id) ON DELETE CASCADE,
  uploader_user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 13-14. 指导教师关系与指导记录（意见、备赛进度、指导材料）
CREATE TABLE IF NOT EXISTS teacher_guidance(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  team_id INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id),
  teacher_user_id INTEGER NOT NULL REFERENCES users(id),
  requested_by INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected','revoked')),
  message TEXT,
  response_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT,
  UNIQUE(team_id, teacher_user_id)
);
CREATE TABLE IF NOT EXISTS guidance_records(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guidance_id INTEGER NOT NULL REFERENCES teacher_guidance(id) ON DELETE CASCADE,
  author_user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL CHECK(type IN ('comment','progress','material','meeting')),
  title TEXT,
  content TEXT,
  progress INTEGER CHECK(progress IS NULL OR (progress >= 0 AND progress <= 100)),
  stored_name TEXT,
  original_name TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 15. 收藏
CREATE TABLE IF NOT EXISTS user_favorites(
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(user_id, event_id)
);

-- 16-17. 通知与通知设置
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  link TEXT,
  event_id INTEGER,
  read_at TEXT,
  email_status TEXT NOT NULL DEFAULT 'not_requested',
  email_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at);
CREATE TABLE IF NOT EXISTS notification_settings(
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_enabled INTEGER NOT NULL DEFAULT 1,
  deadline_reminder INTEGER NOT NULL DEFAULT 1,
  review_result INTEGER NOT NULL DEFAULT 1,
  invitation INTEGER NOT NULL DEFAULT 1,
  guidance INTEGER NOT NULL DEFAULT 1,
  system_alert INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 18. 获奖（区分自填 self_reported 与管理员核验 verified / rejected）
CREATE TABLE IF NOT EXISTS awards(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER REFERENCES events(id),
  title TEXT NOT NULL,
  award_level TEXT,
  award_name TEXT,
  certificate_name TEXT,
  certificate_stored TEXT,
  source TEXT NOT NULL DEFAULT 'self' CHECK(source IN ('self','admin')),
  status TEXT NOT NULL DEFAULT 'self_reported' CHECK(status IN ('self_reported','verified','rejected')),
  verified_by INTEGER REFERENCES users(id),
  verified_at TEXT,
  remark TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_awards_user ON awards(user_id, status);

-- 19. 审计日志
CREATE TABLE IF NOT EXISTS audit_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id),
  actor_role TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  old_state TEXT,
  new_state TEXT,
  detail TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_target ON audit_logs(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at);

-- 赛事报名设置（字段按赛事动态配置）
CREATE TABLE IF NOT EXISTS event_settings(
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  signup_mode TEXT NOT NULL DEFAULT 'external' CHECK(signup_mode IN ('internal','external','both')),
  external_url TEXT,
  fields_json TEXT NOT NULL DEFAULT '[]',
  min_team_size INTEGER NOT NULL DEFAULT 1,
  max_team_size INTEGER NOT NULL DEFAULT 1,
  team_allowed INTEGER NOT NULL DEFAULT 0,
  allow_teacher INTEGER NOT NULL DEFAULT 1,
  instructions TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// 角色与权限种子
const seed = db.prepare('SELECT count(*) n FROM roles').get();
if (!seed.n) {
  db.exec('BEGIN');
  try {
    const insRole = db.prepare('INSERT INTO roles(code,name,description) VALUES (?,?,?)');
    const insPerm = db.prepare('INSERT INTO permissions(code,name) VALUES (?,?)');
    for (const p of PERMISSIONS) insPerm.run(p[0], p[1]);
    for (const r of ROLES) insRole.run(r.code, r.name, r.description);
    const roleId = Object.fromEntries(db.prepare('SELECT id,code FROM roles').all().map(r => [r.code, r.id]));
    const permId = Object.fromEntries(db.prepare('SELECT id,code FROM permissions').all().map(p => [p.code, p.id]));
    const insRP = db.prepare('INSERT OR IGNORE INTO role_permissions(role_id,permission_id) VALUES (?,?)');
    for (const [code, perms] of Object.entries(ROLE_PERMISSIONS)) for (const p of perms) insRP.run(roleId[code], permId[p]);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (3,'v3.0-accounts-registration')").run();

// 通用事务封装
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}

// ISO 格式的 UTC 时间（与 SQLite datetime('now') 同格式，便于字符串比较）
function now(offsetSeconds = 0) {
  return new Date(Date.now() + offsetSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { db, v2, tx, now };