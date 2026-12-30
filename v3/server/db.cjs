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

/* =====================================================================
 * V5.0 增量迁移：学校组织架构、分级 RBAC、学院独立空间、赛事审核工作流、
 * 公告中心、获奖双阶段审核、统计快照、审计增强与多租户（school_id）隔离
 * 只追加表/列与兼容性回填，不删除任何 V2.0 / V3.0 既有表与数据
 * ===================================================================== */
function v5HasColumn(table, col) {
  try { return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col); } catch { return false; }
}
function v5AddColumn(table, col, ddl) {
  if (!v5HasColumn(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}

// ---- 既有表增量列（多租户、学院归属、获奖双阶段）----
v5AddColumn('users', 'school_id', 'INTEGER NOT NULL DEFAULT 1');
v5AddColumn('user_profiles', 'school_id', 'INTEGER NOT NULL DEFAULT 1');
v5AddColumn('user_profiles', 'college_id', 'INTEGER');
v5AddColumn('teams', 'school_id', 'INTEGER NOT NULL DEFAULT 1');
v5AddColumn('teams', 'college_id', 'INTEGER');
v5AddColumn('competition_registrations', 'school_id', 'INTEGER NOT NULL DEFAULT 1');
v5AddColumn('audit_logs', 'school_id', 'INTEGER NOT NULL DEFAULT 1');
v5AddColumn('audit_logs', 'actor_college', 'TEXT');
v5AddColumn('audit_logs', 'module', 'TEXT');
v5AddColumn('audit_logs', 'result', "TEXT NOT NULL DEFAULT 'success'");
const awardsHadOfficial = v5HasColumn('awards', 'official_status');
v5AddColumn('awards', 'school_id', 'INTEGER NOT NULL DEFAULT 1');
v5AddColumn('awards', 'college_id', 'INTEGER');
v5AddColumn('awards', 'award_time', 'TEXT');
v5AddColumn('awards', 'teacher_names', 'TEXT');
v5AddColumn('awards', 'college_verified_by', 'INTEGER');
v5AddColumn('awards', 'college_verified_at', 'TEXT');
v5AddColumn('awards', 'school_verified_by', 'INTEGER');
v5AddColumn('awards', 'school_verified_at', 'TEXT');
v5AddColumn('awards', 'official_status', "TEXT NOT NULL DEFAULT 'self_reported'");

// ---- 新表 ----
db.exec(`
-- 多租户：学校（租户）
CREATE TABLE IF NOT EXISTS schools(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  short_name TEXT,
  region TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  intro TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 二级学院
CREATE TABLE IF NOT EXISTS colleges(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  short_name TEXT,
  intro TEXT,
  leader_name TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, code),
  UNIQUE(school_id, name)
);

-- 专业
CREATE TABLE IF NOT EXISTS majors(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  college_id INTEGER NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  intro TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(college_id, name)
);
CREATE INDEX IF NOT EXISTS idx_majors_college ON majors(college_id);

-- 班级
CREATE TABLE IF NOT EXISTS classes(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  college_id INTEGER NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
  major_id INTEGER REFERENCES majors(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  grade TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(major_id, name)
);
CREATE INDEX IF NOT EXISTS idx_classes_college ON classes(college_id);

-- 学院成员（负责人 / 管理员 / 普通工作人员）
CREATE TABLE IF NOT EXISTS organization_members(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  college_id INTEGER NOT NULL REFERENCES colleges(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_type TEXT NOT NULL CHECK(member_type IN ('leader','admin','staff')),
  title TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','removed')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_org_members_college ON organization_members(college_id, member_type, status);
CREATE INDEX IF NOT EXISTS idx_org_members_user ON organization_members(user_id, status);

-- 角色分配（V5 分级 RBAC：角色 + 学校级/学院级数据范围）
CREATE TABLE IF NOT EXISTS role_assignments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_code TEXT NOT NULL,
  scope_type TEXT NOT NULL DEFAULT 'college' CHECK(scope_type IN ('school','college')),
  college_id INTEGER REFERENCES colleges(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','revoked')),
  granted_by INTEGER REFERENCES users(id),
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_by INTEGER REFERENCES users(id),
  revoked_at TEXT,
  note TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_role_assign_college ON role_assignments(user_id, role_code, college_id) WHERE college_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_role_assign_school ON role_assignments(user_id, role_code) WHERE college_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_role_assign_user ON role_assignments(user_id, status);

-- 权限策略（在默认角色权限基础上按学校做 allow/deny 覆盖）
CREATE TABLE IF NOT EXISTS permission_policies(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL DEFAULT 1,
  role_code TEXT NOT NULL,
  permission_code TEXT NOT NULL,
  effect TEXT NOT NULL CHECK(effect IN ('allow','deny')),
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, role_code, permission_code)
);

-- 赛事运营与多租户归属（每个赛事至多一条）
CREATE TABLE IF NOT EXISTS event_operations(
  event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  school_id INTEGER NOT NULL DEFAULT 1,
  college_id INTEGER REFERENCES colleges(id),
  ownership TEXT NOT NULL DEFAULT 'school' CHECK(ownership IN ('national','school','college')),
  visibility TEXT NOT NULL DEFAULT 'school' CHECK(visibility IN ('public','school','college')),
  source_submission_id INTEGER,
  recommend_level INTEGER NOT NULL DEFAULT 0,
  is_key INTEGER NOT NULL DEFAULT 0,
  is_recommended INTEGER NOT NULL DEFAULT 0,
  homepage_featured INTEGER NOT NULL DEFAULT 0,
  hot_tag TEXT,
  sort_weight INTEGER NOT NULL DEFAULT 0,
  display_start TEXT,
  display_end TEXT,
  display_scope TEXT NOT NULL DEFAULT 'all',
  ops_note TEXT,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_event_ops_school ON event_operations(school_id, ownership, visibility);

-- 学院赛事提交（审核工作流主表）
CREATE TABLE IF NOT EXISTS college_competition_submissions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL DEFAULT 1,
  college_id INTEGER NOT NULL REFERENCES colleges(id),
  type TEXT NOT NULL CHECK(type IN ('college_internal','college_hosted','school_level_apply','national_recommend')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','under_review','approved','returned','scheduled','published','withdrawn','archived')),
  version_no INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  category TEXT,
  level TEXT,
  scope TEXT,
  organizer TEXT,
  host TEXT,
  intro TEXT,
  description TEXT,
  audience TEXT,
  requirements TEXT,
  registration_method TEXT,
  registration_url TEXT,
  notice_url TEXT,
  signup_start TEXT,
  signup_end TEXT,
  preliminary TEXT,
  final TEXT,
  place TEXT,
  team_rule TEXT,
  contact TEXT,
  attachment_name TEXT,
  attachment_stored TEXT,
  display_scope TEXT NOT NULL DEFAULT 'college' CHECK(display_scope IN ('college','school','public')),
  publish_at TEXT,
  published_event_id INTEGER REFERENCES events(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  submitted_by INTEGER REFERENCES users(id),
  submitted_at TEXT,
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_submissions_college ON college_competition_submissions(college_id, status);
CREATE INDEX IF NOT EXISTS idx_submissions_school ON college_competition_submissions(school_id, status);

-- 赛事审核记录（只追加，不覆盖）
CREATE TABLE IF NOT EXISTS competition_review_records(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES college_competition_submissions(id) ON DELETE CASCADE,
  school_id INTEGER NOT NULL DEFAULT 1,
  college_id INTEGER,
  action TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT,
  reviewer_user_id INTEGER REFERENCES users(id),
  reviewer_role TEXT,
  note TEXT,
  snapshot_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_review_records_sub ON competition_review_records(submission_id, id);

-- 赛事提交版本快照（每次提交/重新提交保留一版）
CREATE TABLE IF NOT EXISTS competition_versions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  submission_id INTEGER NOT NULL REFERENCES college_competition_submissions(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_versions_sub ON competition_versions(submission_id, version_no);

-- 公告
CREATE TABLE IF NOT EXISTS announcements(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL DEFAULT 1,
  college_id INTEGER REFERENCES colleges(id),
  title TEXT NOT NULL,
  summary TEXT,
  content TEXT NOT NULL,
  category TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'school_public' CHECK(visibility IN ('school_public','college','role','user_group')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','scheduled','published','withdrawn')),
  is_pinned INTEGER NOT NULL DEFAULT 0,
  publish_at TEXT,
  published_at TEXT,
  withdrawn_at TEXT,
  attachment_name TEXT,
  attachment_stored TEXT,
  author_user_id INTEGER NOT NULL REFERENCES users(id),
  author_role TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ann_school ON announcements(school_id, status, is_pinned, published_at);

CREATE TABLE IF NOT EXISTS announcement_targets(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('college','role','grade','major','user')),
  target_value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ann_targets_ann ON announcement_targets(announcement_id);

CREATE TABLE IF NOT EXISTS announcement_reads(
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(announcement_id, user_id)
);

-- 获奖审核记录（学院初审 / 学校终审）
CREATE TABLE IF NOT EXISTS award_review_records(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  award_id INTEGER NOT NULL REFERENCES awards(id) ON DELETE CASCADE,
  school_id INTEGER NOT NULL DEFAULT 1,
  stage TEXT NOT NULL CHECK(stage IN ('college','school')),
  reviewer_user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL CHECK(action IN ('approve','reject','return')),
  note TEXT,
  from_status TEXT,
  to_status TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_award_review_award ON award_review_records(award_id, id);

-- 统计快照
CREATE TABLE IF NOT EXISTS analytics_snapshots(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL DEFAULT 1,
  snapshot_date TEXT NOT NULL,
  period TEXT NOT NULL DEFAULT 'day',
  payload_json TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, snapshot_date, period)
);

-- 学校级设置（JSON 值）
CREATE TABLE IF NOT EXISTS tenant_settings(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  setting_key TEXT NOT NULL,
  setting_value TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, setting_key)
);
`);

// V5 获奖统一视图：既有 awards 表为唯一事实来源，视图补充学校/学院/官方认证字段
db.exec(`
DROP VIEW IF EXISTS award_records;
CREATE VIEW award_records AS
SELECT a.id, a.school_id, a.college_id, a.user_id, a.event_id, a.title, a.award_level, a.award_name, a.award_time, a.teacher_names,
       a.certificate_name, a.source, a.status, a.official_status, a.verified_by, a.verified_at,
       a.college_verified_by, a.college_verified_at, a.school_verified_by, a.school_verified_at, a.remark, a.created_at
FROM awards a;
`);

// 审计日志只允许追加：禁止修改与删除（含误操作与越权 SQL）
db.exec(`
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, '审计日志不可修改'); END;
CREATE TRIGGER IF NOT EXISTS trg_audit_logs_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, '审计日志不可删除'); END;
`);

// ---- 默认学校（租户）种子：唯一默认学校为广东科技学院，其它学校只能由超级管理员显式创建 ----
let defaultSchool = db.prepare('SELECT * FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get();
if (!defaultSchool) {
  db.prepare("INSERT INTO schools(code,name,short_name,region,contact_phone,status,is_default) VALUES ('GDUST','广东科技学院','广科','广东省东莞市','13536836192','active',1)").run();
  defaultSchool = db.prepare('SELECT * FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get();
}
// 兼容：历史数据未带 school_id 或指向不存在的学校时归入默认学校
db.prepare('UPDATE users SET school_id=? WHERE school_id IS NULL OR school_id NOT IN (SELECT id FROM schools)').run(defaultSchool.id);
db.prepare('UPDATE user_profiles SET school_id=(SELECT school_id FROM users WHERE users.id=user_profiles.user_id) WHERE school_id IS NULL OR school_id=1').run();
db.prepare('UPDATE teams SET school_id=(SELECT school_id FROM users WHERE users.id=teams.captain_user_id) WHERE school_id IS NULL OR school_id=1').run();
db.prepare('UPDATE competition_registrations SET school_id=(SELECT school_id FROM users WHERE users.id=competition_registrations.user_id) WHERE school_id IS NULL OR school_id=1').run();

// ---- RBAC 增量同步：角色/权限目录以 constants.cjs 为准（只增改、不删除角色与权限记录）----
(function syncRbac() {
  const upRole = db.prepare('INSERT INTO roles(code,name,description) VALUES (?,?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name, description=excluded.description');
  const upPerm = db.prepare('INSERT INTO permissions(code,name) VALUES (?,?) ON CONFLICT(code) DO UPDATE SET name=excluded.name');
  db.exec('BEGIN');
  try {
    for (const p of PERMISSIONS) upPerm.run(p[0], p[1]);
    for (const r of ROLES) upRole.run(r.code, r.name, r.description);
    const roleId = Object.fromEntries(db.prepare('SELECT id,code FROM roles').all().map(r => [r.code, r.id]));
    const permId = Object.fromEntries(db.prepare('SELECT id,code FROM permissions').all().map(p => [p.code, p.id]));
    const insRP = db.prepare('INSERT OR IGNORE INTO role_permissions(role_id,permission_id) VALUES (?,?)');
    const delRP = db.prepare('DELETE FROM role_permissions WHERE role_id=? AND permission_id=?');
    for (const [code, perms] of Object.entries(ROLE_PERMISSIONS)) {
      const cur = db.prepare('SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id WHERE rp.role_id=?').all(roleId[code]).map(x => x.code);
      for (const c of cur) if (!perms.includes(c)) delRP.run(roleId[code], permId[c]);
      for (const c of perms) insRP.run(roleId[code], permId[c]);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
})();

// ---- 兼容回填：用户学院 -> college_id；获奖 -> school_id/college_id/official_status ----
db.exec(`
UPDATE user_profiles SET college_id=(SELECT c.id FROM colleges c WHERE c.school_id=user_profiles.school_id AND c.name=trim(user_profiles.college))
  WHERE college_id IS NULL AND trim(coalesce(college,''))<>'';
UPDATE awards SET school_id=(SELECT school_id FROM users WHERE users.id=awards.user_id) WHERE school_id IS NULL OR school_id=1;
UPDATE awards SET college_id=(SELECT college_id FROM user_profiles WHERE user_profiles.user_id=awards.user_id) WHERE college_id IS NULL;
`);
if (!awardsHadOfficial) {
  // 旧数据兼容：V3 自填 -> self_reported；已核验按核验人角色归入学院审核或学校认证；未通过 -> rejected
  db.exec(`
UPDATE awards SET official_status = CASE
  WHEN status='rejected' THEN 'rejected'
  WHEN status='verified' AND verified_by IN (
    SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id=ur.role_id
    WHERE ur.status='approved' AND r.code IN ('center_staff','center_director','super_admin')
  ) THEN 'school_approved'
  WHEN status='verified' THEN 'college_approved'
  ELSE 'self_reported' END
WHERE official_status='self_reported';
`);
}

db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (5,'v5.0-org-rbac-multitenant-governance')").run();

/* =====================================================================
 * V7.0 多高校租户、学校独立空间、软件授权与平台运营
 * 只追加表/列/视图/索引与兼容回填，不删除 V2 / V3 / V5 任何表与数据
 * ===================================================================== */
function v7HasColumn(table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
}
db.exec(`
CREATE TABLE IF NOT EXISTS school_branding(
  school_id INTEGER PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
  english_name TEXT, platform_name TEXT, logo_stored TEXT, logo_mime TEXT, logo_url TEXT,
  primary_color TEXT NOT NULL DEFAULT '#2452d6', secondary_color TEXT NOT NULL DEFAULT '#12b5a5',
  hero_title TEXT, hero_subtitle TEXT, footer_text TEXT,
  homepage_json TEXT NOT NULL DEFAULT '{}',
  updated_by INTEGER REFERENCES users(id), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS school_domains(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  domain TEXT NOT NULL UNIQUE,
  domain_type TEXT NOT NULL DEFAULT 'custom' CHECK(domain_type IN ('subdomain','custom')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  verification_token TEXT NOT NULL,
  verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','verified','disabled')),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_school_domains_school ON school_domains(school_id, status);
CREATE TABLE IF NOT EXISTS school_modules(
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  module_code TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  granted_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY(school_id, module_code)
);
CREATE TABLE IF NOT EXISTS school_licenses(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_no TEXT NOT NULL UNIQUE,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  license_type TEXT NOT NULL CHECK(license_type IN ('trial','standard','professional','custom')),
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('pending','active','paused','terminated')),
  feature_scope TEXT NOT NULL DEFAULT '[]',
  max_users INTEGER NOT NULL DEFAULT 0,
  max_colleges INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_school_licenses_school ON school_licenses(school_id, status);
CREATE TABLE IF NOT EXISTS school_license_records(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id INTEGER NOT NULL REFERENCES school_licenses(id) ON DELETE CASCADE,
  school_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  from_status TEXT, to_status TEXT,
  detail TEXT, operator_id INTEGER REFERENCES users(id), ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_license_records_license ON school_license_records(license_id, id);
CREATE TABLE IF NOT EXISTS school_integrations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  integration_type TEXT NOT NULL CHECK(integration_type IN ('oidc','oauth2','saml2','cas')),
  name TEXT, issuer TEXT, client_id TEXT, callback_url TEXT,
  authorization_endpoint TEXT, token_endpoint TEXT, userinfo_endpoint TEXT,
  certificate_ref TEXT, secret_enc TEXT, mapping_rules TEXT,
  enabled INTEGER NOT NULL DEFAULT 0, configured INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(school_id, integration_type)
);
CREATE TABLE IF NOT EXISTS school_sync_jobs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  sync_type TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'manual', dry_run INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  total INTEGER NOT NULL DEFAULT 0, success_count INTEGER NOT NULL DEFAULT 0, failed_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0, conflict_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT, finished_at TEXT, error_message TEXT,
  payload_json TEXT, result_json TEXT, retry_of INTEGER, idempotency_key TEXT,
  created_by INTEGER REFERENCES users(id), created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sync_jobs_school ON school_sync_jobs(school_id, id DESC);
CREATE TABLE IF NOT EXISTS school_sync_schedules(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
  sync_type TEXT NOT NULL, records_json TEXT NOT NULL DEFAULT '[]',
  interval_minutes INTEGER NOT NULL DEFAULT 1440,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_at TEXT, next_run_at TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS school_onboarding(
  school_id INTEGER PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress','completed')),
  steps_json TEXT NOT NULL DEFAULT '{}',
  isolation_checked_at TEXT, isolation_result TEXT,
  started_by INTEGER REFERENCES users(id), completed_by INTEGER REFERENCES users(id), completed_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS platform_settings(
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS ai_usage_logs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL, college_id INTEGER, user_id INTEGER,
  feature TEXT NOT NULL, action TEXT NOT NULL DEFAULT 'request',
  tokens INTEGER NOT NULL DEFAULT 0, meta_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_school ON ai_usage_logs(school_id, created_at);
CREATE TABLE IF NOT EXISTS preparation_plans(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL, user_id INTEGER NOT NULL, college_id INTEGER,
  title TEXT NOT NULL, goal TEXT, plan_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_prep_school_user ON preparation_plans(school_id, user_id);
CREATE TABLE IF NOT EXISTS knowledge_documents(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  school_id INTEGER NOT NULL, college_id INTEGER,
  title TEXT NOT NULL, category TEXT, content TEXT NOT NULL, tags TEXT,
  owner_user_id INTEGER,
  visibility TEXT NOT NULL DEFAULT 'school' CHECK(visibility IN ('school','college','private')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_knowledge_school ON knowledge_documents(school_id, visibility);

CREATE VIEW IF NOT EXISTS school_settings AS
  SELECT school_id, setting_key, setting_value, updated_by, updated_at FROM tenant_settings;
CREATE VIEW IF NOT EXISTS school_admins AS
  SELECT ra.id, ra.school_id, ra.user_id, ra.role_code, ra.status, u.email, u.name, ra.granted_at
  FROM role_assignments ra JOIN users u ON u.id=ra.user_id
  WHERE ra.role_code='school_admin' AND ra.status='active' AND ra.college_id IS NULL;
CREATE VIEW IF NOT EXISTS school_members AS
  SELECT u.id AS user_id, u.school_id, u.email, u.name, u.status FROM users u;
CREATE VIEW IF NOT EXISTS school_audit_logs AS
  SELECT * FROM audit_logs WHERE school_id IS NOT NULL;
`);

// 既有表增量列（租户归属）
if (!v7HasColumn('notifications', 'school_id')) db.exec('ALTER TABLE notifications ADD COLUMN school_id INTEGER NOT NULL DEFAULT 1');
if (!v7HasColumn('registration_attachments', 'school_id')) db.exec('ALTER TABLE registration_attachments ADD COLUMN school_id INTEGER NOT NULL DEFAULT 1');
if (!v7HasColumn('guidance_records', 'school_id')) db.exec('ALTER TABLE guidance_records ADD COLUMN school_id INTEGER NOT NULL DEFAULT 1');

// 兼容回填：通知 / 报名附件 / 指导材料按用户学校归属；历史报名/团队补齐学校归属
db.exec(`
UPDATE notifications SET school_id = coalesce((SELECT school_id FROM users WHERE users.id=notifications.user_id), 1) WHERE school_id IS NULL OR school_id=1;
UPDATE competition_registrations SET school_id = coalesce((SELECT school_id FROM users WHERE users.id=competition_registrations.user_id), 1) WHERE school_id IS NULL OR school_id=1;
UPDATE teams SET school_id = coalesce((SELECT school_id FROM users WHERE users.id=teams.captain_user_id), 1) WHERE school_id IS NULL OR school_id=1;
UPDATE registration_attachments SET school_id = coalesce((SELECT r.school_id FROM competition_registrations r WHERE r.id=registration_attachments.registration_id), 1) WHERE school_id IS NULL OR school_id=1;
UPDATE guidance_records SET school_id = coalesce((SELECT p.school_id FROM teacher_guidance g JOIN user_profiles p ON p.user_id=g.teacher_user_id WHERE g.id=guidance_records.guidance_id), 1) WHERE school_id IS NULL OR school_id=1;
INSERT OR IGNORE INTO school_branding(school_id) SELECT id FROM schools;
INSERT OR IGNORE INTO school_onboarding(school_id,status,completed_at) SELECT id, CASE WHEN is_default=1 THEN 'completed' ELSE 'in_progress' END, CASE WHEN is_default=1 THEN datetime('now') ELSE NULL END FROM schools;
INSERT OR IGNORE INTO school_modules(school_id,module_code,enabled) SELECT s.id, m.code, 1 FROM schools s, (SELECT 'events_hall' code UNION ALL SELECT 'national_events' UNION ALL SELECT 'school_events' UNION ALL SELECT 'email_login' UNION ALL SELECT 'registration' UNION ALL SELECT 'teams' UNION ALL SELECT 'guidance' UNION ALL SELECT 'ai_assistant' UNION ALL SELECT 'ai_prep' UNION ALL SELECT 'calendar' UNION ALL SELECT 'email_notify' UNION ALL SELECT 'college_manage' UNION ALL SELECT 'analytics' UNION ALL SELECT 'awards' UNION ALL SELECT 'announcements' UNION ALL SELECT 'files') m;
INSERT OR IGNORE INTO platform_settings(setting_key,setting_value) VALUES ('platform_name','"广东科技学院·高校科创赛事软件平台"'),('base_domain','"kc.example.com"'),('support_email','""'),('default_trial_days','30'),('license_expiring_days','30');
`);

// 角色与权限增量同步（老库新增 V7 角色 / 权限；幂等）
{
  const insRoleV7 = db.prepare('INSERT OR IGNORE INTO roles(code,name,description) VALUES (?,?,?)');
  const insPermV7 = db.prepare('INSERT OR IGNORE INTO permissions(code,name) VALUES (?,?)');
  for (const r of ROLES) insRoleV7.run(r.code, r.name, r.description);
  for (const p of PERMISSIONS) insPermV7.run(p[0], p[1]);
  const roleIdV7 = Object.fromEntries(db.prepare('SELECT id,code FROM roles').all().map(r => [r.code, r.id]));
  const permIdV7 = Object.fromEntries(db.prepare('SELECT id,code FROM permissions').all().map(p => [p.code, p.id]));
  const insRPV7 = db.prepare('INSERT OR IGNORE INTO role_permissions(role_id,permission_id) VALUES (?,?)');
  for (const [code, perms] of Object.entries(ROLE_PERMISSIONS)) for (const p of perms) if (roleIdV7[code] && permIdV7[p]) insRPV7.run(roleIdV7[code], permIdV7[p]);
}

db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (7,'v7.0-multi-school-tenant-license-platform')").run();

/* =====================================================================
 * V8.0 增量迁移：赛事展示分区（当前赛事 / 往届回顾 / 通知公告公示类）
 * 只追加列与索引，不修改、不删除 V2 / V3 / V5 / V7 既有数据
 * ===================================================================== */
function v8HasColumn(table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === col);
}
if (!v8HasColumn('events', 'content_section')) {
  db.exec("ALTER TABLE events ADD COLUMN content_section TEXT NOT NULL DEFAULT 'current'");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_events_public_section ON events(publication, verification, content_section)");
db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (8,'v8.0-content-display-verification')").run();

/* =====================================================================
 * V8.0 增量迁移：赛事智能运营中心（预警处理记录）
 * 只追加表与索引，不修改、不删除既有业务数据
 * ===================================================================== */
db.exec(`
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
`);
db.prepare("INSERT OR IGNORE INTO schema_migrations(version,name) VALUES (9,'v8.0-ops-intelligence-center')").run();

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