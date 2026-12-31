// V3.0 HTTP 服务：原生 Node HTTP，无框架。统一 JSON API + 静态页面 + 权限/CSRF/上传校验。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const { db, tx, now, v2 } = require('./db.cjs');
const C = require('./constants.cjs');
const U = require('./util.cjs');
const mailer = require('./mailer.cjs');
const auth = require('./auth.cjs');
const EV = require('./events.cjs');
const TE = require('./teams.cjs');
const GD = require('./guidance.cjs');
const RG = require('./registrations.cjs');
const AW = require('./awards.cjs');
const AD = require('./admin.cjs');
const NT = require('./notify.cjs');
const ST = require('./storage.cjs');
const { writeAudit, listAudit } = require('./audit.cjs');
const ORG = require('./org.cjs');
const OPS = require('./ops.cjs');
const SUB = require('./submissions.cjs');
const AN = require('./announcements.cjs');
const AW5 = require('./awards5.cjs');
const CK = require('./cockpit.cjs');
const ANA = require('./analytics.cjs');
const SET = require('./settings.cjs');
// ===== V7.0 多高校租户 / 平台运营 / 学校独立空间 =====
const TEN = require('./tenant.cjs');
const PLAT = require('./platform.cjs');
const SCH = require('./school.cjs');
const AI = require('./ai.cjs');
const { EMBLEM_WEBP } = require('./emblem-data.cjs');

const ROOT = path.resolve(__dirname, '..');
const REPO = path.resolve(ROOT, '..');
const PUBLIC = path.join(ROOT, 'public');
const MAX_JSON = 1024 * 1024;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function siteInfo() {
  const fallbackContact = '咨询电话：13536836192；如有疑问加微信联系：13536836192';
  try {
    const data = JSON.parse(fs.readFileSync(path.join(REPO, 'events.json'), 'utf8'));
    const site = data.site || {};
    if (!site.contact) site.contact = fallbackContact;
    return { site, notices: Array.isArray(data.notices) ? data.notices : [] };
  } catch { return { site: { contact: fallbackContact }, notices: [] }; }
}

/* ---------------- 请求上下文 ---------------- */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new U.HttpError(413, '请求内容过大')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function parseBody(req, maxBytes) {
  if (req.method === 'GET' || req.method === 'HEAD') return {};
  const ct = String(req.headers['content-type'] || '');
  if (ct.startsWith('application/json')) {
    const buf = await readBody(req, Math.min(maxBytes || MAX_JSON, MAX_JSON));
    if (!buf.length) return {};
    try { const v = JSON.parse(buf.toString('utf8')); return v && typeof v === 'object' ? v : {}; } catch { throw U.bad('请求内容不是有效的 JSON'); }
  }
  return null; // 其他类型由路由自行读取原始内容
}
function rawBody(req, limit) { return readBody(req, limit); }

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
function baseHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  };
}

/* ---------------- 路由表 ---------------- */
const routes = [];
function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, m => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler, ...opts });
}
const P = (perm) => ({ auth: true, perm });
const A = { auth: true };

/* ===== 认证 ===== */
route('POST', '/api/auth/send-code', async (ctx) => auth.sendCode({ email: ctx.body.email, purpose: ctx.body.purpose, ip: ctx.ip, user: ctx.user }));
route('GET', '/api/auth/send-code', async () => { throw new U.HttpError(405, '请使用 POST'); });
route('POST', '/api/auth/register', async (ctx) => {
  const r = await auth.register({ ...ctx.body, ip: ctx.ip, ua: ctx.ua });
  ctx.setCookie(auth.cookieHeader(r.session.token, r.session.maxAge));
  return { user: r.user, csrfToken: r.session.csrf, pendingInvitations: r.pendingInvitations };
});
route('POST', '/api/auth/login', async (ctx) => {
  const r = await auth.loginPassword({ ...ctx.body, ip: ctx.ip, ua: ctx.ua });
  ctx.setCookie(auth.cookieHeader(r.session.token, r.session.maxAge));
  return { user: r.user, csrfToken: r.session.csrf, abnormal: r.abnormal };
});
route('POST', '/api/auth/login-code', async (ctx) => {
  const r = await auth.loginCode({ ...ctx.body, ip: ctx.ip, ua: ctx.ua });
  ctx.setCookie(auth.cookieHeader(r.session.token, r.session.maxAge));
  return { user: r.user, csrfToken: r.session.csrf, abnormal: r.abnormal };
});
route('POST', '/api/auth/logout', async (ctx) => { if (ctx.session) auth.destroySession(ctx.session.token); ctx.setCookie(auth.clearCookieHeader()); return { ok: true }; });
route('POST', '/api/auth/reset-password', async (ctx) => auth.resetPassword({ ...ctx.body, ip: ctx.ip }));
route('POST', '/api/auth/change-password', async (ctx) => auth.changePassword(ctx.user, { ...ctx.body, ip: ctx.ip, tokenHash: ctx.session.tokenHash }), A);
route('POST', '/api/auth/change-email', async (ctx) => auth.changeEmail(ctx.user, { ...ctx.body, ip: ctx.ip }), A);

/* ===== 公开信息 ===== */
route('GET', '/api/meta', async () => ({ categories: v2.categories, levels: ['国家级', '国际', '省级', '校级', '院级', '其他'], scopes: v2.scopes, version: '8.0.0', ...siteInfo() }));
route('GET', '/api/events', async (ctx) => EV.listPublicEvents(ctx.query, ctx.user, ctx.tenantSchoolId), { optionalAuth: true });
route('GET', '/api/events/:id', async (ctx) => EV.getPublicEvent(ctx.params.id, ctx.user, ctx.tenantSchoolId), { optionalAuth: true });

/* ===== 当前用户 ===== */
route('GET', '/api/me', async (ctx) => {
  if (!ctx.user) return { user: null };
  const unread = db.prepare('SELECT count(*) n FROM notifications WHERE user_id=? AND read_at IS NULL').get(ctx.user.id).n;
  return { user: ctx.user, csrfToken: ctx.session.csrf_token, unread, rolesDetail: AD.listMyRoles(ctx.user) };
}, { optionalAuth: true });
route('PATCH', '/api/me/profile', async (ctx) => AD.updateProfile(ctx.user, ctx.body, ctx.ip), P('profile.edit'));
route('GET', '/api/me/roles', async (ctx) => ({ roles: AD.listMyRoles(ctx.user), catalog: AD.listRoleCatalog(), applyable: AD.APPLYABLE_ROLES }), A);
route('POST', '/api/me/roles/apply', async (ctx) => AD.applyRole(ctx.user, ctx.body, ctx.ip), P('role.apply'));
route('GET', '/api/me/favorites', async (ctx) => AD.listFavorites(ctx.user), A);
route('POST', '/api/events/:id/favorite', async (ctx) => AD.addFavorite(ctx.user, ctx.params.id, ctx.ip), P('favorite.manage'));
route('DELETE', '/api/events/:id/favorite', async (ctx) => AD.removeFavorite(ctx.user, ctx.params.id, ctx.ip), P('favorite.manage'));
route('GET', '/api/me/registrations', async (ctx) => RG.listMyRegistrations(ctx.user), A);
route('GET', '/api/me/invitations', async (ctx) => TE.listMyInvitations(ctx.user), A);
route('GET', '/api/me/teams', async (ctx) => TE.listMyTeams(ctx.user), A);
route('GET', '/api/me/awards', async (ctx) => AW.listMyAwards(ctx.user), A);
route('POST', '/api/me/awards', async (ctx) => AW.submitAward(ctx.user, ctx.body, ctx.ip), P('award.submit'));
route('DELETE', '/api/me/awards/:id', async (ctx) => AW.deleteAward(ctx.user, ctx.params.id, ctx.ip), P('award.submit'));
route('GET', '/api/me/awards/:id/certificate', async (ctx) => {
  const c = AW.getCertificate(ctx.user, ctx.params.id);
  ctx.file = { stored: c.stored_name, name: c.name, mime: ST.MIME[path.extname(c.stored_name).toLowerCase()] || 'application/octet-stream' };
  return null;
}, A);
route('POST', '/api/me/awards/:id/certificate', async (ctx) => {
  const buf = await rawBody(ctx.req, ST.MAX_SIZE + 1024);
  return AW.uploadCertificate(ctx.user, ctx.params.id, { name: ctx.query.get('name') || '', buffer: buf }, ctx.ip);
}, A);
route('GET', '/api/me/notifications', async (ctx) => ({ rows: NT.listNotifications(ctx.user.id, { unreadOnly: ctx.query.get('unread') === '1' }), settings: NT.getSettings(ctx.user.id) }), P('notification.view'));
route('POST', '/api/me/notifications/:id/read', async (ctx) => { db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE id=? AND user_id=? AND read_at IS NULL").run(Number(ctx.params.id), ctx.user.id); return { ok: true }; }, P('notification.view'));
route('POST', '/api/me/notifications/read-all', async (ctx) => { db.prepare("UPDATE notifications SET read_at=datetime('now') WHERE user_id=? AND read_at IS NULL").run(ctx.user.id); return { ok: true }; }, P('notification.view'));
route('GET', '/api/me/notification-settings', async (ctx) => NT.getSettings(ctx.user.id), P('notification.view'));
route('PUT', '/api/me/notification-settings', async (ctx) => NT.updateSettings(ctx.user.id, ctx.body), P('notification.settings'));

/* ===== 报名 ===== */
route('POST', '/api/registrations', async (ctx) => RG.createRegistration(ctx.user, ctx.body, ctx.ip), P('registration.apply'));
route('GET', '/api/registrations/:id', async (ctx) => RG.getRegistrationDetail(ctx.user, ctx.params.id), A);
route('PATCH', '/api/registrations/:id', async (ctx) => RG.updateRegistration(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('registration.apply'));
route('POST', '/api/registrations/:id/submit', async (ctx) => RG.submitRegistration(ctx.user, ctx.params.id, ctx.ip), P('registration.apply'));
route('POST', '/api/registrations/:id/confirm-external', async (ctx) => RG.confirmExternal(ctx.user, ctx.params.id, ctx.ip), P('registration.apply'));
route('POST', '/api/registrations/:id/cancel', async (ctx) => RG.cancelRegistration(ctx.user, ctx.params.id, ctx.ip), P('registration.apply'));
route('POST', '/api/registrations/:id/attachments', async (ctx) => {
  const buf = await rawBody(ctx.req, ST.MAX_SIZE + 1024);
  return RG.addAttachment(ctx.user, ctx.params.id, { name: ctx.query.get('name') || '', buffer: buf }, ctx.ip);
}, P('registration.apply'));
route('DELETE', '/api/attachments/:id', async (ctx) => RG.deleteAttachment(ctx.user, ctx.params.id, ctx.ip), P('registration.apply'));
route('GET', '/api/attachments/:id', async (ctx) => {
  const a = RG.getAttachment(ctx.user, ctx.params.id);
  ctx.file = { stored: a.stored_name, name: a.name, mime: a.mime };
  return null;
}, A);

/* ===== 团队 ===== */
route('POST', '/api/teams', async (ctx) => TE.createTeam(ctx.user, ctx.body, ctx.ip), P('team.manage'));
route('GET', '/api/teams/:id', async (ctx) => TE.getTeamDetail(ctx.user, ctx.params.id), A);
route('POST', '/api/teams/:id/invite', async (ctx) => TE.inviteMember(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('team.manage'));
route('POST', '/api/invitations/:id/accept', async (ctx) => TE.respondInvitation(ctx.user, ctx.params.id, 'accept', ctx.ip), A);
route('POST', '/api/invitations/:id/reject', async (ctx) => TE.respondInvitation(ctx.user, ctx.params.id, 'reject', ctx.ip), A);
route('POST', '/api/invitations/:id/withdraw', async (ctx) => TE.withdrawInvitation(ctx.user, ctx.params.id, ctx.ip), P('team.manage'));
route('POST', '/api/teams/:id/members/:userId/remove', async (ctx) => TE.removeMember(ctx.user, ctx.params.id, ctx.params.userId, ctx.ip), P('team.manage'));
route('POST', '/api/teams/:id/leave', async (ctx) => TE.leaveTeam(ctx.user, ctx.params.id, ctx.ip), A);
route('POST', '/api/teams/:id/transfer', async (ctx) => TE.transferCaptain(ctx.user, ctx.params.id, ctx.body.user_id, ctx.ip), P('team.manage'));
route('POST', '/api/teams/:id/disband', async (ctx) => TE.disbandTeam(ctx.user, ctx.params.id, ctx.ip), P('team.manage'));
route('POST', '/api/teams/:id/guidance', async (ctx) => TE.requestGuidance(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('guidance.request'));

/* ===== 教师指导 ===== */
route('GET', '/api/teacher/guidance', async (ctx) => ({ rows: GD.listTeacherGuidance(ctx.user) }), P('guidance.give'));
route('GET', '/api/guidance/:id', async (ctx) => GD.getGuidanceDetail(ctx.user, ctx.params.id), A);
route('POST', '/api/guidance/:id/respond', async (ctx) => GD.respondGuidance(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('guidance.give'));
route('POST', '/api/guidance/:id/records', async (ctx) => GD.addGuidanceRecord(ctx.user, ctx.params.id, ctx.body, null, ctx.ip), P('guidance.give'));
route('POST', '/api/guidance/:id/records/upload', async (ctx) => {
  const buf = await rawBody(ctx.req, ST.MAX_SIZE + 1024);
  const meta = ST.saveFile(buf, ctx.query.get('name') || '', 'guidance');
  const q = ctx.query;
  try {
    return GD.addGuidanceRecord(ctx.user, ctx.params.id, { type: q.get('type') || 'material', title: q.get('title') || '', content: q.get('content') || '' }, { stored_name: meta.stored_name, original_name: meta.original_name }, ctx.ip);
  } catch (e) { ST.removeFile(meta.stored_name); throw e; }
}, P('guidance.give'));
route('POST', '/api/guidance/:id/revoke', async (ctx) => GD.revokeGuidance(ctx.user, ctx.params.id, ctx.ip), P('guidance.request'));
route('GET', '/api/guidance-files/:recordId', async (ctx) => {
  const rec = GD.getGuidanceByRecordFile(ctx.user, ctx.params.recordId);
  ctx.file = { stored: rec.stored_name, name: rec.original_name || '指导材料', mime: ST.MIME[path.extname(rec.stored_name).toLowerCase()] || 'application/octet-stream' };
  return null;
}, A);

/* ===== 审核管理 ===== */
route('GET', '/api/review/overview', async (ctx) => AD.overview(ctx.user), P('dashboard.view'));
route('GET', '/api/review/registrations', async (ctx) => RG.listReviewRegistrations(ctx.user, ctx.query), P('registration.review'));
route('GET', '/api/review/registrations/export', async (ctx) => {
  const csv = RG.exportRegistrationsCsv(ctx.user, ctx.query, ctx.ip);
  return { __raw: csv, contentType: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent('报名数据导出.csv') } };
}, P('registration.export'));
route('GET', '/api/review/registrations/:id', async (ctx) => RG.getRegistrationDetail(ctx.user, ctx.params.id), P('registration.review'));
route('POST', '/api/review/registrations/:id', async (ctx) => RG.reviewAction(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('registration.review'));
route('GET', '/api/review/awards', async (ctx) => AW.listReviewAwards(ctx.user, ctx.query), P('award.verify'));
route('POST', '/api/review/awards/create', async (ctx) => AW.adminCreateAward(ctx.user, ctx.body, ctx.ip), P('award.verify'));
route('POST', '/api/review/awards/:id', async (ctx) => AW.reviewAward(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('award.verify'));
route('GET', '/api/review/awards/:id/certificate', async (ctx) => {
  const c = AW.getCertificate(ctx.user, ctx.params.id);
  ctx.file = { stored: c.stored_name, name: c.name, mime: ST.MIME[path.extname(c.stored_name).toLowerCase()] || 'application/octet-stream' };
  return null;
}, P('award.verify'));

/* ===== 管理与配置 ===== */
route('GET', '/api/admin/events', async () => {
  const rows = db.prepare(`SELECT e.id, e.code, e.title, e.publication, e.verification, e.verified_at, coalesce(e.content_section,'current') content_section, e.registration_url, e.notice_url, c.name category, s.name source_name, s.url source_url, s.type source_type
    FROM events e JOIN categories c ON c.id=e.category_id JOIN sources s ON s.id=e.source_id ORDER BY e.id DESC`).all();
  return rows.map(e => {
    const full = v2.getEvent(e.id);
    const st = EV.getEventSettings(e.id, full);
    return { ...e, signup_start: full.signup_start, signup_end: full.signup_end, preliminary: full.preliminary || '', semifinal: full.semifinal || '', final: full.final || '', status: EV.eventStatus(full), settings: { ...st, fields: EV.parseFields(st) } };
  });
}, P('event.config'));
route('GET', '/api/admin/events/:id/settings', async (ctx) => { const view = EV.eventAdminView(ctx.params.id); return { event: view, settings: view.settings, source_types: v2.sourceTypes, sections: EV.CONTENT_SECTIONS, schedule_labels: EV.SCHEDULE_LABELS }; }, P('event.config'));
route('PUT', '/api/admin/events/:id/settings', async (ctx) => { const st = EV.updateSettings(ctx.params.id, ctx.body, ctx.user, ctx.ip); return { ok: true, settings: { ...st, fields: EV.parseFields(st) } }; }, P('event.config'));
route('PUT', '/api/admin/events/:id/content', async (ctx) => EV.updateEventContent(ctx.params.id, ctx.body, ctx.user, ctx.ip), P('event.manage'));
route('POST', '/api/admin/events/:id/verify', async (ctx) => EV.verifyEvent(ctx.params.id, ctx.body, ctx.user, ctx.ip), P('event.manage'));
route('POST', '/api/admin/events/:id/schedule', async (ctx) => EV.updateSchedule(ctx.params.id, ctx.body, ctx.user, ctx.ip), P('event.config'));
route('POST', '/api/admin/remind', async (ctx) => RG.sendDeadlineReminders(Number(ctx.body.days ?? process.env.REMIND_DAYS ?? 3)), P('event.config'));
route('GET', '/api/admin/role-requests', async (ctx) => AD.listRoleRequests(ctx.user, ctx.query), P('role.review'));
route('POST', '/api/admin/role-requests/:id', async (ctx) => AD.reviewRoleRequest(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('role.review'));
route('GET', '/api/admin/users', async (ctx) => ({ rows: AD.listUsers(ctx.user, ctx.query) }), P('user.manage'));
route('POST', '/api/admin/users/:id/status', async (ctx) => AD.setUserStatus(ctx.user, ctx.params.id, ctx.body.status, ctx.ip), P('user.manage'));
route('POST', '/api/admin/users/:id/unlock', async (ctx) => AD.unlockUser(ctx.user, ctx.params.id, ctx.ip), P('user.manage'));
route('POST', '/api/admin/users/:id/verify-profile', async (ctx) => AD.verifyProfile(ctx.user, ctx.params.id, ctx.body.note, ctx.ip), P('user.manage'));
route('GET', '/api/admin/audit', async (ctx) => {
  const dateParam = (v) => {
    if (v === undefined || v === null || v === '') return undefined;
    const s = String(v);
    const dt = new Date(s + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== s) throw U.bad('日期格式不正确，应为 YYYY-MM-DD');
    return s;
  };
  return listAudit({
  action: ctx.query.get('action') || undefined, targetType: ctx.query.get('target_type') || ctx.query.get('targetType') || undefined, targetId: ctx.query.get('target_id') || ctx.query.get('targetId') || undefined,
  actorId: ctx.query.get('actor_id') || ctx.query.get('actorId') || undefined, module: ctx.query.get('module') || undefined, result: ctx.query.get('result') || undefined,
  actorCollege: ctx.query.get('actor_college') || ctx.query.get('actorCollege') || undefined, keyword: ctx.query.get('q') || ctx.query.get('keyword') || undefined,
  from: dateParam(ctx.query.get('from')), to: dateParam(ctx.query.get('to')), limit: ctx.query.get('limit') || 100, offset: ctx.query.get('offset') || 0,
  schoolId: ctx.user.school_id || 1
});
}, P('audit.view'));

/* ===== V5.0 学校组织架构与分级权限 ===== */
route('GET', '/api/org/college-options', async (ctx) => ({ rows: ORG.collegeOptions(ctx.user) }), A);
route('GET', '/api/org/colleges', async (ctx) => ORG.listColleges(ctx.user, ctx.query), P('org.view'));
route('POST', '/api/org/colleges', async (ctx) => ORG.createCollege(ctx.user, ctx.body, ctx.ip), P('org.manage'));
route('PUT', '/api/org/colleges/:id', async (ctx) => ORG.updateCollege(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('POST', '/api/org/colleges/:id/status', async (ctx) => ORG.setCollegeStatus(ctx.user, Number(ctx.params.id), ctx.body.status, ctx.ip), P('org.manage'));
route('GET', '/api/org/colleges/:id/majors', async (ctx) => ({ rows: ORG.listMajors(ctx.user, Number(ctx.params.id)) }), A);
route('POST', '/api/org/majors', async (ctx) => ORG.createMajor(ctx.user, ctx.body, ctx.ip), P('org.manage'));
route('PUT', '/api/org/majors/:id', async (ctx) => ORG.updateMajor(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), P('org.manage'));
route('GET', '/api/org/colleges/:id/classes', async (ctx) => ({ rows: ORG.listClasses(ctx.user, Number(ctx.params.id)) }), A);
route('POST', '/api/org/classes', async (ctx) => ORG.createClass(ctx.user, ctx.body, ctx.ip), P('org.manage'));
route('POST', '/api/org/classes/:id/status', async (ctx) => ORG.setClassStatus(ctx.user, Number(ctx.params.id), ctx.body.status, ctx.ip), P('org.manage'));
route('GET', '/api/org/colleges/:id/members', async (ctx) => ORG.listCollegeMembers(ctx.user, Number(ctx.params.id)), A);
route('POST', '/api/org/colleges/:id/members', async (ctx) => ORG.assignCollegeMember(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('DELETE', '/api/org/members/:id', async (ctx) => ORG.revokeCollegeMember(ctx.user, Number(ctx.params.id), ctx.ip), A);
route('GET', '/api/org/colleges/:id/students', async (ctx) => ORG.listCollegeStudents(ctx.user, Number(ctx.params.id), ctx.query), A);
route('POST', '/api/org/colleges/:id/students', async (ctx) => ORG.assignStudentCollege(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('GET', '/api/org/role-matrix', async (ctx) => ORG.roleMatrix(ctx.user), P('org.view'));
route('POST', '/api/org/permission-policies', async (ctx) => ORG.setPermissionPolicy(ctx.user, ctx.body, ctx.ip), P('settings.manage'));
route('GET', '/api/org/schools', async (ctx) => ({ rows: ORG.listSchools(ctx.user) }), A);
route('POST', '/api/org/schools', async (ctx) => ORG.createSchool(ctx.user, ctx.body, ctx.ip), A);
route('PUT', '/api/org/schools/:id', async (ctx) => ORG.updateSchool(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('POST', '/api/org/schools/:id/status', async (ctx) => ORG.setSchoolStatus(ctx.user, Number(ctx.params.id), ctx.body.status, ctx.ip), A);
route('POST', '/api/org/users', async (ctx) => ORG.createUserAccount(ctx.user, ctx.body, ctx.ip), P('user.manage'));

/* ===== V5.0 学院工作台与赛事提交 ===== */
route('GET', '/api/college/workspace', async (ctx) => CK.collegeWorkspace(ctx.user, ctx.query), A);
route('GET', '/api/college/submissions', async (ctx) => SUB.listSubmissions(ctx.user, ctx.query), A);
route('POST', '/api/college/submissions', async (ctx) => SUB.createSubmission(ctx.user, ctx.body, ctx.ip), P('college.event.manage'));
route('GET', '/api/college/submissions/:id', async (ctx) => SUB.getSubmission(ctx.user, ctx.params.id), A);
route('PUT', '/api/college/submissions/:id', async (ctx) => SUB.updateSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), A);
route('DELETE', '/api/college/submissions/:id', async (ctx) => SUB.deleteDraft(ctx.user, ctx.params.id, ctx.ip), A);
route('POST', '/api/college/submissions/:id/attachment', async (ctx) => {
  const buf = await rawBody(ctx.req, ST.MAX_SIZE + 1024);
  return SUB.uploadAttachment(ctx.user, ctx.params.id, { name: ctx.query.get('name') || '', buffer: buf }, ctx.ip);
}, A);
route('GET', '/api/college/submissions/:id/attachment', async (ctx) => {
  const f = SUB.submissionFile(ctx.user, ctx.params.id);
  ctx.file = { stored: f.stored, name: f.name, mime: f.mime };
  return null;
}, A);
route('POST', '/api/college/submissions/:id/submit', async (ctx) => SUB.submitSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), A);
route('GET', '/api/college/awards', async (ctx) => AW5.listCollegeAwards(ctx.user, ctx.query), A);
route('POST', '/api/college/awards/:id/review', async (ctx) => AW5.collegeReviewAward(ctx.user, ctx.params.id, ctx.body, ctx.ip), A);
route('GET', '/api/college/awards/:id/records', async (ctx) => ({ rows: AW5.awardReviewRecords(ctx.user, ctx.params.id) }), A);

/* ===== V5.0 赛事中心：学院赛事审核 / 发布 / 运营 / 驾驶舱 ===== */
route('GET', '/api/admin/submissions', async (ctx) => SUB.listSubmissions(ctx.user, ctx.query), P('event.review'));
route('GET', '/api/admin/submissions/:id', async (ctx) => SUB.getSubmission(ctx.user, ctx.params.id), A);
route('POST', '/api/admin/submissions/:id/start-review', async (ctx) => SUB.startReview(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('event.review'));
route('POST', '/api/admin/submissions/:id/approve', async (ctx) => SUB.approveSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('event.review'));
route('POST', '/api/admin/submissions/:id/return', async (ctx) => SUB.returnSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('event.review'));
route('POST', '/api/admin/submissions/:id/publish', async (ctx) => SUB.publishSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('event.publish'));
route('POST', '/api/admin/submissions/:id/withdraw', async (ctx) => SUB.withdrawSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('event.publish'));
route('POST', '/api/admin/submissions/:id/archive', async (ctx) => SUB.archiveSubmission(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('event.publish'));
route('GET', '/api/admin/ops/events', async (ctx) => OPS.listOpsEvents(ctx.user, ctx.query), A);
route('GET', '/api/admin/ops/intelligence', async (ctx) => OPS.listOpsIntelligence(ctx.user, ctx.query), P('event.ops'));
route('POST', '/api/admin/ops/alerts/ack', async (ctx) => OPS.ackOpsAlert(ctx.user, ctx.body, ctx.ip), P('event.ops'));
route('POST', '/api/admin/ops/events/batch', async (ctx) => OPS.batchUpdateOps(ctx.user, ctx.body, ctx.ip), P('event.ops'));
route('PUT', '/api/admin/ops/events/:id', async (ctx) => OPS.updateEventOps(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), P('event.ops'));
route('POST', '/api/admin/ops/events/:id/publication', async (ctx) => OPS.setEventPublication(ctx.user, Number(ctx.params.id), ctx.body.action, ctx.body, ctx.ip), P('event.publish'));
route('GET', '/api/cockpit', async (ctx) => CK.cockpit(ctx.user, ctx.query), P('center.cockpit'));
route('GET', '/api/admin/awards', async (ctx) => AW5.listSchoolAwards(ctx.user, ctx.query), P('award.school.review'));
route('POST', '/api/admin/awards/:id/school-review', async (ctx) => AW5.schoolReviewAward(ctx.user, ctx.params.id, ctx.body, ctx.ip), P('award.school.review'));

/* ===== V5.0 公告与内容管理中心 ===== */
route('GET', '/api/announcements', async (ctx) => AN.listPublic(ctx.user, ctx.query), { optionalAuth: true });
route('GET', '/api/announcements/:id', async (ctx) => AN.getPublic(ctx.user, ctx.params.id), { optionalAuth: true });
route('POST', '/api/announcements/:id/read', async (ctx) => AN.markRead(ctx.user, ctx.params.id), P('announcement.view'));
route('GET', '/api/announcements/:id/attachment', async (ctx) => {
  const f = AN.attachmentFile(ctx.user, ctx.params.id);
  ctx.file = { stored: f.stored, name: f.name, mime: f.mime };
  return null;
}, { optionalAuth: true });
route('GET', '/api/admin/announcements', async (ctx) => AN.listAdmin(ctx.user, ctx.query), A);
route('POST', '/api/admin/announcements', async (ctx) => AN.create(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/admin/announcements/:id', async (ctx) => AN.getAdmin(ctx.user, ctx.params.id), A);
route('PUT', '/api/admin/announcements/:id', async (ctx) => AN.update(ctx.user, ctx.params.id, ctx.body, ctx.ip), A);
route('POST', '/api/admin/announcements/:id/publish', async (ctx) => AN.publish(ctx.user, ctx.params.id, ctx.body, ctx.ip), A);
route('POST', '/api/admin/announcements/:id/withdraw', async (ctx) => AN.withdraw(ctx.user, ctx.params.id, ctx.ip), A);
route('POST', '/api/admin/announcements/:id/pin', async (ctx) => AN.setPin(ctx.user, ctx.params.id, ctx.body.pinned, ctx.ip), A);
route('DELETE', '/api/admin/announcements/:id', async (ctx) => AN.remove(ctx.user, ctx.params.id, ctx.ip), A);
route('POST', '/api/admin/announcements/:id/attachment', async (ctx) => {
  const buf = await rawBody(ctx.req, ST.MAX_SIZE + 1024);
  return AN.uploadAttachment(ctx.user, ctx.params.id, { name: ctx.query.get('name') || '', buffer: buf }, ctx.ip);
}, A);

/* ===== V5.0 数据中心 / 统计报表 / 系统设置 / 备份 ===== */
route('GET', '/api/stats/dashboard', async (ctx) => ANA.dashboard(ctx.user, ctx.query), A);
route('GET', '/api/stats/colleges', async (ctx) => ({ rows: ANA.byCollege(ctx.user, ctx.query) }), A);
route('GET', '/api/stats/export', async (ctx) => {
  const r = ANA.exportCsv(ctx.user, ctx.query, ctx.query.get('type') || 'summary');
  return { __raw: r.csv, contentType: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(r.filename) } };
}, A);
route('GET', '/api/stats/snapshots', async (ctx) => ({ rows: ANA.listSnapshots(ctx.user) }), A);
route('POST', '/api/stats/snapshots', async (ctx) => ANA.snapshot(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/settings', async (ctx) => SET.getSettings(ctx.user), A);
route('PUT', '/api/settings', async (ctx) => SET.updateSettings(ctx.user, ctx.body, ctx.ip), P('settings.manage'));
route('POST', '/api/settings/backup', async (ctx) => SET.backupNow(ctx.user, ctx.ip), P('settings.manage'));
route('GET', '/api/settings/backups/:name', async (ctx) => {
  const f = SET.backupFile(ctx.user, ctx.params.name);
  return { __raw: fs.readFileSync(f.path), contentType: 'application/octet-stream', headers: { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(f.name) } };
}, P('settings.manage'));

/* ===== V7.0 平台超级管理员后台：/api/platform/* ===== */
route('GET', '/api/platform/overview', async (ctx) => PLAT.overview(ctx.user), A);
route('GET', '/api/platform/stats', async (ctx) => PLAT.stats(ctx.user, ctx.query), A);
route('GET', '/api/platform/settings', async (ctx) => PLAT.settingsGet(ctx.user), A);
route('PUT', '/api/platform/settings', async (ctx) => PLAT.settingsUpdate(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/platform/audit-logs', async (ctx) => PLAT.platformAuditLogs(ctx.user, ctx.query), A);
route('GET', '/api/platform/schools', async (ctx) => PLAT.listSchools(ctx.user, ctx.query), A);
route('POST', '/api/platform/schools', async (ctx) => PLAT.createSchool(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/platform/schools/:id', async (ctx) => PLAT.getSchoolDetail(ctx.user, Number(ctx.params.id)), A);
route('PUT', '/api/platform/schools/:id', async (ctx) => PLAT.updateSchool(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('POST', '/api/platform/schools/:id/status', async (ctx) => PLAT.setSchoolStatus(ctx.user, Number(ctx.params.id), ctx.body.status, ctx.ip), A);
route('GET', '/api/platform/schools/:id/admins', async (ctx) => PLAT.listAdmins(ctx.user, Number(ctx.params.id)), A);
route('POST', '/api/platform/schools/:id/admins', async (ctx) => PLAT.assignAdmin(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('DELETE', '/api/platform/schools/:id/admins/:userId', async (ctx) => PLAT.removeAdmin(ctx.user, Number(ctx.params.id), Number(ctx.params.userId), ctx.ip), A);
route('GET', '/api/platform/schools/:id/onboarding', async (ctx) => PLAT.onboardingState(Number(ctx.params.id)), A);
route('POST', '/api/platform/schools/:id/onboarding/check-isolation', async (ctx) => {
  if (!ctx.user.permissions.includes('platform.manage')) throw U.forbidden('没有平台管理权限');
  const s = TEN.getSchool(Number(ctx.params.id));
  if (!s) throw U.notFound('学校不存在');
  const one = (label, sql, ...args) => { const n = db.prepare(sql).get(...args).n || 0; return { key: label, passed: n === 0, violations: n }; };
  const checks = [
    one('notifications_school', 'SELECT count(*) n FROM notifications n JOIN users u ON u.id=n.user_id WHERE n.school_id<>coalesce(u.school_id,1)'),
    one('registrations_school', 'SELECT count(*) n FROM competition_registrations r JOIN users u ON u.id=r.user_id WHERE r.school_id<>coalesce(u.school_id,1)'),
    one('teams_school', 'SELECT count(*) n FROM teams t JOIN users u ON u.id=t.captain_user_id WHERE t.school_id<>coalesce(u.school_id,1)'),
    one('role_assignments_school', 'SELECT count(*) n FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.school_id<>coalesce(u.school_id,1)'),
    one('plans_school', 'SELECT count(*) n FROM preparation_plans p JOIN users u ON u.id=p.user_id WHERE p.school_id<>coalesce(u.school_id,1)'),
    one('knowledge_school', 'SELECT count(*) n FROM knowledge_documents k JOIN users u ON u.id=k.owner_user_id WHERE k.school_id<>coalesce(u.school_id,1)'),
    one('school_admin_cross', 'SELECT count(*) n FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.role_code=? AND ra.school_id<>coalesce(u.school_id,1)', 'school_admin'),
    one('orphan_modules', 'SELECT count(*) n FROM school_modules m LEFT JOIN schools s ON s.id=m.school_id WHERE s.id IS NULL'),
    one('student_profile_school', 'SELECT count(*) n FROM user_profiles p JOIN users u ON u.id=p.user_id WHERE p.school_id IS NOT NULL AND p.school_id<>coalesce(u.school_id,1)')
  ];
  const passed = checks.every(c => c.passed);
  const result = { passed, checks, checked_at: now(), checked_by: ctx.user.id, school_code: s.code };
  const onb = db.prepare('SELECT steps_json FROM school_onboarding WHERE school_id=?').get(s.id);
  const steps = { ...U.jsonParse((onb && onb.steps_json) || '{}', {}), isolation_checked: true };
  tx(() => {
    db.prepare("UPDATE school_onboarding SET isolation_checked_at=datetime('now'), isolation_result=?, steps_json=?, updated_at=datetime('now') WHERE school_id=?").run(JSON.stringify(result), JSON.stringify(steps), s.id);
    writeAudit({ actor: ctx.user, action: 'onboarding_isolation_checked', targetType: 'school', targetId: s.id, newState: passed ? 'passed' : 'failed', detail: JSON.stringify(checks), ip: ctx.ip, schoolId: s.id });
  });
  return { ok: true, ...result, onboarding: PLAT.onboardingState(s.id) };
}, A);
route('POST', '/api/platform/schools/:id/onboarding/complete', async (ctx) => {
  if (!ctx.user.permissions.includes('platform.manage')) throw U.forbidden('没有平台管理权限');
  const s = TEN.getSchool(Number(ctx.params.id));
  if (!s) throw U.notFound('学校不存在');
  const st = PLAT.onboardingState(s.id);
  if (st.missing_required.length) throw new U.HttpError(400, `开通流程尚未完成，缺少步骤：${st.missing_required.join('、')}`, { code: 'ONBOARDING_INCOMPLETE', missing: st.missing_required, onboarding: st });
  tx(() => {
    const steps = { ...st.steps, completed: true };
    db.prepare("UPDATE school_onboarding SET status='completed', completed_by=?, completed_at=datetime('now'), steps_json=?, updated_at=datetime('now') WHERE school_id=?").run(ctx.user.id, JSON.stringify(steps), s.id);
    writeAudit({ actor: ctx.user, action: 'platform_school_onboarding_completed', targetType: 'school', targetId: s.id, newState: 'completed', detail: `${s.code} ${s.name} 开通流程完成`, ip: ctx.ip, schoolId: s.id });
  });
  return { ok: true, onboarding: PLAT.onboardingState(s.id) };
}, A);
route('GET', '/api/platform/schools/:id/domains', async (ctx) => PLAT.domainList(ctx.user, Number(ctx.params.id)), A);
route('POST', '/api/platform/schools/:id/domains', async (ctx) => PLAT.domainAdd(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('POST', '/api/platform/schools/:id/domains/:domainId/verify', async (ctx) => PLAT.domainVerify(ctx.user, Number(ctx.params.id), Number(ctx.params.domainId), ctx.ip), A);
route('POST', '/api/platform/schools/:id/domains/:domainId/primary', async (ctx) => PLAT.domainSetPrimary(ctx.user, Number(ctx.params.id), Number(ctx.params.domainId), ctx.ip), A);
route('DELETE', '/api/platform/schools/:id/domains/:domainId', async (ctx) => PLAT.domainDelete(ctx.user, Number(ctx.params.id), Number(ctx.params.domainId), ctx.ip), A);
route('GET', '/api/platform/schools/:id/modules', async (ctx) => PLAT.modulesGet(ctx.user, Number(ctx.params.id)), A);
route('PUT', '/api/platform/schools/:id/modules', async (ctx) => PLAT.modulesSet(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('GET', '/api/platform/schools/:id/auth-configs', async (ctx) => PLAT.authConfigsGet(ctx.user, Number(ctx.params.id)), A);
route('PUT', '/api/platform/schools/:id/auth-configs/:protocol', async (ctx) => PLAT.authConfigSave(ctx.user, Number(ctx.params.id), ctx.params.protocol, ctx.body, ctx.ip), A);
route('POST', '/api/platform/schools/:id/sync/preview', async (ctx) => PLAT.syncPreview(ctx.user, Number(ctx.params.id), ctx.body), A);
route('POST', '/api/platform/schools/:id/sync/run', async (ctx) => PLAT.syncRun(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('GET', '/api/platform/licenses/export', async (ctx) => {
  const r = PLAT.exportLicenses(ctx.user, ctx.query);
  return { __raw: r.csv, contentType: 'text/csv; charset=utf-8', headers: { 'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(r.filename) } };
}, A);
route('GET', '/api/platform/licenses/history', async (ctx) => PLAT.licenseHistory(ctx.user, ctx.query), A);
route('GET', '/api/platform/licenses', async (ctx) => PLAT.listLicenses(ctx.user, ctx.query), A);
route('POST', '/api/platform/licenses', async (ctx) => PLAT.createLicense(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/platform/licenses/:id/history', async (ctx) => PLAT.licenseHistory(ctx.user, new URLSearchParams({ license_id: ctx.params.id })), A);
route('PUT', '/api/platform/licenses/:id', async (ctx) => PLAT.updateLicense(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('POST', '/api/platform/licenses/:id/extend', async (ctx) => PLAT.transitionLicense(ctx.user, Number(ctx.params.id), 'extend', ctx.body, ctx.ip), A);
route('POST', '/api/platform/licenses/:id/pause', async (ctx) => PLAT.transitionLicense(ctx.user, Number(ctx.params.id), 'pause', ctx.body, ctx.ip), A);
route('POST', '/api/platform/licenses/:id/resume', async (ctx) => PLAT.transitionLicense(ctx.user, Number(ctx.params.id), 'resume', ctx.body, ctx.ip), A);
route('POST', '/api/platform/licenses/:id/terminate', async (ctx) => PLAT.transitionLicense(ctx.user, Number(ctx.params.id), 'terminate', ctx.body, ctx.ip), A);
route('GET', '/api/platform/sync-jobs', async (ctx) => PLAT.syncJobs(ctx.user, ctx.query), A);
route('GET', '/api/platform/sync-jobs/:id', async (ctx) => PLAT.syncJobDetail(ctx.user, Number(ctx.params.id)), A);
route('POST', '/api/platform/sync-jobs/:id/retry', async (ctx) => PLAT.syncRetry(ctx.user, Number(ctx.params.id), ctx.ip), A);
route('GET', '/api/platform/sync-schedules', async (ctx) => PLAT.schedulesList(ctx.user, ctx.query), A);
route('POST', '/api/platform/sync-schedules', async (ctx) => PLAT.scheduleSave(ctx.user, ctx.body, null, ctx.ip), A);
route('PUT', '/api/platform/sync-schedules/:id', async (ctx) => PLAT.scheduleSave(ctx.user, ctx.body, Number(ctx.params.id), ctx.ip), A);
route('DELETE', '/api/platform/sync-schedules/:id', async (ctx) => PLAT.scheduleDelete(ctx.user, Number(ctx.params.id), ctx.ip), A);
route('POST', '/api/platform/sync-schedules/:id/run', async (ctx) => PLAT.scheduleRunNow(ctx.user, Number(ctx.params.id), ctx.ip), A);

/* ===== V7.0 学校管理员后台：/api/school/*（始终使用登录态学校，不接收前端 school_id） ===== */
route('GET', '/api/school/overview', async (ctx) => SCH.overview(ctx.user), A);
route('GET', '/api/school/branding', async (ctx) => SCH.brandingGet(ctx.user), A);
route('PUT', '/api/school/branding', async (ctx) => SCH.brandingUpdate(ctx.user, ctx.body, ctx.ip), A);
route('POST', '/api/school/logo', async (ctx) => {
  const buf = await rawBody(ctx.req, 2 * 1024 * 1024 + 1024);
  const mime = String(ctx.query.get('mime') || ctx.req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  return SCH.logoUpload(ctx.user, { buffer: buf, mime, name: ctx.query.get('name') || 'logo' }, ctx.ip);
}, A);
route('GET', '/api/school/license', async (ctx) => SCH.licenseView(ctx.user), A);
route('GET', '/api/school/modules', async (ctx) => SCH.modulesView(ctx.user), A);
route('GET', '/api/school/ai-usage', async (ctx) => SCH.aiUsage(ctx.user), A);
route('GET', '/api/school/auth-configs', async (ctx) => SCH.authConfigsView(ctx.user), A);
route('PUT', '/api/school/info', async (ctx) => SCH.schoolInfo(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/school/audit-logs', async (ctx) => SCH.auditLogs(ctx.user, ctx.query), A);

/* ===== V7.0 公开学校独立空间：/api/public/* ===== */
route('GET', '/api/public/tenant', async (ctx) => {
  const byHost = TEN.findPublicSchoolByHost(ctx.req.headers.host);
  let school = byHost;
  if (!school && ctx.query.get('school_code')) { const s = TEN.getSchoolByCode(ctx.query.get('school_code')); if (s && s.status === 'active') school = s; }
  if (!school) return { school: null, source: byHost ? 'host' : 'none', platform: { name: TEN.platformName(), base_domain: TEN.baseDomain() } };
  return { school: SCH.publicSchool(school.code), source: byHost ? 'host' : 'query' };
});
route('GET', '/api/public/schools/:code', async (ctx) => ({ school: SCH.publicSchool(ctx.params.code) }));
route('GET', '/api/public/schools/:code/announcements', async (ctx) => {
  const s = TEN.getSchoolByCode(ctx.params.code);
  if (!s || s.status !== 'active') throw U.notFound('学校不存在或已停用');
  return SCH.publicAnnouncements(s.id, ctx.query);
});
route('GET', '/api/public/schools/:code/logo', async (ctx) => {
  const s = TEN.getSchoolByCode(ctx.params.code);
  if (!s || s.status !== 'active') throw U.notFound('学校不存在或已停用');
  const row = db.prepare('SELECT logo_stored, logo_mime FROM school_branding WHERE school_id=?').get(s.id);
  if (!row || !row.logo_stored) throw U.notFound('该校尚未上传 Logo');
  ctx.file = { stored: row.logo_stored, name: `logo-${s.code}`, mime: row.logo_mime || 'image/png' };
  return null;
});

/* ===== V7.0 学校级 AI 数据：/api/ai/* ===== */
route('GET', '/api/ai/preparation-plans', async (ctx) => AI.listPlans(ctx.user, ctx.query), A);
route('POST', '/api/ai/preparation-plans', async (ctx) => AI.createPlan(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/ai/preparation-plans/:id', async (ctx) => ({ plan: AI.getPlan(ctx.user, Number(ctx.params.id)) }), A);
route('PUT', '/api/ai/preparation-plans/:id', async (ctx) => AI.updatePlan(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('DELETE', '/api/ai/preparation-plans/:id', async (ctx) => AI.deletePlan(ctx.user, Number(ctx.params.id), ctx.ip), A);
route('GET', '/api/ai/knowledge-documents', async (ctx) => AI.listKnowledge(ctx.user, ctx.query), A);
route('POST', '/api/ai/knowledge-documents', async (ctx) => AI.createKnowledge(ctx.user, ctx.body, ctx.ip), A);
route('GET', '/api/ai/knowledge-documents/:id', async (ctx) => ({ document: AI.getKnowledge(ctx.user, Number(ctx.params.id)) }), A);
route('PUT', '/api/ai/knowledge-documents/:id', async (ctx) => AI.updateKnowledge(ctx.user, Number(ctx.params.id), ctx.body, ctx.ip), A);
route('DELETE', '/api/ai/knowledge-documents/:id', async (ctx) => AI.deleteKnowledge(ctx.user, Number(ctx.params.id), ctx.ip), A);

/* ---------------- 静态资源 ---------------- */
const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/space': 'space.html', '/space/': 'space.html', '/space.html': 'space.html', '/platform': 'platform.html', '/platform/': 'platform.html', '/platform.html': 'platform.html' };
function serveStatic(req, res, pathname) {
  let rel = PAGES[pathname];
  if (!rel && /^\/s\/[A-Za-z0-9_-]{2,20}\/?$/.test(pathname)) rel = 'school.html';
  if (!rel && pathname === '/emblem.webp') return sendEmblem(res);
  if (!rel && pathname.startsWith('/assets/')) rel = pathname.slice(1).replace(/^assets\//, '');
  if (!rel) return false;
  const fp = path.resolve(PUBLIC, rel);
  if (!fp.startsWith(path.resolve(PUBLIC) + path.sep) || !fs.existsSync(fp) || !fs.statSync(fp).isFile()) return false;
  const ext = path.extname(fp).toLowerCase();
  const headers = { ...baseHeaders(), 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'no-cache' };
  if (ext === '.html') headers['Content-Security-Policy'] = "default-src 'self'; img-src 'self' data: https: http:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
  res.writeHead(200, headers);
  fs.createReadStream(fp).pipe(res);
  return true;
}
function sendRepoFile(res, rel, mime) {
  const fp = path.resolve(REPO, rel);
  if (!fp.startsWith(path.resolve(REPO) + path.sep) || !fs.existsSync(fp)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  fs.createReadStream(fp).pipe(res);
  return true;
}
// 校徽：优先 v3/public 或仓库根的实体文件；Railway 以 v3 为根部署、仓库根文件不在镜像内时，
// 回退到随 v3 代码内嵌的同一张校徽，保证 /emblem.webp 不依赖构建时临时拉取。
function sendEmblem(res) {
  for (const fp of [path.join(PUBLIC, 'emblem.webp'), path.join(REPO, 'emblem.webp'), path.join(REPO, 'v2', 'public', 'emblem.webp')]) {
    if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
      res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
      fs.createReadStream(fp).pipe(res);
      return true;
    }
  }
  res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff', 'Content-Length': EMBLEM_WEBP.length });
  res.end(EMBLEM_WEBP);
  return true;
}

/* ---------------- 请求处理 ---------------- */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

/* ===== V7.0 租户上下文、软件授权与功能模块拦截（仅依据登录上下文 school_id，不信任前端传入 school_id） ===== */
function v7LicenseExempt(pathname, method) {
  if (pathname.startsWith('/api/auth/')) return true;
  if (pathname === '/api/me') return true;
  if (pathname.startsWith('/api/public/')) return true;
  if (pathname === '/api/school/license' || pathname === '/api/school/overview' || pathname === '/api/school/modules' || pathname === '/api/school/auth-configs') return true;
  if (pathname === '/api/school/branding' && (method === 'GET' || method === 'HEAD')) return true;
  if (pathname === '/api/school/ai-usage' && (method === 'GET' || method === 'HEAD')) return true;
  if (pathname.startsWith('/api/announcements') && (method === 'GET' || method === 'HEAD')) return true;
  if (pathname === '/api/public/tenant') return true;
  return false;
}
function v7ModuleFor(pathname) {
  // 文件类资源
  if (pathname.startsWith('/api/attachments') || pathname.startsWith('/api/guidance-files')) return 'files';
  if (/^\/api\/me\/awards\/[^/]+\/certificate$/.test(pathname)) return 'files';
  if (/^\/api\/review\/awards\/[^/]+\/certificate$/.test(pathname)) return 'files';
  if (/^\/api\/announcements\/[^/]+\/attachment$/.test(pathname)) return 'files';
  if (/^\/api\/college\/submissions\/[^/]+\/attachment$/.test(pathname)) return 'files';
  // 赛事大厅 / 赛事库
  if (pathname === '/api/events' || (pathname.startsWith('/api/events/') && !pathname.endsWith('/favorite'))) return 'events_hall';
  if (pathname.startsWith('/api/admin/events') || pathname.startsWith('/api/admin/ops/events') || pathname.startsWith('/api/admin/submissions') || pathname.startsWith('/api/college/submissions') || pathname === '/api/college/workspace') return 'school_events';
  // AI（服务层也会二次校验）
  if (pathname.startsWith('/api/ai/preparation-plans')) return 'ai_prep';
  if (pathname.startsWith('/api/ai/knowledge-documents')) return 'ai_assistant';
  // 报名 / 团队 / 指导 / 获奖
  if (pathname.startsWith('/api/registrations') || pathname === '/api/me/registrations' || pathname.startsWith('/api/review/registrations')) return 'registration';
  if (pathname === '/api/me/awards' || pathname.startsWith('/api/review/awards') || pathname.startsWith('/api/admin/awards') || pathname.startsWith('/api/college/awards')) return 'awards';
  if (pathname.startsWith('/api/teams') || pathname.startsWith('/api/invitations') || pathname === '/api/me/teams' || pathname === '/api/me/invitations') return 'teams';
  if (pathname.startsWith('/api/teacher/guidance') || pathname.startsWith('/api/guidance')) return 'guidance';
  // 公告 / 通知 / 学院组织 / 统计
  if (pathname.startsWith('/api/announcements') || pathname.startsWith('/api/admin/announcements')) return 'announcements';
  if (pathname === '/api/me/notifications' || pathname === '/api/me/notification-settings' || pathname.startsWith('/api/me/notifications/') || pathname === '/api/admin/remind') return 'email_notify';
  if (pathname.startsWith('/api/org/colleges') || pathname.startsWith('/api/org/majors') || pathname.startsWith('/api/org/classes')) return 'college_manage';
  if (pathname.startsWith('/api/stats') || pathname.startsWith('/api/cockpit')) return 'analytics';
  return null;
}
function enforceV7(user, pathname, method, host) {
  if (!user) return;
  if (TEN.isPlatformAdmin(user)) {
    // 平台超级管理员仅用于平台运营后台，不默认访问任何学校内部业务数据
    if (pathname.startsWith('/api/platform/') || pathname.startsWith('/api/auth/') || pathname === '/api/me' || pathname === '/api/meta' || pathname.startsWith('/api/public/')) return;
    throw new U.HttpError(403, '平台超级管理员账号仅用于平台运营后台，不访问学校内部业务数据', { code: 'PLATFORM_SCOPE_ONLY' });
  }
  const school = TEN.getSchool(user.school_id || 1);
  if (!school) return;
  if (pathname !== '/api/auth/logout' && school.status !== 'active') {
    throw new U.HttpError(403, '所在学校已停用，暂不可访问学校空间', { code: 'SCHOOL_DISABLED' });
  }
  const exempt = v7LicenseExempt(pathname, method);
  if (!exempt) TEN.assertLicense(school.id);
  const mod = v7ModuleFor(pathname);
  if (mod) {
    // 授权已失效的公开只读接口不因模块开关失活而阻断；授权正常时模块开关仍须生效
    if (!exempt) TEN.assertModule(school.id, mod);
    else if (TEN.licenseState(school.id).ok) TEN.assertModule(school.id, mod);
  }
}

async function handle(req, res) {
  const u = new URL(req.url, 'http://localhost');
  let pathname = u.pathname;
  try { pathname = decodeURIComponent(u.pathname); } catch { pathname = u.pathname; }
  const headers = baseHeaders();
  // V7：租户解析（仅依据已验证 Host / 路径 / 查询参数，供公开页面与公开接口使用）
  let tenantSchool = null;
  try {
    const tr = TEN.resolveRequestTenant(req, pathname, u.searchParams);
    tenantSchool = tr.school || null;
  } catch { tenantSchool = null; }

  if (req.method === 'GET' && !pathname.startsWith('/api/')) {
    if (serveStatic(req, res, pathname)) return;
    if (pathname.startsWith('/assets/')) { res.writeHead(404, headers); return res.end('Not Found'); }
  }

  const cookies = U.parseCookies(req.headers.cookie);
  const token = cookies[auth.COOKIE_NAME];
  let session = auth.sessionFromToken(token);
  let user = null;
  if (session) {
    user = auth.getAuthUser(session.user_id);
    if (!user || user.status !== 'active') { auth.destroySession(token); session = null; user = null; }
    else { db.prepare('UPDATE sessions SET last_seen_at=? WHERE token_hash=?').run(now(), session.tokenHash); }
  }

  let matched = null, params = {};
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.re.exec(pathname);
    if (m) { matched = r; r.keys.forEach((k, i) => params[k] = m[i + 1]); break; }
  }
  if (!matched) {
    if (pathname.startsWith('/api/')) return sendJson(res, 404, { error: '接口不存在' });
    res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('页面不存在');
  }
  const ip = U.clientIp(req), ua = String(req.headers['user-agent'] || '');
  const setCookies = [];
  const ctx = { req, res, url: u, query: u.searchParams, params, body: {}, user, session, ip, ua, setCookie: c => setCookies.push(c), file: null, tenant: tenantSchool, tenantSchoolId: tenantSchool ? tenantSchool.id : null };

  try {
    if (!sameOrigin(req)) throw U.forbidden('跨站请求被拒绝');
    if (matched.auth || matched.optionalAuth) {
      if (!user && matched.auth) throw U.unauthorized('请先登录');
    }
    if (matched.perm && !auth.hasPerm(user, matched.perm)) throw U.forbidden('没有权限：需要 ' + matched.perm);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      ctx.body = await parseBody(req, MAX_JSON);
      if (ctx.body === null) ctx.body = {};
      if (user && session && !pathname.startsWith('/api/auth/')) {
        const csrf = String(req.headers['x-csrf-token'] || '');
        if (csrf !== session.csrf_token) throw U.forbidden('CSRF 校验失败，请刷新页面后重试');
      }
    }
    // V7：登录态学校停用 / 软件授权状态 / 功能模块开关拦截（仅依据登录上下文的 school_id）
    if (pathname.startsWith('/api/')) enforceV7(user, pathname, req.method, req.headers.host);
    const result = await matched.handler(ctx);
    if (ctx.file) {
      res.writeHead(200, {
        ...headers, 'Content-Type': ctx.file.mime || 'application/octet-stream', 'Cache-Control': 'no-store',
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(ctx.file.name)}`
      });
      return fs.createReadStream(ST.readPath(ctx.file.stored)).pipe(res);
    }
    if (result && result.__raw !== undefined) {
      res.writeHead(200, { ...headers, 'Content-Type': result.contentType, 'Cache-Control': 'no-store', ...(result.headers || {}) });
      return res.end(result.__raw);
    }
    const outHeaders = {};
    if (setCookies.length) outHeaders['Set-Cookie'] = setCookies;
    return sendJson(res, 200, result ?? { ok: true }, outHeaders);
  } catch (e) {
    const status = e instanceof U.HttpError ? e.status : (e && e.status) || 500;
    if (status >= 500 && !(e instanceof U.HttpError)) console.error('[v3] 未处理异常:', e && e.stack || e);
    if (setCookies.length) headers['Set-Cookie'] = setCookies;
    const payload = { error: e.message || '服务器内部错误' };
    if (e instanceof U.HttpError && e.extra) Object.assign(payload, e.extra);
    return sendJson(res, status, payload, headers);
  }
}

const server = http.createServer((req, res) => { handle(req, res).catch(err => { console.error(err); try { sendJson(res, 500, { error: '服务器内部错误' }); } catch {} }); });

module.exports = { server, handle, route };