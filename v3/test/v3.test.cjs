// V3.0 自动化测试：真实 HTTP 接口 + 真实 SQLite（内存库）+ 本地 SMTP 模拟服务器
// 覆盖：注册/验证码/登录/锁定/重置/改密/改邮箱/角色审核/报名/团队/指导/审核/通知/获奖/导出/审计/权限/CSRF/SMTP
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v3-test-'));
process.env.EVENT_DB = ':memory:';
process.env.MAIL_TRANSPORT = 'json';
process.env.V3_UPLOAD_DIR = uploadDir;
process.env.VERIFY_PEPPER = 'test-pepper';
process.env.APP_BASE_URL = 'http://127.0.0.1:3100';
process.env.CODE_IP_HOURLY_LIMIT = '100000'; // 测试中所有请求来自同一回环 IP，放开 IP 级限流以便验证邮箱级限频
process.env.LOGIN_IP_LIMIT = '100000';

const { server } = require('../server/app.cjs');
const { db, v2, now } = require('../server/db.cjs');
const mailer = require('../server/mailer.cjs');
const U = require('../server/util.cjs');
const C = require('../server/constants.cjs');
const EV = require('../server/events.cjs');
const AU = require('../server/auth.cjs');
const NT = require('../server/notify.cjs');

let base;
const ctx = {};

function shiftDate(days) {
  const t = Date.parse(U.todayCN() + 'T00:00:00+08:00') + days * 86400000;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(t));
}
function lastCode(email) {
  const list = mailer.outbox.filter(m => m.to === email && /验证码/.test(m.subject));
  if (!list.length) throw Error('outbox 中没有 ' + email + ' 的验证码邮件');
  const m = list[list.length - 1].text.match(/验证码为：(\d{6})/);
  if (!m) throw Error('邮件正文没有验证码');
  return m[1];
}
function clearCooldown(email) {
  db.prepare("UPDATE email_verifications SET created_at=datetime('now','-5 minutes') WHERE email=?").run(email);
}

class Client {
  constructor() { this.cookie = ''; this.csrf = ''; this.ip = ''; }
  async req(method, url, body, headers = {}) {
    const h = { ...headers };
    if (this.cookie) h.Cookie = this.cookie;
    if (this.csrf && method !== 'GET' && !('x-csrf-token' in h) && !('X-CSRF-Token' in h) && !headers.__noCsrf) h['X-CSRF-Token'] = this.csrf;
    delete h.__noCsrf;
    let payload;
    if (body instanceof Uint8Array || Buffer.isBuffer(body)) { payload = body; }
    else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = h['Content-Type'] || 'application/json'; }
    const r = await fetch(base + url, { method, headers: h, body: payload });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    for (const c of sc) {
      if (c.startsWith('kc_sid=')) {
        const v = c.split(';')[0].slice(7);
        this.cookie = v ? 'kc_sid=' + v : '';
      }
    }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : await r.text();
    if (data && data.csrfToken) this.csrf = data.csrfToken;
    return { status: r.status, data, headers: r.headers };
  }
  get(url) { return this.req('GET', url); }
  post(url, body) { return this.req('POST', url, body ?? {}); }
  patch(url, body) { return this.req('PATCH', url, body ?? {}); }
  put(url, body) { return this.req('PUT', url, body ?? {}); }
  del(url) { return this.req('DELETE', url); }
}

async function registerClient(email, name = '测试同学', password = 'Test12345') {
  const c = new Client();
  let r = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await c.post('/api/auth/register', { email, code: lastCode(email), password, name });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c.user = r.data.user;
  return c;
}
function grantRole(email, roleCode, college = null) {
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  const role = db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode);
  db.prepare(`INSERT INTO user_roles(user_id,role_id,status,scope_college,review_note,reviewed_at) VALUES (?,?,'approved',?,'测试授予',datetime('now'))
    ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', scope_college=excluded.scope_college`).run(u.id, role.id, college);
}
function createEvent(code, overrides = {}, settings = null, actorId = 1) {
  const id = v2.save({
    code, title: '测试赛事-' + code, category: v2.categories[0], scope: '全国', source_name: 'V3测试来源', source_type: v2.sourceTypes[0],
    organizer: '测试主办', signup_start: shiftDate(-1), signup_end: shiftDate(5), ...overrides
  }, '测试');
  v2.transition(id, 'published', '测试');
  db.prepare("UPDATE events SET verification='verified', verified_at=? WHERE id=?").run(shiftDate(0), id);
  if (settings) EV.updateSettings(id, settings, { id: actorId, roles: ['super_admin'], name: '超管' }, '127.0.0.1');
  return id;
}

test.before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  await new Promise(r => server.close(r));
  try { db.close(); } catch {}
  try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
});

/* ---------------- 1. 开发前基线与公开门户 ---------------- */
test('01 公开门户：meta/events 接口与 V2 数据兼容', async () => {
  const c = new Client();
  const meta = await c.get('/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.data.categories.length, 15);
  assert.ok(Array.isArray(meta.data.scopes));
  const home = await c.get('/');
  assert.equal(home.status, 200);
  assert.ok(String(home.data).includes('科创赛事中心'));
  // 草稿赛事不会公开
  const draftId = v2.save({ code: 'DRAFT-1', title: '草稿赛事不公开', category: v2.categories[0], scope: '全国', source_name: '测试', source_type: v2.sourceTypes[0] }, '测试');
  const events = await c.get('/api/events');
  assert.equal(events.status, 200);
  assert.ok(!events.data.some(e => e.id === draftId));
  assert.equal((await c.get('/api/events/' + draftId)).status, 404);
});

/* ---------------- 2. 邮箱验证码注册与持久化 ---------------- */
test('02 邮箱验证码注册：邮件下发、校验、数据库持久化', async () => {
  const email = 'stu01@test.edu.cn';
  const c = new Client();
  const send = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(send.status, 200);
  assert.equal(send.data.expiresIn, 300);
  const mail = mailer.outbox.filter(m => m.to === email).pop();
  assert.ok(mail && /注册账号/.test(mail.subject));
  const code = lastCode(email);
  assert.match(code, /^\d{6}$/);
  // 验证码只存哈希，不存明文
  const row = db.prepare("SELECT * FROM email_verifications WHERE email=? AND purpose='register' ORDER BY id DESC LIMIT 1").get(email);
  assert.notEqual(row.code_hash, code);
  assert.ok(!JSON.stringify(row).includes(code));
  // 错误验证码
  const wrong = code === '000000' ? '111111' : '000000';
  const bad = await c.post('/api/auth/register', { email, code: wrong, password: 'Test12345', name: '张三' });
  assert.equal(bad.status, 400);
  assert.match(bad.data.error, /验证码错误/);
  // 正确注册
  const ok = await c.post('/api/auth/register', { email, code, password: 'Test12345', name: '张三' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal(ok.data.user.email, email);
  assert.deepEqual(ok.data.user.roles, ['student']);
  assert.ok(ok.data.csrfToken);
  assert.ok(c.cookie.startsWith('kc_sid='));
  // 数据库持久化（真实写入 SQLite 各表）
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  assert.ok(u && u.email_verified_at);
  assert.equal(db.prepare('SELECT verify_status FROM user_profiles WHERE user_id=?').get(u.id).verify_status, '待核验');
  assert.equal(db.prepare("SELECT count(*) n FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND r.code='student' AND ur.status='approved'").get(u.id).n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM notification_settings WHERE user_id=?').get(u.id).n, 1);
  const audit = db.prepare("SELECT * FROM audit_logs WHERE action='user_registered' AND target_id=?").all(String(u.id));
  assert.equal(audit.length, 1);
  // 同一验证码不能再次使用（一次性）
  const replay = await c.post('/api/auth/register', { email: 'stu01b@test.edu.cn', code, password: 'Test12345', name: '李四' });
  assert.equal(replay.status, 400);
});

test('03 验证码发送限频：同邮箱 60 秒冷却与已注册邮箱拦截', async () => {
  const c = new Client();
  const r1 = await c.post('/api/auth/send-code', { email: 'stu01@test.edu.cn', purpose: 'register' });
  assert.equal(r1.status, 400); // 已注册
  const email = 'limit01@test.edu.cn';
  assert.equal((await c.post('/api/auth/send-code', { email, purpose: 'register' })).status, 200);
  const r2 = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(r2.status, 429);
  assert.match(r2.data.error, /频繁/);
  assert.ok(r2.data.retryAfter > 0 && r2.data.retryAfter <= 60);
});

test('04 验证码 5 分钟过期与错误 5 次作废', async () => {
  const email = 'expire01@test.edu.cn';
  const c = new Client();
  assert.equal((await c.post('/api/auth/send-code', { email, purpose: 'register' })).status, 200);
  const code = lastCode(email);
  // 模拟过期
  db.prepare("UPDATE email_verifications SET expires_at=datetime('now','-1 minute') WHERE email=? AND purpose='register'").run(email);
  let r = await c.post('/api/auth/register', { email, code, password: 'Test12345', name: '过期测试' });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /过期|不存在/);
  // 重新发送并连续输错 5 次
  clearCooldown(email);
  assert.equal((await c.post('/api/auth/send-code', { email, purpose: 'register' })).status, 200);
  const code2 = lastCode(email);
  const wrong = code2 === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 5; i++) {
    r = await c.post('/api/auth/register', { email, code: wrong, password: 'Test12345', name: '过期测试' });
    assert.equal(r.status, 400);
    if (i === 5) assert.match(r.data.error, /次数过多/);
  }
  // 作废后即使输入正确验证码也不能注册
  r = await c.post('/api/auth/register', { email, code: code2, password: 'Test12345', name: '过期测试' });
  assert.equal(r.status, 400);
});

test('05 密码策略、密码哈希与重复注册防护', async () => {
  const email = 'pwd01@test.edu.cn';
  const c = new Client();
  await c.post('/api/auth/send-code', { email, purpose: 'register' });
  const code = lastCode(email);
  const weak = await c.post('/api/auth/register', { email, code, password: '12345678', name: '弱密码' });
  assert.equal(weak.status, 400);
  assert.match(weak.data.error, /字母和数字/);
  const ok = await c.post('/api/auth/register', { email, code, password: 'Abcd1234', name: '哈希测试' });
  assert.equal(ok.status, 200);
  const hash = db.prepare('SELECT password_hash FROM users WHERE email=?').get(email).password_hash;
  assert.match(hash, /^scrypt\$/);
  assert.ok(!hash.includes('Abcd1234'));
  // 相同密码的两个账号哈希不同（随机盐）
  const email2 = 'pwd02@test.edu.cn';
  const c2 = new Client();
  await c2.post('/api/auth/send-code', { email: email2, purpose: 'register' });
  await c2.post('/api/auth/register', { email: email2, code: lastCode(email2), password: 'Abcd1234', name: '哈希测试2' });
  assert.notEqual(db.prepare('SELECT password_hash FROM users WHERE email=?').get(email2).password_hash, hash);
  // 已注册邮箱不能再次注册
  const dup = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(dup.status, 400);
  assert.match(dup.data.error, /已注册/);
});

/* ---------------- 3. 登录、防暴力破解、异常登录 ---------------- */
test('06 密码登录与防暴力破解：连续 5 次错误锁定 15 分钟', async () => {
  const email = 'lock01@test.edu.cn';
  await registerClient(email, '锁定测试', 'Lock12345');
  const c = new Client();
  for (let i = 1; i <= 4; i++) {
    const r = await c.post('/api/auth/login', { email, password: 'Wrong12345' });
    assert.equal(r.status, 401);
    assert.match(r.data.error, new RegExp('还可尝试 ' + (5 - i) + ' 次'));
  }
  const fifth = await c.post('/api/auth/login', { email, password: 'Wrong12345' });
  assert.equal(fifth.status, 423);
  // 锁定期间即使密码正确也不能登录
  const locked = await c.post('/api/auth/login', { email, password: 'Lock12345' });
  assert.equal(locked.status, 423);
  assert.match(locked.data.error, /锁定/);
  const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  assert.ok(u.locked_until > now());
  // 超过 30 分钟内连续登录尝试被 IP 限流前，直接验证正常登录：清除锁定后成功
  db.prepare('UPDATE users SET locked_until=NULL, failed_login_count=0 WHERE id=?').run(u.id);
  AU.resetIpRate();
  const ok = await c.post('/api/auth/login', { email, password: 'Lock12345' });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.user.email, email);
  const me = await c.get('/api/me');
  assert.equal(me.data.user.email, email);
  assert.ok(me.data.user.permissions.includes('registration.apply'));
  assert.ok(me.data.csrfToken);
});

test('07 邮箱验证码登录与未注册邮箱拦截', async () => {
  const email = 'codelogin@test.edu.cn';
  await registerClient(email, '验证码登录', 'Code12345');
  const c = new Client();
  const notExist = await c.post('/api/auth/send-code', { email: 'nobody@test.edu.cn', purpose: 'login' });
  assert.equal(notExist.status, 400);
  const s = await c.post('/api/auth/send-code', { email, purpose: 'login' });
  assert.equal(s.status, 200);
  const r = await c.post('/api/auth/login-code', { email, code: lastCode(email) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.user.email, email);
  // 验证码登录后该验证码失效
  const replay = await new Client().post('/api/auth/login-code', { email, code: lastCode(email) });
  assert.equal(replay.status, 400);
});

test('08 异常登录提醒：IP 变化触发站内通知与邮件', async () => {
  const email = 'abnormal@test.edu.cn';
  const c = await registerClient(email, '异常登录', 'Abn12345');
  await new Promise(r => setTimeout(r, 20));
  // 模拟上次登录来自其他 IP
  db.prepare("UPDATE users SET last_login_ip='203.0.113.9' WHERE email=?").run(email);
  const c2 = new Client();
  const r = await c2.post('/api/auth/login', { email, password: 'Abn12345' });
  assert.equal(r.status, 200);
  assert.equal(r.data.abnormal, true);
  const n = db.prepare("SELECT * FROM notifications WHERE user_id=? AND type='abnormal_login' ORDER BY id DESC LIMIT 1").get(c.user.id);
  assert.ok(n && /异常登录提醒/.test(n.title));
  await NT.waitForEmails();
  const n2 = db.prepare('SELECT * FROM notifications WHERE id=?').get(n.id);
  assert.equal(n2.email_status, 'sent');
  assert.ok(mailer.outbox.some(m => m.to === email && /异常登录提醒/.test(m.subject)));
});

/* ---------------- 4. 忘记密码 / 修改密码 / 修改邮箱 ---------------- */
test('09 忘记密码重置：旧密码失效、旧会话全部下线', async () => {
  const email = 'reset01@test.edu.cn';
  const c = await registerClient(email, '重置测试', 'Old12345');
  const oldKeeper = new Client(); oldKeeper.cookie = c.cookie; oldKeeper.csrf = c.csrf;
  assert.equal((await oldKeeper.get('/api/me')).data.user.email, email);
  const anon = new Client();
  assert.equal((await anon.post('/api/auth/send-code', { email, purpose: 'reset_password' })).status, 200);
  const r = await anon.post('/api/auth/reset-password', { email, code: lastCode(email), password: 'New12345' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  // 旧会话失效
  assert.equal((await oldKeeper.get('/api/me')).data.user, null);
  const c2 = new Client();
  assert.equal((await c2.post('/api/auth/login', { email, password: 'Old12345' })).status, 401);
  const ok = await c2.post('/api/auth/login', { email, password: 'New12345' });
  assert.equal(ok.status, 200);
  const n = db.prepare("SELECT * FROM notifications WHERE user_id=? AND type='password_changed' ORDER BY id DESC LIMIT 1").get(c.user.id);
  assert.ok(n);
});

test('10 修改密码：校验原密码、其他会话下线、当前会话保留', async () => {
  const email = 'chpwd@test.edu.cn';
  const a = await registerClient(email, '改密测试', 'First1234');
  const b = new Client();
  assert.equal((await b.post('/api/auth/login', { email, password: 'First1234' })).status, 200);
  assert.equal((await a.post('/api/auth/change-password', { oldPassword: 'Wrong1234', newPassword: 'Second1234' })).status, 400);
  assert.equal((await a.post('/api/auth/change-password', { oldPassword: 'First1234', newPassword: 'First1234' })).status, 400);
  const ok = await a.post('/api/auth/change-password', { oldPassword: 'First1234', newPassword: 'Second1234' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  // 当前会话仍有效，另一会话失效
  assert.equal((await a.get('/api/me')).data.user.email, email);
  assert.equal((await b.get('/api/me')).data.user, null);
  const c = new Client();
  assert.equal((await c.post('/api/auth/login', { email, password: 'First1234' })).status, 401);
  assert.equal((await c.post('/api/auth/login', { email, password: 'Second1234' })).status, 200);
});

test('11 修改绑定邮箱：新邮箱验证码校验、新旧邮箱登录切换', async () => {
  const oldEmail = 'oldmail@test.edu.cn', newEmail = 'newmail@test.edu.cn';
  const c = await registerClient(oldEmail, '改邮箱', 'Mail12345');
  // 未验证码不能改
  assert.equal((await c.post('/api/auth/change-email', { newEmail, code: '123456' })).status, 400);
  assert.equal((await c.post('/api/auth/send-code', { email: newEmail, purpose: 'change_email' })).status, 200);
  const r = await c.post('/api/auth/change-email', { newEmail, code: lastCode(newEmail) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.email, newEmail);
  const l1 = new Client();
  assert.equal((await l1.post('/api/auth/login', { email: oldEmail, password: 'Mail12345' })).status, 401);
  assert.equal((await l1.post('/api/auth/login', { email: newEmail, password: 'Mail12345' })).status, 200);
  const me = await c.get('/api/me');
  assert.equal(me.data.user.email, newEmail);
});

/* ---------------- 5. 学生个人中心 ---------------- */
test('12 学生个人中心：资料核验状态、收藏、通知设置', async () => {
  const email = 'profile01@test.edu.cn';
  const c = await registerClient(email, '资料测试', 'Prof12345');
  const upd = await c.patch('/api/me/profile', { student_no: '20260001', college: '计算机学院', major: '软件工程', class_name: '软工1班', grade: '2026级', phone: '13800000000' });
  assert.equal(upd.status, 200, JSON.stringify(upd.data));
  assert.equal(upd.data.profile.verify_status, '待核验');
  assert.equal(upd.data.profile.student_no, '20260001');
  // 修改学院后仍为待核验
  const upd2 = await c.patch('/api/me/profile', { college: '计算机学院' });
  assert.equal(upd2.data.profile.verify_status, '待核验');
  // 没有任何角色可以核验自己
  assert.equal((await c.post('/api/admin/users/' + c.user.id + '/verify-profile', {})).status, 403);
  // 收藏
  const evId = createEvent('V3-FAV', { title: '收藏测试赛事' });
  assert.equal((await c.post('/api/events/' + evId + '/favorite')).status, 200);
  let fav = await c.get('/api/me/favorites');
  assert.equal(fav.data.length, 1);
  assert.equal(fav.data[0].event_id, evId);
  assert.equal((await c.del('/api/events/' + evId + '/favorite')).status, 200);
  fav = await c.get('/api/me/favorites');
  assert.equal(fav.data.length, 0);
  // 通知设置
  const ns = await c.put('/api/me/notification-settings', { email_enabled: 0, deadline_reminder: 0 });
  assert.equal(ns.status, 200);
  assert.equal(ns.data.email_enabled, 0);
  assert.equal(ns.data.deadline_reminder, 0);
  const back = await c.put('/api/me/notification-settings', { email_enabled: 1, deadline_reminder: 1 });
  assert.equal(back.data.email_enabled, 1);
});

/* ---------------- 6. 角色申请、审核与 RBAC ---------------- */
test('13 角色申请与多角色审核：同一账号经审核拥有多个角色', async () => {
  const admin = await registerClient('super@test.edu.cn', '超级管理员', 'Super12345');
  grantRole('super@test.edu.cn', 'super_admin');
  ctx.super = admin;
  const stuEmail = 'multi@test.edu.cn';
  const stu = await registerClient(stuEmail, '多角色同学', 'Multi12345');
  ctx.multi = stu;
  await stu.patch('/api/me/profile', { student_no: '20260002', college: '低空技术与电子信息学院', major: '低空飞行器工程技术' });
  // 申请指导教师
  const ap = await stu.post('/api/me/roles/apply', { role_code: 'teacher', note: '博士，负责无人机结构设计指导' });
  assert.equal(ap.status, 200, JSON.stringify(ap.data));
  assert.equal((await stu.post('/api/me/roles/apply', { role_code: 'teacher', note: '重复' })).status, 409);
  // 未审批前无教师权限
  assert.equal((await stu.get('/api/teacher/guidance')).status, 403);
  // 超管查看并批准
  const list = await admin.get('/api/admin/role-requests?status=pending');
  assert.equal(list.status, 200);
  const req1 = list.data.rows.find(r => r.user_email === stuEmail && r.role_code === 'teacher');
  assert.ok(req1);
  const approve = await admin.post('/api/admin/role-requests/' + req1.id, { action: 'approve', note: '同意' });
  assert.equal(approve.status, 200, JSON.stringify(approve.data));
  // 批准后立即拥有教师权限与角色
  const me = await stu.get('/api/me');
  assert.ok(me.data.user.roles.includes('student') && me.data.user.roles.includes('teacher'));
  assert.ok(me.data.user.permissions.includes('guidance.give'));
  assert.equal((await stu.get('/api/teacher/guidance')).status, 200);
  // 再申请学院管理员并批准绑定学院
  await stu.post('/api/me/roles/apply', { role_code: 'college_admin', note: '兼任学院赛事管理员' });
  const list2 = await admin.get('/api/admin/role-requests?status=pending');
  const req2 = list2.data.rows.find(r => r.user_email === stuEmail && r.role_code === 'college_admin');
  // 未显式传入学院时，默认绑定申请人个人资料中的学院
  const approve2 = await admin.post('/api/admin/role-requests/' + req2.id, { action: 'approve', note: '同意兼任' });
  assert.equal(approve2.status, 200, JSON.stringify(approve2.data));
  assert.equal(approve2.data.scope_college, '低空技术与电子信息学院');
  const me2 = await stu.get('/api/me');
  assert.deepEqual(me2.data.user.roles.sort(), ['college_admin', 'student', 'teacher']);
  assert.deepEqual(me2.data.user.collegeScopes, ['低空技术与电子信息学院']);
  // 自改资料里的学院不会扩大绑定学院范围
  await stu.patch('/api/me/profile', { college: '计算机学院' });
  const me3 = await stu.get('/api/me');
  assert.deepEqual(me3.data.user.collegeScopes, ['低空技术与电子信息学院']);
  // 驳回需要原因
  const other = await registerClient('reject@test.edu.cn', '被驳回', 'Rej12345');
  await other.post('/api/me/roles/apply', { role_code: 'center_staff', note: '申请' });
  const l3 = await admin.get('/api/admin/role-requests?status=pending');
  const req3 = l3.data.rows.find(r => r.user_email === 'reject@test.edu.cn');
  assert.equal((await admin.post('/api/admin/role-requests/' + req3.id, { action: 'reject' })).status, 400);
  assert.equal((await admin.post('/api/admin/role-requests/' + req3.id, { action: 'reject', note: '材料不足' })).status, 200);
  // 被驳回后可重新申请
  assert.equal((await other.post('/api/me/roles/apply', { role_code: 'center_staff', note: '补充材料' })).status, 200);
});

/* ---------------- 7. 赛事报名配置与报名流程 ---------------- */
test('14 赛事报名配置：动态字段校验与保存', async () => {
  const admin = ctx.super;
  ctx.evPersonal = createEvent('V3-PERSONAL', { title: 'V3 个人赛测试' }, {
    signup_mode: 'internal', team_allowed: false,
    fields: [
      { key: 'project_name', label: '项目名称', type: 'text', required: true },
      { key: 'track', label: '参赛赛道', type: 'select', options: ['主赛道', '产业命题赛道'], required: true },
      { key: 'team_intro', label: '项目简介', type: 'textarea', required: false },
      { key: 'agree', label: '承诺信息真实', type: 'checkbox', required: true }
    ],
    instructions: '请如实填写，提交后等待学院审核。'
  }, admin.user.id);
  const eid = ctx.evPersonal;
  const pub = await new Client().get('/api/events/' + eid);
  assert.equal(pub.data.settings.signup_mode, 'internal');
  assert.equal(pub.data.settings.fields.length, 4);
  // 非法字段配置
  const badKey = await admin.put('/api/admin/events/' + eid + '/settings', { signup_mode: 'internal', fields: [{ key: '1bad', label: 'x', type: 'text' }] });
  assert.equal(badKey.status, 400);
  const badSelect = await admin.put('/api/admin/events/' + eid + '/settings', { signup_mode: 'internal', fields: [{ key: 'ok', label: 'x', type: 'select', options: [] }] });
  assert.equal(badSelect.status, 400);
  const badMode = await admin.put('/api/admin/events/' + eid + '/settings', { signup_mode: 'hack' });
  assert.equal(badMode.status, 400);
  // 普通学生不能修改配置
  assert.equal((await ctx.multi.put('/api/admin/events/' + eid + '/settings', { signup_mode: 'external' })).status, 403);
});

function makePersonalStudent(email, name = '报名同学', college = '计算机学院') {
  return (async () => {
    const c = await registerClient(email, name, 'Stu12345');
    await c.patch('/api/me/profile', { student_no: 'S' + Math.floor(Math.random() * 1e8), college, major: '软件工程', phone: '13800001111' });
    return c;
  })();
}

test('15 站内报名草稿、动态字段校验、提交与防重复报名', async () => {
  const stu = await makePersonalStudent('reg01@test.edu.cn', '报名甲');
  ctx.stuA = stu;
  const eid = ctx.evPersonal;
  const created = await stu.post('/api/registrations', { event_id: eid, mode: 'internal' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const rid = created.data.registration.id;
  assert.equal(created.data.registration.status, 'draft');
  // 重复创建被唯一索引 + 业务校验拦截
  const dup = await stu.post('/api/registrations', { event_id: eid, mode: 'internal' });
  assert.equal(dup.status, 409);
  // 缺必填字段提交失败
  const badSubmit = await stu.post('/api/registrations/' + rid + '/submit');
  assert.equal(badSubmit.status, 400);
  assert.match(badSubmit.data.error, /项目名称/);
  // 选项值非法
  assert.equal((await stu.patch('/api/registrations/' + rid, { form_data: { project_name: '无人机巡检', track: '不存在的赛道', agree: true } })).status, 400);
  // 合法保存
  const saved = await stu.patch('/api/registrations/' + rid, { form_data: { project_name: '无人机巡检', track: '主赛道', team_intro: '基于视觉的巡检方案', agree: true } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.registration.form_data.project_name, '无人机巡检');
  // 提交
  const submitted = await stu.post('/api/registrations/' + rid + '/submit');
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  assert.equal(submitted.data.registration.status, 'pending_review');
  const row = db.prepare('SELECT * FROM competition_registrations WHERE id=?').get(rid);
  assert.equal(row.status, 'pending_review');
  assert.ok(row.submitted_at);
  assert.equal(db.prepare('SELECT count(*) n FROM registration_members WHERE registration_id=?').get(rid).n, 1);
  // 提交后不能再改
  assert.equal((await stu.patch('/api/registrations/' + rid, { form_data: { project_name: 'x', track: '主赛道', agree: true } })).status, 409);
  // 我的报名列表
  const mine = await stu.get('/api/me/registrations');
  assert.ok(mine.data.some(r => r.id === rid && r.status_label === '待审核'));
  ctx.regA = rid;
});

test('16 外部官方报名登记：不假装已提交、本人确认状态与审核隔离', async () => {
  const eid = createEvent('V3-EXT', { title: 'V3 外部官方报名赛事', registration_url: 'https://example.edu.cn/signup' }, { signup_mode: 'external', external_url: 'https://example.edu.cn/signup', fields: [{ key: 'note', label: '备注', type: 'textarea', required: false }] }, ctx.super.user.id);
  ctx.evExternal = eid;
  const stu = await makePersonalStudent('ext01@test.edu.cn', '外部报名同学');
  const created = await stu.post('/api/registrations', { event_id: eid, mode: 'external' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const rid = created.data.registration.id;
  assert.equal(created.data.registration.mode, 'external');
  assert.equal(created.data.registration.external_url, 'https://example.edu.cn/signup');
  assert.equal(created.data.can.submit, false);
  assert.equal(created.data.can.confirm_external, true);
  // 外部报名不能走站内提交/审核
  assert.equal((await stu.post('/api/registrations/' + rid + '/submit')).status, 400);
  assert.equal((await ctx.super.post('/api/review/registrations/' + rid, { action: 'approve' })).status, 400);
  const confirmed = await stu.post('/api/registrations/' + rid + '/confirm-external');
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.registration.status, 'completed');
  assert.equal(confirmed.data.registration.self_confirmed_external, 1);
  const audit = db.prepare("SELECT * FROM audit_logs WHERE target_type='competition_registration' AND target_id=? AND action='external_registration_confirmed'").get(String(rid));
  assert.ok(audit && /非赛事中心审核/.test(audit.detail));
});

/* ---------------- 8. 审核状态机、学院隔离、通知 ---------------- */
test('17 报名审核：学院隔离、退回/重提/通过/完成、审核记录真实落库', async () => {
  // 学院管理员：绑定“低空技术与电子信息学院”，但 stuA 属于“计算机学院”
  const collegeAdmin = await registerClient('college_admin@test.edu.cn', '学院管理员', 'Admin12345');
  grantRole('college_admin@test.edu.cn', 'college_admin', '低空技术与电子信息学院');
  ctx.collegeAdmin = collegeAdmin;
  const staff = await registerClient('staff@test.edu.cn', '赛事中心工作人员', 'Staff12345');
  grantRole('staff@test.edu.cn', 'center_staff');
  ctx.staff = staff;
  const rid = ctx.regA;
  // 非本学院管理员看不到、也不能审
  const list = await collegeAdmin.get('/api/review/registrations');
  assert.equal(list.status, 200);
  assert.ok(!list.data.rows.some(r => r.id === rid));
  const forbid = await collegeAdmin.post('/api/review/registrations/' + rid, { action: 'approve', note: '越权' });
  assert.equal(forbid.status, 403);
  assert.equal((await collegeAdmin.get('/api/review/registrations/' + rid)).status, 403);
  // 学生不能访问审核接口
  assert.equal((await ctx.stuA.get('/api/review/registrations')).status, 403);
  // 工作人员可见
  const all = await staff.get('/api/review/registrations?status=pending_review');
  assert.ok(all.data.rows.some(r => r.id === rid && r.applicant_name === '报名甲'));
  const detail = await staff.get('/api/review/registrations/' + rid);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.registration.form_data.track, '主赛道');
  assert.equal(detail.data.members.length, 1);
  // 退回必须填写意见
  assert.equal((await staff.post('/api/review/registrations/' + rid, { action: 'return' })).status, 400);
  const returned = await staff.post('/api/review/registrations/' + rid, { action: 'return', note: '项目名称过于简略，请补充' });
  assert.equal(returned.status, 200);
  assert.equal(returned.data.registration.status, 'returned');
  assert.equal(returned.data.registration.review_note, '项目名称过于简略，请补充');
  // 审核记录：操作人/时间/原状态/新状态/意见（重新拉取审核详情）
  const afterReturn = await staff.get('/api/review/registrations/' + rid);
  const rec = afterReturn.data.history.find(h => h.action === 'registration_return');
  assert.ok(rec && rec.actor_name === '赛事中心工作人员' && rec.old_state === 'pending_review' && rec.new_state === 'returned' && /补充/.test(rec.detail) && rec.created_at);
  // 学生收到通知
  const n = db.prepare("SELECT * FROM notifications WHERE user_id=? AND type='registration_result' ORDER BY id DESC LIMIT 1").get(ctx.stuA.user.id);
  assert.ok(n && /退回/.test(n.title) && /补充/.test(n.content));
  // 退回后学生可修改并重新提交
  assert.equal((await ctx.stuA.patch('/api/registrations/' + rid, { form_data: { project_name: '基于视觉的无人机智能巡检系统', track: '产业命题赛道', agree: true } })).status, 200);
  const resub = await ctx.stuA.post('/api/registrations/' + rid + '/submit');
  assert.equal(resub.status, 200);
  assert.equal(resub.data.registration.status, 'pending_review');
  // 审核通过 → 完成
  const approved = await staff.post('/api/review/registrations/' + rid, { action: 'approve', note: '材料齐全，同意' });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.registration.status, 'approved');
  // 非法跃迁：已完成前不能重复 approve
  assert.equal((await staff.post('/api/review/registrations/' + rid, { action: 'approve', note: '重复' })).status, 409);
  const completed = await staff.post('/api/review/registrations/' + rid, { action: 'complete', note: '赛事结束' });
  assert.equal(completed.status, 200);
  assert.equal(completed.data.registration.status, 'completed');
  // 数据库状态与审计
  assert.equal(db.prepare('SELECT status FROM competition_registrations WHERE id=?').get(rid).status, 'completed');
  const actions = db.prepare("SELECT action, old_state, new_state, actor_user_id FROM audit_logs WHERE target_type='competition_registration' AND target_id=? ORDER BY id").all(String(rid)).map(a => a.action);
  for (const a of ['registration_created', 'registration_submitted', 'registration_return', 'registration_approve', 'registration_complete']) assert.ok(actions.includes(a), '缺少审计动作 ' + a);
});

test('18 学院管理员仅能审核本学院学生（绑定学院范围内放行）', async () => {
  const stu = await makePersonalStudent('lowalt@test.edu.cn', '低空同学', '低空技术与电子信息学院');
  const created = await stu.post('/api/registrations', { event_id: ctx.evPersonal, mode: 'internal' });
  const rid = created.data.registration.id;
  await stu.patch('/api/registrations/' + rid, { form_data: { project_name: '低空物流航路规划', track: '主赛道', agree: true } });
  assert.equal((await stu.post('/api/registrations/' + rid + '/submit')).status, 200);
  // 绑定“低空技术与电子信息学院”的管理员能看到并审核（使用第 13 项中带 college_admin 角色的 multi 账号）
  const list = await ctx.multi.get('/api/review/registrations');
  assert.equal(list.status, 200);
  assert.ok(list.data.rows.some(r => r.id === rid));
  // 该管理员的个人资料学院已被改为计算机学院，但权限仍按绑定学院执行：看不到计算机学院的原报名
  assert.ok(!list.data.rows.some(r => r.id === ctx.regA));
  const appr = await ctx.multi.post('/api/review/registrations/' + rid, { action: 'approve', note: '同意' });
  assert.equal(appr.status, 200);
});

test('19 报名附件上传、下载权限与类型限制', async () => {
  const stu = await makePersonalStudent('att01@test.edu.cn', '附件同学');
  const other = await makePersonalStudent('att02@test.edu.cn', '其他同学');
  const created = await stu.post('/api/registrations', { event_id: ctx.evPersonal, mode: 'internal' });
  const rid = created.data.registration.id;
  const pdf = Buffer.from('%PDF-1.4 test attachment');
  const up = await stu.req('POST', '/api/registrations/' + rid + '/attachments?name=' + encodeURIComponent('申报书.pdf'), pdf, { 'Content-Type': 'application/octet-stream' });
  assert.equal(up.status, 200, JSON.stringify(up.data));
  // 非法类型
  const exe = await stu.req('POST', '/api/registrations/' + rid + '/attachments?name=evil.exe', Buffer.from('MZ'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(exe.status, 400);
  // 未登录不能下载
  assert.equal((await new Client().get('/api/attachments/' + up.data.id)).status, 401);
  // 其他学生不能下载
  assert.equal((await other.get('/api/attachments/' + up.data.id)).status, 403);
  // 本人与审核员可下载
  const own = await stu.get('/api/attachments/' + up.data.id);
  assert.equal(own.status, 200);
  assert.ok(own.data.includes('%PDF-1.4'));
  const rev = await ctx.staff.get('/api/attachments/' + up.data.id);
  assert.equal(rev.status, 200);
  // 非本人不能删除
  assert.equal((await other.del('/api/attachments/' + up.data.id)).status, 403);
  assert.equal((await stu.del('/api/attachments/' + up.data.id)).status, 200);
});

/* ---------------- 9. 团队管理 ---------------- */
test('20 团队：创建、邀请、接受/拒绝/撤回、人数上限、重复参赛与操作记录', async () => {
  ctx.evTeam = createEvent('V3-TEAM', { title: 'V3 团队赛测试' }, {
    signup_mode: 'internal', team_allowed: true, min_team_size: 2, max_team_size: 3,
    fields: [{ key: 'works', label: '作品说明', type: 'textarea', required: true }]
  }, ctx.super.user.id);
  const captain = await makePersonalStudent('cap@test.edu.cn', '队长甲', '计算机学院');
  const b = await makePersonalStudent('mem_b@test.edu.cn', '成员乙', '计算机学院');
  const c = await makePersonalStudent('mem_c@test.edu.cn', '成员丙', '计算机学院');
  ctx.captain = captain; ctx.memB = b; ctx.memC = c;
  const created = await captain.post('/api/teams', { event_id: ctx.evTeam, name: '低空先锋队' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const teamId = created.data.team.id;
  ctx.teamId = teamId;
  assert.equal(created.data.members.length, 1);
  assert.equal(created.data.my_role, 'captain');
  // 同名团队
  assert.equal((await b.post('/api/teams', { event_id: ctx.evTeam, name: '低空先锋队' })).status, 409);
  // 非队长不能邀请
  assert.equal((await b.post('/api/teams/' + teamId + '/invite', { email: 'mem_c@test.edu.cn' })).status, 403);
  // 邀请已注册成员乙
  const inv1 = await captain.post('/api/teams/' + teamId + '/invite', { email: 'mem_b@test.edu.cn', message: '一起参赛' });
  assert.equal(inv1.status, 200, JSON.stringify(inv1.data));
  // 重复邀请被拦截
  assert.equal((await captain.post('/api/teams/' + teamId + '/invite', { email: 'mem_b@test.edu.cn' })).status, 409);
  // 不能邀请自己
  assert.equal((await captain.post('/api/teams/' + teamId + '/invite', { email: 'cap@test.edu.cn' })).status, 400);
  // 乙收到待处理邀请
  const invs = await b.get('/api/me/invitations');
  assert.equal(invs.data.length, 1);
  assert.equal(invs.data[0].id, inv1.data.id);
  // 丙不能处理乙的邀请
  assert.equal((await c.post('/api/invitations/' + inv1.data.id + '/accept')).status, 403);
  // 乙接受
  assert.equal((await b.post('/api/invitations/' + inv1.data.id + '/accept')).status, 200);
  // 邀请未注册邮箱（json 传输成功入 outbox）
  const inv2 = await captain.post('/api/teams/' + teamId + '/invite', { email: 'future@test.edu.cn', message: '欢迎加入' });
  assert.equal(inv2.status, 200, JSON.stringify(inv2.data));
  const inviteMail = mailer.outbox.filter(m => m.to === 'future@test.edu.cn').pop();
  assert.ok(inviteMail && /邀请你加入团队/.test(inviteMail.subject));
  // 撤回邀请
  assert.equal((await captain.post('/api/invitations/' + inv2.data.id + '/withdraw')).status, 200);
  // 再次邀请未注册邮箱并让该邮箱注册后接受
  const inv3 = await captain.post('/api/teams/' + teamId + '/invite', { email: 'future@test.edu.cn' });
  const future = await registerClient('future@test.edu.cn', '未来成员', 'Future12345');
  const pending = await future.get('/api/me/invitations');
  assert.ok(pending.data.some(i => i.id === inv3.data.id));
  // 团队上限 3 人：现有 2 人 + 待处理邀请 1 → 已满，不能继续邀请
  assert.equal((await captain.post('/api/teams/' + teamId + '/invite', { email: 'mem_c@test.edu.cn' })).status, 409);
  // future 接受后成员满 3
  assert.equal((await future.post('/api/invitations/' + inv3.data.id + '/accept')).status, 200);
  const detail = await captain.get('/api/teams/' + teamId);
  assert.equal(detail.data.members.length, 3);
  // 成员乙拒绝：先撤回 future 再拒绝场景略过；丙自己建队后不能被同一赛事重复加入
  const otherTeam = await c.post('/api/teams', { event_id: ctx.evTeam, name: '另一支队伍' });
  assert.equal(otherTeam.status, 200);
  // 解散另一队
  assert.equal((await c.post('/api/teams/' + otherTeam.data.team.id + '/disband')).status, 200);
  // 队长不能移除自己；队长不能退出；非队长可以退出
  assert.equal((await captain.post('/api/teams/' + teamId + '/members/' + captain.user.id + '/remove')).status, 400);
  assert.equal((await captain.post('/api/teams/' + teamId + '/leave')).status, 400);
  // 操作记录
  const logs = detail.data.logs.map(l => l.action);
  for (const a of ['team_created', 'invitation_sent', 'invitation_accepted', 'invitation_withdrawn']) assert.ok(logs.includes(a), '缺少团队操作记录 ' + a);
  // 丙邀请乙到自己队，乙已在其他队 → 接受时冲突
  const t2 = await c.post('/api/teams', { event_id: ctx.evTeam, name: '第三支队伍' });
  const invB = await c.post('/api/teams/' + t2.data.team.id + '/invite', { email: 'mem_b@test.edu.cn' });
  assert.equal(invB.status, 409); // 已加入同赛事其他团队，直接拦截
});

test('21 团队报名：仅队长提交、人数校验、成员快照与成员可见性', async () => {
  const captain = ctx.captain, b = ctx.memB, teamId = ctx.teamId;
  // 非队长不能创建团队报名
  const notCap = await b.post('/api/registrations', { event_id: ctx.evTeam, mode: 'internal' });
  assert.equal(notCap.status, 403);
  const created = await captain.post('/api/registrations', { event_id: ctx.evTeam, mode: 'internal' });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const rid = created.data.registration.id;
  assert.equal(created.data.registration.team_id, teamId);
  // 缺字段
  assert.equal((await captain.post('/api/registrations/' + rid + '/submit')).status, 400);
  await captain.patch('/api/registrations/' + rid, { form_data: { works: '无人机编队控制作品' } });
  const sub = await captain.post('/api/registrations/' + rid + '/submit');
  assert.equal(sub.status, 200, JSON.stringify(sub.data));
  assert.equal(sub.data.registration.status, 'pending_review');
  assert.equal(sub.data.members.length, 3);
  assert.ok(sub.data.members.every(m => m.name && m.email));
  // 团队成员都能在我的赛事中看到
  const mineB = await b.get('/api/me/registrations');
  assert.ok(mineB.data.some(r => r.id === rid && r.team_name === '低空先锋队'));
  // 已有待审核团队报名时，不能移除成员或解散团队
  assert.equal((await captain.post('/api/teams/' + teamId + '/members/' + b.user.id + '/remove')).status, 409);
  assert.equal((await captain.post('/api/teams/' + teamId + '/disband')).status, 409);
  // 团队成员不能同时在个人赛重复报名（若该赛事被配置为个人也不允许）
  const dupPersonal = await b.post('/api/registrations', { event_id: ctx.evTeam, mode: 'internal' });
  assert.ok([403, 409].includes(dupPersonal.status)); // 非队长不可报名；即使队长重复报名也会被重复校验拦截
  ctx.teamReg = rid;
});

/* ---------------- 10. 教师指导中心 ---------------- */
test('22 教师指导：邀请、接单前后隐私边界、指导记录与材料、终止后失权', async () => {
  const teacherEmail = 'teacher01@test.edu.cn';
  const teacher = await registerClient(teacherEmail, '指导教师王老师', 'Teach12345');
  grantRole(teacherEmail, 'teacher');
  const stu = await makePersonalStudent('noguide@test.edu.cn', '普通学生');
  // 非指导教师不能被邀请
  const badInvite = await ctx.captain.post('/api/teams/' + ctx.teamId + '/guidance', { teacher_email: 'noguide@test.edu.cn', message: 'invite' });
  assert.equal(badInvite.status, 400);
  const req = await ctx.captain.post('/api/teams/' + ctx.teamId + '/guidance', { teacher_email: teacherEmail, message: '请王老师指导我们的无人机编队项目' });
  assert.equal(req.status, 200, JSON.stringify(req.data));
  // 重复申请
  assert.equal((await ctx.captain.post('/api/teams/' + ctx.teamId + '/guidance', { teacher_email: teacherEmail })).status, 409);
  const list = await teacher.get('/api/teacher/guidance');
  assert.equal(list.status, 200);
  assert.equal(list.data.rows.length, 1);
  assert.equal(list.data.rows[0].status, 'pending');
  const gid = list.data.rows[0].id;
  ctx.gid = gid; ctx.teacher = teacher;
  // 接受前：教师看不到团队成员隐私资料
  const before = await teacher.get('/api/guidance/' + gid);
  assert.equal(before.status, 200);
  assert.equal(before.data.members.length, 0);
  assert.equal(before.data.guidance.status, 'pending');
  // 接受前不能写指导记录
  assert.equal((await teacher.post('/api/guidance/' + gid + '/records', { type: 'comment', content: '提前指导' })).status, 403);
  // 无关教师不能查看该指导关系
  const t2 = await registerClient('teacher02@test.edu.cn', '无关教师', 'Teach12345');
  grantRole('teacher02@test.edu.cn', 'teacher');
  assert.equal((await t2.get('/api/guidance/' + gid)).status, 403);
  ctx.teacher2 = t2;
  // 接受
  const acc = await teacher.post('/api/guidance/' + gid + '/respond', { action: 'accept', note: '很高兴指导大家' });
  assert.equal(acc.status, 200, JSON.stringify(acc.data));
  // 接受后可见团队成员（仅团队内成员，无无关学生）
  const after = await teacher.get('/api/guidance/' + gid);
  assert.equal(after.data.members.length, 3);
  assert.ok(!after.data.members.some(m => m.email === 'noguide@test.edu.cn'));
  assert.equal(after.data.permissions.can_write, true);
  // 写指导意见、进度、材料
  assert.equal((await teacher.post('/api/guidance/' + gid + '/records', { type: 'comment', title: '选题建议', content: '建议聚焦低空巡检场景' })).status, 200);
  const prog = await teacher.post('/api/guidance/' + gid + '/records', { type: 'progress', title: '第一次进度检查', content: '完成方案设计', progress: 40 });
  assert.equal(prog.status, 200, JSON.stringify(prog.data));
  assert.equal((await teacher.post('/api/guidance/' + gid + '/records', { type: 'progress', progress: 120 })).status, 400);
  const mat = await teacher.req('POST', '/api/guidance/' + gid + '/records/upload?name=' + encodeURIComponent('指导手册.pdf') + '&type=material&title=' + encodeURIComponent('参考手册') + '&content=' + encodeURIComponent('请阅读'), Buffer.from('%PDF-1.4 guide'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(mat.status, 200, JSON.stringify(mat.data));
  // 学生成员可查看记录与下载材料
  const stuView = await ctx.captain.get('/api/guidance/' + gid);
  assert.equal(stuView.data.records.length, 3);
  const fileRec = stuView.data.records.find(r => r.type === 'material');
  const dl = await ctx.captain.get('/api/guidance-files/' + fileRec.id);
  assert.equal(dl.status, 200);
  assert.ok(dl.data.includes('%PDF-1.4 guide'));
  // 无关学生不能查看
  const outsider = await makePersonalStudent('outsider@test.edu.cn', '无关学生');
  assert.equal((await outsider.get('/api/guidance/' + gid)).status, 403);
  assert.equal((await outsider.get('/api/guidance-files/' + fileRec.id)).status, 403);
  // 学生收到指导记录通知
  assert.ok(db.prepare("SELECT count(*) n FROM notifications WHERE user_id=? AND type='guidance_record'").get(ctx.captain.user.id).n >= 3);
  // 队长终止指导关系后教师失权
  assert.equal((await teacher.post('/api/guidance/' + gid + '/revoke')).status, 403);
  assert.equal((await ctx.captain.post('/api/guidance/' + gid + '/revoke')).status, 200);
  assert.equal((await teacher.get('/api/guidance/' + gid)).status, 403);
  assert.equal((await teacher.get('/api/guidance-files/' + fileRec.id)).status, 403);
});

/* ---------------- 11. 通知与邮件容错 ---------------- */
test('23 通知：已读、按设置抑制邮件、邮件异常不影响报名审核数据', async () => {
  const stu = await makePersonalStudent('notify01@test.edu.cn', '通知同学');
  const created = await stu.post('/api/registrations', { event_id: ctx.evPersonal, mode: 'internal' });
  const rid = created.data.registration.id;
  await stu.patch('/api/registrations/' + rid, { form_data: { project_name: '通知测试项目', track: '主赛道', agree: true } });
  await stu.post('/api/registrations/' + rid + '/submit');
  const nlist = await stu.get('/api/me/notifications');
  assert.ok(nlist.data.rows.some(n => n.type === 'registration_submitted'));
  assert.ok(nlist.data.rows.some(n => n.type === 'welcome'));
  // 全部已读
  const unreadBefore = db.prepare('SELECT count(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(stu.user.id).n;
  assert.ok(unreadBefore >= 2);
  assert.equal((await stu.post('/api/me/notifications/read-all')).status, 200);
  assert.equal(db.prepare('SELECT count(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(stu.user.id).n, 0);
  // 关闭邮件后审核结果不请求邮件
  await stu.put('/api/me/notification-settings', { email_enabled: 0 });
  await new Promise(r => setTimeout(r, 20));
  assert.equal((await ctx.staff.post('/api/review/registrations/' + rid, { action: 'approve', note: '同意' })).status, 200);
  const n1 = db.prepare("SELECT * FROM notifications WHERE user_id=? AND type='registration_result' ORDER BY id DESC LIMIT 1").get(stu.user.id);
  assert.equal(n1.email_status, 'not_requested');
  // 开启邮件但 SMTP 抛错：审核仍成功，邮件状态记为 failed 且记录原因
  await stu.put('/api/me/notification-settings', { email_enabled: 1 });
  const created2 = await stu.post('/api/registrations', { event_id: ctx.evTeam, mode: 'internal' });
  assert.equal(created2.status, 409); // 该赛事为团队赛，个人不能直接报名（需先组建团队并由队长提交）
  const ev2 = createEvent('V3-MAILFAIL', { title: '邮件失败容错赛事' }, { signup_mode: 'internal', team_allowed: false }, ctx.super.user.id);
  const r2 = await stu.post('/api/registrations', { event_id: ev2, mode: 'internal' });
  const rid2 = r2.data.registration.id;
  await stu.patch('/api/registrations/' + rid2, { form_data: {} });
  assert.equal((await stu.post('/api/registrations/' + rid2 + '/submit')).status, 200);
  const orig = mailer.sendMail;
  mailer.sendMail = async () => { throw new Error('模拟 SMTP 故障'); };
  try {
    const ap = await ctx.staff.post('/api/review/registrations/' + rid2, { action: 'approve', note: '通过' });
    assert.equal(ap.status, 200);
    assert.equal(db.prepare('SELECT status FROM competition_registrations WHERE id=?').get(rid2).status, 'approved');
    await NT.waitForEmails();
    const n2 = db.prepare("SELECT * FROM notifications WHERE user_id=? AND type='registration_result' AND content LIKE '%邮件失败容错%' ORDER BY id DESC LIMIT 1").get(stu.user.id);
    assert.equal(n2.email_status, 'failed');
    assert.match(n2.email_error, /模拟 SMTP 故障/);
  } finally { mailer.sendMail = orig; }
});

/* ---------------- 12. 获奖 ---------------- */
test('24 获奖：学生自填与管理员核验区分、证明材料访问控制、学院隔离', async () => {
  const stu = await makePersonalStudent('award01@test.edu.cn', '获奖同学', '计算机学院');
  const other = await makePersonalStudent('award02@test.edu.cn', '其他获奖同学', '计算机学院');
  const s = await stu.post('/api/me/awards', { title: '全国大学生数学建模竞赛', award_level: '国家级', award_name: '二等奖', remark: '2026 年参赛' });
  assert.equal(s.status, 200, JSON.stringify(s.data));
  let mine = await stu.get('/api/me/awards');
  assert.equal(mine.data[0].source, 'self');
  assert.equal(mine.data[0].status, 'self_reported');
  assert.match(mine.data[0].status_label, /自填/);
  // 上传证书
  const cert = await stu.req('POST', '/api/me/awards/' + s.data.id + '/certificate?name=' + encodeURIComponent('获奖证书.png'), Buffer.from('PNGDATA'), { 'Content-Type': 'application/octet-stream' });
  assert.equal(cert.status, 200, JSON.stringify(cert.data));
  // 其他同学看不到证书
  assert.equal((await other.get('/api/review/awards/' + s.data.id + '/certificate')).status, 403);
  // 学院管理员（绑定低空学院）不能核验计算机学院学生的获奖
  const listOut = await ctx.multi.get('/api/review/awards');
  assert.ok(!listOut.data.rows.some(a => a.id === s.data.id));
  assert.equal((await ctx.multi.post('/api/review/awards/' + s.data.id, { action: 'verify' })).status, 403);
  // 中心工作人员可核验
  const staffList = await ctx.staff.get('/api/review/awards?status=self_reported');
  assert.ok(staffList.data.rows.some(a => a.id === s.data.id && a.source === 'self'));
  const certDl = await ctx.staff.get('/api/review/awards/' + s.data.id + '/certificate');
  assert.equal(certDl.status, 200);
  const ver = await ctx.staff.post('/api/review/awards/' + s.data.id, { action: 'verify', note: '证书核对无误' });
  assert.equal(ver.status, 200);
  mine = await stu.get('/api/me/awards');
  assert.equal(mine.data[0].status, 'verified');
  assert.ok(mine.data[0].verified_at);
  // 已核验的获奖学生不能删除
  assert.equal((await stu.del('/api/me/awards/' + s.data.id)).status, 409);
  // 管理员直接录入 → source=admin, status=verified
  const adminAdd = await ctx.staff.post('/api/review/awards/create', { user_email: 'award01@test.edu.cn', title: '中国大学生计算机设计大赛', award_level: '国家级', award_name: '一等奖' });
  assert.equal(adminAdd.status, 200, JSON.stringify(adminAdd.data));
  mine = await stu.get('/api/me/awards');
  const adminAward = mine.data.find(a => a.id === adminAdd.data.id);
  assert.equal(adminAward.source, 'admin');
  assert.equal(adminAward.status, 'verified');
  // 学生删除自己可删除的自填记录
  const tmp = await stu.post('/api/me/awards', { title: '待删除记录' });
  assert.equal((await stu.del('/api/me/awards/' + tmp.data.id)).status, 200);
});

/* ---------------- 13. 管理后台：设置、时间变更、提醒、导出 ---------------- */
test('25 赛事时间变更通知与截止提醒（去重）', async () => {
  // 新建临近截止（2 天后）赛事，收藏 + 草稿各一名用户
  ctx.evSoon = createEvent('V3-SOON', { title: '临近截止赛事', signup_start: shiftDate(-2), signup_end: shiftDate(2) }, { signup_mode: 'internal', team_allowed: false }, ctx.super.user.id);
  const favUser = await makePersonalStudent('favsoon@test.edu.cn', '收藏同学');
  const draftUser = await makePersonalStudent('draftsoon@test.edu.cn', '草稿同学');
  await favUser.post('/api/events/' + ctx.evSoon + '/favorite');
  await draftUser.post('/api/registrations', { event_id: ctx.evSoon, mode: 'internal' });
  const r = await ctx.super.post('/api/admin/remind', { days: 3 });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.sent >= 2);
  // 同一天重复执行不重复提醒
  const r2 = await ctx.super.post('/api/admin/remind', { days: 3 });
  assert.equal(r2.data.sent, 0);
  await NT.waitForEmails();
  assert.ok(mailer.outbox.some(m => m.to === 'favsoon@test.edu.cn' && /报名截止提醒/.test(m.subject)));
  assert.ok(mailer.outbox.some(m => m.to === 'draftsoon@test.edu.cn' && /报名截止提醒/.test(m.subject)));
  // 时间变更：修改临近截止赛事日期 → 收藏/草稿/已报名用户收到通知
  const newEnd = shiftDate(6);
  const sch = await ctx.super.post('/api/admin/events/' + ctx.evSoon + '/schedule', { signup_start: shiftDate(-2), signup_end: newEnd });
  assert.equal(sch.status, 200, JSON.stringify(sch.data));
  assert.ok(sch.data.notified >= 2);
  const ev = await new Client().get('/api/events/' + ctx.evSoon);
  assert.equal(ev.data.signup_end, newEnd);
  assert.ok(db.prepare("SELECT count(*) n FROM notifications WHERE type='event_changed' AND event_id=?").get(ctx.evSoon).n >= 2);
  // 非法日期
  assert.equal((await ctx.super.post('/api/admin/events/' + ctx.evSoon + '/schedule', { signup_start: '2027-02-31', signup_end: newEnd })).status, 400);
  assert.equal((await ctx.stuA.post('/api/admin/events/' + ctx.evSoon + '/schedule', { signup_start: '', signup_end: '' })).status, 403);
});

test('26 报名数据导出 CSV：权限、学院隔离与审计', async () => {
  assert.equal((await ctx.stuA.get('/api/review/registrations/export')).status, 403);
  const all = await ctx.staff.get('/api/review/registrations/export');
  assert.equal(all.status, 200);
  assert.ok(all.headers.get('content-type').includes('text/csv'));
  assert.ok(all.data.includes('报名编号') && all.data.includes('报名甲'));
  assert.ok(all.data.includes('待审核') || all.data.includes('已完成'));
  assert.ok(db.prepare("SELECT count(*) n FROM audit_logs WHERE action='registration_exported' AND actor_user_id=?").get(ctx.staff.user.id).n >= 1);
  // 学院管理员（multi：绑定低空学院）只导出低空学院学生的报名
  const scoped = await ctx.multi.get('/api/review/registrations/export');
  assert.equal(scoped.status, 200);
  assert.ok(scoped.data.includes('低空同学'));
  assert.ok(!scoped.data.includes('报名甲'));
  ctx.collegeAdmin2 = await registerClient('emptycollege@test.edu.cn', '无绑定学院管理员', 'Admin12345');
  grantRole('emptycollege@test.edu.cn', 'college_admin', '不存在的学院');
  const none = await ctx.collegeAdmin2.get('/api/review/registrations/export');
  assert.equal(none.status, 200);
  assert.ok(!none.data.includes('低空同学') && !none.data.includes('报名甲'));
});

/* ---------------- 14. 工作台、用户管理、审计 ---------------- */
test('27 工作台总览按范围统计；用户停用/启用/解锁；审计日志权限', async () => {
  const ov = await ctx.staff.get('/api/review/overview');
  assert.equal(ov.status, 200);
  assert.equal(ov.data.scope, '全部学院');
  assert.ok(ov.data.registrations.total >= 3);
  assert.ok(typeof ov.data.registrations.pending_review === 'number');
  const ov2 = await ctx.multi.get('/api/review/overview');
  assert.equal(ov2.status, 200);
  assert.equal(ov2.data.scope, '低空技术与电子信息学院');
  assert.ok(!ov2.data.registrations.hasOwnProperty('x'));
  assert.equal((await ctx.stuA.get('/api/review/overview')).status, 403);
  // 审计日志：学生/工作人员不可看，超管与负责人可看
  assert.equal((await ctx.stuA.get('/api/admin/audit')).status, 403);
  assert.equal((await ctx.staff.get('/api/admin/audit')).status, 403);
  const au = await ctx.super.get('/api/admin/audit?limit=200');
  assert.equal(au.status, 200);
  assert.ok(au.data.rows.some(r => r.action === 'registration_approve' && r.old_state === 'pending_review' && r.new_state === 'approved'));
  assert.ok(au.data.rows.some(r => r.action === 'role_approve'));
  // 用户管理仅超管
  assert.equal((await ctx.staff.get('/api/admin/users')).status, 403);
  const users = await ctx.super.get('/api/admin/users?q=stu01');
  assert.equal(users.status, 200);
  const target = users.data.rows.find(u => u.email === 'stu01@test.edu.cn');
  // 停用 → 现有会话立即失效、无法登录
  const victim = new Client();
  AU.resetIpRate();
  assert.equal((await victim.post('/api/auth/login', { email: 'stu01@test.edu.cn', password: 'Test12345' })).status, 200);
  const dis = await ctx.super.post('/api/admin/users/' + target.id + '/status', { status: 'disabled' });
  assert.equal(dis.status, 200);
  assert.equal((await victim.get('/api/me')).data.user, null);
  assert.equal((await new Client().post('/api/auth/login', { email: 'stu01@test.edu.cn', password: 'Test12345' })).status, 403);
  // 启用
  assert.equal((await ctx.super.post('/api/admin/users/' + target.id + '/status', { status: 'active' })).status, 200);
  assert.equal((await new Client().post('/api/auth/login', { email: 'stu01@test.edu.cn', password: 'Test12345' })).status, 200);
  // 不能停用自己
  assert.equal((await ctx.super.post('/api/admin/users/' + ctx.super.user.id + '/status', { status: 'disabled' })).status, 400);
  // 解锁：手动锁定后解锁
  db.prepare("UPDATE users SET failed_login_count=5, locked_until=datetime('now','+15 minutes') WHERE id=?").run(target.id);
  AU.resetIpRate();
  assert.equal((await new Client().post('/api/auth/login', { email: 'stu01@test.edu.cn', password: 'Test12345' })).status, 423);
  assert.equal((await ctx.super.post('/api/admin/users/' + target.id + '/unlock')).status, 200);
  assert.equal((await new Client().post('/api/auth/login', { email: 'stu01@test.edu.cn', password: 'Test12345' })).status, 200);
  // 超管核验学籍资料 → 已核验（先由本人补全学号与学院）
  const stuClient = new Client();
  assert.equal((await stuClient.post('/api/auth/login', { email: 'stu01@test.edu.cn', password: 'Test12345' })).status, 200);
  assert.equal((await stuClient.patch('/api/me/profile', { student_no: '20260000', college: '计算机学院', major: '软件工程' })).status, 200);
  const ver = await ctx.super.post('/api/admin/users/' + target.id + '/verify-profile', { note: '学籍系统核对' });
  assert.equal(ver.status, 200);
  assert.equal(db.prepare('SELECT verify_status FROM user_profiles WHERE user_id=?').get(target.id).verify_status, '已核验');
});

/* ---------------- 15. 安全测试 ---------------- */
test('28 CSRF、跨站来源、SQL 注入与 XSS 输入处理', async () => {
  const stu = ctx.stuA;
  // 缺少 CSRF 令牌的写请求被拒绝
  const noCsrf = await stu.req('POST', '/api/teams', { event_id: ctx.evTeam, name: 'CSRF队' }, { 'X-CSRF-Token': '', __noCsrf: true });
  assert.equal(noCsrf.status, 403);
  assert.match(noCsrf.data.error, /CSRF/);
  // 错误的 CSRF 令牌
  const wrongCsrf = await stu.req('POST', '/api/teams', { event_id: ctx.evTeam, name: 'CSRF队' }, { 'X-CSRF-Token': 'wrong', __noCsrf: true });
  assert.equal(wrongCsrf.status, 403);
  // 跨站 Origin 被拒绝
  const cross = await stu.req('POST', '/api/events/' + ctx.evPersonal + '/favorite', {}, { Origin: 'https://evil.example.com' });
  assert.equal(cross.status, 403);
  // 未登录访问受保护接口
  assert.equal((await new Client().get('/api/me/registrations')).status, 401);
  assert.equal((await new Client().get('/api/me/notifications')).status, 401);
  // SQL 注入式搜索参数不报错、不泄露数据
  const inj = await new Client().get('/api/events?q=' + encodeURIComponent("' OR 1=1 --"));
  assert.equal(inj.status, 200);
  assert.equal(inj.data.length, 0);
  const inj2 = await ctx.staff.get('/api/review/registrations?q=' + encodeURIComponent("%' OR '1'='1"));
  assert.equal(inj2.status, 200);
  assert.equal(inj2.data.rows.length, 0);
  // XSS 负载作为普通文本保存与返回，不破坏数据库
  const xss = await ctx.stuA.post('/api/registrations', { event_id: ctx.evExternal, mode: 'external' });
  assert.equal(xss.status, 200);
  const upd = await ctx.stuA.patch('/api/registrations/' + xss.data.registration.id, { form_data: { note: '<img src=x onerror=alert(1)>' } });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.registration.form_data.note, '<img src=x onerror=alert(1)>');
  // 隐藏信息不泄露：普通用户拿不到密码哈希等字段
  const me = await stu.get('/api/me');
  assert.ok(!JSON.stringify(me.data).includes('password_hash'));
  assert.ok(!JSON.stringify(me.data).includes('$scrypt'));
});

/* ---------------- 16. 真实 SMTP 协议发送测试 ---------------- */
test('29 SMTP 真实协议发送：本地模拟 SMTP 服务器收到验证码邮件', async () => {
  const received = [];
  const smtpServer = net.createServer(socket => {
    socket.setEncoding('utf8');
    let buf = '', inData = false, dataBuf = '', authStep = 0;
    socket.write('220 mock-smtp ESMTP\r\n');
    socket.on('data', chunk => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx); buf = buf.slice(idx + 2);
        if (inData) {
          if (line === '.') { inData = false; received.push(dataBuf); dataBuf = ''; socket.write('250 OK queued\r\n'); }
          else dataBuf += line + '\n';
          continue;
        }
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) socket.write('250-mock-smtp\r\n250 AUTH PLAIN LOGIN\r\n');
        else if (cmd.startsWith('AUTH PLAIN')) socket.write('235 Authentication successful\r\n');
        else if (cmd.startsWith('AUTH LOGIN')) { authStep = 1; socket.write('334 VXNlcm5hbWU6\r\n'); }
        else if (authStep === 1) { authStep = 2; socket.write('334 UGFzc3dvcmQ6\r\n'); }
        else if (authStep === 2) { authStep = 0; socket.write('235 Authentication successful\r\n'); }
        else if (cmd.startsWith('MAIL FROM') || cmd.startsWith('RCPT TO')) socket.write('250 OK\r\n');
        else if (cmd === 'DATA') { inData = true; socket.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 Bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise(r => smtpServer.listen(0, '127.0.0.1', r));
  const port = smtpServer.address().port;
  const saved = { ...process.env };
  try {
    process.env.MAIL_TRANSPORT = '';
    process.env.SMTP_HOST = '127.0.0.1';
    process.env.SMTP_PORT = String(port);
    process.env.SMTP_SECURE = 'false';
    process.env.SMTP_USER = 'mailer@test.edu.cn';
    process.env.SMTP_PASS = 'auth-code';
    process.env.MAIL_FROM = 'mailer@test.edu.cn';
    process.env.SMTP_REJECT_UNAUTHORIZED = 'false';
    mailer.resetTransport();
    const email = 'smtp01@test.edu.cn';
    clearCooldown(email);
    const c = new Client();
    // 记录本次发出的邮件正文（仍走真实 SMTP 协议发送），以便从正文读取验证码完成注册
    const realSend = mailer.sendMail; let captured = '';
    mailer.sendMail = async (m) => { captured = m.text; return realSend(m); };
    let r;
    try { r = await c.post('/api/auth/send-code', { email, purpose: 'register' }); } finally { mailer.sendMail = realSend; }
    assert.equal(r.status, 200, JSON.stringify(r.data));
    for (let i = 0; i < 50 && !received.length; i++) await new Promise(res => setTimeout(res, 20));
    assert.equal(received.length, 1);
    assert.ok(received[0].includes('Subject:') && received[0].includes('mock-smtp') === false);
    // 使用邮件正文中的验证码完成注册
    const smtpCode = captured.match(/验证码为：(\d{6})/)[1];
    const ok = await c.post('/api/auth/register', { email, code: smtpCode, password: 'Smtp12345', name: 'SMTP注册' });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.ok(db.prepare('SELECT id FROM users WHERE email=?').get(email));
    // SMTP 连接失败时返回真实错误提示，且不留下可用验证码
    process.env.SMTP_PORT = '1';
    mailer.resetTransport();
    const email2 = 'smtp02@test.edu.cn';
    const fail = await new Client().post('/api/auth/send-code', { email: email2, purpose: 'register' });
    assert.equal(fail.status, 502);
    assert.match(fail.data.error, /验证码邮件发送失败/);
    assert.equal(db.prepare('SELECT count(*) n FROM email_verifications WHERE email=?').get(email2).n, 0);
  } finally {
    for (const k of ['MAIL_TRANSPORT', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM', 'SMTP_REJECT_UNAUTHORIZED']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
    mailer.resetTransport();
    await new Promise(r => smtpServer.close(r));
  }
});

/* ---------------- 17. 数据库约束与迁移 ---------------- */
test('30 数据库：18+ 业务表齐全、外键/唯一约束/索引/迁移记录', async () => {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['users', 'user_profiles', 'roles', 'permissions', 'user_roles', 'email_verifications', 'teams', 'team_members', 'team_invitations',
    'competition_registrations', 'registration_members', 'registration_attachments', 'teacher_guidance', 'guidance_records', 'user_favorites',
    'notifications', 'notification_settings', 'awards', 'audit_logs', 'event_settings']) {
    assert.ok(tables.includes(t), '缺少数据表 ' + t);
  }
  // V2 原有表仍保留（数据兼容）
  for (const t of ['events', 'schedules', 'categories', 'sources', 'revisions', 'highlights']) assert.ok(tables.includes(t), '缺少 V2 表 ' + t);
  // 唯一约束：同一用户同一角色只有一条记录
  const uid = ctx.stuA.user.id;
  assert.throws(() => db.prepare("INSERT INTO user_roles(user_id,role_id,status) VALUES (?,1,'approved')").run(uid));
  // 外键约束：不存在的用户无法写入资料
  assert.throws(() => db.prepare("INSERT INTO user_profiles(user_id) VALUES (999999)").run());
  // 防重复报名部分唯一索引
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name IN ('uq_reg_event_user','uq_reg_event_team')").all().map(r => r.name);
  assert.deepEqual(idx.sort(), ['uq_reg_event_team', 'uq_reg_event_user']);
  // 迁移记录
  assert.ok(db.prepare('SELECT * FROM schema_migrations WHERE version=3').get());
  // 角色权限种子完整（V7.0 在 V5.0 8 角色 / 43 权限基础上扩展为 10 角色 / 53 权限，超级管理员保留 43 项学校业务权限）
  const roleCount = db.prepare('SELECT count(*) n FROM roles').get().n;
  const permCount = db.prepare('SELECT count(*) n FROM permissions').get().n;
  assert.equal(roleCount, 10);
  assert.equal(permCount, 53);
  const superPerms = db.prepare("SELECT count(*) n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id WHERE r.code='super_admin'").get().n;
  assert.equal(superPerms, 43);
});