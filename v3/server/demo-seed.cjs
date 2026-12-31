// 演示账号种子：服务启动时幂等执行。
// SMTP 未配置时邮箱验证码发不出，公开注册走不通；演示账号由系统直接创建，
// 普通学生角色（无管理权限），供部门演示/体验登录与报名流程。
// 每次启动把演示账号密码恢复为公布的演示密码并解除锁定，保证演示随时可用；
// 只动 demo@kechuang.local 这一个账号，不影响任何真实用户数据。
const { db, tx, now } = require('./db.cjs');
const auth = require('./auth.cjs');

const DEMO_EMAIL = 'demo@kechuang.local';
const DEMO_PASSWORD = 'Demo123456';
const DEMO_NAME = '演示学生';

function seedDemoAccount() {
  let created = false;
  let existing = db.prepare('SELECT id FROM users WHERE email=?').get(DEMO_EMAIL);
  if (!existing) {
    const school = db.prepare('SELECT id FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get()
      || db.prepare('SELECT id FROM schools ORDER BY id LIMIT 1').get();
    const id = auth.createUser({ email: DEMO_EMAIL, password: DEMO_PASSWORD, name: DEMO_NAME, schoolId: school ? school.id : 1 });
    existing = { id };
    created = true;
  }
  tx(() => {
    const user = existing;
    // 恢复演示密码、激活并解除锁定（演示账号密码公开，改了也会在重启后恢复）
    db.prepare(`UPDATE users SET password_hash=?, name=?, status='active',
      failed_login_count=0, locked_until=NULL, email_verified_at=COALESCE(email_verified_at, ?),
      updated_at=datetime('now') WHERE id=?`)
      .run(auth.hashPassword(DEMO_PASSWORD), DEMO_NAME, now(), user.id);
    // 只保留普通学生角色，清除演示账号可能被误授的任何管理角色
    const student = db.prepare("SELECT id FROM roles WHERE code='student'").get();
    db.prepare('DELETE FROM user_roles WHERE user_id=? AND role_id<>?').run(user.id, student.id);
    db.prepare('DELETE FROM role_assignments WHERE user_id=?').run(user.id);
    db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,reviewed_by,reviewed_at,review_note)
      VALUES (?,?,'approved','演示账号默认角色',NULL,?,'系统自动授予')
      ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', reviewed_at=excluded.reviewed_at`)
      .run(user.id, student.id, now());
    db.prepare('INSERT OR IGNORE INTO user_profiles(user_id,verify_status,school_id) VALUES (?, \'待核验\', (SELECT school_id FROM users WHERE id=?))').run(user.id, user.id);
    db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(user.id);
  });
  const u = auth.getAuthUser(db.prepare('SELECT id FROM users WHERE email=?').get(DEMO_EMAIL).id);
  return { email: DEMO_EMAIL, created, roles: u.roles };
}

module.exports = { seedDemoAccount, DEMO_EMAIL, DEMO_PASSWORD, DEMO_NAME };
