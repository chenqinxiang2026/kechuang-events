// V7.0 自动化测试：多高校租户管理、学校独立空间、软件授权与平台运营
// 真实 HTTP 接口 + 真实 SQLite 内存库；覆盖迁移、角色权限、平台/学校后台、授权状态机、模块开关、域名、统一认证预留、数据同步、跨校隔离、AI 数据隔离与前端资源安全
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v7-test-'));
const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v7-backup-'));
process.env.EVENT_DB = ':memory:';
process.env.MAIL_TRANSPORT = 'json';
process.env.V3_UPLOAD_DIR = uploadDir;
process.env.V3_BACKUP_DIR = backupDir;
process.env.VERIFY_PEPPER = 'test-pepper-v7';
process.env.V7_SECRET_KEY = 'test-v7-secret-key-please-change';
process.env.V7_DOMAIN_VERIFY_BYPASS = '1';
process.env.APP_BASE_URL = 'http://127.0.0.1:3100';
process.env.CODE_IP_HOURLY_LIMIT = '100000';
process.env.LOGIN_IP_LIMIT = '100000';

const { server } = require('../server/app.cjs');
const { db, v2 } = require('../server/db.cjs');
const mailer = require('../server/mailer.cjs');
const U = require('../server/util.cjs');
const C = require('../server/constants.cjs');
const TEN = require('../server/tenant.cjs');
const PLAT = require('../server/platform.cjs');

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
    if (this.csrf && method !== 'GET' && !('x-csrf-token' in h) && !('X-CSRF-Token' in h)) h['X-CSRF-Token'] = this.csrf;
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
  get(url, headers) { return this.req('GET', url, undefined, headers); }
  post(url, body, headers) { return this.req('POST', url, body ?? {}, headers); }
  put(url, body, headers) { return this.req('PUT', url, body ?? {}, headers); }
  patch(url, body, headers) { return this.req('PATCH', url, body ?? {}, headers); }
  del(url) { return this.req('DELETE', url); }
}
async function registerClient(email, name = '测试用户', password = 'Test12345', schoolCode = '') {
  const c = new Client();
  let r = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await c.post('/api/auth/register', { email, code: lastCode(email), password, name, schoolCode });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c.user = r.data.user;
  return c;
}
async function registerExpectFail(email, name, schoolCode) {
  const c = new Client();
  const r1 = await c.post('/api/auth/send-code', { email, purpose: 'register' });
  assert.equal(r1.status, 200, JSON.stringify(r1.data));
  return c.post('/api/auth/register', { email, code: lastCode(email), password: 'Test12345', name, schoolCode });
}
function grantLegacy(email, roleCode) {
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  const role = db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode);
  db.prepare(`INSERT INTO user_roles(user_id,role_id,status,review_note,reviewed_at) VALUES (?,?,'approved','测试授予',datetime('now'))
    ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved'`).run(u.id, role.id);
}
async function loginClient(email, password = 'Test12345') {
  const c = new Client();
  const r = await c.post('/api/auth/login', { email, password });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c.user = r.data.user;
  return c;
}
// 自定义 Host 请求（fetch 禁止覆盖 Host 头，用 http.request 验证域名租户解析）
function hostGet(urlPath, host) {
  return new Promise((resolve, reject) => {
    const http = require('node:http');
    const u = new URL(base);
    const req = http.request({ hostname: u.hostname, port: u.port, path: urlPath, method: 'GET', headers: { Host: host } }, res => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => { let data; try { data = JSON.parse(buf); } catch { data = buf; } resolve({ status: res.statusCode, data, headers: res.headers }); });
    });
    req.on('error', reject); req.end();
  });
}
function errCode(r) { return (r.data && (r.data.error && r.data.error.code || r.data.code)) || ''; }
function errMsg(r) { const e = r.data && r.data.error; return (e && (e.message || e)) || (r.data && r.data.message) || JSON.stringify(r.data || ''); }
function dbUser(email) { return db.prepare('SELECT * FROM users WHERE email=?').get(email); }

test.before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  ctx.anon = new Client();
  ctx.platform = await registerClient('platform@v7.test', '平台超级管理员');
  grantLegacy('platform@v7.test', 'platform_admin');
  let r = await ctx.platform.get('/api/me');
  assert.ok(r.data.user.permissions.includes('platform.manage'));
  ctx.studentDefault = await registerClient('default.stu@v7.test', '默认学校学生');
});

test.after(async () => {
  await new Promise(r => server.close(r));
  try { db.close(); } catch {}
  try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch {}
});

/* ---------------- 01 基线：V7 迁移与角色权限 ---------------- */
test('01 基线：V7 迁移 version=7、新增数据表与视图、10 角色 53 权限、平台/学校管理员权限边界', async () => {
  const meta = await ctx.anon.get('/api/meta');
  assert.equal(meta.status, 200);
  assert.equal(meta.data.version, '7.0.0');
  const mig = db.prepare('SELECT * FROM schema_migrations WHERE version=7').get();
  assert.ok(mig, '缺少 V7 schema_migrations 记录');
  assert.match(mig.name, /v7\.0/);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name);
  for (const t of ['school_branding', 'school_domains', 'school_modules', 'school_licenses', 'school_license_records', 'school_integrations', 'school_sync_jobs', 'school_sync_schedules', 'school_onboarding', 'platform_settings', 'ai_usage_logs', 'preparation_plans', 'knowledge_documents']) assert.ok(tables.includes(t), '缺少 V7 数据表 ' + t);
  const views = db.prepare("SELECT name FROM sqlite_master WHERE type='view'").all().map(r => r.name);
  for (const v of ['school_settings', 'school_admins', 'school_members', 'school_audit_logs', 'award_records']) assert.ok(views.includes(v), '缺少视图 ' + v);
  for (const t of ['notifications', 'registration_attachments', 'guidance_records']) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
    assert.ok(cols.includes('school_id'), t + ' 缺少 school_id');
  }
  assert.equal(db.prepare('SELECT count(*) n FROM roles').get().n, 10);
  assert.equal(db.prepare('SELECT count(*) n FROM permissions').get().n, 53);
  assert.equal(C.ROLE_PERMISSIONS.super_admin.length, 43);
  assert.ok(!C.ROLE_PERMISSIONS.super_admin.includes('platform.manage'));
  assert.ok(!C.ROLE_PERMISSIONS.super_admin.includes('license.manage'));
  assert.ok(!C.ROLE_PERMISSIONS.super_admin.includes('school.settings'));
  assert.ok(C.ROLE_PERMISSIONS.platform_admin.every(p => !p.startsWith('user.') && !p.startsWith('profile.') && !p.startsWith('registration.') && !p.startsWith('school.')));
  assert.ok(C.ROLE_PERMISSIONS.school_admin.includes('school.settings') && C.ROLE_PERMISSIONS.school_admin.includes('school.license.view'));
  // 默认学校具备初始化品牌/模块/开通数据
  const s1 = db.prepare('SELECT * FROM schools WHERE id=1').get();
  assert.ok(s1 && s1.is_default === 1);
  assert.equal(db.prepare('SELECT count(*) n FROM school_modules WHERE school_id=1').get().n, C.SCHOOL_MODULES.length);
  assert.ok(db.prepare('SELECT 1 FROM school_branding WHERE school_id=1').get());
  assert.ok(db.prepare('SELECT 1 FROM school_onboarding WHERE school_id=1').get());
});

/* ---------------- 02 平台后台访问控制 ---------------- */
test('02 平台后台权限：平台超管可访问平台接口，普通学生 / 超级管理员 / 学校业务接口被拒绝', async () => {
  const ov = await ctx.platform.get('/api/platform/overview');
  assert.equal(ov.status, 200, errMsg(ov));
  assert.ok(ov.data.total.schools >= 1);
  const st = await ctx.platform.get('/api/platform/stats');
  assert.equal(st.status, 200, errMsg(st));
  assert.match(st.data.note, /不展示任何学生个人信息/);
  assert.ok(Array.isArray(st.data.totals ? [st.data.totals] : null));
  // 平台管理员不默认拥有学校内部业务权限
  for (const [m, url, body] of [['GET', '/api/admin/users'], ['GET', '/api/me/registrations'], ['GET', '/api/school/overview'], ['POST', '/api/ai/preparation-plans', { title: 'x', goal: 'y' }], ['GET', '/api/org/colleges']]) {
    const r = await ctx.platform.req(m, url, body);
    assert.equal(r.status, 403, m + ' ' + url + ' 应被拒绝，实际 ' + r.status + ' ' + errMsg(r));
  }
  // 学生不能访问平台后台
  for (const url of ['/api/platform/overview', '/api/platform/schools', '/api/platform/licenses', '/api/platform/sync-jobs', '/api/platform/audit-logs', '/api/platform/settings']) {
    const r = await ctx.studentDefault.get(url);
    assert.equal(r.status, 403, url + ' 应拒绝学生，实际 ' + r.status);
  }
  // 默认学校超级管理员（历史兼容）不自动拥有平台权限
  const superC = await registerClient('super-v7@v7.test', '超级管理员');
  grantLegacy('super-v7@v7.test', 'super_admin');
  ctx.super = superC;
  const sus = await superC.get('/api/platform/overview');
  assert.equal(sus.status, 403);
  assert.equal((await superC.put('/api/platform/schools/1/modules', { modules: [{ code: 'events_hall', enabled: false }] })).status, 403);
  assert.equal((await superC.get('/api/admin/users')).status, 200);
});

/* ---------------- 03 平台全局设置 ---------------- */
test('03 平台全局设置：查询与更新、格式校验、操作审计', async () => {
  let r = await ctx.platform.get('/api/platform/settings');
  assert.equal(r.status, 200, errMsg(r));
  assert.ok(r.data.settings.base_domain);
  const g = r.data.settings;
  r = await ctx.platform.put('/api/platform/settings', { platform_name: '多高校科创赛事平台', base_domain: 'kc.v7.test', support_email: 'support@v7.test', default_trial_days: 15, license_expiring_days: 10 });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.settings.platform_name, '多高校科创赛事平台');
  assert.equal(r.data.settings.base_domain, 'kc.v7.test');
  assert.equal(r.data.settings.default_trial_days, 15);
  assert.equal((await ctx.platform.put('/api/platform/settings', { base_domain: 'http://bad domain' })).status, 400);
  assert.equal((await ctx.platform.put('/api/platform/settings', { default_trial_days: 0 })).status, 400);
  assert.equal((await ctx.platform.put('/api/platform/settings', {})).status, 400);
  // 学生不能修改
  assert.equal((await ctx.studentDefault.put('/api/platform/settings', { platform_name: 'hack' })).status, 403);
  const audits = await ctx.platform.get('/api/platform/audit-logs');
  assert.equal(audits.status, 200);
  assert.ok(audits.data.rows.some(a => a.action === 'platform_settings_updated'));
});

/* ---------------- 04 学校开通、管理员分配、品牌与数据隔离自检 ---------------- */
test('04 多租户开通：创建学校自动生成试用授权、分配学校管理员、品牌配置与 Logo 上传、隔离自检与完成开通', async () => {
  // 创建学校 A
  let r = await ctx.platform.post('/api/platform/schools', { name: '测试科技大学A', code: 'v7a', short_name: '科大A', region: '广东东莞', contact_email: 'a@v7.test', intro: 'A 校简介', max_users: 500, max_colleges: 30 });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.school.code, 'V7A');
  assert.equal(r.data.school.entry_path, '/s/v7a');
  assert.equal(r.data.school.subdomain, 'v7a.kc.v7.test');
  ctx.schoolA = r.data.id;
  // 重复代码拒绝
  assert.equal((await ctx.platform.post('/api/platform/schools', { name: '重复学校', code: 'V7A' })).status, 409);
  // 默认生成试用授权（平台试用天数为 15）
  let det = await ctx.platform.get('/api/platform/schools/' + ctx.schoolA);
  assert.equal(det.status, 200, errMsg(det));
  assert.equal(det.data.licenses.length, 1);
  const trial = det.data.licenses[0];
  assert.equal(trial.license_type, 'trial');
  assert.match(trial.license_no, /^LIC-\d{8}-[0-9A-F]{6}$/);
  assert.equal(trial.effective_status, 'active');
  assert.equal(trial.start_date, U.todayCN());
  assert.equal(trial.end_date, shiftDate(15));
  assert.ok(trial.feature_scope.includes('all'));
  assert.equal(det.data.onboarding.status, 'in_progress');
  assert.equal(det.data.onboarding.steps.school_created, true);
  assert.equal(det.data.onboarding.steps.tenant_created, true);
  assert.equal(det.data.onboarding.steps.admin_assigned, false);
  // 未完成必填步骤时不可完成开通
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/onboarding/complete', {});
  assert.equal(r.status, 400);
  assert.equal(errCode(r), 'ONBOARDING_INCOMPLETE');
  // 分配学校管理员（新邮箱自动开账号）
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/admins', { email: 'admina@v7.test', name: 'A校管理员', password: 'AdminA12345' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.created, true);
  ctx.adminAId = r.data.user_id;
  // 已开通，若再用另一学校同邮箱应冲突（属于其他学校）
  assert.equal(dbUser('admina@v7.test').school_id, ctx.schoolA);
  // 学校管理员登录并访问学校后台
  ctx.adminA = await loginClient('admina@v7.test', 'AdminA12345');
  const me = await ctx.adminA.get('/api/me');
  assert.ok(me.data.user.roles.includes('school_admin'));
  assert.equal(me.data.user.school_id, ctx.schoolA);
  assert.ok(me.data.user.permissions.includes('school.settings'));
  assert.ok(!me.data.user.permissions.includes('platform.manage'));
  // 普通学生注册时指定 schoolCode 进入学校 A；未知 schoolCode 拒绝
  assert.ok([400, 404].includes((await registerExpectFail('badcode@v7.test', '代码错误', 'NO_SUCH')).status));
  ctx.studentA = await registerClient('studentA@v7.test', '竞赛学生甲', 'Test12345', 'v7a');
  assert.equal(dbUser('studentA@v7.test').school_id, ctx.schoolA);
  // 学校概览/授权查看仅本校
  r = await ctx.adminA.get('/api/school/overview');
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.school.code, 'V7A');
  assert.ok(r.data.stats.users >= 2);
  r = await ctx.adminA.get('/api/school/license');
  assert.equal(r.status, 200);
  assert.equal(r.data.license.type || r.data.license.license_type, 'trial');
  assert.ok(r.data.rules.length >= 2);
  // 品牌配置：非法颜色拒绝，合法配置保存并同步学校基础信息
  assert.equal((await ctx.adminA.put('/api/school/branding', { primary_color: 'red' })).status, 400);
  r = await ctx.adminA.put('/api/school/branding', {
    name: '测试科技大学A（品牌）', short_name: '科大A', region: '广东东莞', contact_email: 'brand@v7.test', contact_phone: '0769-1234567', intro: 'A 校品牌简介',
    english_name: 'Test University A', platform_name: '科大A科创赛事', primary_color: '#1a4fd6', secondary_color: '#0fa39a',
    hero_title: 'A 校科创赛事中心', hero_subtitle: '敢闯会创，赛出未来', footer_text: 'A 校 footer',
    homepage: { show_events: true, show_announcements: true, show_stats: true, banner_text: '校赛报名进行中', contact_note: '联系创新创业学院', quick_links: [{ label: '官网', url: 'https://example.edu.cn' }, { label: 'bad', url: 'javascript:alert(1)' }] }
  });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.branding.primary_color, '#1a4fd6');
  assert.equal(r.data.branding.homepage.banner_text, '校赛报名进行中');
  assert.equal(r.data.branding.homepage.quick_links.length, 1);
  assert.equal((await ctx.adminA.put('/api/school/branding', { homepage: { banner_text: 'x'.repeat(121) } })).status, 400);
  // Logo 上传：非法格式拒绝；合法 PNG 保存且公开 Logo 可访问
  r = await ctx.adminA.req('POST', '/api/school/logo?name=a.txt&mime=text/plain', Buffer.from('hello'));
  assert.equal(r.status, 400);
  r = await ctx.adminA.req('POST', '/api/school/logo?name=fake.png&mime=image/png', Buffer.from('not a png'));
  assert.equal(r.status, 400);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');
  r = await ctx.adminA.req('POST', '/api/school/logo?name=logo.png&mime=image/png', png);
  assert.equal(r.status, 200, errMsg(r));
  assert.match(r.data.logo_url, /\/api\/public\/schools\/V7A\/logo\?v=/);
  const pubLogo = await ctx.anon.get(r.data.logo_url);
  assert.equal(pubLogo.status, 200);
  assert.match(pubLogo.headers.get('content-type') || '', /image\/png/);
  // 品牌配置后保留已上传 Logo（未传 logo_url 不清空）
  r = await ctx.adminA.put('/api/school/branding', { hero_title: 'A 校独立空间' });
  assert.equal(r.status, 200);
  assert.match(r.data.branding.logo_url, /\/api\/public\/schools\/V7A\/logo\?v=/);
  // 公开学校信息
  const pub = await ctx.anon.get('/api/public/schools/V7A');
  assert.equal(pub.status, 200);
  assert.equal(pub.data.school.name, '测试科技大学A（品牌）');
  assert.equal(pub.data.school.branding.primary_color, '#1a4fd6');
  assert.equal(pub.data.school.branding.hero_title, 'A 校独立空间');
  assert.equal(pub.data.school.license_ok, true);
  assert.ok(pub.data.school.stats.users >= 2);
  assert.equal((await ctx.anon.get('/api/public/schools/NOPE')).status, 404);
  // 隔离检查 + 完成开通
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/onboarding/check-isolation', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.passed, true, JSON.stringify(r.data.checks));
  assert.equal(r.data.checks.length, 9);
  det = await ctx.platform.get('/api/platform/schools/' + ctx.schoolA);
  assert.equal(det.data.onboarding.steps.isolation_checked, true);
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/onboarding/complete', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.onboarding.status, 'completed');
  // 撤销后再分配学校管理员（已有账号直接授予）
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/admins', { email: 'admina@v7.test' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.created, false);
});

/* ---------------- 05 学校独立空间：域名、入口与停用 ---------------- */
test('05 学校独立空间：域名添加/验证/主域名/Host 解析、/s/:code 入口、学校停用拦截', async () => {
  // 子域名自动通过（测试环境 V7_DOMAIN_VERIFY_BYPASS=1）
  let r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/domains', { domain_type: 'subdomain' });
  assert.equal(r.status, 200, errMsg(r));
  const sub = r.data.domain;
  assert.equal(sub.domain, 'v7a.kc.v7.test');
  assert.equal(sub.status, 'pending');
  assert.equal(sub.is_primary, 1);
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/domains/' + sub.id + '/verify', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.domain.status, 'verified');
  // 自定义域名
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/domains', { domain_type: 'custom', domain: 'kc.v7a.edu.cn' });
  assert.equal(r.status, 200, errMsg(r));
  const cus = r.data.domain;
  assert.ok(cus.verification_token);
  // 未验证前 Host 解析不到
  let t = await hostGet('/api/public/tenant', 'kc.v7a.edu.cn');
  assert.equal(t.status, 200);
  assert.equal(t.data.school, null);
  // 重复域名冲突
  assert.equal((await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/domains', { domain_type: 'custom', domain: 'kc.v7a.edu.cn' })).status, 409);
  // 验证并设为主域名
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/domains/' + cus.id + '/verify', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.domain.status, 'verified');
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolA + '/domains/' + cus.id + '/primary', {});
  assert.equal(r.status, 200, errMsg(r));
  t = await hostGet('/api/public/tenant', 'kc.v7a.edu.cn:3100');
  assert.equal(t.data.school.code, 'V7A');
  assert.equal(t.data.source, 'host');
  t = await hostGet('/api/public/tenant', 'v7a.kc.v7.test');
  assert.equal(t.data.school.code, 'V7A');
  t = await hostGet('/api/public/tenant', 'unknown.example.com');
  assert.equal(t.data.school, null);
  // 按需解析函数直接验证 Host 归一化
  assert.equal(TEN.findPublicSchoolByHost('KC.V7A.EDU.CN:8443').code, 'V7A');
  assert.equal(TEN.findPublicSchoolByHost('unknown.example.com'), null);
  // 查询参数解析（公开接口兼容）
  t = await ctx.anon.get('/api/public/tenant?school_code=V7A');
  assert.equal(t.data.school.code, 'V7A');
  assert.equal(t.data.source, 'query');
  // 路径入口：/s/v7a 返回学校独立空间 HTML，/api/events?school_code= 只返回本校可见赛事
  const page = await ctx.anon.get('/s/v7a');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
  assert.match(page.data, /school\.js/);
  const ev = await ctx.anon.get('/api/events?school_code=V7A');
  assert.equal(ev.status, 200, errMsg(ev));
  // 创建学校 B 并分配管理员
  r = await ctx.platform.post('/api/platform/schools', { name: '测试理工学院B', code: 'V7B' });
  assert.equal(r.status, 200, errMsg(r));
  ctx.schoolB = r.data.id;
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolB + '/admins', { email: 'adminb@v7.test', name: 'B校管理员', password: 'AdminB12345' });
  assert.equal(r.status, 200, errMsg(r));
  ctx.adminBId = r.data.user_id;
  ctx.adminB = await loginClient('adminb@v7.test', 'AdminB12345');
  ctx.studentB = await registerClient('studentB@v7.test', '竞赛学生乙', 'Test12345', 'V7B');
  assert.equal(dbUser('studentB@v7.test').school_id, ctx.schoolB);
  // 停用学校 B：登录拦截、公开空间不可访问、恢复后可登录
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolB + '/status', { status: 'disabled' });
  assert.equal(r.status, 200, errMsg(r));
  const cB = new Client();
  r = await cB.post('/api/auth/login', { email: 'studentB@v7.test', password: 'Test12345' });
  assert.equal(r.status, 403);
  assert.equal(errCode(r), 'SCHOOL_DISABLED');
  assert.equal((await ctx.anon.get('/api/public/schools/V7B')).status, 404);
  assert.equal((await ctx.anon.get('/api/public/schools/V7A/announcements')).status, 200);
  // 默认学校不可停用
  assert.equal((await ctx.platform.post('/api/platform/schools/1/status', { status: 'disabled' })).status, 400);
  r = await ctx.platform.post('/api/platform/schools/' + ctx.schoolB + '/status', { status: 'active' });
  assert.equal(r.status, 200);
  r = await cB.post('/api/auth/login', { email: 'studentB@v7.test', password: 'Test12345' });
  assert.equal(r.status, 200, errMsg(r));
});

/* ---------------- 06 软件授权状态机、业务拦截与上限 ---------------- */
test('06 软件授权：冲突保护、编辑、延长、暂停/恢复/终止、过期/待开通拦截、新增授权、用户/学院上限', async () => {
  const A = ctx.schoolA;
  let lic = (await ctx.platform.get('/api/platform/schools/' + A)).data.licenses[0];
  // 存在生效授权时禁止重复新建
  let r = await ctx.platform.post('/api/platform/licenses', { school_id: A, license_type: 'standard', start_date: U.todayCN(), end_date: shiftDate(30), feature_scope: 'all' });
  assert.equal(r.status, 409, errMsg(r));
  // 编辑：设置上限与延长
  r = await ctx.platform.put('/api/platform/licenses/' + lic.id, { max_users: 2, max_colleges: 1, note: '测试上限' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.license.max_users, 2);
  const oldEnd = r.data.license.end_date;
  r = await ctx.platform.post('/api/platform/licenses/' + lic.id + '/extend', { days: 10, note: '活动延长' });
  assert.equal(r.status, 200, errMsg(r));
  assert.ok(r.data.license.end_date > oldEnd);
  // 学生正常访问业务
  assert.equal((await ctx.studentA.get('/api/events')).status, 200);
  // 暂停：非豁免业务 403 LICENSE_INACTIVE；豁免接口与公开接口可用
  r = await ctx.platform.post('/api/platform/licenses/' + lic.id + '/pause', { note: '欠费模拟' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.license.effective_status, 'paused');
  r = await ctx.studentA.get('/api/events');
  assert.equal(r.status, 403);
  assert.equal(errCode(r), 'LICENSE_INACTIVE');
  assert.equal((await ctx.studentA.get('/api/me')).status, 200);
  assert.equal((await ctx.adminA.get('/api/school/license')).status, 200);
  assert.equal((await ctx.adminA.get('/api/school/overview')).status, 200);
  assert.equal((await ctx.adminA.get('/api/school/modules')).status, 200);
  assert.equal((await ctx.anon.get('/api/public/schools/V7A')).status, 200);
  // 暂停状态下不可新建授权，需要恢复或终止
  assert.equal((await ctx.platform.post('/api/platform/licenses', { school_id: A, license_type: 'standard', start_date: U.todayCN(), end_date: shiftDate(30) })).status, 409);
  // 恢复
  r = await ctx.platform.post('/api/platform/licenses/' + lic.id + '/resume', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal((await ctx.studentA.get('/api/events')).status, 200);
  // 终止：业务立即停止，不可再恢复/编辑/延长；可重新新增授权
  r = await ctx.platform.post('/api/platform/licenses/' + lic.id + '/terminate', { note: '终止旧授权' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(errCode(await ctx.studentA.get('/api/events')), 'LICENSE_INACTIVE');
  assert.equal((await ctx.platform.post('/api/platform/licenses/' + lic.id + '/resume', {})).status, 400);
  assert.equal((await ctx.platform.put('/api/platform/licenses/' + lic.id, { note: 'x' })).status, 400);
  // 历史保留
  const hist = await ctx.platform.get('/api/platform/licenses/' + lic.id + '/history');
  assert.equal(hist.status, 200);
  assert.ok(hist.data.rows.length >= 6);
  // 新增受限授权：仅包含部分模块、用户上限 2（目前 admin + studentA 已达上限）、学院上限 1
  r = await ctx.platform.post('/api/platform/licenses', { school_id: A, license_type: 'standard', start_date: U.todayCN(), end_date: shiftDate(60), feature_scope: ['events_hall', 'announcements', 'email_login', 'ai_prep', 'college_manage'], max_users: 2, max_colleges: 1, note: '限量标准版' });
  assert.equal(r.status, 200, errMsg(r));
  lic = r.data.license;
  ctx.licA = lic;
  assert.equal(lic.effective_status, 'active');
  // 用户上限：学生注册被拒绝
  r = await registerExpectFail('overlimit@v7.test', '超限学生', 'V7A');
  assert.equal(r.status, 403, errMsg(r));
  assert.equal(errCode(r), 'LICENSE_LIMIT');
  // 学院上限：A 校先建 1 个学院成功，第 2 个被拒绝
  r = await ctx.adminA.post('/api/org/colleges', { name: '低空技术学院', code: 'LTA', short_name: '低空' });
  assert.equal(r.status, 200, errMsg(r));
  ctx.colA1 = r.data;
  r = await ctx.adminA.post('/api/org/colleges', { name: '人工智能学院', code: 'AI', short_name: 'AI' });
  assert.equal(r.status, 403, errMsg(r));
  assert.equal(errCode(r), 'LICENSE_LIMIT');
  // 授权范围外模块：模块列表显示不可用；调用对应功能被拒（ai_assistant 不在本次授权范围）
  let mods = await ctx.platform.get('/api/platform/schools/' + A + '/modules');
  assert.equal(mods.status, 200);
  let outMod = mods.data.modules.find(m => m.code === 'ai_assistant');
  assert.equal(outMod.scope_allowed, false);
  assert.equal(outMod.enabled, false);
  const inMod = mods.data.modules.find(m => m.code === 'ai_prep');
  assert.equal(inMod.scope_allowed, true);
  r = await ctx.studentA.get('/api/ai/knowledge-documents');
  assert.equal(r.status, 403, errMsg(r));
  assert.equal(errCode(r), 'MODULE_DISABLED');
  // 过期模拟：编辑结束日期为昨天 → 有效状态 expired，业务拦截
  r = await ctx.platform.put('/api/platform/licenses/' + lic.id, { start_date: shiftDate(-5), end_date: shiftDate(-1) });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.license.effective_status, 'expired');
  assert.equal(errCode(await ctx.studentA.get('/api/events')), 'LICENSE_INACTIVE');
  // 延长：从今天起算 30 天 → 恢复 active
  r = await ctx.platform.post('/api/platform/licenses/' + lic.id + '/extend', { days: 30 });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.license.effective_status, 'active');
  assert.equal(r.data.license.end_date, shiftDate(30));
  assert.equal((await ctx.studentA.get('/api/events')).status, 200);
  // 待开通（pending）：仅能由平台侧数据状态模拟（API 不提供直接创建待开通）
  db.prepare("UPDATE school_licenses SET status='pending' WHERE id=?").run(lic.id);
  const lv = await ctx.adminA.get('/api/school/license');
  assert.equal(lv.data.status, 'pending');
  assert.equal(lv.data.license_ok, false);
  assert.equal(errCode(await ctx.studentA.get('/api/events')), 'LICENSE_INACTIVE');
  // 待开通状态下学校仍可查看授权并联系平台；恢复 active
  db.prepare("UPDATE school_licenses SET status='active' WHERE id=?").run(lic.id);
  assert.equal((await ctx.studentA.get('/api/events')).status, 200);
  // 授权导出 CSV 与平台授权列表
  r = await ctx.platform.get('/api/platform/licenses/export');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /text\/csv/);
  assert.match(r.data, /授权编号/);
  r = await ctx.platform.get('/api/platform/licenses?school_id=' + A);
  assert.equal(r.status, 200);
  assert.equal(r.data.rows.length, 2);
  // 编辑授权扩大范围到全部模块、放宽上限
  r = await ctx.platform.put('/api/platform/licenses/' + lic.id, { feature_scope: 'all', max_users: 500, max_colleges: 30 });
  assert.equal(r.status, 200, errMsg(r));
  mods = await ctx.platform.get('/api/platform/schools/' + A + '/modules');
  assert.equal(mods.data.modules.find(m => m.code === 'ai_assistant').enabled, true);
  assert.equal(mods.data.modules.find(m => m.code === 'ai_prep').enabled, true);
});

/* ---------------- 07 功能模块开关 ---------------- */
test('07 功能模块开关：关闭模块前端与接口拒绝、数据保留、重新开启恢复；16 模块目录', async () => {
  const A = ctx.schoolA;
  assert.equal(C.SCHOOL_MODULES.length, 16);
  assert.equal(C.SCHOOL_MODULE_CODES.length, 16);
  // 关闭前：学生可正常访问赛事大厅
  const evBefore = await ctx.studentA.get('/api/events');
  assert.equal(evBefore.status, 200, errMsg(evBefore));
  assert.ok(Array.isArray(evBefore.data));
  // 关闭 events_hall
  let r = await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: [{ code: 'events_hall', enabled: false }] });
  assert.equal(r.status, 200, errMsg(r));
  r = await ctx.studentA.get('/api/events');
  assert.equal(r.status, 403, errMsg(r));
  assert.equal(errCode(r), 'MODULE_DISABLED');
  // 豁免接口仍可用，学校数据未删除
  assert.equal((await ctx.adminA.get('/api/school/overview')).status, 200);
  assert.equal((await ctx.anon.get('/api/public/schools/V7A')).status, 200);
  assert.ok(db.prepare('SELECT count(*) n FROM schools WHERE id=?').get(A).n === 1);
  assert.ok(db.prepare('SELECT count(*) n FROM school_modules WHERE school_id=?').get(A).n >= 16);
  // 非法模块编码拒绝
  assert.equal((await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: [{ code: 'not_exist', enabled: false }] })).status, 400);
  // 重新开启恢复（学校数据与功能可用性恢复）
  r = await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: { events_hall: true } });
  assert.equal(r.status, 200, errMsg(r));
  r = await ctx.studentA.get('/api/events');
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.length, evBefore.data.length);
  // 关闭 email_login 后不能通过邮箱注册进入该学校
  await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: { email_login: false } });
  r = await registerExpectFail('noreg@v7.test', '禁止注册', 'V7A');
  assert.equal(r.status, 403);
  assert.equal(errCode(r), 'MODULE_DISABLED');
  await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: { email_login: true } });
  // 关闭 ai_assistant 后知识库接口拒绝
  await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: { ai_assistant: false } });
  r = await ctx.studentA.get('/api/ai/knowledge-documents');
  assert.equal(r.status, 403);
  assert.equal(errCode(r), 'MODULE_DISABLED');
  await ctx.platform.put('/api/platform/schools/' + A + '/modules', { modules: { ai_assistant: true } });
  assert.equal((await ctx.studentA.get('/api/ai/knowledge-documents')).status, 200);
});

/* ---------------- 08 跨校越权与平台统计安全 ---------------- */
test('08 跨校越权防护：学校管理员/学生不能访问他校用户、统计、审计、计划与知识库；平台统计不含学生个人信息', async () => {
  const A = ctx.schoolA, B = ctx.schoolB;
  const stuB = dbUser('studentB@v7.test');
  const adminB = dbUser('adminb@v7.test');
  // 学校管理员 A 的用户列表只含本校用户
  let r = await ctx.adminA.get('/api/admin/users');
  assert.equal(r.status, 200, errMsg(r));
  const listA = r.data.rows || r.data.users || r.data;
  assert.ok(Array.isArray(listA));
  const emailsA = JSON.stringify(listA);
  assert.ok(emailsA.includes('studentA@v7.test') || emailsA.includes('admina@v7.test'));
  assert.ok(!emailsA.includes('studentB@v7.test'));
  assert.ok(!emailsA.includes('adminb@v7.test'));
  assert.ok(!emailsA.includes('platform@v7.test'), '学校用户列表不应包含平台超级管理员');
  // 跨校修改他校用户：拒绝且数据未变
  r = await ctx.adminA.post('/api/admin/users/' + stuB.id + '/status', { status: 'disabled' });
  assert.ok([403, 404].includes(r.status), '跨校停用应拒绝，实际 ' + r.status);
  assert.equal(dbUser('studentB@v7.test').status, 'active');
  r = await ctx.adminA.post('/api/admin/users/' + stuB.id + '/verify-profile', { note: '越权核验' });
  assert.ok([403, 404].includes(r.status));
  // 不能修改/解锁平台管理员
  const platId = dbUser('platform@v7.test').id;
  r = await ctx.adminA.post('/api/admin/users/' + platId + '/status', { status: 'disabled' });
  assert.ok([403, 404].includes(r.status));
  assert.equal(dbUser('platform@v7.test').status, 'active');
  // 学校管理员 A 的审计日志只含本校；角色申请只含本校
  r = await ctx.adminA.get('/api/admin/audit?limit=200');
  assert.equal(r.status, 200);
  const auditRows = r.data.rows || [];
  assert.ok(auditRows.every(x => !x.actor_name || x.actor_name !== 'B校管理员'));
  r = await ctx.adminA.get('/api/admin/role-requests');
  assert.equal(r.status, 200, errMsg(r));
  assert.ok(!JSON.stringify(r.data).includes('studentB@v7.test'));
  // 学校管理员不能访问平台接口、不能改平台设置/授权/模块
  assert.equal((await ctx.adminA.get('/api/platform/schools')).status, 403);
  assert.equal((await ctx.adminA.post('/api/platform/licenses', { school_id: A, license_type: 'trial', start_date: U.todayCN(), end_date: shiftDate(5) })).status, 403);
  assert.equal((await ctx.adminA.put('/api/platform/schools/' + A + '/modules', { modules: { events_hall: false } })).status, 403);
  assert.equal((await ctx.adminA.put('/api/school/branding', { primary_color: '#000000', school_id: B })).status, 200);
  assert.equal(db.prepare('SELECT primary_color FROM school_branding WHERE school_id=?').get(B).primary_color.includes('#000000'), false, '学校 A 修改品牌不应影响 B 校');
  // 平台统计不含学生邮箱 / 学号 / 手机号
  r = await ctx.platform.get('/api/platform/stats');
  assert.equal(r.status, 200);
  const statsObj = { ...r.data, note: undefined };
  const statsStr = JSON.stringify(statsObj);
  for (const em of ['studentA@v7.test', 'studentB@v7.test', 'admina@v7.test', 'adminb@v7.test', 'platform@v7.test']) assert.ok(!statsStr.includes(em), '平台统计泄露邮箱 ' + em);
  assert.ok(!/学号|student_no|phone/.test(statsStr));
  const ovStr = JSON.stringify((await ctx.platform.get('/api/platform/overview')).data);
  assert.ok(!ovStr.includes('studentA@v7.test'));
  // 平台总览 / 列表可见学校数量
  const schools = await ctx.platform.get('/api/platform/schools');
  assert.ok(schools.data.rows.some(s => s.code === 'V7A' && s.license_status === 'active'));
  assert.ok(schools.data.rows.some(s => s.code === 'V7B'));
});

/* ---------------- 09 AI 备赛计划与知识库：学校隔离与使用统计 ---------------- */
test('09 AI 数据隔离：备赛计划与知识文档按学校隔离、权限范围、AI 使用日志与学校/平台统计', async () => {
  // 学校 A 学生创建备赛计划
  let r = await ctx.studentA.post('/api/ai/preparation-plans', { title: 'A校学生备赛计划', goal: '冲击省赛一等奖', plan: { weeks: ['基础', '实战'] }, tokens: 120 });
  assert.equal(r.status, 200, errMsg(r));
  const planA = r.data.plan;
  ctx.planA = planA;
  assert.equal(planA.school_id, ctx.schoolA);
  // 本人与本校管理员可见，他校不可见
  assert.equal((await ctx.studentA.get('/api/ai/preparation-plans/' + planA.id)).status, 200);
  r = await ctx.adminA.get('/api/ai/preparation-plans');
  assert.equal(r.status, 200, errMsg(r));
  assert.ok(r.data.rows.some(x => x.id === planA.id));
  assert.equal((await ctx.studentB.get('/api/ai/preparation-plans/' + planA.id)).status, 404);
  r = await ctx.studentB.get('/api/ai/preparation-plans');
  assert.equal(r.status, 200);
  assert.ok(!r.data.rows.some(x => x.id === planA.id));
  // 学校 B 学生创建计划，学校 A 管理员/学生均不可见
  r = await ctx.studentB.post('/api/ai/preparation-plans', { title: 'B校学生备赛计划', goal: 'B校目标' });
  assert.equal(r.status, 200, errMsg(r));
  const planB = r.data.plan;
  assert.equal((await ctx.studentA.get('/api/ai/preparation-plans/' + planB.id)).status, 404);
  r = await ctx.adminA.get('/api/ai/preparation-plans');
  assert.ok(!JSON.stringify(r.data).includes('B校学生备赛计划'));
  // 修改 / 删除他人计划拒绝
  assert.ok([403, 404].includes((await ctx.studentB.put('/api/ai/preparation-plans/' + planA.id, { title: 'hack' })).status));
  assert.equal((await ctx.studentB.del('/api/ai/preparation-plans/' + planA.id)).status, 404);
  // 更新本人计划
  r = await ctx.studentA.put('/api/ai/preparation-plans/' + planA.id, { goal: '冲击国赛' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.plan.goal, '冲击国赛');
  // 知识文档：A 校公开范围文档对 B 不可见
  r = await ctx.adminA.post('/api/ai/knowledge-documents', { title: 'A校赛事规则手册', content: '仅 A 校可见的知识内容', category: '规则', visibility: 'school' });
  assert.equal(r.status, 200, errMsg(r));
  const docA = r.data.document;
  assert.equal((await ctx.studentA.get('/api/ai/knowledge-documents/' + docA.id)).status, 200);
  assert.equal((await ctx.studentB.get('/api/ai/knowledge-documents/' + docA.id)).status, 404);
  r = await ctx.studentB.get('/api/ai/knowledge-documents');
  assert.equal(r.status, 200);
  assert.ok(!r.data.rows.some(x => x.id === docA.id));
  // B 校私有文档对 A 不可见
  r = await ctx.studentB.post('/api/ai/knowledge-documents', { title: 'B校私有文档', content: 'B 私密', visibility: 'private' });
  assert.equal(r.status, 200, errMsg(r));
  const docB = r.data.document;
  assert.equal((await ctx.studentA.get('/api/ai/knowledge-documents/' + docB.id)).status, 404);
  assert.equal((await ctx.adminA.get('/api/ai/knowledge-documents/' + docB.id)).status, 404);
  // 非法可见范围
  assert.equal((await ctx.studentA.post('/api/ai/knowledge-documents', { title: 'x', content: 'y', visibility: 'public' })).status, 400 || 200);
  // AI 使用日志：学校统计按学校隔离，不含个人邮箱/学号
  const usageA = await ctx.adminA.get('/api/school/ai-usage');
  assert.equal(usageA.status, 200, errMsg(usageA));
  assert.ok(usageA.data.total >= 2);
  assert.ok(usageA.data.by_feature.some(f => f.feature === 'preparation_plan'));
  const usageStr = JSON.stringify(usageA.data);
  assert.ok(!usageStr.includes('studentA@v7.test') && !usageStr.includes('studentB@v7.test'));
  const usageB = await ctx.adminB.get('/api/school/ai-usage');
  assert.equal(usageB.status, 200);
  assert.ok(usageB.data.total >= 1);
  assert.ok(usageB.data.total < usageA.data.total + usageB.data.total);
  const st = await ctx.platform.get('/api/platform/stats');
  assert.ok(st.data.totals.ai_usage >= usageA.data.total + usageB.data.total);
  // 平台概览的学校 AI 计数
  const ov = await ctx.platform.get('/api/platform/overview');
  assert.ok(ov.data.schools.find(s => s.code === 'V7A').ai_usage >= usageA.data.total);
});

/* ---------------- 10 统一身份认证预留配置 ---------------- */
test('10 统一身份认证预留：OIDC/OAuth2/SAML2/CAS 配置、密钥 AES-256-GCM 加密不明文回显、启用需配置完整、仅预留不伪造登录', async () => {
  const A = ctx.schoolA;
  let r = await ctx.platform.get('/api/platform/schools/' + A + '/auth-configs');
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.items.length, 4);
  assert.equal(r.data.reserved_only, true);
  assert.ok(r.data.items.every(x => x.integration_status === 'reserved' && x.secret_set === false));
  // 未配置完整时启用拒绝
  r = await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/oidc', { issuer: 'https://idp.v7a.edu.cn', client_id: '', enabled: true });
  assert.equal(r.status, 400, errMsg(r));
  // 完整配置 + 密钥
  const secret = 'SuperSecretClientKey#V7';
  r = await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/oidc', {
    name: 'A校统一认证', issuer: 'https://idp.v7a.edu.cn', client_id: 'v7a-client', client_secret: secret,
    authorization_endpoint: 'https://idp.v7a.edu.cn/oauth2/authorize', token_endpoint: 'https://idp.v7a.edu.cn/oauth2/token',
    userinfo_endpoint: 'https://idp.v7a.edu.cn/oauth2/userinfo', mapping_rules: 'email=mail,name=displayName', enabled: true
  });
  assert.equal(r.status, 200, errMsg(r));
  assert.ok(!JSON.stringify(r.data).includes(secret), '保存响应泄露明文密钥');
  const oidc = r.data.items.find(x => x.protocol === 'oidc');
  assert.equal(oidc.configured, true);
  assert.equal(oidc.enabled, true);
  assert.equal(oidc.secret_set, true);
  assert.equal(oidc.integration_status, 'reserved');
  assert.equal(oidc.client_secret, undefined);
  assert.equal(oidc.secret_enc, undefined);
  // 数据库中为加密存储且可解密
  const row = db.prepare("SELECT * FROM school_integrations WHERE school_id=? AND integration_type='oidc'").get(A);
  assert.ok(row.secret_enc && row.secret_enc.startsWith('v7enc:'));
  assert.ok(!row.secret_enc.includes(secret));
  assert.equal(TEN.decryptSecret(row.secret_enc), secret);
  // 平台详情、学校只读视图均不回显明文
  const det = await ctx.platform.get('/api/platform/schools/' + A);
  assert.ok(!JSON.stringify(det.data).includes(secret));
  r = await ctx.adminA.get('/api/school/auth-configs');
  assert.equal(r.status, 200, errMsg(r));
  assert.ok(!JSON.stringify(r.data).includes(secret));
  assert.equal(r.data.reserved_only, true);
  assert.equal(r.data.items.find(x => x.protocol === 'oidc').secret_set, true);
  // 其他协议：SAML2 配置（不带密钥）与 CAS 配置
  r = await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/saml2', { issuer: 'https://sso.v7a.edu.cn', client_id: 'saml-sp', callback_url: 'https://kc.v7a.edu.cn/saml/acs', certificate_ref: 'cert-ref-2026', enabled: true });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.items.find(x => x.protocol === 'saml2').configured, true);
  r = await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/cas', { issuer: 'https://cas.v7a.edu.cn', client_id: 'cas-service', enabled: true });
  assert.equal(r.status, 200, errMsg(r));
  // 留空密钥不覆盖已有密钥
  r = await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/oidc', { issuer: 'https://idp.v7a.edu.cn', client_id: 'v7a-client', client_secret: '', enabled: true });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.items.find(x => x.protocol === 'oidc').secret_set, true);
  assert.equal(TEN.decryptSecret(db.prepare("SELECT secret_enc FROM school_integrations WHERE school_id=? AND integration_type='oidc'").get(A).secret_enc), secret);
  // 清除密钥
  r = await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/oidc', { issuer: 'https://idp.v7a.edu.cn', client_id: 'v7a-client', clear_secret: true });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.items.find(x => x.protocol === 'oidc').secret_set, false);
  // 不支持的协议
  assert.equal((await ctx.platform.put('/api/platform/schools/' + A + '/auth-configs/ldap', {})).status, 400);
  // 学校管理员无配置权限
  assert.equal((await ctx.adminA.put('/api/platform/schools/' + A + '/auth-configs/oidc', { client_id: 'x' })).status, 403);
  // 预留说明不伪造真实接入
  assert.match(det.data.integrations.find(x => x.protocol === 'oidc').note, /仅预留/);
});

/* ---------------- 11 数据同步中心 ---------------- */
test('11 数据同步中心：预览、执行、冲突、幂等、重试、7 种类型、定时计划、幂等回退与自动到期执行', async () => {
  const A = ctx.schoolA;
  // 预览：1 新增、1 一致、1 冲突（他校邮箱）
  let records = [
    { email: 'sync.teacher@v7.test', name: '同步教师甲', college: '低空技术学院' },
    { email: 'studentA@v7.test', name: '竞赛学生甲' },
    { email: 'studentB@v7.test', name: '竞赛学生乙' }
  ];
  let r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/preview', { sync_type: 'users', records });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.dry_run, true);
  assert.equal(r.data.summary.create, 1);
  assert.equal(r.data.summary.unchanged, 1);
  assert.equal(r.data.summary.conflict, 1);
  assert.equal(dbUser('sync.teacher@v7.test'), undefined, '预览不应写入数据');
  // 执行
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'users', records, idempotency_key: 'v7-users-batch-1' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'partial');
  assert.equal(r.data.total, 3);
  assert.equal(r.data.success_count, 2);
  assert.equal(r.data.failed_count, 1);
  assert.equal(r.data.conflict_count, 1);
  assert.equal(r.data.idempotent_replay, undefined);
  const jobId = r.data.id;
  assert.deepEqual(r.data.items.map(x => x.action), ['created', 'unchanged', 'conflict']);
  assert.equal(dbUser('sync.teacher@v7.test').school_id, A);
  const jobDetail = await ctx.platform.get('/api/platform/sync-jobs/' + jobId);
  assert.equal(jobDetail.status, 200);
  assert.equal(jobDetail.data.items.length, 3);
  // 幂等：相同 idempotency_key 返回同一任务，不重复写入
  const userCountBefore = db.prepare('SELECT count(*) n FROM users WHERE school_id=?').get(A).n;
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'users', records, idempotency_key: 'v7-users-batch-1' });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.id, jobId);
  assert.equal(r.data.idempotent_replay, true);
  assert.equal(db.prepare('SELECT count(*) n FROM users WHERE school_id=?').get(A).n, userCountBefore);
  // 重试：生成新任务 retry_of 指向原任务
  r = await ctx.platform.post('/api/platform/sync-jobs/' + jobId + '/retry', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.retry_of, jobId);
  assert.equal(r.data.mode, 'retry');
  assert.equal(r.data.status, 'partial');
  // 教师同步（新增/标记）
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'teachers', records: [{ email: 'sync.t2@v7.test', name: '同步教师乙', title: '讲师' }] });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'completed');
  assert.equal(dbUser('sync.t2@v7.test').school_id, A);
  const tRole = db.prepare("SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.status='approved'").all(dbUser('sync.t2@v7.test').id).map(x => x.code);
  assert.ok(tRole.includes('teacher'));
  // 学院 / 专业 / 班级 / 组织架构 / 账号状态
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'colleges', records: [{ code: 'SYNC-CS', name: '同步计算机学院', short_name: '同步计院' }] });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'completed', JSON.stringify(r.data.items));
  assert.equal(db.prepare("SELECT count(*) n FROM colleges WHERE school_id=? AND code='SYNC-CS'").get(A).n, 1);
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'majors', records: [{ college_code: 'SYNC-CS', code: 'SE', name: '软件工程' }] });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'completed', JSON.stringify(r.data.items));
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'classes', records: [{ college_code: 'SYNC-CS', major_code: 'SE', name: '软工1班', grade: '2026' }] });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'completed', JSON.stringify(r.data.items));
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'org', records: [{ college_code: 'SYNC-CS', leader_email: 'sync.teacher@v7.test', staff_emails: ['sync.t2@v7.test'] }] });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'completed', JSON.stringify(r.data.items));
  assert.ok(db.prepare("SELECT count(*) n FROM organization_members om JOIN colleges c ON c.id=om.college_id WHERE c.school_id=? AND c.code='SYNC-CS'").get(A).n >= 2);
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'account_status', records: [{ email: 'sync.t2@v7.test', status: 'disabled' }, { email: 'platform@v7.test', status: 'disabled' }] });
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.status, 'partial');
  assert.equal(dbUser('sync.t2@v7.test').status, 'disabled');
  assert.equal(dbUser('platform@v7.test').status, 'active');
  assert.equal(r.data.items.some(x => x.action === 'conflict'), true);
  // 恢复启用
  r = await ctx.platform.post('/api/platform/schools/' + A + '/sync/run', { sync_type: 'account_status', records: [{ email: 'sync.t2@v7.test', status: 'active' }] });
  assert.equal(r.status, 200);
  assert.equal(dbUser('sync.t2@v7.test').status, 'active');
  // 非法类型 / 非数组
  assert.equal((await ctx.platform.post('/api/platform/schools/' + A + '/sync/preview', { sync_type: 'bad', records: [] })).status, 400);
  assert.equal((await ctx.platform.post('/api/platform/schools/' + A + '/sync/preview', { sync_type: 'users', records: 'x' })).status, 400);
  // 定时计划：创建、只更新间隔（school_id 回退）、立即执行、到期自动执行、删除
  r = await ctx.platform.post('/api/platform/sync-schedules', { school_id: A, sync_type: 'account_status', records: [{ email: 'sync.teacher@v7.test', status: 'active' }], interval_minutes: 30, enabled: true });
  assert.equal(r.status, 200, errMsg(r));
  const schId = r.data.id;
  r = await ctx.platform.put('/api/platform/sync-schedules/' + schId, { interval_minutes: 60 });
  assert.equal(r.status, 200, errMsg(r));
  let sch = (await ctx.platform.get('/api/platform/sync-schedules')).data.rows.find(x => x.id === schId);
  assert.equal(sch.school_id, A);
  assert.equal(sch.interval_minutes, 60);
  assert.equal(sch.records.length, 1);
  r = await ctx.platform.post('/api/platform/sync-schedules/' + schId + '/run', {});
  assert.equal(r.status, 200, errMsg(r));
  assert.equal(r.data.job.status, 'completed');
  assert.equal(r.data.job.mode, 'manual');
  // 模拟到期，调用自动执行
  db.prepare("UPDATE school_sync_schedules SET next_run_at='2000-01-01 00:00:00' WHERE id=?").run(schId);
  PLAT.runDueSchedules();
  const jobs = (await ctx.platform.get('/api/platform/sync-jobs?school_id=' + A)).data.rows;
  assert.ok(jobs.some(j => j.mode === 'scheduled' && j.sync_type === 'account_status'));
  sch = (await ctx.platform.get('/api/platform/sync-schedules')).data.rows.find(x => x.id === schId);
  assert.ok(sch.last_run_at);
  assert.ok(sch.next_run_at > '2026');
  r = await ctx.platform.del('/api/platform/sync-schedules/' + schId);
  assert.equal(r.status, 200);
  assert.ok(!(await ctx.platform.get('/api/platform/sync-schedules')).data.rows.some(x => x.id === schId));
  // 学校管理员不能使用同步中心
  assert.equal((await ctx.adminA.get('/api/platform/sync-jobs')).status, 403);
  assert.equal((await ctx.adminA.post('/api/platform/schools/' + A + '/sync/preview', { sync_type: 'users', records: [] })).status, 403);
});

/* ---------------- 12 学校审计 / 审计模块 / 前端资源与 CSP ---------------- */
test('12 学校审计日志、平台审计、前端页面与静态资源可访问、CSP 禁止内联脚本', async () => {
  // 学校审计日志只返回本校
  let r = await ctx.adminA.get('/api/school/audit-logs?limit=200');
  assert.equal(r.status, 200, errMsg(r));
  const rows = r.data.rows || [];
  assert.ok(rows.length > 0);
  assert.ok(rows.some(x => x.action === 'school_branding_updated' || x.action === 'school_logo_uploaded'));
  assert.ok(!JSON.stringify(r.data).includes('adminb@v7.test'));
  // 平台日志包含学校/授权/模块/同步/域名等动作
  r = await ctx.platform.get('/api/platform/audit-logs');
  assert.equal(r.status, 200);
  const actions = r.data.rows.map(x => x.action);
  for (const a of ['platform_school_onboarded', 'platform_school_admin_assigned', 'license_created', 'license_paused', 'license_resumed', 'license_terminated', 'module_grant_changed', 'domain_verified', 'authconfig_updated', 'sync_job_completed', 'onboarding_isolation_checked', 'platform_school_onboarding_completed']) {
    assert.ok(actions.includes(a), '平台审计缺少动作 ' + a);
  }
  // 页面与脚本
  for (const [url, marker] of [['/platform', 'platform.js'], ['/space', 'v7.js'], ['/s/v7a', 'school.js'], ['/assets/js/platform.js', '/api/platform/schools'], ['/assets/js/v7.js', 'school-branding'], ['/assets/js/school.js', '/api/public/schools/'], ['/assets/css/v7.css', 'v7-chip']]) {
    const p = await ctx.anon.get(url);
    assert.equal(p.status, 200, url + ' 不可访问');
    assert.match(p.data, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  const platHtml = await ctx.anon.get('/platform');
  assert.match(platHtml.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.match(platHtml.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  // 无内联脚本 / 无内联事件属性
  for (const [url, html] of [['/platform', platHtml.data], ['/space', (await ctx.anon.get('/space')).data], ['/s/v7a', (await ctx.anon.get('/s/v7a')).data]]) {
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), url + ' 存在内联脚本');
    assert.ok(!/\son(click|load|error|change|submit|input|focus|blur|mouseover)\s*=/i.test(html), url + ' 存在内联事件属性');
    assert.ok(!/<style[\s>]/i.test(html), url + ' 存在内联 style 标签');
  }
  // 关键守卫：未登录访问平台/学校后台接口 401
  assert.equal((await ctx.anon.get('/api/platform/overview')).status, 401);
  assert.equal((await ctx.anon.get('/api/school/overview')).status, 401);
  assert.equal((await ctx.anon.post('/api/ai/preparation-plans', { title: 'x', goal: 'y' })).status, 401);
  // 学校管理员不能调用平台导出
  assert.equal((await ctx.adminA.get('/api/platform/licenses/export')).status, 403);
  // 越权 school_id 参数不生效（/api/school/* 不接收前端 school_id）
  r = await ctx.adminA.get('/api/school/overview?school_id=' + ctx.schoolB);
  assert.equal(r.status, 200);
  assert.equal(r.data.school.code, 'V7A');
});

/* ---------------- 13 发布与仓库卫生 ---------------- */
test('13 仓库卫生：emblem.webp 与 events.json 未被覆盖，数据库与密钥文件未纳入版本控制', async () => {
  const root = path.resolve(repoRoot, '..');
  const emblem = path.join(root, 'emblem.webp');
  const events = path.join(root, 'events.json');
  assert.ok(fs.existsSync(emblem) && fs.statSync(emblem).size > 1000, 'emblem.webp 缺失或被破坏');
  assert.ok(fs.existsSync(events) && JSON.parse(fs.readFileSync(events, 'utf8')), 'events.json 缺失或损坏');
  const gi = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  for (const pat of ['.sqlite', '.env', 'v3/data/', 'v2/data/']) assert.ok(gi.includes(pat), '根 .gitignore 缺少 ' + pat);
  // 仓库中不追踪 SQLite 数据库与 .env 密钥文件
  const { execSync } = require('node:child_process');
  let tracked = '';
  try { tracked = execSync('git ls-files', { cwd: root, encoding: 'utf8' }); } catch { tracked = ''; }
  if (tracked) {
    const bad = tracked.split(/\r?\n/).filter(f => /\.sqlite($|-)|(^|\/)\.env(\.|$)/.test(f) && !/\.env\.example$/.test(f));
    assert.deepEqual(bad, [], '仓库追踪了数据库或密钥文件：' + bad.join(', '));
  }
});