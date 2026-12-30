// V8.0 赛事智能运营中心测试：迁移、权限、智能指标、健康度、预警、批量运营与租户隔离
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v8ops-test-'));
process.env.EVENT_DB = ':memory:';
process.env.MAIL_TRANSPORT = 'json';
process.env.V3_UPLOAD_DIR = uploadDir;
process.env.VERIFY_PEPPER = 'test-pepper-v8ops';
process.env.APP_BASE_URL = 'http://127.0.0.1:3100';
process.env.CODE_IP_HOURLY_LIMIT = '100000';
process.env.LOGIN_IP_LIMIT = '100000';

const { server } = require('../server/app.cjs');
const { db, v2 } = require('../server/db.cjs');
const mailer = require('../server/mailer.cjs');
const U = require('../server/util.cjs');
const OPS = require('../server/ops.cjs');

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
    if (this.csrf && method !== 'GET' && !('x-csrf-token' in h)) h['X-CSRF-Token'] = this.csrf;
    let payload;
    if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = h['Content-Type'] || 'application/json'; }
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
  post(url, body) { return this.req('POST', url, body ?? {}); }
  put(url, body) { return this.req('PUT', url, body ?? {}); }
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
function grantRole(email, roleCode) {
  const u = db.prepare('SELECT id FROM users WHERE email=?').get(email);
  const role = db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode);
  db.prepare(`INSERT INTO user_roles(user_id,role_id,status,review_note,reviewed_at) VALUES (?,?,'approved','测试授予',datetime('now'))
    ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved'`).run(u.id, role.id);
}
function makeEvent(code, opts = {}, opts2 = {}) {
  const id = v2.save({
    code, title: opts.title || ('V8运营测试-' + code), category: v2.categories[0], scope: '校内',
    source_name: 'V8运营测试来源', source_url: opts.source_url === undefined ? 'https://example.edu/notice' : opts.source_url,
    source_type: v2.sourceTypes[0], organizer: opts.organizer === undefined ? '测试主办单位' : opts.organizer,
    description: opts.description === undefined ? '这是用于测试赛事智能运营中心的真实赛事介绍文本，超过二十个字符。' : opts.description,
    signup_start: opts.signup_start === undefined ? shiftDate(-10) : opts.signup_start,
    signup_end: opts.signup_end === undefined ? shiftDate(2) : opts.signup_end,
    ...opts2
  }, 'V8运营测试');
  if (opts.transition === false) {
    if (opts.verify !== false) db.prepare("UPDATE events SET verification='verified', verified_at=? WHERE id=?").run(shiftDate(0), id);
    return id;
  }
  v2.transition(id, 'published', 'V8运营测试');
  if (opts.verify !== false) db.prepare("UPDATE events SET verification='verified', verified_at=? WHERE id=?").run(shiftDate(0), id);
  return id;
}
function insertReg(userId, eventId, status = 'approved', schoolId = 1) {
  db.prepare(`INSERT INTO competition_registrations(event_id,user_id,mode,status,form_data,school_id,created_at,updated_at)
    VALUES (?,?,'internal',?,'{}',?,datetime('now'),datetime('now'))`).run(eventId, userId, status, schoolId);
}

test.before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  ctx.admin = await registerClient('opsadmin@v8.test', '运营管理员');
  grantRole('opsadmin@v8.test', 'center_director');
  ctx.student = await registerClient('opsstudent@v8.test', '测试学生');
  ctx.platform = await registerClient('opsplatform@v8.test', '平台管理员');
  grantRole('opsplatform@v8.test', 'platform_admin');
});

test.after(async () => {
  await new Promise(r => server.close(r));
  try { db.close(); } catch {}
  try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
});

test('01 V8.0 智能运营迁移：version=9、预警处理表、版本号与权限边界', async () => {
  const mig = db.prepare('SELECT * FROM schema_migrations WHERE version=9').get();
  assert.ok(mig, '缺少 version=9 迁移记录');
  assert.equal(mig.name, 'v8.0-ops-intelligence-center');
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ops_alert_acks'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_ops_alert_acks_school'").get());
  const meta = await new Client().get('/api/meta');
  assert.equal(meta.data.version, '8.0.0');

  assert.equal((await ctx.student.get('/api/admin/ops/intelligence')).status, 403);
  assert.equal((await ctx.student.post('/api/admin/ops/alerts/ack', { alert_key: 'x' })).status, 403);
  assert.equal((await ctx.student.post('/api/admin/ops/events/batch', { action: 'recommend', event_ids: [1] })).status, 403);
  // 平台超级管理员不默认拥有学校内部运营数据权限
  assert.equal((await ctx.platform.get('/api/admin/ops/intelligence')).status, 403);
});

test('02 智能运营指标、健康度模型、预警与处理闭环（真实数据）', async () => {
  const studentId = db.prepare('SELECT id FROM users WHERE email=?').get('opsstudent@v8.test').id;
  // A：高健康度热门赛事（已核验发布、来源/日期/内容完整、有报名/收藏/团队，2 天后截止）
  ctx.eventA = makeEvent('V8OPS-A', { title: '智能运营热门赛事A', signup_start: shiftDate(-10), signup_end: shiftDate(2) });
  insertReg(studentId, ctx.eventA, 'approved');
  db.prepare('INSERT OR IGNORE INTO user_favorites(user_id,event_id,created_at) VALUES (?,?,datetime(\'now\'))').run(studentId, ctx.eventA);
  db.prepare("INSERT INTO teams(event_id,name,captain_user_id,school_id) VALUES (?,?,?,1)").run(ctx.eventA, '运营测试A队', studentId);
  // B：待完善赛事（缺少截止日期、缺少来源）
  ctx.eventB = makeEvent('V8OPS-B', { title: '待完善赛事B', signup_end: '', source_url: '', organizer: '', description: '简介太短' });
  // C：已发布未核验赛事
  ctx.eventC = makeEvent('V8OPS-C', { title: '未核验赛事C', verify: false });
  // D：已核验但为草稿（已建立运营归属记录，才会进入运营中心）
  ctx.eventD = makeEvent('V8OPS-D', { title: '待发布草稿D', transition: false });
  OPS.ensureOpsRow(ctx.eventD);
  // E：展示过期 + 报名中无报名 + 5 天后截止
  ctx.eventE = makeEvent('V8OPS-E', { title: '展示过期赛事E', signup_start: shiftDate(-8), signup_end: shiftDate(5) });
  OPS.ensureOpsRow(ctx.eventE);
  db.prepare("UPDATE event_operations SET homepage_featured=1, display_end=? WHERE event_id=?").run(shiftDate(-1), ctx.eventE);

  const res = await ctx.admin.get('/api/admin/ops/intelligence?days=30');
  assert.equal(res.status, 200, JSON.stringify(res.data));
  const d = res.data;
  assert.ok(Array.isArray(d.trend.dates) && d.trend.dates.length === 30);
  assert.equal(d.trend.registrations.length, 30);
  assert.ok(d.trend.registrations.reduce((s, n) => s + n, 0) >= 1, '今日报名应计入趋势');
  assert.ok(d.kpis.total_events >= 5);
  assert.ok(d.kpis.published_events >= 4);
  assert.ok(d.kpis.registering_events >= 2);
  assert.ok(d.kpis.pending_verify_events >= 1, '应包含未核验 C');
  assert.ok(d.kpis.registrations_total >= 1);
  assert.ok(d.kpis.registrations_approved >= 1);
  assert.ok(d.kpis.favorites_total >= 1);
  assert.ok(d.kpis.teams_total >= 1);
  assert.ok(d.kpis.avg_health_score > 0);
  assert.ok(d.summary.includes('可见赛事'));
  assert.ok(d.funnel.length === 4);
  assert.equal(Object.values(d.health_distribution).reduce((s, n) => s + n, 0), d.kpis.total_events);

  const rowsRes = await ctx.admin.get('/api/admin/ops/events');
  assert.equal(rowsRes.status, 200);
  const rows = rowsRes.data.rows;
  const A = rows.find(r => r.id === ctx.eventA);
  const B = rows.find(r => r.id === ctx.eventB);
  const C = rows.find(r => r.id === ctx.eventC);
  const E = rows.find(r => r.id === ctx.eventE);
  assert.ok(A && B && C && E);
  assert.equal(A.registrations_count, 1);
  assert.equal(A.approved_registrations_count, 1);
  assert.equal(A.favorites_count, 1);
  assert.equal(A.teams_count, 1);
  assert.equal(A.signup_status, '报名中');
  assert.ok(A.heat_score >= 5);
  assert.ok(A.health_score >= 80 && A.health_label === '优秀', 'A 健康度应优秀：' + A.health_score);
  assert.ok(B.health_score < 70, 'B 健康度应较低：' + B.health_score);
  assert.ok(B.health_issues.includes('缺少官方来源链接'));
  assert.ok(B.health_issues.includes('缺少官方报名截止日期'));
  assert.ok(E.health_issues.includes('展示时间已结束'));

  const types = new Set(d.alerts.map(a => a.type));
  assert.ok(types.has('unverified_published'), '缺少未核验预警');
  assert.ok(types.has('draft_ready'), '缺少已核验待发布预警');
  assert.ok(types.has('missing_deadline'), '缺少截止日期预警');
  assert.ok(types.has('missing_source'), '缺少来源链接预警');
  assert.ok(types.has('deadline_soon'), '缺少临近截止预警');
  assert.ok(types.has('display_expired'), '缺少展示过期预警');
  assert.ok(types.has('hot_unpromoted'), '缺少高互动未推荐预警');
  assert.ok(types.has('no_registration'), '缺少开放多日无报名预警');
  const unverifiedAlert = d.alerts.find(a => a.type === 'unverified_published' && a.event_id === ctx.eventC);
  assert.ok(unverifiedAlert && unverifiedAlert.severity === 'high');
  const deadlineAlert = d.alerts.find(a => a.type === 'deadline_soon' && a.event_id === ctx.eventA);
  assert.ok(deadlineAlert && deadlineAlert.severity === 'high' && deadlineAlert.message.includes('2 天'));
  assert.ok(d.hot_events.some(h => h.id === ctx.eventA), '热门赛事排行应包含 A');
  assert.ok(d.insights.length > 0 && d.insights.some(i => i.title.includes('运营健康度') || i.title.includes('智能')));

  // 筛选器：仅看风险/有预警
  const risk = await ctx.admin.get('/api/admin/ops/events?health=risk');
  assert.ok(risk.data.rows.some(r => r.id === ctx.eventB));
  assert.ok(!risk.data.rows.some(r => r.id === ctx.eventA));
  const withAlert = await ctx.admin.get('/api/admin/ops/events?alert=1');
  assert.ok(withAlert.data.rows.some(r => r.id === ctx.eventC));
  const alertEventIds = new Set(d.alerts.map(a => a.event_id));
  assert.equal(withAlert.data.rows.length, alertEventIds.size);
  assert.ok(withAlert.data.rows.every(r => alertEventIds.has(r.id)));
  assert.ok(withAlert.data.rows.some(r => r.id === ctx.eventD), '已核验待发布草稿有预警');

  // 无效统计周期
  assert.equal((await ctx.admin.get('/api/admin/ops/intelligence?days=15')).status, 400);

  // 预警处理闭环：处理 -> 从待处理列表消失 -> 恢复 -> 重新出现
  const key = unverifiedAlert.key;
  const beforeActive = d.alerts.length;
  let ack = await ctx.admin.post('/api/admin/ops/alerts/ack', { alert_key: key, note: '已安排核验' });
  assert.equal(ack.status, 200, JSON.stringify(ack.data));
  assert.equal(ack.data.state, 'resolved');
  let after = await ctx.admin.get('/api/admin/ops/intelligence?days=30');
  assert.equal(after.data.alerts.length, beforeActive - 1);
  assert.ok(!after.data.alerts.some(a => a.key === key));
  assert.equal(after.data.handled_count, 1);
  assert.ok(after.data.recent_logs.some(l => l.action === 'ops_alert_acked'));
  // 重复处理同一预警保持幂等
  assert.equal((await ctx.admin.post('/api/admin/ops/alerts/ack', { alert_key: key })).status, 200);
  const reopen = await ctx.admin.post('/api/admin/ops/alerts/ack', { alert_key: key, action: 'reopen' });
  assert.equal(reopen.status, 200);
  assert.equal(reopen.data.state, 'active');
  after = await ctx.admin.get('/api/admin/ops/intelligence?days=30');
  assert.ok(after.data.alerts.some(a => a.key === key));
  assert.equal(after.data.handled_count, 0);
  assert.equal((await ctx.admin.post('/api/admin/ops/alerts/ack', { alert_key: 'not-exist:999' })).status, 404);
});

test('03 批量运营操作与租户隔离', async () => {
  const res = await ctx.admin.post('/api/admin/ops/events/batch', { action: 'recommend', event_ids: [ctx.eventA, ctx.eventB, 999999] });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.updated, 2);
  assert.equal(res.data.skipped.length, 1);
  assert.equal(res.data.skipped[0].id, 999999);
  let rows = (await ctx.admin.get('/api/admin/ops/events')).data.rows;
  let A = rows.find(r => r.id === ctx.eventA);
  assert.equal(A.recommend_level, 1);
  assert.equal(A.is_recommended, 1);
  // A 已设为推荐后，高互动未推荐预警消失
  let intel = await ctx.admin.get('/api/admin/ops/intelligence?days=30');
  assert.ok(!intel.data.alerts.some(a => a.type === 'hot_unpromoted' && a.event_id === ctx.eventA));
  assert.ok(intel.data.recent_logs.some(l => l.action === 'ops_batch_updated'));

  await ctx.admin.post('/api/admin/ops/events/batch', { action: 'feature', event_ids: [ctx.eventA] });
  assert.equal((await ctx.admin.get('/api/admin/ops/events')).data.rows.find(r => r.id === ctx.eventA).homepage_featured, 1);
  await ctx.admin.post('/api/admin/ops/events/batch', { action: 'unfeature', event_ids: [ctx.eventA] });
  assert.equal((await ctx.admin.get('/api/admin/ops/events')).data.rows.find(r => r.id === ctx.eventA).homepage_featured, 0);
  await ctx.admin.post('/api/admin/ops/events/batch', { action: 'unrecommend', event_ids: [ctx.eventA] });
  A = (await ctx.admin.get('/api/admin/ops/events')).data.rows.find(r => r.id === ctx.eventA);
  assert.equal(A.recommend_level, 0);
  assert.equal(A.is_recommended, 0);

  assert.equal((await ctx.admin.post('/api/admin/ops/events/batch', { action: 'bad', event_ids: [ctx.eventA] })).status, 400);
  assert.equal((await ctx.admin.post('/api/admin/ops/events/batch', { action: 'recommend', event_ids: [] })).status, 400);
  assert.equal((await ctx.admin.post('/api/admin/ops/events/batch', { action: 'recommend', event_ids: Array.from({ length: 51 }, (_, i) => i + 1) })).status, 400);

  // 第二所学校管理员：看不到第一所学校的私有运营赛事，也无法批量操作
  const info = db.prepare("INSERT INTO schools(code,name,status) VALUES ('TEST2','测试第二高校','active')").run();
  const sid2 = Number(info.lastInsertRowid);
  const u2 = db.prepare('SELECT id FROM users WHERE email=?').get('opsstudent@v8.test').id;
  db.prepare('UPDATE users SET school_id=? WHERE id=?').run(sid2, u2);
  db.prepare('UPDATE user_profiles SET school_id=? WHERE user_id=?').run(sid2, u2);
  grantRole('opsstudent@v8.test', 'center_director');
  const c2 = new Client();
  // 用新客户端登录第二所学校管理员账号
  let r = await c2.post('/api/auth/send-code', { email: 'opsstudent@v8.test', purpose: 'login' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await c2.post('/api/auth/login', { email: 'opsstudent@v8.test', password: 'Test12345' });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  c2.csrf = r.data.csrfToken || c2.csrf;
  const list2 = await c2.get('/api/admin/ops/events');
  assert.equal(list2.status, 200);
  assert.ok(!list2.data.rows.some(x => x.id === ctx.eventA), '第二所学校不应看到第一所学校私有赛事');
  const intel2 = await c2.get('/api/admin/ops/intelligence?days=30');
  assert.equal(intel2.status, 200);
  assert.equal(intel2.data.kpis.total_events, 0);
  const batch2 = await c2.post('/api/admin/ops/events/batch', { action: 'recommend', event_ids: [ctx.eventA] });
  assert.equal(batch2.status, 200);
  assert.equal(batch2.data.updated, 0);
  assert.equal(batch2.data.skipped.length, 1);
  assert.match(batch2.data.skipped[0].reason, /无权/);
});

test('04 前端智能运营中心契约：真实交互入口、转义与响应式样式', async () => {
  const v5 = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'v5.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'v5.css'), 'utf8');
  for (const s of ['赛事智能运营中心', '/api/admin/ops/intelligence', '/api/admin/ops/alerts/ack', '/api/admin/ops/events/batch', 'v8-alert', 'v8BatchApply', '发送截止提醒', '健康度', '智能运营建议']) {
    assert.ok(v5.includes(s), 'v5.js 缺少 V8 智能运营契约：' + s);
  }
  assert.ok(v5.includes('esc(a.message)') && v5.includes('esc(e.title)'), '动态数据必须转义');
  for (const s of ['.v8-alert-list', '.v8-health', '.v8-batchbar', '.v8-summary', '@media (max-width: 680px)']) {
    assert.ok(css.includes(s), 'v5.css 缺少 V8 样式：' + s);
  }
});