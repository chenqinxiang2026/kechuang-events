// V5.0 数据中心与统计报表：学校/学院维度、时间范围、赛事类别筛选、趋势、状态分布、排行榜与 Excel(CSV) 导出、快照
const { db, now } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const org = require('./org.cjs');

function qObj(params) { return params && params.get ? params : new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])); }
function inRange(dateStr, q) {
  const s = String(dateStr || '');
  if (q.get('year') && s.slice(0, 4) !== q.get('year')) return false;
  if (q.get('from') && s.slice(0, 10) < q.get('from')) return false;
  if (q.get('to') && s.slice(0, 10) > q.get('to')) return false;
  return true;
}
function resolveScope(user, q) {
  const sid = user.school_id || 1;
  const wide = user.permissions.includes('stats.view') || user.permissions.includes('center.cockpit');
  if (wide) {
    if (q.get('college_id') && q.get('college_id') !== 'all') {
      const c = org.assertCollege(user, Number(q.get('college_id')));
      return { sid, collegeFilter: [c.id], collegeId: c.id, wide: true };
    }
    return { sid, collegeFilter: null, collegeId: null, wide: true };
  }
  if (!user.permissions.includes('college.stats.view')) throw U.forbidden('没有查看统计数据的权限');
  const my = org.userCollegeIds(user);
  if (!my.length) throw U.forbidden('当前账号尚未绑定学院，无法查看学院统计');
  if (q.get('college_id') && q.get('college_id') !== 'all' && q.get('college_id') !== '') {
    const id = Number(q.get('college_id'));
    if (!my.includes(id)) throw U.forbidden('无权查看其他学院的数据');
    return { sid, collegeFilter: [id], collegeId: id, wide: false };
  }
  return { sid, collegeFilter: my, collegeId: my.length === 1 ? my[0] : null, wide: false };
}

// 一次装载学校数据并按学院范围/时间范围过滤
function loadData(user, params = {}) {
  const q = qObj(params);
  const scope = resolveScope(user, q);
  const { sid, collegeFilter } = scope;
  const inCol = (cid) => !collegeFilter || (cid != null && collegeFilter.includes(Number(cid)));
  const catName = Object.fromEntries(db.prepare('SELECT id, name FROM categories').all().map(c => [c.id, c.name]));
  const defId = org.defaultSchool().id;
  const opsMap = Object.fromEntries(db.prepare('SELECT * FROM event_operations').all().map(o => [o.event_id, o]));

  // 学院范围账号只统计本学院用户；全校范围（赛事中心/超管）统计全校
  const users = db.prepare(`SELECT u.id, u.name, u.email, u.created_at, u.status, p.college_id, p.college, p.major, p.grade, p.student_no FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.school_id=?`).all(sid).filter(u => inRange(u.created_at, q) && inCol(u.college_id));
  const activeUserIds = new Set(users.map(u => u.id));
  const roleMap = {};
  for (const r of db.prepare(`SELECT ur.user_id, r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.status='approved' UNION SELECT ra.user_id, ra.role_code FROM role_assignments ra WHERE ra.status='active'`).all()) {
    if (!activeUserIds.has(r.user_id)) continue;
    (roleMap[r.user_id] ||= new Set()).add(r.code);
  }
  const roleOf = (uid) => roleMap[uid] || new Set();
  for (const u of users) u.roles = [...roleOf(u.id)];

  const events = db.prepare('SELECT id, code, title, scope, level, category_id, publication, created_at, updated_at FROM events').all().map(e => {
    const o = opsMap[e.id] || { event_id: e.id, school_id: defId, college_id: null, ownership: ['全国', '广东省'].includes(e.scope) ? 'national' : 'school', visibility: ['全国', '广东省'].includes(e.scope) ? 'public' : 'school', recommend_level: 0, is_key: 0, is_recommended: 0, homepage_featured: 0, hot_tag: null };
    return { ...e, category: catName[e.category_id] || '其他', ops: o };
  }).filter(e => (e.ops.school_id === sid || (e.ops.ownership === 'national' && sid === defId)) && inCol(e.ops.college_id) && inRange(e.created_at, q));
  const eventIds = new Set(events.map(e => e.id));

  const regsAll = db.prepare(`SELECT r.id, r.event_id, r.status, r.mode, r.created_at, r.user_id, u.name user_name, p.college_id, p.major, p.grade, p.student_no FROM competition_registrations r JOIN users u ON u.id=r.user_id LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.school_id=?`).all(sid);
  const regs = regsAll.filter(r => inCol(r.college_id) && inRange(r.created_at, q));
  const evById = Object.fromEntries(events.map(e => [e.id, e]));

  const awardsAll = db.prepare(`SELECT a.id, a.event_id, a.user_id, a.title, a.award_level, a.award_name, a.award_time, a.source, a.status, a.official_status, a.created_at, a.college_id, p.college_id profile_college_id, p.major, p.grade FROM awards a JOIN users u ON u.id=a.user_id LEFT JOIN user_profiles p ON p.user_id=a.user_id WHERE u.school_id=?`).all(sid);
  const awards = awardsAll.map(a => ({ ...a, eff_college_id: a.college_id || a.profile_college_id || null })).filter(a => inCol(a.eff_college_id) && inRange(a.created_at, q));

  const subs = db.prepare("SELECT * FROM college_competition_submissions WHERE school_id=?").all(sid).filter(s => inCol(s.college_id) && inRange(s.created_at, q));
  const teams = db.prepare('SELECT t.id, t.event_id, t.name, t.status, t.college_id, t.created_at, p.college_id captain_college FROM teams t LEFT JOIN user_profiles p ON p.user_id=t.captain_user_id WHERE t.school_id=?').all(sid)
    .map(t => ({ ...t, eff_college_id: t.college_id || t.captain_college || null })).filter(t => inCol(t.eff_college_id) && inRange(t.created_at, q));
  const anns = db.prepare("SELECT id, title, category, visibility, status, college_id, published_at, created_at FROM announcements WHERE school_id=?").all(sid)
    .filter(a => (!collegeFilter || (a.college_id && collegeFilter.includes(a.college_id)) || (a.visibility === 'school_public' && scope.wide)) && inRange(a.created_at, q));

  return { q, scope, users, roleOf, events, eventIds, evById, regs, awards, subs, teams, anns, catName };
}

function compute(data) {
  const { users, roleOf, events, regs, awards, subs, teams, anns } = data;
  const today = U.todayCN();
  const evStatus = (e) => {
    const sched = db.prepare('SELECT kind, date FROM schedules WHERE event_id=? AND kind IN (\'signup_start\',\'signup_end\')').all(e.id);
    const m = Object.fromEntries(sched.map(x => [x.kind, x.date]));
    if (!m.signup_start && !m.signup_end) return '待核实';
    if (m.signup_end && m.signup_end < today) return '已截止';
    if (m.signup_start && m.signup_start > today) return '即将开始';
    return (m.signup_start && m.signup_end) ? '报名中' : '待核实';
  };
  const published = events.filter(e => e.publication === 'published');
  const evStatusMap = {}; for (const e of published) evStatusMap[e.id] = evStatus(e);
  const regByStatus = {}, subByStatus = {}, awardByOfficial = {}, evByScope = {}, evByOwnership = {}, evByCategory = {}, regByCategory = {}, userByRole = {};
  for (const k of ['draft', 'pending_submit', 'pending_review', 'approved', 'returned', 'cancelled', 'completed']) regByStatus[k] = 0;
  for (const k of Object.keys(C.SUBMISSION_STATUS)) subByStatus[k] = 0;
  for (const k of Object.keys(C.AWARD_OFFICIAL)) awardByOfficial[k] = 0;
  for (const r of regs) regByStatus[r.status] = (regByStatus[r.status] || 0) + 1;
  for (const s of subs) subByStatus[s.status] = (subByStatus[s.status] || 0) + 1;
  for (const a of awards) awardByOfficial[a.official_status || 'self_reported'] = (awardByOfficial[a.official_status || 'self_reported'] || 0) + 1;
  for (const e of published) {
    evByScope[e.scope] = (evByScope[e.scope] || 0) + 1;
    evByOwnership[e.ops.ownership] = (evByOwnership[e.ops.ownership] || 0) + 1;
    evByCategory[e.category] = (evByCategory[e.category] || 0) + 1;
  }
  for (const r of regs) { const e = data.evById[r.event_id]; if (e) regByCategory[e.category] = (regByCategory[e.category] || 0) + 1; }
  for (const u of users) for (const role of u.roles) userByRole[role] = (userByRole[role] || 0) + 1;
  const statusCount = (s) => Object.values(evStatusMap).filter(x => x === s).length;
  const summary = {
    users: users.length,
    students: users.filter(u => u.roles.includes('student')).length,
    teachers: users.filter(u => u.roles.includes('teacher')).length,
    events_total: events.length, events_published: published.length,
    events_registering: statusCount('报名中'), events_soon: statusCount('即将开始'), events_ended: statusCount('已截止'), events_unknown: statusCount('待核实'),
    events_homepage: published.filter(e => e.ops.homepage_featured).length,
    events_recommended: published.filter(e => e.ops.is_recommended || e.ops.is_key || e.ops.recommend_level > 0).length,
    registrations_total: regs.length, registrations_pending: regByStatus.pending_review || 0, registrations_approved: regByStatus.approved || 0, registrations_completed: regByStatus.completed || 0,
    teams_total: teams.filter(t => t.status === 'active').length,
    awards_total: awards.length, awards_college_approved: awardByOfficial.college_approved || 0, awards_school_approved: awardByOfficial.school_approved || 0, awards_self_reported: awardByOfficial.self_reported || 0,
    submissions_total: subs.length, submissions_pending_review: (subByStatus.submitted || 0) + (subByStatus.under_review || 0), submissions_published: subByStatus.published || 0, submissions_scheduled: subByStatus.scheduled || 0, submissions_returned: subByStatus.returned || 0,
    announcements_published: anns.filter(a => a.status === 'published').length
  };
  summary.registration_approval_rate = regs.length ? Math.round(((regByStatus.approved || 0) + (regByStatus.completed || 0)) * 100 / regs.length) : 0;
  summary.award_official_rate = awards.length ? Math.round((awardByOfficial.school_approved || 0) * 100 / awards.length) : 0;
  return { summary, regByStatus, subByStatus, awardByOfficial, evByScope, evByOwnership, evByCategory, regByCategory, userByRole, evStatusMap };
}
function monthKey(s) { return String(s || '').slice(0, 7); }
function lastMonths(n = 6) {
  const out = []; const d = new Date();
  const cn = new Date(Date.now() + 8 * 3600 * 1000);
  for (let i = n - 1; i >= 0; i--) { const y = cn.getUTCFullYear(), m = cn.getUTCMonth() - i; const dt = new Date(Date.UTC(y, m, 1)); out.push(dt.toISOString().slice(0, 7)); }
  return out;
}
function trends(data, months = 6) {
  const keys = lastMonths(months);
  const mk = () => Object.fromEntries(keys.map(k => [k, 0]));
  const t = { months: keys, registrations: mk(), awards: mk(), submissions: mk(), announcements: mk(), users: mk() };
  for (const r of data.regs) { const k = monthKey(r.created_at); if (k in t.registrations) t.registrations[k] += 1; }
  for (const a of data.awards) { const k = monthKey(a.created_at); if (k in t.awards) t.awards[k] += 1; }
  for (const s of data.subs) { const k = monthKey(s.created_at); if (k in t.submissions) t.submissions[k] += 1; }
  for (const a of data.anns) { const k = monthKey(a.created_at); if (k in t.announcements) t.announcements[k] += 1; }
  for (const u of data.users) { const k = monthKey(u.created_at); if (k in t.users) t.users[k] += 1; }
  return t;
}
function byCollege(user, params = {}, scoped = false) {
  const q = qObj(params);
  const scope = resolveScope(user, q);
  if (!scope.wide && !scoped) throw U.forbidden('学院维度排行仅赛事中心或超级管理员可查看');
  const sid = scope.sid;
  const allCols = db.prepare('SELECT id, code, name FROM colleges WHERE school_id=? ORDER BY sort_order, id').all(sid);
  const cols = scope.wide ? allCols : allCols.filter(c => (scope.collegeFilter || []).includes(c.id));
  const data = loadData(user, { ...Object.fromEntries(q.entries()), college_id: '' });
  const rows = cols.map(c => {
    const students = data.users.filter(u => u.college_id === c.id && u.roles.includes('student')).length;
    const collegeEvents = data.events.filter(e => e.ops.college_id === c.id && e.publication === 'published');
    const regs = data.regs.filter(r => r.college_id === c.id);
    const awards = data.awards.filter(a => a.eff_college_id === c.id);
    const subs = data.subs.filter(s => s.college_id === c.id);
    const teamsN = data.teams.filter(t => t.eff_college_id === c.id && t.status === 'active').length;
    const approvedRegs = regs.filter(r => ['approved', 'completed'].includes(r.status)).length;
    return {
      college_id: c.id, college_name: c.name, students, events_published: collegeEvents.length,
      registrations: regs.length, registrations_approved: approvedRegs,
      approval_rate: regs.length ? Math.round(approvedRegs * 100 / regs.length) : 0,
      awards_total: awards.length, awards_school_approved: awards.filter(a => a.official_status === 'school_approved').length,
      awards_college_approved: awards.filter(a => a.official_status === 'college_approved').length,
      submissions: subs.length, submissions_published: subs.filter(s => s.status === 'published').length, teams: teamsN,
      score: regs.length + awards.length * 3 + collegeEvents.length * 2 + approvedRegs * 2
    };
  });
  rows.sort((a, b) => b.score - a.score || b.registrations - a.registrations || a.college_id - b.college_id);
  rows.forEach((r, i) => { r.rank = i + 1; });
  return rows;
}

/* ---------------- 对外接口 ---------------- */
function dashboard(user, params = {}) {
  const data = loadData(user, params);
  const c = compute(data);
  const scopeInfo = { college_id: data.scope.collegeId, college_filter: data.scope.collegeFilter, is_school_wide: data.scope.wide, filters: { year: data.q.get('year') || '', from: data.q.get('from') || '', to: data.q.get('to') || '' } };
  return { generated_at: now(), scope: scopeInfo, ...c, trends: trends(data), top_events: topEvents(data), colleges: orgList(user, data.scope), categories: v2Categories() };
}
function orgList(user, scope) {
  if (!scope.wide) return [];
  return db.prepare('SELECT id, name FROM colleges WHERE school_id=? ORDER BY sort_order, id').all(scope.sid);
}
function v2Categories() { return db.prepare('SELECT name FROM categories ORDER BY id').all().map(c => c.name); }
function topEvents(data) {
  const counts = {};
  for (const r of data.regs) if (r.status !== 'cancelled') counts[r.event_id] = (counts[r.event_id] || 0) + 1;
  return Object.entries(counts).map(([eid, n]) => { const e = data.evById[Number(eid)]; return e ? { event_id: e.id, title: e.title, category: e.category, registrations: n } : null; }).filter(Boolean).sort((a, b) => b.registrations - a.registrations).slice(0, 8);
}
function exportCsv(user, params = {}, type = 'summary') {
  const canSchool = user.permissions.includes('stats.export');
  // 校级：stats.export；学院级：需具备 college.stats.view 且承担学院管理/导出职责（如学院管理员，拥有 registration.export 或 college.event.manage）；学院负责人只读统计不可导出
  const canCollege = !canSchool && user.permissions.includes('college.stats.view') && (user.permissions.includes('registration.export') || user.permissions.includes('college.event.manage')) && org.userCollegeIds(user).length > 0;
  if (!canSchool && !canCollege) throw U.forbidden('没有导出统计报表的权限');
  const data = loadData(user, params);
  const c = compute(data);
  const stamp = U.todayCN().replace(/-/g, '');
  let headers, rows, filename;
  if (type === 'summary') {
    headers = ['指标', '数值'];
    rows = [['学生数', c.summary.students], ['教师数', c.summary.teachers], ['已发布赛事', c.summary.events_published], ['报名中赛事', c.summary.events_registering], ['报名总数', c.summary.registrations_total], ['待审核报名', c.summary.registrations_pending], ['审核通过报名', c.summary.registrations_approved], ['团队数', c.summary.teams_total], ['获奖总数', c.summary.awards_total], ['学院审核通过获奖', c.summary.awards_college_approved], ['学校认证获奖', c.summary.awards_school_approved], ['学院提交赛事', c.summary.submissions_total], ['待审核学院赛事', c.summary.submissions_pending_review], ['已发布学院赛事', c.summary.submissions_published]].map(r => r.map(String));
    filename = `统计汇总_${stamp}.csv`;
  } else if (type === 'colleges') {
    const list = byCollege(user, params, true);
    headers = ['排名', '学院', '学生数', '已发布赛事', '报名数', '审核通过报名', '通过率(%)', '获奖总数', '学院审核通过', '学校认证', '学院提交赛事', '已发布学院赛事', '团队数', '综合得分'];
    rows = list.map(r => [r.rank, r.college_name, r.students, r.events_published, r.registrations, r.registrations_approved, r.approval_rate, r.awards_total, r.awards_college_approved, r.awards_school_approved, r.submissions, r.submissions_published, r.teams, r.score].map(String));
    filename = `学院统计排行_${stamp}.csv`;
  } else if (type === 'events') {
    headers = ['赛事ID', '赛事名称', '类别', '级别', '来源范围', '发布状态', '归属', '发布时间', '报名状态', '推荐等级', '首页展示'];
    rows = data.events.map(e => [e.id, e.title, e.category, e.level || '', e.scope, e.publication, e.ops.ownership, e.created_at, c.evStatusMap[e.id] || '-', e.ops.recommend_level || 0, e.ops.homepage_featured ? '是' : '否'].map(String));
    filename = `赛事统计_${stamp}.csv`;
  } else if (type === 'registrations') {
    headers = ['报名ID', '学生', '学号', '专业', '赛事', '报名方式', '状态', '提交时间'];
    rows = data.regs.map(r => [r.id, r.user_name, r.student_no || '', r.major || '', (data.evById[r.event_id] || {}).title || '', r.mode, C.REG_STATUS[r.status] || r.status, r.created_at].map(String));
    filename = `报名明细_${stamp}.csv`;
  } else if (type === 'awards') {
    headers = ['获奖ID', '学生', '赛事/项目', '获奖级别', '奖项', '获奖时间', '来源', '认证状态', '记录时间'];
    rows = data.awards.map(a => [a.id, data.users.find(u => u.id === a.user_id)?.name || '', a.title, a.award_level || '', a.award_name || '', a.award_time || '', a.source, C.AWARD_OFFICIAL[a.official_status] || a.official_status, a.created_at].map(String));
    filename = `获奖明细_${stamp}.csv`;
  } else if (type === 'submissions') {
    headers = ['提交ID', '学院', '赛事名称', '类型', '状态', '版本', '创建时间', '最近更新', '发布时间'];
    rows = data.subs.map(s => [s.id, (db.prepare('SELECT name FROM colleges WHERE id=?').get(s.college_id) || {}).name || '', s.title, C.SUBMISSION_TYPES[s.type] || s.type, C.SUBMISSION_STATUS[s.status] || s.status, s.version_no, s.created_at, s.updated_at, s.publish_at || ''].map(String));
    filename = `学院赛事提交_${stamp}.csv`;
  } else {
    throw U.bad('导出类型无效，只能为 summary / colleges / events / registrations / awards / submissions');
  }
  const csv = U.toCsv(headers, rows);
  writeAudit({ actor: user, action: 'stats_exported', targetType: 'analytics', targetId: type, detail: `${filename}（${rows.length} 行）`, ip: '' });
  return { filename, csv, rows: rows.length };
}

function snapshot(user, input = {}, ip = '') {
  if (!user.permissions.includes('stats.export') && !user.permissions.includes('settings.manage')) throw U.forbidden('没有生成统计快照的权限');
  const period = ['day', 'month'].includes(input.period) ? input.period : 'day';
  const today = U.todayCN();
  const key = period === 'month' ? today.slice(0, 7) : today;
  const d = dashboard(user, {});
  const payload = { summary: d.summary, regByStatus: d.regByStatus, subByStatus: d.subByStatus, awardByOfficial: d.awardByOfficial, evByScope: d.evByScope, evByCategory: d.evByCategory, userByRole: d.userByRole, top_events: d.top_events };
  db.prepare(`INSERT INTO analytics_snapshots(school_id,snapshot_date,period,payload_json,created_by) VALUES (?,?,?,?,?)
    ON CONFLICT(school_id,snapshot_date,period) DO UPDATE SET payload_json=excluded.payload_json, created_by=excluded.created_by, created_at=datetime('now')`).run(user.school_id || 1, key, period, JSON.stringify(payload), user.id);
  const row = db.prepare('SELECT * FROM analytics_snapshots WHERE school_id=? AND snapshot_date=? AND period=?').get(user.school_id || 1, key, period);
  writeAudit({ actor: user, action: 'analytics_snapshot_saved', targetType: 'analytics', targetId: row.id, newState: key, detail: `周期 ${period} · ${key}`, ip });
  return { ok: true, snapshot: { ...row, payload: JSON.parse(row.payload_json) } };
}
function listSnapshots(user) {
  if (!user.permissions.includes('stats.view') && !user.permissions.includes('stats.export') && !user.permissions.includes('center.cockpit')) throw U.forbidden('没有查看统计快照的权限');
  return db.prepare('SELECT s.*, u.name created_by_name FROM analytics_snapshots s LEFT JOIN users u ON u.id=s.created_by WHERE s.school_id=? ORDER BY s.snapshot_date DESC, s.id DESC LIMIT 60').all(user.school_id || 1)
    .map(s => ({ ...s, payload: U.jsonParse(s.payload_json, {}) }));
}

module.exports = { qObj, inRange, resolveScope, loadData, compute, trends, byCollege, dashboard, exportCsv, snapshot, listSnapshots };