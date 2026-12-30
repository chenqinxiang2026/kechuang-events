// V8.0 第一批增量测试：内容与显示（官方来源/核对日期、展示分区、报名按钮、未核实仅管理员可见）
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc-v8-test-'));
process.env.EVENT_DB = ':memory:';
process.env.MAIL_TRANSPORT = 'json';
process.env.V3_UPLOAD_DIR = uploadDir;
process.env.VERIFY_PEPPER = 'test-pepper-v8';
process.env.APP_BASE_URL = 'http://127.0.0.1:3100';
process.env.CODE_IP_HOURLY_LIMIT = '100000';
process.env.LOGIN_IP_LIMIT = '100000';

const { server } = require('../server/app.cjs');
const { db, v2 } = require('../server/db.cjs');
const mailer = require('../server/mailer.cjs');
const U = require('../server/util.cjs');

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
function rawEvent(code, overrides = {}) {
  const id = v2.save({
    code, title: 'V8测试赛事-' + code, category: v2.categories[0], scope: '全国', source_name: 'V8测试来源', source_type: v2.sourceTypes[0],
    organizer: '测试主办', signup_start: shiftDate(-1), signup_end: shiftDate(5), ...overrides
  }, 'V8测试');
  return id;
}
function publishEvent(id) {
  v2.transition(id, 'published', 'V8测试');
  db.prepare("UPDATE events SET verification='verified', verified_at=? WHERE id=?").run(shiftDate(0), id);
  return id;
}

test.before(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  ctx.admin = await registerClient('admin@v8.test', '赛事中心管理员');
  grantRole('admin@v8.test', 'center_director');
  ctx.student = await registerClient('student@v8.test', '测试学生');
});

test.after(async () => {
  await new Promise(r => server.close(r));
  try { db.close(); } catch {}
  try { fs.rmSync(uploadDir, { recursive: true, force: true }); } catch {}
});

test('01 数据库增量迁移：events.content_section 与 schema_migrations version=8', async () => {
  const mig = db.prepare('SELECT * FROM schema_migrations WHERE version=8').get();
  assert.ok(mig, '缺少 V8 schema_migrations 记录');
  assert.match(mig.name, /v8\.0/);
  const cols = db.prepare('PRAGMA table_info(events)').all().map(c => c.name);
  assert.ok(cols.includes('content_section'), 'events 缺少 content_section');
  const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_events_public_section'").get();
  assert.ok(idx, '缺少公开分区查询索引');
});

test('02 未核实赛事仅管理员可见：公开列表/详情/收藏/报名均拦截，发布需先核验', async () => {
  const id = rawEvent('V8-PENDING');
  v2.transition(id, 'published', 'V8测试'); // 模拟历史已发布但未核实记录
  const pub = new Client();
  assert.ok(!(await pub.get('/api/events')).data.some(e => e.id === id));
  assert.equal((await pub.get('/api/events/' + id)).status, 404);
  assert.equal((await ctx.student.post('/api/events/' + id + '/favorite', {})).status, 404);
  assert.equal((await ctx.student.post('/api/registrations', { event_id: id, mode: 'external' })).status, 404);

  const adminList = await ctx.admin.get('/api/admin/events');
  assert.equal(adminList.status, 200);
  const row = adminList.data.find(e => e.id === id);
  assert.ok(row, '管理员应能看到未核实赛事');
  assert.equal(row.verification, 'pending');
  assert.equal(row.verified_at, null);

  // 未核实不可通过运营中心发布（新建草稿 + 尝试发布）
  const draftId = rawEvent('V8-DRAFT');
  const deny = await ctx.admin.post('/api/admin/ops/events/' + draftId + '/publication', { action: 'publish' });
  assert.equal(deny.status, 409);
  assert.match(String(deny.data && deny.data.error), /核验/);

  // 学生无权核验或改内容
  assert.equal((await ctx.student.post('/api/admin/events/' + id + '/verify', { result: 'verified' })).status, 403);
  assert.equal((await ctx.student.put('/api/admin/events/' + id + '/content', { content_section: 'past' })).status, 403);

  // 管理员核验通过
  const verify = await ctx.admin.post('/api/admin/events/' + id + '/verify', { result: 'verified' });
  assert.equal(verify.status, 200, JSON.stringify(verify.data));
  assert.equal(verify.data.verification, 'verified');
  assert.equal(verify.data.verified_at, shiftDate(0));
  assert.ok(verify.data.event && verify.data.event.reviewed_by, '应记录核验人');

  // 核验后公开可见、可收藏
  const after = await pub.get('/api/events');
  assert.ok(after.data.some(e => e.id === id));
  const detail = await pub.get('/api/events/' + id);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.verification, 'verified');
  assert.equal(detail.data.verified_at, shiftDate(0));
  assert.equal((await ctx.student.post('/api/events/' + id + '/favorite', {})).status, 200);

  // 草稿核验后可发布
  assert.equal((await ctx.admin.post('/api/admin/events/' + draftId + '/verify', { result: 'verified' })).status, 200);
  assert.equal((await ctx.admin.post('/api/admin/ops/events/' + draftId + '/publication', { action: 'publish' })).status, 200);
  assert.ok((await pub.get('/api/events')).data.some(e => e.id === draftId));

  // 重置为待核实后立即从公开门户消失
  const reset = await ctx.admin.post('/api/admin/events/' + id + '/verify', { result: 'pending' });
  assert.equal(reset.status, 200, JSON.stringify(reset.data));
  assert.ok(!(await pub.get('/api/events')).data.some(e => e.id === id));
  assert.equal((await pub.get('/api/events/' + id)).status, 404);
  assert.ok(!(await ctx.student.get('/api/me/favorites')).data.some(f => f.event_id === id));
});

test('03 展示分区与官方来源：往届回顾 / 通知公告公示类 / 来源链接 / 日期校验', async () => {
  const id = publishEvent(rawEvent('V8-SECTION'));
  const pub = new Client();

  // 当前赛事默认在赛事大厅
  assert.ok((await pub.get('/api/events')).data.some(e => e.id === id));

  // 管理端读取配置详情（含来源类型、分区、五类官方日期）
  const settings = await ctx.admin.get('/api/admin/events/' + id + '/settings');
  assert.equal(settings.status, 200);
  assert.equal(settings.data.event.content_section, 'current');
  assert.ok(Array.isArray(settings.data.source_types) && settings.data.source_types.length > 0);
  assert.ok(settings.data.sections && settings.data.sections.past === '往届回顾');
  for (const k of ['signup_start', 'signup_end', 'preliminary', 'semifinal', 'final']) assert.ok(k in settings.data.event, '缺少 ' + k);

  // 非法分区与非法来源链接被拒绝
  assert.equal((await ctx.admin.put('/api/admin/events/' + id + '/content', { content_section: 'bad' })).status, 400);
  assert.equal((await ctx.admin.put('/api/admin/events/' + id + '/content', { source_url: 'javascript:alert(1)' })).status, 400);

  // 移入往届回顾 + 设置官方来源
  const past = await ctx.admin.put('/api/admin/events/' + id + '/content', {
    content_section: 'past', source_name: '赛事官网通知', source_url: 'https://example.edu/notice', source_type: v2.sourceTypes[0]
  });
  assert.equal(past.status, 200, JSON.stringify(past.data));
  assert.equal(past.data.event.content_section, 'past');
  assert.equal(past.data.event.source_name, '赛事官网通知');
  assert.equal(past.data.event.source_url, 'https://example.edu/notice');

  assert.ok(!(await pub.get('/api/events')).data.some(e => e.id === id), '往届赛事不应出现在赛事大厅');
  assert.ok((await pub.get('/api/events?section=past')).data.some(e => e.id === id), '往届赛事应出现在往届回顾');
  assert.equal((await pub.get('/api/events/' + id)).status, 200, '往届赛事详情仍可查看');
  assert.equal((await pub.get('/api/events?section=bad')).status, 400);

  // 移入通知公告公示类
  const publicity = await ctx.admin.put('/api/admin/events/' + id + '/content', { content_section: 'publicity' });
  assert.equal(publicity.status, 200);
  assert.ok(!(await pub.get('/api/events')).data.some(e => e.id === id));
  assert.ok(!(await pub.get('/api/events?section=past')).data.some(e => e.id === id));
  assert.ok((await pub.get('/api/events?section=publicity')).data.some(e => e.id === id));
  assert.equal((await pub.get('/api/events/' + id)).status, 200);

  // 管理端保存五类官方日期；非法日期拒绝
  const dates = {
    signup_start: shiftDate(-2), signup_end: shiftDate(6),
    preliminary: shiftDate(8), semifinal: shiftDate(12), final: shiftDate(16)
  };
  const sch = await ctx.admin.post('/api/admin/events/' + id + '/schedule', dates);
  assert.equal(sch.status, 200, JSON.stringify(sch.data));
  assert.equal(sch.data.changed, true);
  const saved = (await ctx.admin.get('/api/admin/events/' + id + '/settings')).data.event;
  for (const k of Object.keys(dates)) assert.equal(saved[k], dates[k], '官方日期未保存：' + k);
  assert.equal((await ctx.admin.post('/api/admin/events/' + id + '/schedule', { ...dates, final: '2027-02-31' })).status, 400);

  // 未公布日期保持为空，由门户显示“本届通知未发布”
  const cleared = await ctx.admin.post('/api/admin/events/' + id + '/schedule', { preliminary: '', semifinal: '', final: '' });
  assert.equal(cleared.status, 200);
  const afterClear = (await ctx.admin.get('/api/admin/events/' + id + '/settings')).data.event;
  assert.equal(afterClear.preliminary, '');

  // 核验日期校验：未来日期拒绝，指定今天允许
  assert.equal((await ctx.admin.post('/api/admin/events/' + id + '/verify', { result: 'verified', verified_at: shiftDate(2) })).status, 400);
  const recheck = await ctx.admin.post('/api/admin/events/' + id + '/verify', { result: 'verified', verified_at: shiftDate(0) });
  assert.equal(recheck.status, 200);
  assert.equal(recheck.data.verified_at, shiftDate(0));

  // 站内报名可用性字段：external-only 不可站内报名，internal + 报名中可站内报名
  await ctx.admin.put('/api/admin/events/' + id + '/content', { content_section: 'current' });
  let d = await pub.get('/api/events/' + id);
  assert.equal(d.data.settings.signup_mode, 'external');
  assert.equal(d.data.can_internal_signup, false);
  await ctx.admin.put('/api/admin/events/' + id + '/settings', { signup_mode: 'internal', fields: [] });
  d = await pub.get('/api/events/' + id);
  assert.equal(d.data.can_internal_signup, true);
});

test('04 门户与后台前端契约：文案、转义与关键入口存在', async () => {
  const portal = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'portal.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const space = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'space.js'), 'utf8');
  const v5 = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'v5.js'), 'utf8');
  assert.ok(html.includes('id="past"') && html.includes('往届回顾'), '门户缺少往届回顾板块/导航');
  assert.ok(portal.includes('本届通知未发布'), '缺少未公布日期文案');
  assert.ok(portal.includes("canInternalSignup(e) ? '查看详情与报名' : '查看详情'"), '缺少不可站内报名按钮文案');
  assert.ok(portal.includes('最后核对'), '缺少最后核对日期展示');
  assert.ok(portal.includes("esc(e.source_name || '查看官方来源')"), '官方来源名称必须转义');
  assert.ok(portal.includes('section=publicity'), '通知公告未接入公示类内容');
  assert.ok(portal.includes('/api/announcements'), '通知公告未接入公告中心');
  assert.ok(space.includes('赛事内容、官方来源与核验'), '管理端缺少内容与核验面板');
  assert.ok(space.includes('官方来源链接'), '管理端缺少官方来源链接输入');
  assert.ok(v5.includes('先去核验'), '运营中心缺少未核验提示入口');
});