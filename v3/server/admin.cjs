// 个人资料、角色申请与审核、用户管理、工作台总览、收藏
const { db, tx, now, v2 } = require('./db.cjs');
const U = require('./util.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const { destroyUserSessions } = require('./auth.cjs');

const APPLYABLE_ROLES = ['teacher', 'college_admin', 'center_staff', 'center_director', 'super_admin'];
const ROLE_LABEL = { student: '学生', teacher: '指导教师', college_staff: '学院普通工作人员', college_admin: '学院赛事管理员', college_leader: '学院负责人', center_staff: '赛事中心工作人员', center_director: '赛事中心负责人', super_admin: '超级管理员', platform_admin: '平台超级管理员', school_admin: '学校管理员' };

/* ---------------- 个人资料 ---------------- */
function getProfile(userId) {
  const u = db.prepare('SELECT id,email,name,status,email_verified_at,last_login_at,created_at FROM users WHERE id=?').get(userId);
  const p = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(userId) || {};
  return { ...u, profile: p };
}
function updateProfile(user, input, ip = '') {
  const cur = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(user.id) || {};
  const name = input.name === undefined ? null : U.reqStr(input.name, 30, '姓名');
  const next = {
    student_no: input.student_no === undefined ? (cur.student_no || '') : U.str(input.student_no, 30, '学号'),
    college: input.college === undefined ? (cur.college || '') : U.str(input.college, 60, '学院'),
    major: input.major === undefined ? (cur.major || '') : U.str(input.major, 60, '专业'),
    class_name: input.class_name === undefined ? (cur.class_name || '') : U.str(input.class_name, 40, '班级'),
    grade: input.grade === undefined ? (cur.grade || '') : U.str(input.grade, 20, '年级'),
    title: input.title === undefined ? (cur.title || '') : U.str(input.title, 40, '职称/职务'),
    phone: input.phone === undefined ? (cur.phone || '') : U.str(input.phone, 20, '联系电话'),
    bio: input.bio === undefined ? (cur.bio || '') : U.str(input.bio, 300, '个人简介')
  };
  if (next.phone && !/^[0-9+\-\s]{6,20}$/.test(next.phone)) throw U.bad('联系电话格式不正确');
  const identityChanged = next.student_no !== (cur.student_no || '') || next.college !== (cur.college || '') || next.major !== (cur.major || '');
  const verifyStatus = identityChanged ? '待核验' : (cur.verify_status || '待核验');
  // V5：个人资料中的学院名称自动关联组织架构里的学院（仅同校内匹配）
  const collegeRow = next.college ? db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(user.school_id || 1, next.college.trim()) : null;
  const collegeId = collegeRow ? collegeRow.id : null;
  tx(() => {
    db.prepare(`UPDATE user_profiles SET student_no=?, college=?, college_id=?, major=?, class_name=?, grade=?, title=?, phone=?, bio=?, verify_status=?,
        verified_by=CASE WHEN ? THEN NULL ELSE verified_by END, verified_at=CASE WHEN ? THEN NULL ELSE verified_at END, updated_at=datetime('now') WHERE user_id=?`)
      .run(next.student_no, next.college, collegeId, next.major, next.class_name, next.grade, next.title, next.phone, next.bio, verifyStatus, identityChanged ? 1 : 0, identityChanged ? 1 : 0, user.id);
    if (collegeId) db.prepare('UPDATE awards SET college_id=? WHERE user_id=?').run(collegeId, user.id);
    if (name) db.prepare("UPDATE users SET name=?, updated_at=datetime('now') WHERE id=?").run(name, user.id);
    writeAudit({ actor: user, action: 'profile_updated', targetType: 'user', targetId: user.id, detail: identityChanged ? '学号/学院/专业变更，核验状态重置为待核验' : '更新个人资料', ip });
  });
  return getProfile(user.id);
}
// 管理员核验学籍信息（仅超级管理员 / 赛事中心负责人可核验）
function verifyProfile(user, targetUserId, note = '', ip = '') {
  if (!user.roles.some(r => ['super_admin', 'center_director', 'school_admin'].includes(r))) throw U.forbidden('没有核验学籍资料的权限');
  const t = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(Number(targetUserId));
  if (!t) throw U.notFound('用户不存在');
  const tu = db.prepare('SELECT school_id FROM users WHERE id=?').get(t.user_id);
  if (!tu || (tu.school_id || 1) !== (user.school_id || 1)) throw U.forbidden('无权核验其他学校用户的资料');
  if (!t.student_no || !t.college) throw U.bad('该用户尚未填写学号和学院，不能核验');
  tx(() => {
    db.prepare("UPDATE user_profiles SET verify_status='已核验', verified_by=?, verified_at=datetime('now'), updated_at=datetime('now') WHERE user_id=?").run(user.id, t.user_id);
    writeAudit({ actor: user, action: 'profile_verified', targetType: 'user', targetId: t.user_id, oldState: t.verify_status, newState: '已核验', detail: U.str(note, 200, '核验说明'), ip });
  });
  return { ok: true };
}

/* ---------------- 角色申请与审核 ---------------- */
function listRoleCatalog() {
  return db.prepare('SELECT code,name,description FROM roles ORDER BY id').all();
}
function listMyRoles(user) {
  return db.prepare(`SELECT ur.id, r.code, r.name, ur.status, ur.apply_note, ur.review_note, ur.scope_college, ur.created_at, ur.reviewed_at, rv.name reviewer_name
    FROM user_roles ur JOIN roles r ON r.id=ur.role_id LEFT JOIN users rv ON rv.id=ur.reviewed_by WHERE ur.user_id=? ORDER BY ur.id`).all(user.id);
}
function applyRole(user, input, ip = '') {
  const code = String(input.role_code || '');
  if (!APPLYABLE_ROLES.includes(code)) throw U.bad('该角色不支持申请');
  if (user.roles.includes(code)) throw U.conflict('你已拥有该角色');
  if (user.pendingRoles.includes(code)) throw U.conflict('该角色申请正在审核中，请勿重复提交');
  const note = U.reqStr(input.note, 300, '申请说明');
  const role = db.prepare('SELECT * FROM roles WHERE code=?').get(code);
  if (code === 'college_admin' && !(user.profile && user.profile.college)) throw U.bad('申请学院赛事管理员前，请先在个人资料中填写所属学院');
  // 被拒绝后允许重新申请：复用原记录
  const old = db.prepare('SELECT * FROM user_roles WHERE user_id=? AND role_id=?').get(user.id, role.id);
  tx(() => {
    if (old) db.prepare("UPDATE user_roles SET status='pending', apply_note=?, reviewed_by=NULL, reviewed_at=NULL, review_note=NULL, created_at=datetime('now') WHERE id=?").run(note, old.id);
    else db.prepare("INSERT INTO user_roles(user_id,role_id,status,apply_note) VALUES (?,?,'pending',?)").run(user.id, role.id, note);
    writeAudit({ actor: user, action: 'role_applied', targetType: 'user_role', targetId: user.id + ':' + code, newState: 'pending', detail: note, ip });
  });
  return { ok: true, status: 'pending' };
}
function listRoleRequests(user, params = {}) {
  if (!user.permissions.includes('role.review')) throw U.forbidden('没有角色审核权限');
  const q = params.get ? params : new URLSearchParams(params);
  const status = q.get('status') || 'pending';
  const where = ["ur.status=?", 'u.school_id=?'], args = [status, user.school_id || 1];
  if (!user.roles.includes('super_admin')) { where.push("r.code NOT IN ('super_admin','platform_admin','school_admin')"); }
  else { where.push("r.code NOT IN ('platform_admin')"); }
  const rows = db.prepare(`SELECT ur.id, ur.user_id, ur.status, ur.apply_note, ur.review_note, ur.scope_college, ur.created_at, ur.reviewed_at, r.code role_code, r.name role_name,
      u.name user_name, u.email user_email, p.college, p.major, p.student_no
    FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN users u ON u.id=ur.user_id LEFT JOIN user_profiles p ON p.user_id=ur.user_id
    WHERE ${where.join(' AND ')} ORDER BY ur.id DESC LIMIT 200`).all(...args);
  return { rows };
}
function reviewRoleRequest(user, requestId, input, ip = '') {
  if (!user.permissions.includes('role.review')) throw U.forbidden('没有角色审核权限');
  const req = db.prepare('SELECT ur.*, r.code role_code, r.name role_name, u.school_id target_school_id FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN users u ON u.id=ur.user_id WHERE ur.id=?').get(Number(requestId));
  if (!req) throw U.notFound('角色申请不存在');
  if (req.status !== 'pending') throw U.conflict('该申请已处理');
  if ((req.target_school_id || 1) !== (user.school_id || 1)) throw U.forbidden('无权审批其他学校用户的角色申请');
  if (['platform_admin', 'school_admin'].includes(req.role_code)) throw U.forbidden('平台超级管理员与学校管理员角色不能通过角色申请审批');
  if (req.role_code === 'super_admin' && !user.roles.includes('super_admin')) throw U.forbidden('只有超级管理员可以审批超级管理员角色');
  if (req.role_code === 'student') throw U.bad('学生角色为注册默认角色，无需审批');
  const action = String(input.action || '');
  if (!['approve', 'reject'].includes(action)) throw U.bad('操作无效');
  const note = U.str(input.note, 300, '审核意见');
  if (action === 'reject' && !note) throw U.bad('驳回申请时请填写原因');
  let scopeCollege = null;
  if (action === 'approve' && req.role_code === 'college_admin') {
    const p = db.prepare('SELECT college FROM user_profiles WHERE user_id=?').get(req.user_id);
    scopeCollege = U.str(input.college || (p && p.college) || '', 60, '绑定学院');
    if (!scopeCollege) throw U.bad('批准学院赛事管理员时必须指定绑定学院');
  }
  tx(() => {
    db.prepare('UPDATE user_roles SET status=?, reviewed_by=?, reviewed_at=?, review_note=?, scope_college=? WHERE id=?')
      .run(action === 'approve' ? 'approved' : 'rejected', user.id, now(), note || null, scopeCollege, req.id);
    // V5：学院赛事管理员同步写入 role_assignments 与 organization_members，接入学院工作台与分级权限
    if (action === 'approve' && scopeCollege) {
      const stu = db.prepare('SELECT school_id FROM users WHERE id=?').get(req.user_id) || {};
      const sid = stu.school_id || user.school_id || 1;
      let col = db.prepare('SELECT * FROM colleges WHERE school_id=? AND name=?').get(sid, scopeCollege);
      if (!col) {
        let code = ''; for (let i = 1; i < 1000; i++) { code = 'C' + String(i).padStart(3, '0'); if (!db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=?').get(sid, code)) break; }
        const info = db.prepare("INSERT INTO colleges(school_id,code,name,status) VALUES (?,?,?,'active')").run(sid, code, scopeCollege);
        col = db.prepare('SELECT * FROM colleges WHERE id=?').get(Number(info.lastInsertRowid));
      }
      const oldRa = db.prepare('SELECT id FROM role_assignments WHERE user_id=? AND role_code=? AND college_id=?').get(req.user_id, req.role_code, col.id);
      if (oldRa) db.prepare("UPDATE role_assignments SET status='active', granted_by=?, granted_at=datetime('now') WHERE id=?").run(user.id, oldRa.id);
      else db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,'college',?,'active',?,'角色申请审批绑定')").run(sid, req.user_id, req.role_code, col.id, user.id);
      if (!db.prepare("SELECT id FROM organization_members WHERE college_id=? AND user_id=? AND member_type='admin' AND status='active'").get(col.id, req.user_id)) {
        db.prepare("INSERT INTO organization_members(school_id,college_id,user_id,member_type,title,status,created_by) VALUES (?,?,?,'admin','角色申请审批绑定','active',?)").run(sid, col.id, req.user_id, user.id);
      }
      db.prepare('UPDATE user_profiles SET college_id=coalesce(college_id, ?) WHERE user_id=?').run(col.id, req.user_id);
    }
    writeAudit({ actor: user, action: 'role_' + action, targetType: 'user_role', targetId: req.user_id + ':' + req.role_code, oldState: 'pending', newState: action === 'approve' ? 'approved' : 'rejected', detail: (note || '') + (scopeCollege ? ` 绑定学院:${scopeCollege}` : ''), ip });
  });
  notifyUser(req.user_id, {
    type: 'role_result',
    title: action === 'approve' ? `角色申请已通过：${req.role_name}` : `角色申请未通过：${req.role_name}`,
    content: action === 'approve' ? `你申请的「${req.role_name}」角色已通过审核${scopeCollege ? '（数据范围绑定学院：' + scopeCollege + '）' : ''}，请重新登录或刷新页面后查看新的工作入口。` : `你申请的「${req.role_name}」角色未通过审核。原因：${note}`,
    link: '/space', email: false
  });
  return { ok: true, status: action === 'approve' ? 'approved' : 'rejected', scope_college: scopeCollege };
}

/* ---------------- 用户管理（超级管理员） ---------------- */
function listUsers(user, params = {}) {
  if (!user.permissions.includes('user.manage')) throw U.forbidden('没有用户管理权限');
  const q = params.get ? params : new URLSearchParams(params);
  const where = ['u.school_id=?', "NOT EXISTS (SELECT 1 FROM user_roles urx JOIN roles rx ON rx.id=urx.role_id WHERE urx.user_id=u.id AND rx.code='platform_admin' AND urx.status='approved')"], args = [user.school_id || 1];
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(u.name LIKE ? OR u.email LIKE ? OR p.student_no LIKE ?)'); args.push(kw, kw, kw); }
  if (q.get('status')) { where.push('u.status=?'); args.push(q.get('status')); }
  if (q.get('role')) { where.push("(EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND ur.status='approved' AND r.code=?) OR EXISTS (SELECT 1 FROM role_assignments ra WHERE ra.user_id=u.id AND ra.status='active' AND ra.role_code=?))"); args.push(q.get('role'), q.get('role')); }
  const rows = db.prepare(`SELECT u.id,u.email,u.name,u.status,u.school_id,u.email_verified_at,u.last_login_at,u.last_login_ip,u.locked_until,u.failed_login_count,u.created_at,
      p.student_no,p.college,p.major,p.verify_status
    FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE ${where.join(' AND ')} ORDER BY u.id DESC LIMIT 300`).all(...args);
  const ids = rows.map(r => r.id);
  const marks = ids.length ? ids.map(() => '?').join(',') : 'NULL';
  const roleRows = db.prepare(`SELECT ur.user_id, r.code, r.name, ur.scope_college FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.status='approved' AND ur.user_id IN (${marks})`).all(...ids);
  const assignRows = db.prepare(`SELECT ra.user_id, ra.role_code code, r.name, CASE WHEN ra.college_id IS NOT NULL THEN (SELECT name FROM colleges WHERE id=ra.college_id) ELSE NULL END scope_college
    FROM role_assignments ra JOIN roles r ON r.code=ra.role_code WHERE ra.status='active' AND ra.user_id IN (${marks})`).all(...ids);
  const byUser = {};
  for (const r of [...roleRows, ...assignRows]) {
    const list = (byUser[r.user_id] ||= []);
    if (!list.some(x => x.code === r.code)) list.push({ code: r.code, name: r.name, scope_college: r.scope_college || null });
  }
  return rows.map(r => ({ ...r, roles: byUser[r.id] || [], locked: Boolean(r.locked_until && r.locked_until > now()) }));
}
function setUserStatus(user, targetId, status, ip = '') {
  if (!user.permissions.includes('user.manage')) throw U.forbidden('没有用户管理权限');
  if (!['active', 'disabled'].includes(status)) throw U.bad('状态无效');
  const id = Number(targetId);
  if (id === user.id) throw U.bad('不能修改自己的账户状态');
  const t = db.prepare('SELECT * FROM users WHERE id=?').get(id);
  if (!t || (t.school_id || 1) !== (user.school_id || 1)) throw U.notFound('用户不存在');
  if (db.prepare("SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.status='approved' AND r.code='platform_admin'").get(id) || db.prepare("SELECT 1 FROM role_assignments WHERE user_id=? AND role_code='platform_admin' AND status='active'").get(id)) throw U.forbidden('不能通过学校用户管理接口修改平台超级管理员账户');
  tx(() => {
    db.prepare("UPDATE users SET status=?, updated_at=datetime('now') WHERE id=?").run(status, id);
    writeAudit({ actor: user, action: status === 'disabled' ? 'user_disabled' : 'user_enabled', targetType: 'user', targetId: id, oldState: t.status, newState: status, ip });
  });
  if (status === 'disabled') destroyUserSessions(id);
  return { ok: true };
}
function unlockUser(user, targetId, ip = '') {
  if (!user.permissions.includes('user.manage')) throw U.forbidden('没有用户管理权限');
  const t = db.prepare('SELECT * FROM users WHERE id=?').get(Number(targetId));
  if (!t || (t.school_id || 1) !== (user.school_id || 1)) throw U.notFound('用户不存在');
  if (db.prepare("SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.status='approved' AND r.code='platform_admin'").get(t.id) || db.prepare("SELECT 1 FROM role_assignments WHERE user_id=? AND role_code='platform_admin' AND status='active'").get(t.id)) throw U.forbidden('不能通过学校用户管理接口解锁平台超级管理员账户');
  db.prepare('UPDATE users SET failed_login_count=0, locked_until=NULL WHERE id=?').run(t.id);
  writeAudit({ actor: user, action: 'user_unlocked', targetType: 'user', targetId: t.id, oldState: t.locked_until ? 'locked' : 'normal', newState: 'normal', ip });
  return { ok: true };
}

/* ---------------- 收藏 ---------------- */
function listFavorites(user) {
  return db.prepare(`SELECT f.event_id, f.created_at, e.title, ss.date signup_start, se.date signup_end, e.place, c.name category
    FROM user_favorites f JOIN events e ON e.id=f.event_id JOIN categories c ON c.id=e.category_id
    LEFT JOIN schedules ss ON ss.event_id=e.id AND ss.kind='signup_start' LEFT JOIN schedules se ON se.event_id=e.id AND se.kind='signup_end'
    WHERE f.user_id=? AND e.publication='published' AND e.verification='verified' ORDER BY f.created_at DESC`).all(user.id);
}
function addFavorite(user, eventId, ip = '') {
  const e = v2.getEvent(Number(eventId));
  if (!e || e.publication !== 'published' || e.verification !== 'verified') throw U.notFound('赛事不存在或未发布');
  db.prepare('INSERT OR IGNORE INTO user_favorites(user_id,event_id) VALUES (?,?)').run(user.id, e.id);
  writeAudit({ actor: user, action: 'favorite_added', targetType: 'event', targetId: e.id, ip });
  return { ok: true };
}
function removeFavorite(user, eventId, ip = '') {
  db.prepare('DELETE FROM user_favorites WHERE user_id=? AND event_id=?').run(user.id, Number(eventId));
  writeAudit({ actor: user, action: 'favorite_removed', targetType: 'event', targetId: Number(eventId), ip });
  return { ok: true };
}

/* ---------------- 工作台总览（按学院隔离） ---------------- */
function overview(user) {
  if (!user.permissions.includes('dashboard.view')) throw U.forbidden('没有工作台查看权限');
  const all = user.roles.some(r => ['center_staff', 'center_director', 'super_admin', 'school_admin'].includes(r));
  const sid = user.school_id || 1;
  const scopes = user.collegeScopes || [];
  const whereReg = ['r.school_id=?'], argsReg = [sid];
  const whereAward = ['a.school_id=?'], argsAward = [sid];
  if (!all) {
    if (!scopes.length) return { scope: [], registrations: { total: 0 }, awards: { pending: 0 }, teams: 0, events: 0 };
    const marks = scopes.map(() => '?').join(',');
    whereReg.push("trim(coalesce(p.college,'')) IN (" + marks + ")"); argsReg.push(...scopes);
    whereAward.push("trim(coalesce(p.college,'')) IN (" + marks + ")"); argsAward.push(...scopes);
  }
  const where = (whereList, extra) => 'WHERE ' + [...whereList, extra].join(' AND ');
  const regCounts = db.prepare(`SELECT r.status, count(*) n FROM competition_registrations r JOIN users u ON u.id=r.user_id LEFT JOIN user_profiles p ON p.user_id=r.user_id ${where(whereReg, '1=1')} GROUP BY r.status`).all(...argsReg);
  const registrations = { total: 0, draft: 0, pending_submit: 0, pending_review: 0, approved: 0, returned: 0, cancelled: 0, completed: 0 };
  for (const r of regCounts) { registrations[r.status] = r.n; registrations.total += r.n; }
  const awardsPending = db.prepare(`SELECT count(*) n FROM awards a JOIN users u ON u.id=a.user_id LEFT JOIN user_profiles p ON p.user_id=a.user_id ${where(whereAward, "a.status='self_reported'")}`).get(...argsAward).n;
  const teams = all ? db.prepare("SELECT count(*) n FROM teams WHERE status='active' AND school_id=?").get(sid).n : db.prepare(`SELECT count(DISTINCT t.id) n FROM teams t JOIN team_members tm ON tm.team_id=t.id JOIN user_profiles p ON p.user_id=tm.user_id WHERE t.status='active' AND t.school_id=? AND trim(coalesce(p.college,'')) IN (` + scopes.map(() => '?').join(',') + ')').get(sid, ...scopes).n;
  const events = db.prepare("SELECT count(*) n FROM events WHERE publication='published'").get().n;
  return { scope: all ? '全部学院' : scopes.join('、'), registrations, awards_pending: awardsPending, teams, events };
}

module.exports = { APPLYABLE_ROLES, ROLE_LABEL, getProfile, updateProfile, verifyProfile, listRoleCatalog, listMyRoles, applyRole, listRoleRequests, reviewRoleRequest, listUsers, setUserStatus, unlockUser, listFavorites, addFavorite, removeFavorite, overview };