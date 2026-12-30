// 教师指导中心：指导申请处理、指导意见、备赛进度、指导材料；严格限制教师只能查看已接受指导的团队成员信息
const { db, tx, now, v2 } = require('./db.cjs');
const U = require('./util.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const { logTeam } = require('./teams.cjs');

function basicGuidance(id) {
  const g = db.prepare('SELECT * FROM teacher_guidance WHERE id=?').get(Number(id));
  if (!g) throw U.notFound('指导关系不存在');
  return g;
}
function teamMembership(teamId, userId) {
  return db.prepare('SELECT * FROM team_members WHERE team_id=? AND user_id=?').get(teamId, userId);
}
function canViewAsStudent(user, g) {
  return Boolean(teamMembership(g.team_id, user.id));
}

function listTeacherGuidance(user) {
  if (!user.roles.includes('teacher')) throw U.forbidden('仅指导教师可访问教师指导中心');
  return db.prepare(`SELECT g.id, g.team_id, g.event_id, g.status, g.message, g.response_note, g.created_at, g.responded_at,
      t.name team_name, e.title event_title, se.date signup_end, u.name requester_name,
      (SELECT count(*) FROM guidance_records r WHERE r.guidance_id=g.id) record_count,
      (SELECT count(*) FROM team_members m WHERE m.team_id=g.team_id) member_count
    FROM teacher_guidance g JOIN teams t ON t.id=g.team_id JOIN events e ON e.id=g.event_id JOIN users u ON u.id=g.requested_by
    LEFT JOIN schedules se ON se.event_id=e.id AND se.kind='signup_end'
    WHERE g.teacher_user_id=? ORDER BY CASE g.status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, g.id DESC`).all(user.id);
}

function getGuidanceDetail(user, id) {
  const g = basicGuidance(id);
  const isTeacher = g.teacher_user_id === user.id;
  const isStudent = canViewAsStudent(user, g);
  const staff = user.roles.some(r => ['center_director', 'super_admin'].includes(r));
  if (!isTeacher && !isStudent && !staff) throw U.forbidden('无权查看该指导关系');
  if (isTeacher && !['pending', 'accepted'].includes(g.status) && !staff) throw U.forbidden('该指导关系已结束或未被接受');
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(g.team_id);
  const event = v2.getEvent(g.event_id);
  const requester = db.prepare('SELECT id,name,email FROM users WHERE id=?').get(g.requested_by);
  const teacher = db.prepare('SELECT id,name,email FROM users WHERE id=?').get(g.teacher_user_id);
  // 教师只有在指导关系已被接受后，才可查看团队成员资料
  let members = [];
  if (g.status === 'accepted') {
    members = db.prepare(`SELECT tm.role, tm.joined_at, u.name, u.email, p.student_no, p.college, p.major, p.class_name, p.verify_status
      FROM team_members tm JOIN users u ON u.id=tm.user_id LEFT JOIN user_profiles p ON p.user_id=u.id WHERE tm.team_id=? ORDER BY tm.role DESC, tm.id`).all(g.team_id);
  }
  const records = g.status === 'accepted' || isStudent || staff
    ? db.prepare('SELECT r.*, u.name author_name FROM guidance_records r JOIN users u ON u.id=r.author_user_id WHERE r.guidance_id=? ORDER BY r.id').all(g.id)
    : [];
  return {
    guidance: { ...g, team_name: team.name }, event: { id: event.id, title: event.title, signup_end: event.signup_end },
    teacher: { id: teacher.id, name: teacher.name, email: teacher.email }, requester: { id: requester.id, name: requester.name },
    members, records, permissions: { can_respond: isTeacher && g.status === 'pending', can_write: isTeacher && g.status === 'accepted', can_revoke: isStudent && team && team.captain_user_id === user.id && ['pending', 'accepted'].includes(g.status) }
  };
}

function getGuidanceByRecordFile(user, recordId) {
  const rec = db.prepare('SELECT * FROM guidance_records WHERE id=?').get(Number(recordId));
  if (!rec || !rec.stored_name) throw U.notFound('文件不存在');
  const g = basicGuidance(rec.guidance_id);
  const isTeacher = g.teacher_user_id === user.id && g.status === 'accepted';
  const isStudent = canViewAsStudent(user, g);
  const staff = user.roles.some(r => ['center_director', 'super_admin'].includes(r));
  if (!isTeacher && !isStudent && !staff) throw U.forbidden('无权下载该指导材料');
  return rec;
}

function respondGuidance(user, id, input, ip = '') {
  const g = basicGuidance(id);
  if (g.teacher_user_id !== user.id) throw U.forbidden('只有被邀请的指导教师可以处理该申请');
  const action = String(input.action || '');
  if (!['accept', 'reject'].includes(action)) throw U.bad('操作无效');
  if (g.status !== 'pending') throw U.conflict('该指导申请已处理');
  const note = U.str(input.note, 500, '回复说明');
  return tx(() => {
    db.prepare('UPDATE teacher_guidance SET status=?, response_note=?, responded_at=? WHERE id=?').run(action === 'accept' ? 'accepted' : 'rejected', note || null, now(), g.id);
    logTeam(g.team_id, user.id, action === 'accept' ? 'guidance_accepted' : 'guidance_rejected', `${user.name} ${action === 'accept' ? '接受' : '拒绝'}指导申请`);
    writeAudit({ actor: user, action: 'guidance_' + (action === 'accept' ? 'accepted' : 'rejected'), targetType: 'teacher_guidance', targetId: g.id, oldState: 'pending', newState: action === 'accept' ? 'accepted' : 'rejected', detail: note, ip });
    notifyUser(g.requested_by, { type: 'guidance_result', title: action === 'accept' ? '指导教师已接受申请' : '指导教师暂无法指导', content: `指导教师 ${user.name} ${action === 'accept' ? '已接受' : '暂时无法接受'}你的团队指导申请。${note ? '教师回复：' + note : ''}`, link: '/space#/teams', eventId: g.event_id });
    return { ok: true, status: action === 'accept' ? 'accepted' : 'rejected' };
  });
}

function addGuidanceRecord(user, id, input, fileMeta = null, ip = '') {
  const g = basicGuidance(id);
  if (g.teacher_user_id !== user.id) throw U.forbidden('只有该团队的指导教师可以添加指导记录');
  if (g.status !== 'accepted') throw U.forbidden('指导申请尚未被接受，不能写入指导记录');
  const type = String(input.type || 'comment');
  if (!['comment', 'progress', 'material', 'meeting'].includes(type)) throw U.bad('记录类型无效');
  const title = U.str(input.title, 80, '标题') || { comment: '指导意见', progress: '备赛进度更新', material: '指导材料', meeting: '会议记录' }[type];
  const content = U.str(input.content, 4000, '内容');
  let progress = null;
  if (type === 'progress') {
    progress = Number(input.progress);
    if (!Number.isInteger(progress) || progress < 0 || progress > 100) throw U.bad('备赛进度需为 0-100 的整数');
  }
  if (type === 'material' && !fileMeta) throw U.bad('请上传指导材料文件');
  if (!content && !fileMeta) throw U.bad('请填写指导内容');
  if (type !== 'progress') progress = null;
  const recId = tx(() => {
    const info = db.prepare('INSERT INTO guidance_records(guidance_id,author_user_id,type,title,content,progress,stored_name,original_name) VALUES (?,?,?,?,?,?,?,?)')
      .run(g.id, user.id, type, title, content || null, progress, fileMeta ? fileMeta.stored_name : null, fileMeta ? fileMeta.original_name : null);
    writeAudit({ actor: user, action: 'guidance_record_added', targetType: 'teacher_guidance', targetId: g.id, detail: JSON.stringify({ record_id: Number(info.lastInsertRowid), type, progress }), ip });
    return Number(info.lastInsertRowid);
  });
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(g.team_id);
  const members = db.prepare('SELECT user_id FROM team_members WHERE team_id=?').all(g.team_id);
  for (const m of members) {
    notifyUser(m.user_id, { type: 'guidance_record', title: `教师发布${title}`, content: `指导教师 ${user.name} 在团队「${team.name}」发布：${title}${type === 'progress' ? '（当前进度 ' + progress + '%）' : ''}。${(content || '').slice(0, 80)}`, link: '/space#/guidance/' + g.id, eventId: g.event_id });
  }
  return { ok: true, id: recId };
}

function revokeGuidance(user, id, ip = '') {
  const g = basicGuidance(id);
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(g.team_id);
  if (!team || team.captain_user_id !== user.id) throw U.forbidden('只有队长可以终止指导关系');
  if (!['pending', 'accepted'].includes(g.status)) throw U.conflict('该指导关系已结束');
  return tx(() => {
    db.prepare("UPDATE teacher_guidance SET status='revoked', responded_at=? WHERE id=?").run(now(), g.id);
    logTeam(team.id, user.id, 'guidance_revoked', '队长终止指导关系');
    writeAudit({ actor: user, action: 'guidance_revoked', targetType: 'teacher_guidance', targetId: g.id, oldState: g.status, newState: 'revoked', ip });
    notifyUser(g.teacher_user_id, { type: 'guidance_result', title: '指导关系已终止', content: `团队「${team.name}」已终止与你的指导关系，你不再可以查看该团队信息。`, link: '/space#/teacher', eventId: g.event_id });
    return { ok: true };
  });
}

module.exports = { listTeacherGuidance, getGuidanceDetail, getGuidanceByRecordFile, respondGuidance, addGuidanceRecord, revokeGuidance, canViewAsStudent };