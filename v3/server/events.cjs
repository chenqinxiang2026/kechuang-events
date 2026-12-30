// 赛事公开查询与报名设置（基于 V2.0 的 events / schedules 表，不修改其字段结构）
const { db, v2, tx } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const ops = require('./ops.cjs');

function eventStatus(e) {
  const today = U.todayCN();
  if (!e.signup_start && !e.signup_end) return '待核实';
  if (e.signup_end && e.signup_end < today) return '已截止';
  if (e.signup_start && e.signup_start > today) return '即将开始';
  return e.signup_start && e.signup_end ? '报名中' : '待核实';
}
function safeUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  try { const u = new URL(s); return ['http:', 'https:'].includes(u.protocol) ? u.href : ''; } catch { return ''; }
}
function defaultSettings(e) {
  return {
    event_id: e.id, signup_mode: 'external', external_url: safeUrl(e.registration_url || e.notice_url || ''),
    fields_json: '[]', min_team_size: 1, max_team_size: 1, team_allowed: 0, allow_teacher: 1,
    instructions: '', updated_by: null, updated_at: null, is_default: true
  };
}
function getEventSettings(eventId, event = null) {
  const e = event || v2.getEvent(eventId);
  if (!e) throw U.notFound('赛事不存在');
  const row = db.prepare('SELECT * FROM event_settings WHERE event_id=?').get(eventId);
  return row ? { ...row, is_default: false } : defaultSettings(e);
}
function parseFields(row) {
  return U.jsonParse(row.fields_json || '[]', []);
}

function publicOps(o) {
  return {
    ownership: o.ownership, visibility: o.visibility, college_id: o.college_id || null,
    recommend_level: o.recommend_level || 0, is_key: o.is_key || 0, is_recommended: o.is_recommended || 0,
    homepage_featured: o.homepage_featured || 0, hot_tag: o.hot_tag || '', sort_weight: o.sort_weight || 0,
    display_start: o.display_start || '', display_end: o.display_end || '', display_scope: o.display_scope || 'all'
  };
}
// viewer 为 null 表示未登录访客；V5 按学校归属/学院内部范围过滤可见赛事；V7 支持学校独立入口租户视角
function tenantViewer(viewer, tenantSchoolId) {
  if (viewer) return viewer;
  if (tenantSchoolId) return { _anonymousTenant: Number(tenantSchoolId), roles: [], school_id: Number(tenantSchoolId), permissions: [] };
  return null;
}
function listPublicEvents(params = {}, viewer = null, tenantSchoolId = null) {
  viewer = tenantViewer(viewer, tenantSchoolId);
  const q = params.get ? params : new URLSearchParams(params);
  const args = [];
  const where = ["e.publication='published'"];
  if (q.get('q')) {
    where.push("(instr(lower(coalesce(e.title,'')),lower(?))>0 OR instr(lower(coalesce(e.organizer,'')),lower(?))>0 OR instr(lower(coalesce(e.host,'')),lower(?))>0)");
    args.push(q.get('q'), q.get('q'), q.get('q'));
  }
  for (const [key, col] of [['category', 'c.name'], ['level', 'e.level'], ['scope', 'e.scope']]) {
    if (q.get(key)) { where.push(col + '=?'); args.push(q.get(key)); }
  }
  const today = U.todayCN();
  let rows = db.prepare(`SELECT e.id FROM events e JOIN categories c ON c.id=e.category_id WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC, e.id DESC`).all(...args)
    .map(r => v2.getEvent(r.id))
    .map(e => {
      const s = getEventSettings(e.id, e);
      const o = ops.getEventOps(e.id);
      return {
        ...e, status: eventStatus(e),
        signup_mode: s.signup_mode, internal_open: s.signup_mode !== 'external',
        external_url: s.external_url, team_allowed: s.team_allowed, max_team_size: s.max_team_size,
        min_team_size: s.min_team_size, allow_teacher: s.allow_teacher, ...publicOps(o), _ops: o
      };
    })
    .filter(e => ops.canViewEvent(e._ops, viewer))
    .filter(e => !(e.display_start && today < e.display_start) && !(e.display_end && today > e.display_end))
    .map(({ _ops, ...rest }) => rest);
  const status = q.get('status');
  if (status) rows = rows.filter(e => e.status === status);
  if (q.get('signup') === 'internal') rows = rows.filter(e => e.internal_open);
  if (q.get('year')) rows = rows.filter(e => (e.signup_start || e.signup_end || e.created_at || '').slice(0, 4) === q.get('year'));
  if (q.get('featured') === '1') rows = rows.filter(e => e.homepage_featured);
  if (q.get('recommended') === '1') rows = rows.filter(e => e.is_recommended || e.is_key || e.recommend_level > 0);
  if (q.get('sort') === 'deadline') rows.sort((a, b) => (a.signup_end || '9999').localeCompare(b.signup_end || '9999'));
  if (q.get('sort') === 'recommended') rows.sort((a, b) => (b.homepage_featured - a.homepage_featured) || (b.is_key - a.is_key) || (b.is_recommended - a.is_recommended) || (b.recommend_level - a.recommend_level) || (b.sort_weight - a.sort_weight) || (b.id - a.id));
  return rows;
}

function getPublicEvent(id, viewer = null, tenantSchoolId = null) {
  viewer = tenantViewer(viewer, tenantSchoolId);
  const e = v2.getEvent(Number(id));
  if (!e || e.publication !== 'published') throw U.notFound('赛事不存在或未发布');
  const o = ops.getEventOps(e.id);
  if (!ops.canViewEvent(o, viewer)) throw U.notFound('赛事不存在或未发布');
  const s = getEventSettings(e.id, e);
  return { ...e, status: eventStatus(e), ...publicOps(o), settings: { ...s, fields: parseFields(s) } };
}

/* ---------------- 报名设置（赛事中心工作人员/负责人） ---------------- */
function validateFields(input) {
  if (!Array.isArray(input)) throw U.bad('报名表字段配置格式不正确');
  if (input.length > 20) throw U.bad('动态字段最多 20 个');
  const seen = new Set();
  return input.map((f, i) => {
    const key = String(f.key ?? '').trim();
    const label = U.reqStr(f.label, 40, `第 ${i + 1} 个字段的名称`);
    if (!C.FIELD_KEY_RE.test(key)) throw U.bad(`第 ${i + 1} 个字段的标识只能由字母开头的字母、数字、下划线组成`);
    if (key.startsWith('_')) throw U.bad('字段标识不能以下划线开头');
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw U.bad('字段标识无效');
    if (seen.has(key)) throw U.bad('字段标识不能重复：' + key);
    seen.add(key);
    const type = String(f.type || 'text');
    if (!C.FIELD_TYPES.includes(type)) throw U.bad('字段类型无效：' + type);
    let options = [];
    if (type === 'select') {
      options = (Array.isArray(f.options) ? f.options : String(f.options || '').split(/[\n,，]/)).map(x => String(x).trim()).filter(Boolean);
      if (!options.length) throw U.bad(`字段「${label}」是下拉选择，至少需要一个选项`);
      if (options.length > 30) throw U.bad(`字段「${label}」选项最多 30 个`);
    }
    return { key, label, type, required: Boolean(f.required), options, placeholder: U.str(f.placeholder, 80, '提示文字') };
  });
}

function validateFieldValues(fields, data) {
  const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const out = {};
  for (const f of fields) {
    let v = src[f.key];
    if (f.type === 'checkbox') {
      const b = v === true || v === 'true' || v === 'on' || v === 1 || v === '1';
      if (f.required && !b) throw U.bad(`请勾选「${f.label}」`);
      out[f.key] = b; continue;
    }
    v = v === null || v === undefined ? '' : String(v).trim();
    if (v.length > 2000) throw U.bad(`「${f.label}」内容过长`);
    if (f.required && !v) throw U.bad(`请填写「${f.label}」`);
    if (v) {
      if (f.type === 'number' && !/^-?\d+(\.\d+)?$/.test(v)) throw U.bad(`「${f.label}」需要填写数字`);
      if (f.type === 'date') U.checkDate(v, `「${f.label}」`);
      if (f.type === 'email' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw U.bad(`「${f.label}」邮箱格式不正确`);
      if (f.type === 'phone' && !/^[0-9+\-\s]{6,20}$/.test(v)) throw U.bad(`「${f.label}」电话格式不正确`);
      if (f.type === 'select' && !f.options.includes(v)) throw U.bad(`「${f.label}」的选项无效`);
    }
    out[f.key] = v;
  }
  return out;
}

function updateSettings(eventId, input, actor, ip = '') {
  const e = v2.getEvent(Number(eventId));
  if (!e) throw U.notFound('赛事不存在');
  const old = getEventSettings(e.id, e);
  const mode = String(input.signup_mode || '');
  if (!C.SIGNUP_MODES.includes(mode)) throw U.bad('报名方式无效，只能为 internal / external / both');
  const externalUrl = input.external_url ? safeUrl(input.external_url) : '';
  if (input.external_url && !externalUrl) throw U.bad('官方报名链接必须以 http:// 或 https:// 开头');
  const fields = validateFields(input.fields || []);
  const teamAllowed = Boolean(input.team_allowed);
  let minSize = Number(input.min_team_size ?? 1), maxSize = Number(input.max_team_size ?? 1);
  if (!Number.isInteger(minSize) || !Number.isInteger(maxSize) || minSize < 1 || maxSize < 1 || minSize > 50 || maxSize > 50) throw U.bad('团队人数需为 1-50 的整数');
  if (minSize > maxSize) throw U.bad('最少人数不能大于最多人数');
  if (teamAllowed && maxSize < 2) throw U.bad('允许组队时最多人数至少为 2');
  if (mode !== 'external' && !teamAllowed) { minSize = 1; maxSize = 1; }
  const instructions = U.str(input.instructions, 2000, '报名说明');
  const allowTeacher = input.allow_teacher === undefined ? true : Boolean(input.allow_teacher);
  tx(() => {
    db.prepare(`INSERT INTO event_settings(event_id,signup_mode,external_url,fields_json,min_team_size,max_team_size,team_allowed,allow_teacher,instructions,updated_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'))
      ON CONFLICT(event_id) DO UPDATE SET signup_mode=excluded.signup_mode, external_url=excluded.external_url, fields_json=excluded.fields_json,
        min_team_size=excluded.min_team_size, max_team_size=excluded.max_team_size, team_allowed=excluded.team_allowed, allow_teacher=excluded.allow_teacher,
        instructions=excluded.instructions, updated_by=excluded.updated_by, updated_at=datetime('now')`)
      .run(e.id, mode, externalUrl || null, JSON.stringify(fields), minSize, maxSize, teamAllowed ? 1 : 0, allowTeacher ? 1 : 0, instructions, actor.id);
    writeAudit({ actor, action: 'event_settings_updated', targetType: 'event', targetId: e.id, oldState: old.signup_mode, newState: mode, detail: JSON.stringify({ mode, externalUrl, fields: fields.length, teamAllowed, minSize, maxSize }), ip });
  });
  return getEventSettings(e.id, e);
}

// 修改赛事报名起止时间，并向已报名/收藏/有草稿的同学发送时间变更通知
function updateSchedule(eventId, input, actor, ip = '') {
  const e = v2.getEvent(Number(eventId));
  if (!e) throw U.notFound('赛事不存在');
  const start = U.checkDate(input.signup_start ?? '', '报名开始日期');
  const end = U.checkDate(input.signup_end ?? '', '报名截止日期');
  if (start && end && start > end) throw U.bad('报名开始日期不能晚于截止日期');
  const old = { signup_start: e.signup_start || '', signup_end: e.signup_end || '' };
  if (old.signup_start === start && old.signup_end === end) return { ok: true, changed: false };
  tx(() => {
    const up = db.prepare('INSERT INTO schedules(event_id,kind,date) VALUES (?,?,?) ON CONFLICT(event_id,kind) DO UPDATE SET date=excluded.date');
    up.run(e.id, 'signup_start', start || null); up.run(e.id, 'signup_end', end || null);
    v2.revision(e.id, 'V3:' + actor.name, 'schedule_update');
    writeAudit({ actor, action: 'event_schedule_updated', targetType: 'event', targetId: e.id, oldState: `${old.signup_start}~${old.signup_end}`, newState: `${start}~${end}`, ip });
  });
  const audience = db.prepare(`SELECT DISTINCT uid FROM (
      SELECT user_id uid FROM competition_registrations WHERE event_id=? AND status NOT IN ('cancelled')
      UNION SELECT user_id uid FROM user_favorites WHERE event_id=?
      UNION SELECT tm.user_id uid FROM team_members tm JOIN teams t ON t.id=tm.team_id WHERE t.event_id=? AND t.status='active'
    )`).all(e.id, e.id, e.id);
  const fmt = v => v || '待定';
  for (const { uid } of audience) {
    notifyUser(uid, { type: 'event_changed', title: '赛事报名时间变更', content: `你关注的赛事「${e.title}」报名时间已变更：报名开始 ${fmt(start)}，报名截止 ${fmt(end)}（原：${fmt(old.signup_start)} 至 ${fmt(old.signup_end)}），请及时调整安排。`, link: '/?id=' + e.id, eventId: e.id });
  }
  return { ok: true, changed: true, notified: audience.length };
}

module.exports = { eventStatus, safeUrl, defaultSettings, getEventSettings, parseFields, listPublicEvents, getPublicEvent, validateFields, validateFieldValues, updateSettings, updateSchedule };