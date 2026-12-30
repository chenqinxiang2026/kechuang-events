// 命令行授予角色：node server/grant.cjs <邮箱> <角色代码>
// 用于首次部署时设置超级管理员，或管理员在命令行补授角色。角色代码：student/teacher/college_admin/center_staff/center_director/super_admin
const { db, now } = require('./db.cjs');
const { getAuthUser } = require('./auth.cjs');
const { writeAudit } = require('./audit.cjs');

const [email, roleCode, college] = process.argv.slice(2);
if (!email || !roleCode) {
  console.log('用法：node server/grant.cjs <已注册邮箱> <角色代码> [学院管理员绑定学院]');
  process.exit(1);
}
const user = db.prepare('SELECT * FROM users WHERE email=?').get(String(email).trim().toLowerCase());
if (!user) { console.error('该邮箱尚未注册，请先在网站注册账号'); process.exit(1); }
const role = db.prepare('SELECT * FROM roles WHERE code=?').get(roleCode);
if (!role) { console.error('角色代码不存在：' + roleCode); process.exit(1); }
const scopeCollege = roleCode === 'college_admin' ? String(college || (db.prepare('SELECT college FROM user_profiles WHERE user_id=?').get(user.id) || {}).college || '').trim() : null;
if (roleCode === 'college_admin' && !scopeCollege) { console.error('授予学院赛事管理员需要提供绑定学院，例如：node server/grant.cjs a@b.com college_admin 计算机学院'); process.exit(1); }
db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,scope_college,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','命令行授予',?,?,?, '管理员命令行授予')
  ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', scope_college=excluded.scope_college, reviewed_at=datetime('now'), review_note='管理员命令行授予'`)
  .run(user.id, role.id, scopeCollege, user.id, now());
writeAudit({ actor: user, action: 'role_granted_cli', targetType: 'user_role', targetId: user.id + ':' + roleCode, newState: 'approved', detail: scopeCollege ? '绑定学院:' + scopeCollege : '' });
const after = getAuthUser(user.id);
console.log(`已将角色「${role.name}」授予 ${user.email}；当前角色：${after.roles.join(', ')}`);
db.close();