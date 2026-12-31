// 2023 竞赛目录种子导入与校徽内嵌兜底测试（内存库，不依赖线上数据）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.EVENT_DB = ':memory:';
process.env.MAIL_TRANSPORT = 'json';

const { db } = require('../server/db.cjs');
const { seedCatalog2023, catalog } = require('../server/catalog-seed.cjs');
const EV = require('../server/events.cjs');
const { EMBLEM_WEBP } = require('../server/emblem-data.cjs');

test('目录数据完整：84 项、标题不重复、官网均为 http(s)', () => {
  assert.equal(catalog.events.length, 84);
  assert.equal(new Set(catalog.events.map(e => e.title)).size, 84);
  assert.equal(new Set(catalog.events.map(e => e.code)).size, 84);
  for (const e of catalog.events) assert.match(e.official_url, /^https?:\/\//, e.title);
});

test('种子导入幂等：首次导入 84 项，重复执行不新增、不覆盖', () => {
  const first = seedCatalog2023();
  assert.deepEqual(first, { total: 84, inserted: 84, skipped: 0 });
  const before = db.prepare('SELECT count(*) n FROM events').get().n;
  const second = seedCatalog2023();
  assert.deepEqual(second, { total: 84, inserted: 0, skipped: 84 });
  assert.equal(db.prepare('SELECT count(*) n FROM events').get().n, before);
});

test('导入赛事公开可见、无编造日期、状态待核实、官网保留', () => {
  const rows = EV.listPublicEvents(new URLSearchParams(), null, null);
  assert.equal(rows.length, 84);
  for (const e of rows) {
    assert.equal(e.status, '待核实', e.title);
    assert.ok(!e.signup_start && !e.signup_end, e.title);
    assert.match(e.official_source_url, /^https?:\/\//, e.title);
    assert.match(e.intro, /2023/, e.title);
  }
  const mcm = rows.find(e => e.title === '全国大学生数学建模竞赛');
  assert.equal(mcm.category, '数学建模与统计分析');
  assert.equal(mcm.official_source_url, 'http://www.mcm.edu.cn/');
  const robot = rows.find(e => e.title === '全国大学生机器人大赛-RoboTac');
  assert.equal(robot.category, '机器人与智能制造');
  assert.equal(robot.official_source_url, 'http://www.robotac.cn/');
});

test('校徽内嵌数据与仓库根 emblem.webp 一致且为 WebP', () => {
  const root = path.resolve(__dirname, '..', '..');
  const onDisk = fs.readFileSync(path.join(root, 'emblem.webp'));
  assert.ok(EMBLEM_WEBP.equals(onDisk));
  assert.equal(EMBLEM_WEBP.subarray(0, 4).toString(), 'RIFF');
  assert.equal(EMBLEM_WEBP.subarray(8, 12).toString(), 'WEBP');
});

test('级别分类：国家级79、国际5、省级0、校级0，level 筛选可用', () => {
  const byLevel = lv => EV.listPublicEvents(new URLSearchParams({ level: lv }), null, null).length;
  assert.equal(byLevel('国家级'), 79);
  assert.equal(byLevel('国际'), 5);
  assert.equal(byLevel('省级'), 0);
  assert.equal(byLevel('校级'), 0);
  for (const e of catalog.events) assert.ok(['国家级', '国际'].includes(e.level), e.title + ' ' + e.level);
});

test('首页有国家级/省级/校级分开点选的级别选项行', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const lv of ['国家级', '省级', '校级']) assert.ok(html.includes(`data-level="${lv}"`), lv);
  assert.ok(html.includes('id="levelTabs"'));
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'portal.js'), 'utf8');
  assert.ok(js.includes('data-level-count'));
  assert.ok(js.includes('暂无${lv}赛事'));
});

test('演示账号种子：幂等创建、普通学生角色、密码可登录校验', async () => {
  const { seedDemoAccount, DEMO_EMAIL, DEMO_PASSWORD } = require('../server/demo-seed.cjs');
  const auth = require('../server/auth.cjs');
  const first = seedDemoAccount();
  assert.equal(first.email, DEMO_EMAIL);
  assert.deepEqual(first.roles, ['student']);
  const second = seedDemoAccount();
  assert.equal(second.created, false);
  assert.equal(db.prepare('SELECT count(*) n FROM users WHERE email=?').get(DEMO_EMAIL).n, 1);
  const r = await auth.loginPassword({ email: DEMO_EMAIL, password: DEMO_PASSWORD, ip: '127.0.0.1', ua: 'test' });
  assert.equal(r.user.email, DEMO_EMAIL);
  assert.deepEqual(r.user.roles, ['student']);
  assert.ok(!r.user.is_platform_admin);
});
