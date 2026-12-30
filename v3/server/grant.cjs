// 命令行授予角色（V5.0）：node server/grant.cjs <邮箱> <角色代码> [学院名称]
// 首次部署用 super_admin；学院类角色（college_leader / college_admin / college_staff）需提供学院名称，学院不存在时自动在默认学校创建
const { db, now, tx } = require('./db.cjs');
const { getAuthUser } = require('./auth.cjs');
const { writeAudit } = require('./audit.cjs');

const [email, roleCode, college] = process.argv.slice(2);
const COLLEGE_ROLES = { college_leader: 'leader', college_admin: 'admin', college_staff: 'staff' };
if (!email || !roleCode) {
  console.log('用法：node server/grant.cjs <已注册邮箱> <角色代码> [学院名称]');
  console.log('角色代码：student / teacher / college_staff / college_admin / college_leader / center_staff / center_director / super_admin / platform_admin / school_admin');
  console.log('示例：node server/grant.cjs admin@example.com super_admin');
  console.log('示例：node server/grant.cjs leader@example.com college_leader 计算机学院');
  console.log('示例：node server/grant.cjs ptadmin@example.com platform_admin');
  console.log('示例：node server/grant.cjs schooladmin@example.com school_admin GDUST');
  process.exit(1);
}
const user = db.prepare('SELECT * FROM users WHERE email=?').get(String(email).trim().toLowerCase());
if (!user) { console.error('该邮箱尚未注册，请先在网站注册账号'); process.exit(1); }
const role = db.prepare('SELECT * FROM roles WHERE code=?').get(roleCode);
if (!role) { console.error('角色代码不存在：' + roleCode); process.exit(1); }
const defaultSchool = db.prepare('SELECT * FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get() || db.prepare('SELECT * FROM schools ORDER BY id LIMIT 1').get();
let sid = user.school_id || defaultSchool.id;
// V7：学校管理员 / 平台管理员命令行授予；school_admin 可通过第三个参数指定学校代码
let scopedSchool = null;
if (roleCode === 'school_admin') {
  if (college) {
    scopedSchool = db.prepare('SELECT * FROM schools WHERE upper(code)=upper(?)').get(String(college).trim());
    if (!scopedSchool) { console.error('学校代码不存在：' + college); process.exit(1); }
    sid = scopedSchool.id;
    db.prepare("UPDATE users SET school_id=?, updated_at=datetime('now') WHERE id=?").run(sid, user.id);
    db.prepare("UPDATE user_profiles SET school_id=? WHERE user_id=?").run(sid, user.id);
  } else scopedSchool = db.prepare('SELECT * FROM schools WHERE id=?').get(sid);
}
let collegeRow = null;
if (needCollege) {
  const name = String(college || (db.prepare('SELECT college FROM user_profiles WHERE user_id=?').get(user.id) || {}).college || '').trim();
  if (!name) { console.error(`授予「${role.name}」需要提供绑定学院，例如：node server/grant.cjs a@b.com ${roleCode} 计算机学院`); process.exit(1); }
  collegeRow = db.prepare('SELECT * FROM colleges WHERE school_id=? AND name=?').get(sid, name);
  if (!collegeRow) {
    let code = '';
    for (let i = 1; i < 1000; i++) { code = 'C' + String(i).padStart(3, '0'); if (!db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=?').get(sid, code)) break; }
    const info = db.prepare('INSERT INTO colleges(school_id,code,name,status) VALUES (?,?,?,?)').run(sid, code, name, 'active');
    collegeRow = db.prepare('SELECT * FROM colleges WHERE id=?').get(Number(info.lastInsertRowid));
    console.log(`已自动创建学院「${name}」（编号 ${code}），可在「组织架构管理」中完善信息`);
  }
  db.prepare('UPDATE user_profiles SET college=?, college_id=?, school_id=? WHERE user_id=?').run(collegeRow.name, collegeRow.id, sid, user.id);
}
tx(() => {
  db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,scope_college,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','命令行授予',?,?,?, '管理员命令行授予')
    ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', scope_college=excluded.scope_college, reviewed_at=datetime('now'), review_note='管理员命令行授予'`)
    .run(user.id, role.id, collegeRow ? collegeRow.name : null, user.id, now());
  if (collegeRow) {
    const old = db.prepare('SELECT id FROM role_assignments WHERE user_id=? AND role_code=? AND college_id=?').get(user.id, roleCode, collegeRow.id);
    if (old) db.prepare("UPDATE role_assignments SET status='active', granted_by=?, granted_at=datetime('now'), revoked_by=NULL, revoked_at=NULL WHERE id=?").run(user.id, old.id);
    else db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,'college',?,'active',?,'命令行授予')").run(sid, user.id, roleCode, collegeRow.id, user.id);
    const mt = COLLEGE_ROLES[roleCode];
    const existing = db.prepare("SELECT id FROM organization_members WHERE college_id=? AND user_id=? AND member_type=? AND status='active'").get(collegeRow.id, user.id, mt);
    if (!existing) db.prepare("INSERT INTO organization_members(school_id,college_id,user_id,member_type,title,status,created_by) VALUES (?,?,?,?,?,'active',?)").run(sid, collegeRow.id, user.id, mt, '命令行授予', user.id);
  } else if (['center_staff', 'center_director', 'super_admin'].includes(roleCode)) {
    const old = db.prepare('SELECT id FROM role_assignments WHERE user_id=? AND role_code=? AND college_id IS NULL').get(user.id, roleCode);
    if (old) db.prepare("UPDATE role_assignments SET status='active', granted_by=?, granted_at=datetime('now'), revoked_by=NULL, revoked_at=NULL WHERE id=?").run(user.id, old.id);
    else db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,'school',NULL,'active',?,'命令行授予')").run(sid, user.id, roleCode, user.id);
  } else if (roleCode === 'school_admin') {
    const old = db.prepare("SELECT id FROM role_assignments WHERE user_id=? AND school_id=? AND role_code='school_admin' AND college_id IS NULL").get(user.id, sid);
    if (old) db.prepare("UPDATE role_assignments SET status='active', granted_by=?, granted_at=datetime('now'), revoked_by=NULL, revoked_at=NULL WHERE id=?").run(user.id, old.id);
    else db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,'school_admin','school',NULL,'active',?,'命令行授予')").run(sid, user.id, user.id);
  }
  writeAudit({ actor: user, action: 'role_granted_cli', targetType: 'user_role', targetId: user.id + ':' + roleCode, newState: 'approved', detail: (collegeRow ? '绑定学院:' + collegeRow.name : '') + (scopedSchool ? ' 学校:' + scopedSchool.code : ''), schoolId: sid });
});
const after = getAuthUser(user.id);
console.log(`已将角色「${role.name}」授予 ${user.email}${collegeRow ? '（学院：' + collegeRow.name + '）' : ''}；当前角色：${after.roles.join(', ')}`);
console.log('权限数：' + after.permissions.length + '；可使用 node server/grant.cjs 再次授予其他角色');
db.close();