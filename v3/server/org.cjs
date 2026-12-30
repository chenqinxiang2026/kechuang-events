// V5.0 学校组织架构与分级权限：学校（租户）、学院、专业、班级、学院成员与角色分配、权限策略
const crypto = require('node:crypto');
const { db, tx, now } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const { hashPassword } = require('./auth.cjs');

const CODE_RE = /^[A-Za-z0-9_-]{2,20}$/;

/* ======================= 范围解析 ======================= */
function isSchoolWide(user) {
  return Boolean(user && user.roles && user.roles.some(r => ['center_staff', 'center_director', 'super_admin', 'school_admin'].includes(r)));
}
function getSchool(id) { return db.prepare('SELECT * FROM schools WHERE id=?').get(Number(id)); }
function defaultSchool() { return db.prepare('SELECT * FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get() || db.prepare('SELECT * FROM schools ORDER BY id LIMIT 1').get(); }
function getCollege(id) { return db.prepare('SELECT * FROM colleges WHERE id=?').get(Number(id)); }

// 当前用户可管理的学院 ID 列表：V5 role_assignments.college_id + V3 user_roles.scope_college（按学院名称）+ organization_members
function userCollegeIds(user) {
  if (!user) return [];
  const ids = new Set();
  for (const a of user.assignments || []) if (a.college_id) ids.add(a.college_id);
  for (const id of user.collegeIds || []) ids.add(id);
  for (const name of user.collegeScopes || []) {
    const c = db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(user.school_id || 1, String(name).trim());
    if (c) ids.add(c.id);
  }
  const rows = db.prepare("SELECT college_id FROM organization_members WHERE user_id=? AND status='active'").all(user.id);
  for (const r of rows) ids.add(r.college_id);
  return [...ids];
}

function assertSchoolWide(user, msg = '该操作仅限赛事中心或超级管理员') {
  if (!isSchoolWide(user)) throw U.forbidden(msg);
}
// 校验并可访问某学院：学校级可访问本校任意学院；学院级只能访问自己绑定的学院
function assertCollege(user, collegeId, { schoolWide = true } = {}) {
  const c = getCollege(collegeId);
  if (!c || c.school_id !== (user.school_id || 1)) throw U.notFound('学院不存在或不属于当前学校');
  const wide = isSchoolWide(user);
  if (wide) return schoolWide ? c : (() => { throw U.forbidden('该操作需由学院人员完成'); })();
  if (!userCollegeIds(user).includes(c.id)) throw U.forbidden('无权访问其他学院的数据');
  return c;
}

// 学院工作台默认学院：显式传入必须有权；未传时取绑定学院（多学院时取第一个）
function resolveWorkspaceCollege(user, requestedId) {
  if (requestedId !== undefined && requestedId !== null && requestedId !== '' && requestedId !== 'all') {
    return assertCollege(user, Number(requestedId));
  }
  const ids = userCollegeIds(user);
  if (!ids.length) {
    if (isSchoolWide(user)) throw U.bad('请先选择要查看的学院（缺少 college_id 参数）');
    throw U.forbidden('当前账号尚未绑定学院，请联系赛事中心或超级管理员在组织架构中分配');
  }
  const c = getCollege(ids[0]);
  if (!c) throw U.notFound('学院不存在');
  return c;
}
function inCollege(user, collegeId) {
  return Boolean(collegeId) && userCollegeIds(user).includes(Number(collegeId));
}
// 用于“内容可见性”的学院归属：管理范围 + 用户个人资料所属学院（学生/教师本人所在学院）
function viewerCollegeIds(user) {
  if (!user) return [];
  const ids = new Set(userCollegeIds(user));
  const p = user.profile || db.prepare('SELECT college_id, college FROM user_profiles WHERE user_id=?').get(user.id);
  if (p) {
    if (p.college_id) ids.add(p.college_id);
    else if (p.college) {
      const c = db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(user.school_id || 1, String(p.college).trim());
      if (c) ids.add(c.id);
    }
  }
  return [...ids];
}

/* ======================= 学校（租户） ======================= */
function listSchools(user) {
  if (!user.permissions.includes('tenant.manage') && !user.permissions.includes('school.manage') && !user.permissions.includes('platform.manage')) throw U.forbidden('没有学校管理权限');
  const rows = db.prepare('SELECT * FROM schools ORDER BY is_default DESC, id').all();
  return rows.map(s => ({
    ...s,
    colleges: db.prepare('SELECT count(*) n FROM colleges WHERE school_id=?').get(s.id).n,
    users: db.prepare('SELECT count(*) n FROM users WHERE school_id=?').get(s.id).n
  }));
}
function schoolPayload(input, partial = false) {
  const out = {};
  if (!partial || input.name !== undefined) out.name = U.reqStr(input.name, 60, '学校名称');
  if (!partial || input.code !== undefined) {
    const code = U.reqStr(input.code, 20, '学校代码');
    if (!CODE_RE.test(code)) throw U.bad('学校代码只能由 2-20 位字母、数字、下划线或短横线组成');
    out.code = code.toUpperCase();
  }
  if (input.short_name !== undefined) out.short_name = U.str(input.short_name, 20, '学校简称');
  if (input.region !== undefined) out.region = U.str(input.region, 60, '所在地区');
  if (input.contact_email !== undefined) out.contact_email = U.str(input.contact_email, 80, '联系邮箱');
  if (input.contact_phone !== undefined) out.contact_phone = U.str(input.contact_phone, 30, '联系电话');
  if (input.intro !== undefined) out.intro = U.str(input.intro, 500, '学校简介');
  return out;
}
function createSchool(user, input, ip = '') {
  if (!user.permissions.includes('tenant.manage') && !user.permissions.includes('platform.manage')) throw U.forbidden('只有平台管理员或超级管理员可以创建学校（多租户授权部署）');
  const d = schoolPayload(input, false);
  if (db.prepare('SELECT id FROM schools WHERE code=?').get(d.code)) throw U.conflict('学校代码已存在');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO schools(code,name,short_name,region,contact_email,contact_phone,intro,status,is_default) VALUES (?,?,?,?,?,?,?,?,0)')
      .run(d.code, d.name, d.short_name || null, d.region || null, d.contact_email || null, d.contact_phone || null, d.intro || null, 'active');
    const sid = Number(info.lastInsertRowid);
    // V7：为新学校初始化独立品牌、开通流程与模块授权基线
    db.prepare('INSERT OR IGNORE INTO school_branding(school_id) VALUES (?)').run(sid);
    db.prepare("INSERT OR IGNORE INTO school_onboarding(school_id,status,steps_json,started_by) VALUES (?,'in_progress','{}',?)").run(sid, user.id);
    const insMod = db.prepare('INSERT OR IGNORE INTO school_modules(school_id,module_code,enabled) VALUES (?,?,1)');
    for (const [code] of C.SCHOOL_MODULES) insMod.run(sid, code);
    writeAudit({ actor: user, action: 'school_created', targetType: 'school', targetId: sid, newState: 'active', detail: `${d.code} ${d.name}`, ip, schoolId: user.school_id || 1 });
    return sid;
  });
  return { ok: true, id, school: getSchool(id) };
}
function updateSchool(user, schoolId, input, ip = '') {
  const s = getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const canManage = user.permissions.includes('tenant.manage') || (user.permissions.includes('school.manage') && s.id === (user.school_id || 1));
  if (!canManage) throw U.forbidden('没有修改该学校信息的权限');
  const d = schoolPayload(input, true);
  if (s.is_default && d.code && d.code !== s.code) throw U.bad('默认学校的代码不可修改');
  if (d.code && d.code !== s.code && db.prepare('SELECT id FROM schools WHERE code=? AND id<>?').get(d.code, s.id)) throw U.conflict('学校代码已存在');
  tx(() => {
    db.prepare(`UPDATE schools SET code=COALESCE(?,code), name=COALESCE(?,name), short_name=COALESCE(?,short_name), region=COALESCE(?,region),
      contact_email=COALESCE(?,contact_email), contact_phone=COALESCE(?,contact_phone), intro=COALESCE(?,intro), updated_at=datetime('now') WHERE id=?`)
      .run(d.code ?? null, d.name ?? null, d.short_name ?? null, d.region ?? null, d.contact_email ?? null, d.contact_phone ?? null, d.intro ?? null, s.id);
    writeAudit({ actor: user, action: 'school_updated', targetType: 'school', targetId: s.id, oldState: s.name, newState: d.name || s.name, detail: JSON.stringify(d), ip });
  });
  return { ok: true, school: getSchool(s.id) };
}
function setSchoolStatus(user, schoolId, status, ip = '') {
  if (!user.permissions.includes('tenant.manage') && !user.permissions.includes('platform.manage')) throw U.forbidden('只有平台管理员或超级管理员可以启用/停用学校');
  if (!['active', 'disabled'].includes(status)) throw U.bad('状态无效');
  const s = getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  if (s.is_default && status === 'disabled') throw U.bad('默认学校不可停用');
  tx(() => {
    db.prepare("UPDATE schools SET status=?, updated_at=datetime('now') WHERE id=?").run(status, s.id);
    writeAudit({ actor: user, action: 'school_status_changed', targetType: 'school', targetId: s.id, oldState: s.status, newState: status, ip });
  });
  return { ok: true };
}

/* ======================= 学院 ======================= */
function formatCollege(c) {
  const leaders = db.prepare(`SELECT u.id, u.name, u.email, om.title FROM organization_members om JOIN users u ON u.id=om.user_id WHERE om.college_id=? AND om.member_type='leader' AND om.status='active'`).all(c.id);
  const admins = db.prepare(`SELECT u.id, u.name, u.email, om.title FROM organization_members om JOIN users u ON u.id=om.user_id WHERE om.college_id=? AND om.member_type='admin' AND om.status='active'`).all(c.id);
  const staff = db.prepare(`SELECT u.id, u.name, u.email, om.title FROM organization_members om JOIN users u ON u.id=om.user_id WHERE om.college_id=? AND om.member_type='staff' AND om.status='active'`).all(c.id);
  return {
    ...c, leaders, admins, staff,
    students: db.prepare(`SELECT count(*) n FROM user_profiles WHERE college_id=?`).get(c.id).n,
    majors: db.prepare('SELECT count(*) n FROM majors WHERE college_id=?').get(c.id).n
  };
}
function collegeOptions(user) {
  return db.prepare('SELECT id, code, name, short_name, status FROM colleges WHERE school_id=? ORDER BY sort_order, id').all(user.school_id || 1);
}
function listColleges(user, params = {}) {
  if (!user.permissions.includes('org.view') && !user.permissions.includes('org.manage')) throw U.forbidden('没有查看组织架构的权限');
  const q = params.get ? params : new URLSearchParams(params);
  const where = ['school_id=?'], args = [user.school_id || 1];
  if (q.get('status')) { where.push('status=?'); args.push(q.get('status')); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(name LIKE ? OR code LIKE ? OR short_name LIKE ? OR coalesce(leader_name,\'\') LIKE ?)'); args.push(kw, kw, kw, kw); }
  const rows = db.prepare(`SELECT * FROM colleges WHERE ${where.join(' AND ')} ORDER BY sort_order, id`).all(...args);
  return { rows: rows.map(formatCollege) };
}
function collegePayload(input, partial = false) {
  const out = {};
  if (!partial || input.name !== undefined) out.name = U.reqStr(input.name, 60, '学院名称');
  if (!partial || input.code !== undefined) {
    const raw = input.code === undefined || input.code === null || String(input.code).trim() === '' ? '' : String(input.code).trim();
    if (!raw) throw U.bad('请填写学院编号');
    if (!CODE_RE.test(raw)) throw U.bad('学院编号只能由 2-20 位字母、数字、下划线或短横线组成');
    out.code = raw.toUpperCase();
  }
  if (input.short_name !== undefined) out.short_name = U.str(input.short_name, 20, '学院简称');
  if (input.intro !== undefined) out.intro = U.str(input.intro, 500, '学院简介');
  if (input.leader_name !== undefined) out.leader_name = U.str(input.leader_name, 40, '学院负责人姓名');
  if (input.contact_email !== undefined) {
    const e = U.str(input.contact_email, 80, '联系邮箱');
    if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw U.bad('联系邮箱格式不正确');
    out.contact_email = e;
  }
  if (input.contact_phone !== undefined) out.contact_phone = U.str(input.contact_phone, 30, '联系方式');
  return out;
}
function createCollege(user, input, ip = '') {
  if (!user.permissions.includes('org.manage')) throw U.forbidden('没有管理学校组织架构的权限');
  const sid = user.school_id || 1;
  const TEN = require('./tenant.cjs');
  TEN.assertModule(sid, 'college_manage');
  TEN.assertCollegeLimit(sid);
  const d = collegePayload(input, false);
  if (db.prepare('SELECT id FROM colleges WHERE school_id=? AND (name=? OR code=?)').get(sid, d.name, d.code)) throw U.conflict('该学院名称或编号已存在');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO colleges(school_id,code,name,short_name,intro,leader_name,contact_email,contact_phone,status,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(sid, d.code, d.name, d.short_name || null, d.intro || null, d.leader_name || null, d.contact_email || null, d.contact_phone || null, 'active', Number(input.sort_order) || 0);
    const cid = Number(info.lastInsertRowid);
    // 回填已有用户资料中同名的学院
    db.prepare('UPDATE user_profiles SET college_id=? WHERE school_id=? AND college_id IS NULL AND trim(coalesce(college,\'\'))=?').run(cid, sid, d.name);
    writeAudit({ actor: user, action: 'college_created', targetType: 'college', targetId: cid, newState: 'active', detail: `${d.code} ${d.name}`, ip });
    return cid;
  });
  return { ok: true, id, college: formatCollege(getCollege(id)) };
}
function updateCollege(user, collegeId, input, ip = '') {
  const c = getCollege(collegeId);
  if (!c || c.school_id !== (user.school_id || 1)) throw U.notFound('学院不存在');
  const canOrg = user.permissions.includes('org.manage');
  const canSelf = user.permissions.includes('college.people.manage') && inCollege(user, c.id);
  if (!canOrg && !canSelf) throw U.forbidden('没有编辑该学院的权限');
  const d = collegePayload(input, true);
  if (!canOrg) {
    if (d.name !== undefined || d.code !== undefined) throw U.forbidden('学院名称与编号只能由赛事中心或超级管理员修改');
    delete d.name; delete d.code;
  }
  if (d.name && db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=? AND id<>?').get(c.school_id, d.name, c.id)) throw U.conflict('学院名称已存在');
  if (d.code && db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=? AND id<>?').get(c.school_id, d.code, c.id)) throw U.conflict('学院编号已存在');
  tx(() => {
    db.prepare(`UPDATE colleges SET code=COALESCE(?,code), name=COALESCE(?,name), short_name=COALESCE(?,short_name), intro=COALESCE(?,intro),
      leader_name=COALESCE(?,leader_name), contact_email=COALESCE(?,contact_email), contact_phone=COALESCE(?,contact_phone), updated_at=datetime('now') WHERE id=?`)
      .run(d.code ?? null, d.name ?? null, d.short_name ?? null, d.intro ?? null, d.leader_name ?? null, d.contact_email ?? null, d.contact_phone ?? null, c.id);
    if (d.name && d.name !== c.name) {
      db.prepare('UPDATE user_profiles SET college=? WHERE school_id=? AND college_id=?').run(d.name, c.school_id, c.id);
    }
    writeAudit({ actor: user, action: 'college_updated', targetType: 'college', targetId: c.id, oldState: c.name, newState: d.name || c.name, detail: JSON.stringify(d), ip });
  });
  return { ok: true, college: formatCollege(getCollege(c.id)) };
}
function setCollegeStatus(user, collegeId, status, ip = '') {
  if (!user.permissions.includes('org.manage')) throw U.forbidden('没有管理学校组织架构的权限');
  if (!['active', 'disabled'].includes(status)) throw U.bad('状态无效');
  const c = getCollege(collegeId);
  if (!c || c.school_id !== (user.school_id || 1)) throw U.notFound('学院不存在');
  if (c.status === status) return { ok: true, changed: false };
  tx(() => {
    db.prepare("UPDATE colleges SET status=?, updated_at=datetime('now') WHERE id=?").run(status, c.id);
    writeAudit({ actor: user, action: status === 'disabled' ? 'college_disabled' : 'college_restored', targetType: 'college', targetId: c.id, oldState: c.status, newState: status, detail: c.name, ip });
  });
  return { ok: true, changed: true, status };
}

/* ======================= 专业 ======================= */
function listMajors(user, collegeId) {
  const c = assertCollege(user, collegeId);
  const rows = db.prepare('SELECT * FROM majors WHERE college_id=? ORDER BY id').all(c.id);
  return rows.map(m => ({ ...m, students: db.prepare('SELECT count(*) n FROM user_profiles WHERE college_id=? AND trim(coalesce(major,\'\'))=?').get(c.id, m.name).n }));
}
function createMajor(user, input, ip = '') {
  if (!user.permissions.includes('org.manage')) throw U.forbidden('没有管理学校组织架构的权限');
  const c = getCollege(input.college_id);
  if (!c || c.school_id !== (user.school_id || 1)) throw U.notFound('所属学院不存在');
  if (c.status !== 'active') throw U.bad('学院已停用，不能新增专业');
  const name = U.reqStr(input.name, 60, '专业名称');
  const code = U.reqStr(input.code, 20, '专业编号');
  if (!CODE_RE.test(code)) throw U.bad('专业编号只能由 2-20 位字母、数字、下划线或短横线组成');
  if (db.prepare('SELECT id FROM majors WHERE college_id=? AND (name=? OR code=?)').get(c.id, name, code.toUpperCase())) throw U.conflict('该学院下专业名称或编号已存在');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO majors(school_id,college_id,code,name,intro,status) VALUES (?,?,?,?,?,?)').run(c.school_id, c.id, code.toUpperCase(), name, U.str(input.intro, 400, '专业介绍') || null, 'active');
    const mid = Number(info.lastInsertRowid);
    writeAudit({ actor: user, action: 'major_created', targetType: 'major', targetId: mid, newState: 'active', detail: `${c.name} / ${name}`, ip });
    return mid;
  });
  return { ok: true, id, major: db.prepare('SELECT * FROM majors WHERE id=?').get(id) };
}
function updateMajor(user, majorId, input, ip = '') {
  if (!user.permissions.includes('org.manage')) throw U.forbidden('没有管理学校组织架构的权限');
  const m = db.prepare('SELECT * FROM majors WHERE id=?').get(Number(majorId));
  if (!m || m.school_id !== (user.school_id || 1)) throw U.notFound('专业不存在');
  const name = input.name === undefined ? m.name : U.reqStr(input.name, 60, '专业名称');
  const code = input.code === undefined ? m.code : U.reqStr(input.code, 20, '专业编号').toUpperCase();
  const status = input.status === undefined ? m.status : input.status;
  if (!['active', 'disabled'].includes(status)) throw U.bad('专业状态无效');
  if (db.prepare('SELECT id FROM majors WHERE college_id=? AND (name=? OR code=?) AND id<>?').get(m.college_id, name, code, m.id)) throw U.conflict('该学院下专业名称或编号已存在');
  tx(() => {
    db.prepare("UPDATE majors SET name=?, code=?, intro=COALESCE(?,intro), status=?, updated_at=datetime('now') WHERE id=?").run(name, code, input.intro === undefined ? null : U.str(input.intro, 400, '专业介绍'), status, m.id);
    if (name !== m.name) db.prepare('UPDATE user_profiles SET major=? WHERE college_id=? AND major=?').run(name, m.college_id, m.name);
    writeAudit({ actor: user, action: 'major_updated', targetType: 'major', targetId: m.id, oldState: m.status, newState: status, detail: `${m.name} -> ${name}`, ip });
  });
  return { ok: true, major: db.prepare('SELECT * FROM majors WHERE id=?').get(m.id) };
}

/* ======================= 班级 ======================= */
function listClasses(user, collegeId) {
  const c = assertCollege(user, collegeId);
  return db.prepare('SELECT cl.*, m.name major_name FROM classes cl LEFT JOIN majors m ON m.id=cl.major_id WHERE cl.college_id=? ORDER BY cl.id').all(c.id);
}
function createClass(user, input, ip = '') {
  if (!user.permissions.includes('org.manage')) throw U.forbidden('没有管理学校组织架构的权限');
  const c = getCollege(input.college_id);
  if (!c || c.school_id !== (user.school_id || 1)) throw U.notFound('所属学院不存在');
  const name = U.reqStr(input.name, 60, '班级名称');
  let majorId = input.major_id ? Number(input.major_id) : null;
  if (majorId) { const m = db.prepare('SELECT * FROM majors WHERE id=?').get(majorId); if (!m || m.college_id !== c.id) throw U.bad('所选专业不属于该学院'); }
  const grade = U.str(input.grade, 20, '年级');
  const dup = db.prepare('SELECT id FROM classes WHERE college_id=? AND name=? AND coalesce(major_id,-1)=coalesce(?,-1)').get(c.id, name, majorId);
  if (dup) throw U.conflict('该班级已存在');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO classes(school_id,college_id,major_id,name,grade,status) VALUES (?,?,?,?,?,?)').run(c.school_id, c.id, majorId, name, grade || null, 'active');
    const cid = Number(info.lastInsertRowid);
    writeAudit({ actor: user, action: 'class_created', targetType: 'class', targetId: cid, newState: 'active', detail: `${c.name} / ${name}`, ip });
    return cid;
  });
  return { ok: true, id, class: db.prepare('SELECT * FROM classes WHERE id=?').get(id) };
}
function setClassStatus(user, classId, status, ip = '') {
  if (!user.permissions.includes('org.manage')) throw U.forbidden('没有管理学校组织架构的权限');
  if (!['active', 'disabled'].includes(status)) throw U.bad('状态无效');
  const cl = db.prepare('SELECT * FROM classes WHERE id=?').get(Number(classId));
  if (!cl || cl.school_id !== (user.school_id || 1)) throw U.notFound('班级不存在');
  tx(() => {
    db.prepare('UPDATE classes SET status=? WHERE id=?').run(status, cl.id);
    writeAudit({ actor: user, action: status === 'disabled' ? 'class_disabled' : 'class_restored', targetType: 'class', targetId: cl.id, oldState: cl.status, newState: status, detail: cl.name, ip });
  });
  return { ok: true };
}

/* ======================= 学院成员 / 角色分配 ======================= */
const MEMBER_ROLE = { leader: 'college_leader', admin: 'college_admin', staff: 'college_staff' };

function listCollegeMembers(user, collegeId) {
  const c = assertCollege(user, collegeId);
  if (!isSchoolWide(user) && !inCollege(user, c.id) && !user.permissions.includes('college.people.manage') && !user.permissions.includes('college.overview')) throw U.forbidden('无权查看该学院人员');
  const rows = db.prepare(`SELECT om.id, om.user_id, om.member_type, om.title, om.status, om.created_at, u.name, u.email, p.student_no, p.major
    FROM organization_members om JOIN users u ON u.id=om.user_id LEFT JOIN user_profiles p ON p.user_id=u.id
    WHERE om.college_id=? AND om.status='active' ORDER BY CASE om.member_type WHEN 'leader' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, om.id`).all(c.id);
  const assignments = db.prepare(`SELECT ra.id, ra.user_id, ra.role_code, ra.status, ra.granted_at, ra.note, u.name, u.email
    FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.college_id=? AND ra.status='active' ORDER BY ra.id`).all(c.id);
  return { college: { id: c.id, name: c.name, code: c.code }, members: rows, assignments };
}

// 设置学院负责人 / 管理员 / 工作人员：同步写入 organization_members 与 role_assignments（分级 RBAC 数据范围）
function assignCollegeMember(user, collegeId, input, ip = '') {
  const c = assertCollege(user, collegeId);
  const type = String(input.member_type || '');
  if (!MEMBER_ROLE[type]) throw U.bad('成员类型无效，只能为 leader / admin / staff');
  const canOrg = user.permissions.includes('org.manage');
  const canPeople = user.permissions.includes('college.people.manage') && inCollege(user, c.id);
  if (!canOrg && !canPeople) throw U.forbidden('没有管理该学院人员的权限');
  if (type === 'leader' && !canOrg) throw U.forbidden('只有赛事中心或超级管理员可以设置学院负责人');
  if (c.status !== 'active') throw U.bad('学院已停用，不能分配人员');
  const email = U.checkEmail(input.email);
  const target = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!target) throw U.notFound('该邮箱尚未注册账号，请先让本人注册');
  if ((target.school_id || 1) !== c.school_id) throw U.forbidden('不能跨学校分配学院人员');
  if (target.status !== 'active') throw U.bad('该账号已停用');
  const roleCode = MEMBER_ROLE[type];
  const role = db.prepare('SELECT * FROM roles WHERE code=?').get(roleCode);
  const title = U.str(input.title, 40, '职务说明');
  const result = tx(() => {
    // 同一学院同一用户只保留一种学院成员身份：先撤销该学院下的其它成员类型
    const oldMembers = db.prepare("SELECT * FROM organization_members WHERE college_id=? AND user_id=? AND status='active'").all(c.id, target.id);
    for (const om of oldMembers) {
      if (om.member_type === type) continue;
      db.prepare("UPDATE organization_members SET status='removed', updated_at=datetime('now') WHERE id=?").run(om.id);
      db.prepare("UPDATE role_assignments SET status='revoked', revoked_by=?, revoked_at=datetime('now') WHERE user_id=? AND college_id=? AND role_code=? AND status='active'")
        .run(user.id, target.id, c.id, MEMBER_ROLE[om.member_type]);
    }
    let existing = db.prepare("SELECT * FROM organization_members WHERE college_id=? AND user_id=? AND member_type=?").get(c.id, target.id, type);
    if (existing) db.prepare("UPDATE organization_members SET status='active', title=?, updated_at=datetime('now') WHERE id=?").run(title || existing.title, existing.id);
    else {
      const info = db.prepare("INSERT INTO organization_members(school_id,college_id,user_id,member_type,title,status,created_by) VALUES (?,?,?,?,?,'active',?)").run(c.school_id, c.id, target.id, type, title || null, user.id);
      existing = { id: Number(info.lastInsertRowid) };
    }
    // role_assignments：先清理同角色已撤销记录，再激活/插入
    const oldRa = db.prepare('SELECT * FROM role_assignments WHERE user_id=? AND role_code=? AND college_id=?').get(target.id, roleCode, c.id);
    let raId;
    if (oldRa) {
      db.prepare("UPDATE role_assignments SET status='active', scope_type='college', granted_by=?, granted_at=datetime('now'), revoked_by=NULL, revoked_at=NULL, note=?, school_id=? WHERE id=?")
        .run(user.id, title || '学院人员分配', c.school_id, oldRa.id);
      raId = oldRa.id;
    } else {
      const info = db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,'college',?,'active',?,?)")
        .run(c.school_id, target.id, roleCode, c.id, user.id, title || '学院人员分配');
      raId = Number(info.lastInsertRowid);
    }
    // 兼容 V3：写入 user_roles 并绑定 scope_college（学院名称），让既有审核/统计范围即时生效
    if (role) {
      db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,scope_college,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved',?,?,?,?,?)
        ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', scope_college=excluded.scope_college, reviewed_by=excluded.reviewed_by, reviewed_at=datetime('now'), review_note=excluded.review_note`)
        .run(target.id, role.id, '组织架构分配', c.name, user.id, now(), '组织架构分配为' + C.ORG_MEMBER_TYPES[type]);
    }
    writeAudit({ actor: user, action: 'college_member_assigned', targetType: 'college', targetId: c.id, newState: type, detail: `${target.name}(${target.email}) -> ${C.ORG_MEMBER_TYPES[type]}${title ? ' · ' + title : ''}`, ip });
    return { memberId: existing.id, assignmentId: raId };
  });
  notifyUser(target.id, {
    type: 'college_assignment',
    title: `你已被任命为「${c.name}」${C.ORG_MEMBER_TYPES[type]}`,
    content: `赛事中心已将你分配到「${c.name}」担任${C.ORG_MEMBER_TYPES[type]}${title ? '（' + title + '）' : ''}，请刷新工作台查看学院管理入口。`,
    link: '/space#/college', email: false
  });
  return { ok: true, ...result };
}

function revokeCollegeMember(user, memberId, ip = '') {
  const om = db.prepare('SELECT * FROM organization_members WHERE id=?').get(Number(memberId));
  if (!om || om.status !== 'active') throw U.notFound('学院成员记录不存在');
  const c = getCollege(om.college_id);
  if (!c || c.school_id !== (user.school_id || 1)) throw U.notFound('学院不存在');
  const canOrg = user.permissions.includes('org.manage');
  const canPeople = user.permissions.includes('college.people.manage') && inCollege(user, c.id);
  if (!canOrg && !canPeople) throw U.forbidden('没有管理该学院人员的权限');
  if (om.user_id === user.id) throw U.bad('不能撤销自己的学院成员身份');
  if (om.member_type === 'leader' && !canOrg) throw U.forbidden('只有赛事中心或超级管理员可以撤销学院负责人');
  const target = db.prepare('SELECT id,name,email FROM users WHERE id=?').get(om.user_id);
  const roleCode = MEMBER_ROLE[om.member_type];
  tx(() => {
    db.prepare("UPDATE organization_members SET status='removed', updated_at=datetime('now') WHERE id=?").run(om.id);
    db.prepare("UPDATE role_assignments SET status='revoked', revoked_by=?, revoked_at=datetime('now') WHERE user_id=? AND college_id=? AND role_code=? AND status='active'").run(user.id, om.user_id, c.id, roleCode);
    // 若该用户在同一角色下已无任何有效学院分配，则撤销兼容表 user_roles 中的该角色
    const left = db.prepare("SELECT count(*) n FROM role_assignments WHERE user_id=? AND role_code=? AND status='active'").get(om.user_id, roleCode).n;
    if (!left) {
      const role = db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode);
      if (role) db.prepare("UPDATE user_roles SET status='rejected', review_note='已撤销学院分配', reviewed_at=datetime('now') WHERE user_id=? AND role_id=?").run(om.user_id, role.id);
    }
    writeAudit({ actor: user, action: 'college_member_revoked', targetType: 'college', targetId: c.id, oldState: om.member_type, newState: 'removed', detail: `${target ? target.name : om.user_id} 撤销 ${C.ORG_MEMBER_TYPES[om.member_type] || om.member_type}`, ip });
  });
  return { ok: true };
}

/* ======================= 学院学生 ======================= */
function listCollegeStudents(user, collegeId, params = {}) {
  const c = assertCollege(user, collegeId);
  if (!isSchoolWide(user) && !inCollege(user, c.id)) throw U.forbidden('无权查看该学院学生');
  if (!isSchoolWide(user) && !['college.overview', 'college.people.manage', 'college.registration.manage'].some(p => user.permissions.includes(p))) throw U.forbidden('没有查看学院学生的权限');
  const q = params.get ? params : new URLSearchParams(params);
  const where = ['p.college_id=?', 'p.school_id=?'], args = [c.id, c.school_id];
  if (q.get('major')) { where.push('p.major=?'); args.push(q.get('major')); }
  if (q.get('grade')) { where.push('p.grade=?'); args.push(q.get('grade')); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(u.name LIKE ? OR u.email LIKE ? OR coalesce(p.student_no,\'\') LIKE ?)'); args.push(kw, kw, kw); }
  const rows = db.prepare(`SELECT u.id, u.name, u.email, p.student_no, p.major, p.class_name, p.grade, p.verify_status, p.college,
      (SELECT count(*) FROM competition_registrations r WHERE r.user_id=u.id AND r.status<>'cancelled') reg_count,
      (SELECT count(*) FROM awards a WHERE a.user_id=u.id) award_count
    FROM user_profiles p JOIN users u ON u.id=p.user_id WHERE ${where.join(' AND ')} ORDER BY u.id LIMIT 500`).all(...args);
  return { college: { id: c.id, name: c.name }, rows };
}
// 将学生归入某学院（仅限本校内）
function assignStudentCollege(user, collegeId, input, ip = '') {
  const c = assertCollege(user, collegeId);
  if (!isSchoolWide(user) && !(user.permissions.includes('college.people.manage') && inCollege(user, c.id))) throw U.forbidden('没有管理该学院学生的权限');
  const email = U.checkEmail(input.email);
  const target = db.prepare('SELECT u.id,u.name,u.email,u.school_id,p.college,p.college_id,p.major FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.email=?').get(email);
  if (!target) throw U.notFound('该邮箱尚未注册账号');
  if ((target.school_id || 1) !== c.school_id) throw U.forbidden('不能跨学校分配学生');
  tx(() => {
    db.prepare("UPDATE user_profiles SET college=?, college_id=?, school_id=?, updated_at=datetime('now') WHERE user_id=?").run(c.name, c.id, c.school_id, target.id);
    db.prepare('UPDATE awards SET college_id=? WHERE user_id=?').run(c.id, target.id);
    db.prepare('UPDATE teams SET college_id=? WHERE captain_user_id=?').run(c.id, target.id);
    writeAudit({ actor: user, action: 'student_college_assigned', targetType: 'user', targetId: target.id, oldState: target.college || '', newState: c.name, detail: `${target.name}(${email}) 归入 ${c.name}`, ip });
  });
  return { ok: true };
}

/* ======================= 权限矩阵与策略 ======================= */
function roleMatrix(user) {
  const sid = user.school_id || 1;
  const roles = db.prepare('SELECT code, name, description FROM roles ORDER BY id').all();
  const perms = db.prepare('SELECT code, name FROM permissions ORDER BY id').all();
  const rp = db.prepare(`SELECT r.code role_code, p.code permission_code FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id`).all();
  const base = {}; for (const x of rp) (base[x.role_code] ||= new Set()).add(x.permission_code);
  const policies = db.prepare('SELECT role_code, permission_code, effect FROM permission_policies WHERE school_id=?').all(sid);
  const matrix = {};
  for (const r of roles) {
    const set = new Set(base[r.code] || []);
    if (r.code !== 'super_admin' && r.code !== 'platform_admin') for (const p of policies.filter(x => x.role_code === r.code)) { if (p.effect === 'deny') set.delete(p.permission_code); else set.add(p.permission_code); }
    matrix[r.code] = perms.filter(p => set.has(p.code)).map(p => p.code);
  }
  return { roles, permissions: perms, matrix, policies, school_id: sid };
}
function setPermissionPolicy(user, input, ip = '') {
  if (!user.permissions.includes('settings.manage')) throw U.forbidden('没有权限配置权限策略的能力');
  const sid = user.school_id || 1;
  const role = String(input.role_code || ''), perm = String(input.permission_code || ''), effect = String(input.effect || '');
  if (!['allow', 'deny'].includes(effect)) throw U.bad('策略效果只能为 allow 或 deny');
  if (role === 'super_admin' || role === 'platform_admin') throw U.bad('超级管理员与平台管理员权限不可调整');
  if (!db.prepare('SELECT id FROM roles WHERE code=?').get(role)) throw U.notFound('角色不存在');
  if (!db.prepare('SELECT id FROM permissions WHERE code=?').get(perm)) throw U.notFound('权限不存在');
  if (role === 'student' && ['profile.view'].includes(perm) && effect === 'deny') throw U.bad('不能收回学生的基本资料权限');
  const baseSet = db.prepare(`SELECT 1 FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.code=? AND p.code=?`).get(role, perm);
  tx(() => {
    if ((effect === 'allow' && baseSet) || (effect === 'deny' && !baseSet)) {
      db.prepare('DELETE FROM permission_policies WHERE school_id=? AND role_code=? AND permission_code=?').run(sid, role, perm);
    } else {
      db.prepare(`INSERT INTO permission_policies(school_id,role_code,permission_code,effect,updated_by,updated_at) VALUES (?,?,?,?,?,datetime('now'))
        ON CONFLICT(school_id,role_code,permission_code) DO UPDATE SET effect=excluded.effect, updated_by=excluded.updated_by, updated_at=datetime('now')`)
        .run(sid, role, perm, effect, user.id);
    }
    writeAudit({ actor: user, action: 'permission_policy_updated', targetType: 'permission_policy', targetId: `${role}:${perm}`, newState: effect, detail: effect === 'allow' ? '授予权限' : '收回权限', ip });
  });
  return { ok: true, matrix: roleMatrix(user).matrix };
}

/* ======================= 账号开通（跨校/初始角色） ======================= */
function createUserAccount(actor, input, ip = '') {
  if (!actor.permissions.includes('user.manage')) throw U.forbidden('没有用户管理权限');
  const email = U.checkEmail(input.email);
  const password = U.checkPassword(input.password);
  const name = U.reqStr(input.name, 30, '姓名');
  const sid = Number(input.school_id || actor.school_id || 1);
  if (!actor.permissions.includes('tenant.manage') && sid !== (actor.school_id || 1)) throw U.forbidden('只有超级管理员可以在其他学校开通账号');
  const school = getSchool(sid);
  if (!school) throw U.notFound('学校不存在');
  if (school.status !== 'active') throw U.bad('该学校已停用');
  if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) throw U.conflict('该邮箱已注册');
  const roleCode = String(input.role_code || 'student');
  const role = db.prepare('SELECT * FROM roles WHERE code=?').get(roleCode);
  if (!role) throw U.bad('角色代码无效');
  if (roleCode === 'super_admin' && !actor.roles.includes('super_admin')) throw U.forbidden('只有超级管理员可以授予超级管理员角色');
  if (['platform_admin', 'school_admin'].includes(roleCode)) throw U.forbidden('平台超级管理员与学校管理员不能通过普通用户管理接口授予，请使用平台管理后台或授权脚本');
  require('./tenant.cjs').assertUserLimit(sid);
  let college = null;
  if (input.college_id) {
    college = getCollege(input.college_id);
    if (!college || college.school_id !== sid) throw U.bad('所选学院不属于该学校');
  }
  if (['college_leader', 'college_admin', 'college_staff'].includes(roleCode) && !college) throw U.bad('学院类角色必须指定所属学院');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO users(email,password_hash,name,email_verified_at,school_id) VALUES (?,?,?,?,?)').run(email, hashPassword(password), name, now(), sid);
    const uid = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO user_profiles(user_id,college,college_id,school_id,verify_status) VALUES (?,?,?,?,'待核验')").run(uid, college ? college.name : (input.college_name ? U.str(input.college_name, 60, '学院') : null), college ? college.id : null, sid);
    const stu = db.prepare("SELECT id FROM roles WHERE code='student'").get();
    db.prepare("INSERT INTO user_roles(user_id,role_id,status,apply_note,review_note) VALUES (?,?,'approved','账号开通默认角色','系统自动授予')").run(uid, stu.id);
    if (roleCode !== 'student') {
      db.prepare("INSERT INTO user_roles(user_id,role_id,status,apply_note,scope_college,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','账号开通授予',?,?,?, '账号开通授予')")
        .run(uid, role.id, college ? college.name : null, actor.id, now());
      const isCollegeRole = Boolean(college);
      db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,?,?,'active',?,?)")
        .run(sid, uid, roleCode, isCollegeRole ? 'college' : 'school', college ? college.id : null, actor.id, '账号开通授予');
      if (college && C.ORG_MEMBER_TYPES[roleCode === 'college_leader' ? 'leader' : roleCode === 'college_admin' ? 'admin' : 'staff']) {
        const mt = roleCode === 'college_leader' ? 'leader' : roleCode === 'college_admin' ? 'admin' : 'staff';
        db.prepare("INSERT INTO organization_members(school_id,college_id,user_id,member_type,title,status,created_by) VALUES (?,?,?,?,?,'active',?)").run(sid, college.id, uid, mt, '账号开通授予', actor.id);
      }
    } else if (college) {
      // 学生账号：已写入 user_profiles
    }
    db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(uid);
    writeAudit({ actor, action: 'user_created_by_admin', targetType: 'user', targetId: uid, newState: 'active', detail: `${email} @ ${school.name}`, ip, schoolId: sid });
    return uid;
  });
  return { ok: true, id, user: { id, email, name, school_id: sid, role: roleCode, college_id: college ? college.id : null } };
}

module.exports = {
  isSchoolWide, getSchool, defaultSchool, getCollege, userCollegeIds, viewerCollegeIds, assertSchoolWide, assertCollege, resolveWorkspaceCollege, inCollege,
  listSchools, createSchool, updateSchool, setSchoolStatus,
  collegeOptions, listColleges, createCollege, updateCollege, setCollegeStatus,
  listMajors, createMajor, updateMajor, listClasses, createClass, setClassStatus,
  listCollegeMembers, assignCollegeMember, revokeCollegeMember,
  listCollegeStudents, assignStudentCollege,
  roleMatrix, setPermissionPolicy, createUserAccount
};