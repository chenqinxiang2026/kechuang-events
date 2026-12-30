// 赛事报名系统：动态字段、站内报名与外部官方报名登记、团队报名、审核状态机、附件、导出、截止提醒
const fs = require('node:fs');
const { db, tx, now, v2 } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const storage = require('./storage.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const EV = require('./events.cjs');

const SUB = 'registrations';
const CERT_SUB = 'awards';

function getRegistration(id) {
  return db.prepare('SELECT * FROM competition_registrations WHERE id=?').get(Number(id));
}
function collegeOf(userId) {
  const p = db.prepare('SELECT college FROM user_profiles WHERE user_id=?').get(userId);
  return p && p.college ? p.college.trim() : '';
}
function reviewerScope(user) {
  if (user.roles.some(r => ['center_staff', 'center_director', 'super_admin'].includes(r))) return { all: true };
  if (user.roles.includes('college_admin')) return { all: false, colleges: user.collegeScopes || [] };
  return null;
}
function inScope(user, ownerUserId) {
  const scope = reviewerScope(user);
  if (!scope) return false;
  if (scope.all) return true;
  const college = collegeOf(ownerUserId);
  return Boolean(college) && scope.colleges.includes(college);
}
function memberUserIds(reg, teamId) {
  if (reg && reg.team_id) {
    const rows = db.prepare('SELECT user_id FROM team_members WHERE team_id=?').all(reg.team_id);
    if (rows.length) return rows.map(r => r.user_id);
  }
  return [reg.user_id];
}
function teamMembership(teamId, userId) {
  return db.prepare('SELECT * FROM team_members WHERE team_id=? AND user_id=?').get(teamId, userId);
}
function isOwnerOrTeammate(user, reg) {
  if (reg.user_id === user.id) return true;
  return reg.team_id ? Boolean(teamMembership(reg.team_id, user.id)) : false;
}
function canReviewRegistration(user, reg) {
  if (!user.permissions.includes('registration.review')) return false;
  return inScope(user, reg.user_id);
}
function assertReviewerScope(user, reg) {
  if (!user.permissions.includes('registration.review')) throw U.forbidden('没有报名审核权限');
  if (!inScope(user, reg.user_id)) throw U.forbidden('只能审核本学院学生的报名');
}

function registrationAudit(regId) {
  return db.prepare("SELECT a.id,a.action,a.old_state,a.new_state,a.detail,a.created_at,u.name actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.target_type='competition_registration' AND a.target_id=? ORDER BY a.id").all(String(regId));
}

function getRegistrationDetail(user, id) {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  const reviewer = canReviewRegistration(user, reg);
  if (!isOwnerOrTeammate(user, reg) && !reviewer && !user.roles.includes('super_admin')) throw U.forbidden('无权查看该报名记录');
  const event = v2.getEvent(reg.event_id);
  const settings = EV.getEventSettings(event.id, event);
  const team = reg.team_id ? db.prepare('SELECT id,name,captain_user_id,status FROM teams WHERE id=?').get(reg.team_id) : null;
  const members = db.prepare('SELECT * FROM registration_members WHERE registration_id=? ORDER BY id').all(reg.id);
  const attachments = db.prepare('SELECT id,name,mime,size,created_at FROM registration_attachments WHERE registration_id=? ORDER BY id').all(reg.id);
  return {
    registration: { ...reg, form_data: U.jsonParse(reg.form_data, {}) },
    event: { id: event.id, title: event.title, signup_start: event.signup_start, signup_end: event.signup_end, registration_url: event.registration_url },
    settings: { signup_mode: settings.signup_mode, external_url: settings.external_url, fields: EV.parseFields(settings), team_allowed: Boolean(settings.team_allowed), min_team_size: settings.min_team_size, max_team_size: settings.max_team_size, instructions: settings.instructions || '' },
    team, members, attachments, history: registrationAudit(reg.id),
    can: {
      edit: isOwnerOrTeammate(user, reg) && reg.user_id === user.id && ['draft', 'returned'].includes(reg.status),
      submit: reg.user_id === user.id && reg.mode === 'internal' && ['draft', 'pending_submit', 'returned'].includes(reg.status),
      confirm_external: reg.user_id === user.id && reg.mode === 'external' && reg.status === 'draft',
      cancel: reg.user_id === user.id && ['draft', 'pending_submit', 'pending_review', 'returned'].includes(reg.status),
      review: reviewer && reg.mode === 'internal'
    }
  };
}

function createRegistration(user, input, ip = '') {
  if (!user.permissions.includes('registration.apply')) throw U.forbidden();
  const event = v2.getEvent(Number(input.event_id));
  if (!event || event.publication !== 'published' || event.verification !== 'verified') throw U.notFound('赛事不存在或未发布');
  if ((event.content_section || 'current') !== 'current') throw U.bad('该内容不在当前赛事报名范围内');
  const settings = EV.getEventSettings(event.id, event);
  let mode = String(input.mode || (settings.signup_mode === 'both' ? '' : settings.signup_mode));
  if (!['internal', 'external'].includes(mode)) throw U.bad('请选择报名方式：站内报名或官方渠道报名登记');
  if (mode === 'internal' && settings.signup_mode === 'external') throw U.bad('该赛事仅支持官方渠道报名，未开放站内报名');
  if (mode === 'external' && settings.signup_mode === 'internal') throw U.bad('该赛事仅支持站内报名');
  if (mode === 'external' && !settings.external_url) throw U.bad('该赛事尚未配置官方报名链接，请联系赛事中心');

  const existing = db.prepare("SELECT id,status FROM competition_registrations WHERE event_id=? AND user_id=? AND status<>'cancelled'").get(event.id, user.id);
  if (existing) throw U.conflict(`你已有该赛事的有效报名记录（编号 ${existing.id}，状态：${C.REG_STATUS[existing.status]}），不能重复报名`);

  let teamId = null;
  if (mode === 'internal' && settings.team_allowed) {
    const team = db.prepare("SELECT t.* FROM teams t JOIN team_members tm ON tm.team_id=t.id WHERE tm.user_id=? AND t.event_id=? AND t.status='active'").get(user.id, event.id);
    if (!team) throw U.conflict('该赛事为团队赛，请先在“我的团队”创建团队，再由队长提交报名');
    if (team.captain_user_id !== user.id) throw U.forbidden('只有队长可以提交团队报名');
    const otherReg = db.prepare("SELECT id FROM competition_registrations WHERE team_id=? AND status<>'cancelled'").get(team.id);
    if (otherReg) throw U.conflict('该团队已有有效报名记录，不能重复报名');
    teamId = team.id;
  } else if (mode === 'internal' && !settings.team_allowed) {
    const inTeam = db.prepare("SELECT t.id FROM teams t JOIN team_members tm ON tm.team_id=t.id WHERE tm.user_id=? AND t.event_id=? AND t.status='active'").get(user.id, event.id);
    if (inTeam) throw U.conflict('你已在本赛事的团队中，该赛事当前设置为个人报名');
  }

  const id = tx(() => {
    const info = db.prepare('INSERT INTO competition_registrations(event_id,user_id,team_id,mode,status,external_url,school_id) VALUES (?,?,?,?,?,?,?)')
      .run(event.id, user.id, teamId, mode, 'draft', mode === 'external' ? settings.external_url : null, user.school_id || 1);
    const regId = Number(info.lastInsertRowid);
    writeAudit({ actor: user, action: 'registration_created', targetType: 'competition_registration', targetId: regId, newState: 'draft', detail: JSON.stringify({ event_id: event.id, mode, team_id: teamId }), ip });
    return regId;
  });
  return getRegistrationDetail(user, id);
}

function assertOwnerEditable(user, reg) {
  if (reg.user_id !== user.id) throw U.forbidden('只有报名人可以修改该报名');
  if (!['draft', 'returned'].includes(reg.status)) throw U.conflict('当前状态不可修改：' + C.REG_STATUS[reg.status]);
}

function updateRegistration(user, id, input, ip = '') {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  assertOwnerEditable(user, reg);
  const event = v2.getEvent(reg.event_id);
  const settings = EV.getEventSettings(event.id, event);
  const clean = EV.validateFieldValues(EV.parseFields(settings), input.form_data || {});
  tx(() => {
    db.prepare("UPDATE competition_registrations SET form_data=?, updated_at=datetime('now') WHERE id=?").run(JSON.stringify(clean), reg.id);
    writeAudit({ actor: user, action: 'registration_updated', targetType: 'competition_registration', targetId: reg.id, oldState: reg.status, newState: reg.status, detail: '保存表单内容', ip });
  });
  return getRegistrationDetail(user, reg.id);
}

function snapshotMembers(user, reg, event) {
  db.prepare('DELETE FROM registration_members WHERE registration_id=?').run(reg.id);
  if (reg.team_id) {
    const rows = db.prepare(`SELECT tm.user_id, tm.role, u.name, u.email, p.student_no, p.college, p.major, p.phone
      FROM team_members tm JOIN users u ON u.id=tm.user_id LEFT JOIN user_profiles p ON p.user_id=u.id WHERE tm.team_id=? ORDER BY tm.role DESC, tm.id`).all(reg.team_id);
    const ins = db.prepare('INSERT INTO registration_members(registration_id,user_id,name,student_no,email,phone,role,is_external) VALUES (?,?,?,?,?,?,?,0)');
    for (const m of rows) ins.run(reg.id, m.user_id, m.name, m.student_no || null, m.email, m.phone || null, m.role);
    return rows;
  }
  const u = db.prepare('SELECT u.id,u.name,u.email,p.student_no,p.phone FROM users u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?').get(user.id);
  db.prepare("INSERT INTO registration_members(registration_id,user_id,name,student_no,email,phone,role,is_external) VALUES (?,?,?,?,?,?,?,0)").run(reg.id, u.id, u.name, u.student_no || null, u.email, u.phone || null, 'applicant');
  return [u];
}

function submitRegistration(user, id, ip = '') {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  if (reg.user_id !== user.id) throw U.forbidden('只有报名人可以提交该报名');
  if (reg.mode !== 'internal') throw U.bad('外部官方报名仅做站内登记，请前往官网完成报名后点击“我已在官网完成”');
  const event = v2.getEvent(reg.event_id);
  if (!event || event.publication !== 'published' || event.verification !== 'verified') throw U.bad('赛事未发布或未核验通过，无法提交报名');
  if ((event.content_section || 'current') !== 'current') throw U.bad('该内容不在当前赛事报名范围内');
  const settings = EV.getEventSettings(event.id, event);
  const target = C.REG_TRANSITIONS.submit[reg.status];
  if (!target) throw U.conflict('当前状态不可提交：' + C.REG_STATUS[reg.status]);
  const fields = EV.parseFields(settings);
  const clean = EV.validateFieldValues(fields, U.jsonParse(reg.form_data, {}));
  if (event.signup_end && event.signup_end < U.todayCN()) throw U.bad('该赛事报名已截止，无法提交');
  let memberIds = [];
  tx(() => {
    if (reg.team_id) {
      const team = db.prepare('SELECT * FROM teams WHERE id=?').get(reg.team_id);
      if (!team || team.status !== 'active') throw U.conflict('团队已解散或不可用，无法提交');
      if (team.captain_user_id !== user.id) throw U.forbidden('只有队长可以提交团队报名');
      const members = db.prepare('SELECT user_id FROM team_members WHERE team_id=?').all(team.id).map(m => m.user_id);
      if (members.length < settings.min_team_size) throw U.bad(`团队至少需要 ${settings.min_team_size} 名成员，当前 ${members.length} 人`);
      if (members.length > settings.max_team_size) throw U.bad(`团队最多允许 ${settings.max_team_size} 名成员，当前 ${members.length} 人`);
      for (const uid of members) {
        const dupReg = db.prepare("SELECT id FROM competition_registrations WHERE event_id=? AND user_id=? AND status<>'cancelled' AND id<>?").get(reg.event_id, uid, reg.id);
        if (dupReg) throw U.conflict('团队成员中存在本赛事的其他有效报名记录，不能重复参赛');
        const dupTeam = db.prepare("SELECT t.id FROM teams t JOIN team_members tm ON tm.team_id=t.id WHERE tm.user_id=? AND t.event_id=? AND t.status='active' AND t.id<>?").get(uid, reg.event_id, team.id);
        if (dupTeam) throw U.conflict('团队成员中存在同时加入其他队伍的情况，不能重复参赛');
      }
      memberIds = members;
    } else {
      const inTeam = db.prepare("SELECT t.id FROM teams t JOIN team_members tm ON tm.team_id=t.id WHERE tm.user_id=? AND t.event_id=? AND t.status='active'").get(user.id, reg.event_id);
      if (inTeam) throw U.conflict('你已在本赛事团队中，不能同时以个人身份报名');
      memberIds = [user.id];
    }
    snapshotMembers(user, reg, event);
    db.prepare("UPDATE competition_registrations SET status=?, form_data=?, submitted_at=?, review_note=NULL, updated_at=datetime('now') WHERE id=?").run(target, JSON.stringify(clean), now(), reg.id);
    writeAudit({ actor: user, action: 'registration_submitted', targetType: 'competition_registration', targetId: reg.id, oldState: reg.status, newState: target, detail: '提交报名进入待审核', ip });
  });
  for (const uid of new Set(memberIds)) {
    notifyUser(uid, { type: 'registration_submitted', title: '报名已提交', content: `你参与的赛事「${event.title}」报名已提交（编号 ${reg.id}），请等待审核。`, link: '/space#/registrations', eventId: event.id, email: false });
  }
  return getRegistrationDetail(user, reg.id);
}

function confirmExternal(user, id, ip = '') {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  if (reg.user_id !== user.id) throw U.forbidden('只有登记人可以确认');
  if (reg.mode !== 'external') throw U.bad('该记录不是外部官方报名登记');
  if (reg.status !== 'draft') throw U.conflict('当前状态不可确认');
  const event = v2.getEvent(reg.event_id);
  tx(() => {
    db.prepare("UPDATE competition_registrations SET status='completed', self_confirmed_external=1, submitted_at=?, updated_at=datetime('now') WHERE id=?").run(now(), reg.id);
    writeAudit({ actor: user, action: 'external_registration_confirmed', targetType: 'competition_registration', targetId: reg.id, oldState: 'draft', newState: 'completed', detail: '本人确认已在官方渠道完成报名（非赛事中心审核）', ip });
  });
  notifyUser(user.id, { type: 'registration_status', title: '已记录：官网报名完成（本人确认）', content: `赛事「${event.title}」：你已在站内确认本人在官方渠道完成报名。此状态为本人自述，未经赛事中心审核。`, link: '/space#/registrations', eventId: event.id, email: false });
  return getRegistrationDetail(user, reg.id);
}

function cancelRegistration(user, id, ip = '') {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  if (reg.user_id !== user.id) throw U.forbidden('只有报名人可以取消该报名');
  const target = C.REG_TRANSITIONS.cancel[reg.status];
  if (!target) throw U.conflict('当前状态不可取消：' + C.REG_STATUS[reg.status]);
  tx(() => {
    db.prepare("UPDATE competition_registrations SET status='cancelled', updated_at=datetime('now') WHERE id=?").run(reg.id);
    writeAudit({ actor: user, action: 'registration_cancelled', targetType: 'competition_registration', targetId: reg.id, oldState: reg.status, newState: 'cancelled', detail: '报名人取消报名', ip });
  });
  return getRegistrationDetail(user, reg.id);
}

function addAttachment(user, id, file, ip = '') {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  assertOwnerEditable(user, reg);
  const count = db.prepare('SELECT count(*) n FROM registration_attachments WHERE registration_id=?').get(reg.id).n;
  if (count >= 10) throw U.bad('每份报名最多上传 10 个附件');
  const meta = storage.saveFile(file.buffer, file.name, SUB);
  const info = db.prepare('INSERT INTO registration_attachments(registration_id,uploader_user_id,name,stored_name,mime,size) VALUES (?,?,?,?,?,?)')
    .run(reg.id, user.id, meta.original_name, meta.stored_name, meta.mime, meta.size);
  writeAudit({ actor: user, action: 'registration_attachment_uploaded', targetType: 'competition_registration', targetId: reg.id, detail: JSON.stringify({ attachment_id: Number(info.lastInsertRowid), name: meta.original_name, size: meta.size }), ip });
  return { ok: true, id: Number(info.lastInsertRowid) };
}

function deleteAttachment(user, attachmentId, ip = '') {
  const a = db.prepare('SELECT * FROM registration_attachments WHERE id=?').get(Number(attachmentId));
  if (!a) throw U.notFound('附件不存在');
  const reg = getRegistration(a.registration_id);
  assertOwnerEditable(user, reg);
  tx(() => {
    db.prepare('DELETE FROM registration_attachments WHERE id=?').run(a.id);
    writeAudit({ actor: user, action: 'registration_attachment_deleted', targetType: 'competition_registration', targetId: reg.id, detail: a.name, ip });
  });
  storage.removeFile(a.stored_name);
  return { ok: true };
}

function getAttachment(user, attachmentId) {
  const a = db.prepare('SELECT * FROM registration_attachments WHERE id=?').get(Number(attachmentId));
  if (!a) throw U.notFound('附件不存在');
  const reg = getRegistration(a.registration_id);
  if (!reg) throw U.notFound('附件不存在');
  const allowed = isOwnerOrTeammate(user, reg) || canReviewRegistration(user, reg) || user.roles.includes('super_admin');
  if (!allowed) throw U.forbidden('无权下载该附件');
  if (!storage.fileExists(a.stored_name)) throw U.notFound('附件文件已丢失');
  return a;
}

function listMyRegistrations(user) {
  const rows = db.prepare(`SELECT r.id, r.event_id, r.team_id, r.mode, r.status, r.review_note, r.submitted_at, r.reviewed_at, r.created_at, r.updated_at,
      e.title event_title, ss.date signup_start, se.date signup_end, t.name team_name, u.name reviewer_name
    FROM competition_registrations r JOIN events e ON e.id=r.event_id
    LEFT JOIN schedules ss ON ss.event_id=e.id AND ss.kind='signup_start'
    LEFT JOIN schedules se ON se.event_id=e.id AND se.kind='signup_end'
    LEFT JOIN teams t ON t.id=r.team_id LEFT JOIN users u ON u.id=r.reviewed_by
    WHERE r.user_id=? OR r.team_id IN (SELECT team_id FROM team_members WHERE user_id=?)
    ORDER BY r.id DESC`).all(user.id, user.id);
  return rows.map(r => ({ ...r, status_label: C.REG_STATUS[r.status] }));
}

function buildReviewQuery(user, params = {}) {
  const q = params.get ? params : new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]));
  const scope = reviewerScope(user);
  const where = ['1=1'], args = [];
  if (!scope || !scope.all) {
    if (!scope || !scope.colleges.length) return null; // 未绑定学院的学院管理员没有任何数据权限
    where.push("trim(coalesce(p.college,'')) IN (" + scope.colleges.map(() => '?').join(',') + ")");
    args.push(...scope.colleges);
  }
  for (const [key, sql] of [['status', 'r.status=?'], ['event_id', 'r.event_id=?'], ['mode', 'r.mode=?'], ['team_id', 'r.team_id=?']]) {
    if (q.get(key)) { where.push(sql); args.push(key === 'event_id' || key === 'team_id' ? Number(q.get(key)) : q.get(key)); }
  }
  if (q.get('college') && scope.all) { where.push("trim(coalesce(p.college,''))=?"); args.push(q.get('college')); }
  if (q.get('q')) {
    const kw = '%' + q.get('q').trim() + '%';
    where.push("(u.name LIKE ? OR u.email LIKE ? OR p.student_no LIKE ? OR coalesce(t.name,'') LIKE ? OR e.title LIKE ?)");
    args.push(kw, kw, kw, kw, kw);
  }
  return { where: where.join(' AND '), args, q, scope };
}
function listReviewRegistrations(user, params = {}) {
  if (!user.permissions.includes('registration.review')) throw U.forbidden('没有报名审核权限');
  const built = buildReviewQuery(user, params);
  if (!built) return { total: 0, rows: [], scope: { all: false, college: '' } };
  const { where, args, q, scope } = built;
  const base = `FROM competition_registrations r JOIN users u ON u.id=r.user_id LEFT JOIN user_profiles p ON p.user_id=r.user_id
    JOIN events e ON e.id=r.event_id LEFT JOIN teams t ON t.id=r.team_id LEFT JOIN schedules se ON se.event_id=e.id AND se.kind='signup_end'`;
  const total = db.prepare(`SELECT count(*) n ${base} WHERE ${where}`).get(...args).n;
  const order = q.get('sort') === 'deadline' ? "se.date IS NULL, se.date ASC, r.id DESC" : 'r.id DESC';
  const limit = Math.min(Number(q.get('limit')) || 100, 500), offset = Number(q.get('offset')) || 0;
  const rows = db.prepare(`SELECT r.id, r.event_id, r.team_id, r.mode, r.status, r.review_note, r.submitted_at, r.reviewed_at, r.created_at,
      e.title event_title, se.date signup_end, t.name team_name, u.name applicant_name, u.email applicant_email, p.student_no, p.college, p.major,
      (SELECT count(*) FROM registration_members m WHERE m.registration_id=r.id) member_count,
      (SELECT name FROM users rv WHERE rv.id=r.reviewed_by) reviewer_name
    ${base} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
  return { total, rows: rows.map(r => ({ ...r, status_label: C.REG_STATUS[r.status], mode_label: r.mode === 'internal' ? '站内报名' : '官网报名登记' })), scope };
}

function reviewAction(user, id, input, ip = '') {
  const reg = getRegistration(id);
  if (!reg) throw U.notFound('报名记录不存在');
  assertReviewerScope(user, reg);
  if (reg.mode !== 'internal') throw U.bad('外部官方报名登记无需审核');
  const action = String(input.action || '');
  if (!['approve', 'return', 'complete'].includes(action)) throw U.bad('审核操作无效');
  const note = U.str(input.note, 500, '审核意见');
  if (action === 'return' && !note) throw U.bad('退回报名时必须填写退回意见');
  const target = C.REG_TRANSITIONS[action][reg.status];
  if (!target) throw U.conflict(`当前状态「${C.REG_STATUS[reg.status]}」不能执行该操作`);
  if (action === 'return' && reg.status !== 'pending_review') throw U.conflict('只能退回待审核的报名');
  const event = v2.getEvent(reg.event_id);
  const recipients = memberUserIds(reg, reg.team_id);
  tx(() => {
    db.prepare("UPDATE competition_registrations SET status=?, review_note=?, reviewed_by=?, reviewed_at=?, updated_at=datetime('now') WHERE id=?")
      .run(target, note || reg.review_note || null, user.id, now(), reg.id);
    writeAudit({ actor: user, action: 'registration_' + action, targetType: 'competition_registration', targetId: reg.id, oldState: reg.status, newState: target, detail: note || (action === 'approve' ? '审核通过' : action === 'complete' ? '标记完成' : ''), ip });
  });
  const textMap = { approve: '审核通过', return: '审核退回，请修改后重新提交', complete: '已完成' };
  for (const uid of new Set(recipients)) {
    notifyUser(uid, { type: 'registration_result', title: `报名${textMap[action]}`, content: `赛事「${event.title}」报名（编号 ${reg.id}）${textMap[action]}。${note ? '审核意见：' + note : ''}`, link: '/space#/registrations', eventId: event.id });
  }
  return getRegistrationDetail(user, reg.id);
}

function exportRegistrationsCsv(user, params = {}, ip = '') {
  if (!user.permissions.includes('registration.export')) throw U.forbidden('没有导出权限');
  const built = buildReviewQuery(user, params);
  const headers = ['报名编号', '赛事名称', '报名方式', '状态', '团队名称', '申请人', '邮箱', '学号', '学院', '专业', '提交时间', '审核人', '审核时间', '审核意见', '团队成员'];
  let rows = [];
  if (built) {
    const { where, args } = built;
    const list = db.prepare(`SELECT r.*, u.name applicant_name, u.email applicant_email, p.student_no, p.college, p.major FROM competition_registrations r JOIN users u ON u.id=r.user_id LEFT JOIN user_profiles p ON p.user_id=r.user_id
      JOIN events e ON e.id=r.event_id LEFT JOIN teams t ON t.id=r.team_id WHERE ${where} ORDER BY r.id DESC`).all(...args);
    rows = list.map(r => {
      const e = v2.getEvent(r.event_id);
      const members = db.prepare('SELECT name,student_no FROM registration_members WHERE registration_id=? ORDER BY id').all(r.id)
        .map(m => m.name + (m.student_no ? '(' + m.student_no + ')' : '')).join('；');
      const reviewed = r.reviewed_by ? db.prepare('SELECT name FROM users WHERE id=?').get(r.reviewed_by) : null;
      return [r.id, e ? e.title : '', r.mode === 'internal' ? '站内报名' : '官网报名登记', C.REG_STATUS[r.status], r.team_id ? (db.prepare('SELECT name FROM teams WHERE id=?').get(r.team_id) || {}).name || '' : '',
        r.applicant_name || '', r.applicant_email || '', r.student_no || '', r.college || '', r.major || '', r.submitted_at || '', reviewed ? reviewed.name : '', r.reviewed_at || '', r.review_note || '', members];
    });
  }
  writeAudit({ actor: user, action: 'registration_exported', targetType: 'competition_registration', targetId: 'export', detail: `rows=${rows.length} scope=${built && built.scope.all ? 'all' : (built && built.scope.colleges ? built.scope.colleges.join('|') : 'none')}`, ip });
  return U.toCsv(headers, rows);
}

// 截止提醒：对已收藏但未报名、已建草稿/被退回但未提交的用户发送站内通知与邮件（同一天同一赛事同一用户只发一次）
function sendDeadlineReminders(days = Number(process.env.REMIND_DAYS || 3)) {
  const today = U.todayCN();
  const end = new Date(Date.parse(today + 'T00:00:00+08:00') + days * 86400000);
  const endStr = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(end);
  const events = db.prepare(`SELECT e.id FROM events e JOIN schedules s ON s.event_id=e.id AND s.kind='signup_end'
      WHERE e.publication='published' AND e.verification='verified' AND s.date IS NOT NULL AND s.date>=? AND s.date<=? ORDER BY s.date`).all(today, endStr).map(r => v2.getEvent(r.id));
  let sent = 0;
  for (const e of events) {
    const targets = new Map();
    for (const r of db.prepare("SELECT user_id, status FROM competition_registrations WHERE event_id=? AND mode='internal' AND status IN ('draft','pending_submit','returned')").all(e.id)) {
      targets.set(r.user_id, { kind: 'unsubmitted', status: r.status });
    }
    for (const f of db.prepare("SELECT user_id FROM user_favorites WHERE event_id=? AND user_id NOT IN (SELECT user_id FROM competition_registrations WHERE event_id=? AND status<>'cancelled')").all(e.id, e.id)) {
      if (!targets.has(f.user_id)) targets.set(f.user_id, { kind: 'favorite' });
    }
    for (const [uid, t] of targets) {
      const dup = db.prepare("SELECT id FROM notifications WHERE user_id=? AND type='deadline_reminder' AND event_id=? AND date(created_at)=date('now')").get(uid, e.id);
      if (dup) continue;
      const link = t.kind === 'favorite' ? '/?id=' + e.id : '/space#/registrations';
      const content = t.kind === 'favorite'
        ? `你收藏的赛事「${e.title}」将于 ${e.signup_end} 截止报名，请及时查看并报名。`
        : `你报名的赛事「${e.title}」将于 ${e.signup_end} 截止，当前报名状态为「${C.REG_STATUS[t.status]}」，请尽快完善并提交，逾期无法提交。`;
      notifyUser(uid, { type: 'deadline_reminder', title: '报名截止提醒', content, link, eventId: e.id });
      sent++;
    }
  }
  return { events: events.length, sent };
}

module.exports = {
  getRegistration, getRegistrationDetail, createRegistration, updateRegistration, submitRegistration, confirmExternal,
  cancelRegistration, addAttachment, deleteAttachment, getAttachment, listMyRegistrations, listReviewRegistrations,
  reviewAction, exportRegistrationsCsv, sendDeadlineReminders, collegeOf, reviewerScope, canReviewRegistration, registrationAudit
};