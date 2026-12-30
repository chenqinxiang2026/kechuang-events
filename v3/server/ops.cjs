// V5.0 赛事运营：推荐等级、首页展示、热门标签、排序、展示时间与范围、运营备注、发布/下架/归档
// 同时负责赛事的多租户归属（全国共享 / 学校私有 / 学院内部）与可见性判断
const { db, tx, now, v2 } = require('./db.cjs');
const U = require('./util.cjs');
const { writeAudit } = require('./audit.cjs');

const DISPLAY_SCOPES = { all: '全部页面展示', homepage: '仅首页展示', school: '校内展示', college: '仅本院展示' };
const RECOMMEND_LABELS = { 0: '普通', 1: '推荐', 2: '重点', 3: '品牌重点' };

function defaultSchoolId() {
  const s = db.prepare('SELECT id FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get();
  return s ? s.id : 1;
}
function defaultOps(e) {
  const national = ['全国', '广东省'].includes(e.scope);
  const defId = defaultSchoolId();
  return {
    event_id: e.id, school_id: national ? defId : defId, college_id: null,
    ownership: national ? 'national' : 'school', visibility: national ? 'public' : 'school',
    source_submission_id: null, recommend_level: 0, is_key: 0, is_recommended: 0, homepage_featured: 0,
    hot_tag: null, sort_weight: 0, display_start: null, display_end: null, display_scope: 'all', ops_note: null,
    updated_by: null, updated_at: null, is_default: true
  };
}
function getEventOps(eventId) {
  const e = v2.getEvent(Number(eventId));
  if (!e) return null;
  const row = db.prepare('SELECT * FROM event_operations WHERE event_id=?').get(e.id);
  return row ? { ...row, is_default: false } : defaultOps(e);
}
function ensureOpsRow(eventId) {
  const e = v2.getEvent(Number(eventId));
  if (!e) throw U.notFound('赛事不存在');
  let row = db.prepare('SELECT * FROM event_operations WHERE event_id=?').get(e.id);
  if (!row) {
    const d = defaultOps(e);
    db.prepare(`INSERT INTO event_operations(event_id,school_id,college_id,ownership,visibility,recommend_level,is_key,is_recommended,homepage_featured,hot_tag,sort_weight,display_start,display_end,display_scope,ops_note)
      VALUES (?,?,?,?,?,0,0,0,0,NULL,0,NULL,NULL,'all',NULL)`).run(e.id, d.school_id, d.college_id, d.ownership, d.visibility);
    row = db.prepare('SELECT * FROM event_operations WHERE event_id=?').get(e.id);
  }
  return { e, ops: row };
}

/* ---------------- 可见性（多租户隔离核心） ---------------- */
// viewer 为 null 表示未登录访客（按默认学校主场处理）
function viewerCollegeIds(viewer) {
  if (!viewer) return [];
  const ids = new Set();
  for (const a of viewer.assignments || []) if (a.college_id) ids.add(a.college_id);
  for (const id of viewer.collegeIds || []) ids.add(id);
  for (const name of viewer.collegeScopes || []) {
    const c = db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(viewer.school_id || 1, String(name).trim());
    if (c) ids.add(c.id);
  }
  if (viewer.profile && viewer.profile.college_id) ids.add(viewer.profile.college_id);
  if (viewer.profile && viewer.profile.college) {
    const c = db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(viewer.school_id || 1, String(viewer.profile.college).trim());
    if (c) ids.add(c.id);
  }
  return [...ids];
}
function isSchoolWideViewer(viewer) {
  return Boolean(viewer && (viewer.roles || []).some(r => ['center_staff', 'center_director', 'super_admin', 'school_admin'].includes(r)));
}
function canViewEvent(ops, viewer) {
  const defId = defaultSchoolId();
  // A. 公开共享：全国共享赛事（national/public）或赛事中心设为公开（public）的赛事，允许所有学校查看
  if (ops.visibility === 'public' && ops.ownership !== 'college') return true;
  // V7：通过学校独立入口（已验证域名 / 路径 / 查询参数）访问的未登录访客，可查看该学校校级公开赛事与全国共享赛事，不可见他校私有赛事
  if (viewer && viewer._anonymousTenant) {
    return ops.school_id === viewer._anonymousTenant && ops.visibility === 'school' && ops.ownership !== 'college';
  }
  // 未登录访客：默认学校（广东科技学院）主站对外的校级（school）赛事公开可见；学院内部赛事不可见
  if (!viewer) return ops.school_id === defId && ops.visibility === 'school';
  // B. 学校私有 / 学院内部：仅所属学校登录用户可见（多租户隔离）
  const vs = viewer.school_id || defId;
  if (ops.school_id !== vs) return false;
  if (ops.visibility === 'college' || ops.ownership === 'college') {
    if (isSchoolWideViewer(viewer)) return true;
    return ops.college_id ? viewerCollegeIds(viewer).includes(ops.college_id) : false;
  }
  return true;
}

/* ---------------- 管理侧：赛事运营列表与设置 ---------------- */
function listOpsEvents(user, params = {}) {
  if (!user.permissions.includes('event.ops') && !user.permissions.includes('event.manage') && !user.permissions.includes('center.cockpit') && !user.permissions.includes('event.publish')) throw U.forbidden('没有赛事运营权限');
  const q = params.get ? params : new URLSearchParams(params);
  const sid = user.school_id || 1;
  const where = [], args = [];
  // 本学校赛事 + 全国共享赛事（可查看，但只有超级管理员可以修改其他租户/全国赛事归属）
  where.push(`(e.publication<>'draft' OR EXISTS (SELECT 1 FROM event_operations o2 WHERE o2.event_id=e.id AND o2.school_id=?))`);
  args.push(sid);
  const rows = db.prepare(`SELECT e.id, e.code, e.title, e.scope, e.level, e.publication, e.verification, e.verified_at, coalesce(e.content_section,'current') content_section, e.registration_url, e.notice_url, c.name category, c.id category_id, s.name source_name, s.url source_url, s.type source_type
    FROM events e JOIN categories c ON c.id=e.category_id JOIN sources s ON s.id=e.source_id
    WHERE ${where.join(' AND ')} ORDER BY e.id DESC LIMIT 1000`).all(...args)
    .map(r => {
      const e = v2.getEvent(r.id);
      const ops = getEventOps(r.id);
      if (ops.school_id !== sid && ops.ownership !== 'national') return null; // 其它学校私有赛事不可见
      const college = ops.college_id ? db.prepare('SELECT id,name FROM colleges WHERE id=?').get(ops.college_id) : null;
      return { ...r, signup_start: e.signup_start, signup_end: e.signup_end, ownership: ops.ownership, visibility: ops.visibility, college_id: ops.college_id, college_name: college ? college.name : '', recommend_level: ops.recommend_level, recommend_label: RECOMMEND_LABELS[ops.recommend_level] || '普通', is_key: ops.is_key, is_recommended: ops.is_recommended, homepage_featured: ops.homepage_featured, hot_tag: ops.hot_tag || '', sort_weight: ops.sort_weight, display_start: ops.display_start, display_end: ops.display_end, display_scope: ops.display_scope, ops_note: ops.ops_note || '', source_submission_id: ops.source_submission_id, updated_at: ops.updated_at };
    }).filter(Boolean);
  let list = rows;
  if (q.get('ownership')) list = list.filter(x => x.ownership === q.get('ownership'));
  if (q.get('publication')) list = list.filter(x => x.publication === q.get('publication'));
  if (q.get('verification')) list = list.filter(x => (x.verification || 'pending') === q.get('verification'));
  if (q.get('content_section')) list = list.filter(x => (x.content_section || 'current') === q.get('content_section'));
  if (q.get('scope')) list = list.filter(x => x.scope === q.get('scope'));
  if (q.get('featured') === '1') list = list.filter(x => x.homepage_featured);
  if (q.get('recommended') === '1') list = list.filter(x => x.is_recommended || x.recommend_level > 0);
  if (q.get('college_id')) list = list.filter(x => x.college_id === Number(q.get('college_id')));
  if (q.get('q')) { const kw = q.get('q').trim().toLowerCase(); list = list.filter(x => (x.title + ' ' + x.code + ' ' + (x.organizer || '')).toLowerCase().includes(kw)); }
  return { total: list.length, rows: list, display_scopes: DISPLAY_SCOPES, recommend_labels: RECOMMEND_LABELS };
}
function toBool(v) { return v === true || v === 1 || v === '1' || v === 'true' || v === 'on'; }
function updateEventOps(user, eventId, input, ip = '') {
  if (!user.permissions.includes('event.ops')) throw U.forbidden('没有赛事运营权限');
  const { e, ops } = ensureOpsRow(eventId);
  if ((ops.school_id || 1) !== (user.school_id || 1) && !user.roles.includes('super_admin')) throw U.forbidden('不能修改其他学校的赛事运营设置');
  const next = {
    recommend_level: input.recommend_level === undefined ? ops.recommend_level : Number(input.recommend_level),
    is_key: input.is_key === undefined ? ops.is_key : (toBool(input.is_key) ? 1 : 0),
    is_recommended: input.is_recommended === undefined ? ops.is_recommended : (toBool(input.is_recommended) ? 1 : 0),
    homepage_featured: input.homepage_featured === undefined ? ops.homepage_featured : (toBool(input.homepage_featured) ? 1 : 0),
    hot_tag: input.hot_tag === undefined ? (ops.hot_tag || '') : U.str(input.hot_tag, 20, '热门标签'),
    sort_weight: input.sort_weight === undefined ? ops.sort_weight : Number(input.sort_weight),
    display_start: input.display_start === undefined ? (ops.display_start || '') : U.checkDate(input.display_start, '展示开始日期'),
    display_end: input.display_end === undefined ? (ops.display_end || '') : U.checkDate(input.display_end, '展示结束日期'),
    display_scope: input.display_scope === undefined ? ops.display_scope : String(input.display_scope),
    ops_note: input.ops_note === undefined ? (ops.ops_note || '') : U.str(input.ops_note, 300, '运营备注')
  };
  if (![0, 1, 2, 3].includes(next.recommend_level)) throw U.bad('推荐等级只能为 0-3（普通/推荐/重点/品牌重点）');
  if (!Number.isFinite(next.sort_weight) || next.sort_weight < -999 || next.sort_weight > 999) throw U.bad('排序权重需为 -999 到 999 的数字');
  if (next.display_start && next.display_end && next.display_start > next.display_end) throw U.bad('展示开始日期不能晚于结束日期');
  if (!DISPLAY_SCOPES[next.display_scope]) throw U.bad('展示范围无效');
  let categoryId = e.category_id;
  if (input.category !== undefined && input.category !== '') {
    const c = db.prepare('SELECT id FROM categories WHERE name=?').get(String(input.category));
    if (!c) throw U.bad('赛事分类不存在');
    categoryId = c.id;
  }
  tx(() => {
    db.prepare(`UPDATE event_operations SET recommend_level=?, is_key=?, is_recommended=?, homepage_featured=?, hot_tag=?, sort_weight=?, display_start=?, display_end=?, display_scope=?, ops_note=?, updated_by=?, updated_at=datetime('now') WHERE event_id=?`)
      .run(next.recommend_level, next.is_key, next.is_recommended, next.homepage_featured, next.hot_tag || null, next.sort_weight, next.display_start || null, next.display_end || null, next.display_scope, next.ops_note || null, user.id, e.id);
    if (categoryId !== e.category_id) db.prepare("UPDATE events SET category_id=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(categoryId, e.id);
    v2.revision(e.id, 'V5运营:' + user.name, 'event_ops_update');
    writeAudit({ actor: user, action: 'event_ops_updated', targetType: 'event', targetId: e.id, oldState: `推荐等级${ops.recommend_level}`, newState: `推荐等级${next.recommend_level}`, detail: JSON.stringify({ ...next, category_changed: categoryId !== e.category_id }), ip });
  });
  return { ok: true, ops: getEventOps(e.id) };
}
function setEventPublication(user, eventId, action, input = {}, ip = '') {
  if (!user.permissions.includes('event.publish')) throw U.forbidden('没有发布/下架赛事的权限');
  const { e, ops } = ensureOpsRow(eventId);
  if ((ops.school_id || 1) !== (user.school_id || 1) && !user.roles.includes('super_admin')) throw U.forbidden('不能操作其他学校的赛事');
  const map = { publish: ['draft', 'offline', 'archived'], offline: ['published'], archive: ['published', 'offline'] };
  const targets = map[action];
  if (!targets) throw U.bad('操作无效，只能为 publish / offline / archive');
  if (!targets.includes(e.publication)) throw U.conflict(`当前发布状态「${e.publication}」不能执行该操作`);
  if (action === 'publish' && e.verification !== 'verified') throw U.conflict('赛事尚未核验通过，请先在赛事配置中完成核验再发布');
  const nextPub = action === 'publish' ? 'published' : action === 'offline' ? 'offline' : 'archived';
  const note = U.str(input.note, 200, '操作说明');
  tx(() => {
    db.prepare('UPDATE events SET publication=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(nextPub, e.id);
    v2.revision(e.id, 'V5发布:' + user.name, nextPub);
    writeAudit({ actor: user, action: 'event_' + nextPub, targetType: 'event', targetId: e.id, oldState: e.publication, newState: nextPub, detail: note || e.title, ip });
  });
  return { ok: true, publication: nextPub };
}

module.exports = { DISPLAY_SCOPES, RECOMMEND_LABELS, defaultSchoolId, defaultOps, getEventOps, ensureOpsRow, canViewEvent, viewerCollegeIds, isSchoolWideViewer, listOpsEvents, updateEventOps, setEventPublication, toBool };