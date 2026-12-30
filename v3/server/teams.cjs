// 团队管理：创建团队、邀请（站内/邮箱）、接受/拒绝/撤回、人数与重复参赛规则、队长权限、操作记录
const { db, tx, now } = require('./db.cjs');
const U = require('./util.cjs');
const mailer = require('./mailer.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const { getEventSettings } = require('./events.cjs');
const { v2 } = require('./db.cjs');

const LOCKED_STATUSES = ['pending_review', 'approved', 'completed'];

function logTeam(teamId, actorId, action, detail = '') {
  db.prepare('INSERT INTO team_logs(team_id,actor_user_id,action,detail) VALUES (?,?,?,?)').run(teamId, actorId || null, action, detail);
}
function requireEvent(eventId) {
  const e = v2.getEvent(Number(eventId));
  if (!e || e.publication !== 'published') throw U.notFound('赛事不存在或未发布');
  return e;
}
function teamSettings(eventId) {
  const e = requireEvent(eventId);
  return { event: e, settings: getEventSettings(e.id, e) };
}
function assertTeamEvent(settings) {
  if (settings.signup_mode === 'external') throw U.bad('该赛事仅支持官方渠道报名，未开放站内组队');
  if (!settings.team_allowed) throw U.bad('该赛事设置为个人参赛，不需要组建团队');
}
function getMembership(teamId, userId) {
  return db.prepare('SELECT * FROM team_members WHERE team_id=? AND user_id=?').get(teamId, userId);
}
function activeTeamOf(userId, eventId) {
  return db.prepare("SELECT t.* FROM teams t JOIN team_members tm ON tm.team_id=t.id WHERE tm.user_id=? AND t.event_id=? AND t.status='active'").get(userId, eventId);
}
function hasIndividualRegistration(userId, eventId) {
  return db.prepare("SELECT id,status FROM competition_registrations WHERE event_id=? AND user_id=? AND team_id IS NULL AND status<>'cancelled'").get(eventId, userId);
}
function teamRegistration(teamId) {
  return db.prepare(`SELECT * FROM competition_registrations WHERE team_id=? AND status IN ('pending_review','approved','completed') ORDER BY id DESC LIMIT 1`).get(teamId);
}
function memberCount(teamId) { return db.prepare('SELECT count(*) n FROM team_members WHERE team_id=?').get(teamId).n; }
function isCaptain(user, team) { return team.captain_user_id === user.id && getMembership(team.id, user.id)?.role === 'captain'; }

function createTeam(user, input, ip = '') {
  if (!user.permissions.includes('team.manage')) throw U.forbidden();
  const eventId = Number(input.event_id);
  const { event, settings } = teamSettings(eventId);
  assertTeamEvent(settings);
  const name = U.reqStr(input.name, 40, '团队名称');
  if (name.length < 2) throw U.bad('团队名称至少 2 个字符');
  if (activeTeamOf(user.id, event.id)) throw U.conflict('你已在该赛事的某个团队中，不能重复组建或加入多个团队');
  if (hasIndividualRegistration(user.id, event.id)) throw U.conflict('你已有该赛事的个人报名记录，不能重复以团队形式参赛');
  const id = tx(() => {
    if (db.prepare('SELECT id FROM teams WHERE event_id=? AND name=?').get(event.id, name)) throw U.conflict('该赛事下已存在同名团队');
    const teamProfile = db.prepare('SELECT college_id FROM user_profiles WHERE user_id=?').get(user.id);
    const info = db.prepare('INSERT INTO teams(event_id,name,captain_user_id,school_id,college_id) VALUES (?,?,?,?,?)').run(event.id, name, user.id, user.school_id || 1, teamProfile && teamProfile.college_id ? teamProfile.college_id : null);
    const teamId = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO team_members(team_id,user_id,role) VALUES (?,?,'captain')").run(teamId, user.id);
    logTeam(teamId, user.id, 'team_created', `创建团队「${name}」，赛事：${event.title}`);
    writeAudit({ actor: user, action: 'team_created', targetType: 'team', targetId: teamId, newState: 'active', detail: name, ip });
    return teamId;
  });
  return getTeamDetail(user, id);
}

function listMyTeams(user) {
  return db.prepare(`SELECT t.id, t.name, t.event_id, t.status, t.captain_user_id, t.created_at,
      e.title event_title, tm.role my_role,
      (SELECT count(*) FROM team_members m WHERE m.team_id=t.id) member_count,
      (SELECT status FROM competition_registrations r WHERE r.team_id=t.id AND r.status<>'cancelled' ORDER BY r.id DESC LIMIT 1) registration_status
    FROM teams t JOIN team_members tm ON tm.team_id=t.id JOIN events e ON e.id=t.event_id
    WHERE tm.user_id=? ORDER BY t.id DESC`).all(user.id);
}

function listMyInvitations(user) {
  return db.prepare(`SELECT ti.id, ti.team_id, ti.invitee_email, ti.status, ti.message, ti.created_at, t.name team_name, t.event_id, e.title event_title, u.name inviter_name
    FROM team_invitations ti JOIN teams t ON t.id=ti.team_id JOIN events e ON e.id=t.event_id JOIN users u ON u.id=ti.inviter_user_id
    WHERE ti.status='pending' AND (ti.invitee_user_id=? OR ti.invitee_email=?) ORDER BY ti.id DESC`).all(user.id, user.email);
}

function getTeamDetail(user, teamId) {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  const membership = getMembership(team.id, user.id);
  const guidanceRows = db.prepare("SELECT * FROM teacher_guidance WHERE team_id=? AND teacher_user_id=? AND status IN ('pending','accepted')").all(team.id, user.id);
  const staffViewer = user.roles.some(r => ['center_staff', 'center_director', 'super_admin'].includes(r));
  if (!membership && !guidanceRows.length && !staffViewer) throw U.forbidden('你不是该团队成员，无权查看团队信息');
  const event = v2.getEvent(team.event_id);
  const members = db.prepare(`SELECT tm.user_id, tm.role, tm.joined_at, u.name, u.email, p.student_no, p.college, p.major, p.class_name, p.verify_status
    FROM team_members tm JOIN users u ON u.id=tm.user_id LEFT JOIN user_profiles p ON p.user_id=u.id WHERE tm.team_id=? ORDER BY tm.role DESC, tm.id`).all(team.id);
  const isMember = Boolean(membership);
  const invitations = (membership && membership.role === 'captain') || staffViewer
    ? db.prepare(`SELECT ti.id, ti.invitee_email, ti.status, ti.message, ti.created_at, ti.responded_at, u.name inviter_name, iu.name invitee_name
        FROM team_invitations ti JOIN users u ON u.id=ti.inviter_user_id LEFT JOIN users iu ON iu.id=ti.invitee_user_id WHERE ti.team_id=? ORDER BY ti.id DESC`).all(team.id)
    : [];
  const logs = db.prepare(`SELECT l.*, u.name actor_name FROM team_logs l LEFT JOIN users u ON u.id=l.actor_user_id WHERE l.team_id=? ORDER BY l.id DESC LIMIT 100`).all(team.id)
    .filter(l => isMember || staffViewer);
  const guidance = db.prepare(`SELECT g.id, g.teacher_user_id, g.status, g.message, g.response_note, g.created_at, g.responded_at, u.name teacher_name, u.email teacher_email
      FROM teacher_guidance g JOIN users u ON u.id=g.teacher_user_id WHERE g.team_id=? ORDER BY g.id DESC`).all(team.id);
  const registration = db.prepare("SELECT id,status,mode,review_note,submitted_at FROM competition_registrations WHERE team_id=? AND status<>'cancelled' ORDER BY id DESC LIMIT 1").get(team.id) || null;
  const settings = getEventSettings(event.id, event);
  return {
    team, event: { id: event.id, title: event.title, signup_start: event.signup_start, signup_end: event.signup_end },
    settings: { team_allowed: settings.team_allowed, min_team_size: settings.min_team_size, max_team_size: settings.max_team_size, allow_teacher: settings.allow_teacher, signup_mode: settings.signup_mode },
    my_role: membership ? membership.role : null, is_member: isMember, members, invitations: isMember && membership.role === 'captain' ? invitations : [],
    logs: isMember || staffViewer ? logs : [], guidance, registration
  };
}

function inviteMember(user, teamId, input, ip = '') {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  if (!isCaptain(user, team)) throw U.forbidden('只有队长可以邀请成员');
  if (team.status !== 'active') throw U.bad('团队已解散或锁定');
  const { event, settings } = teamSettings(team.event_id);
  assertTeamEvent(settings);
  const email = U.checkEmail(input.email);
  const message = U.str(input.message, 200, '邀请留言');
  if (email === user.email.toLowerCase()) throw U.bad('不能邀请自己');
  if (memberCount(team.id) >= settings.max_team_size) throw U.conflict(`团队人数已达上限（${settings.max_team_size} 人）`);
  const existingUser = db.prepare('SELECT id,name,email FROM users WHERE email=?').get(email);
  if (existingUser && getMembership(team.id, existingUser.id)) throw U.conflict('该同学已是团队成员');
  if (existingUser) {
    const other = activeTeamOf(existingUser.id, team.event_id);
    if (other) throw U.conflict('该同学已加入本赛事的其他团队');
  }
  if (db.prepare("SELECT id FROM team_invitations WHERE team_id=? AND invitee_email=? AND status='pending'").get(team.id, email)) throw U.conflict('已向该邮箱发出待处理邀请，请勿重复邀请');
  const pendingCount = db.prepare("SELECT count(*) n FROM team_invitations WHERE team_id=? AND status='pending'").get(team.id).n;
  if (memberCount(team.id) + pendingCount >= settings.max_team_size) throw U.conflict('待处理邀请与现有成员合计已达团队人数上限，请先撤回部分邀请');

  const invId = tx(() => {
    const info = db.prepare('INSERT INTO team_invitations(team_id,inviter_user_id,invitee_email,invitee_user_id,message) VALUES (?,?,?,?,?)')
      .run(team.id, user.id, email, existingUser ? existingUser.id : null, message || null);
    logTeam(team.id, user.id, 'invitation_sent', `邀请 ${email} 加入团队`);
    writeAudit({ actor: user, action: 'team_invitation_sent', targetType: 'team_invitation', targetId: Number(info.lastInsertRowid), detail: `team=${team.id} email=${email}`, ip });
    return Number(info.lastInsertRowid);
  });
  if (existingUser) {
    notifyUser(existingUser.id, { type: 'team_invitation', title: '收到团队邀请', content: `「${team.name}」队长 ${user.name} 邀请你加入团队，参加「${event.title}」。${message ? '留言：' + message : ''}`, link: '/space#/teams', eventId: event.id });
  } else {
    const body = mailer.wrap('团队邀请', [
      `${user.name} 邀请你加入团队「${team.name}」，参加赛事「${event.title}」。${message ? '留言：' + message : ''}`,
      '请先使用本邮箱注册科创赛事中心账号，然后登录进入“我的团队”接受或拒绝邀请。',
      '注册/登录地址：' + mailer.appLink('/space#/teams')
    ]);
    // 未注册邮箱的邀请必须真实送达邮件，发送失败则回滚邀请并提示原因
    return mailer.sendMail({ to: email, subject: `【科创赛事中心】${team.name} 邀请你加入团队`, text: body.text, html: body.html })
      .then(() => ({ ok: true, id: invId, emailSent: true }))
      .catch(err => {
        db.prepare('DELETE FROM team_invitations WHERE id=?').run(invId);
        throw new U.HttpError(502, '邀请邮件发送失败：' + err.message);
      });
  }
  return { ok: true, id: invId, emailSent: existingUser ? undefined : true };
}

function respondInvitation(user, invitationId, action, ip = '') {
  if (!['accept', 'reject'].includes(action)) throw U.bad('操作无效');
  const inv = db.prepare('SELECT * FROM team_invitations WHERE id=?').get(Number(invitationId));
  if (!inv) throw U.notFound('邀请不存在');
  const mine = (inv.invitee_user_id && inv.invitee_user_id === user.id) || inv.invitee_email.toLowerCase() === user.email.toLowerCase();
  if (!mine) throw U.forbidden('该邀请不是发给你的');
  if (inv.status !== 'pending') throw U.conflict('该邀请已处理或已撤回');
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(inv.team_id);
  if (!team || team.status !== 'active') throw U.conflict('团队已解散或不可加入');
  const { event, settings } = teamSettings(team.event_id);
  return tx(() => {
    if (action === 'reject') {
      db.prepare("UPDATE team_invitations SET status='rejected', responded_at=? WHERE id=?").run(now(), inv.id);
      logTeam(team.id, user.id, 'invitation_rejected', `${user.name} 拒绝了邀请`);
      writeAudit({ actor: user, action: 'team_invitation_rejected', targetType: 'team_invitation', targetId: inv.id, oldState: 'pending', newState: 'rejected', detail: `team=${team.id}`, ip });
      notifyUser(team.captain_user_id, { type: 'team_event', title: '邀请被拒绝', content: `${user.name} 拒绝了加入团队「${team.name}」的邀请。`, link: '/space#/teams', eventId: team.event_id });
      return { ok: true, status: 'rejected' };
    }
    if (getMembership(team.id, user.id)) throw U.conflict('你已是该团队成员');
    if (memberCount(team.id) >= settings.max_team_size) throw U.conflict(`团队人数已达上限（${settings.max_team_size} 人）`);
    const other = activeTeamOf(user.id, team.event_id);
    if (other) throw U.conflict('你已加入本赛事的其他团队，不能重复参赛');
    if (hasIndividualRegistration(user.id, team.event_id)) throw U.conflict('你已有本赛事的个人报名记录，不能重复以团队形式参赛');
    db.prepare("INSERT INTO team_members(team_id,user_id,role) VALUES (?,?,'member')").run(team.id, user.id);
    db.prepare("UPDATE team_invitations SET status='accepted', invitee_user_id=?, responded_at=? WHERE id=?").run(user.id, now(), inv.id);
    db.prepare("UPDATE teams SET updated_at=datetime('now') WHERE id=?").run(team.id);
    logTeam(team.id, user.id, 'invitation_accepted', `${user.name} 接受邀请加入团队`);
    writeAudit({ actor: user, action: 'team_invitation_accepted', targetType: 'team_invitation', targetId: inv.id, oldState: 'pending', newState: 'accepted', detail: `team=${team.id}`, ip });
    notifyUser(team.captain_user_id, { type: 'team_event', title: '成员已加入团队', content: `${user.name} 已接受邀请，加入团队「${team.name}」，当前成员 ${memberCount(team.id)} 人。`, link: '/space#/teams', eventId: team.event_id });
    return { ok: true, status: 'accepted', team_id: team.id };
  });
}

function withdrawInvitation(user, invitationId, ip = '') {
  const inv = db.prepare('SELECT * FROM team_invitations WHERE id=?').get(Number(invitationId));
  if (!inv) throw U.notFound('邀请不存在');
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(inv.team_id);
  if (!isCaptain(user, team)) throw U.forbidden('只有队长可以撤回邀请');
  if (inv.status !== 'pending') throw U.conflict('只能撤回待处理的邀请');
  return tx(() => {
    db.prepare("UPDATE team_invitations SET status='withdrawn', responded_at=? WHERE id=?").run(now(), inv.id);
    logTeam(team.id, user.id, 'invitation_withdrawn', `撤回对 ${inv.invitee_email} 的邀请`);
    writeAudit({ actor: user, action: 'team_invitation_withdrawn', targetType: 'team_invitation', targetId: inv.id, oldState: 'pending', newState: 'withdrawn', ip });
    return { ok: true };
  });
}

function assertNotLockedByRegistration(teamId) {
  const reg = teamRegistration(teamId);
  if (reg) throw U.conflict(`团队已有${reg.status === 'pending_review' ? '待审核' : '已通过'}的报名记录，不能变更成员或解散团队`);
}

function removeMember(user, teamId, memberUserId, ip = '') {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  if (!isCaptain(user, team)) throw U.forbidden('只有队长可以移除成员');
  const targetId = Number(memberUserId);
  if (targetId === user.id) throw U.bad('队长不能移除自己，如需退出请先转让队长或解散团队');
  const tm = getMembership(team.id, targetId);
  if (!tm) throw U.notFound('该成员不在团队中');
  assertNotLockedByRegistration(team.id);
  return tx(() => {
    db.prepare('DELETE FROM team_members WHERE team_id=? AND user_id=?').run(team.id, targetId);
    logTeam(team.id, user.id, 'member_removed', `移除成员 ${targetId}`);
    writeAudit({ actor: user, action: 'team_member_removed', targetType: 'team', targetId: team.id, detail: `removed_user=${targetId}`, ip });
    notifyUser(targetId, { type: 'team_event', title: '已移出团队', content: `你已被队长移出团队「${team.name}」。`, link: '/space#/teams', eventId: team.event_id });
    return { ok: true };
  });
}

function leaveTeam(user, teamId, ip = '') {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  const tm = getMembership(team.id, user.id);
  if (!tm) throw U.forbidden('你不是该团队成员');
  if (tm.role === 'captain') throw U.bad('队长不能直接退出，请先转让队长或解散团队');
  assertNotLockedByRegistration(team.id);
  return tx(() => {
    db.prepare('DELETE FROM team_members WHERE team_id=? AND user_id=?').run(team.id, user.id);
    logTeam(team.id, user.id, 'member_left', `${user.name} 退出团队`);
    writeAudit({ actor: user, action: 'team_member_left', targetType: 'team', targetId: team.id, detail: `user=${user.id}`, ip });
    notifyUser(team.captain_user_id, { type: 'team_event', title: '成员退出团队', content: `${user.name} 已退出团队「${team.name}」。`, link: '/space#/teams', eventId: team.event_id });
    return { ok: true };
  });
}

function transferCaptain(user, teamId, newCaptainId, ip = '') {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  if (!isCaptain(user, team)) throw U.forbidden('只有队长可以转让队长');
  const target = getMembership(team.id, Number(newCaptainId));
  if (!target || target.user_id === user.id) throw U.bad('请选择团队中的其他成员接任队长');
  assertNotLockedByRegistration(team.id);
  return tx(() => {
    db.prepare("UPDATE team_members SET role='member' WHERE team_id=? AND user_id=?").run(team.id, user.id);
    db.prepare("UPDATE team_members SET role='captain' WHERE team_id=? AND user_id=?").run(team.id, target.user_id);
    db.prepare("UPDATE teams SET captain_user_id=?, updated_at=datetime('now') WHERE id=?").run(target.user_id, team.id);
    logTeam(team.id, user.id, 'captain_transferred', `队长转让给用户 ${target.user_id}`);
    writeAudit({ actor: user, action: 'team_captain_transferred', targetType: 'team', targetId: team.id, oldState: String(user.id), newState: String(target.user_id), ip });
    notifyUser(target.user_id, { type: 'team_event', title: '你已成为队长', content: `你已成为团队「${team.name}」的队长。`, link: '/space#/teams', eventId: team.event_id });
    return { ok: true };
  });
}

function disbandTeam(user, teamId, ip = '') {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  if (!isCaptain(user, team)) throw U.forbidden('只有队长可以解散团队');
  assertNotLockedByRegistration(team.id);
  return tx(() => {
    db.prepare("UPDATE teams SET status='disbanded', updated_at=datetime('now') WHERE id=?").run(team.id);
    db.prepare("UPDATE team_invitations SET status='withdrawn', responded_at=? WHERE team_id=? AND status='pending'").run(now(), team.id);
    const members = db.prepare('SELECT user_id FROM team_members WHERE team_id=?').all(team.id);
    db.prepare('DELETE FROM team_members WHERE team_id=?').run(team.id);
    for (const m of members) if (m.user_id !== user.id) notifyUser(m.user_id, { type: 'team_event', title: '团队已解散', content: `团队「${team.name}」已被队长解散。`, link: '/space#/teams', eventId: team.event_id });
    logTeam(team.id, user.id, 'team_disbanded', '队长解散团队');
    writeAudit({ actor: user, action: 'team_disbanded', targetType: 'team', targetId: team.id, oldState: 'active', newState: 'disbanded', ip });
    return { ok: true };
  });
}

// 指导关系申请/邀请：由队长向具有指导教师角色的账号发起
function requestGuidance(user, teamId, input, ip = '') {
  const team = db.prepare('SELECT * FROM teams WHERE id=?').get(Number(teamId));
  if (!team) throw U.notFound('团队不存在');
  if (!isCaptain(user, team)) throw U.forbidden('只有队长可以发起指导申请');
  if (team.status !== 'active') throw U.bad('团队已解散');
  const { event, settings } = teamSettings(team.event_id);
  if (!settings.allow_teacher) throw U.bad('该赛事未开放指导教师功能');
  const email = U.checkEmail(input.teacher_email);
  const teacher = db.prepare(`SELECT u.id,u.name,u.email FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id
      WHERE u.email=? AND u.status='active' AND r.code='teacher' AND ur.status='approved'`).get(email);
  if (!teacher) throw U.bad('未找到该邮箱对应的指导教师账号（需已注册并通过指导教师角色审核）');
  if (db.prepare('SELECT id FROM teacher_guidance WHERE team_id=? AND teacher_user_id=?').get(team.id, teacher.id)) throw U.conflict('已向该教师发送过指导申请');
  const message = U.str(input.message, 500, '申请说明');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO teacher_guidance(team_id,event_id,teacher_user_id,requested_by,message) VALUES (?,?,?,?,?)').run(team.id, team.event_id, teacher.id, user.id, message || null);
    logTeam(team.id, user.id, 'guidance_requested', `向教师 ${teacher.name} 发起指导申请`);
    writeAudit({ actor: user, action: 'guidance_requested', targetType: 'teacher_guidance', targetId: Number(info.lastInsertRowid), detail: `team=${team.id} teacher=${teacher.id}`, ip });
    return Number(info.lastInsertRowid);
  });
  notifyUser(teacher.id, { type: 'guidance_request', title: '收到团队指导申请', content: `团队「${team.name}」队长 ${user.name} 邀请你指导其参加「${event.title}」。${message ? '申请说明：' + message : ''}`, link: '/space#/teacher', eventId: event.id });
  return { ok: true, id };
}

// 教师视角能看到的学生信息仅限已接受指导的团队（申请阶段只看团队与申请人姓名，不含联系方式）
function parseIds(ids) { return [...new Set(String(ids || '').split(',').map(x => Number(x)).filter(x => Number.isInteger(x) && x > 0))]; }

module.exports = {
  LOCKED_STATUSES, logTeam, createTeam, listMyTeams, listMyInvitations, getTeamDetail, inviteMember,
  respondInvitation, withdrawInvitation, removeMember, leaveTeam, transferCaptain, disbandTeam,
  requestGuidance, getMembership, activeTeamOf, hasIndividualRegistration, teamRegistration, memberCount, isCaptain
};