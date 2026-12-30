// V5.0 学院赛事提交与审核系统：草稿 -> 提交 -> 审核 -> 通过/退回 -> 发布/定时发布 -> 撤销/归档
// 草稿与待审核赛事不进入 events 表；只有赛事中心审核通过并正式发布后才生成正式赛事（可被门户/报名检索）
// 审核记录、版本快照只追加；任何状态变化都写入审计日志
const { db, tx, now, v2 } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const org = require('./org.cjs');
const ST = require('./storage.cjs');

const DEFAULT_DISPLAY = { college_internal: 'college', college_hosted: 'college', school_level_apply: 'school', national_recommend: 'public' };
const SCOPE_OF_TYPE = { college_internal: '校内', college_hosted: '校内', school_level_apply: '校内', national_recommend: '全国' };

function safeUrl(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  try { const u = new URL(s); return ['http:', 'https:'].includes(u.protocol) ? u.href : ''; } catch { return ''; }
}
function checkDateTime(v, label) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (!/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(s)) throw U.bad(label + '格式应为 YYYY-MM-DD 或 YYYY-MM-DD HH:MM');
  U.checkDate(s.slice(0, 10), label);
  if (s.length > 10) { const hh = Number(s.slice(11, 13)), mm = Number(s.slice(14, 16)); if (hh > 23 || mm > 59) throw U.bad(label + '时间无效'); return s.length === 10 ? s + ' 23:59' : s; }
  return s + ' 23:59';
}
function rowOut(r) {
  if (!r) return null;
  const c = db.prepare('SELECT id, name, code FROM colleges WHERE id=?').get(r.college_id);
  const creator = db.prepare('SELECT id, name, email FROM users WHERE id=?').get(r.created_by);
  const reviewer = r.reviewed_by ? db.prepare('SELECT id, name FROM users WHERE id=?').get(r.reviewed_by) : null;
  return { ...r, college_name: c ? c.name : '', college_code: c ? c.code : '', creator_name: creator ? creator.name : '', reviewer_name: reviewer ? reviewer.name : '', type_label: C.SUBMISSION_TYPES[r.type] || r.type, status_label: C.SUBMISSION_STATUS[r.status] || r.status };
}

function payload(input, existing = null) {
  const get = (k, d = '') => input[k] === undefined ? (existing ? (existing[k] ?? d) : d) : input[k];
  const type = String(get('type', '')).trim();
  if (!C.SUBMISSION_TYPES[type]) throw U.bad('赛事类型无效，只能为学院内部赛事 / 学院承办赛事 / 学院组织的校级赛事申请 / 学院推荐的全国赛事');
  const title = U.reqStr(get('title'), 120, '赛事名称');
  const category = U.str(get('category'), 40, '赛事分类') || '其他综合类竞赛';
  if (!v2.categories.includes(category)) throw U.bad('赛事分类不在系统分类目录中');
  const level = U.str(get('level'), 20, '赛事级别');
  const organizer = U.str(get('organizer'), 80, '主办单位');
  const host = U.str(get('host'), 80, '承办单位');
  const intro = U.str(get('intro'), 500, '赛事简介');
  const description = U.str(get('description'), 5000, '赛事说明');
  const audience = U.str(get('audience'), 500, '参赛对象');
  const requirements = U.str(get('requirements'), 1000, '报名条件');
  const registration_method = U.str(get('registration_method'), 500, '报名方式');
  const registration_url = safeUrl(get('registration_url')), notice_url = safeUrl(get('notice_url'));
  if (get('registration_url') && !registration_url) throw U.bad('报名链接必须以 http:// 或 https:// 开头');
  if (get('notice_url') && !notice_url) throw U.bad('通知链接必须以 http:// 或 https:// 开头');
  const signup_start = U.checkDate(get('signup_start'), '报名开始日期');
  const signup_end = U.checkDate(get('signup_end'), '报名截止日期');
  if (signup_start && signup_end && signup_start > signup_end) throw U.bad('报名开始日期不能晚于截止日期');
  const preliminary = U.checkDate(get('preliminary'), '初赛日期');
  const final = U.checkDate(get('final'), '决赛日期');
  const place = U.str(get('place'), 80, '举办地点');
  const team_rule = U.str(get('team_rule'), 200, '组队规则');
  const contact = U.str(get('contact'), 80, '联系方式');
  return { type, title, category, level: level || null, scope: SCOPE_OF_TYPE[type], organizer: organizer || null, host: host || null, intro: intro || null, description: description || null, audience: audience || null, requirements: requirements || null, registration_method: registration_method || null, registration_url: registration_url || null, notice_url: notice_url || null, signup_start: signup_start || null, signup_end: signup_end || null, preliminary: preliminary || null, final: final || null, place: place || null, team_rule: team_rule || null, contact: contact || null };
}

function snapshotOf(r) {
  const o = { ...r }; delete o.snapshot_json; return o;
}
function addRecord(sub, action, from, to, actor, note = '', snapshot = null) {
  db.prepare(`INSERT INTO competition_review_records(submission_id,school_id,college_id,action,from_status,to_status,reviewer_user_id,reviewer_role,note,snapshot_json)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(sub.id, sub.school_id, sub.college_id, action, from, to, actor ? actor.id : null, actor ? (actor._primaryRole || (actor.roles || []).join(',')) : 'system', note || null, snapshot ? JSON.stringify(snapshot) : null);
}
function addVersion(sub, versionNo, note, actor) {
  db.prepare('INSERT INTO competition_versions(submission_id,version_no,data_json,note,created_by) VALUES (?,?,?,?,?)').run(sub.id, versionNo, JSON.stringify(snapshotOf(sub)), note || null, actor ? actor.id : null);
}
function reviewerUserIds(schoolId) {
  const rows = db.prepare(`SELECT DISTINCT uid FROM (
    SELECT ur.user_id uid FROM user_roles ur JOIN roles r ON r.id=ur.role_id JOIN users u ON u.id=ur.user_id WHERE ur.status='approved' AND r.code IN ('center_staff','center_director','super_admin') AND u.status='active' AND u.school_id=?
    UNION SELECT ra.user_id uid FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.status='active' AND ra.role_code IN ('center_staff','center_director','super_admin') AND u.status='active' AND u.school_id=?
  )`).all(schoolId, schoolId);
  return rows.map(r => r.uid);
}
function getSubmissionRow(id) {
  const s = db.prepare('SELECT * FROM college_competition_submissions WHERE id=?').get(Number(id));
  if (!s) throw U.notFound('赛事提交记录不存在');
  return s;
}
function canAccess(user, sub) {
  if ((sub.school_id || 1) !== (user.school_id || 1)) return false;
  if (org.isSchoolWide(user) && user.permissions.includes('event.review')) return true;
  return org.userCollegeIds(user).includes(sub.college_id);
}
function canEdit(user, sub) {
  return org.inCollege(user, sub.college_id) && user.permissions.includes('college.event.manage');
}

/* ---------------- 查询 ---------------- */
function listSubmissions(user, params = {}) {
  publishDue(null);
  const q = params.get ? params : new URLSearchParams(params);
  const sid = user.school_id || 1;
  const reviewer = user.permissions.includes('event.review');
  let collegeId = q.get('college_id') ? Number(q.get('college_id')) : null;
  if (!reviewer) {
    // 学院端：仅能看自己学院；未绑定学院则拒绝
    if (collegeId) org.assertCollege(user, collegeId);
    else {
      const ids = org.userCollegeIds(user);
      if (!ids.length) throw U.forbidden('当前账号尚未绑定学院，无法查看学院赛事');
      if (ids.length === 1) collegeId = ids[0];
    }
  } else if (collegeId) {
    org.assertCollege(user, collegeId);
  }
  const where = ['school_id=?'], args = [sid];
  if (collegeId) { where.push('college_id=?'); args.push(collegeId); }
  else if (!reviewer) { where.push('college_id IN (' + org.userCollegeIds(user).map(() => '?').join(',') + ')'); args.push(...org.userCollegeIds(user)); }
  if (q.get('status')) { where.push('status=?'); args.push(q.get('status')); }
  if (q.get('type')) { where.push('type=?'); args.push(q.get('type')); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(title LIKE ? OR coalesce(organizer,\'\') LIKE ? OR coalesce(contact,\'\') LIKE ?)'); args.push(kw, kw, kw); }
  const rows = db.prepare(`SELECT * FROM college_competition_submissions WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id DESC LIMIT 500`).all(...args);
  const counts = {};
  for (const r of db.prepare(`SELECT status, count(*) n FROM college_competition_submissions WHERE school_id=? ${collegeId ? 'AND college_id=?' : ''} GROUP BY status`).all(...(collegeId ? [sid, collegeId] : [sid]))) counts[r.status] = r.n;
  return { rows: rows.map(rowOut), counts, status_labels: C.SUBMISSION_STATUS, type_labels: C.SUBMISSION_TYPES, college_id: collegeId, is_reviewer: reviewer };
}
function getSubmission(user, id) {
  publishDue(null);
  const sub = getSubmissionRow(id);
  if (!canAccess(user, sub)) throw U.forbidden('无权查看该学院的赛事提交');
  const records = db.prepare('SELECT r.*, u.name reviewer_name, u.email reviewer_email FROM competition_review_records r LEFT JOIN users u ON u.id=r.reviewer_user_id WHERE r.submission_id=? ORDER BY r.id').all(sub.id);
  const versions = db.prepare('SELECT v.id, v.version_no, v.note, v.created_at, u.name created_by_name FROM competition_versions v LEFT JOIN users u ON u.id=v.created_by WHERE v.submission_id=? ORDER BY v.version_no DESC').all(sub.id);
  const event = sub.published_event_id ? db.prepare('SELECT id, title, publication, updated_at FROM events WHERE id=?').get(sub.published_event_id) : null;
  return { submission: { ...rowOut(sub), can_edit: canEdit(user, sub) && ['draft', 'returned'].includes(sub.status) }, records: records.map(r => ({ ...r, snapshot: r.snapshot_json ? U.jsonParse(r.snapshot_json, null) : null })), versions, event, timeline: Object.keys(C.SUBMISSION_TRANSITIONS), labels: { status: C.SUBMISSION_STATUS, type: C.SUBMISSION_TYPES } };
}
function submissionFile(user, id) {
  const sub = getSubmissionRow(id);
  if (!canAccess(user, sub)) throw U.forbidden('无权下载该文件');
  if (!sub.attachment_stored) throw U.notFound('该赛事没有上传附件');
  return { name: sub.attachment_name || '赛事附件', stored: sub.attachment_stored, mime: ST.MIME[require('node:path').extname(sub.attachment_stored).toLowerCase()] || 'application/octet-stream' };
}

/* ---------------- 提交与编辑（学院赛事管理员） ---------------- */
function createSubmission(user, input, ip = '') {
  if (!user.permissions.includes('college.event.manage')) throw U.forbidden('没有创建学院赛事的权限');
  const ids = org.userCollegeIds(user);
  const collegeId = input.college_id ? Number(input.college_id) : (org.isSchoolWide(user) ? null : ids[0]);
  if (!collegeId) throw U.bad(org.isSchoolWide(user) ? '请指定所属学院 college_id' : '当前账号尚未绑定学院，不能创建学院赛事');
  const college = org.assertCollege(user, collegeId, { schoolWide: true });
  if (!org.isSchoolWide(user) && !ids.includes(college.id)) throw U.forbidden('只能为本学院创建赛事');
  if (college.status !== 'active') throw U.bad('学院已停用，不能创建赛事');
  const d = payload(input);
  if (!d.intro) throw U.bad('请填写赛事简介');
  if (!d.organizer) throw U.bad('请填写主办单位');
  if (!d.signup_start || !d.signup_end) throw U.bad('请填写报名开始与截止日期');
  if (!d.registration_method && !d.registration_url) throw U.bad('请填写报名方式或报名链接');
  const display = DEFAULT_DISPLAY[d.type];
  const id = tx(() => {
    const info = db.prepare(`INSERT INTO college_competition_submissions(school_id,college_id,type,status,version_no,title,category,level,scope,organizer,host,intro,description,audience,requirements,registration_method,registration_url,notice_url,signup_start,signup_end,preliminary,final,place,team_rule,contact,display_scope,created_by)
      VALUES (?,?,?,'draft',1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(college.school_id, college.id, d.type, d.title, d.category, d.level, d.scope, d.organizer, d.host, d.intro, d.description, d.audience, d.requirements, d.registration_method, d.registration_url, d.notice_url, d.signup_start, d.signup_end, d.preliminary, d.final, d.place, d.team_rule, d.contact, display, user.id);
    const sid = Number(info.lastInsertRowid);
    const sub = getSubmissionRow(sid);
    addVersion(sub, 1, '创建草稿', user);
    addRecord(sub, 'create', null, 'draft', user, '创建草稿');
    writeAudit({ actor: user, action: 'submission_created', targetType: 'competition_submission', targetId: sid, newState: 'draft', detail: `${college.name} · ${d.title}`, ip });
    return sid;
  });
  return { ok: true, id, submission: rowOut(getSubmissionRow(id)) };
}
function updateSubmission(user, id, input, ip = '') {
  const sub = getSubmissionRow(id);
  if (!canAccess(user, sub)) throw U.forbidden('无权修改该赛事');
  if (!canEdit(user, sub)) throw U.forbidden('没有编辑本学院赛事的权限');
  if (!['draft', 'returned'].includes(sub.status)) throw U.conflict('只有草稿或审核退回的赛事可以修改');
  const d = payload(input, sub);
  tx(() => {
    db.prepare(`UPDATE college_competition_submissions SET type=?, title=?, category=?, level=?, scope=?, organizer=?, host=?, intro=?, description=?, audience=?, requirements=?, registration_method=?, registration_url=?, notice_url=?, signup_start=?, signup_end=?, preliminary=?, final=?, place=?, team_rule=?, contact=?, updated_at=datetime('now') WHERE id=?`)
      .run(d.type, d.title, d.category, d.level, d.scope, d.organizer, d.host, d.intro, d.description, d.audience, d.requirements, d.registration_method, d.registration_url, d.notice_url, d.signup_start, d.signup_end, d.preliminary, d.final, d.place, d.team_rule, d.contact, sub.id);
    writeAudit({ actor: user, action: 'submission_updated', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: sub.status, detail: sub.title + ' -> ' + d.title, ip });
  });
  return { ok: true, submission: rowOut(getSubmissionRow(sub.id)) };
}
function deleteDraft(user, id, ip = '') {
  const sub = getSubmissionRow(id);
  if (!canAccess(user, sub)) throw U.forbidden('无权操作该赛事');
  if (!canEdit(user, sub)) throw U.forbidden('没有删除本学院赛事草稿的权限');
  if (sub.status !== 'draft') throw U.conflict('只有草稿状态的赛事可以删除，已提交或已发布的版本会保留历史');
  tx(() => {
    if (sub.attachment_stored) ST.removeFile(sub.attachment_stored);
    db.prepare('DELETE FROM college_competition_submissions WHERE id=?').run(sub.id);
    writeAudit({ actor: user, action: 'submission_draft_deleted', targetType: 'competition_submission', targetId: sub.id, oldState: 'draft', newState: 'deleted', detail: sub.title, ip });
  });
  return { ok: true };
}
function uploadAttachment(user, id, { name, buffer }, ip = '') {
  const sub = getSubmissionRow(id);
  if (!canAccess(user, sub) || !canEdit(user, sub)) throw U.forbidden('没有为该赛事上传附件的权限');
  if (!['draft', 'returned'].includes(sub.status)) throw U.conflict('只有草稿或审核退回的赛事可以修改附件');
  if (!['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.zip', '.rar', '.7z', '.png', '.jpg', '.jpeg', '.webp'].includes(require('node:path').extname(String(name || '')).toLowerCase())) throw U.bad('赛事通知附件仅支持 PDF / Office 文档 / 图片 / 压缩包');
  const meta = ST.saveFile(buffer, name, 'submissions');
  tx(() => {
    const old = sub.attachment_stored;
    db.prepare("UPDATE college_competition_submissions SET attachment_name=?, attachment_stored=?, updated_at=datetime('now') WHERE id=?").run(meta.original_name, meta.stored_name, sub.id);
    if (old) ST.removeFile(old);
    writeAudit({ actor: user, action: 'submission_attachment_uploaded', targetType: 'competition_submission', targetId: sub.id, newState: meta.original_name, detail: meta.original_name, ip });
  });
  return { ok: true, attachment_name: meta.original_name, size: meta.size };
}

/* ---------------- 提交（学院） ---------------- */
function submitSubmission(user, id, input = {}, ip = '') {
  const sub = getSubmissionRow(id);
  if (!canAccess(user, sub)) throw U.forbidden('无权提交该赛事');
  if (!canEdit(user, sub)) throw U.forbidden('没有提交本学院赛事的权限');
  const target = C.SUBMISSION_TRANSITIONS.submit[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能提交审核`);
  const missing = [];
  if (!sub.title) missing.push('赛事名称');
  if (!sub.organizer) missing.push('主办单位');
  if (!sub.intro) missing.push('赛事简介');
  if (!sub.signup_start || !sub.signup_end) missing.push('报名起止日期');
  if (!sub.registration_method && !sub.registration_url) missing.push('报名方式');
  if (!C.SUBMISSION_TYPES[sub.type]) missing.push('赛事类型');
  if (missing.length) throw U.bad('提交前请补全：' + missing.join('、'));
  const college = org.getCollege(sub.college_id);
  if (!college || college.status !== 'active') throw U.bad('所属学院已停用，不能提交');
  const note = U.str(input.note, 300, '提交说明');
  tx(() => {
    const vno = sub.version_no + 1;
    db.prepare("UPDATE college_competition_submissions SET status=?, version_no=?, submitted_by=?, submitted_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(target, vno, user.id, sub.id);
    const updated = getSubmissionRow(sub.id);
    addVersion(updated, vno, note || '提交审核（第 ' + vno + ' 版）', user);
    addRecord(updated, 'submit', sub.status, target, user, note || '提交审核', snapshotOf(updated));
    writeAudit({ actor: user, action: 'submission_submitted', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: target, detail: `${college.name} · ${sub.title}（第 ${vno} 版）`, ip });
  });
  const updated = getSubmissionRow(sub.id);
  for (const uid of reviewerUserIds(sub.school_id)) {
    if (uid === user.id) continue;
    notifyUser(uid, { type: 'event_review_task', title: '有新的学院赛事待审核', content: `${college.name} 提交了「${updated.title}」（${C.SUBMISSION_TYPES[updated.type]}，第 ${updated.version_no} 版），请进入「学院赛事审核」查看。`, link: '/space#/event-review', email: false });
  }
  return { ok: true, status: updated.status, version_no: updated.version_no };
}

/* ---------------- 审核（赛事中心） ---------------- */
function requireReviewer(user) {
  if (!user.permissions.includes('event.review')) throw U.forbidden('没有审核学院赛事的权限');
}
function startReview(user, id, input = {}, ip = '') {
  requireReviewer(user);
  const sub = getSubmissionRow(id);
  if (sub.school_id !== (user.school_id || 1)) throw U.forbidden('不能审核其他学校的赛事');
  const target = C.SUBMISSION_TRANSITIONS.start_review[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能开始审核`);
  tx(() => {
    db.prepare("UPDATE college_competition_submissions SET status=?, reviewed_by=?, updated_at=datetime('now') WHERE id=?").run(target, user.id, sub.id);
    addRecord(getSubmissionRow(sub.id), 'start_review', sub.status, target, user, U.str(input.note, 300, '审核说明'));
    writeAudit({ actor: user, action: 'submission_review_started', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: target, detail: sub.title, ip });
  });
  return { ok: true, status: target };
}
function applyAdjustments(sub, input) {
  let category = sub.category, displayScope = sub.display_scope, level = sub.level;
  if (input.category !== undefined && input.category !== '') {
    if (!v2.categories.includes(String(input.category))) throw U.bad('赛事分类不在系统分类目录中');
    category = String(input.category);
  }
  if (input.display_scope !== undefined && input.display_scope !== '') {
    if (!['college', 'school', 'public'].includes(String(input.display_scope))) throw U.bad('展示范围无效，只能为 college（仅本院）/ school（校内）/ public（公开）');
    displayScope = String(input.display_scope);
  }
  if (input.level !== undefined) level = U.str(input.level, 20, '赛事级别') || null;
  return { category, displayScope, level };
}
function approveSubmission(user, id, input = {}, ip = '') {
  requireReviewer(user);
  const sub = getSubmissionRow(id);
  if (sub.school_id !== (user.school_id || 1)) throw U.forbidden('不能审核其他学校的赛事');
  const target = C.SUBMISSION_TRANSITIONS.approve[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能审核通过`);
  const adj = applyAdjustments(sub, input);
  const note = U.str(input.note, 300, '审核意见');
  tx(() => {
    db.prepare("UPDATE college_competition_submissions SET status=?, category=?, display_scope=?, level=?, reviewed_by=?, reviewed_at=datetime('now'), review_note=?, updated_at=datetime('now') WHERE id=?")
      .run(target, adj.category, adj.displayScope, adj.level, user.id, note || null, sub.id);
    addRecord(getSubmissionRow(sub.id), 'approve', sub.status, target, user, note || '审核通过', { category: adj.category, display_scope: adj.displayScope });
    writeAudit({ actor: user, action: 'submission_approved', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: target, detail: `${sub.title}${note ? ' · ' + note : ''}`, ip });
  });
  const updated = getSubmissionRow(sub.id);
  notifyUser(sub.submitted_by || sub.created_by, { type: 'event_submission_result', title: '学院赛事审核通过', content: `你提交的「${updated.title}」已通过赛事中心审核，待赛事中心正式发布后将在门户展示。${note ? '审核意见：' + note : ''}`, link: '/space#/college-events', email: false });
  return { ok: true, status: target };
}
function returnSubmission(user, id, input = {}, ip = '') {
  requireReviewer(user);
  const sub = getSubmissionRow(id);
  if (sub.school_id !== (user.school_id || 1)) throw U.forbidden('不能审核其他学校的赛事');
  const target = C.SUBMISSION_TRANSITIONS.return[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能退回`);
  const note = U.str(input.note, 300, '退回原因');
  if (!note) throw U.bad('退回修改必须填写退回原因');
  tx(() => {
    db.prepare("UPDATE college_competition_submissions SET status=?, reviewed_by=?, reviewed_at=datetime('now'), review_note=?, updated_at=datetime('now') WHERE id=?").run(target, user.id, note, sub.id);
    addRecord(getSubmissionRow(sub.id), 'return', sub.status, target, user, note, snapshotOf(sub));
    writeAudit({ actor: user, action: 'submission_returned', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: target, detail: `${sub.title} · ${note}`, ip });
  });
  notifyUser(sub.submitted_by || sub.created_by, { type: 'event_submission_result', title: '学院赛事被退回修改', content: `你提交的「${sub.title}」被赛事中心退回修改，原因：${note}。请修改后重新提交。`, link: '/space#/college-events', email: true });
  return { ok: true, status: target };
}

/* ---------------- 发布 / 定时发布 / 撤销 / 归档 ---------------- */
function uniqueEventCode(sub) {
  let code = 'V5-' + String(sub.id).padStart(4, '0');
  let i = 0;
  while (db.prepare('SELECT id FROM events WHERE code=?').get(code)) { i += 1; code = 'V5-' + String(sub.id).padStart(4, '0') + '-' + i; }
  return code;
}
function publishNow(user, sub, ip, note) {
  // 1) 先在 V2 events 表创建草稿（v2.save 自带事务，不能放在 v3 tx 内）
  const college = org.getCollege(sub.college_id);
  const scope = SCOPE_OF_TYPE[sub.type] || '校内';
  const payloadV2 = {
    code: uniqueEventCode(sub), title: sub.title, category: v2.categories.includes(sub.category) ? sub.category : '其他综合类竞赛', scope,
    level: sub.level || '', intro: sub.intro || '', description: sub.description || '', organizer: sub.organizer || college.name, host: sub.host || '',
    audience: sub.audience || '', team_rule: sub.team_rule || '', place: sub.place || '', registration_method: sub.registration_method || '',
    registration_url: sub.registration_url || '', notice_url: sub.notice_url || '', contact: sub.contact || '',
    signup_start: sub.signup_start || '', signup_end: sub.signup_end || '', preliminary: sub.preliminary || '', final: sub.final || '',
    source_name: college.name, source_type: '学院提交', source_url: ''
  };
  const eventId = Number(v2.save(payloadV2, 'V5赛事中心:' + ((user && user.name) || 'system')));
  // 2) 写入运营属性：默认不推荐；展示范围按审核后的 display_scope；学院内部/学院承办默认归属学院/学校
  const ownership = sub.type === 'national_recommend' ? 'national' : (sub.display_scope === 'college' ? 'college' : 'school');
  const visibility = sub.display_scope === 'public' ? 'public' : sub.display_scope === 'school' ? 'school' : 'college';
  const pubAt = now();
  db.prepare(`INSERT OR REPLACE INTO event_operations(event_id,school_id,college_id,ownership,visibility,source_submission_id,recommend_level,is_key,is_recommended,homepage_featured,sort_weight,display_scope,updated_by,updated_at)
    VALUES (?,?,?,?,?,?,0,0,0,0,0,?,?,datetime('now'))`).run(eventId, sub.school_id, sub.college_id, ownership, visibility, sub.id, sub.display_scope, user ? user.id : null);
  db.prepare("UPDATE college_competition_submissions SET status='published', published_event_id=?, publish_at=?, reviewed_by=?, reviewed_at=datetime('now'), review_note=COALESCE(?, review_note), updated_at=datetime('now') WHERE id=?")
    .run(eventId, pubAt, user ? user.id : sub.reviewed_by, note || null, sub.id);
  addRecord(getSubmissionRow(sub.id), 'publish', sub.status, 'published', user, note || '正式发布', { event_id: eventId });
  writeAudit({ actor: user, action: 'submission_published', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: 'published', detail: `生成正式赛事 #${eventId}「${sub.title}」（归属 ${ownership}/${visibility}）`, ip });
  // 3) V2 状态设为 published；赛事经赛事中心审核发布，记录核验通过与核对日期
  const actorName = user ? user.name : 'V5赛事中心';
  v2.transition(eventId, 'published', 'V5赛事中心:' + actorName);
  db.prepare("UPDATE events SET verification='verified', verified_at=?, reviewed_by=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(U.todayCN(), actorName, eventId);
  db.prepare('INSERT INTO verification_records(event_id,reviewer,result,note) VALUES (?,?,?,?)').run(eventId, actorName, 'verified', '学院赛事审核发布自动核验');
  return eventId;
}
function publishSubmission(user, id, input = {}, ip = '') {
  if (!user.permissions.includes('event.publish')) throw U.forbidden('没有发布赛事的权限');
  const sub = getSubmissionRow(id);
  if (sub.school_id !== (user.school_id || 1)) throw U.forbidden('不能发布其他学校的赛事');
  const target = C.SUBMISSION_TRANSITIONS.publish[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能发布（需先审核通过）`);
  const adj = applyAdjustments(sub, input);
  const note = U.str(input.note, 300, '发布说明');
  const pubAt = input.publish_at !== undefined && input.publish_at !== '' ? checkDateTime(input.publish_at, '发布时间') : '';
  if (pubAt && pubAt > now()) {
    // 定时发布：保存发布时间，状态置为 scheduled，到期后由 publishDue 自动执行
    tx(() => {
      db.prepare("UPDATE college_competition_submissions SET status='scheduled', category=?, display_scope=?, level=?, publish_at=?, reviewed_by=?, reviewed_at=datetime('now'), review_note=COALESCE(?, review_note), updated_at=datetime('now') WHERE id=?")
        .run(adj.category, adj.displayScope, adj.level, pubAt, user.id, note || null, sub.id);
      addRecord(getSubmissionRow(sub.id), 'schedule', sub.status, 'scheduled', user, note || '定时发布', { publish_at: pubAt });
      writeAudit({ actor: user, action: 'submission_scheduled', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: 'scheduled', detail: `计划发布时间 ${pubAt}`, ip });
    });
    return { ok: true, status: 'scheduled', publish_at: pubAt };
  }
  tx(() => {
    db.prepare("UPDATE college_competition_submissions SET category=?, display_scope=?, level=?, updated_at=datetime('now') WHERE id=?").run(adj.category, adj.displayScope, adj.level, sub.id);
  });
  const fresh = getSubmissionRow(sub.id);
  let eventId;
  try { eventId = publishNow(user, fresh, ip, note); }
  catch (e) {
    // 发布失败：保持 approved 状态，记录失败审计，错误继续抛出给上层
    writeAudit({ actor: user, action: 'submission_publish_failed', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: sub.status, detail: String(e.message || e), ip, result: 'failed' });
    throw e;
  }
  const college = org.getCollege(sub.college_id);
  for (const uid of [sub.submitted_by, sub.created_by].filter(Boolean)) {
    notifyUser(uid, { type: 'event_submission_result', title: '学院赛事已正式发布', content: `「${sub.title}」已由赛事中心正式发布（赛事编号 #${eventId}，${college ? college.name : ''}，${C.SUBMISSION_TYPES[sub.type]}），现已在门户展示。`, link: '/space#/college-events', email: true });
  }
  return { ok: true, status: 'published', event_id: eventId, event_url: '/?id=' + eventId };
}
// 定时发布扫描：由列表接口与应用启动时调用
function publishDue(actorHint) {
  const due = db.prepare("SELECT * FROM college_competition_submissions WHERE status='scheduled' AND publish_at IS NOT NULL AND publish_at<=?").all(now());
  if (!due.length) return 0;
  let n = 0;
  for (const sub of due) {
    try {
      const actor = sub.reviewed_by ? require('./auth.cjs').getAuthUser(sub.reviewed_by) : null;
      const fresh = getSubmissionRow(sub.id);
      if (fresh.status !== 'scheduled') continue; // 已被其它请求发布/修改，避免重复发布
      publishNow(actor, fresh, '', '定时发布');
      n += 1;
    } catch (e) {
      writeAudit({ actor: null, action: 'submission_scheduled_publish_failed', targetType: 'competition_submission', targetId: sub.id, detail: String(e.message || e), result: 'failed', schoolId: sub.school_id });
    }
  }
  return n;
}
function withdrawSubmission(user, id, input = {}, ip = '') {
  if (!user.permissions.includes('event.publish')) throw U.forbidden('没有撤销发布的权限');
  const sub = getSubmissionRow(id);
  if (sub.school_id !== (user.school_id || 1)) throw U.forbidden('不能操作其他学校的赛事');
  const target = C.SUBMISSION_TRANSITIONS.withdraw[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能撤销发布`);
  const note = U.str(input.note, 300, '撤销原因');
  tx(() => {
    db.prepare("UPDATE college_competition_submissions SET status=?, review_note=COALESCE(?, review_note), updated_at=datetime('now') WHERE id=?").run(target, note || null, sub.id);
    if (sub.published_event_id) {
      db.prepare("UPDATE events SET publication='offline', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(sub.published_event_id);
      v2.revision(sub.published_event_id, 'V5赛事中心:' + user.name, 'submission_withdrawn');
    }
    addRecord(getSubmissionRow(sub.id), 'withdraw', sub.status, target, user, note || '撤销发布', snapshotOf(sub));
    writeAudit({ actor: user, action: 'submission_withdrawn', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: target, detail: `${sub.title}${note ? ' · ' + note : ''}`, ip });
  });
  notifyUser(sub.submitted_by || sub.created_by, { type: 'event_submission_result', title: '学院赛事已撤销发布', content: `「${sub.title}」已被赛事中心撤销发布，门户不再展示。${note ? '原因：' + note : ''}`, link: '/space#/college-events', email: true });
  return { ok: true, status: target };
}
function archiveSubmission(user, id, input = {}, ip = '') {
  if (!user.permissions.includes('event.publish')) throw U.forbidden('没有归档赛事的权限');
  const sub = getSubmissionRow(id);
  if (sub.school_id !== (user.school_id || 1)) throw U.forbidden('不能操作其他学校的赛事');
  const target = C.SUBMISSION_TRANSITIONS.archive[sub.status];
  if (!target) throw U.conflict(`当前状态「${C.SUBMISSION_STATUS[sub.status]}」不能归档`);
  const note = U.str(input.note, 300, '归档说明');
  tx(() => {
    db.prepare("UPDATE college_competition_submissions SET status=?, review_note=COALESCE(?, review_note), updated_at=datetime('now') WHERE id=?").run(target, note || null, sub.id);
    if (sub.published_event_id) {
      db.prepare("UPDATE events SET publication='archived', updated_at=CURRENT_TIMESTAMP WHERE id=?").run(sub.published_event_id);
      v2.revision(sub.published_event_id, 'V5赛事中心:' + user.name, 'submission_archived');
    }
    addRecord(getSubmissionRow(sub.id), 'archive', sub.status, target, user, note || '归档', snapshotOf(sub));
    writeAudit({ actor: user, action: 'submission_archived', targetType: 'competition_submission', targetId: sub.id, oldState: sub.status, newState: target, detail: `${sub.title}${note ? ' · ' + note : ''}`, ip });
  });
  return { ok: true, status: target };
}

module.exports = { DEFAULT_DISPLAY, checkDateTime, rowOut, listSubmissions, getSubmission, submissionFile, createSubmission, updateSubmission, deleteDraft, uploadAttachment, submitSubmission, startReview, approveSubmission, returnSubmission, publishSubmission, publishDue, withdrawSubmission, archiveSubmission, reviewerUserIds };