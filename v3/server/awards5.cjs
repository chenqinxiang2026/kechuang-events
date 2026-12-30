// V5.0 获奖管理增强：区分学生自填 / 学院审核通过 / 学校赛事中心认证，双阶段审核记录与学院维度管理
const { db, tx, now } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const org = require('./org.cjs');

const OFFICIAL_LABEL = C.AWARD_OFFICIAL;
function format(a) {
  return { ...a, official_label: OFFICIAL_LABEL[a.official_status] || a.official_status, has_certificate: Boolean(a.certificate_stored) };
}
const BASE = `FROM awards a JOIN users u ON u.id=a.user_id LEFT JOIN user_profiles p ON p.user_id=a.user_id LEFT JOIN events e ON e.id=a.event_id LEFT JOIN colleges c ON c.id=coalesce(a.college_id,p.college_id)`;

function collegeAwardScope(user) {
  if (!org.isSchoolWide(user) && !org.userCollegeIds(user).length) throw U.forbidden('当前账号尚未绑定学院');
  return org.userCollegeIds(user);
}
function listCollegeAwards(user, params = {}) {
  if (!user.permissions.includes('college.award.manage') && !user.permissions.includes('college.overview') && !user.permissions.includes('college.stats.view')) throw U.forbidden('没有查看学院获奖记录的权限');
  const q = params.get ? params : new URLSearchParams(params);
  const ids = org.userCollegeIds(user);
  const where = ['a.school_id=?'], args = [user.school_id || 1];
  const reqCollege = q.get('college_id') ? Number(q.get('college_id')) : null;
  if (org.isSchoolWide(user)) {
    if (reqCollege) { org.assertCollege(user, reqCollege); where.push('coalesce(a.college_id,p.college_id)=?'); args.push(reqCollege); }
  } else {
    if (!ids.length) throw U.forbidden('当前账号尚未绑定学院');
    if (reqCollege) { if (!ids.includes(reqCollege)) throw U.forbidden('无权查看其他学院的数据'); where.push('coalesce(a.college_id,p.college_id)=?'); args.push(reqCollege); }
    else { where.push('coalesce(a.college_id,p.college_id) IN (' + ids.map(() => '?').join(',') + ')'); args.push(...ids); }
  }
  if (q.get('official_status')) { where.push('a.official_status=?'); args.push(q.get('official_status')); }
  if (q.get('source')) { where.push('a.source=?'); args.push(q.get('source')); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(a.title LIKE ? OR u.name LIKE ? OR coalesce(a.award_name,\'\') LIKE ? OR coalesce(p.student_no,\'\') LIKE ?)'); args.push(kw, kw, kw, kw); }
  const rows = db.prepare(`SELECT a.*, u.name student_name, u.email student_email, p.college, p.student_no, p.major, e.title event_title, c.name college_name,
      cv.name college_verifier_name, sv.name school_verifier_name ${BASE} LEFT JOIN users cv ON cv.id=a.college_verified_by LEFT JOIN users sv ON sv.id=a.school_verified_by
    WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT 400`).all(...args).map(format);
  const counts = {};
  for (const r of db.prepare(`SELECT official_status s, count(*) n FROM awards WHERE school_id=? GROUP BY official_status`).all(user.school_id || 1)) counts[r.s] = r.n;
  return { total: rows.length, rows, counts, official_labels: OFFICIAL_LABEL, can_review: user.permissions.includes('college.award.manage') };
}
function addReviewRecord(award, stage, action, user, note) {
  db.prepare('INSERT INTO award_review_records(award_id,school_id,stage,reviewer_user_id,action,note,from_status,to_status) VALUES (?,?,?,?,?,?,?,?)')
    .run(award.id, award.school_id || 1, stage, user ? user.id : null, action, note || null, award.official_status, action === 'approve' ? (stage === 'school' ? 'school_approved' : 'college_approved') : 'rejected');
}
function getAward(id) {
  const a = db.prepare('SELECT * FROM awards WHERE id=?').get(Number(id));
  if (!a) throw U.notFound('获奖记录不存在');
  return a;
}
function awardCollegeId(a) {
  if (a.college_id) return a.college_id;
  const p = db.prepare('SELECT college_id, college FROM user_profiles WHERE user_id=?').get(a.user_id);
  if (p && p.college_id) return p.college_id;
  if (p && p.college) { const c = db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(a.school_id || 1, p.college.trim()); return c ? c.id : null; }
  return null;
}

// 学院初审：仅学院账号可对所属学院学生获奖做初审通过/不通过
function collegeReviewAward(user, awardId, input = {}, ip = '') {
  if (!user.permissions.includes('college.award.manage')) throw U.forbidden('没有学院获奖管理/初审权限');
  const a = getAward(awardId);
  if ((a.school_id || 1) !== (user.school_id || 1)) throw U.forbidden('不能审核其他学校的获奖记录');
  const cid = awardCollegeId(a);
  if (!cid || !org.inCollege(user, cid)) throw U.forbidden('只能初审本学院学生的获奖记录');
  if (org.isSchoolWide(user)) throw U.forbidden('学院初审需由学院管理员完成，赛事中心请使用学校终审');
  if (!['self_reported', 'rejected'].includes(a.official_status)) throw U.conflict(`当前认证状态「${OFFICIAL_LABEL[a.official_status]}」不能执行学院初审`);
  const action = String(input.action || '');
  if (!['approve', 'reject'].includes(action)) throw U.bad('操作无效，只能为 approve 或 reject');
  const note = U.str(input.note, 300, '审核意见');
  if (action === 'reject' && !note) throw U.bad('学院初审不通过必须填写原因');
  tx(() => {
    if (action === 'approve') {
      db.prepare("UPDATE awards SET status='verified', verified_by=?, verified_at=?, college_verified_by=?, college_verified_at=?, college_id=coalesce(college_id,?), official_status='college_approved' WHERE id=?").run(user.id, now(), user.id, now(), cid, a.id);
    } else {
      db.prepare("UPDATE awards SET status='rejected', verified_by=?, verified_at=?, college_id=coalesce(college_id,?), official_status='rejected', remark=COALESCE(?, remark) WHERE id=?").run(user.id, now(), cid, note, a.id);
    }
    addReviewRecord(a, 'college', action, user, note);
    writeAudit({ actor: user, action: action === 'approve' ? 'award_college_approved' : 'award_college_rejected', targetType: 'award', targetId: a.id, oldState: a.official_status, newState: action === 'approve' ? 'college_approved' : 'rejected', detail: `${a.title}${note ? ' · ' + note : ''}`, ip });
  });
  notifyUser(a.user_id, { type: 'award_review_result', title: action === 'approve' ? '获奖记录已通过学院审核' : '获奖记录学院初审未通过', content: `你申报的「${a.title}」${action === 'approve' ? '已通过学院审核，将由学校赛事中心终审认证。' : '未通过学院初审'}${note ? '审核意见：' + note : ''}`, link: '/space#/awards', email: action !== 'approve' });
  return { ok: true, official_status: action === 'approve' ? 'college_approved' : 'rejected', official_label: OFFICIAL_LABEL[action === 'approve' ? 'college_approved' : 'rejected'] };
}

function listSchoolAwards(user, params = {}) {
  if (!user.permissions.includes('award.school.review')) throw U.forbidden('没有学校获奖终审权限');
  const q = params.get ? params : new URLSearchParams(params);
  const where = ['a.school_id=?'], args = [user.school_id || 1];
  if (q.get('official_status')) { where.push('a.official_status=?'); args.push(q.get('official_status')); }
  if (q.get('college_id')) { org.assertCollege(user, Number(q.get('college_id'))); where.push('coalesce(a.college_id,p.college_id)=?'); args.push(Number(q.get('college_id'))); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(a.title LIKE ? OR u.name LIKE ? OR coalesce(p.student_no,\'\') LIKE ? OR coalesce(a.award_name,\'\') LIKE ?)'); args.push(kw, kw, kw, kw); }
  const rows = db.prepare(`SELECT a.*, u.name student_name, u.email student_email, p.college, p.student_no, p.major, e.title event_title, c.name college_name,
      cv.name college_verifier_name, sv.name school_verifier_name ${BASE} LEFT JOIN users cv ON cv.id=a.college_verified_by LEFT JOIN users sv ON sv.id=a.school_verified_by
    WHERE ${where.join(' AND ')} ORDER BY CASE a.official_status WHEN 'college_approved' THEN 0 WHEN 'self_reported' THEN 1 WHEN 'school_approved' THEN 2 ELSE 3 END, a.id DESC LIMIT 500`).all(...args).map(format);
  const counts = { self_reported: 0, college_approved: 0, school_approved: 0, rejected: 0 };
  for (const r of db.prepare('SELECT official_status s, count(*) n FROM awards WHERE school_id=? GROUP BY official_status').all(user.school_id || 1)) counts[r.s] = r.n;
  return { total: rows.length, rows, counts, official_labels: OFFICIAL_LABEL, colleges: db.prepare('SELECT id, name FROM colleges WHERE school_id=? ORDER BY sort_order, id').all(user.school_id || 1) };
}

// 学校赛事中心终审 / 官方认证
function schoolReviewAward(user, awardId, input = {}, ip = '') {
  if (!user.permissions.includes('award.school.review')) throw U.forbidden('没有学校赛事中心终审权限');
  const a = getAward(awardId);
  if ((a.school_id || 1) !== (user.school_id || 1)) throw U.forbidden('不能审核其他学校的获奖记录');
  if (['school_approved'].includes(a.official_status)) throw U.conflict('该获奖记录已通过学校赛事中心认证，无需重复审核');
  const action = String(input.action || '');
  if (!['approve', 'reject'].includes(action)) throw U.bad('操作无效，只能为 approve 或 reject');
  const note = U.str(input.note, 300, '审核意见');
  if (action === 'reject' && !note) throw U.bad('学校终审不通过必须填写原因');
  const cid = awardCollegeId(a);
  const direct = a.official_status === 'self_reported';
  tx(() => {
    if (action === 'approve') {
      db.prepare("UPDATE awards SET status='verified', verified_by=?, verified_at=?, school_verified_by=?, school_verified_at=?, official_status='school_approved', college_id=coalesce(college_id,?) WHERE id=?").run(user.id, now(), user.id, now(), cid, a.id);
    } else {
      db.prepare("UPDATE awards SET status='rejected', verified_by=?, verified_at=?, official_status='rejected', remark=COALESCE(?, remark), college_id=coalesce(college_id,?) WHERE id=?").run(user.id, now(), note, cid, a.id);
    }
    addReviewRecord(a, 'school', action, user, note + (direct && action === 'approve' ? '（赛事中心直接认证，未经学院初审）' : ''));
    writeAudit({ actor: user, action: action === 'approve' ? 'award_school_approved' : 'award_school_rejected', targetType: 'award', targetId: a.id, oldState: a.official_status, newState: action === 'approve' ? 'school_approved' : 'rejected', detail: `${a.title}${direct && action === 'approve' ? ' · 直接认证' : ''}${note ? ' · ' + note : ''}`, ip });
  });
  notifyUser(a.user_id, { type: 'award_review_result', title: action === 'approve' ? '获奖记录已获学校赛事中心官方认证' : '获奖记录学校终审未通过', content: `你申报的「${a.title}」${action === 'approve' ? '已通过学校赛事中心终审认证。' : '未通过学校赛事中心终审'}${note ? '审核意见：' + note : ''}`, link: '/space#/awards', email: true });
  return { ok: true, official_status: action === 'approve' ? 'school_approved' : 'rejected', official_label: OFFICIAL_LABEL[action === 'approve' ? 'school_approved' : 'rejected'] };
}

function awardReviewRecords(user, awardId) {
  const a = getAward(awardId);
  const can = user.permissions.includes('award.school.review') || (org.inCollege(user, awardCollegeId(a)) && (user.permissions.includes('college.award.manage') || user.permissions.includes('college.overview'))) || a.user_id === user.id;
  if (!can) throw U.forbidden('无权查看该获奖审核记录');
  return db.prepare('SELECT r.*, u.name reviewer_name FROM award_review_records r LEFT JOIN users u ON u.id=r.reviewer_user_id WHERE r.award_id=? ORDER BY r.id').all(a.id);
}

module.exports = { OFFICIAL_LABEL, listCollegeAwards, collegeReviewAward, listSchoolAwards, schoolReviewAward, awardReviewRecords };