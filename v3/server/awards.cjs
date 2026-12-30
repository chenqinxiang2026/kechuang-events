// 获奖管理：学生自填（self_reported）与管理员核验/录入（verified），学院管理员仅限本学院
const { db, tx, now, v2 } = require('./db.cjs');
const U = require('./util.cjs');
const storage = require('./storage.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');

const SUB = 'awards';
const STATUS_LABEL = { self_reported: '自填 · 待核验', verified: '已核验', rejected: '核验未通过' };
const SOURCE_LABEL = { self: '学生自填', admin: '管理员录入' };

function collegeOf(userId) {
  const p = db.prepare('SELECT college FROM user_profiles WHERE user_id=?').get(userId);
  return p && p.college ? p.college.trim() : '';
}
function awardScope(user) {
  if (user.roles.some(r => ['center_staff', 'center_director', 'super_admin'].includes(r))) return { all: true };
  if (user.roles.includes('college_admin')) return { all: false, colleges: user.collegeScopes || [] };
  return null;
}
function inScope(user, ownerUserId) {
  const s = awardScope(user);
  if (!s) return false;
  if (s.all) return true;
  const c = collegeOf(ownerUserId);
  return Boolean(c) && s.colleges.includes(c);
}
function formatAward(a) {
  return { ...a, status_label: STATUS_LABEL[a.status] || a.status, source_label: SOURCE_LABEL[a.source] || a.source, has_certificate: Boolean(a.certificate_stored) };
}

function listMyAwards(user) {
  return db.prepare(`SELECT a.id,a.event_id,a.title,a.award_level,a.award_name,a.certificate_name,a.source,a.status,a.verified_at,a.remark,a.created_at, e.title event_title
    FROM awards a LEFT JOIN events e ON e.id=a.event_id WHERE a.user_id=? ORDER BY a.id DESC`).all(user.id).map(formatAward);
}

function submitAward(user, input, ip = '') {
  if (!user.permissions.includes('award.submit')) throw U.forbidden();
  const title = U.reqStr(input.title, 120, '获奖赛事/项目名称');
  const awardLevel = U.str(input.award_level, 40, '获奖级别');
  const awardName = U.str(input.award_name, 80, '奖项名称');
  const remark = U.str(input.remark, 300, '备注');
  let eventId = input.event_id ? Number(input.event_id) : null;
  if (eventId) { const e = v2.getEvent(eventId); if (!e) throw U.bad('关联赛事不存在'); }
  const info = db.prepare("INSERT INTO awards(user_id,event_id,title,award_level,award_name,source,status,remark) VALUES (?,?,?,?,?,'self','self_reported',?)").run(user.id, eventId, title, awardLevel || null, awardName || null, remark || null);
  const id = Number(info.lastInsertRowid);
  writeAudit({ actor: user, action: 'award_submitted', targetType: 'award', targetId: id, newState: 'self_reported', detail: title, ip });
  return { ok: true, id, status_label: STATUS_LABEL.self_reported };
}

function uploadCertificate(user, awardId, file, ip = '') {
  const a = db.prepare('SELECT * FROM awards WHERE id=?').get(Number(awardId));
  if (!a) throw U.notFound('获奖记录不存在');
  if (a.user_id !== user.id) throw U.forbidden('只能为自己申报的获奖上传证明材料');
  if (a.source === 'admin') throw U.bad('管理员录入的获奖记录不能由学生修改证明材料');
  const meta = storage.saveFile(file.buffer, file.name, SUB);
  tx(() => {
    db.prepare("UPDATE awards SET certificate_name=?, certificate_stored=?, status='self_reported', verified_by=NULL, verified_at=NULL WHERE id=?").run(meta.original_name, meta.stored_name, a.id);
    writeAudit({ actor: user, action: 'award_certificate_uploaded', targetType: 'award', targetId: a.id, oldState: a.status, newState: 'self_reported', detail: meta.original_name, ip });
  });
  return { ok: true, certificate_name: meta.original_name };
}

function deleteAward(user, awardId, ip = '') {
  const a = db.prepare('SELECT * FROM awards WHERE id=?').get(Number(awardId));
  if (!a) throw U.notFound('获奖记录不存在');
  if (a.user_id !== user.id) throw U.forbidden('只能删除自己的获奖记录');
  if (a.status === 'verified' || a.source === 'admin') throw U.conflict('已核验或管理员录入的获奖记录不能删除');
  tx(() => {
    db.prepare('DELETE FROM awards WHERE id=?').run(a.id);
    writeAudit({ actor: user, action: 'award_deleted', targetType: 'award', targetId: a.id, oldState: a.status, detail: a.title, ip });
  });
  if (a.certificate_stored) storage.removeFile(a.certificate_stored);
  return { ok: true };
}

function getCertificate(user, awardId) {
  const a = db.prepare('SELECT * FROM awards WHERE id=?').get(Number(awardId));
  if (!a || !a.certificate_stored) throw U.notFound('证明材料不存在');
  const allowed = a.user_id === user.id || (user.permissions.includes('award.verify') && inScope(user, a.user_id)) || user.roles.includes('super_admin');
  if (!allowed) throw U.forbidden('无权查看该证明材料');
  if (!storage.fileExists(a.certificate_stored)) throw U.notFound('证明材料文件已丢失');
  return { name: a.certificate_name || '证明材料', stored_name: a.certificate_stored };
}

function listReviewAwards(user, params = {}) {
  if (!user.permissions.includes('award.verify')) throw U.forbidden('没有获奖核验权限');
  const q = params.get ? params : new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]));
  const s = awardScope(user);
  const where = ['1=1'], args = [];
  if (!s || !s.all) { if (!s || !s.colleges.length) return { total: 0, rows: [] }; where.push("trim(coalesce(p.college,'')) IN (" + s.colleges.map(() => '?').join(',') + ")"); args.push(...s.colleges); }
  if (q.get('status')) { where.push('a.status=?'); args.push(q.get('status')); }
  if (q.get('event_id')) { where.push('a.event_id=?'); args.push(Number(q.get('event_id'))); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(a.title LIKE ? OR u.name LIKE ? OR p.student_no LIKE ?)'); args.push(kw, kw, kw); }
  const base = 'FROM awards a JOIN users u ON u.id=a.user_id LEFT JOIN user_profiles p ON p.user_id=a.user_id LEFT JOIN events e ON e.id=a.event_id';
  const total = db.prepare(`SELECT count(*) n ${base} WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT a.*, u.name student_name, u.email student_email, p.college, p.student_no, p.major, e.title event_title, v.name verifier_name ${base} LEFT JOIN users v ON v.id=a.verified_by WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT 300`).all(...args).map(formatAward);
  return { total, rows };
}

function reviewAward(user, awardId, input, ip = '') {
  if (!user.permissions.includes('award.verify')) throw U.forbidden('没有获奖核验权限');
  const a = db.prepare('SELECT * FROM awards WHERE id=?').get(Number(awardId));
  if (!a) throw U.notFound('获奖记录不存在');
  if (!inScope(user, a.user_id)) throw U.forbidden('只能核验本学院学生的获奖');
  const action = String(input.action || '');
  if (!['verify', 'reject'].includes(action)) throw U.bad('操作无效');
  const note = U.str(input.note, 300, '核验意见');
  const target = action === 'verify' ? 'verified' : 'rejected';
  tx(() => {
    db.prepare('UPDATE awards SET status=?, verified_by=?, verified_at=?, remark=COALESCE(remark, ?) WHERE id=?').run(target, user.id, now(), note || null, a.id);
    writeAudit({ actor: user, action: 'award_' + action, targetType: 'award', targetId: a.id, oldState: a.status, newState: target, detail: note || '', ip });
  });
  notifyUser(a.user_id, { type: 'award_result', title: action === 'verify' ? '获奖记录已核验通过' : '获奖记录核验未通过', content: `你申报的获奖「${a.title}」${action === 'verify' ? '已通过管理员核验' : '未通过核验'}。${note ? '核验意见：' + note : ''}`, link: '/space#/awards' });
  return { ok: true, status: target, status_label: STATUS_LABEL[target] };
}

function adminCreateAward(user, input, ip = '') {
  if (!user.permissions.includes('award.verify')) throw U.forbidden('没有获奖录入权限');
  const email = U.checkEmail(input.user_email);
  const target = db.prepare('SELECT id,name FROM users WHERE email=?').get(email);
  if (!target) throw U.notFound('该邮箱尚未注册账号');
  if (!inScope(user, target.id)) throw U.forbidden('只能为本学院学生录入获奖');
  const title = U.reqStr(input.title, 120, '获奖赛事/项目名称');
  const awardLevel = U.str(input.award_level, 40, '获奖级别');
  const awardName = U.str(input.award_name, 80, '奖项名称');
  let eventId = input.event_id ? Number(input.event_id) : null;
  if (eventId && !v2.getEvent(eventId)) throw U.bad('关联赛事不存在');
  const id = tx(() => {
    const info = db.prepare("INSERT INTO awards(user_id,event_id,title,award_level,award_name,source,status,verified_by,verified_at,remark) VALUES (?,?,?,?,?,'admin','verified',?,?,?)")
      .run(target.id, eventId, title, awardLevel || null, awardName || null, user.id, now(), U.str(input.remark, 300, '备注') || null);
    const aid = Number(info.lastInsertRowid);
    writeAudit({ actor: user, action: 'award_admin_created', targetType: 'award', targetId: aid, newState: 'verified', detail: `${target.name} ${title}`, ip });
    return aid;
  });
  notifyUser(target.id, { type: 'award_result', title: '管理员已录入你的获奖记录', content: `管理员已为你录入获奖「${title}」（${awardLevel || '级别未填'}${awardName ? ' · ' + awardName : ''}），状态为已核验。`, link: '/space#/awards' });
  return { ok: true, id };
}

module.exports = { listMyAwards, submitAward, uploadCertificate, deleteAward, getCertificate, listReviewAwards, reviewAward, adminCreateAward, STATUS_LABEL };