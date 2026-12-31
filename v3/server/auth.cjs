// 账户与认证：密码哈希、邮箱验证码、会话、防暴力破解、异常登录提醒
const crypto = require('node:crypto');
const { db, tx, now } = require('./db.cjs');
const C = require('./constants.cjs');
const mailer = require('./mailer.cjs');
const { notifyUser } = require('./notify.cjs');
const { writeAudit } = require('./audit.cjs');
const U = require('./util.cjs');

const COOKIE_NAME = 'kc_sid';
const CODE_PEPPER = process.env.VERIFY_PEPPER || 'kechuang-events-v3-local-pepper';

/* ---------------- 密码哈希（scrypt + 随机盐） ---------------- */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(password, stored) {
  try {
    const [algo, N, r, p, saltHex, hashHex] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltHex, 'hex'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}

/* ---------------- 验证码哈希 ---------------- */
function hashCode(email, purpose, code) {
  return crypto.createHash('sha256').update(`${email}:${purpose}:${code}:${CODE_PEPPER}`).digest('hex');
}

/* ---------------- 用户与权限加载 ---------------- */
function loadUserRoles(userId) {
  return db.prepare(`SELECT r.id, r.code, r.name, ur.status, ur.scope_college FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? ORDER BY r.id`).all(userId);
}
function loadPermissions(roleCodes, schoolId = 1) {
  if (!roleCodes.length) return [];
  const marks = roleCodes.map(() => '?').join(',');
  const base = new Set(db.prepare(`SELECT DISTINCT p.code FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.code IN (${marks}) ORDER BY p.code`).all(...roleCodes).map(x => x.code));
  // V5：按学校生效的权限策略（allow 增补 / deny 收回）；超级管理员 / 平台超级管理员始终拥有自身全部角色权限，避免被误配置锁死
  if (!roleCodes.includes('super_admin') && !roleCodes.includes('platform_admin')) {
    const policies = db.prepare(`SELECT role_code, permission_code, effect FROM permission_policies WHERE school_id=? AND role_code IN (${marks})`).all(schoolId, ...roleCodes);
    for (const p of policies) { if (p.effect === 'deny') base.delete(p.permission_code); else base.add(p.permission_code); }
  }
  return [...base].sort();
}
function getAuthUser(userId) {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(userId);
  if (!u) return null;
  const allRoles = loadUserRoles(u.id);
  // V5 分级角色分配（role_assignments）：支持同一角色绑定到多个学院或学校级
  const assignments = db.prepare(`SELECT ra.id, ra.role_code, ra.scope_type, ra.college_id, c.name college_name, c.code college_code
    FROM role_assignments ra LEFT JOIN colleges c ON c.id=ra.college_id WHERE ra.user_id=? AND ra.status='active' ORDER BY ra.id`).all(u.id);
  const catalog = db.prepare('SELECT code, name FROM roles ORDER BY id').all();
  const nameOf = Object.fromEntries(catalog.map(r => [r.code, r.name]));
  const approvedLegacy = allRoles.filter(r => r.status === 'approved');
  const roleSet = new Set([...approvedLegacy.map(r => r.code), ...assignments.map(a => a.role_code)]);
  const roles = C.ROLE_PRIORITY.filter(c => roleSet.has(c)).concat([...roleSet].filter(c => !C.ROLE_PRIORITY.includes(c)));
  const roleNames = roles.map(c => nameOf[c] || c);
  const pendingRoles = allRoles.filter(r => r.status === 'pending').map(r => r.code);
  // 学院数据范围：审核通过时绑定的学院（V3 user_roles.scope_college 与 V5 role_assignments.college_id 合并）
  const collegeScopes = [...new Set([
    ...approvedLegacy.filter(r => r.scope_college).map(r => r.scope_college),
    ...assignments.filter(a => a.college_id && a.college_name).map(a => a.college_name)
  ])];
  const collegeIds = [...new Set(assignments.filter(a => a.college_id).map(a => a.college_id))];
  const profile = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(u.id) || null;
  const school = db.prepare('SELECT id, code, name, short_name, status, is_default FROM schools WHERE id=?').get(u.school_id || 1) || null;
  return {
    id: u.id, email: u.email, name: u.name, status: u.status, school_id: u.school_id || 1, school,
    email_verified_at: u.email_verified_at, created_at: u.created_at,
    roles, roleNames, pendingRoles, permissions: loadPermissions(roles, u.school_id || 1), profile,
    collegeScopes, collegeIds, assignments,
    is_platform_admin: roles.includes('platform_admin'),
    _primaryRole: C.ROLE_PRIORITY.find(c => roleSet.has(c)) || 'student'
  };
}
function hasPerm(user, perm) { return Boolean(user && user.permissions.includes(perm)); }
function hasRole(user, ...codes) { return Boolean(user && codes.some(c => user.roles.includes(c))); }
function requirePerm(user, perm) { if (!hasPerm(user, perm)) throw U.forbidden('没有权限：需要 ' + perm); return user; }

/* ---------------- 会话 ---------------- */
function sessionExpiry(days = C.SESSION_DAYS) {
  return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 19).replace('T', ' ');
}
function createSession(userId, ip, ua) {
  const token = crypto.randomBytes(32).toString('base64url');
  const csrf = crypto.randomBytes(24).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  db.prepare('INSERT INTO sessions(token_hash,user_id,csrf_token,ip,ua,last_seen_at,expires_at) VALUES (?,?,?,?,?,?,?)').run(tokenHash, userId, csrf, String(ip || ''), String(ua || '').slice(0, 300), now(), sessionExpiry());
  return { token, csrf, maxAge: C.SESSION_DAYS * 86400 };
}
function sessionFromToken(token) {
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(tokenHash);
  if (!s) return null;
  if (s.expires_at < now()) { db.prepare('DELETE FROM sessions WHERE token_hash=?').run(tokenHash); return null; }
  return { ...s, tokenHash };
}
function destroySession(token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash=?').run(crypto.createHash('sha256').update(token).digest('hex'));
}
function destroyUserSessions(userId, exceptTokenHash = null) {
  if (exceptTokenHash) db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(userId, exceptTokenHash);
  else db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
}
function cookieHeader(token, maxAge) {
  const parts = [`${COOKIE_NAME}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`];
  if (process.env.COOKIE_SECURE === '1') parts.push('Secure');
  return parts.join('; ');
}
function clearCookieHeader() { return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`; }

/* ---------------- 邮箱验证码 ---------------- */
function purposeText(purpose) {
  return { register: '注册账号', login: '邮箱验证码登录', reset_password: '重置密码', change_email: '修改绑定邮箱' }[purpose] || '身份验证';
}
function checkSendLimits(email, purpose, ip) {
  const last = db.prepare('SELECT created_at FROM email_verifications WHERE email=? AND purpose=? ORDER BY id DESC LIMIT 1').get(email, purpose);
  if (last) {
    const secs = Math.floor((Date.parse(last.created_at.replace(' ', 'T') + 'Z') - Date.now()) / -1000);
    if (secs < C.CODE_EMAIL_COOLDOWN) throw U.tooMany(`验证码发送过于频繁，请 ${C.CODE_EMAIL_COOLDOWN - secs} 秒后再试`, { retryAfter: C.CODE_EMAIL_COOLDOWN - secs });
  }
  const hourly = db.prepare("SELECT count(*) n FROM email_verifications WHERE email=? AND purpose=? AND created_at >= datetime('now','-1 hour')").get(email, purpose).n;
  if (hourly >= C.CODE_EMAIL_HOURLY) throw U.tooMany('该邮箱 1 小时内获取验证码次数过多，请稍后再试');
  const daily = db.prepare("SELECT count(*) n FROM email_verifications WHERE email=? AND purpose=? AND created_at >= datetime('now','-1 day')").get(email, purpose).n;
  if (daily >= C.CODE_EMAIL_DAILY) throw U.tooMany('该邮箱今日获取验证码次数已达上限，请明天再试');
  if (ip) {
    const ipCount = db.prepare("SELECT count(*) n FROM email_verifications WHERE ip=? AND created_at >= datetime('now','-1 hour')").get(ip).n;
    if (ipCount >= C.CODE_IP_HOURLY) throw U.tooMany('当前网络获取验证码次数过多，请稍后再试');
  }
}

// 发送验证码：发送成功后才入库；发送失败删除记录并返回真实错误提示
async function sendCode({ email: rawEmail, purpose, ip = '', user = null }) {
  if (!C.VERIFY_PURPOSES.includes(purpose)) throw U.bad('验证码用途无效');
  const email = U.checkEmail(rawEmail);
  const existing = db.prepare('SELECT id,status FROM users WHERE email=?').get(email);
  if (purpose === 'register' && existing) throw U.bad('该邮箱已注册，请直接登录');
  if ((purpose === 'login' || purpose === 'reset_password') && !existing) throw U.bad('该邮箱尚未注册');
  if (purpose === 'login' && existing.status !== 'active') throw U.forbidden('账户已被停用，请联系管理员');
  if (purpose === 'change_email') {
    if (!user) throw U.unauthorized();
    if (existing && existing.id === user.id) throw U.bad('新邮箱不能与当前邮箱相同');
    if (existing) throw U.bad('该邮箱已被其他账号使用');
  }
  checkSendLimits(email, purpose, ip);
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const info = db.prepare('INSERT INTO email_verifications(email,purpose,code_hash,expires_at,ip) VALUES (?,?,?,?,?)')
    .run(email, purpose, hashCode(email, purpose, code), now(C.CODE_TTL_SECONDS), ip || null);
  const id = Number(info.lastInsertRowid);
  const body = mailer.wrap('科创赛事中心邮箱验证码', [
    `您正在进行【${purposeText(purpose)}】操作，验证码为：${code}`,
    `验证码 ${Math.round(C.CODE_TTL_SECONDS / 60)} 分钟内有效，且只能使用一次。请勿转告他人。`,
    '如果这不是您本人的操作，请忽略本邮件，并注意保护账号安全。'
  ]);
  try {
    await mailer.sendMail({ to: email, subject: `【科创赛事中心】${purposeText(purpose)}验证码`, text: body.text, html: body.html });
  } catch (err) {
    db.prepare('DELETE FROM email_verifications WHERE id=?').run(id);
    throw new U.HttpError(502, '验证码邮件发送失败：' + err.message);
  }
  writeAudit({ actor: user, action: 'email_code_sent', targetType: 'email', targetId: email, detail: purpose, ip });
  return { ok: true, expiresIn: C.CODE_TTL_SECONDS };
}

// 校验验证码：只在最新一条未使用且未过期的记录上校验；错误累计 5 次作废；成功后立即置为已使用（一次性）
function verifyCode(email, purpose, code, ip = '') {
  const s = String(code ?? '').trim();
  if (!/^\d{6}$/.test(s)) throw U.bad('请输入 6 位数字验证码');
  const row = db.prepare('SELECT * FROM email_verifications WHERE email=? AND purpose=? AND used_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1').get(email, purpose, now());
  if (!row) throw U.bad('验证码已过期或不存在，请重新获取');
  if (row.attempts >= C.CODE_MAX_ATTEMPTS) { db.prepare('UPDATE email_verifications SET used_at=? WHERE id=?').run(now(), row.id); throw U.bad('验证码错误次数过多，已作废，请重新获取'); }
  const expected = Buffer.from(row.code_hash, 'hex');
  const actual = Buffer.from(hashCode(email, purpose, s), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    db.prepare('UPDATE email_verifications SET attempts=attempts+1 WHERE id=?').run(row.id);
    const left = C.CODE_MAX_ATTEMPTS - (row.attempts + 1);
    if (left <= 0) { db.prepare('UPDATE email_verifications SET used_at=? WHERE id=?').run(now(), row.id); throw U.bad('验证码错误次数过多，已作废，请重新获取'); }
    writeAudit({ action: 'email_code_failed', targetType: 'email', targetId: email, detail: purpose, ip });
    throw U.bad(`验证码错误，还可尝试 ${left} 次`);
  }
  const upd = db.prepare('UPDATE email_verifications SET used_at=? WHERE id=? AND used_at IS NULL').run(now(), row.id);
  if (Number(upd.changes) !== 1) throw U.bad('验证码已使用，请重新获取');
  return true;
}

/* ---------------- 限流（登录按 IP） ---------------- */
const ipHits = new Map();
function checkIpRate(ip, key, limit, windowMs) {
  const k = ip + ':' + key;
  const arr = (ipHits.get(k) || []).filter(t => t > Date.now() - windowMs);
  if (arr.length >= limit) { ipHits.set(k, arr); throw U.tooMany('操作过于频繁，请稍后再试'); }
  arr.push(Date.now()); ipHits.set(k, arr);
}
function resetIpRate() { ipHits.clear(); }

/* ---------------- 注册 / 登录 / 重置 / 改密 / 改邮箱 ---------------- */
function createUser({ email, password, name, schoolId = 1 }) {
  return tx(() => {
    if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) throw U.conflict('该邮箱已注册');
    const sid = Number(schoolId) || 1;
    const info = db.prepare('INSERT INTO users(email,password_hash,name,email_verified_at,school_id) VALUES (?,?,?,?,?)').run(email, hashPassword(password), name, now(), sid);
    const id = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO user_profiles(user_id,verify_status,school_id) VALUES (?, '待核验', ?)").run(id, sid);
    const role = db.prepare("SELECT id FROM roles WHERE code='student'").get();
    db.prepare("INSERT INTO user_roles(user_id,role_id,status,apply_note,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','注册默认角色',NULL,?, '系统自动授予')").run(id, role.id, now());
    db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(id);
    return id;
  });
}

async function register({ email: rawEmail, code, password, name, schoolCode = '', school_id: ignoredSchoolId, ip = '', ua = '' }) {
  const email = U.checkEmail(rawEmail);
  const pwd = U.checkPassword(password);
  const n = U.reqStr(name, 30, '姓名');
  if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) throw U.conflict('该邮箱已注册，请直接登录');
  // V7：公开注册不信任前端 school_id；仅接受公开学校代码（须为启用中的学校）或默认学校
  const TEN = require('./tenant.cjs');
  let school = null;
  if (schoolCode) {
    school = TEN.getSchoolByCode(schoolCode);
    if (!school) throw U.notFound('学校不存在');
  } else school = TEN.defaultSchool();
  if (!school || school.status !== 'active') throw U.forbidden('该学校已停用，暂不接受注册');
  TEN.assertModule(school.id, 'email_login');
  TEN.assertUserLimit(school.id);
  verifyCode(email, 'register', code, ip);
  const id = createUser({ email, password: pwd, name: n, schoolId: school.id });
  writeAudit({ actor: { id, roles: ['student'], school_id: school.id }, action: 'user_registered', targetType: 'user', targetId: id, newState: 'active', detail: `${email} @ ${school.code}`, ip, schoolId: school.id });
  notifyUser(id, { type: 'welcome', title: '欢迎使用科创赛事中心', content: `你好，${n}！账号已注册成功。请先完善个人资料（学号/学院/专业在对接学籍系统前会标注“待核验”），即可在赛事详情中收藏或报名。`, link: '/space#/profile' });
  // 该邮箱若已有待接受的团队邀请，发送站内提示
  const invs = db.prepare("SELECT ti.id, t.name, t.event_id FROM team_invitations ti JOIN teams t ON t.id=ti.team_id WHERE ti.invitee_email=? AND ti.status='pending'").all(email);
  for (const inv of invs) notifyUser(id, { type: 'team_invitation', title: '收到团队邀请', content: `团队「${inv.name}」邀请你加入，请前往“我的团队”接受或拒绝。`, link: '/space#/teams', eventId: inv.event_id, email: false });
  const session = createSession(id, ip, ua);
  return { user: getAuthUser(id), session, pendingInvitations: invs.length };
}

function assertSchoolUsable(user) {
  if (!user) return;
  const roles = loadUserRoles(user.id).filter(r => r.status === 'approved').map(r => r.code);
  const assignments = db.prepare("SELECT role_code FROM role_assignments WHERE user_id=? AND status='active'").all(user.id).map(r => r.role_code);
  if (roles.includes('platform_admin') || assignments.includes('platform_admin')) return;
  const school = db.prepare('SELECT id, name, status FROM schools WHERE id=?').get(user.school_id || 1);
  if (school && school.status !== 'active') throw new U.HttpError(403, '所在学校已停用，账号暂不可用，请联系平台管理员', { code: 'SCHOOL_DISABLED' });
}
function checkLock(user) {
  if (user.locked_until && user.locked_until > now()) {
    const secs = Math.max(1, Math.ceil((Date.parse(user.locked_until.replace(' ', 'T') + 'Z') - Date.now()) / 1000));
    throw new U.HttpError(423, `密码错误次数过多，账号已临时锁定，请 ${Math.ceil(secs / 60)} 分钟后再试`, { lockedSeconds: secs });
  }
}
function finishLogin(user, { ip, ua, method }) {
  const abnormal = Boolean(user.last_login_ip && user.last_login_ip !== ip);
  db.prepare('UPDATE users SET failed_login_count=0, locked_until=NULL, last_login_at=?, last_login_ip=?, last_login_ua=?, updated_at=datetime(\'now\') WHERE id=?').run(now(), ip, String(ua || '').slice(0, 300), user.id);
  const session = createSession(user.id, ip, ua);
  writeAudit({ actor: { id: user.id, roles: loadUserRoles(user.id).filter(r => r.status === 'approved').map(r => r.code) }, action: 'user_login', targetType: 'user', targetId: user.id, detail: method, ip });
  if (abnormal) {
    notifyUser(user.id, {
      type: 'abnormal_login', title: '异常登录提醒',
      content: `你的账号于 ${now()} (UTC) 在 IP ${ip} 登录（方式：${method}），与上次登录 IP ${user.last_login_ip} 不同。如非本人操作，请立即修改密码。`,
      link: '/space#/profile'
    });
  }
  return { user: getAuthUser(user.id), session, abnormal };
}

async function loginPassword({ email: rawEmail, password, ip = '', ua = '' }) {
  const email = U.checkEmail(rawEmail);
  checkIpRate(ip, 'login', Number(process.env.LOGIN_IP_LIMIT || 30), 10 * 60_000);
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!user) { writeAudit({ action: 'login_failed', targetType: 'email', targetId: email, detail: 'account_not_found', ip }); throw U.unauthorized('邮箱或密码错误'); }
  if (user.status !== 'active') throw U.forbidden('账户已被停用，请联系管理员');
  assertSchoolUsable(user);
  checkLock(user);
  if (!verifyPassword(password, user.password_hash)) {
    const fails = user.failed_login_count + 1;
    if (fails >= C.LOGIN_MAX_FAILS) {
      db.prepare('UPDATE users SET failed_login_count=?, locked_until=? WHERE id=?').run(fails, now(C.LOGIN_LOCK_MINUTES * 60), user.id);
      writeAudit({ action: 'login_locked', targetType: 'user', targetId: user.id, detail: `连续失败 ${fails} 次`, ip });
      throw new U.HttpError(423, `密码连续错误 ${fails} 次，账号已锁定 ${C.LOGIN_LOCK_MINUTES} 分钟`);
    }
    db.prepare('UPDATE users SET failed_login_count=? WHERE id=?').run(fails, user.id);
    writeAudit({ action: 'login_failed', targetType: 'user', targetId: user.id, detail: `第 ${fails} 次密码错误`, ip });
    throw U.unauthorized(`邮箱或密码错误，还可尝试 ${C.LOGIN_MAX_FAILS - fails} 次`);
  }
  return finishLogin(user, { ip, ua, method: 'password' });
}

async function loginCode({ email: rawEmail, code, ip = '', ua = '' }) {
  const email = U.checkEmail(rawEmail);
  checkIpRate(ip, 'login', Number(process.env.LOGIN_IP_LIMIT || 30), 10 * 60_000);
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!user) throw U.unauthorized('邮箱或验证码错误');
  if (user.status !== 'active') throw U.forbidden('账户已被停用，请联系管理员');
  assertSchoolUsable(user);
  verifyCode(email, 'login', code, ip);
  return finishLogin(user, { ip, ua, method: 'email_code' });
}

async function resetPassword({ email: rawEmail, code, password, ip = '' }) {
  const email = U.checkEmail(rawEmail);
  const pwd = U.checkPassword(password);
  const user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if (!user) throw U.bad('该邮箱尚未注册');
  verifyCode(email, 'reset_password', code, ip);
  db.prepare("UPDATE users SET password_hash=?, failed_login_count=0, locked_until=NULL, updated_at=datetime('now') WHERE id=?").run(hashPassword(pwd), user.id);
  destroyUserSessions(user.id);
  writeAudit({ actor: { id: user.id, roles: [] }, action: 'password_reset', targetType: 'user', targetId: user.id, ip });
  notifyUser(user.id, { type: 'password_changed', title: '密码已重置', content: '你的账号密码已通过邮箱验证码重置，所有设备需重新登录。如非本人操作，请立即联系赛事中心。', link: '/space#/profile' });
  return { ok: true };
}

async function changePassword(user, { oldPassword, newPassword, ip = '', tokenHash = null }) {
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
  if (!verifyPassword(oldPassword, row.password_hash)) throw U.bad('当前密码不正确');
  const pwd = U.checkPassword(newPassword);
  if (oldPassword === pwd) throw U.bad('新密码不能与当前密码相同');
  db.prepare("UPDATE users SET password_hash=?, updated_at=datetime('now') WHERE id=?").run(hashPassword(pwd), user.id);
  destroyUserSessions(user.id, tokenHash);
  writeAudit({ actor: user, action: 'password_changed', targetType: 'user', targetId: user.id, ip });
  notifyUser(user.id, { type: 'password_changed', title: '登录密码已修改', content: '你的账号登录密码已修改，其他设备上的登录会话已失效。', link: '/space#/profile' });
  return { ok: true };
}

async function changeEmail(user, { newEmail: rawNew, code, ip = '' }) {
  const newEmail = U.checkEmail(rawNew);
  const row = db.prepare('SELECT * FROM users WHERE id=?').get(user.id);
  if (newEmail === row.email.toLowerCase()) throw U.bad('新邮箱不能与当前邮箱相同');
  if (db.prepare('SELECT id FROM users WHERE email=? AND id<>?').get(newEmail, user.id)) throw U.conflict('该邮箱已被其他账号使用');
  verifyCode(newEmail, 'change_email', code, ip);
  db.prepare("UPDATE users SET email=?, updated_at=datetime('now') WHERE id=?").run(newEmail, user.id);
  writeAudit({ actor: user, action: 'email_changed', targetType: 'user', targetId: user.id, oldState: row.email, newState: newEmail, ip });
  notifyUser(user.id, { type: 'email_changed', title: '绑定邮箱已修改', content: `你的账号绑定邮箱已由 ${row.email} 修改为 ${newEmail}。如非本人操作，请立即联系管理员。`, link: '/space#/profile' });
  return { ok: true, email: newEmail };
}

module.exports = {
  COOKIE_NAME, hashPassword, verifyPassword, hashCode, getAuthUser, loadUserRoles, loadPermissions,
  hasPerm, hasRole, requirePerm, createSession, sessionFromToken, destroySession, destroyUserSessions,
  cookieHeader, clearCookieHeader, sendCode, verifyCode, register, loginPassword, loginCode,
  resetPassword, changePassword, changeEmail, checkIpRate, resetIpRate, createUser
};