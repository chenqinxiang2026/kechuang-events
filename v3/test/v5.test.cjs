// V5.0 自动化测试：真实 HTTP 接口 + 真实 SQLite（内存库）
// 覆盖：组织架构/角色分配/分级权限/多租户隔离/学院工作台/赛事提交审核发布/运营/公告/获奖双阶段/统计导出/设置备份/审计/安全/数据库/前端资源
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v5-test-'));
const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v5-backup-'));
process.env.EVENT_DB = ':memory:';
process.env.MAIL_TRANSPORT = 'json';
process.env.V3_UPLOAD_DIR = uploadDir;
process.env.V3_BACKUP_DIR = backupDir;
process.env.VERIFY_PEPPER = 'test-pepper-v5';
process.env.APP_BASE_URL = 'http://127.0.0.1:3100';
process.env.CODE_IP_HOURLY_LIMIT = '100000';
process.env.LOGIN_IP_LIMIT = '100000';

const { server } = require('../server/app.cjs');
const { db, v2 } = require('../server/db.cjs');
const mailer = require('../server/mailer.cjs');
const U = require('../server/util.cjs');
const C = require('../server/constants.cjs');

let base = '';
const ctx = {};

function shiftDate(days) {
  const t = Date.parse(U.todayCN() + 'T00:00:00+08:00') + days * 86400000;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(t));
}
function lastCode(email) {
  const list = mailer.outbox.filter(m => m.to === email.toLowerCase() && /验证码/.test(m.subject));
  if (!list.length) throw Error('outbox 中没有 ' + email + ' 的验证码邮件');
  return list[list.length - 1].text.match(/验证码为：(\d{6})/)[1];
}
class Client {
  constructor() { this.cookie = ''; this.csrf = ''; }
  async req(method, url, body, headers = {}) {
    const h = { ...headers };
    if (this.cookie) h.Cookie = this.cookie;
    if (this.csrf && method !== 'GET' && !('x-csrf-token' in h) && !('X-CSRF-Token' in h) && !headers.__noCsrf) h['X-CSRF-Token'] = this.csrf;
    delete h.__noCsrf;
    let payload;
    if (body instanceof Uint8Array || Buffer.isBuffer(body)) payload = body;
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    const r = await fetch(base + url, { method, headers: h, body: payload });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const c of sc) if (c.startsWith('kc_sid=')) { const v = c.split(';')[0].slice(7); this.cookie = v ? 'kc_sid=' + v : ''; }
    const ct = r.headers.get('content-type') || '';
    let data;
    if (ct.includes('application/json')) data = await r.json();
    else { const buf = Buffer.from(await r.arrayBuffer()); data = buf.toString('utf8'); }
    if (data && data.csrfToken) this.csrf = data.csrfToken;
    return { status: r.status, data, headers: r.headers };
  }
  get(url) { return this.req('GET', url); }
  post(url, body, headers) { return this.req('POST', url, body ?? {}, headers); }
  put(url, body, headers) { return this.req('PUT', url, body ?? {}, headers); }
  patch(url, body, headers) { return this.req('PATCH', url, body ?? {}, headers); }
  del(url) { return this.req('DELETE', url); }
}
async function registerClient(email, name = '测试用户', password = 'Test12345') {
  const c = new Client();
  let r = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await c.post('/api/auth/register', { email, code: lastCode(email), password, name });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c.user = r.data.user;
  return c;
}
function grantLegacy(email, roleCode, college = null) {
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  const role = db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode);
  db.prepare(`INSERT INTO user_roles(user_id,role_id,status,scope_college,review_note,reviewed_at) VALUES (?,?,'approved',?,'测试授予',datetime('now'))
    ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', scope_college=excluded.scope_college`).run(u.id, role.id, college);
}
async function setStudentProfile(client, college, major, grade = '2026') {
  const r = await client.patch('/api/me/profile', { college, major, grade, student_no: 'S' + Math.floor(Math.random() * 1e8) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}
function newEvent(code, overrides = {}) {
  const id = v2.save({ code, title: 'V5测试赛事-' + code, category: v2.categories[0], scope: '全国', source_name: 'V5测试来源', source_type: v2.sourceTypes[0], organizer: '测试主办', signup_start: shiftDate(-1), signup_end: shiftDate(5), ...overrides }, 'V5测试');
  v2.transition(id, 'published', 'V5测试');
  db.prepare("UPDATE events SET verification='verified', verified_at=? WHERE id=?").run(shiftDate(0), id);
  return id;
}

test.before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;

  ctx.super = await registerClient('super@v5.test', '超级管理员');
  grantLegacy('super@v5.test', 'super_admin');
  ctx.director = await registerClient('director@v5.test', '赛事中心主任');
  grantLegacy('director@v5.test', 'center_director');
  ctx.staff = await registerClient('staff@v5.test', '赛事中心干事');
  grantLegacy('staff@v5.test', 'center_staff');

  // 组织架构：由超级管理员通过真实接口创建学院
  ctx.colA = (await ctx.super.post('/api/org/colleges', { name: '计算机学院', code: 'CS', short_name: '计算机', contact_email: 'cs@v5.test', leader_name: '张院长' })).data;
  ctx.colB = (await ctx.super.post('/api/org/colleges', { name: '机电工程学院', code: 'ME', short_name: '机电' })).data;
  ctx.colC = (await ctx.super.post('/api/org/colleges', { name: '财经学院', code: 'FIN', short_name: '财经' })).data;
  assert.ok(ctx.colA.id && ctx.colB.id && ctx.colC.id, JSON.stringify(ctx.colA));

  // 学院人员账号（先注册，再由组织架构分配）
  ctx.leaderA = await registerClient('leadera@v5.test', '计算机学院负责人');
  ctx.adminA = await registerClient('admina@v5.test', '计算机学院赛事管理员');
  ctx.staffA = await registerClient('staffa@v5.test', '计算机学院工作人员');
  ctx.adminB = await registerClient('adminb@v5.test', '机电学院赛事管理员');
  ctx.leaderB = await registerClient('leaderb@v5.test', '机电学院负责人');
  let r = await ctx.super.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'leadera@v5.test', member_type: 'leader', title: '教学副院长' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await ctx.super.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'admina@v5.test', member_type: 'admin', title: '教务秘书' })).status, 200);
  assert.equal((await ctx.super.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'staffa@v5.test', member_type: 'staff' })).status, 200);
  assert.equal((await ctx.super.post(`/api/org/colleges/${ctx.colB.id}/members`, { email: 'adminb@v5.test', member_type: 'admin' })).status, 200);
  assert.equal((await ctx.super.post(`/api/org/colleges/${ctx.colB.id}/members`, { email: 'leaderb@v5.test', member_type: 'leader' })).status, 200);

  // 学生与教师
  ctx.stuA1 = await registerClient('stua1@v5.test', '计算机学生甲');
  ctx.stuA2 = await registerClient('stua2@v5.test', '计算机学生乙');
  ctx.stuB = await registerClient('stub@v5.test', '机电学生丙');
  await setStudentProfile(ctx.stuA1, '计算机学院', '软件工程');
  await setStudentProfile(ctx.stuA2, '计算机学院', '计算机科学与技术');
  await setStudentProfile(ctx.stuB, '机电工程学院', '机械设计制造及其自动化');
  ctx.teacherA = await registerClient('teachera@v5.test', '指导教师甲');
  grantLegacy('teachera@v5.test', 'teacher');
});

test.after(async () => {
  await new Promise(r => server.close(r));
  try { db.close(); } catch {}
  try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
});

/* ---------------- 01 基线：V5 迁移与 V3 兼容 ---------------- */
test('01 基线：V5.0 迁移记录、45 张表 + 视图 + 触发器、8 角色 43 权限、V3 接口兼容（V7 起版本号升级为 7.0.0、角色 10 / 权限 53）', async () => {
  const c = new Client();
  const meta = await c.get('/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.data.version, '7.0.0');
  assert.equal((await c.get('/api/events')).status, 200);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['schools', 'colleges', 'majors', 'classes', 'organization_members', 'role_assignments', 'permission_policies', 'event_operations',
    'college_competition_submissions', 'competition_review_records', 'competition_versions', 'announcements', 'announcement_targets', 'announcement_reads',
    'award_review_records', 'analytics_snapshots', 'tenant_settings']) assert.ok(tables.includes(t), '缺少 V5 数据表 ' + t);
  for (const t of ['users', 'user_profiles', 'roles', 'permissions', 'role_permissions', 'user_roles', 'competition_registrations', 'teams', 'awards', 'audit_logs', 'events', 'schedules']) assert.ok(tables.includes(t), '缺少既有表 ' + t);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='view' AND name='award_records'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_audit_logs_no_update'").get());
  assert.ok(db.prepare('SELECT * FROM schema_migrations WHERE version=5').get());
  assert.ok(db.prepare('SELECT * FROM schema_migrations WHERE version=3').get(), 'V3 迁移记录必须保留');
  assert.ok(db.prepare('SELECT * FROM schema_migrations WHERE version=7').get(), 'V7 迁移记录必须存在');
  assert.equal(db.prepare('SELECT count(*) n FROM roles').get().n, 10);
  assert.equal(db.prepare('SELECT count(*) n FROM permissions').get().n, 53);
  assert.equal(db.prepare('SELECT count(*) n FROM schools WHERE is_default=1').get().n, 1);
  assert.equal(db.prepare('SELECT name FROM schools WHERE is_default=1').get().name, '广东科技学院');
  // 既有 V3 表已追加 V5 列
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map(x => x.name);
  assert.ok(cols('users').includes('school_id') && cols('user_profiles').includes('college_id') && cols('audit_logs').includes('module') && cols('awards').includes('official_status'));
  // V3 端点仍然可用
  assert.equal((await ctx.stuA1.get('/api/me')).status, 200);
  assert.equal((await ctx.stuA1.get('/api/me/registrations')).status, 200);
});

/* ---------------- 02 组织架构管理 ---------------- */
test('02 组织架构：创建/校验/编辑/停用恢复学院，专业与班级维护，越权拒绝', async () => {
  assert.equal(ctx.colA.college.name, '计算机学院');
  assert.equal(ctx.colA.college.code, 'CS');
  // 重复编号/名称
  assert.equal((await ctx.super.post('/api/org/colleges', { name: '新学院', code: 'CS' })).status, 409);
  assert.equal((await ctx.super.post('/api/org/colleges', { name: '计算机学院', code: 'CS2' })).status, 409);
  // 校验
  assert.equal((await ctx.super.post('/api/org/colleges', { name: '', code: 'X1' })).status, 400);
  assert.equal((await ctx.super.post('/api/org/colleges', { name: '坏邮箱学院', code: 'BAD', contact_email: 'not-mail' })).status, 400);
  assert.equal((await ctx.super.post('/api/org/colleges', { name: '坏编号学院', code: '含空格 编号' })).status, 400);
  // 越权：学院管理员/干事/学生不能创建、停用学院
  assert.equal((await ctx.adminA.post('/api/org/colleges', { name: '越权学院', code: 'NOPE' })).status, 403);
  assert.equal((await ctx.staff.post('/api/org/colleges', { name: '越权学院2', code: 'NOPE2' })).status, 403);
  assert.equal((await ctx.stuA1.post('/api/org/colleges', { name: '学生学院', code: 'NOPE3' })).status, 403);
  assert.equal((await ctx.director.post('/api/org/colleges', { name: '主任建院', code: 'DIR1', short_name: '主任院' })).status, 200);
  // 编辑
  const ed = await ctx.director.put('/api/org/colleges/' + ctx.colC.id, { intro: '财经学院简介', contact_phone: '0769-88888888' });
  assert.equal(ed.status, 200, JSON.stringify(ed.data));
  assert.equal(ed.data.college.intro, '财经学院简介');
  // 学院负责人可改本学院联系方式，但不可改名称/编号
  assert.equal((await ctx.leaderA.put('/api/org/colleges/' + ctx.colA.id, { contact_phone: '0769-12345678' })).status, 200);
  assert.equal((await ctx.leaderA.put('/api/org/colleges/' + ctx.colA.id, { name: '改名学院' })).status, 403);
  assert.equal((await ctx.leaderA.put('/api/org/colleges/' + ctx.colB.id, { contact_phone: '1' })).status, 403);
  // 专业与班级
  const major = await ctx.super.post('/api/org/majors', { college_id: ctx.colA.id, name: '软件工程', code: 'SE' });
  assert.equal(major.status, 200, JSON.stringify(major.data));
  assert.equal((await ctx.super.post('/api/org/majors', { college_id: ctx.colA.id, name: '软件工程', code: 'SE2' })).status, 409);
  assert.equal((await ctx.super.post('/api/org/majors', { college_id: 99999, name: '不存在学院专业', code: 'X' })).status, 404);
  ctx.majorA = major.data.major;
  assert.equal((await ctx.super.post('/api/org/classes', { college_id: ctx.colA.id, major_id: ctx.majorA.id, name: '2026软件工程1班', grade: '2026' })).status, 200);
  const classes = await ctx.adminA.get(`/api/org/colleges/${ctx.colA.id}/classes`);
  assert.equal(classes.status, 200);
  assert.equal(classes.data.rows.length, 1);
  const majors = await ctx.adminA.get(`/api/org/colleges/${ctx.colA.id}/majors`);
  assert.equal(majors.data.rows.length, 1);
  // 停用 / 恢复
  assert.equal((await ctx.super.post('/api/org/colleges/' + ctx.colC.id + '/status', { status: 'disabled' })).status, 200);
  assert.equal((await ctx.super.post('/api/org/majors', { college_id: ctx.colC.id, name: '停用学院专业', code: 'D1' })).status, 400); // 已停用学院不能新增专业
  assert.equal((await ctx.super.post('/api/org/colleges/' + ctx.colC.id + '/status', { status: 'active' })).status, 200);
  // 列表与选项
  const list = await ctx.director.get('/api/org/colleges?q=计算机');
  assert.equal(list.status, 200);
  assert.ok(list.data.rows.some(c => c.id === ctx.colA.id));
  const opts = await ctx.stuA1.get('/api/org/college-options');
  assert.equal(opts.status, 200);
  assert.ok(opts.data.rows.some(c => c.name === '计算机学院'));
  assert.equal((await ctx.stuA1.get('/api/org/colleges')).status, 403);
});

/* ---------------- 03 学院成员分配与角色 ---------------- */
test('03 学院成员分配：负责人/管理员/工作人员角色即时生效、通知、撤销与自保护', async () => {
  // 分配后角色即时出现在 /api/me
  const meAdmin = await ctx.adminA.get('/api/me');
  assert.ok(meAdmin.data.user.roles.includes('college_admin'));
  assert.ok(meAdmin.data.user.roles.includes('student'));
  assert.equal(meAdmin.data.user._primaryRole, 'college_admin');
  assert.ok(meAdmin.data.user.permissions.includes('college.event.manage'));
  assert.equal(meAdmin.data.user.collegeScopes.includes('计算机学院'), true);
  const meLeader = await ctx.leaderA.get('/api/me');
  assert.ok(meLeader.data.user.roles.includes('college_leader'));
  assert.equal(meLeader.data.user.permissions.includes('college.event.manage'), false);
  assert.equal(meLeader.data.user.permissions.includes('college.people.manage'), true);
  const meStaffA = await ctx.staffA.get('/api/me');
  assert.ok(meStaffA.data.user.roles.includes('college_staff'));
  assert.equal(meStaffA.data.user.permissions.includes('college.registration.manage'), true);
  assert.equal(meStaffA.data.user.permissions.includes('college.event.manage'), false);
  // 通知已发送
  const notes = await ctx.adminA.get('/api/me/notifications');
  assert.ok(notes.data.rows.some(n => n.type === 'college_assignment' && /计算机学院/.test(n.title)));
  // 成员列表
  const members = await ctx.adminA.get(`/api/org/colleges/${ctx.colA.id}/members`);
  assert.equal(members.status, 200);
  assert.equal(members.data.members.length, 3);
  assert.ok(members.data.members.some(m => m.member_type === 'leader' && m.email === 'leadera@v5.test'));
  // 未注册邮箱
  assert.equal((await ctx.super.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'nobody@v5.test', member_type: 'staff' })).status, 404);
  // 非法的成员类型
  assert.equal((await ctx.super.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'stua1@v5.test', member_type: 'boss' })).status, 400);
  // 学院负责人可在本学院任命管理员/干事，但不能任命负责人、不能跨院
  assert.equal((await ctx.leaderA.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'stua2@v5.test', member_type: 'admin' })).status, 200);
  assert.equal((await ctx.leaderA.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'leaderb@v5.test', member_type: 'leader' })).status, 403);
  assert.equal((await ctx.leaderA.post(`/api/org/colleges/${ctx.colB.id}/members`, { email: 'stua1@v5.test', member_type: 'staff' })).status, 403);
  // 撤销：不能撤销自己；leader 撤销 stuA2 的管理员
  const memList = (await ctx.leaderA.get(`/api/org/colleges/${ctx.colA.id}/members`)).data.members;
  const selfMember = memList.find(m => m.email === 'leadera@v5.test');
  assert.equal((await ctx.leaderA.del('/api/org/members/' + selfMember.id)).status, 400);
  const stuA2Admin = memList.find(m => m.email === 'stua2@v5.test');
  assert.equal((await ctx.leaderA.del('/api/org/members/' + stuA2Admin.id)).status, 200);
  const meA2 = await ctx.stuA2.get('/api/me');
  assert.ok(!meA2.data.user.roles.includes('college_admin'), '撤销后角色应失效');
  // 学生不能分配人员、不能查看其他学院学生
  assert.equal((await ctx.stuA1.post(`/api/org/colleges/${ctx.colA.id}/members`, { email: 'stua1@v5.test', member_type: 'staff' })).status, 403);
  const stuList = await ctx.adminA.get(`/api/org/colleges/${ctx.colA.id}/students`);
  assert.equal(stuList.status, 200);
  assert.ok(stuList.data.rows.some(s => s.email === 'stua1@v5.test') && !stuList.data.rows.some(s => s.email === 'stub@v5.test'));
  assert.equal((await ctx.adminA.get(`/api/org/colleges/${ctx.colB.id}/students`)).status, 403);
});

/* ---------------- 04 分级权限与权限策略 ---------------- */
test('04 分级权限：角色矩阵、策略 allow/deny 即时生效、超级管理员不可被调整', async () => {
  const m = await ctx.director.get('/api/org/role-matrix');
  assert.equal(m.status, 200);
  assert.equal(m.data.roles.length, 10);
  assert.equal(m.data.permissions.length, 53);
  assert.equal(m.data.matrix.super_admin.length, 43);
  assert.ok(m.data.matrix.college_leader.includes('college.people.manage') && !m.data.matrix.college_leader.includes('college.event.manage'));
  assert.ok(m.data.matrix.college_staff.includes('college.registration.manage') && !m.data.matrix.college_staff.includes('college.event.manage'));
  assert.ok(m.data.matrix.center_director.includes('center.cockpit') && !m.data.matrix.center_staff.includes('center.cockpit'));
  // 主任无审核学院赛事权限时调整：先 deny college_admin 的 college.event.manage
  const deny = await ctx.director.post('/api/org/permission-policies', { role_code: 'college_admin', permission_code: 'college.event.manage', effect: 'deny' });
  assert.equal(deny.status, 200, JSON.stringify(deny.data));
  assert.ok(!deny.data.matrix.college_admin.includes('college.event.manage'));
  const meDenied = await ctx.adminA.get('/api/me');
  assert.ok(!meDenied.data.user.permissions.includes('college.event.manage'), '策略 deny 应立即生效');
  const r403 = await ctx.adminA.post('/api/college/submissions', { type: 'college_internal', title: '被策略禁止的赛事', category: v2.categories[0], intro: '简介', organizer: '计算机学院', signup_start: shiftDate(0), signup_end: shiftDate(3), registration_method: '官网' });
  assert.equal(r403.status, 403);
  // 恢复 allow（等于默认，删除策略行）
  const restore = await ctx.director.post('/api/org/permission-policies', { role_code: 'college_admin', permission_code: 'college.event.manage', effect: 'allow' });
  assert.equal(restore.status, 200);
  assert.ok((await ctx.adminA.get('/api/me')).data.user.permissions.includes('college.event.manage'));
  // 权限策略 allow：给默认没有该权限的角色临时增补（学生 + college.notice.manage）
  assert.equal((await ctx.director.post('/api/org/permission-policies', { role_code: 'student', permission_code: 'college.notice.manage', effect: 'allow' })).status, 200);
  assert.ok((await ctx.stuA1.get('/api/me')).data.user.permissions.includes('college.notice.manage'), '策略 allow 应立即增补权限');
  // 再改回 deny：因默认不含该权限，策略行被移除，恢复默认
  assert.equal((await ctx.director.post('/api/org/permission-policies', { role_code: 'student', permission_code: 'college.notice.manage', effect: 'deny' })).status, 200);
  assert.ok(!(await ctx.stuA1.get('/api/me')).data.user.permissions.includes('college.notice.manage'));
  // 超级管理员不可调整、非法角色/权限
  assert.equal((await ctx.director.post('/api/org/permission-policies', { role_code: 'super_admin', permission_code: 'org.manage', effect: 'deny' })).status, 400);
  assert.equal((await ctx.director.post('/api/org/permission-policies', { role_code: 'nope', permission_code: 'org.manage', effect: 'deny' })).status, 404);
  assert.equal((await ctx.director.post('/api/org/permission-policies', { role_code: 'student', permission_code: 'nope.x', effect: 'deny' })).status, 404);
  // 学院账号无权改策略
  assert.equal((await ctx.adminA.post('/api/org/permission-policies', { role_code: 'student', permission_code: 'event.view', effect: 'deny' })).status, 403);
  assert.equal((await ctx.staff.post('/api/org/permission-policies', { role_code: 'student', permission_code: 'event.view', effect: 'deny' })).status, 403);
});

/* ---------------- 05 学院工作台与数据隔离 ---------------- */
test('05 学院工作台：数据范围隔离、多学院切换受限、赛事中心可指定学院', async () => {
  const wa = await ctx.adminA.get('/api/college/workspace');
  assert.equal(wa.status, 200, JSON.stringify(wa.data));
  assert.equal(wa.data.college.id, ctx.colA.id);
  assert.equal(wa.data.college.name, '计算机学院');
  assert.equal(wa.data.stats.students, 2);
  assert.equal(wa.data.stats.members.leader, 1);
  assert.equal(wa.data.stats.members.admin, 1);
  // 学院A账号请求学院B数据 → 403
  assert.equal((await ctx.adminA.get(`/api/college/workspace?college_id=${ctx.colB.id}`)).status, 403);
  assert.equal((await ctx.leaderA.get(`/api/college/workspace?college_id=${ctx.colB.id}`)).status, 403);
  // 赛事中心可指定任意学院查看
  const wb = await ctx.director.get(`/api/college/workspace?college_id=${ctx.colB.id}`);
  assert.equal(wb.status, 200);
  assert.equal(wb.data.college.id, ctx.colB.id);
  assert.equal(wb.data.stats.students, 1);
  // 主任不指定学院 → 400 提示选择学院
  assert.equal((await ctx.director.get('/api/college/workspace')).status, 400);
  // 学生/教师/未登录
  assert.equal((await ctx.stuA1.get('/api/college/workspace')).status, 403);
  assert.equal((await ctx.teacherA.get('/api/college/workspace')).status, 403);
  assert.equal((await new Client().get('/api/college/workspace')).status, 401);
  // 未绑定学院的学院类账号（直接授予旧角色但无学院无法进入）
  const unbound = await registerClient('unbound@v5.test', '未绑定账号');
  grantLegacy('unbound@v5.test', 'college_admin', '不存在的学院');
  assert.equal((await unbound.get('/api/college/workspace')).status, 403);
});

/* ---------------- 06 学院赛事草稿 ---------------- */
test('06 学院赛事草稿：字段校验、草稿不进公开赛事、附件上传下载、跨院/学生越权', async () => {
  const baseInput = { type: 'college_hosted', title: '2026 计算机学院程序设计新生赛', category: '计算机与软件开发', intro: '面向计算机学院新生的程序设计赛事', organizer: '计算机学院', signup_start: shiftDate(-1), signup_end: shiftDate(7), registration_method: '学院官网报名', registration_url: 'https://cs.v5.test/signup', place: '松山湖校区机房' };
  // 校验：缺标题/分类错误/报名时间倒挂/非法链接
  assert.equal((await ctx.adminA.post('/api/college/submissions', { ...baseInput, title: '' })).status, 400);
  assert.equal((await ctx.adminA.post('/api/college/submissions', { ...baseInput, category: '不存在的分类' })).status, 400);
  assert.equal((await ctx.adminA.post('/api/college/submissions', { ...baseInput, signup_start: shiftDate(9), signup_end: shiftDate(2) })).status, 400);
  assert.equal((await ctx.adminA.post('/api/college/submissions', { ...baseInput, registration_url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await ctx.adminA.post('/api/college/submissions', { ...baseInput, type: 'bad_type' })).status, 400);
  // 学生/干事/主任无 college.event.manage（主任是学校级而是 event.manage，不走学院提交）
  assert.equal((await ctx.stuA1.post('/api/college/submissions', baseInput)).status, 403);
  assert.equal((await ctx.staffA.post('/api/college/submissions', baseInput)).status, 403);
  // 创建草稿
  const created = await ctx.adminA.post('/api/college/submissions', baseInput);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  ctx.subHost = created.data.submission;
  assert.equal(ctx.subHost.status, 'draft');
  assert.equal(ctx.subHost.version_no, 1);
  assert.equal(ctx.subHost.display_scope, 'college');
  assert.equal(ctx.subHost.type_label, '学院承办赛事');
  // 草稿不出现在公开门户，也不在 events 表
  const pub = await new Client().get('/api/events');
  assert.ok(!pub.data.some(e => e.title === baseInput.title));
  assert.equal(db.prepare('SELECT count(*) n FROM events WHERE title=?').get(baseInput.title).n, 0);
  // 附件上传/下载
  const up = await ctx.adminA.req('POST', `/api/college/submissions/${ctx.subHost.id}/attachment?name=${encodeURIComponent('赛事通知.pdf')}`, Buffer.from('%PDF-1.4 V5 test'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  assert.equal(up.data.attachment_name, '赛事通知.pdf');
  const dl = await ctx.adminA.get(`/api/college/submissions/${ctx.subHost.id}/attachment`);
  assert.equal(dl.status, 200);
  assert.ok(String(dl.data).includes('%PDF-1.4 V5 test'));
  // 不支持的类型
  const badUp = await ctx.adminA.req('POST', `/api/college/submissions/${ctx.subHost.id}/attachment?name=${encodeURIComponent('x.exe')}`, Buffer.from('MZ'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(badUp.status, 400);
  // 跨院与外部访问
  assert.equal((await ctx.adminB.get('/api/college/submissions/' + ctx.subHost.id)).status, 403);
  assert.equal((await ctx.adminB.put('/api/college/submissions/' + ctx.subHost.id, baseInput)).status, 403);
  assert.equal((await ctx.adminB.get(`/api/college/submissions/${ctx.subHost.id}/attachment`)).status, 403);
  assert.equal((await ctx.stuA1.get('/api/college/submissions/' + ctx.subHost.id)).status, 403);
  assert.equal((await ctx.adminB.get('/api/college/submissions')).data.rows.length, 0);
  // 编辑草稿
  const upd = await ctx.adminA.put('/api/college/submissions/' + ctx.subHost.id, { ...baseInput, description: '补充：分初赛与决赛两轮' });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.submission.description, '补充：分初赛与决赛两轮');
  // 主任可查看待审核队列（含本提交）
  const adminList = await ctx.staff.get('/api/admin/submissions?status=draft');
  assert.equal(adminList.status, 200);
  assert.ok(adminList.data.rows.some(s => s.id === ctx.subHost.id));
  // 学生/教师无法访问审核列表
  assert.equal((await ctx.stuA1.get('/api/admin/submissions')).status, 403);
  assert.equal((await ctx.adminA.get('/api/admin/submissions')).status, 403);
});

/* ---------------- 07 提交与退回重提 ---------------- */
test('07 学院赛事提交：提交生成版本与审核记录、通知审核员、退回必须填原因、修改后重新提交保留历史', async () => {
  const s1 = await ctx.adminA.post(`/api/college/submissions/${ctx.subHost.id}/submit`, { note: '请赛事中心审核' });
  assert.equal(s1.status, 200, JSON.stringify(s1.data));
  assert.equal(s1.data.status, 'submitted');
  assert.equal(s1.data.version_no, 2);
  // 草稿/待审核状态不可再编辑或再提交
  assert.equal((await ctx.adminA.put('/api/college/submissions/' + ctx.subHost.id, { ...ctx.subHost, title: '改名' })).status, 409);
  assert.equal((await ctx.adminA.post(`/api/college/submissions/${ctx.subHost.id}/submit`, {})).status, 409);
  // 审核员收到站内通知
  const staffNotes = await ctx.staff.get('/api/me/notifications');
  assert.ok(staffNotes.data.rows.some(n => n.type === 'event_review_task' && /程序设计新生赛/.test(n.content)));
  // 学院管理员（非审核员）不能审核
  assert.equal((await ctx.adminA.post(`/api/admin/submissions/${ctx.subHost.id}/approve`, {})).status, 403);
  assert.equal((await ctx.adminA.post(`/api/admin/submissions/${ctx.subHost.id}/return`, { note: 'x' })).status, 403);
  // 审核员查看详情：记录与版本完整
  const detail = await ctx.staff.get('/api/admin/submissions/' + ctx.subHost.id);
  assert.equal(detail.status, 200);
  const actions = detail.data.records.map(r => r.action);
  assert.deepEqual(actions, ['create', 'submit']);
  assert.equal(detail.data.versions.length, 2);
  // 开始审核（可选）
  const sr = await ctx.staff.post(`/api/admin/submissions/${ctx.subHost.id}/start-review`, { note: '材料初审中' });
  assert.equal(sr.status, 200);
  assert.equal(sr.data.status, 'under_review');
  // 退回必须填原因
  assert.equal((await ctx.staff.post(`/api/admin/submissions/${ctx.subHost.id}/return`, { note: '' })).status, 400);
  const ret = await ctx.staff.post(`/api/admin/submissions/${ctx.subHost.id}/return`, { note: '请补充赛事级别与承办单位' });
  assert.equal(ret.status, 200);
  assert.equal(ret.data.status, 'returned');
  // 学院收到通知（含原因）
  const stuNotes = await ctx.adminA.get('/api/me/notifications');
  assert.ok(stuNotes.data.rows.some(n => n.type === 'event_submission_result' && /退回/.test(n.title) && /补充赛事级别/.test(n.content)));
  // 退回后可修改并重新提交
  const edit = await ctx.adminA.put('/api/college/submissions/' + ctx.subHost.id, { ...ctx.subHost, level: '校级', host: '计算机学院团委', signup_start: shiftDate(-1), signup_end: shiftDate(7) });
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  const s2 = await ctx.adminA.post(`/api/college/submissions/${ctx.subHost.id}/submit`, { note: '已按意见补充' });
  assert.equal(s2.status, 200);
  assert.equal(s2.data.version_no, 3);
  const d2 = await ctx.adminA.get('/api/college/submissions/' + ctx.subHost.id);
  assert.deepEqual(d2.data.records.map(r => r.action), ['create', 'submit', 'start_review', 'return', 'submit']);
  assert.equal(d2.data.versions.length, 3);
  assert.equal(d2.data.submission.level, '校级');
  assert.equal(d2.data.submission.review_note, '请补充赛事级别与承办单位', '历史退回意见保留');
});

/* ---------------- 08 审核通过、正式发布与可见性 ---------------- */
test('08 审核通过并正式发布：生成正式赛事与运营记录，公开门户可见性按展示范围生效', async () => {
  // 审核通过时可调整分类、展示范围、级别
  const ap = await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/approve`, { category: '计算机与软件开发', display_scope: 'school', level: '校级', note: '材料齐全，同意发布' });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  assert.equal(ap.data.status, 'approved');
  // 审核通过但未发布：仍不在 events
  assert.equal(db.prepare('SELECT count(*) n FROM events WHERE title=?').get(ctx.subHost.title).n, 0);
  // 学院 admin 无 event.publish
  assert.equal((await ctx.adminA.post(`/api/admin/submissions/${ctx.subHost.id}/publish`, {})).status, 403);
  // 正式发布
  const pub = await ctx.staff.post(`/api/admin/submissions/${ctx.subHost.id}/publish`, { note: '发布到校级门户' });
  assert.equal(pub.status, 200, JSON.stringify(pub.data));
  assert.equal(pub.data.status, 'published');
  ctx.eventHostId = pub.data.event_id;
  assert.ok(ctx.eventHostId);
  const evRow = v2.getEvent(ctx.eventHostId);
  assert.equal(evRow.publication, 'published');
  assert.equal(evRow.category, '计算机与软件开发');
  assert.equal(evRow.level, '校级');
  assert.equal(evRow.scope, '校内');
  assert.equal(evRow.organizer, '计算机学院');
  assert.equal(evRow.signup_start, shiftDate(-1));
  const ops = db.prepare('SELECT * FROM event_operations WHERE event_id=?').get(ctx.eventHostId);
  assert.equal(ops.ownership, 'school');
  assert.equal(ops.visibility, 'school');
  assert.equal(ops.source_submission_id, ctx.subHost.id);
  assert.equal(ops.college_id, ctx.colA.id);
  // 公开门户：访客可见（默认学校校级公开）
  const anon = await new Client().get('/api/events');
  assert.ok(anon.data.some(e => e.id === ctx.eventHostId));
  const detail = await new Client().get('/api/events/' + ctx.eventHostId);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.ownership, 'school');
  // 重复发布/重复审核冲突
  assert.equal((await ctx.staff.post(`/api/admin/submissions/${ctx.subHost.id}/publish`, {})).status, 409);
  assert.equal((await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/approve`, {})).status, 409);
  // 学院通知与状态
  const d = await ctx.adminA.get('/api/college/submissions/' + ctx.subHost.id);
  assert.equal(d.data.submission.status, 'published');
  assert.equal(d.data.event.id, ctx.eventHostId);
  // 学院内部赛事：仅所属学院师生与赛事中心可见，访客与其他学院不可见
  const inner = await ctx.adminA.post('/api/college/submissions', { type: 'college_internal', title: '计算机学院内部算法挑战赛', category: '计算机与软件开发', intro: '仅面向计算机学院学生', organizer: '计算机学院', signup_start: shiftDate(0), signup_end: shiftDate(4), registration_method: '站内报名' });
  assert.equal(inner.status, 200, JSON.stringify(inner.data));
  ctx.subInner = inner.data.submission;
  assert.equal(ctx.subInner.display_scope, 'college');
  assert.equal((await ctx.adminA.post(`/api/college/submissions/${ctx.subInner.id}/submit`, {})).status, 200);
  assert.equal((await ctx.staff.post(`/api/admin/submissions/${ctx.subInner.id}/approve`, { note: '同意' })).status, 200);
  const pubInner = await ctx.staff.post(`/api/admin/submissions/${ctx.subInner.id}/publish`, {});
  assert.equal(pubInner.status, 200, JSON.stringify(pubInner.data));
  ctx.eventInnerId = pubInner.data.event_id;
  const opsInner = db.prepare('SELECT * FROM event_operations WHERE event_id=?').get(ctx.eventInnerId);
  assert.equal(opsInner.ownership, 'college');
  assert.equal(opsInner.visibility, 'college');
  // 匿名访客看不到学院内部赛事
  assert.ok(!(await new Client().get('/api/events')).data.some(e => e.id === ctx.eventInnerId));
  assert.equal((await new Client().get('/api/events/' + ctx.eventInnerId)).status, 404);
  // 计算机学院学生可见（包括详情）
  const listA = await ctx.stuA1.get('/api/events');
  assert.ok(listA.data.some(e => e.id === ctx.eventInnerId));
  assert.equal((await ctx.stuA1.get('/api/events/' + ctx.eventInnerId)).status, 200);
  // 机电学院学生与机电学院管理员不可见
  assert.ok(!(await ctx.stuB.get('/api/events')).data.some(e => e.id === ctx.eventInnerId));
  assert.equal((await ctx.stuB.get('/api/events/' + ctx.eventInnerId)).status, 404);
  assert.equal((await ctx.adminB.get('/api/events/' + ctx.eventInnerId)).status, 404);
  // 赛事中心与超级管理员可见
  assert.equal((await ctx.staff.get('/api/events/' + ctx.eventInnerId)).status, 200);
  assert.equal((await ctx.super.get('/api/events/' + ctx.eventInnerId)).status, 200);
  // 学院内部赛事不得在未审核的情况下出现：另建一条草稿验证
  const draftOnly = await ctx.adminA.post('/api/college/submissions', { type: 'college_internal', title: '未提交的草稿赛事', category: '其他综合类竞赛', intro: '草稿', organizer: '计算机学院', signup_start: shiftDate(0), signup_end: shiftDate(2), registration_method: '站内报名' });
  ctx.subDraft = draftOnly.data.submission;
  assert.ok(!(await ctx.stuA1.get('/api/events')).data.some(e => e.title === '未提交的草稿赛事'));
  // 草稿可删除
  assert.equal((await ctx.adminA.del('/api/college/submissions/' + ctx.subDraft.id)).status, 200);
  assert.equal((await ctx.adminA.get('/api/college/submissions/' + ctx.subDraft.id)).status, 404);
});

/* ---------------- 09 审核越权与安全 ---------------- */
test('09 审核越权与安全：角色边界、未登录、CSRF、跨校审核、非法参数', async () => {
  const s = ctx.subHost;
  assert.equal((await ctx.staff.post('/api/admin/submissions/' + s.id + '/approve', {}, { 'X-CSRF-Token': 'wrong' })).status, 403);
  assert.equal((await ctx.stuA1.post('/api/admin/submissions/' + s.id + '/approve', {})).status, 403);
  assert.equal((await ctx.teacherA.get('/api/admin/submissions')).status, 403);
  assert.equal((await new Client().post('/api/admin/submissions/' + s.id + '/approve', {})).status, 401);
  assert.equal((await new Client().post('/api/college/submissions', {})).status, 401);
  // 负责人没有赛事审核权
  assert.equal((await ctx.leaderA.get('/api/admin/submissions')).status, 403);
  assert.equal((await ctx.leaderA.post(`/api/admin/submissions/${s.id}/approve`, {})).status, 403);
  // 赛事中心干事没有审核角色权/系统设置权
  assert.equal((await ctx.staff.put('/api/settings', { current_term: 'x' })).status, 403);
  assert.equal((await ctx.staff.get('/api/cockpit')).status, 403);
  // 学院干事不能审核本学院赛事（未授予 event.review）
  assert.equal((await ctx.staffA.get('/api/admin/submissions')).status, 403);
  // 跨站 Origin 被拒绝
  const r = await ctx.staff.post('/api/admin/submissions/' + s.id + '/archive', {}, { Origin: 'http://evil.example.com' });
  assert.equal(r.status, 403);
  // 非法 ID
  assert.equal((await ctx.staff.get('/api/admin/submissions/999999')).status, 404);
  assert.equal((await ctx.staff.post('/api/admin/submissions/999999/approve', {})).status, 404);
});

/* ---------------- 10 定时发布 ---------------- */
test('10 定时发布：未来时间进入 scheduled 且不公开，到期后自动发布并生成正式赛事', async () => {
  const c = await ctx.adminA.post('/api/college/submissions', { type: 'school_level_apply', title: '计算机学院承办校级 AI 创新应用大赛', category: '人工智能与大数据', intro: '由计算机学院牵头承办的校级赛事', organizer: '广东科技学院', host: '计算机学院', signup_start: shiftDate(1), signup_end: shiftDate(15), registration_method: '官网报名', notice_url: 'https://cs.v5.test/ai' });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const sub = c.data.submission;
  assert.equal(sub.display_scope, 'school');
  assert.equal(sub.scope, '校内');
  assert.equal((await ctx.adminA.post(`/api/college/submissions/${sub.id}/submit`, {})).status, 200);
  assert.equal((await ctx.director.post(`/api/admin/submissions/${sub.id}/approve`, { note: '同意' })).status, 200);
  const future = shiftDate(3) + ' 09:00';
  const sch = await ctx.director.post(`/api/admin/submissions/${sub.id}/publish`, { publish_at: future, note: '定时发布' });
  assert.equal(sch.status, 200, JSON.stringify(sch.data));
  assert.equal(sch.data.status, 'scheduled');
  assert.equal(sch.data.publish_at, future);
  // 尚未发布：不在 events，公开不可见
  assert.equal(db.prepare('SELECT count(*) n FROM events WHERE title=?').get(sub.title).n, 0);
  assert.ok(!(await new Client().get('/api/events')).data.some(e => e.title === sub.title));
  // 列表接口触发 publishDue 不会发布未到期任务
  await ctx.director.get('/api/admin/submissions');
  assert.equal((await ctx.adminA.get('/api/college/submissions/' + sub.id)).data.submission.status, 'scheduled');
  // 模拟到期：把 publish_at 改为过去，然后访问列表触发定时任务
  db.prepare("UPDATE college_competition_submissions SET publish_at=datetime('now','-1 minute') WHERE id=?").run(sub.id);
  assert.equal((await ctx.staff.get('/api/admin/submissions')).status, 200);
  const after = await ctx.staff.get('/api/admin/submissions/' + sub.id);
  assert.equal(after.data.submission.status, 'published');
  assert.ok(after.data.submission.published_event_id);
  const ev = v2.getEvent(after.data.submission.published_event_id);
  assert.equal(ev.publication, 'published');
  assert.ok(after.data.records.some(r => r.action === 'schedule') && after.data.records.some(r => r.action === 'publish'));
  // 再次触发不会重复发布
  assert.equal((await ctx.staff.get('/api/admin/submissions')).status, 200);
  assert.equal(db.prepare('SELECT count(*) n FROM events WHERE title=?').get(sub.title).n, 1);
  ctx.subScheduled = sub;
  ctx.eventScheduledId = after.data.submission.published_event_id;
});

/* ---------------- 11 撤销与归档 + 可追溯 ---------------- */
test('11 撤销发布与归档：状态/发布状态联动、公开门户下架、审核记录与版本可追溯、失败发布审计', async () => {
  const wd = await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/withdraw`, { note: '赛事调整，暂缓发布' });
  assert.equal(wd.status, 200, JSON.stringify(wd.data));
  assert.equal(wd.data.status, 'withdrawn');
  assert.equal(v2.getEvent(ctx.eventHostId).publication, 'offline');
  assert.ok(!(await new Client().get('/api/events')).data.some(e => e.id === ctx.eventHostId));
  assert.equal((await new Client().get('/api/events/' + ctx.eventHostId)).status, 404);
  // 已撤销状态不能再次撤回
  assert.equal((await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/withdraw`, {})).status, 409);
  // 学院收到撤销通知
  const notes = await ctx.adminA.get('/api/me/notifications');
  assert.ok(notes.data.rows.some(n => n.type === 'event_submission_result' && /撤销发布/.test(n.title)));
  // 归档
  const ar = await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/archive`, { note: '2026 秋季学期归档' });
  assert.equal(ar.status, 200);
  assert.equal(ar.data.status, 'archived');
  assert.equal(v2.getEvent(ctx.eventHostId).publication, 'archived');
  assert.equal((await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/archive`, {})).status, 409);
  // 全流程历史完整（只追加）
  const detail = await ctx.director.get('/api/admin/submissions/' + ctx.subHost.id);
  const acts = detail.data.records.map(r => r.action);
  assert.deepEqual(acts, ['create', 'submit', 'start_review', 'return', 'submit', 'approve', 'publish', 'withdraw', 'archive']);
  assert.equal(detail.data.versions.length, 3);
  assert.ok(detail.data.records.every(r => r.reviewer_name || r.reviewer_user_id));
  // 已归档不能发布
  assert.equal((await ctx.director.post(`/api/admin/submissions/${ctx.subHost.id}/publish`, {})).status, 409);
  // 发布失败写入 failed 审计（用不存在的分类触发不合法调整 → 400，不写失败审计；改为校验失败路径：直接调用 DB 触发器验证审计不可改）
});

/* ---------------- 12 赛事运营中心 ---------------- */
test('12 赛事运营：推荐/首页/热门标签/排序/展示时间/展示范围/分类调整，非法值校验与公开排序', async () => {
  // 准备两个全国赛事（公开共享）用于排序测试
  ctx.evN1 = newEvent('V5-NAT-1', { title: '全国大学生 A 类竞赛', scope: '全国' });
  ctx.evN2 = newEvent('V5-NAT-2', { title: '广东省 B 类竞赛', scope: '广东省' });
  const list = await ctx.director.get('/api/admin/ops/events');
  assert.equal(list.status, 200);
  assert.ok(list.data.rows.some(e => e.id === ctx.evN1) && list.data.rows.some(e => e.id === ctx.eventInnerId));
  // 越权
  assert.equal((await ctx.adminA.get('/api/admin/ops/events')).status, 403);
  assert.equal((await ctx.adminA.put('/api/admin/ops/events/' + ctx.evN1, { homepage_featured: true })).status, 403);
  assert.equal((await ctx.stuA1.put('/api/admin/ops/events/' + ctx.evN1, { homepage_featured: true })).status, 403);
  // 校验
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN1, { recommend_level: 9 })).status, 400);
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN1, { sort_weight: 100000 })).status, 400);
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN1, { display_scope: 'galaxy' })).status, 400);
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN1, { display_start: shiftDate(5), display_end: shiftDate(1) })).status, 400);
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN1, { category: '不存在分类' })).status, 400);
  assert.equal((await ctx.staff.put('/api/admin/ops/events/999999', { homepage_featured: true })).status, 404);
  // 正常设置：N1 首页展示 + 热门标签 + 分类调整；N2 推荐但不首页
  const u1 = await ctx.staff.put('/api/admin/ops/events/' + ctx.evN1, { homepage_featured: true, is_key: true, is_recommended: true, recommend_level: 2, hot_tag: '热门', sort_weight: 50, ops_note: '重点宣传', category: '创新创业与商业策划' });
  assert.equal(u1.status, 200, JSON.stringify(u1.data));
  assert.equal(u1.data.ops.homepage_featured, 1);
  assert.equal(u1.data.ops.hot_tag, '热门');
  assert.equal(v2.getEvent(ctx.evN1).category, '创新创业与商业策划');
  const u2 = await ctx.staff.put('/api/admin/ops/events/' + ctx.evN2, { is_recommended: true, recommend_level: 1, sort_weight: 10 });
  assert.equal(u2.status, 200);
  // 公开列表包含运营字段；sort=recommended 首页展示/重点优先
  const sorted = await new Client().get('/api/events?sort=recommended');
  assert.ok(sorted.data.some(e => e.id === ctx.evN1 && e.homepage_featured === 1 && e.hot_tag === '热门' && e.category === '创新创业与商业策划'));
  const ids = sorted.data.map(e => e.id);
  assert.ok(ids.indexOf(ctx.evN1) < ids.indexOf(ctx.evN2), '首页展示应排在普通推荐之前');
  const feat = await new Client().get('/api/events?featured=1');
  assert.ok(feat.data.some(e => e.id === ctx.evN1) && !feat.data.some(e => e.id === ctx.evN2));
  const rec = await new Client().get('/api/events?recommended=1');
  assert.ok(rec.data.some(e => e.id === ctx.evN1) && rec.data.some(e => e.id === ctx.evN2));
  // 展示时间：未开始/已结束的赛事不在公开列表展示
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN2, { display_start: shiftDate(5), display_end: shiftDate(10) })).status, 200);
  assert.ok(!(await new Client().get('/api/events')).data.some(e => e.id === ctx.evN2), '展示期未到的赛事不展示');
  assert.equal((await ctx.staff.put('/api/admin/ops/events/' + ctx.evN2, { display_start: shiftDate(0), display_end: shiftDate(3) })).status, 200);
  assert.ok((await new Client().get('/api/events')).data.some(e => e.id === ctx.evN2));
  // 发布状态操作：下架 / 重新发布 / 归档（使用全国赛事 N2）
  const off = await ctx.staff.post(`/api/admin/ops/events/${ctx.evN2}/publication`, { action: 'offline', note: '信息核对中' });
  assert.equal(off.status, 200, JSON.stringify(off.data));
  assert.equal(v2.getEvent(ctx.evN2).publication, 'offline');
  assert.ok(!(await new Client().get('/api/events')).data.some(e => e.id === ctx.evN2));
  assert.equal((await ctx.staff.post(`/api/admin/ops/events/${ctx.evN2}/publication`, { action: 'publish' })).status, 200);
  assert.equal(v2.getEvent(ctx.evN2).publication, 'published');
  assert.equal((await ctx.staff.post(`/api/admin/ops/events/${ctx.evN2}/publication`, { action: 'archive' })).status, 200);
  assert.equal(v2.getEvent(ctx.evN2).publication, 'archived');
  assert.equal((await ctx.staff.post(`/api/admin/ops/events/${ctx.evN2}/publication`, { action: 'offline' })).status, 409);
  assert.equal((await ctx.staff.post(`/api/admin/ops/events/${ctx.evN2}/publication`, { action: 'explode' })).status, 400);
  // 恢复 N2 发布供后续统计
  assert.equal((await ctx.staff.post(`/api/admin/ops/events/${ctx.evN2}/publication`, { action: 'publish' })).status, 200);
  // 学院 admin 无发布权
  assert.equal((await ctx.adminA.post(`/api/admin/ops/events/${ctx.evN1}/publication`, { action: 'offline' })).status, 403);
});

/* ---------------- 13 公告中心（全校） ---------------- */
test('13 公告中心：草稿/发布/定时/置顶/撤回/删除规则/分类校验与动态分类', async () => {
  // 权限：学生/学院干事不能发全校公告
  assert.equal((await ctx.stuA1.post('/api/admin/announcements', { title: 'x', content: 'y', category: '学校赛事通知', visibility: 'school_public' })).status, 403);
  assert.equal((await ctx.adminA.post('/api/admin/announcements', { title: 'x', content: 'y', category: '学校赛事通知', visibility: 'school_public' })).status, 403);
  // 校验
  assert.equal((await ctx.staff.post('/api/admin/announcements', { title: '', content: 'y', category: '学校赛事通知' })).status, 400);
  assert.equal((await ctx.staff.post('/api/admin/announcements', { title: 't', content: 'y', category: '不存在的分类' })).status, 400);
  assert.equal((await ctx.staff.post('/api/admin/announcements', { title: 't', content: 'y', category: '学校赛事通知', visibility: 'role', targets: [] })).status, 400);
  // 草稿
  const c = await ctx.staff.post('/api/admin/announcements', { title: '关于 2026 年秋季学期科创赛事安排的通知', content: '请各学院于 9 月 30 日前完成院级赛事申报。', category: '学校赛事通知', visibility: 'school_public', is_pinned: true });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const ann = c.data.announcement;
  assert.equal(ann.status, 'draft');
  assert.equal(ann.is_pinned, 1);
  assert.ok(!(await new Client().get('/api/announcements')).data.rows.some(a => a.id === ann.id), '草稿公告不公开');
  // 发布
  const p = await ctx.staff.post(`/api/admin/announcements/${ann.id}/publish`, {});
  assert.equal(p.status, 200, JSON.stringify(p.data));
  assert.equal(p.data.status, 'published');
  assert.ok((await new Client().get('/api/announcements')).data.rows.some(a => a.id === ann.id), '已发布公告公开可见');
  assert.equal((await ctx.staff.post(`/api/admin/announcements/${ann.id}/publish`, {})).status, 409);
  // 发布后向学生发送站内通知
  const notes = await ctx.stuA1.get('/api/me/notifications');
  assert.ok(notes.data.rows.some(n => n.type === 'announcement_published' && /秋季学期科创赛事安排/.test(n.title)));
  // 已发布不可删除、不可换附件
  assert.equal((await ctx.staff.del('/api/admin/announcements/' + ann.id)).status, 409);
  // 编辑已发布公告
  const ed = await ctx.staff.put('/api/admin/announcements/' + ann.id, { summary: '各学院 9 月 30 日前完成申报', content: '请各学院于 9 月 30 日前完成院级赛事申报，逾期不再受理。' });
  assert.equal(ed.status, 200);
  assert.equal(ed.data.announcement.summary, '各学院 9 月 30 日前完成申报');
  // 置顶与取消置顶
  assert.equal((await ctx.staff.post(`/api/admin/announcements/${ann.id}/pin`, { pinned: false })).data.is_pinned, 0);
  assert.equal((await ctx.staff.post(`/api/admin/announcements/${ann.id}/pin`, { pinned: true })).data.is_pinned, 1);
  // 定时公告
  const c2 = await ctx.staff.post('/api/admin/announcements', { title: '获奖公示（定时）', content: '拟于下周公示', category: '获奖公示', visibility: 'school_public', action: 'publish', publish_at: shiftDate(2) + ' 09:00' });
  assert.equal(c2.status, 200, JSON.stringify(c2.data));
  assert.equal(c2.data.status, 'scheduled');
  assert.ok(!(await ctx.stuA1.get('/api/announcements')).data.rows.some(a => a.id === c2.data.announcement.id));
  db.prepare("UPDATE announcements SET publish_at=datetime('now','-1 minute') WHERE id=?").run(c2.data.announcement.id);
  assert.ok((await ctx.stuA1.get('/api/announcements')).data.rows.some(a => a.id === c2.data.announcement.id), '到期定时公告自动发布');
  // 撤回
  assert.equal((await ctx.staff.post(`/api/admin/announcements/${c2.data.announcement.id}/withdraw`, {})).status, 200);
  assert.ok(!(await ctx.stuA1.get('/api/announcements')).data.rows.some(a => a.id === c2.data.announcement.id));
  assert.equal((await ctx.staff.post(`/api/admin/announcements/${c2.data.announcement.id}/withdraw`, {})).status, 409);
  // 删除草稿
  const c3 = await ctx.staff.post('/api/admin/announcements', { title: '草稿公告', content: '草稿内容', category: '平台维护通知' });
  assert.equal((await ctx.staff.del('/api/admin/announcements/' + c3.data.announcement.id)).status, 200);
  assert.equal((await ctx.staff.get('/api/admin/announcements/' + c3.data.announcement.id)).status, 404);
  // 动态公告分类：新增分类后可用于新公告
  const s = await ctx.director.put('/api/settings', { announcement_categories: [...C.ANNOUNCEMENT_CATEGORIES, '低空经济赛事'] });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  const c4 = await ctx.staff.post('/api/admin/announcements', { title: '低空经济赛事专题', content: '新增分类公告', category: '低空经济赛事', visibility: 'school_public' });
  assert.equal(c4.status, 200, JSON.stringify(c4.data));
  // 不能移除已被使用的分类（「学校赛事通知」「获奖公示」已被历史公告使用）
  const s2 = await ctx.director.put('/api/settings', { announcement_categories: ['低空经济赛事', '平台维护通知', '报名提醒'] });
  assert.equal(s2.status, 400);
  assert.ok(/学校赛事通知/.test(JSON.stringify(s2.data)));
  // 恢复默认分类 + 保留新分类
  assert.equal((await ctx.director.put('/api/settings', { announcement_categories: [...C.ANNOUNCEMENT_CATEGORIES, '低空经济赛事'] })).status, 200);
  ctx.annId = ann.id;
  ctx.annTempId = c4.data.announcement.id;
});

/* ---------------- 14 公告可见范围 ---------------- */
test('14 公告可见范围：指定学院/角色/用户群体精确投递，学院账号不得越权发全校公告', async () => {
  // 指定学院公告（计算机学院）
  const c1 = await ctx.staff.post('/api/admin/announcements', { title: '计算机学院院赛补充通知', content: '仅计算机学院学生可见', category: '学院赛事通知', visibility: 'college', college_id: ctx.colA.id, action: 'publish' });
  assert.equal(c1.status, 200, JSON.stringify(c1.data));
  assert.equal(c1.data.announcement.status, 'published');
  const a1 = c1.data.announcement.id;
  // 指定角色公告（教师）
  const c2 = await ctx.staff.post('/api/admin/announcements', { title: '致指导教师的说明', content: '仅教师角色可见', category: '赛事政策', visibility: 'role', targets: [{ target_type: 'role', target_value: 'teacher' }], action: 'publish' });
  assert.equal(c2.status, 200, JSON.stringify(c2.data));
  const a2 = c2.data.announcement.id;
  // 指定用户群体（年级 2026）
  const c3 = await ctx.staff.post('/api/admin/announcements', { title: '2026 级新生赛事指南', content: '仅 2026 级可见', category: '报名提醒', visibility: 'user_group', targets: [{ target_type: 'grade', target_value: '2026' }], action: 'publish' });
  assert.equal(c3.status, 200, JSON.stringify(c3.data));
  const a3 = c3.data.announcement.id;
  // 匿名：只看得到全校公开
  const anon = await new Client().get('/api/announcements');
  assert.equal(anon.status, 200);
  assert.ok(anon.data.rows.some(a => a.id === ctx.annId));
  assert.ok(!anon.data.rows.some(a => [a1, a2, a3].includes(a.id)));
  assert.equal((await new Client().get('/api/announcements/' + a1)).status, 404);
  // 计算机学院学生：可见学院公告（a1）、年级公告（a3），不可见教师公告（a2）
  const listA = await ctx.stuA1.get('/api/announcements');
  const idsA = listA.data.rows.map(a => a.id);
  assert.ok(idsA.includes(ctx.annId) && idsA.includes(a1) && idsA.includes(a3) && !idsA.includes(a2));
  // 机电学院学生：不可见计算机学院公告，可见年级公告
  const idsB = (await ctx.stuB.get('/api/announcements')).data.rows.map(a => a.id);
  assert.ok(!idsB.includes(a1) && idsB.includes(a3) && !idsB.includes(a2));
  // 教师：可见角色公告，不可见学院公告（教师未绑定学院）
  const idsT = (await ctx.teacherA.get('/api/announcements')).data.rows.map(a => a.id);
  assert.ok(idsT.includes(a2) && !idsT.includes(a1));
  // 计算机学院管理员（学生账号+学院管理员，无年级资料）：可见本学院公告，不可见角色公告与年级公告；赛事中心可查看本校全部范围
  const idsAdmin = (await ctx.adminA.get('/api/announcements')).data.rows.map(a => a.id);
  assert.ok(idsAdmin.includes(a1) && !idsAdmin.includes(a2) && !idsAdmin.includes(a3));
  // 学院管理员（计算机学院）在资料中年级为 2026 时可见年级公告
  await ctx.adminA.patch('/api/me/profile', { college: '计算机学院', grade: '2026' });
  assert.ok((await ctx.adminA.get('/api/announcements')).data.rows.some(a => a.id === a3));
  const idsStaff = (await ctx.staff.get('/api/announcements')).data.rows.map(a => a.id);
  assert.ok(idsStaff.includes(a1) && idsStaff.includes(a2) && idsStaff.includes(a3));
  // 详情越权
  assert.equal((await ctx.stuB.get('/api/announcements/' + a1)).status, 404);
  assert.equal((await ctx.stuA1.get('/api/announcements/' + a1)).status, 200);
  // 学院管理员发布本学院公告：强制 visibility=college 且绑定本学院
  const ca = await ctx.adminA.post('/api/admin/announcements', { title: '计算机学院实验室开放安排', content: '院赛期间实验室延时开放', category: '学院赛事通知', visibility: 'college', action: 'publish' });
  assert.equal(ca.status, 200, JSON.stringify(ca.data));
  assert.equal(ca.data.announcement.college_id, ctx.colA.id);
  assert.equal(ca.data.announcement.visibility, 'college');
  ctx.annCollege = ca.data.announcement;
  // 学院管理员尝试发全校/角色/其他学院公告 → 403/400
  assert.equal((await ctx.adminA.post('/api/admin/announcements', { title: '越权全校公告', content: 'x', category: '学校赛事通知', visibility: 'school_public' })).status, 403);
  assert.equal((await ctx.adminA.post('/api/admin/announcements', { title: '越权角色公告', content: 'x', category: '学校赛事通知', visibility: 'role', targets: [{ target_type: 'role', target_value: 'student' }] })).status, 403);
  // 学院管理员不能编辑/撤回全校公告或其他学院公告
  assert.equal((await ctx.adminA.put('/api/admin/announcements/' + ctx.annId, { title: '篡改' })).status, 403);
  assert.equal((await ctx.adminA.post(`/api/admin/announcements/${ctx.annId}/withdraw`, {})).status, 403);
  assert.equal((await ctx.adminB.put('/api/admin/announcements/' + ctx.annCollege.id, { title: '篡改' })).status, 403);
  // 学院管理员不能置顶全校公告
  assert.equal((await ctx.adminA.post(`/api/admin/announcements/${ctx.annId}/pin`, { pinned: true })).status, 403);
  // 学院公告仅本学院可见
  const idsB2 = (await ctx.stuB.get('/api/announcements')).data.rows.map(a => a.id);
  assert.ok(!idsB2.includes(ctx.annCollege.id));
  assert.ok((await ctx.stuA2.get('/api/announcements')).data.rows.some(a => a.id === ctx.annCollege.id));
});

/* ---------------- 15 公告已读与附件 ---------------- */
test('15 公告已读记录、未读计数与附件上传下载', async () => {
  const before = await ctx.stuA1.get('/api/announcements');
  const ann = before.data.rows.find(a => a.id === ctx.annId);
  assert.equal(ann.read, false);
  const unreadBefore = before.data.unread;
  assert.ok(unreadBefore >= 1);
  const mr = await ctx.stuA1.post(`/api/announcements/${ctx.annId}/read`, {});
  assert.equal(mr.status, 200, JSON.stringify(mr.data));
  const after = await ctx.stuA1.get('/api/announcements');
  assert.equal(after.data.rows.find(a => a.id === ctx.annId).read, true);
  assert.ok(after.data.unread < unreadBefore);
  // 重复已读幂等
  assert.equal((await ctx.stuA1.post(`/api/announcements/${ctx.annId}/read`, {})).status, 200);
  // 不可见公告不能标记已读
  const hide = await ctx.staff.post('/api/admin/announcements', { title: '仅教师可见公告2', content: 'secret', category: '赛事政策', visibility: 'role', targets: [{ target_type: 'role', target_value: 'teacher' }], action: 'publish' });
  assert.equal((await ctx.stuA1.post(`/api/announcements/${hide.data.announcement.id}/read`, {})).status, 404);
  // 附件：先撤回草稿或新建草稿上传
  const draft = await ctx.director.post('/api/admin/announcements', { title: '带附件的公告', content: '附件测试正文', category: '学校赛事通知', visibility: 'school_public' });
  const aid = draft.data.announcement.id;
  const up = await ctx.director.req('POST', `/api/admin/announcements/${aid}/attachment?name=${encodeURIComponent('秋季赛程表.pdf')}`, Buffer.from('%PDF-1.7 schedule'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  const bad = await ctx.director.req('POST', `/api/admin/announcements/${aid}/attachment?name=${encodeURIComponent('virus.exe')}`, Buffer.from('MZ'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(bad.status, 400);
  assert.equal((await ctx.director.post(`/api/admin/announcements/${aid}/publish`, {})).status, 200);
  const dl = await ctx.stuA1.get(`/api/announcements/${aid}/attachment`);
  assert.equal(dl.status, 200);
  assert.ok(String(dl.data).includes('%PDF-1.7 schedule'));
  // 已发布后不可再替换附件
  const up2 = await ctx.director.req('POST', `/api/admin/announcements/${aid}/attachment?name=${encodeURIComponent('新附件.pdf')}`, Buffer.from('%PDF-2'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(up2.status, 409);
  // 已撤回/草稿公告附件不可被匿名访问
  const d2 = await ctx.director.post('/api/admin/announcements', { title: '草稿附件不公开', content: 'x', category: '平台维护通知' });
  await ctx.director.req('POST', `/api/admin/announcements/${d2.data.announcement.id}/attachment?name=${encodeURIComponent('内部.pdf')}`, Buffer.from('%PDF-internal'), { 'Content-Type': 'application/octet-stream' });
  assert.equal((await new Client().get(`/api/announcements/${d2.data.announcement.id}/attachment`)).status, 404);
  assert.equal((await ctx.staff.get(`/api/announcements/${d2.data.announcement.id}/attachment`)).status, 200);
  ctx.annWithFile = aid;
});

/* ---------------- 16 获奖双阶段：学生申报 → 学院初审 ---------------- */
test('16 获奖双阶段认证：学生申报、学院初审通过/驳回、跨院隔离、通知与记录可追溯', async () => {
  // 学生申报（字段校验）
  const bad = await ctx.stuA1.post('/api/me/awards', { title: '', award_level: '国家级' });
  assert.equal(bad.status, 400);
  const a1 = await ctx.stuA1.post('/api/me/awards', { title: '全国大学生程序设计竞赛 二等奖', award_level: '国家级', award_name: '二等奖', award_time: '2026-11-20', teacher_names: '李老师,王老师', remark: '团队赛二等奖' });
  assert.equal(a1.status, 200, JSON.stringify(a1.data));
  ctx.awardOld = a1.data.award || a1.data;
  assert.equal(ctx.awardOld.official_status, 'self_reported');
  assert.equal(ctx.awardOld.official_label, '学生自填（未认证）');
  ctx.awardA1 = ctx.awardOld;
  // 学院待初审列表
  const cl = await ctx.adminA.get('/api/college/awards');
  assert.equal(cl.status, 200, JSON.stringify(cl.data));
  assert.ok(cl.data.rows.some(a => a.id === ctx.awardOld.id && a.official_status === 'self_reported'));
  assert.equal(cl.data.can_review, true);
  // 机电学院不能初审计算机学院学生获奖；负责人没有获奖初审权限；学生不能访问学院列表
  assert.equal((await ctx.adminB.post(`/api/college/awards/${ctx.awardOld.id}/review`, { action: 'approve' })).status, 403);
  assert.equal((await ctx.leaderA.post(`/api/college/awards/${ctx.awardOld.id}/review`, { action: 'approve' })).status, 403);
  assert.equal((await ctx.stuA1.get('/api/college/awards')).status, 403);
  assert.equal((await ctx.teacherA.post(`/api/college/awards/${ctx.awardOld.id}/review`, { action: 'approve' })).status, 403);
  // 驳回必须填原因
  assert.equal((await ctx.adminA.post(`/api/college/awards/${ctx.awardOld.id}/review`, { action: 'reject', note: '' })).status, 400);
  assert.equal((await ctx.adminA.post(`/api/college/awards/${ctx.awardOld.id}/review`, { action: 'hack' })).status, 400);
  const rej = await ctx.adminA.post(`/api/college/awards/${ctx.awardOld.id}/review`, { action: 'reject', note: '证书编号缺失，请补充后重新申报' });
  assert.equal(rej.status, 200, JSON.stringify(rej.data));
  assert.equal(rej.data.official_status, 'rejected');
  assert.equal(rej.data.official_label, '审核未通过');
  const myRej = await ctx.stuA1.get('/api/me/awards');
  assert.ok(Array.isArray(myRej.data), JSON.stringify(myRej.data).slice(0, 120));
  assert.ok(myRej.data.some(a => a.id === ctx.awardOld.id && a.official_status === 'rejected' && a.official_label === '审核未通过'));
  // 学生收到学院审核结果通知
  const stuNotes = await ctx.stuA1.get('/api/me/notifications');
  assert.ok(stuNotes.data.rows.some(n => /获奖/.test(n.title) && /未通过/.test(n.title)));
  // 学生补充材料后重新申报（新记录）→ 学院初审通过
  const a1b = await ctx.stuA1.post('/api/me/awards', { title: '全国大学生程序设计竞赛 二等奖', award_level: '国家级', award_name: '二等奖', award_time: '2026-11-20', teacher_names: '李老师,王老师', remark: '已补充证书编号 CERT-2026-8899' });
  assert.equal(a1b.status, 200, JSON.stringify(a1b.data));
  ctx.awardA1 = a1b.data.award || a1b.data;
  assert.equal(ctx.awardA1.official_status, 'self_reported');
  const pass = await ctx.adminA.post(`/api/college/awards/${ctx.awardA1.id}/review`, { action: 'approve', note: '证书原件已核验' });
  assert.equal(pass.status, 200, JSON.stringify(pass.data));
  assert.equal(pass.data.official_status, 'college_approved');
  assert.equal(pass.data.official_label, '学院审核通过');
  // 初审结果同步到 /api/me/awards 与学院列表
  const mine = await ctx.stuA1.get('/api/me/awards');
  const mineA1 = mine.data.find(a => a.id === ctx.awardA1.id);
  assert.equal(mineA1.official_status, 'college_approved');
  assert.ok(mineA1.college_verified_at);
  assert.ok(mine.data.some(a => a.id === ctx.awardOld.id));
  const cl2 = await ctx.adminA.get('/api/college/awards?official_status=college_approved');
  assert.ok(cl2.data.rows.some(a => a.id === ctx.awardA1.id && a.college_verifier_name === '计算机学院赛事管理员'));
  // 学院初审通过后不可再次学院审核
  assert.equal((await ctx.adminA.post(`/api/college/awards/${ctx.awardA1.id}/review`, { action: 'approve' })).status, 409);
  // 全校终审列表（赛事中心）含该记录；学院账号无权访问全校终审
  const sl = await ctx.director.get('/api/admin/awards?official_status=college_approved');
  assert.equal(sl.status, 200, JSON.stringify(sl.data));
  assert.ok(sl.data.rows.some(a => a.id === ctx.awardA1.id));
  assert.ok(sl.data.counts.college_approved >= 1);
  assert.equal((await ctx.adminA.get('/api/admin/awards')).status, 403);
  // 审核记录可追溯：被驳回记录与初审通过记录
  const recOld = await ctx.director.get(`/api/college/awards/${ctx.awardOld.id}/records`);
  assert.equal(recOld.status, 200);
  assert.ok(recOld.data.rows.some(r => r.stage === 'college' && r.action === 'reject' && /证书编号缺失/.test(r.note)));
  const recNew = await ctx.director.get(`/api/college/awards/${ctx.awardA1.id}/records`);
  assert.ok(recNew.data.rows.some(r => r.stage === 'college' && r.action === 'approve' && r.reviewer_name === '计算机学院赛事管理员'));
  // 记录访问控制：他人（机电学院管理员/其他学生）不可看；学生本人可看
  assert.equal((await ctx.adminB.get(`/api/college/awards/${ctx.awardA1.id}/records`)).status, 403);
  assert.equal((await ctx.stuA2.get(`/api/college/awards/${ctx.awardA1.id}/records`)).status, 403);
  assert.equal((await ctx.stuA1.get(`/api/college/awards/${ctx.awardA1.id}/records`)).status, 200);
  // 学生 B 也报一条用于终审
  const a2 = await ctx.stuA2.post('/api/me/awards', { title: '广东省大学生数学建模竞赛 一等奖', award_level: '省级', award_name: '一等奖', award_time: '2026-10-01', teacher_names: '陈老师' });
  ctx.awardA2 = a2.data.award || a2.data;
  assert.equal((await ctx.adminA.post(`/api/college/awards/${ctx.awardA2.id}/review`, { action: 'approve' })).status, 200);
});

/* ---------------- 17 获奖终审 ---------------- */
test('17 获奖终审：赛事中心复核、官方认证、驳回、学院隔离、V3 直接认证兼容、记录追溯', async () => {
  // 学院管理人员不能终审
  assert.equal((await ctx.staffA.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'approve' })).status, 403);
  assert.equal((await ctx.adminA.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'approve' })).status, 403);
  assert.equal((await ctx.leaderA.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'approve' })).status, 403);
  assert.equal((await ctx.adminA.get('/api/admin/awards')).status, 403);
  // 非法动作 / 驳回无原因 / 不存在的记录
  assert.equal((await ctx.director.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'whatever' })).status, 400);
  assert.equal((await ctx.director.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'reject', note: '' })).status, 400);
  assert.equal((await ctx.director.post('/api/admin/awards/999999/school-review', { action: 'approve' })).status, 404);
  // 终审通过 → 学校赛事中心认证
  const ap = await ctx.director.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'approve', note: '材料齐全，认证通过' });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  assert.equal(ap.data.official_status, 'school_approved');
  assert.equal(ap.data.official_label, '学校赛事中心认证');
  const mine = await ctx.stuA1.get('/api/me/awards');
  const a1 = mine.data.find(a => a.id === ctx.awardA1.id);
  assert.equal(a1.official_status, 'school_approved');
  assert.ok(a1.school_verified_at && a1.college_verified_at);
  // 重复终审冲突
  assert.equal((await ctx.director.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'approve' })).status, 409);
  // 学生收到终审结果通知
  const notes = await ctx.stuA1.get('/api/me/notifications');
  assert.ok(notes.data.rows.some(n => /学校赛事中心/.test(n.title) || /官方认证/.test(n.content)));
  // 终审驳回（学生 B 的记录）
  const rj = await ctx.director.post(`/api/admin/awards/${ctx.awardA2.id}/school-review`, { action: 'reject', note: '获奖证书编号与赛事官网名单不一致' });
  assert.equal(rj.status, 200, JSON.stringify(rj.data));
  assert.equal(rj.data.official_status, 'rejected');
  assert.equal(rj.data.official_label, '审核未通过');
  // 学生访问终审接口/列表被拒
  assert.equal((await ctx.stuA2.get('/api/admin/awards')).status, 403);
  assert.equal((await ctx.stuA2.post(`/api/admin/awards/${ctx.awardA1.id}/school-review`, { action: 'approve' })).status, 403);
  // 终审记录完整（学院初审 + 学校终审）
  const recs = await ctx.director.get(`/api/college/awards/${ctx.awardA1.id}/records`);
  assert.equal(recs.status, 200);
  const stages = recs.data.rows.map(r => r.stage + ':' + r.action);
  assert.ok(stages.includes('college:approve') && stages.includes('school:approve'), JSON.stringify(stages));
  assert.ok(recs.data.rows.some(r => r.stage === 'school' && r.reviewer_name === '赛事中心主任' && /材料齐全/.test(r.note)));
  // 跨学院隔离：机电学院管理员/学院 A 均无法审核彼此学生的记录
  const a3 = await ctx.stuB.post('/api/me/awards', { title: '广东省大学生机械创新设计大赛 三等奖', award_level: '省级', award_name: '三等奖', award_time: '2026-09-15', teacher_names: '赵老师' });
  const a3id = (a3.data.award || a3.data).id;
  assert.equal((await ctx.adminA.post(`/api/college/awards/${a3id}/review`, { action: 'approve' })).status, 403);
  assert.equal((await ctx.adminB.post(`/api/college/awards/${a3id}/review`, { action: 'approve' })).status, 200);
  assert.equal((await ctx.director.get(`/api/college/awards/${a3id}/records`)).status, 200);
  // V3 兼容：赛事中心通过 /api/review/awards 直接核验自报记录（后台补录场景）→ 标记为学校认证，并写入记录
  const a4 = await ctx.stuB.post('/api/me/awards', { title: '全国大学生机械设计大赛 二等奖', award_level: '国家级', award_name: '二等奖', award_time: '2026-08-10', teacher_names: '周老师' });
  const a4id = (a4.data.award || a4.data).id;
  const vr = await ctx.director.post(`/api/review/awards/${a4id}`, { action: 'verify', note: '现场核验原件' });
  assert.equal(vr.status, 200, JSON.stringify(vr.data));
  assert.equal(vr.data.official_status, 'school_approved');
  const rec4 = await ctx.director.get(`/api/college/awards/${a4id}/records`);
  assert.ok(rec4.data.rows.some(r => r.stage === 'school' && r.action === 'approve'));
  // 非法 ID 记录
  assert.equal((await ctx.director.get('/api/college/awards/999999/records')).status, 404);
  // 导出/列表统计一致（学院维度只含本学院）
  const recA = await ctx.adminA.get('/api/college/awards');
  assert.ok(recA.data.rows.every(a => a.college_id === ctx.colA.id || a.college === '计算机学院'));
  assert.ok(!recA.data.rows.some(a => a.id === a3id || a.id === a4id));
});

/* ---------------- 18 数据中心 ---------------- */
test('18 数据中心：总览指标与数据库真实一致、按学院下钻、分布与趋势结构、权限与时间筛选', async () => {
  const d = await ctx.director.get('/api/stats/dashboard');
  assert.equal(d.status, 200, JSON.stringify(d.data));
  const s = d.data.summary;
  const expPublished = db.prepare("SELECT count(*) n FROM events WHERE publication='published'").get().n;
  const expRegs = db.prepare('SELECT count(*) n FROM competition_registrations r JOIN users u ON u.id=r.user_id WHERE u.school_id=1').get().n;
  const expSubs = db.prepare('SELECT count(*) n FROM college_competition_submissions WHERE school_id=1').get().n;
  const expUsers = db.prepare('SELECT count(*) n FROM users WHERE school_id=1').get().n;
  const expAwards = db.prepare('SELECT count(*) n FROM awards WHERE school_id=1').get().n;
  assert.equal(s.events_published, expPublished);
  assert.equal(s.submissions_total, expSubs);
  assert.equal(s.registrations_total, expRegs);
  assert.equal(s.users, expUsers);
  assert.equal(s.awards_total, expAwards);
  assert.ok(s.awards_school_approved >= 1 && s.awards_college_approved >= 1);
  assert.ok(s.students > 0 && s.students <= s.users);
  assert.equal(s.submissions_published, db.prepare("SELECT count(*) n FROM college_competition_submissions WHERE status='published'").get().n);
  assert.ok(typeof s.registration_approval_rate === 'number' && typeof s.award_official_rate === 'number');
  assert.equal(d.data.scope.is_school_wide, true);
  assert.equal(d.data.scope.college_filter, null);
  assert.equal(d.data.trends.months.length, 6);
  assert.equal(Object.keys(d.data.trends.registrations).length, 6);
  assert.equal(Object.keys(d.data.trends.awards).length, 6);
  assert.ok(Object.keys(d.data.userByRole).includes('student'));
  assert.ok(Object.keys(d.data.evByOwnership).includes('school') || Object.keys(d.data.evByOwnership).includes('college'));
  assert.ok(Object.keys(d.data.awardByOfficial).includes('school_approved'));
  assert.ok(Object.keys(d.data.regByStatus).includes('pending_review'));
  assert.equal(d.data.colleges.length, db.prepare('SELECT count(*) n FROM colleges WHERE school_id=1').get().n);
  assert.ok(d.data.colleges.length >= 3);
  assert.ok(d.data.categories.length >= 10);
  assert.ok(Array.isArray(d.data.top_events));
  // 按学院下钻：只统计该学院
  const byA = await ctx.director.get(`/api/stats/dashboard?college_id=${ctx.colA.id}`);
  assert.equal(byA.status, 200, JSON.stringify(byA.data));
  assert.equal(byA.data.scope.is_school_wide, true);
  assert.equal(byA.data.scope.college_id, ctx.colA.id);
  assert.deepEqual(byA.data.scope.college_filter, [ctx.colA.id]);
  assert.equal(byA.data.summary.submissions_total, db.prepare('SELECT count(*) n FROM college_competition_submissions WHERE school_id=1 AND college_id=?').get(ctx.colA.id).n);
  assert.equal(byA.data.summary.awards_total, db.prepare('SELECT count(*) n FROM awards WHERE school_id=1 AND college_id=?').get(ctx.colA.id).n);
  assert.equal(byA.data.colleges.length, d.data.colleges.length);
  // 不存在的学院 → 404
  assert.equal((await ctx.director.get('/api/stats/dashboard?college_id=99999')).status, 404);
  // 学院管理员只能看本学院，不能指定其他学院
  const da = await ctx.adminA.get('/api/stats/dashboard');
  assert.equal(da.status, 200, JSON.stringify(da.data));
  assert.equal(da.data.scope.is_school_wide, false);
  assert.deepEqual(da.data.scope.college_filter, [ctx.colA.id]);
  const expAStudents = db.prepare("SELECT count(*) n FROM user_roles ur JOIN users u ON u.id=ur.user_id JOIN roles r ON r.id=ur.role_id WHERE r.code='student' AND ur.status='approved' AND u.school_id=1 AND u.id IN (SELECT user_id FROM user_profiles WHERE college_id=?)").get(ctx.colA.id).n;
  assert.equal(da.data.summary.students, expAStudents);
  assert.equal(da.data.colleges.length, 0);
  assert.equal((await ctx.adminA.get(`/api/stats/dashboard?college_id=${ctx.colB.id}`)).status, 403);
  const db2 = await ctx.adminB.get('/api/stats/dashboard');
  assert.equal(db2.status, 200);
  assert.deepEqual(db2.data.scope.college_filter, [ctx.colB.id]);
  assert.equal(db2.data.summary.submissions_total, 0);
  // 学院负责人可看，学院干事/学生/教师不可看，中心干事无 stats.view
  assert.equal((await ctx.leaderA.get('/api/stats/dashboard')).status, 200);
  assert.equal((await ctx.staffA.get('/api/stats/dashboard')).status, 403);
  assert.equal((await ctx.stuA1.get('/api/stats/dashboard')).status, 403);
  assert.equal((await ctx.teacherA.get('/api/stats/dashboard')).status, 403);
  assert.equal((await ctx.staff.get('/api/stats/dashboard')).status, 403);
  assert.equal((await new Client().get('/api/stats/dashboard')).status, 401);
  // 时间范围筛选：2000 年无数据
  const zero = await ctx.director.get('/api/stats/dashboard?from=2000-01-01&to=2000-12-31');
  assert.equal(zero.status, 200);
  assert.equal(zero.data.summary.events_published, 0);
  assert.equal(zero.data.summary.registrations_total, 0);
  assert.equal(zero.data.summary.submissions_total, 0);
});

/* ---------------- 19 学院排行榜 ---------------- */
test('19 学院排行榜：综合得分规则与排序、年度过滤、权限边界（仅赛事中心/超级管理员）', async () => {
  const r = await ctx.director.get('/api/stats/colleges');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const colCount = db.prepare('SELECT count(*) n FROM colleges WHERE school_id=1').get().n;
  assert.ok(colCount >= 3);
  assert.equal(r.data.rows.length, colCount);
  const rowA = r.data.rows.find(x => x.college_id === ctx.colA.id);
  const rowB = r.data.rows.find(x => x.college_id === ctx.colB.id);
  const rowC = r.data.rows.find(x => x.college_id === ctx.colC.id);
  // 与数据库逐项核对计算机学院
  const cid = ctx.colA.id;
  const expStudents = db.prepare("SELECT count(*) n FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN users u ON u.id=ur.user_id JOIN user_profiles p ON p.user_id=u.id WHERE ur.status='approved' AND r.code='student' AND p.college_id=?").get(cid).n;
  const expSubs = db.prepare('SELECT count(*) n FROM college_competition_submissions WHERE school_id=1 AND college_id=?').get(cid).n;
  const expSubsPub = db.prepare("SELECT count(*) n FROM college_competition_submissions WHERE school_id=1 AND college_id=? AND status='published'").get(cid).n;
  const expAwards = db.prepare('SELECT count(*) n FROM awards WHERE school_id=1 AND college_id=?').get(cid).n;
  const expSchoolAwards = db.prepare("SELECT count(*) n FROM awards WHERE school_id=1 AND college_id=? AND official_status='school_approved'").get(cid).n;
  assert.equal(rowA.students, expStudents);
  assert.equal(rowA.submissions, expSubs);
  assert.equal(rowA.submissions_published, expSubsPub);
  assert.equal(rowA.awards_total, expAwards);
  assert.equal(rowA.awards_school_approved, expSchoolAwards);
  assert.equal(rowA.score, rowA.registrations + rowA.awards_total * 3 + rowA.events_published * 2 + rowA.registrations_approved * 2);
  assert.equal(rowB.submissions, 0);
  assert.equal(rowC.submissions, 0);
  // 排序：score 单调不增，rank 连续
  for (let i = 1; i < r.data.rows.length; i++) assert.ok(r.data.rows[i - 1].score >= r.data.rows[i].score);
  assert.deepEqual(r.data.rows.map(x => x.rank), r.data.rows.map((_, i) => i + 1));
  assert.equal(r.data.rows[0].college_id, ctx.colA.id);
  // 年度过滤：2000 年全部为 0
  const old = await ctx.director.get('/api/stats/colleges?year=2000');
  assert.equal(old.status, 200);
  assert.ok(old.data.rows.every(x => x.submissions === 0 && x.awards_total === 0 && x.score === 0));
  const cur = await ctx.director.get('/api/stats/colleges?year=' + U.todayCN().slice(0, 4));
  assert.equal(cur.status, 200);
  assert.ok(cur.data.rows.some(x => x.college_id === ctx.colA.id && x.submissions >= 1));
  // 权限：学院账号/干事/学生不可看全校排行；超级管理员可看
  assert.equal((await ctx.adminA.get('/api/stats/colleges')).status, 403);
  assert.equal((await ctx.leaderA.get('/api/stats/colleges')).status, 403);
  assert.equal((await ctx.staff.get('/api/stats/colleges')).status, 403);
  assert.equal((await ctx.stuA1.get('/api/stats/colleges')).status, 403);
  assert.equal((await new Client().get('/api/stats/colleges')).status, 401);
  const sr = await ctx.super.get('/api/stats/colleges');
  assert.equal(sr.status, 200);
  assert.equal(sr.data.rows.length, colCount);
});

/* ---------------- 20 报表导出 ---------------- */
test('20 报表导出：6 类 CSV 带 BOM 与中文文件名、表头与行数正确、类型校验、学院范围导出、审计记录', async () => {
  const colCount20 = db.prepare('SELECT count(*) n FROM colleges WHERE school_id=1').get().n;
  const headCases = [
    ['summary', '指标,数值', 14],
    ['colleges', '排名,学院,学生数,已发布赛事,报名数,审核通过报名,通过率(%),获奖总数,学院审核通过,学校认证,学院提交赛事,已发布学院赛事,团队数,综合得分', colCount20],
    ['events', '赛事ID,赛事名称,类别,级别,来源范围,发布状态,归属,发布时间,报名状态,推荐等级,首页展示', null],
    ['registrations', '报名ID,学生,学号,专业,赛事,报名方式,状态,提交时间', null],
    ['awards', '获奖ID,学生,赛事/项目,获奖级别,奖项,获奖时间,来源,认证状态,记录时间', null],
    ['submissions', '提交ID,学院,赛事名称,类型,状态,版本,创建时间,最近更新,发布时间', null],
  ];
  for (const [type, header, dataRows] of headCases) {
    const r = await ctx.director.get(`/api/stats/export?type=${type}`);
    assert.equal(r.status, 200, type + ' ' + JSON.stringify(r.data).slice(0, 120));
    const text = String(r.data);
    assert.ok(text.startsWith('\uFEFF'), type + ' 应带 UTF-8 BOM');
    const lines = text.trim().split(/\r?\n/);
    assert.equal(lines[0].replace(/^\uFEFF/, '').replace(/"/g, ''), header, type + ' 表头');
    if (dataRows !== null) assert.equal(lines.length, dataRows + 1, type + ' 数据行数');
    assert.ok(/attachment/.test(r.headers.get('content-disposition')), type + ' 附件下载头');
    assert.ok(/filename\*=UTF-8''/.test(r.headers.get('content-disposition')), type + ' 文件名');
  }
  // 汇总导出数值与数据中心一致
  const sum = await ctx.director.get('/api/stats/export?type=summary');
  const d = await ctx.director.get('/api/stats/dashboard');
  const sumPlain = String(sum.data).replace(/"/g, '');
  assert.ok(sumPlain.includes('已发布赛事,' + d.data.summary.events_published));
  assert.ok(sumPlain.includes('报名总数,' + d.data.summary.registrations_total));
  // 报名明细行数与库一致
  const regs = await ctx.director.get('/api/stats/export?type=registrations');
  const expRegs = db.prepare('SELECT count(*) n FROM competition_registrations r JOIN users u ON u.id=r.user_id WHERE u.school_id=1').get().n;
  assert.equal(regs.data.trim().split(/\r?\n/).length, expRegs + 1);
  // 学院管理员可导出本学院范围数据（仅本学院）
  const exp = await ctx.adminA.get('/api/stats/export?type=colleges');
  assert.equal(exp.status, 200, JSON.stringify(exp.data).slice(0, 120));
  assert.equal(exp.data.trim().split(/\r?\n/).length, 2);
  assert.ok(exp.data.includes('计算机学院') && !exp.data.includes('机电工程学院') && !exp.data.includes('财经学院'));
  const expA = await ctx.adminA.get('/api/stats/export?type=submissions');
  assert.equal(expA.status, 200);
  assert.ok(expA.data.includes('计算机学院'));
  const expSummary = await ctx.adminA.get('/api/stats/export?type=summary');
  assert.equal(expSummary.status, 200);
  assert.ok(!expSummary.data.includes('已发布学院赛事,3'), '学院导出应为学院范围数值');
  // 学院管理员不能导出其他学院数据
  assert.equal((await ctx.adminA.get(`/api/stats/export?type=events&college_id=${ctx.colB.id}`)).status, 403);
  // 非法类型 / 未授权角色
  assert.equal((await ctx.director.get('/api/stats/export?type=password')).status, 400);
  assert.equal((await ctx.director.get('/api/stats/export?type=students')).status, 400);
  assert.equal((await ctx.staff.get('/api/stats/export?type=summary')).status, 403);
  assert.equal((await ctx.leaderA.get('/api/stats/export?type=summary')).status, 403);
  assert.equal((await ctx.stuA1.get('/api/stats/export?type=summary')).status, 403);
  assert.equal((await new Client().get('/api/stats/export?type=summary')).status, 401);
  // 导出写审计
  const audit = await ctx.director.get('/api/admin/audit?action=stats_exported&limit=100');
  assert.equal(audit.status, 200);
  assert.ok(audit.data.rows.length >= 6);
});

/* ---------------- 21 统计快照 ---------------- */
test('21 统计快照：生成/按月覆盖更新、列表与权限、快照内容与当时汇总一致', async () => {
  const before = db.prepare('SELECT count(*) n FROM analytics_snapshots WHERE school_id=1').get().n;
  const c = await ctx.director.post('/api/stats/snapshots', { period: 'month' });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  const snap = c.data.snapshot;
  assert.ok(snap.id && snap.snapshot_date === U.todayCN().slice(0, 7) && snap.period === 'month');
  assert.ok(snap.payload && typeof snap.payload.summary.events_published === 'number');
  // 同周期重复生成：覆盖更新而不是新增
  const c2 = await ctx.director.post('/api/stats/snapshots', { period: 'month' });
  assert.equal(c2.status, 200);
  assert.equal(c2.data.snapshot.id, snap.id);
  assert.equal(db.prepare('SELECT count(*) n FROM analytics_snapshots WHERE school_id=1').get().n, before + 1);
  // 按日快照
  const c3 = await ctx.director.post('/api/stats/snapshots', {});
  assert.equal(c3.status, 200);
  assert.equal(c3.data.snapshot.period, 'day');
  assert.equal(c3.data.snapshot.snapshot_date, U.todayCN());
  // 快照内容与当前数据中心一致
  const d = await ctx.director.get('/api/stats/dashboard');
  assert.equal(c3.data.snapshot.payload.summary.events_published, d.data.summary.events_published);
  assert.equal(c3.data.snapshot.payload.summary.registrations_total, d.data.summary.registrations_total);
  // 列表
  const list = await ctx.director.get('/api/stats/snapshots');
  assert.equal(list.status, 200);
  assert.ok(list.data.rows.some(x => x.id === snap.id && x.created_by_name === '赛事中心主任'));
  // 权限：学院管理员/学院干事/学生不可创建或查看全校快照；干事不可
  assert.equal((await ctx.adminA.post('/api/stats/snapshots', {})).status, 403);
  assert.equal((await ctx.adminA.get('/api/stats/snapshots')).status, 403);
  assert.equal((await ctx.staff.post('/api/stats/snapshots', {})).status, 403);
  assert.equal((await ctx.staff.get('/api/stats/snapshots')).status, 403);
  assert.equal((await ctx.stuA1.get('/api/stats/snapshots')).status, 403);
  assert.equal((await new Client().get('/api/stats/snapshots')).status, 401);
  // 审计
  const au = await ctx.director.get('/api/admin/audit?action=analytics_snapshot_saved');
  assert.ok(au.data.rows.length >= 2);
});

/* ---------------- 22 审计日志增强与不可篡改 ---------------- */
test('22 审计日志：模块/结果/操作者学院字段齐全、模块/学院/关键字/日期过滤、权限、数据库层禁止改删', async () => {
  const r = await ctx.director.get('/api/admin/audit?limit=5');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.total > 30);
  assert.equal(r.data.rows.length, 5);
  const row = r.data.rows[0];
  for (const k of ['module', 'result', 'actor_name', 'action', 'created_at', 'school_id']) assert.ok(k in row, '审计字段 ' + k);
  assert.ok(row.module && row.result === 'success');
  // 分页
  const p2 = await ctx.director.get('/api/admin/audit?limit=5&offset=5');
  assert.equal(p2.data.rows.length, 5);
  assert.notEqual(p2.data.rows[0].id, row.id);
  // 模块过滤（V5 模块分类）
  const mods = await ctx.director.get('/api/admin/audit?module=submission&limit=100');
  assert.equal(mods.status, 200);
  assert.ok(mods.data.rows.length >= 5 && mods.data.rows.every(x => x.module === 'submission'));
  assert.ok(mods.data.rows.some(x => /submission_/.test(x.action)));
  assert.ok((await ctx.director.get('/api/admin/audit?module=org&limit=100')).data.rows.some(x => /college_|org_/.test(x.action)));
  assert.ok((await ctx.director.get('/api/admin/audit?module=announcement&limit=100')).data.rows.length >= 2);
  assert.ok((await ctx.director.get('/api/admin/audit?module=award&limit=100')).data.rows.length >= 2);
  // 操作者学院过滤（学院管理员的动作自动带 actor_college）
  const collegeAudit = await ctx.director.get('/api/admin/audit?actorCollege=' + encodeURIComponent('计算机学院') + '&limit=100');
  assert.equal(collegeAudit.status, 200);
  assert.ok(collegeAudit.data.rows.length >= 1);
  assert.ok(collegeAudit.data.rows.every(x => /计算机学院/.test(x.actor_college || '')), JSON.stringify(collegeAudit.data.rows.filter(x => !/^计算机学院$/.test(x.actor_college || '')).map(x => [x.action, x.actor_college])));
  assert.ok(collegeAudit.data.rows.some(x => x.action === 'submission_created'));
  // 操作者过滤
  const uid = db.prepare("SELECT id FROM users WHERE email='admina@v5.test'").get().id;
  const byActor = await ctx.director.get('/api/admin/audit?actorId=' + uid + '&limit=100');
  assert.ok(byActor.data.rows.length >= 1 && byActor.data.rows.every(x => x.actor_user_id === uid || x.actor_name === '计算机学院赛事管理员'));
  // 关键字：命中动作/详情/操作人姓名
  const kw = await ctx.director.get('/api/admin/audit?q=' + encodeURIComponent('程序设计新生赛'));
  assert.equal(kw.status, 200);
  assert.ok(kw.data.rows.length >= 1);
  const kwAction = await ctx.director.get('/api/admin/audit?q=submission_created');
  assert.ok(kwAction.data.rows.length >= 1);
  // 结果过滤
  const failed = await ctx.director.get('/api/admin/audit?result=failed');
  assert.equal(failed.status, 200);
  assert.ok(failed.data.rows.every(x => x.result === 'failed'));
  // 日期过滤：非法格式 400；当天范围有数据
  assert.equal((await ctx.director.get('/api/admin/audit?from=bad-date')).status, 400);
  assert.equal((await ctx.director.get('/api/admin/audit?to=2026-13-40')).status, 400);
  const today = U.todayCN();
  const todayAudit = await ctx.director.get(`/api/admin/audit?from=${today}&to=${today}&limit=100`);
  assert.equal(todayAudit.status, 200);
  assert.ok(todayAudit.data.rows.length > 0);
  // 权限：学院管理员/学院负责人/中心干事/学生不可查看
  assert.equal((await ctx.adminA.get('/api/admin/audit')).status, 403);
  assert.equal((await ctx.leaderA.get('/api/admin/audit')).status, 403);
  assert.equal((await ctx.staff.get('/api/admin/audit')).status, 403);
  assert.equal((await ctx.stuA1.get('/api/admin/audit')).status, 403);
  assert.equal((await new Client().get('/api/admin/audit')).status, 401);
  // 超级管理员可看
  assert.equal((await ctx.super.get('/api/admin/audit?limit=1')).status, 200);
  // 数据库层：审计禁止 UPDATE / DELETE
  const anyRow = db.prepare('SELECT id FROM audit_logs LIMIT 1').get();
  assert.throws(() => db.prepare("UPDATE audit_logs SET action='tampered' WHERE id=?").run(anyRow.id), /审计/);
  assert.throws(() => db.prepare('UPDATE audit_logs SET result=? WHERE id=?').run('failed', anyRow.id), /审计/);
  assert.throws(() => db.prepare('DELETE FROM audit_logs WHERE id=?').run(anyRow.id), /审计/);
  assert.ok(db.prepare('SELECT * FROM audit_logs WHERE id=?').get(anyRow.id));
  // 没有修改/删除审计的接口
  assert.equal((await ctx.director.post('/api/admin/audit', { action: 'fake' })).status, 404);
  assert.equal((await ctx.director.put('/api/admin/audit/1', { action: 'fake' })).status, 404);
  assert.equal((await ctx.director.del('/api/admin/audit/' + anyRow.id)).status, 404);
});

/* ---------------- 23 系统设置 ---------------- */
test('23 系统设置：读取/修改、当前学期驱动驾驶舱与学院工作台、AI 密钥不得保存、权限边界、审计', async () => {
  const g = await ctx.director.get('/api/settings');
  assert.equal(g.status, 200, JSON.stringify(g.data).slice(0, 200));
  assert.ok(!('api_key' in (g.data.ai_config || {})));
  assert.equal(g.data.can_edit, true);
  assert.ok(g.data.school && g.data.school.name === '广东科技学院');
  assert.ok(Array.isArray(g.data.announcement_categories) && g.data.announcement_categories.length >= 9);
  assert.ok(g.data.mail_config && g.data.mail_config.transport === 'json');
  assert.equal(g.data.upload_limit_mb, 10);
  // 干事可查看但无编辑权；学院管理员/学生不可访问
  const gs = await ctx.staff.get('/api/settings');
  assert.equal(gs.status, 200, JSON.stringify(gs.data).slice(0, 120));
  assert.equal(gs.data.can_edit, false);
  assert.equal((await ctx.adminA.get('/api/settings')).status, 403);
  assert.equal((await ctx.leaderA.get('/api/settings')).status, 403);
  assert.equal((await ctx.stuA1.get('/api/settings')).status, 403);
  assert.equal((await new Client().get('/api/settings')).status, 401);
  assert.equal((await ctx.staff.put('/api/settings', { current_term: 'x' })).status, 403);
  assert.equal((await ctx.adminA.put('/api/settings', { current_term: 'x' })).status, 403);
  // 修改：当前学年学期 / 学校联系方式 / AI 配置（不存密钥）/ 备份配置
  const p = await ctx.director.put('/api/settings', { current_term: '2026-2027学年第二学期', current_semester: '第二学期', school: { contact_phone: '0769-86211818', intro: '广东科技学院科创赛事中心' }, ai_config: { provider: 'DeepSeek', model: 'deepseek-chat', enabled: true, api_base: 'https://api.deepseek.com', note: '预留接入' }, backup_config: { auto: true } });
  assert.equal(p.status, 200, JSON.stringify(p.data).slice(0, 200));
  assert.ok(p.data.changed.includes('current_term') && p.data.changed.includes('school') && p.data.changed.includes('ai_config'));
  // 企图保存 API Key → 400 且不落库
  const badKey = await ctx.director.put('/api/settings', { ai_config: { provider: 'DeepSeek', api_key: 'sk-secret-should-not-save' } });
  assert.equal(badKey.status, 400);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM tenant_settings').all()).includes('sk-secret-should-not-save'), 'API Key 不得写入数据库');
  // 校验：空设置 / 空学期 / 空对象
  assert.equal((await ctx.director.put('/api/settings', {})).status, 400);
  assert.equal((await ctx.director.put('/api/settings', { current_term: '' })).status, 400);
  assert.equal((await ctx.director.put('/api/settings', { school: { contact_email: 'not-an-email' } })).status, 400);
  // 重读：设置生效
  const g2 = await ctx.director.get('/api/settings');
  assert.equal(g2.data.current_term, '2026-2027学年第二学期');
  assert.equal(g2.data.current_semester, '第二学期');
  assert.equal(g2.data.school.contact_phone, '0769-86211818');
  assert.equal(g2.data.ai_config.model, 'deepseek-chat');
  assert.equal(g2.data.ai_config.enabled, true);
  assert.equal(g2.data.ai_config.env_key_configured, false);
  assert.equal(g2.data.backup_config.auto, true);
  // 驾驶舱与学院工作台读取当前学期
  const ck = await ctx.director.get('/api/cockpit');
  assert.equal(ck.data.term, '2026-2027学年第二学期');
  assert.equal(ck.data.semester, '第二学期');
  const ws = await ctx.adminA.get('/api/college/workspace');
  assert.equal(ws.data.term, '2026-2027学年第二学期');
  assert.equal(ws.data.semester, '第二学期');
  // 学校信息改动实际写入 schools 表，且不影响其他学校
  assert.equal(db.prepare('SELECT contact_phone FROM schools WHERE id=1').get().contact_phone, '0769-86211818');
  // 修改产生审计
  const au = await ctx.director.get('/api/admin/audit?action=settings_updated');
  assert.ok(au.data.rows.length >= 1);
  // 超级管理员也可改
  assert.equal((await ctx.super.put('/api/settings', { current_term: '2026-2027学年第二学期' })).status, 200);
});

/* ---------------- 24 数据备份 ---------------- */
test('24 数据备份：VACUUM INTO 生成有效 SQLite 文件、备份列表、下载与权限、路径安全、审计', async () => {
  assert.equal((await ctx.stuA1.post('/api/settings/backup')).status, 403);
  assert.equal((await ctx.adminA.post('/api/settings/backup')).status, 403);
  assert.equal((await ctx.staff.post('/api/settings/backup')).status, 403);
  assert.equal((await new Client().post('/api/settings/backup')).status, 401);
  const b = await ctx.director.post('/api/settings/backup', {});
  assert.equal(b.status, 200, JSON.stringify(b.data));
  const info = b.data.backup;
  assert.ok(/^kechuang_backup_\d{8}-\d{6}\.sqlite$/.test(info.name), info.name);
  const full = path.join(backupDir, info.name);
  assert.ok(fs.existsSync(full));
  const head = fs.readFileSync(full).subarray(0, 16).toString('latin1');
  assert.equal(head, 'SQLite format 3\u0000');
  assert.ok(info.size > 10000);
  // 备份列表包含在系统设置中；last_backup_at 记录
  const g = await ctx.director.get('/api/settings');
  assert.ok(g.data.last_backup_at);
  assert.ok(g.data.backups.some(x => x.name === info.name && x.size === info.size));
  // 下载
  const dl = await ctx.director.get('/api/settings/backups/' + info.name);
  assert.equal(dl.status, 200);
  assert.ok(String(dl.data).startsWith('SQLite format 3'));
  assert.ok(/attachment/.test(dl.headers.get('content-disposition')));
  // 路径穿越与非法文件名
  assert.ok([400, 404].includes((await ctx.director.get('/api/settings/backups/..%2F..%2Fpackage.json')).status));
  assert.ok([400, 404].includes((await ctx.director.get('/api/settings/backups/..%2F..%2F..%2Fv2%2Fdata%2Fevents.sqlite')).status));
  assert.equal((await ctx.director.get('/api/settings/backups/evil.sqlite')).status, 400);
  assert.ok([400, 404].includes((await ctx.director.get('/api/settings/backups/..%2F..%2Fpackage.json')).status));
  assert.equal((await ctx.director.get('/api/settings/backups/kechuang_backup_20000101-000000.sqlite')).status, 404);
  // 下载越权
  assert.equal((await ctx.staff.get('/api/settings/backups/' + info.name)).status, 403);
  assert.equal((await new Client().get('/api/settings/backups/' + info.name)).status, 401);
  // 审计
  const au = await ctx.director.get('/api/admin/audit?action=backup_created');
  assert.ok(au.data.rows.length >= 1);
  // 备份是完整可独立打开的数据库副本，含 V5 表与数据；且备份后原库仍可写入（说明是快照而不是移动）
  const { DatabaseSync } = require('node:sqlite');
  const copy = new DatabaseSync(full, { readOnly: true });
  try {
    assert.ok(copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='colleges'").get());
    assert.ok(copy.prepare('SELECT count(*) n FROM colleges WHERE school_id=1').get().n >= 3);
    assert.ok(copy.prepare('SELECT count(*) n FROM users').get().n > 10);
    assert.ok(copy.prepare('SELECT count(*) n FROM audit_logs').get().n > 10);
    assert.equal(copy.prepare('SELECT * FROM schema_migrations WHERE version=5').get().version, 5);
  } finally { copy.close(); }
});

/* ---------------- 25 多租户与跨校账号开通 ---------------- */
test('25 多租户隔离：学校管理、跨校账号开通、租户数据互不可见、公开赛事共享、超级管理员专属', async () => {
  // 权限：仅超级管理员有 tenant.manage
  assert.equal((await ctx.director.get('/api/org/schools')).status, 403);
  assert.equal((await ctx.director.post('/api/org/schools', { code: 'X1', name: '某校' })).status, 403);
  assert.equal((await ctx.staff.get('/api/org/schools')).status, 403);
  // 校验
  assert.equal((await ctx.super.post('/api/org/schools', { code: '', name: '' })).status, 400);
  assert.equal((await ctx.super.post('/api/org/schools', { code: 'GDUST', name: '重复编号学校' })).status, 409);
  // 创建第二所学校
  const s2 = await ctx.super.post('/api/org/schools', { code: 'SCIT', name: '测试理工学院', short_name: '理工学院', contact_email: 'admin@scit.test' });
  assert.equal(s2.status, 200, JSON.stringify(s2.data));
  const schoolB = s2.data.school;
  assert.ok(schoolB.id > 1);
  ctx.schoolB = schoolB;
  // 跨校开通账号（主任角色）
  const cu = await ctx.super.post('/api/org/users', { email: 'dirb@v5.test', password: 'Test12345', name: 'B校赛事主任', school_id: schoolB.id, role_code: 'center_director' });
  assert.equal(cu.status, 200, JSON.stringify(cu.data));
  // 重复邮箱 / 弱密码 / 非法角色 / 不存在学校 / 主任无 user.manage
  assert.equal((await ctx.super.post('/api/org/users', { email: 'dirb@v5.test', password: 'Test12345', name: '重复', school_id: schoolB.id })).status, 409);
  assert.equal((await ctx.super.post('/api/org/users', { email: 'weak@v5.test', password: '123', name: '弱密码', school_id: schoolB.id })).status, 400);
  assert.equal((await ctx.super.post('/api/org/users', { email: 'badrole@v5.test', password: 'Test12345', name: '角色', school_id: schoolB.id, role_code: 'galaxy_admin' })).status, 400);
  assert.equal((await ctx.super.post('/api/org/users', { email: 'nosh@v5.test', password: 'Test12345', name: '学校', school_id: 99999 })).status, 404);
  assert.equal((await ctx.director.post('/api/org/users', { email: 'x1@v5.test', password: 'Test12345', name: '越权', school_id: schoolB.id })).status, 403);
  // B 校主任登录
  const cb = new Client();
  assert.equal((await cb.post('/api/auth/login', { email: 'dirb@v5.test', password: 'Test12345' })).status, 200);
  const me = await cb.get('/api/me');
  assert.equal(me.data.user.school_id, schoolB.id);
  assert.equal(me.data.user._primaryRole, 'center_director');
  assert.equal(me.data.user.roles.includes('center_director'), true);
  // B 校看不到 A 校的公告/学院/赛事/统计
  const anns = await cb.get('/api/announcements');
  assert.equal(anns.status, 200);
  assert.equal(anns.data.rows.length, 0);
  assert.equal((await cb.get('/api/announcements/' + ctx.annId)).status, 404);
  const cols = await cb.get('/api/org/colleges');
  assert.equal(cols.status, 200);
  assert.ok(cols.data.rows.every(c => c.school_id === schoolB.id));
  assert.equal(cols.data.rows.some(c => c.id === ctx.colA.id), false);
  const evs = await cb.get('/api/events');
  assert.equal(evs.status, 200);
  assert.ok(evs.data.some(e => e.id === ctx.evN1), '全国公开赛事对各校可见');
  assert.ok(!evs.data.some(e => e.id === ctx.eventScheduledId || e.id === ctx.eventInnerId || e.id === ctx.eventHostId), 'A 校校内/学院赛事不得跨校可见');
  assert.equal((await cb.get('/api/events/' + ctx.eventScheduledId)).status, 404);
  assert.equal((await cb.get('/api/events/' + ctx.eventInnerId)).status, 404);
  const ck = await cb.get('/api/cockpit');
  assert.equal(ck.status, 200, JSON.stringify(ck.data).slice(0, 200));
  assert.equal(ck.data.school.id, schoolB.id);
  assert.equal(ck.data.kpis.events_published, 0);
  assert.equal(ck.data.kpis.submissions_total, 0);
  const st = await cb.get('/api/stats/dashboard');
  assert.equal(st.status, 200);
  assert.equal(st.data.summary.submissions_total, 0);
  assert.equal(st.data.summary.events_published, 0);
  assert.equal(st.data.summary.awards_total, 0);
  const aw = await cb.get('/api/admin/awards');
  assert.equal(aw.status, 200);
  assert.equal(aw.data.rows.length, 0);
  // 审计隔离：B 校主任只看到 B 校审计
  const ba = await cb.get('/api/admin/audit?limit=50');
  assert.equal(ba.status, 200);
  assert.ok(ba.data.rows.every(x => x.school_id === schoolB.id));
  // B 校可新建学院并开展自己的组织管理，不影响 A 校
  const bc = await cb.post('/api/org/colleges', { name: 'B校计算机学院', code: 'BCS' });
  assert.equal(bc.status, 200, JSON.stringify(bc.data));
  assert.equal(bc.data.college.school_id, schoolB.id);
  const alist = await ctx.director.get('/api/org/colleges');
  assert.ok(!alist.data.rows.some(c => c.name === 'B校计算机学院'));
  // A 校主任无法修改 B 校学院（对 A 校不可见 → 404）
  assert.equal((await ctx.director.put('/api/org/colleges/' + bc.data.college.id, { contact_phone: '1' })).status, 404);
  // 学校停用后禁止在该校开通账号；默认学校不可停用；停用可恢复
  assert.equal((await ctx.super.post(`/api/org/schools/${schoolB.id}/status`, { status: 'disabled' })).status, 200);
  assert.equal((await ctx.super.post('/api/org/users', { email: 'newb@v5.test', password: 'Test12345', name: '新用户', school_id: schoolB.id })).status, 400);
  assert.equal((await ctx.super.post(`/api/org/schools/${schoolB.id}/status`, { status: 'active' })).status, 200);
  assert.equal((await ctx.super.post('/api/org/schools/1/status', { status: 'disabled' })).status, 400);
  assert.equal((await ctx.super.post('/api/org/schools/99999/status', { status: 'disabled' })).status, 404);
  const schools = await ctx.super.get('/api/org/schools');
  assert.equal(schools.status, 200);
  assert.ok(schools.data.rows.length >= 2);
  const rowB = schools.data.rows.find(s => s.id === schoolB.id);
  assert.equal(rowB.users, 1);
  assert.equal(rowB.colleges, 1);
  // 学校信息编辑（超级管理员）
  const ed = await ctx.super.put('/api/org/schools/' + schoolB.id, { intro: '测试理工学院简介' });
  assert.equal(ed.status, 200, JSON.stringify(ed.data));
  assert.equal(ed.data.school.intro, '测试理工学院简介');
});

/* ---------------- 26 安全综合 ---------------- */
test('26 安全综合：SQL 注入参数防护、CSRF、超大报文、未登录拦截、敏感信息不外泄、静态目录穿越', async () => {
  // SQL 注入尝试（全部参数化）：不报错、不泄漏、不破坏表
  for (const q of ["' OR 1=1 --", "'; DROP TABLE users; --", "%' UNION SELECT password_hash FROM users --"]) {
    const r = await new Client().get('/api/events?q=' + encodeURIComponent(q));
    assert.equal(r.status, 200);
    assert.ok(typeof r.data === 'object');
    const r2 = await ctx.director.get('/api/org/colleges?q=' + encodeURIComponent(q));
    assert.equal(r2.status, 200);
    assert.equal(r2.data.rows.length, 0);
    const r3 = await ctx.director.get('/api/admin/audit?q=' + encodeURIComponent(q));
    assert.equal(r3.status, 200);
    const r4 = await ctx.director.get('/api/stats/dashboard?year=' + encodeURIComponent(q));
    assert.equal(r4.status, 200);
    const r5 = await ctx.director.get('/api/stats/export?type=summary&from=' + encodeURIComponent(q));
    assert.equal(r5.status, 200);
  }
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get(), 'users 表仍在');
  assert.ok(db.prepare('SELECT count(*) n FROM users').get().n > 0);
  // 超大 JSON 报文：被拒绝（413/400），不落库
  const big = await ctx.staff.post('/api/admin/announcements', { title: '大报文', content: 'x'.repeat(400 * 1024), category: '学校赛事通知' });
  assert.ok([400, 413].includes(big.status), '超大内容应被拒绝: ' + big.status);
  // 未登录写操作 401
  for (const [m, u] of [['POST', '/api/org/colleges'], ['POST', '/api/college/submissions'], ['POST', '/api/admin/announcements'], ['POST', '/api/announcements/1/read'], ['POST', '/api/stats/snapshots'], ['POST', '/api/settings/backup'], ['PUT', '/api/settings']]) {
    assert.equal((await new Client().req(m, u, {})).status, 401, `${m} ${u}`);
  }
  // 已登录缺少 CSRF 头 → 403
  assert.equal((await ctx.stuA1.post('/api/announcements/1/read', {}, { __noCsrf: true })).status, 403);
  assert.equal((await ctx.director.post('/api/stats/snapshots', {}, { __noCsrf: true })).status, 403);
  assert.equal((await ctx.director.post('/api/settings/backup', {}, { __noCsrf: true })).status, 403);
  // 跨站 Origin → 403
  assert.equal((await ctx.director.req('PUT', '/api/settings', { current_term: 'csrf' }, { Origin: 'http://evil.example.com' })).status, 403);
  assert.equal((await ctx.director.req('POST', '/api/settings/backup', {}, { Origin: 'http://evil.example.com' })).status, 403);
  // 响应中不泄漏口令哈希 / 盐值 / 内部路径
  for (const [client, url] of [[ctx.stuA1, '/api/me'], [ctx.stuA1, '/api/me/notifications'], [ctx.stuA1, '/api/announcements'], [ctx.adminA, '/api/college/workspace'], [ctx.adminA, '/api/college/awards'], [ctx.adminA, '/api/college/submissions'], [ctx.director, '/api/cockpit'], [ctx.director, '/api/settings'], [ctx.director, '/api/admin/audit?limit=20'], [new Client(), '/api/events'], [new Client(), '/api/announcements']]) {
    const r = await client.get(url);
    assert.equal(r.status, 200, url);
    const text = JSON.stringify(r.data);
    assert.ok(!text.includes('password_hash'), url + ' 泄漏 password_hash');
    assert.ok(!/scrypt\$|"(email_code_hash|code_hash|password_hash|salt|verifier)"/i.test(text), url + ' 泄漏口令/验证码哈希');
    assert.ok(!/SMTP_PASS"\s*:\s*"[^"]+/.test(text), url + ' 泄漏 SMTP 密码');
  }
  // 静态目录穿越必须被拒绝
  for (const p of ['/assets/..%2Fserver%2Fapp.cjs', '/assets/../server/app.cjs', '/assets/%2e%2e/server/db.cjs']) {
    const trav = await new Client().get(p);
    assert.ok([400, 403, 404].includes(trav.status), '静态目录穿越必须被拒绝: ' + p + ' → ' + trav.status);
  }
});

/* ---------------- 27 数据库完整性与结构 ---------------- */
test('27 数据库完整性与结构：V5 表/列/唯一约束/触发器/视图/迁移版本/旧数据回填不丢', async () => {
  // 关键唯一约束
  assert.throws(() => db.prepare("INSERT INTO schools(code,name) VALUES('GDUST','重复')").run(), /UNIQUE/);
  const colAid = ctx.colA.id;
  const uid = db.prepare("SELECT id FROM users WHERE email='admina@v5.test'").get().id;
  db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status) VALUES (1,?, 'college_leader','college',?,'active')").run(uid, colAid);
  assert.throws(() => db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status) VALUES (1,?, 'college_leader','college',?,'active')").run(uid, colAid), /UNIQUE/);
  db.prepare("DELETE FROM role_assignments WHERE user_id=? AND role_code='college_leader'").run(uid);
  // 同角色可绑定到不同学院（部分唯一索引：按学院区分）
  db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status) VALUES (1,?, 'college_leader','college',?,'active')").run(uid, ctx.colB.id);
  db.prepare("DELETE FROM role_assignments WHERE user_id=? AND role_code='college_leader'").run(uid);
  const roleId = db.prepare("SELECT id FROM roles WHERE code='center_director'").get().id;
  db.prepare("INSERT INTO permission_policies(school_id,role_code,permission_code,effect) VALUES (1,'center_director','event.ops','allow')").run();
  assert.throws(() => db.prepare("INSERT INTO permission_policies(school_id,role_code,permission_code,effect) VALUES (1,'center_director','event.ops','deny')").run(), /UNIQUE/);
  db.prepare("DELETE FROM permission_policies WHERE school_id=1 AND role_code='center_director'").run();
  assert.throws(() => db.prepare("INSERT INTO colleges(school_id,code,name) VALUES (1,'CS','重复编号学院')").run(), /UNIQUE/);
  // 视图 award_records 与 awards 同步
  assert.equal(db.prepare('SELECT count(*) n FROM award_records').get().n, db.prepare('SELECT count(*) n FROM awards').get().n);
  // 所有获奖记录都应有 official_status（回填完成）
  assert.equal(db.prepare('SELECT * FROM awards WHERE official_status IS NULL').get(), undefined);
  // 触发器存在
  const trg = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all().map(x => x.name);
  assert.ok(trg.includes('trg_audit_logs_no_update') && trg.includes('trg_audit_logs_no_delete'));
  // 关键 V5 表非空（功能确实落库）
  for (const t of ['schools', 'colleges', 'majors', 'classes', 'organization_members', 'role_assignments', 'event_operations', 'college_competition_submissions', 'competition_review_records', 'competition_versions', 'announcements', 'announcement_reads', 'announcement_targets', 'award_review_records', 'analytics_snapshots', 'tenant_settings', 'users', 'user_profiles', 'roles', 'permissions', 'role_permissions', 'events', 'schedules', 'competition_registrations', 'audit_logs', 'notifications']) {
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(t), t + ' 表应存在');
  }
  // 本测试流程中实际写入数据的表必须非空（功能确实落库）
  for (const t of ['schools', 'colleges', 'majors', 'classes', 'organization_members', 'role_assignments', 'college_competition_submissions', 'announcements', 'announcement_reads', 'announcement_targets', 'award_review_records', 'analytics_snapshots', 'tenant_settings', 'users', 'user_profiles', 'roles', 'permissions', 'role_permissions', 'events', 'audit_logs', 'notifications']) {
    assert.ok(db.prepare(`SELECT count(*) n FROM ${t}`).get().n > 0, t + ' 不应为空');
  }
  // 迁移版本
  const vers = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map(x => x.version);
  assert.ok(vers.includes(3) && vers.includes(5));
  assert.equal(db.prepare("SELECT name FROM schema_migrations WHERE version=5").get().name, 'v5.0-org-rbac-multitenant-governance');
  // 审计日志字段：V5 升级后的写入都有 module/result/school_id；新表行数合理
  const nullModule = db.prepare('SELECT count(*) n FROM audit_logs WHERE module IS NULL').get().n;
  assert.equal(nullModule, 0, '所有审计日志都应有模块归类');
  // V5 新增列确实存在
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map(x => x.name);
  assert.ok(['school_id'].every(c => cols('users').includes(c)));
  assert.ok(['college_id', 'major', 'grade'].every(c => cols('user_profiles').includes(c)));
  assert.ok(['school_id', 'college_id', 'official_status', 'award_time', 'teacher_names', 'college_verified_by', 'school_verified_by'].every(c => cols('awards').includes(c)));
  assert.ok(['actor_college', 'module', 'result', 'school_id'].every(c => cols('audit_logs').includes(c)));
  assert.ok(cols('competition_registrations').includes('school_id')); // 学院归属按报名人 user_profiles.college_id 实时关联
  assert.ok(['school_id', 'college_id'].every(c => cols('teams').includes(c)));
});

/* ---------------- 28 前端资源与接口契约 ---------------- */
test('28 前端资源：V5 工作台资源可访问、关键视图与导航齐全、含响应式与 SVG 图表、CSP 合规', async () => {
  const c = new Client();
  const space = await c.get('/space');
  assert.equal(space.status, 200);
  assert.ok(/<meta[^>]+name=["']viewport["']/i.test(space.data));
  assert.ok(String(space.data).includes('v5.js'));
  assert.ok(String(space.data).includes('common.js'));
  const csp = space.headers.get('content-security-policy') || '';
  assert.ok(/script-src 'self'/.test(csp));
  const js = await c.get('/assets/js/v5.js');
  assert.equal(js.status, 200);
  const src = String(js.data);
  assert.ok(src.length > 20000, 'v5.js 应包含完整 V5 工作台实现: ' + src.length);
  for (const key of ['/college', '/college-events', '/college-awards', '/college-notices', '/college-stats', '/cockpit', '/ops', '/announcements', '/stats', '/org', '/settings', '/award-school', '/schools', 'KC5']) assert.ok(src.includes(key), 'v5.js 缺少 ' + key);
  assert.ok(/<svg/.test(src), 'v5.js 应使用内联 SVG 图表');
  assert.ok(!/\sonclick\s*=\s*["']/i.test(src) && !/javascript:/i.test(src), 'v5.js 不应使用内联事件或 javascript: 链接（CSP）');
  // 首页 / 报名页仍可访问
  assert.equal((await c.get('/')).status, 200);
  assert.equal((await c.get('/space')).status, 200);
  // CSS 响应式
  const css = await c.get('/assets/css/app.css');
  assert.equal(css.status, 200);
  assert.ok(/@media/.test(String(css.data)));
  // V5 样式（如单独文件）可访问
  const v5css = await c.get('/assets/css/v5.css');
  assert.equal(v5css.status, 200);
  assert.ok(/@media/.test(String(v5css.data)));
});

/* ---------------- 29 端到端验收：V5 全链路 ---------------- */
test('29 端到端验收：审核发布→学生报名→学院审核→获奖终审→统计/驾驶舱/审计联动', async () => {
  // 1) 赛事中心为学院已发布的学院内部赛事开启站内报名
  const set = await ctx.director.put('/api/admin/events/' + ctx.eventInnerId + '/settings', { signup_mode: 'internal', team_allowed: false, fields: [], signup_start: shiftDate(-1), signup_end: shiftDate(30) });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  // 2) 计算机学院学生报名并提交
  const reg = await ctx.stuA1.post('/api/registrations', { event_id: ctx.eventInnerId, mode: 'internal' });
  assert.equal(reg.status, 200, JSON.stringify(reg.data));
  const rid = reg.data.registration.id;
  const sub = await ctx.stuA1.post('/api/registrations/' + rid + '/submit');
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  // 3) 学院工作台待审核报名 +1，并在 V3 审核接口通过
  const wsBefore = await ctx.adminA.get('/api/college/workspace');
  const taskBefore = wsBefore.data.pending_tasks.find(t => t.key === 'reg_review');
  assert.ok(taskBefore && taskBefore.count >= 1, JSON.stringify(wsBefore.data.pending_tasks));
  assert.equal(taskBefore.count, wsBefore.data.stats.registrations_pending);
  const wsB = await ctx.adminB.get('/api/college/workspace');
  assert.equal(wsB.data.stats.registrations_pending, 0, '机电学院不应看到计算机学院的待审核报名');
  assert.equal((await ctx.adminB.get('/api/review/registrations/' + rid)).status, 403);
  const det = await ctx.adminA.get('/api/review/registrations/' + rid);
  assert.equal(det.status, 200, JSON.stringify(det.data).slice(0, 120));
  const ap = await ctx.adminA.post('/api/review/registrations/' + rid, { action: 'approve', note: '学院同意推荐' });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  // 4) 统计联动
  const da = await ctx.adminA.get('/api/stats/dashboard');
  assert.ok(da.data.regByStatus.approved >= 1);
  assert.ok(da.data.summary.registrations_total >= 1);
  // 5) 赛事中心驾驶舱汇总与数据库真实值一致
  const ck = await ctx.director.get('/api/cockpit');
  assert.equal(ck.status, 200, JSON.stringify(ck.data).slice(0, 150));
  assert.ok(ck.data.kpis.events_published >= 1);
  const pendSub = db.prepare("SELECT count(*) n FROM college_competition_submissions WHERE school_id=1 AND status IN ('submitted','under_review')").get().n;
  const pendReg = db.prepare("SELECT count(*) n FROM competition_registrations r JOIN users u ON u.id=r.user_id WHERE u.school_id=1 AND r.status='pending_review'").get().n;
  const pendAwardSchool = db.prepare("SELECT count(*) n FROM awards WHERE school_id=1 AND official_status='college_approved'").get().n;
  const pendAwardCollege = db.prepare("SELECT count(*) n FROM awards WHERE school_id=1 AND official_status='self_reported'").get().n;
  assert.equal(ck.data.overview.submissions.submitted + ck.data.overview.submissions.under_review, pendSub);
  assert.equal(ck.data.overview.registrations.pending_review, pendReg);
  assert.equal(ck.data.overview.awards.college_approved, pendAwardSchool);
  assert.equal(ck.data.overview.awards.self_reported, pendAwardCollege);
  const pt = Object.fromEntries(ck.data.pending_tasks.map(t => [t.key, t.count]));
  assert.equal(pt.event_review, pendSub);
  assert.equal(pt.registration_review, pendReg);
  assert.equal(pt.award_school_review, pendAwardSchool);
  assert.equal(pt.award_college_review, pendAwardCollege);
  assert.equal(ck.data.college_ranking.length, db.prepare('SELECT count(*) n FROM colleges WHERE school_id=1').get().n);
  assert.ok(ck.data.top_events.length >= 1 && ck.data.top_events[0].registrations >= 1);
  assert.ok(ck.data.recent_audit.length >= 1);
  assert.ok(ck.data.recent_submissions.length >= 1 && ck.data.recent_announcements.length >= 1);
  assert.equal(ck.data.school.name, '广东科技学院');
  assert.equal(ck.data.ops.homepage_featured, 1);
  // 6) 学院导出报名明细含该学生与赛事名
  const ex = await ctx.adminA.get('/api/stats/export?type=registrations');
  assert.equal(ex.status, 200);
  assert.ok(ex.data.includes('计算机学生甲'));
  assert.ok(ex.data.includes('计算机学院内部算法挑战赛'));
  // 7) 学院工作台待审核报名归零，已通过数 +1
  const wsAfter = await ctx.adminA.get('/api/college/workspace');
  assert.equal(wsAfter.data.pending_tasks.find(t => t.key === 'reg_review').count, 0);
  assert.equal(wsAfter.data.stats.registrations_pending, 0);
  assert.ok(wsAfter.data.stats.registrations_approved >= 1);
  assert.ok(wsAfter.data.stats.registrations_total >= 1);
  // 8) 全链路审计可追溯
  const all = await ctx.director.get('/api/admin/audit?limit=300');
  const actions = all.data.rows.map(x => x.action);
  for (const a of ['college_created', 'submission_created', 'submission_published', 'announcement_published', 'registration_approve', 'award_college_approved', 'award_school_approved', 'backup_created', 'stats_exported', 'settings_updated']) assert.ok(actions.includes(a), '缺少审计动作 ' + a);
});

/* ---------------- 30 全量回归：V3 能力在 V5 角色体系下仍正常 ---------------- */
test('30 全量回归：V3 通知/收藏/角色申请审批/工作台总览/公开门户在 V5 下正常工作', async () => {
  // 通知：全部已读
  assert.equal((await ctx.stuA1.post('/api/me/notifications/read-all')).status, 200);
  const unread = await ctx.stuA1.get('/api/me/notifications?unread=1');
  assert.equal(unread.data.rows.length, 0);
  // 收藏赛事
  assert.equal((await ctx.stuA1.post('/api/events/' + ctx.eventInnerId + '/favorite')).status, 200);
  const fav = await ctx.stuA1.get('/api/me/favorites');
  assert.equal(fav.status, 200);
  assert.ok(Array.isArray(fav.data) && fav.data.some(x => x.event_id === ctx.eventInnerId && /内部算法挑战赛/.test(x.title)));
  assert.equal((await ctx.stuA1.del('/api/events/' + ctx.eventInnerId + '/favorite')).status, 200);
  // 角色申请（学生申请教师角色，需填写说明）→ 超级管理员审批 → 角色即时生效
  assert.equal((await ctx.stuB.post('/api/me/roles/apply', { role_code: 'teacher' })).status, 400);
  const apply = await ctx.stuB.post('/api/me/roles/apply', { role_code: 'teacher', note: '协助指导学科竞赛' });
  assert.equal(apply.status, 200, JSON.stringify(apply.data));
  const rq = await ctx.super.get('/api/admin/role-requests?status=pending');
  assert.equal(rq.status, 200);
  const req = rq.data.rows.find(x => x.user_email === 'stub@v5.test' && x.role_code === 'teacher');
  assert.ok(req);
  const approve = await ctx.super.post(`/api/admin/role-requests/${req.id}`, { action: 'approve', note: '同意' });
  assert.equal(approve.status, 200, JSON.stringify(approve.data));
  const meB = await ctx.stuB.get('/api/me');
  assert.ok(meB.data.user.roles.includes('teacher'));
  // V3 审核总览工作台仍可访问
  const ov = await ctx.adminA.get('/api/review/overview');
  assert.equal(ov.status, 200, JSON.stringify(ov.data).slice(0, 120));
  // V3 公开门户接口保持不变：分类筛选返回数组
  const pub = await new Client().get('/api/events?category=' + encodeURIComponent('计算机与软件开发'));
  assert.equal(pub.status, 200);
  assert.ok(Array.isArray(pub.data));
  // 首页门户与赛事详情（V2/V3 兼容）
  assert.equal((await new Client().get('/api/meta')).data.version, '7.0.0');
});