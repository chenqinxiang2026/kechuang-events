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

/* ---------------- V8.0 智能运营：指标、健康度、预警与批量运营 ---------------- */
const OPS_HEALTH_LEVELS = { excellent: '优秀', good: '良好', fair: '待完善', risk: '风险' };
const OPS_SEVERITIES = { high: '高', medium: '中', low: '低' };
const OPS_ALERT_LABELS = {
  unverified_published: '已发布但未核验', draft_ready: '已核验待发布', missing_deadline: '缺少报名截止日期',
  missing_source: '缺少官方来源链接', deadline_soon: '报名临近截止', display_expired: '展示已过期',
  hot_unpromoted: '高互动未推荐', no_registration: '报名中暂无报名'
};
const OPS_AUDIT_LABELS = {
  event_ops_updated: '更新运营设置', event_published: '发布赛事', event_offline: '下架赛事', event_archived: '归档赛事',
  ops_alert_acked: '处理运营预警', ops_alert_reopened: '恢复运营预警', ops_batch_updated: '批量运营操作'
};

function opsToday(today) {
  if (today) return String(today).slice(0, 10);
  return U.todayCN ? U.todayCN() : new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}
function dateAddCN(dateStr, days) {
  const t = Date.parse(dateStr + 'T00:00:00+08:00') + days * 86400000;
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(t));
}
function daysBetweenCN(from, to) {
  if (!from || !to) return null;
  const a = Date.parse(String(from).slice(0, 10) + 'T00:00:00+08:00');
  const b = Date.parse(String(to).slice(0, 10) + 'T00:00:00+08:00');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86400000);
}
function signupStatusOf(e, today) {
  const start = e.signup_start, end = e.signup_end;
  if (!start && !end) return '待核实';
  if (start && today < start) return '即将开始';
  if (end && today > end) return '已截止';
  if (!end) return '待核实';
  return '报名中';
}
function loadOpsMetrics(sid) {
  const byEvent = new Map();
  const ensure = id => {
    if (!byEvent.has(id)) byEvent.set(id, { registrations_count: 0, approved_registrations_count: 0, favorites_count: 0, teams_count: 0 });
    return byEvent.get(id);
  };
  for (const r of db.prepare(`SELECT event_id,
      SUM(CASE WHEN status<>'cancelled' THEN 1 ELSE 0 END) AS registrations_count,
      SUM(CASE WHEN status IN ('approved','completed') THEN 1 ELSE 0 END) AS approved_registrations_count
    FROM competition_registrations WHERE coalesce(school_id,1)=? GROUP BY event_id`).all(sid)) {
    const m = ensure(r.event_id);
    m.registrations_count = Number(r.registrations_count) || 0;
    m.approved_registrations_count = Number(r.approved_registrations_count) || 0;
  }
  for (const r of db.prepare(`SELECT f.event_id, COUNT(*) AS n FROM user_favorites f LEFT JOIN users u ON u.id=f.user_id
    WHERE coalesce(u.school_id,1)=? GROUP BY f.event_id`).all(sid)) {
    ensure(r.event_id).favorites_count = Number(r.n) || 0;
  }
  for (const r of db.prepare(`SELECT event_id, COUNT(*) AS n FROM teams WHERE coalesce(school_id,1)=? AND status<>'disbanded' GROUP BY event_id`).all(sid)) {
    ensure(r.event_id).teams_count = Number(r.n) || 0;
  }
  return byEvent;
}
function opsHealthOf(row, metric, today) {
  const m = metric || { registrations_count: 0, approved_registrations_count: 0, favorites_count: 0, teams_count: 0 };
  let score = 0;
  const issues = [];
  let actionCode = 'none', actionLabel = '';
  const setAction = (code, label) => { if (actionCode === 'none') { actionCode = code; actionLabel = label; } };

  if (row.publication === 'published') score += 25;
  else {
    score += row.publication === 'offline' ? 10 : row.publication === 'draft' ? 5 : 0;
    if (row.publication === 'draft') { issues.push('尚为草稿未发布'); setAction('publish', '去发布'); }
    else if (row.publication === 'offline') { issues.push('赛事已下架'); setAction('publish', '查看发布状态'); }
    else if (row.publication === 'archived') issues.push('赛事已归档');
  }
  if (row.verification === 'verified') score += 15;
  else { issues.push('尚未核验通过'); setAction('verify', '前往核验'); }
  if (row.source_url) score += 10;
  else { issues.push('缺少官方来源链接'); setAction('config', '完善官方来源'); }
  if (row.signup_end) score += 10;
  else {
    issues.push('缺少官方报名截止日期');
    if (row.publication === 'published' && row.content_section === 'current') setAction('config', '补全官方日期');
  }
  if (row.description && String(row.description).trim().length >= 20) score += 5; else { issues.push('赛事介绍不完整'); setAction('config', '完善赛事内容'); }
  if (row.organizer && String(row.organizer).trim()) score += 5; else { issues.push('缺少主办单位'); setAction('config', '完善赛事内容'); }
  if (row.recommend_level > 0 || row.is_recommended || row.is_key || row.homepage_featured) score += 5;
  else if (row.publication === 'published' && row.signup_end) issues.push('尚未配置推荐或首页展示');
  if (!row.display_end || row.display_end >= today) score += 5;
  else { issues.push('展示时间已结束'); setAction('ops', '调整展示时间'); }
  score += 5; // 展示分区有效（当前/往届/公示）
  const interaction = m.registrations_count + m.favorites_count + m.teams_count;
  if (interaction > 0) score += 15;
  else if (row.publication === 'published' && row.verification === 'verified') issues.push('暂无报名、收藏或团队互动');

  score = Math.max(0, Math.min(100, score));
  const level = score >= 80 ? 'excellent' : score >= 60 ? 'good' : score >= 40 ? 'fair' : 'risk';
  const tone = level === 'excellent' ? 'green' : level === 'good' ? 'blue' : level === 'fair' ? 'amber' : 'red';
  const heat = m.registrations_count * 3 + m.approved_registrations_count * 2 + m.favorites_count * 2 + m.teams_count * 2;
  return {
    registrations_count: m.registrations_count, approved_registrations_count: m.approved_registrations_count,
    favorites_count: m.favorites_count, teams_count: m.teams_count, heat_score: heat,
    signup_status: signupStatusOf(row, today),
    health_score: score, health_level: level, health_label: OPS_HEALTH_LEVELS[level], health_tone: tone,
    health_issues: issues, next_action_code: actionCode, next_action_label: actionLabel
  };
}
function attachOpsMetrics(rows, sid, today) {
  const map = loadOpsMetrics(sid);
  const day = opsToday(today);
  return rows.map(row => {
    const metric = map.get(row.id) || { registrations_count: 0, approved_registrations_count: 0, favorites_count: 0, teams_count: 0 };
    return { ...row, ...opsHealthOf(row, metric, day) };
  });
}
function buildOpsAlerts(sid, rows, today) {
  const acks = new Map(db.prepare('SELECT alert_key,state,note,handled_at,handled_by FROM ops_alert_acks WHERE school_id=?').all(sid).map(a => [a.alert_key, a]));
  const alerts = [];
  const add = (key, severity, type, row, message, suggestion, action, actionLabel) => {
    const ack = acks.get(key);
    alerts.push({
      key, severity, severity_label: OPS_SEVERITIES[severity], type, type_label: OPS_ALERT_LABELS[type] || type,
      event_id: row.id, event_title: row.title, event_code: row.code, message, suggestion,
      action_code: action, action_label: actionLabel,
      acknowledged: Boolean(ack), ack_state: ack ? ack.state : null, ack_note: ack ? ack.note || '' : '', ack_time: ack ? ack.handled_at : null
    });
  };
  for (const r of rows) {
    if (r.publication === 'published' && r.verification !== 'verified') {
      add(`unverified:${r.id}`, 'high', 'unverified_published', r,
        `《${r.title}》已标记发布，但尚未核验通过，公众门户暂不展示。`,
        '核对官方来源与日期后完成核验，再确认发布状态。', 'verify', '前往核验');
    }
    if (r.verification === 'verified' && r.publication === 'draft' && r.content_section === 'current') {
      add(`draft_ready:${r.id}`, 'medium', 'draft_ready', r,
        `《${r.title}》已完成核验，当前仍为草稿状态。`,
        '确认信息无误后发布上线。', 'publish', '去发布');
    }
    if (r.publication === 'published' && r.verification === 'verified' && r.content_section === 'current' && !r.signup_end) {
      add(`missing_deadline:${r.id}`, 'medium', 'missing_deadline', r,
        `《${r.title}》尚未填写官方报名截止日期，门户将显示“本届通知未发布”。`,
        '按官方通知补全报名截止日期。', 'config', '补全日期');
    }
    if (r.publication === 'published' && r.verification === 'verified' && !r.source_url) {
      add(`missing_source:${r.id}`, 'medium', 'missing_source', r,
        `《${r.title}》缺少官方来源链接，可信度标识显示“待核实”。`,
        '补充官方通知或官网来源链接。', 'config', '补充来源');
    }
    if (r.signup_end && r.signup_status === '报名中' && r.content_section === 'current') {
      const left = daysBetweenCN(today, r.signup_end);
      if (left !== null && left >= 0 && left <= 7) {
        add(`deadline_soon:${r.id}`, left <= 3 ? 'high' : 'medium', 'deadline_soon', r,
          `《${r.title}》报名将在 ${left === 0 ? '今天' : left + ' 天后'}截止（${r.signup_end}），当前有效报名 ${r.registrations_count} 人。`,
          '检查报名审核进度，并视需要发送截止提醒或加强运营推广。', 'config', '查看配置');
      }
    }
    if (r.display_end && r.display_end < today && (r.homepage_featured || r.is_recommended || r.recommend_level > 0)) {
      add(`display_expired:${r.id}`, 'medium', 'display_expired', r,
        `《${r.title}》展示已于 ${r.display_end} 结束，但仍在推荐/首页展示配置中。`,
        '调整展示结束日期，或取消首页展示与推荐配置。', 'ops', '调整展示');
    }
    if (r.publication === 'published' && r.verification === 'verified' && r.content_section === 'current' && r.heat_score >= 5 && r.recommend_level === 0 && !r.is_recommended) {
      add(`hot_unpromoted:${r.id}`, 'low', 'hot_unpromoted', r,
        `《${r.title}》互动热度 ${r.heat_score}（报名 ${r.registrations_count} / 收藏 ${r.favorites_count} / 团队 ${r.teams_count}），尚未设为推荐赛事。`,
        '可在运营设置中提高推荐等级或设为首页展示。', 'ops', '设为推荐');
    }
    if (r.publication === 'published' && r.verification === 'verified' && r.content_section === 'current' && r.signup_status === '报名中' && r.registrations_count === 0 && r.signup_start) {
      const openDays = daysBetweenCN(r.signup_start, today);
      if (openDays !== null && openDays >= 7) {
        add(`no_registration:${r.id}`, 'low', 'no_registration', r,
          `《${r.title}》报名已开放 ${openDays} 天，暂无有效报名记录。`,
          '检查报名入口配置，并通过公告、首页推荐或截止提醒加强推广。', 'ops', '运营推广');
      }
    }
  }
  const weight = { high: 3, medium: 2, low: 1 };
  alerts.sort((a, b) => (weight[b.severity] - weight[a.severity]) || (a.event_id - b.event_id) || a.type.localeCompare(b.type));
  const active = alerts.filter(a => !a.acknowledged);
  return { alerts: active, all_alerts: alerts, handled_count: alerts.length - active.length };
}
function buildOpsTrend(sid, days, today) {
  const dates = [];
  for (let i = days - 1; i >= 0; i--) dates.push(dateAddCN(today, -i));
  const start = dates[0];
  const regRows = db.prepare(`SELECT date(created_at,'+8 hours') AS d, COUNT(*) AS n FROM competition_registrations
    WHERE coalesce(school_id,1)=? AND status<>'cancelled' AND date(created_at,'+8 hours')>=? GROUP BY d`).all(sid, start);
  const favRows = db.prepare(`SELECT date(f.created_at,'+8 hours') AS d, COUNT(*) AS n FROM user_favorites f LEFT JOIN users u ON u.id=f.user_id
    WHERE coalesce(u.school_id,1)=? AND date(f.created_at,'+8 hours')>=? GROUP BY d`).all(sid, start);
  const regMap = Object.fromEntries(regRows.map(r => [r.d, Number(r.n) || 0]));
  const favMap = Object.fromEntries(favRows.map(r => [r.d, Number(r.n) || 0]));
  return { dates, registrations: dates.map(d => regMap[d] || 0), favorites: dates.map(d => favMap[d] || 0) };
}
function listOpsIntelligence(user, params = {}) {
  if (!user.permissions.includes('event.ops') && !user.permissions.includes('event.manage') && !user.permissions.includes('event.publish')) throw U.forbidden('没有赛事运营权限');
  const q = params.get ? params : new URLSearchParams(params);
  const rawDays = q.get('days');
  const days = rawDays === null || rawDays === '' ? 30 : Number(rawDays);
  if (!Number.isInteger(days) || ![7, 30, 90].includes(days)) throw U.bad('统计周期只支持 7 / 30 / 90 天');
  const sid = user.school_id || 1;
  const today = opsToday();
  const data = listOpsEvents(user, {});
  const rows = data.rows || [];
  const { alerts, all_alerts, handled_count } = buildOpsAlerts(sid, rows, today);
  const published = rows.filter(r => r.publication === 'published');
  const registering = rows.filter(r => r.publication === 'published' && r.signup_status === '报名中');
  const regEvents = published.filter(r => r.registrations_count > 0);
  const approvedEvents = published.filter(r => r.approved_registrations_count > 0);
  const kpis = {
    total_events: rows.length,
    published_events: published.length,
    registering_events: registering.length,
    pending_verify_events: rows.filter(r => r.verification !== 'verified').length,
    published_unverified: rows.filter(r => r.publication === 'published' && r.verification !== 'verified').length,
    featured_events: rows.filter(r => r.homepage_featured).length,
    recommended_events: rows.filter(r => r.is_recommended || r.recommend_level > 0).length,
    registrations_total: rows.reduce((s, r) => s + r.registrations_count, 0),
    registrations_approved: rows.reduce((s, r) => s + r.approved_registrations_count, 0),
    favorites_total: rows.reduce((s, r) => s + r.favorites_count, 0),
    teams_total: rows.reduce((s, r) => s + r.teams_count, 0),
    registered_event_count: regEvents.length,
    registration_event_rate: published.length ? Math.round(regEvents.length / published.length * 1000) / 10 : 0,
    avg_health_score: rows.length ? Math.round(rows.reduce((s, r) => s + r.health_score, 0) / rows.length) : 0,
    active_alerts: alerts.length,
    high_alerts: alerts.filter(a => a.severity === 'high').length,
    handled_alerts: handled_count
  };
  const health_dist = { excellent: 0, good: 0, fair: 0, risk: 0 };
  for (const r of rows) health_dist[r.health_level] = (health_dist[r.health_level] || 0) + 1;
  const funnel = [
    { key: 'published', label: '已发布赛事', value: published.length },
    { key: 'registering', label: '报名中赛事', value: registering.length },
    { key: 'registered', label: '已产生报名赛事', value: regEvents.length },
    { key: 'approved', label: '有审核通过报名的赛事', value: approvedEvents.length }
  ];
  const trend = buildOpsTrend(sid, days, today);
  const hot_events = rows.filter(r => r.heat_score > 0).sort((a, b) => b.heat_score - a.heat_score).slice(0, 6)
    .map(r => ({ id: r.id, title: r.title, category: r.category || '', heat_score: r.heat_score, registrations_count: r.registrations_count, favorites_count: r.favorites_count, teams_count: r.teams_count, signup_status: r.signup_status }));
  const insights = [];
  const cnt = (type) => alerts.filter(a => a.type === type).length;
  if (!rows.length) {
    insights.push({ key: 'empty', tone: 'blue', title: '暂无赛事数据', detail: '当前学校暂无可见赛事，创建或审核发布赛事后系统会自动生成运营诊断。', href: '#/event-config', action_label: '前往赛事配置' });
  } else {
    if (kpis.published_unverified > 0) insights.push({ key: 'verify', tone: 'red', title: `优先处理 ${kpis.published_unverified} 场未核验赛事`, detail: '已发布但未核验的赛事不会对公众展示，请核对官方来源与日期后完成核验。', href: '#/event-config', action_label: '前往核验' });
    if (kpis.active_alerts > 0) insights.push({ key: 'alerts', tone: kpis.high_alerts > 0 ? 'red' : 'amber', title: `当前有 ${kpis.active_alerts} 项运营预警`, detail: `其中高优先级 ${kpis.high_alerts} 项，建议先处理核验、截止日期与展示过期问题。`, href: '#/ops', action_label: '查看预警' });
    if (cnt('deadline_soon') > 0) insights.push({ key: 'deadline', tone: 'amber', title: `${cnt('deadline_soon')} 场赛事将在 7 天内截止`, detail: '请检查报名审核进度，并视需要向订阅用户发送截止提醒。', href: '#/ops', action_label: '查看赛事' });
    if (cnt('missing_deadline') > 0 || cnt('missing_source') > 0) insights.push({ key: 'content', tone: 'amber', title: '部分赛事缺少官方日期或来源', detail: `缺少截止日期 ${cnt('missing_deadline')} 场、缺少官方来源 ${cnt('missing_source')} 场，完善后门户可信度更高。`, href: '#/event-config', action_label: '完善信息' });
    if (cnt('hot_unpromoted') > 0) insights.push({ key: 'heat', tone: 'blue', title: `${cnt('hot_unpromoted')} 场高互动赛事尚未推荐`, detail: '这些赛事已有报名、收藏或团队互动，可在运营设置中提高推荐等级或设为首页展示。', href: '#/ops', action_label: '调整运营' });
    insights.push({ key: 'health', tone: kpis.avg_health_score >= 60 ? 'green' : 'amber', title: `赛事平均运营健康度 ${kpis.avg_health_score} 分`, detail: `已发布 ${kpis.published_events} 场、报名中 ${kpis.registering_events} 场；累计有效报名 ${kpis.registrations_total} 人、收藏 ${kpis.favorites_total} 次、团队 ${kpis.teams_total} 个。`, href: '#/stats', action_label: '查看数据中心' });
  }
  const logs = db.prepare(`SELECT a.id,a.action,a.target_id,a.detail,a.created_at,u.name AS actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id
    WHERE coalesce(a.school_id,1)=? AND (a.action LIKE 'event_%' OR a.action LIKE 'ops_%') ORDER BY a.id DESC LIMIT 10`).all(sid)
    .map(a => ({ ...a, action_label: OPS_AUDIT_LABELS[a.action] || a.action }));
  const summary = `当前共 ${kpis.total_events} 场可见赛事，已发布 ${kpis.published_events} 场、报名中 ${kpis.registering_events} 场；累计有效报名 ${kpis.registrations_total} 人、收藏 ${kpis.favorites_total} 次。当前有 ${kpis.active_alerts} 项运营预警（高优先级 ${kpis.high_alerts} 项），赛事平均运营健康度 ${kpis.avg_health_score} 分。`;
  return {
    generated_at: new Date().toISOString(), today, days, school_id: sid,
    kpis, health_distribution: health_dist, funnel, trend, alerts, handled_count, insights, hot_events, recent_logs: logs, summary,
    severity_labels: OPS_SEVERITIES
  };
}
function ackOpsAlert(user, input = {}, ip = '') {
  if (!user.permissions.includes('event.ops')) throw U.forbidden('没有赛事运营权限');
  const sid = user.school_id || 1;
  const key = String(input.alert_key || '').trim();
  if (!key || key.length > 160) throw U.bad('预警标识无效');
  const action = input.action === 'reopen' ? 'reopen' : 'ack';
  const rows = listOpsEvents(user, {}).rows || [];
  const { all_alerts } = buildOpsAlerts(sid, rows, opsToday());
  const alert = all_alerts.find(a => a.key === key);
  if (!alert) throw U.notFound('预警不存在或已失效，请刷新页面后重试');
  const note = U.str(input.note, 200, '处理说明') || '';
  tx(() => {
    if (action === 'reopen') {
      db.prepare('DELETE FROM ops_alert_acks WHERE school_id=? AND alert_key=?').run(sid, key);
      writeAudit({ actor: user, action: 'ops_alert_reopened', targetType: 'event', targetId: alert.event_id, oldState: 'acked', newState: 'active', detail: `${alert.type_label}：${alert.event_title}`, ip });
    } else {
      db.prepare(`INSERT INTO ops_alert_acks(school_id,alert_key,event_id,state,note,handled_by,handled_at) VALUES (?,?,?,'resolved',?,?,datetime('now'))
        ON CONFLICT(school_id,alert_key) DO UPDATE SET event_id=excluded.event_id, state='resolved', note=excluded.note, handled_by=excluded.handled_by, handled_at=datetime('now')`)
        .run(sid, key, alert.event_id, note || null, user.id);
      writeAudit({ actor: user, action: 'ops_alert_acked', targetType: 'event', targetId: alert.event_id, oldState: 'active', newState: 'resolved', detail: `${alert.type_label}：${alert.event_title}${note ? '；说明：' + note : ''}`, ip });
    }
  });
  return { ok: true, alert_key: key, state: action === 'reopen' ? 'active' : 'resolved' };
}
function batchUpdateOps(user, input = {}, ip = '') {
  if (!user.permissions.includes('event.ops')) throw U.forbidden('没有赛事运营权限');
  const actions = {
    recommend: '批量设为推荐赛事', unrecommend: '批量取消推荐', feature: '批量设为首页展示', unfeature: '批量取消首页展示'
  };
  const action = String(input.action || '');
  if (!actions[action]) throw U.bad('批量操作无效，只支持 recommend / unrecommend / feature / unfeature');
  const ids = Array.isArray(input.event_ids) ? [...new Set(input.event_ids.map(Number).filter(n => Number.isInteger(n) && n > 0))] : [];
  if (!ids.length) throw U.bad('请先选择要操作的赛事');
  if (ids.length > 50) throw U.bad('单次批量操作最多支持 50 场赛事');
  const sid = user.school_id || 1;
  const targets = [], skipped = [];
  for (const id of ids) {
    const e = v2.getEvent(id);
    if (!e) { skipped.push({ id, reason: '赛事不存在' }); continue; }
    const ops = getEventOps(id);
    if ((ops.school_id || 1) !== sid && !user.roles.includes('super_admin')) { skipped.push({ id, reason: '无权操作其他学校的赛事' }); continue; }
    if (user.roles.includes('platform_admin') && !user.roles.includes('super_admin')) { skipped.push({ id, reason: '平台管理员不操作学校赛事' }); continue; }
    targets.push({ e, ops });
  }
  if (targets.length) {
    tx(() => {
      for (const { e, ops } of targets) {
        const row = ensureOpsRow(e.id).ops;
        let next = { ...row };
        if (action === 'recommend') { next.recommend_level = Math.max(Number(row.recommend_level) || 0, 1); next.is_recommended = 1; }
        else if (action === 'unrecommend') { next.recommend_level = 0; next.is_recommended = 0; next.is_key = 0; }
        else if (action === 'feature') next.homepage_featured = 1;
        else if (action === 'unfeature') next.homepage_featured = 0;
        db.prepare(`UPDATE event_operations SET recommend_level=?, is_recommended=?, is_key=?, homepage_featured=?, updated_by=?, updated_at=datetime('now') WHERE event_id=?`)
          .run(next.recommend_level, next.is_recommended, next.is_key, next.homepage_featured, user.id, e.id);
        v2.revision(e.id, 'V8批量运营:' + user.name, 'event_ops_batch');
        writeAudit({ actor: user, action: 'ops_batch_updated', targetType: 'event', targetId: e.id, oldState: `推荐${ops.recommend_level}/首页${ops.homepage_featured}`, newState: `推荐${next.recommend_level}/首页${next.homepage_featured}`, detail: actions[action], ip });
      }
    });
  }
  return { ok: true, action, action_label: actions[action], updated: targets.length, updated_ids: targets.map(t => t.e.id), skipped };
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
      return { ...r, signup_start: e.signup_start, signup_end: e.signup_end, description: e.description || '', organizer: e.organizer || '', intro: e.intro || '', ownership: ops.ownership, visibility: ops.visibility, college_id: ops.college_id, college_name: college ? college.name : '', recommend_level: ops.recommend_level, recommend_label: RECOMMEND_LABELS[ops.recommend_level] || '普通', is_key: ops.is_key, is_recommended: ops.is_recommended, homepage_featured: ops.homepage_featured, hot_tag: ops.hot_tag || '', sort_weight: ops.sort_weight, display_start: ops.display_start, display_end: ops.display_end, display_scope: ops.display_scope, ops_note: ops.ops_note || '', source_submission_id: ops.source_submission_id, updated_at: ops.updated_at };
    }).filter(Boolean);
  let list = attachOpsMetrics(rows, sid, opsToday());
  if (q.get('ownership')) list = list.filter(x => x.ownership === q.get('ownership'));
  if (q.get('publication')) list = list.filter(x => x.publication === q.get('publication'));
  if (q.get('verification')) list = list.filter(x => (x.verification || 'pending') === q.get('verification'));
  if (q.get('content_section')) list = list.filter(x => (x.content_section || 'current') === q.get('content_section'));
  if (q.get('scope')) list = list.filter(x => x.scope === q.get('scope'));
  if (q.get('featured') === '1') list = list.filter(x => x.homepage_featured);
  if (q.get('recommended') === '1') list = list.filter(x => x.is_recommended || x.recommend_level > 0);
  if (q.get('college_id')) list = list.filter(x => x.college_id === Number(q.get('college_id')));
  if (q.get('health') === 'risk') list = list.filter(x => x.health_level === 'fair' || x.health_level === 'risk');
  if (q.get('health') === 'good') list = list.filter(x => x.health_level === 'excellent' || x.health_level === 'good');
  if (q.get('alert') === '1') {
    const alertIds = new Set(buildOpsAlerts(sid, list, opsToday()).alerts.map(a => a.event_id));
    list = list.filter(x => alertIds.has(x.id));
  }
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

module.exports = { DISPLAY_SCOPES, RECOMMEND_LABELS, OPS_HEALTH_LEVELS, defaultSchoolId, defaultOps, getEventOps, ensureOpsRow, canViewEvent, viewerCollegeIds, isSchoolWideViewer, listOpsEvents, updateEventOps, setEventPublication, toBool, listOpsIntelligence, ackOpsAlert, batchUpdateOps };