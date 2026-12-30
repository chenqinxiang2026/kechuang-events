// V7.0 平台超级管理员后台：学校租户开通、软件授权生命周期、功能模块授权、访问域名、统一认证配置、数据同步中心与平台统计
const dns = require('node:dns/promises');
const { db, tx, now } = require('./db.cjs');
const C = require('./constants.cjs');
const U = require('./util.cjs');
const TEN = require('./tenant.cjs');
const { writeAudit, listAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const { hashPassword } = require('./auth.cjs');

function need(actor, ...perms) {
  if (!actor || !actor.permissions || !perms.some(p => actor.permissions.includes(p))) throw U.forbidden('没有平台管理相关权限');
}
function actorIp(ip) { return ip || ''; }
function licenseNo() {
  const d = U.todayCN().replace(/-/g, '');
  const rnd = require('node:crypto').randomBytes(3).toString('hex').toUpperCase();
  return `LIC-${d}-${rnd}`;
}
function audit(actor, action, targetType, targetId, detail, ip, schoolId = null, extra = {}) {
  writeAudit({ actor, action, targetType, targetId, detail, ip, schoolId: schoolId || actor.school_id || 1, ...extra });
}

/* ======================= 平台概览与统计 ======================= */
function overview(actor) {
  need(actor, 'platform.stats', 'platform.manage');
  const schools = db.prepare('SELECT * FROM schools ORDER BY is_default DESC, id').all();
  const items = schools.map(s => TEN.statsForSchool(s.id));
  const total = {
    schools: items.length,
    active_schools: items.filter(s => s.status === 'active').length,
    disabled_schools: items.filter(s => s.status === 'disabled').length,
    onboarding_completed: items.filter(s => s.onboarding_status === 'completed').length,
    users: items.reduce((a, s) => a + s.users, 0),
    students_teachers_total: items.reduce((a, s) => a + s.users, 0),
    registrations: items.reduce((a, s) => a + s.registrations, 0),
    events: items.reduce((a, s) => a + s.events, 0),
    announcements: items.reduce((a, s) => a + s.announcements, 0),
    awards: items.reduce((a, s) => a + s.awards, 0),
    ai_usage: items.reduce((a, s) => a + s.ai_usage, 0),
    storage_bytes: items.reduce((a, s) => a + s.storage_bytes, 0)
  };
  const licenses = db.prepare('SELECT * FROM school_licenses ORDER BY id DESC').all().map(TEN.decorateLicense);
  const currentBySchool = {};
  for (const lic of licenses) if (!currentBySchool[lic.school_id]) currentBySchool[lic.school_id] = lic;
  const licenseSummary = { total: licenses.length, active: 0, expiring: 0, expired: 0, paused: 0, terminated: 0, pending: 0 };
  for (const lic of Object.values(currentBySchool)) licenseSummary[lic.effective_status] = (licenseSummary[lic.effective_status] || 0) + 1;
  const recentAudits = db.prepare(`SELECT a.id, a.action, a.target_type, a.target_id, a.detail, a.result, a.school_id, a.created_at, u.name actor_name, s.name school_name
    FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN schools s ON s.id=a.school_id
    WHERE a.module='platform' OR a.action LIKE 'platform_%' OR a.action LIKE 'license_%' OR a.action LIKE 'module_%' OR a.action LIKE 'sync_%' OR a.action LIKE 'domain_%' OR a.action LIKE 'school_%'
    ORDER BY a.id DESC LIMIT 12`).all();
  return {
    platform: { name: TEN.platformName(), base_domain: TEN.baseDomain(), settings: TEN.getPlatformSettings() },
    total, license_summary: licenseSummary,
    schools: items.map(s => ({ school_id: s.school_id, code: s.code, name: s.name, short_name: s.short_name, status: s.status, onboarding_status: s.onboarding_status, license_status: s.license_status, license_type: s.license ? s.license.license_type_label : '', license_end: s.license ? s.license.end_date : '', users: s.users, registrations: s.registrations, ai_usage: s.ai_usage })),
    licenses: Object.values(currentBySchool).map(l => ({ id: l.id, license_no: l.license_no, school_id: l.school_id, school_name: (schools.find(s => s.id === l.school_id) || {}).name || '', license_type: l.license_type, license_type_label: l.license_type_label, effective_status: l.effective_status, status_label: l.status_label, end_date: l.end_date, days_left: l.days_left })),
    recent_audits: recentAudits
  };
}
function stats(actor, params = {}) {
  need(actor, 'platform.stats', 'platform.manage');
  const q = params.get ? params : new URLSearchParams(params);
  const schools = db.prepare('SELECT * FROM schools ORDER BY is_default DESC, id').all();
  let rows = schools.map(s => TEN.statsForSchool(s.id));
  if (q.get('school_id')) rows = rows.filter(r => r.school_id === Number(q.get('school_id')));
  const totals = {
    schools: rows.length, users: 0, teachers: 0, registrations: 0, events: 0, awards: 0, announcements: 0,
    login_count: 0, active_users: 0, ai_usage: 0, storage_bytes: 0
  };
  for (const r of rows) for (const k of Object.keys(totals)) if (k !== 'schools' && typeof r[k] === 'number') totals[k] += r[k];
  const featureUsage = db.prepare(`SELECT feature, count(*) n, coalesce(sum(tokens),0) tokens FROM ai_usage_logs GROUP BY feature ORDER BY n DESC`).all();
  const moduleUsage = db.prepare(`SELECT module_code, count(*) schools_enabled FROM school_modules WHERE enabled=1 GROUP BY module_code ORDER BY schools_enabled DESC`).all();
  const licenseRows = db.prepare('SELECT * FROM school_licenses ORDER BY id DESC').all().map(TEN.decorateLicense);
  const current = {}; for (const l of licenseRows) if (!current[l.school_id]) current[l.school_id] = l;
  const licenseDist = Object.values(current).map(l => ({ license_type: l.license_type, license_type_label: l.license_type_label, status: l.effective_status, status_label: l.status_label }));
  return { generated_at: now(), schools: rows, totals, ai_feature_usage: featureUsage, module_usage: moduleUsage, licenses: licenseDist, note: '平台统计仅展示聚合数据，不展示任何学生个人信息、邮箱、学号或手机号' };
}
function loginsTrend(schoolId, days = 14) {
  const d = Math.min(Math.max(Number(days) || 14, 1), 90);
  try {
    return db.prepare(`SELECT substr(created_at,1,10) day, count(*) n FROM audit_logs WHERE school_id=? AND action='user_login' AND created_at>=datetime('now',?) GROUP BY day ORDER BY day`).all(Number(schoolId), `-${d} day`);
  } catch { return []; }
}

/* ======================= 平台设置 ======================= */
function settingsGet(actor) {
  need(actor, 'platform.settings');
  return { settings: TEN.getPlatformSettings(), defaults: TEN.PLATFORM_DEFAULTS };
}
function settingsUpdate(actor, input = {}, ip = '') {
  need(actor, 'platform.settings');
  const next = {};
  if (input.platform_name !== undefined) next.platform_name = U.reqStr(input.platform_name, 80, '平台名称');
  if (input.base_domain !== undefined) {
    const d = String(input.base_domain || '').trim().toLowerCase().replace(/^\.+|\.+$/g, '');
    if (!TEN.DOMAIN_RE.test(d)) throw U.bad('平台基础域名格式不正确');
    next.base_domain = d;
  }
  if (input.support_email !== undefined) {
    const e = String(input.support_email || '').trim();
    if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw U.bad('支持邮箱格式不正确');
    next.support_email = e;
  }
  if (input.default_trial_days !== undefined) {
    const n = Number(input.default_trial_days);
    if (!Number.isInteger(n) || n < 1 || n > 3650) throw U.bad('默认试用天数需为 1-3650 的整数');
    next.default_trial_days = n;
  }
  if (input.license_expiring_days !== undefined) {
    const n = Number(input.license_expiring_days);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw U.bad('即将到期提醒天数需为 1-365 的整数');
    next.license_expiring_days = n;
  }
  if (!Object.keys(next).length) throw U.bad('没有可更新的设置项');
  const old = TEN.getPlatformSettings();
  tx(() => {
    for (const [k, v] of Object.entries(next)) TEN.setRawSetting(k, v, actor.id);
    audit(actor, 'platform_settings_updated', 'platform_settings', 'global', JSON.stringify(next), ip, actor.school_id || 1, { oldState: JSON.stringify(old), newState: JSON.stringify({ ...old, ...next }) });
  });
  return { ok: true, settings: TEN.getPlatformSettings() };
}

/* ======================= 学校租户管理 ======================= */
function schoolCard(s) {
  const st = TEN.statsForSchool(s.id);
  const branding = TEN.getBranding(s.id);
  const admins = db.prepare("SELECT ra.user_id, u.name, u.email, ra.granted_at FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.school_id=? AND ra.role_code='school_admin' AND ra.status='active' AND ra.college_id IS NULL ORDER BY ra.id").all(s.id);
  const domains = db.prepare('SELECT id, domain, domain_type, is_primary, status, verified_at FROM school_domains WHERE school_id=? ORDER BY id').all(s.id);
  return {
    ...s, entry_path: TEN.schoolEntryPath(s), subdomain: TEN.schoolSubdomain(s),
    branding: { logo_url: branding.logo_url, primary_color: branding.primary_color, secondary_color: branding.secondary_color, platform_name: branding.platform_name, hero_title: branding.hero_title },
    admins, admins_count: admins.length, domains,
    license: st.license, license_status: st.license_status, license_ok: st.license_ok, has_license: st.has_license,
    onboarding_status: st.onboarding_status,
    stats: { users: st.users, teachers: st.teachers, admins: st.admins, colleges: st.colleges, events: st.events, registrations: st.registrations, awards: st.awards, announcements: st.announcements, ai_usage: st.ai_usage, storage_bytes: st.storage_bytes, login_count: st.login_count, active_users: st.active_users }
  };
}
function listSchools(actor, params = {}) {
  need(actor, 'platform.manage', 'platform.stats');
  const q = params.get ? params : new URLSearchParams(params);
  let rows = db.prepare('SELECT * FROM schools ORDER BY is_default DESC, id').all();
  if (q.get('status')) rows = rows.filter(s => s.status === q.get('status'));
  if (q.get('q')) { const kw = q.get('q').trim().toLowerCase(); rows = rows.filter(s => (s.name + ' ' + s.code + ' ' + (s.short_name || '')).toLowerCase().includes(kw)); }
  return { rows: rows.map(schoolCard) };
}
function getSchoolDetail(actor, schoolId) {
  need(actor, 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const st = TEN.statsForSchool(s.id);
  const branding = TEN.getBranding(s.id);
  const onboarding = onboardingState(s.id);
  const licenses = TEN.licenseRows(s.id).map(TEN.decorateLicense);
  const modules = TEN.modulesForSchool(s.id);
  const domains = db.prepare('SELECT * FROM school_domains WHERE school_id=? ORDER BY id').all(s.id);
  const admins = db.prepare("SELECT ra.id, ra.user_id, u.name, u.email, u.status user_status, ra.granted_at FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.school_id=? AND ra.role_code='school_admin' AND ra.status='active' AND ra.college_id IS NULL ORDER BY ra.id").all(s.id);
  const integrations = authConfigsGet(actor, s.id);
  const syncJobs = db.prepare('SELECT id, sync_type, status, total, success_count, failed_count, skipped_count, conflict_count, created_at, finished_at FROM school_sync_jobs WHERE school_id=? ORDER BY id DESC LIMIT 10').all(s.id);
  const history = db.prepare('SELECT r.*, u.name operator_name FROM school_license_records r LEFT JOIN users u ON u.id=r.operator_id WHERE r.school_id=? ORDER BY r.id DESC LIMIT 50').all(s.id);
  return {
    school: schoolCard(s), branding, onboarding, licenses, license: st.license, license_status: st.license_status, license_ok: st.license_ok,
    modules, domains, admins, integrations: integrations.items, sync_jobs: syncJobs, license_history: history,
    stats_detail: { login_trend: loginsTrend(s.id), ai_usage: TEN.aiUsageSummary(s.id), storage_bytes: st.storage_bytes }
  };
}
const SCHOOL_FIELD_LIMITS = { name: 60, short_name: 20, region: 60, contact_email: 80, contact_phone: 30, intro: 500 };
function createSchool(actor, input = {}, ip = '') {
  need(actor, 'platform.manage');
  const out = require('./org.cjs').createSchool(actor, input, ip);
  const sid = out.id;
  const days = Math.max(1, Number(input.trial_days) || Number(TEN.getPlatformSettings().default_trial_days) || 30);
  const today = U.todayCN();
  const end = new Date(Date.parse(today + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  tx(() => {
    const no = licenseNo();
    const info = db.prepare(`INSERT INTO school_licenses(license_no,school_id,license_type,start_date,end_date,status,feature_scope,max_users,max_colleges,note,created_by)
      VALUES (?,?,'trial',?,?,'active','["all"]',?,?,?,?)`).run(no, sid, today, end, Number(input.max_users) || 500, Number(input.max_colleges) || 30, '新开通学校自动生成试用授权', actor.id);
    const lid = Number(info.lastInsertRowid);
    db.prepare("INSERT INTO school_license_records(license_id,school_id,action,from_status,to_status,detail,operator_id,ip) VALUES (?,?,'created',NULL,'active',?,?,?)")
      .run(lid, sid, JSON.stringify({ license_no: no, license_type: 'trial', start_date: today, end_date: end, days }), actor.id, ip);
    const onb = db.prepare('SELECT steps_json FROM school_onboarding WHERE school_id=?').get(sid);
    const steps = { ...U.jsonParse((onb && onb.steps_json) || '{}', {}), school_created: true, tenant_created: true };
    db.prepare("INSERT INTO school_onboarding(school_id,status,steps_json,started_by) VALUES (?,'in_progress',?,?) ON CONFLICT(school_id) DO UPDATE SET steps_json=excluded.steps_json, updated_at=datetime('now')").run(sid, JSON.stringify(steps), actor.id);
    audit(actor, 'platform_school_onboarded', 'school', sid, `创建学校租户 ${out.school.code} 并生成试用授权 ${no}`, ip, sid);
  });
  return { ok: true, id: sid, school: schoolCard(TEN.getSchool(sid)) };
}
function updateSchool(actor, schoolId, input = {}, ip = '') {
  need(actor, 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const sets = [], args = [];
  for (const [k, max] of Object.entries(SCHOOL_FIELD_LIMITS)) {
    if (input[k] === undefined) continue;
    const v = k === 'name' ? U.reqStr(input[k], max, '学校名称') : U.str(input[k], max, k);
    if (k === 'contact_email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw U.bad('联系邮箱格式不正确');
    sets.push(`${k}=?`); args.push(v);
  }
  if (input.code !== undefined) {
    const code = U.reqStr(input.code, 20, '学校代码').toUpperCase();
    if (!/^[A-Za-z0-9_-]{2,20}$/.test(code)) throw U.bad('学校代码只能由 2-20 位字母、数字、下划线或短横线组成');
    if (s.is_default && code !== s.code) throw U.bad('默认学校的代码不可修改');
    if (code !== s.code && db.prepare('SELECT id FROM schools WHERE code=? AND id<>?').get(code, s.id)) throw U.conflict('学校代码已存在');
    sets.push('code=?'); args.push(code);
  }
  if (input.status !== undefined) {
    if (!['active', 'disabled'].includes(input.status)) throw U.bad('学校状态无效');
    if (s.is_default && input.status === 'disabled') throw U.bad('默认学校不可停用');
    sets.push('status=?'); args.push(input.status);
  }
  if (!sets.length) throw U.bad('没有可更新的字段');
  tx(() => {
    db.prepare(`UPDATE schools SET ${sets.join(', ')}, updated_at=datetime('now') WHERE id=?`).run(...args, s.id);
    audit(actor, 'platform_school_updated', 'school', s.id, JSON.stringify({ ...input, ...(input.code ? { code: String(input.code).toUpperCase() } : {}) }), ip, s.id, { oldState: s.name, newState: input.name || s.name });
  });
  return { ok: true, school: schoolCard(TEN.getSchool(s.id)) };
}
function setSchoolStatus(actor, schoolId, status, ip = '') {
  need(actor, 'platform.manage');
  if (!['active', 'disabled'].includes(status)) throw U.bad('状态无效');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  if (s.is_default && status === 'disabled') throw U.bad('默认学校不可停用');
  tx(() => {
    db.prepare("UPDATE schools SET status=?, updated_at=datetime('now') WHERE id=?").run(status, s.id);
    audit(actor, 'platform_school_status_changed', 'school', s.id, status === 'disabled' ? '停用学校租户' : '恢复学校租户', ip, s.id, { oldState: s.status, newState: status });
  });
  return { ok: true, status };
}
function listAdmins(actor, schoolId) {
  need(actor, 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  return { rows: db.prepare("SELECT ra.id, ra.user_id, u.name, u.email, u.status user_status, u.last_login_at, ra.granted_at, ra.note FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.school_id=? AND ra.role_code='school_admin' AND ra.status='active' AND ra.college_id IS NULL ORDER BY ra.id").all(s.id) };
}
function syncOnboardingAuto(schoolId) {
  const s = TEN.getSchool(schoolId);
  if (!s) return;
  const onb = db.prepare('SELECT * FROM school_onboarding WHERE school_id=?').get(s.id);
  const steps = U.jsonParse((onb && onb.steps_json) || '{}', {});
  steps.school_created = true; steps.tenant_created = true;
  const hasAdmin = db.prepare("SELECT count(*) n FROM role_assignments WHERE school_id=? AND role_code='school_admin' AND status='active' AND college_id IS NULL").get(s.id).n > 0;
  const branding = db.prepare('SELECT * FROM school_branding WHERE school_id=?').get(s.id);
  const brandingConfigured = Boolean(steps.branding_configured || (branding && (branding.updated_by || branding.logo_stored || branding.hero_title || branding.platform_name)));
  const hasDomain = db.prepare("SELECT count(*) n FROM school_domains WHERE school_id=? AND status='verified'").get(s.id).n > 0;
  const st = {
    school_created: true, tenant_created: true, admin_assigned: Boolean(steps.admin_assigned) && hasAdmin || hasAdmin,
    branding_configured: brandingConfigured, entry_configured: Boolean(steps.entry_configured || hasDomain),
    isolation_checked: Boolean(steps.isolation_checked || (onb && onb.isolation_checked_at)), completed: steps.completed || (onb && onb.status === 'completed')
  };
  if (!onb) db.prepare("INSERT INTO school_onboarding(school_id,status,steps_json) VALUES (?,'in_progress',?)").run(s.id, JSON.stringify(st));
  else db.prepare("UPDATE school_onboarding SET steps_json=?, updated_at=datetime('now') WHERE school_id=?").run(JSON.stringify(st), s.id);
  return st;
}
function onboardingState(schoolId) {
  const steps = syncOnboardingAuto(schoolId);
  const onb = db.prepare('SELECT * FROM school_onboarding WHERE school_id=?').get(Number(schoolId)) || {};
  const defs = C.SCHOOL_ONBOARDING_STEPS.map(([code, label]) => ({ code, label, done: Boolean(steps[code]) }));
  const required = ['school_created', 'tenant_created', 'admin_assigned', 'branding_configured', 'isolation_checked'];
  return {
    school_id: Number(schoolId), status: onb.status || 'in_progress', steps, step_list: defs,
    missing_required: required.filter(k => !steps[k]).map(k => (C.SCHOOL_ONBOARDING_STEPS.find(x => x[0] === k) || [k, k])[1]),
    isolation_checked_at: onb.isolation_checked_at || null, isolation_result: U.jsonParse(onb.isolation_result || 'null', null),
    completed_at: onb.completed_at || null
  };
}
function assignAdmin(actor, schoolId, input = {}, ip = '') {
  need(actor, 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const email = U.checkEmail(input.email);
  let target = db.prepare('SELECT * FROM users WHERE email=?').get(email);
  let created = false;
  if (target && (target.school_id || 1) !== s.id) throw U.conflict('该邮箱已属于其他学校，不能作为本校管理员');
  if (!target) {
    const password = U.checkPassword(input.password);
    const name = U.reqStr(input.name, 30, '姓名');
    const id = tx(() => {
      const info = db.prepare('INSERT INTO users(email,password_hash,name,email_verified_at,school_id) VALUES (?,?,?,?,?)').run(email, hashPassword(password), name, now(), s.id);
      const uid = Number(info.lastInsertRowid);
      db.prepare("INSERT INTO user_profiles(user_id,verify_status,school_id) VALUES (?,'待核验',?)").run(uid, s.id);
      db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(uid);
      return uid;
    });
    target = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    created = true;
  }
  if (target.status !== 'active') throw U.bad('该账号已停用，请先恢复账号');
  const role = db.prepare("SELECT id FROM roles WHERE code='school_admin'").get();
  if (!role) throw U.bad('系统缺少学校管理员角色，请先完成数据库迁移');
  tx(() => {
    db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','平台分配学校管理员',?,?, '平台管理员分配')
      ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', reviewed_by=excluded.reviewed_by, reviewed_at=datetime('now'), review_note='平台管理员分配'`).run(target.id, role.id, actor.id, now());
    const old = db.prepare("SELECT id FROM role_assignments WHERE user_id=? AND school_id=? AND role_code='school_admin' AND college_id IS NULL").get(target.id, s.id);
    if (old) db.prepare("UPDATE role_assignments SET status='active', granted_by=?, granted_at=datetime('now'), revoked_by=NULL, revoked_at=NULL WHERE id=?").run(actor.id, old.id);
    else db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,'school',NULL,'active',?,?)").run(s.id, target.id, 'school_admin', actor.id, '平台管理员分配');
    audit(actor, 'platform_school_admin_assigned', 'user', target.id, `${target.email} 被分配为 ${s.code} 学校管理员${created ? '（同时开通账号）' : ''}`, ip, s.id);
  });
  notifyUser(target.id, { type: 'role_result', title: '你已被分配为学校管理员', content: `平台管理员已将你分配为「${s.name}」学校管理员，请登录学校独立空间的管理后台查看。`, link: '/space#/school-admin', email: false });
  syncOnboardingAuto(s.id);
  return { ok: true, user_id: target.id, email: target.email, name: target.name, created };
}
function removeAdmin(actor, schoolId, userId, ip = '') {
  need(actor, 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const uid = Number(userId);
  const ra = db.prepare("SELECT * FROM role_assignments WHERE school_id=? AND user_id=? AND role_code='school_admin' AND status='active' AND college_id IS NULL").get(s.id, uid);
  if (!ra) throw U.notFound('该用户不是本校的学校管理员');
  const target = db.prepare('SELECT id,email,name FROM users WHERE id=?').get(uid);
  tx(() => {
    db.prepare("UPDATE role_assignments SET status='revoked', revoked_by=?, revoked_at=datetime('now') WHERE id=?").run(actor.id, ra.id);
    const role = db.prepare("SELECT id FROM roles WHERE code='school_admin'").get();
    if (role) db.prepare("UPDATE user_roles SET status='rejected', review_note='平台撤销学校管理员', reviewed_at=datetime('now') WHERE user_id=? AND role_id=?").run(uid, role.id);
    audit(actor, 'platform_school_admin_removed', 'user', uid, `撤销 ${target ? target.email : uid} 的 ${s.code} 学校管理员`, ip, s.id);
  });
  syncOnboardingAuto(s.id);
  return { ok: true };
}

/* ======================= 访问域名 ======================= */
function domainList(actor, schoolId) {
  need(actor, 'platform.manage', 'domain.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  return { rows: db.prepare('SELECT * FROM school_domains WHERE school_id=? ORDER BY id').all(s.id), base_domain: TEN.baseDomain(), school_code: s.code };
}
function domainAdd(actor, schoolId, input = {}, ip = '') {
  need(actor, 'platform.manage', 'domain.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const type = String(input.domain_type || 'custom');
  if (!['subdomain', 'custom'].includes(type)) throw U.bad('域名类型无效');
  let domain = String(input.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '').replace(/\.+$/, '');
  if (!domain && type === 'subdomain') domain = TEN.schoolSubdomain(s);
  if (!TEN.DOMAIN_RE.test(domain) || domain.length > 253) throw U.bad('域名格式不正确，请输入如 kc.example.edu.cn 形式的域名');
  if (domain === TEN.baseDomain()) throw U.bad('不能使用平台基础域名作为学校独立域名');
  if (db.prepare('SELECT id FROM school_domains WHERE domain=?').get(domain)) throw U.conflict('该域名已被配置');
  const token = 'kc-verify-' + require('node:crypto').randomBytes(12).toString('hex');
  const isPrimary = input.is_primary ? 1 : (db.prepare('SELECT count(*) n FROM school_domains WHERE school_id=?').get(s.id).n === 0 ? 1 : 0);
  const id = tx(() => {
    if (isPrimary) db.prepare('UPDATE school_domains SET is_primary=0 WHERE school_id=?').run(s.id);
    const info = db.prepare('INSERT INTO school_domains(school_id,domain,domain_type,is_primary,verification_token,status,created_by) VALUES (?,?,?,?,?,?,?)').run(s.id, domain, type, isPrimary, token, 'pending', actor.id);
    const did = Number(info.lastInsertRowid);
    audit(actor, 'domain_added', 'school_domain', did, `${s.code} 新增${type === 'subdomain' ? '子域名' : '自定义域名'} ${domain}`, ip, s.id);
    return did;
  });
  return { ok: true, id, domain: db.prepare('SELECT * FROM school_domains WHERE id=?').get(id), dns_instruction: { record_type: 'TXT', host: `_kc-verify.${domain}`, value: token } };
}
async function domainVerify(actor, schoolId, domainId, ip = '') {
  need(actor, 'platform.manage', 'domain.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const d = db.prepare('SELECT * FROM school_domains WHERE id=? AND school_id=?').get(Number(domainId), s.id);
  if (!d) throw U.notFound('域名不存在');
  if (d.status === 'verified') return { ok: true, verified: true, already: true, domain: d };
  if (d.status === 'disabled') throw U.bad('该域名已停用，不能验证');
  let verified = false, method = '';
  const bd = TEN.baseDomain();
  if (d.domain_type === 'subdomain' && bd && d.domain.endsWith('.' + bd)) { verified = true; method = 'platform_subdomain'; }
  else if (process.env.V7_DOMAIN_VERIFY_BYPASS === '1') { verified = true; method = 'test_bypass'; }
  else {
    try {
      const records = await Promise.race([dns.resolveTxt(`_kc-verify.${d.domain}`), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2500))]);
      const joined = records.map(r => Array.isArray(r) ? r.join('') : String(r));
      if (joined.some(v => v.trim() === d.verification_token)) { verified = true; method = 'dns_txt'; }
    } catch (e) { method = 'dns_lookup_failed'; }
  }
  if (!verified) throw new U.HttpError(400, `域名验证未通过：请在域名解析中添加 TXT 记录 _kc-verify.${d.domain} = ${d.verification_token}，解析生效后重试`, { code: 'DOMAIN_VERIFY_FAILED', dns_instruction: { record_type: 'TXT', host: `_kc-verify.${d.domain}`, value: d.verification_token } });
  tx(() => {
    db.prepare("UPDATE school_domains SET status='verified', verified_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(d.id);
    audit(actor, 'domain_verified', 'school_domain', d.id, `${d.domain} 验证通过（${method}）`, ip, s.id);
  });
  syncOnboardingAuto(s.id);
  return { ok: true, verified: true, method, domain: db.prepare('SELECT * FROM school_domains WHERE id=?').get(d.id) };
}
function domainDelete(actor, schoolId, domainId, ip = '') {
  need(actor, 'platform.manage', 'domain.manage');
  const d = db.prepare('SELECT * FROM school_domains WHERE id=? AND school_id=?').get(Number(domainId), Number(schoolId));
  if (!d) throw U.notFound('域名不存在');
  tx(() => {
    db.prepare('DELETE FROM school_domains WHERE id=?').run(d.id);
    audit(actor, 'domain_deleted', 'school_domain', d.id, `删除域名 ${d.domain}`, ip, Number(schoolId));
  });
  return { ok: true };
}
function domainSetPrimary(actor, schoolId, domainId, ip = '') {
  need(actor, 'platform.manage', 'domain.manage');
  const d = db.prepare('SELECT * FROM school_domains WHERE id=? AND school_id=?').get(Number(domainId), Number(schoolId));
  if (!d) throw U.notFound('域名不存在');
  if (d.status !== 'verified') throw U.bad('只有已验证通过的域名才能设为主域名');
  tx(() => {
    db.prepare('UPDATE school_domains SET is_primary=0 WHERE school_id=?').run(Number(schoolId));
    db.prepare('UPDATE school_domains SET is_primary=1, updated_at=datetime(\'now\') WHERE id=?').run(d.id);
    audit(actor, 'domain_primary_changed', 'school_domain', d.id, `${d.domain} 设为主域名`, ip, Number(schoolId));
  });
  return { ok: true };
}

/* ======================= 软件授权管理 ======================= */
function normalizeScope(input) {
  if (input === undefined) return '["all"]';
  const arr = Array.isArray(input) ? input : String(input || '').split(/[\s,，]+/);
  const list = [...new Set(arr.map(x => String(x).trim()).filter(Boolean))];
  if (!list.length || list.includes('all')) return '["all"]';
  const bads = list.filter(x => !C.SCHOOL_MODULE_CODES.includes(x));
  if (bads.length) throw U.bad('功能模块范围包含无效模块：' + bads.join(', '));
  return JSON.stringify(list);
}
function intRange(v, min, max, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw U.bad(`${label}需为 ${min}-${max} 的整数`);
  return n;
}
function parseLicenseInput(input, partial = false) {
  const out = {};
  if (!partial || input.license_type !== undefined) {
    const t = String(input.license_type || '');
    if (!C.LICENSE_TYPES[t]) throw U.bad('授权类型无效，仅支持 trial / standard / professional / custom');
    out.license_type = t;
  }
  if (!partial || input.start_date !== undefined) out.start_date = U.checkDate(U.reqStr(input.start_date, 10, '开始日期'), '开始日期');
  if (!partial || input.end_date !== undefined) out.end_date = U.checkDate(U.reqStr(input.end_date, 10, '结束日期'), '结束日期');
  if (out.start_date && out.end_date && out.end_date < out.start_date) throw U.bad('结束日期不能早于开始日期');
  if (!partial || input.feature_scope !== undefined) out.feature_scope = normalizeScope(input.feature_scope);
  if (!partial || input.max_users !== undefined) out.max_users = input.max_users === undefined || input.max_users === '' ? 0 : intRange(input.max_users, 0, 1000000, '用户数量上限（0 为不限）');
  if (!partial || input.max_colleges !== undefined) out.max_colleges = input.max_colleges === undefined || input.max_colleges === '' ? 0 : intRange(input.max_colleges, 0, 10000, '学院数量上限（0 为不限）');
  if (input.note !== undefined) out.note = U.str(input.note, 300, '备注');
  return out;
}
function recordLicense(licenseId, schoolId, action, fromStatus, toStatus, detail, actor, ip) {
  db.prepare('INSERT INTO school_license_records(license_id,school_id,action,from_status,to_status,detail,operator_id,ip) VALUES (?,?,?,?,?,?,?,?)')
    .run(licenseId, schoolId, action, fromStatus || null, toStatus || null, typeof detail === 'string' ? detail : JSON.stringify(detail), actor ? actor.id : null, ip || '');
}
function listLicenses(actor, params = {}) {
  need(actor, 'license.manage', 'platform.manage', 'platform.stats');
  const q = params.get ? params : new URLSearchParams(params);
  let rows = db.prepare(`SELECT l.*, s.name school_name, s.code school_code FROM school_licenses l JOIN schools s ON s.id=l.school_id ORDER BY l.id DESC`).all();
  if (q.get('school_id')) rows = rows.filter(r => r.school_id === Number(q.get('school_id')));
  if (q.get('status')) rows = rows.filter(r => TEN.decorateLicense(r).effective_status === q.get('status'));
  if (q.get('license_type')) rows = rows.filter(r => r.license_type === q.get('license_type'));
  if (q.get('q')) { const kw = q.get('q').trim().toLowerCase(); rows = rows.filter(r => (r.license_no + ' ' + r.school_name + ' ' + r.school_code).toLowerCase().includes(kw)); }
  return { rows: rows.map(r => ({ ...TEN.decorateLicense(r), school_name: r.school_name, school_code: r.school_code })) };
}
function createLicense(actor, input = {}, ip = '') {
  need(actor, 'license.manage');
  const school = TEN.getSchool(input.school_id);
  if (!school) throw U.notFound('学校不存在');
  const d = parseLicenseInput(input, false);
  const cur = TEN.effectiveLicense(school.id);
  if (cur && ['active', 'expiring', 'pending', 'paused'].includes(cur.effective_status)) {
    throw U.conflict(`该学校已有${cur.effective_status === 'paused' ? '已暂停（请先恢复或终止）' : '生效中的授权'}，如需变更请使用编辑 / 延长 / 暂停 / 终止，或先终止现有授权`);
  }
  const no = licenseNo();
  const id = tx(() => {
    const info = db.prepare(`INSERT INTO school_licenses(license_no,school_id,license_type,start_date,end_date,status,feature_scope,max_users,max_colleges,note,created_by)
      VALUES (?,?,?,?,?,'active',?,?,?,?,?)`).run(no, school.id, d.license_type, d.start_date, d.end_date, d.feature_scope, d.max_users, d.max_colleges, d.note || null, actor.id);
    const lid = Number(info.lastInsertRowid);
    recordLicense(lid, school.id, 'created', null, 'active', { license_no: no, license_type: d.license_type, start_date: d.start_date, end_date: d.end_date, max_users: d.max_users, max_colleges: d.max_colleges, feature_scope: U.jsonParse(d.feature_scope, []) }, actor, ip);
    audit(actor, 'license_created', 'school_license', lid, `${school.code} 新增${C.LICENSE_TYPES[d.license_type]} ${no}（${d.start_date} ~ ${d.end_date}）`, ip, school.id);
    return lid;
  });
  return { ok: true, id, license: { ...TEN.decorateLicense(db.prepare('SELECT * FROM school_licenses WHERE id=?').get(id)), school_name: school.name, school_code: school.code } };
}
function updateLicense(actor, id, input = {}, ip = '') {
  need(actor, 'license.manage');
  const lic = db.prepare('SELECT * FROM school_licenses WHERE id=?').get(Number(id));
  if (!lic) throw U.notFound('授权记录不存在');
  const school = TEN.getSchool(lic.school_id);
  if (lic.status === 'terminated') throw U.bad('已终止的授权不可编辑');
  const d = parseLicenseInput(input, true);
  const next = {
    license_type: d.license_type ?? lic.license_type, start_date: d.start_date ?? lic.start_date, end_date: d.end_date ?? lic.end_date,
    feature_scope: d.feature_scope ?? lic.feature_scope, max_users: d.max_users ?? lic.max_users, max_colleges: d.max_colleges ?? lic.max_colleges, note: d.note ?? lic.note
  };
  if (next.end_date < next.start_date) throw U.bad('结束日期不能早于开始日期');
  tx(() => {
    db.prepare(`UPDATE school_licenses SET license_type=?, start_date=?, end_date=?, feature_scope=?, max_users=?, max_colleges=?, note=?, updated_at=datetime('now') WHERE id=?`)
      .run(next.license_type, next.start_date, next.end_date, next.feature_scope, next.max_users, next.max_colleges, next.note, lic.id);
    recordLicense(lic.id, lic.school_id, 'updated', lic.status, lic.status, { before: { license_type: lic.license_type, start_date: lic.start_date, end_date: lic.end_date, max_users: lic.max_users, max_colleges: lic.max_colleges, feature_scope: U.jsonParse(lic.feature_scope || '[]', []) }, after: { license_type: next.license_type, start_date: next.start_date, end_date: next.end_date, max_users: next.max_users, max_colleges: next.max_colleges, feature_scope: U.jsonParse(next.feature_scope, []) } }, actor, ip);
    audit(actor, 'license_updated', 'school_license', lic.id, `${school.code} 编辑授权 ${lic.license_no}`, ip, lic.school_id);
  });
  return { ok: true, license: TEN.decorateLicense(db.prepare('SELECT * FROM school_licenses WHERE id=?').get(lic.id)) };
}
function transitionLicense(actor, id, action, input = {}, ip = '') {
  need(actor, 'license.manage');
  const lic = db.prepare('SELECT * FROM school_licenses WHERE id=?').get(Number(id));
  if (!lic) throw U.notFound('授权记录不存在');
  const school = TEN.getSchool(lic.school_id);
  const dec = TEN.decorateLicense(lic);
  const today = U.todayCN();
  if (action === 'extend') {
    if (lic.status === 'terminated') throw U.bad('已终止的授权不可延长，请重新新增授权');
    let end = '';
    if (input.end_date) {
      end = U.checkDate(input.end_date, '新的结束日期');
      if (end <= lic.end_date) throw U.bad('延长后的结束日期必须晚于当前结束日期');
    } else {
      const days = intRange(input.days === undefined ? 30 : input.days, 1, 3650, '延长天数');
      const base = lic.end_date >= today ? lic.end_date : today;
      end = new Date(Date.parse(base + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
    }
    const note = U.str(input.note, 200, '备注');
    tx(() => {
      db.prepare("UPDATE school_licenses SET end_date=?, updated_at=datetime('now') WHERE id=?").run(end, lic.id);
      recordLicense(lic.id, lic.school_id, 'extended', lic.status, lic.status, { old_end_date: lic.end_date, new_end_date: end, ...(note ? { note } : {}) }, actor, ip);
      audit(actor, 'license_extended', 'school_license', lic.id, `${school.code} 授权 ${lic.license_no} 延长至 ${end}`, ip, lic.school_id, { oldState: lic.end_date, newState: end });
    });
    return { ok: true, license: TEN.decorateLicense(db.prepare('SELECT * FROM school_licenses WHERE id=?').get(lic.id)) };
  }
  if (action === 'pause') {
    if (lic.status !== 'active') throw U.bad('仅生效中的授权可以暂停');
    if (dec.effective_status === 'expired') throw U.bad('授权已到期，无法暂停，请先延长或新增授权');
    const note = U.str(input.note, 200, '备注');
    tx(() => {
      db.prepare("UPDATE school_licenses SET status='paused', updated_at=datetime('now') WHERE id=?").run(lic.id);
      recordLicense(lic.id, lic.school_id, 'paused', 'active', 'paused', { note }, actor, ip);
      audit(actor, 'license_paused', 'school_license', lic.id, `${school.code} 暂停授权 ${lic.license_no}`, ip, lic.school_id, { oldState: 'active', newState: 'paused' });
    });
    return { ok: true, license: TEN.decorateLicense(db.prepare('SELECT * FROM school_licenses WHERE id=?').get(lic.id)) };
  }
  if (action === 'resume') {
    if (lic.status !== 'paused') throw U.bad('仅已暂停的授权可以恢复');
    const note = U.str(input.note, 200, '备注');
    tx(() => {
      db.prepare("UPDATE school_licenses SET status='active', updated_at=datetime('now') WHERE id=?").run(lic.id);
      recordLicense(lic.id, lic.school_id, 'resumed', 'paused', 'active', { note }, actor, ip);
      audit(actor, 'license_resumed', 'school_license', lic.id, `${school.code} 恢复授权 ${lic.license_no}`, ip, lic.school_id, { oldState: 'paused', newState: 'active' });
    });
    return { ok: true, license: TEN.decorateLicense(db.prepare('SELECT * FROM school_licenses WHERE id=?').get(lic.id)) };
  }
  if (action === 'terminate') {
    if (lic.status === 'terminated') throw U.bad('该授权已终止');
    const note = U.str(input.note, 200, '备注');
    tx(() => {
      db.prepare("UPDATE school_licenses SET status='terminated', updated_at=datetime('now') WHERE id=?").run(lic.id);
      recordLicense(lic.id, lic.school_id, 'terminated', lic.status, 'terminated', { note }, actor, ip);
      audit(actor, 'license_terminated', 'school_license', lic.id, `${school.code} 终止授权 ${lic.license_no}`, ip, lic.school_id, { oldState: lic.status, newState: 'terminated' });
    });
    return { ok: true, license: TEN.decorateLicense(db.prepare('SELECT * FROM school_licenses WHERE id=?').get(lic.id)) };
  }
  throw U.bad('不支持的授权操作');
}
function licenseHistory(actor, params = {}) {
  need(actor, 'license.manage', 'platform.manage', 'platform.stats');
  const q = params.get ? params : new URLSearchParams(params);
  const where = [], args = [];
  if (q.get('license_id')) { where.push('r.license_id=?'); args.push(Number(q.get('license_id'))); }
  if (q.get('school_id')) { where.push('r.school_id=?'); args.push(Number(q.get('school_id'))); }
  const rows = db.prepare(`SELECT r.*, u.name operator_name, s.name school_name, l.license_no FROM school_license_records r LEFT JOIN users u ON u.id=r.operator_id LEFT JOIN schools s ON s.id=r.school_id LEFT JOIN school_licenses l ON l.id=r.license_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 300`).all(...args);
  return { rows };
}
function exportLicenses(actor, params = {}) {
  need(actor, 'license.manage');
  const { rows } = listLicenses(actor, params);
  const headers = ['授权编号', '学校名称', '学校代码', '授权类型', '开始日期', '结束日期', '授权状态', '有效状态', '用户上限', '学院上限', '功能模块范围', '备注', '创建时间'];
  const csv = U.toCsv(headers, rows.map(r => [
    r.license_no, r.school_name || '', r.school_code || '', r.license_type_label, r.start_date, r.end_date,
    C.LICENSE_STATUS[r.stored_status] || r.stored_status, r.status_label, r.max_users, r.max_colleges,
    r.feature_scope.includes('all') ? '全部模块' : r.feature_scope.join(' '), r.note || '', r.created_at
  ]));
  writeAudit({ actor, action: 'license_exported', targetType: 'school_license', targetId: 'export', detail: `导出授权记录 ${rows.length} 条`, schoolId: actor.school_id || 1 });
  return { filename: `licenses-${U.todayCN()}.csv`, csv };
}

/* ======================= 功能模块授权 ======================= */
function modulesGet(actor, schoolId) {
  need(actor, 'module.manage', 'license.manage', 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const st = TEN.licenseState(s.id);
  return { school_id: s.id, school_code: s.code, license_status: st.status, license_ok: st.ok, modules: TEN.modulesForSchool(s.id) };
}
function modulesSet(actor, schoolId, input = {}, ip = '') {
  need(actor, 'module.manage', 'license.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  let updates = [];
  if (Array.isArray(input.modules)) updates = input.modules.map(m => ({ code: String(m.code || ''), enabled: Boolean(m.enabled) }));
  else if (input.modules && typeof input.modules === 'object') updates = Object.entries(input.modules).map(([code, enabled]) => ({ code, enabled: Boolean(enabled) }));
  else throw U.bad('请提供需要调整的功能模块');
  if (!updates.length) throw U.bad('没有需要调整的功能模块');
  const bads = updates.filter(u => !C.SCHOOL_MODULE_CODES.includes(u.code)).map(u => u.code);
  if (bads.length) throw U.bad('未知的功能模块：' + bads.join(', '));
  const before = TEN.moduleRows(s.id);
  tx(() => {
    for (const u of updates) {
      const old = before[u.code] ? Boolean(before[u.code].enabled) : true;
      db.prepare(`INSERT INTO school_modules(school_id,module_code,enabled,granted_by,updated_at) VALUES (?,?,?,?,datetime('now'))
        ON CONFLICT(school_id,module_code) DO UPDATE SET enabled=excluded.enabled, granted_by=excluded.granted_by, updated_at=datetime('now')`).run(s.id, u.code, u.enabled ? 1 : 0, actor.id);
      if (old !== u.enabled) {
        const name = (C.SCHOOL_MODULES.find(m => m[0] === u.code) || [u.code, u.code])[1];
        audit(actor, 'module_grant_changed', 'school_module', `${s.id}:${u.code}`, `模块「${name}」${u.enabled ? '开启授权' : '关闭授权'}（不删除学校已有数据，重新授权后可恢复）`, ip, s.id, { oldState: old ? 'enabled' : 'disabled', newState: u.enabled ? 'enabled' : 'disabled' });
      }
    }
  });
  return { ok: true, school_id: s.id, modules: TEN.modulesForSchool(s.id) };
}

/* ======================= 统一身份认证配置（预留） ======================= */
function authConfigsGet(actor, schoolId) {
  need(actor, 'authconfig.manage', 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const rows = db.prepare('SELECT * FROM school_integrations WHERE school_id=?').all(s.id);
  const items = Object.entries(C.AUTH_PROTOCOLS).map(([protocol, label]) => {
    const r = rows.find(x => x.integration_type === protocol);
    return {
      protocol, protocol_label: label, name: r ? r.name || '' : '', issuer: r ? r.issuer || '' : '', client_id: r ? r.client_id || '' : '',
      callback_url: r ? r.callback_url || '' : '', authorization_endpoint: r ? r.authorization_endpoint || '' : '',
      token_endpoint: r ? r.token_endpoint || '' : '', userinfo_endpoint: r ? r.userinfo_endpoint || '' : '',
      certificate_ref: r ? r.certificate_ref || '' : '', mapping_rules: r ? r.mapping_rules || '' : '',
      secret_set: Boolean(r && r.secret_enc), enabled: Boolean(r && r.enabled), configured: Boolean(r && r.configured),
      updated_at: r ? r.updated_at : null, integration_status: 'reserved',
      note: r && r.configured ? '配置已保存并通过加密存储密钥；当前版本仅预留配置，尚未接入真实统一身份认证登录流程' : '尚未配置；仅预留 OIDC / OAuth2 / SAML2 / CAS 配置能力，未配置时不会伪造接入状态'
    };
  });
  return { school_id: s.id, school_code: s.code, items, reserved_only: true, callback_base_hint: `${process.env.PUBLIC_BASE_URL || 'https://kc.example.com'}/api/auth/sso/${s.code.toLowerCase()}/{protocol}/callback` };
}
function authConfigSave(actor, schoolId, protocol, input = {}, ip = '') {
  need(actor, 'authconfig.manage', 'platform.manage');
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const p = String(protocol || '').toLowerCase();
  if (!C.AUTH_PROTOCOLS[p]) throw U.bad('不支持的认证协议，仅支持 oidc / oauth2 / saml2 / cas');
  const clean = (v, max, label) => U.str(v, max, label);
  const next = {
    name: clean(input.name ?? '', 80, '配置名称'), issuer: clean(input.issuer ?? '', 200, 'Issuer / 认证地址'),
    client_id: clean(input.client_id ?? '', 200, 'Client ID'),
    callback_url: clean(input.callback_url ?? '', 300, '回调地址') || `${TEN.getPlatformSettings().base_domain ? 'https://' + TEN.getPlatformSettings().base_domain : ''}/api/auth/sso/${s.code.toLowerCase()}/${p}/callback`,
    authorization_endpoint: clean(input.authorization_endpoint ?? '', 300, '授权端点'), token_endpoint: clean(input.token_endpoint ?? '', 300, 'Token 端点'),
    userinfo_endpoint: clean(input.userinfo_endpoint ?? '', 300, '用户信息端点'), certificate_ref: clean(input.certificate_ref ?? '', 200, '证书引用'),
    mapping_rules: clean(input.mapping_rules ?? '', 500, '字段映射规则')
  };
  for (const [k, v] of Object.entries(next)) if (v && /[<>]/.test(v) && k === 'mapping_rules') throw U.bad('字段映射规则包含非法字符');
  const configured = Boolean(next.issuer && next.client_id && next.callback_url && (p === 'cas' ? true : next.authorization_endpoint || next.issuer));
  if (input.enabled && !configured) throw U.bad('请先填写完整的认证配置（Issuer、Client ID、回调地址等）再启用');
  const old = db.prepare('SELECT * FROM school_integrations WHERE school_id=? AND integration_type=?').get(s.id, p);
  let secretEnc = old ? old.secret_enc || '' : '';
  if (input.clear_secret) secretEnc = '';
  else if (input.client_secret !== undefined && String(input.client_secret) !== '') {
    const raw = String(input.client_secret);
    if (raw.length > 500) throw U.bad('客户端密钥过长');
    secretEnc = TEN.encryptSecret(raw);
  }
  tx(() => {
    db.prepare(`INSERT INTO school_integrations(school_id,integration_type,name,issuer,client_id,callback_url,authorization_endpoint,token_endpoint,userinfo_endpoint,certificate_ref,secret_enc,mapping_rules,enabled,configured,updated_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
      ON CONFLICT(school_id,integration_type) DO UPDATE SET name=excluded.name, issuer=excluded.issuer, client_id=excluded.client_id, callback_url=excluded.callback_url,
        authorization_endpoint=excluded.authorization_endpoint, token_endpoint=excluded.token_endpoint, userinfo_endpoint=excluded.userinfo_endpoint, certificate_ref=excluded.certificate_ref,
        secret_enc=excluded.secret_enc, mapping_rules=excluded.mapping_rules, enabled=excluded.enabled, configured=excluded.configured, updated_by=excluded.updated_by, updated_at=datetime('now')`)
      .run(s.id, p, next.name || null, next.issuer || null, next.client_id || null, next.callback_url || null, next.authorization_endpoint || null, next.token_endpoint || null, next.userinfo_endpoint || null, next.certificate_ref || null, secretEnc || null, next.mapping_rules || null, input.enabled && configured ? 1 : 0, configured ? 1 : 0, actor.id);
    audit(actor, 'authconfig_updated', 'school_integration', `${s.id}:${p}`, `${s.code} 更新 ${C.AUTH_PROTOCOLS[p]} 配置（密钥${secretEnc ? '已设置并加密保存' : '未设置'}，仅预留不发起真实登录）`, ip, s.id);
  });
  return { ok: true, ...authConfigsGet(actor, s.id) };
}

/* ======================= 数据同步中心 ======================= */
const SYNC_STEWARD = { users: 'users', teachers: 'teachers', colleges: 'colleges', majors: 'majors', classes: 'classes', org: 'org', account_status: 'account_status' };
function syncNeed(actor) { need(actor, 'sync.manage'); }
function parseRecords(input) {
  if (!Array.isArray(input)) throw U.bad('同步数据 records 需为数组');
  if (input.length > 500) throw U.bad('单次同步记录不能超过 500 条');
  if (!input.every(r => r && typeof r === 'object' && !Array.isArray(r))) throw U.bad('每条同步记录需为对象');
  return input;
}
function validateSyncType(type) {
  const t = String(type || '');
  if (!C.SYNC_TYPES[t]) throw U.bad('同步类型无效，仅支持：' + Object.keys(C.SYNC_TYPES).join(' / '));
  return t;
}
function previewItem(schoolId, type, rec) {
  const r = { index: 0, action: 'create', valid: true, message: '', normalized: {} };
  try {
    if (type === 'users') {
      const email = U.checkEmail(rec.email); const name = U.reqStr(rec.name, 30, '姓名');
      const existing = db.prepare('SELECT id,school_id,name,status FROM users WHERE email=?').get(email);
      if (existing && (existing.school_id || 1) !== schoolId) { r.action = 'conflict'; r.valid = false; r.message = '邮箱已属于其他学校账号'; }
      else if (existing) { r.action = existing.name === name ? 'unchanged' : 'update'; r.target_id = existing.id; }
      r.normalized = { email, name, student_no: U.str(rec.student_no, 30, '学号'), college: U.str(rec.college, 60, '学院'), major: U.str(rec.major, 60, '专业'), class_name: U.str(rec.class_name, 40, '班级'), grade: U.str(rec.grade, 20, '年级'), status: ['active', 'disabled'].includes(rec.status) ? rec.status : undefined };
    } else if (type === 'teachers') {
      const email = U.checkEmail(rec.email); const name = U.reqStr(rec.name, 30, '姓名');
      const existing = db.prepare('SELECT id,school_id,name FROM users WHERE email=?').get(email);
      if (existing && (existing.school_id || 1) !== schoolId) { r.action = 'conflict'; r.valid = false; r.message = '邮箱已属于其他学校账号'; }
      else if (existing) r.action = 'update';
      r.normalized = { email, name, title: U.str(rec.title, 40, '职称/职务'), college: U.str(rec.college, 60, '学院') };
    } else if (type === 'colleges') {
      const code = U.reqStr(rec.code, 20, '学院编号').toUpperCase(); const name = U.reqStr(rec.name, 60, '学院名称');
      if (!/^[A-Za-z0-9_-]{2,20}$/.test(code)) throw U.bad('学院编号只能由 2-20 位字母、数字、下划线或短横线组成');
      const byCode = db.prepare('SELECT id,name FROM colleges WHERE school_id=? AND code=?').get(schoolId, code);
      const byName = db.prepare('SELECT id,code FROM colleges WHERE school_id=? AND name=?').get(schoolId, name);
      if (byName && byName.code !== code) { r.action = 'conflict'; r.valid = false; r.message = `学院名称「${name}」已被编号 ${byName.code} 使用`; }
      else if (byCode) { r.action = byCode.name === name ? 'unchanged' : 'update'; r.target_id = byCode.id; }
      r.normalized = { code, name, short_name: U.str(rec.short_name, 20, '简称'), intro: U.str(rec.intro, 500, '简介') };
    } else if (type === 'majors') {
      const college_code = U.reqStr(rec.college_code, 20, '所属学院编号').toUpperCase();
      const code = U.reqStr(rec.code, 20, '专业编号').toUpperCase(); const name = U.reqStr(rec.name, 60, '专业名称');
      const col = db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=?').get(schoolId, college_code);
      if (!col) { r.action = 'failed'; r.valid = false; r.message = `所属学院编号 ${college_code} 不存在`; }
      else {
        const byCode = db.prepare('SELECT id,name FROM majors WHERE college_id=? AND code=?').get(col.id, code);
        const byName = db.prepare('SELECT id,code FROM majors WHERE college_id=? AND name=?').get(col.id, name);
        if (byName && byName.code !== code) { r.action = 'conflict'; r.valid = false; r.message = `专业名称「${name}」已被编号 ${byName.code} 使用`; }
        else if (byCode) { r.action = byCode.name === name ? 'unchanged' : 'update'; r.target_id = byCode.id; }
      }
      r.normalized = { college_code, code, name, intro: U.str(rec.intro, 400, '专业介绍') };
    } else if (type === 'classes') {
      const college_code = U.reqStr(rec.college_code, 20, '所属学院编号').toUpperCase();
      const name = U.reqStr(rec.name, 60, '班级名称'); const grade = U.str(rec.grade, 20, '年级');
      const col = db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=?').get(schoolId, college_code);
      if (!col) { r.action = 'failed'; r.valid = false; r.message = `所属学院编号 ${college_code} 不存在`; }
      else {
        let majorId = null;
        if (rec.major_code) {
          const m = db.prepare('SELECT id FROM majors WHERE college_id=? AND code=?').get(col.id, String(rec.major_code).toUpperCase());
          if (!m) { r.action = 'failed'; r.valid = false; r.message = `专业编号 ${rec.major_code} 不存在`; }
          else majorId = m.id;
        }
        if (r.valid) {
          const ex = db.prepare('SELECT id,grade FROM classes WHERE college_id=? AND name=? AND coalesce(major_id,-1)=coalesce(?,-1)').get(col.id, name, majorId);
          if (ex) { r.action = (ex.grade || '') === grade ? 'unchanged' : 'update'; r.target_id = ex.id; }
        }
      }
      r.normalized = { college_code, major_code: rec.major_code ? String(rec.major_code).toUpperCase() : '', name, grade };
    } else if (type === 'org') {
      const college_code = U.reqStr(rec.college_code, 20, '学院编号').toUpperCase();
      const col = db.prepare('SELECT id,name FROM colleges WHERE school_id=? AND code=?').get(schoolId, college_code);
      if (!col) { r.action = 'failed'; r.valid = false; r.message = `学院编号 ${college_code} 不存在`; }
      else if (!rec.leader_email && !rec.admin_email && !rec.staff_emails) { r.action = 'failed'; r.valid = false; r.message = '请提供 leader_email / admin_email / staff_emails 中至少一项'; }
      const emails = [rec.leader_email, rec.admin_email, ...(Array.isArray(rec.staff_emails) ? rec.staff_emails : [])].filter(Boolean);
      for (const em of emails) {
        const u = db.prepare('SELECT id,school_id,status FROM users WHERE email=?').get(U.normEmail(em));
        if (!u || (u.school_id || 1) !== schoolId) { r.action = 'conflict'; r.valid = false; r.message = `人员 ${em} 不是本校账号`; break; }
        if (u.status !== 'active') { r.action = 'failed'; r.valid = false; r.message = `人员 ${em} 账号已停用`; break; }
      }
      r.normalized = { college_code, leader_email: rec.leader_email ? U.normEmail(rec.leader_email) : '', admin_email: rec.admin_email ? U.normEmail(rec.admin_email) : '', staff_emails: Array.isArray(rec.staff_emails) ? rec.staff_emails.map(U.normEmail) : [] };
    } else if (type === 'account_status') {
      const email = U.checkEmail(rec.email); const status = String(rec.status || '');
      if (!['active', 'disabled'].includes(status)) throw U.bad('账号状态只能为 active 或 disabled');
      const existing = db.prepare('SELECT id,school_id,status FROM users WHERE email=?').get(email);
      if (!existing) { r.action = 'failed'; r.valid = false; r.message = '账号不存在'; }
      else if ((existing.school_id || 1) !== schoolId) { r.action = 'conflict'; r.valid = false; r.message = '账号属于其他学校，禁止同步修改'; }
      else {
        const isPlatform = db.prepare("SELECT 1 FROM user_roles ur JOIN roles ro ON ro.id=ur.role_id WHERE ur.user_id=? AND ur.status='approved' AND ro.code='platform_admin'").get(existing.id) || db.prepare("SELECT 1 FROM role_assignments WHERE user_id=? AND role_code='platform_admin' AND status='active'").get(existing.id);
        if (isPlatform) { r.action = 'conflict'; r.valid = false; r.message = '禁止通过学校同步修改平台超级管理员账号'; }
        else { r.action = existing.status === status ? 'unchanged' : 'update'; r.target_id = existing.id; }
      }
      r.normalized = { email, status };
    }
  } catch (e) {
    r.action = 'failed'; r.valid = false; r.message = e.message || '数据格式无效';
  }
  return r;
}
function syncPreview(actor, schoolId, input = {}) {
  syncNeed(actor);
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const type = validateSyncType(input.sync_type);
  const records = parseRecords(input.records);
  const items = records.map((rec, i) => ({ ...previewItem(s.id, type, rec), index: i + 1, record: rec }));
  const summary = { total: items.length, create: 0, update: 0, unchanged: 0, conflict: 0, failed: 0 };
  for (const it of items) summary[it.action] = (summary[it.action] || 0) + 1;
  return { school_id: s.id, school_code: s.code, sync_type: type, sync_type_label: C.SYNC_TYPES[type], dry_run: true, summary, items };
}
function applySyncRecord(schoolId, type, rec, actorId) {
  if (type === 'users') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const ex = db.prepare('SELECT * FROM users WHERE email=?').get(n.email);
    if (ex) {
      const prof = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(ex.id) || {};
      const changed = (ex.name !== n.name) || (n.student_no && n.student_no !== (prof.student_no || '')) || (n.college && n.college !== (prof.college || '')) || (n.major && n.major !== (prof.major || '')) || (n.class_name && n.class_name !== (prof.class_name || '')) || (n.grade && n.grade !== (prof.grade || '')) || (n.status && n.status !== ex.status);
      if (!changed) return { action: 'unchanged', target_id: ex.id };
      db.prepare("UPDATE users SET name=?, status=?, updated_at=datetime('now') WHERE id=?").run(n.name, n.status || ex.status, ex.id);
      const collegeRow = n.college ? db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(schoolId, n.college) : null;
      db.prepare("INSERT INTO user_profiles(user_id,verify_status,school_id) VALUES (?, '待核验', ?) ON CONFLICT(user_id) DO UPDATE SET updated_at=datetime('now')").run(ex.id, schoolId);
      db.prepare(`UPDATE user_profiles SET student_no=coalesce(?,student_no), college=coalesce(?,college), college_id=coalesce(?,college_id), major=coalesce(?,major), class_name=coalesce(?,class_name), grade=coalesce(?,grade), updated_at=datetime('now') WHERE user_id=?`)
        .run(n.student_no || null, n.college || null, collegeRow ? collegeRow.id : null, n.major || null, n.class_name || null, n.grade || null, ex.id);
      return { action: 'updated', target_id: ex.id };
    }
    const info = db.prepare('INSERT INTO users(email,password_hash,name,email_verified_at,school_id,status) VALUES (?,?,?,?,?,?)')
      .run(n.email, hashPassword(require('node:crypto').randomBytes(12).toString('hex') + 'a1'), n.name, now(), schoolId, n.status || 'active');
    const uid = Number(info.lastInsertRowid);
    const collegeRow = n.college ? db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(schoolId, n.college) : null;
    db.prepare("INSERT INTO user_profiles(user_id,student_no,college,college_id,major,class_name,grade,verify_status,school_id) VALUES (?,?,?,?,?,?,?,'待核验',?)")
      .run(uid, n.student_no || null, n.college || null, collegeRow ? collegeRow.id : null, n.major || null, n.class_name || null, n.grade || null, schoolId);
    const role = db.prepare("SELECT id FROM roles WHERE code='student'").get();
    db.prepare("INSERT OR IGNORE INTO user_roles(user_id,role_id,status,apply_note,review_note) VALUES (?,?,'approved','数据同步','数据同步创建')").run(uid, role.id);
    db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(uid);
    return { action: 'created', target_id: uid };
  }
  if (type === 'teachers') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const col = n.college ? db.prepare('SELECT id,name FROM colleges WHERE school_id=? AND name=?').get(schoolId, n.college) : null;
    let ex = db.prepare('SELECT * FROM users WHERE email=?').get(n.email);
    let changed = true, uid;
    if (ex) {
      uid = ex.id;
      changed = ex.name !== n.name;
      if (changed) db.prepare("UPDATE users SET name=?, updated_at=datetime('now') WHERE id=?").run(n.name, uid);
      const prof = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(uid) || {};
      if (n.college && prof.college !== n.college) { db.prepare("UPDATE user_profiles SET college=?, college_id=?, updated_at=datetime('now') WHERE user_id=?").run(n.college, col ? col.id : null, uid); changed = true; }
      if (n.title && prof.title !== n.title) { db.prepare("UPDATE user_profiles SET title=?, updated_at=datetime('now') WHERE user_id=?").run(n.title, uid); changed = true; }
    } else {
      const info = db.prepare('INSERT INTO users(email,password_hash,name,email_verified_at,school_id) VALUES (?,?,?,?,?)').run(n.email, hashPassword(require('node:crypto').randomBytes(12).toString('hex') + 'a1'), n.name, now(), schoolId);
      uid = Number(info.lastInsertRowid);
      db.prepare("INSERT INTO user_profiles(user_id,college,college_id,title,verify_status,school_id) VALUES (?,?,?,?,'待核验',?)").run(uid, n.college || null, col ? col.id : null, n.title || null, schoolId);
      db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(uid);
    }
    const role = db.prepare("SELECT id FROM roles WHERE code='teacher'").get();
    const has = db.prepare("SELECT status FROM user_roles WHERE user_id=? AND role_id=?").get(uid, role.id);
    if (!has || has.status !== 'approved') {
      db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','数据同步',?,?, '数据同步授予')
        ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', reviewed_by=excluded.reviewed_by, reviewed_at=datetime('now'), review_note='数据同步授予'`).run(uid, role.id, actorId, now());
      changed = true;
    }
    const ra = db.prepare("SELECT id FROM role_assignments WHERE user_id=? AND school_id=? AND role_code='teacher' AND college_id IS NULL").get(uid, schoolId);
    if (!ra) {
      db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,'teacher','school',NULL,'active',?,'数据同步授予')").run(schoolId, uid, actorId);
      changed = true;
    }
    return { action: changed ? (ex ? 'updated' : 'created') : 'unchanged', target_id: uid };
  }
  if (type === 'colleges') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const ex = db.prepare('SELECT * FROM colleges WHERE school_id=? AND code=?').get(schoolId, n.code);
    if (ex) {
      if (ex.name === n.name && (!n.short_name || ex.short_name === n.short_name)) return { action: 'unchanged', target_id: ex.id };
      db.prepare("UPDATE colleges SET name=?, short_name=coalesce(nullif(?,''),short_name), intro=coalesce(nullif(?,''),intro), updated_at=datetime('now') WHERE id=?").run(n.name, n.short_name || '', n.intro || '', ex.id);
      if (ex.name !== n.name) db.prepare('UPDATE user_profiles SET college=? WHERE school_id=? AND college_id=?').run(n.name, schoolId, ex.id);
      return { action: 'updated', target_id: ex.id };
    }
    const info = db.prepare("INSERT INTO colleges(school_id,code,name,short_name,intro,status) VALUES (?,?,?,?,?,'active')").run(schoolId, n.code, n.name, n.short_name || null, n.intro || null);
    return { action: 'created', target_id: Number(info.lastInsertRowid) };
  }
  if (type === 'majors') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const col = db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=?').get(schoolId, n.college_code);
    if (!col) throw new Error('所属学院不存在');
    const ex = db.prepare('SELECT * FROM majors WHERE college_id=? AND code=?').get(col.id, n.code);
    if (ex) {
      if (ex.name === n.name) return { action: 'unchanged', target_id: ex.id };
      db.prepare("UPDATE majors SET name=?, intro=coalesce(nullif(?,''),intro), updated_at=datetime('now') WHERE id=?").run(n.name, n.intro || '', ex.id);
      db.prepare('UPDATE user_profiles SET major=? WHERE college_id=? AND major=?').run(n.name, col.id, ex.name);
      return { action: 'updated', target_id: ex.id };
    }
    const info = db.prepare("INSERT INTO majors(school_id,college_id,code,name,intro,status) VALUES (?,?,?,?,?,'active')").run(schoolId, col.id, n.code, n.name, n.intro || null);
    return { action: 'created', target_id: Number(info.lastInsertRowid) };
  }
  if (type === 'classes') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const col = db.prepare('SELECT id FROM colleges WHERE school_id=? AND code=?').get(schoolId, n.college_code);
    let majorId = null;
    if (n.major_code) { const m = db.prepare('SELECT id FROM majors WHERE college_id=? AND code=?').get(col.id, n.major_code); if (m) majorId = m.id; }
    const ex = db.prepare('SELECT * FROM classes WHERE college_id=? AND name=? AND coalesce(major_id,-1)=coalesce(?,-1)').get(col.id, n.name, majorId);
    if (ex) {
      if ((ex.grade || '') === n.grade) return { action: 'unchanged', target_id: ex.id };
      db.prepare("UPDATE classes SET grade=? WHERE id=?").run(n.grade || null, ex.id);
      return { action: 'updated', target_id: ex.id };
    }
    const info = db.prepare("INSERT INTO classes(school_id,college_id,major_id,name,grade,status) VALUES (?,?,?,?,?,'active')").run(schoolId, col.id, majorId, n.name, n.grade || null);
    return { action: 'created', target_id: Number(info.lastInsertRowid) };
  }
  if (type === 'org') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const col = db.prepare('SELECT * FROM colleges WHERE school_id=? AND code=?').get(schoolId, n.college_code);
    const doAssign = (email, typeCode, title) => {
      const u = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      const roleCode = { leader: 'college_leader', admin: 'college_admin', staff: 'college_staff' }[typeCode];
      const role = db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode);
      const om = db.prepare("SELECT id FROM organization_members WHERE college_id=? AND user_id=? AND member_type=?").get(col.id, u.id, typeCode);
      if (om) db.prepare("UPDATE organization_members SET status='active', title=coalesce(?,title), updated_at=datetime('now') WHERE id=?").run(title, om.id);
      else db.prepare("INSERT INTO organization_members(school_id,college_id,user_id,member_type,title,status,created_by) VALUES (?,?,?,?,?,'active',?)").run(schoolId, col.id, u.id, typeCode, title, actorId);
      const ra = db.prepare('SELECT id FROM role_assignments WHERE user_id=? AND role_code=? AND college_id=?').get(u.id, roleCode, col.id);
      if (ra) db.prepare("UPDATE role_assignments SET status='active', scope_type='college', granted_by=?, granted_at=datetime('now'), revoked_by=NULL, revoked_at=NULL WHERE id=?").run(actorId, ra.id);
      else db.prepare("INSERT INTO role_assignments(school_id,user_id,role_code,scope_type,college_id,status,granted_by,note) VALUES (?,?,?,'college',?,'active',?,'数据同步组织架构')").run(schoolId, u.id, roleCode, col.id, actorId);
      if (role) db.prepare(`INSERT INTO user_roles(user_id,role_id,status,apply_note,scope_college,reviewed_by,reviewed_at,review_note) VALUES (?,?,'approved','数据同步组织架构',?,?,?, '数据同步组织架构')
        ON CONFLICT(user_id,role_id) DO UPDATE SET status='approved', scope_college=excluded.scope_college, reviewed_by=excluded.reviewed_by, reviewed_at=datetime('now'), review_note=excluded.review_note`).run(u.id, role.id, col.name, actorId, now());
    };
    if (n.leader_email) doAssign(n.leader_email, 'leader', '数据同步');
    if (n.admin_email) doAssign(n.admin_email, 'admin', '数据同步');
    for (const em of n.staff_emails) doAssign(em, 'staff', '数据同步');
    return { action: 'updated', target_id: col.id };
  }
  if (type === 'account_status') {
    const p = previewItem(schoolId, type, rec);
    if (!p.valid) throw new Error(p.message || '数据无效');
    const n = p.normalized;
    const ex = db.prepare('SELECT id,status FROM users WHERE email=?').get(n.email);
    if (!ex) throw new Error('账号不存在');
    if (ex.status === n.status) return { action: 'unchanged', target_id: ex.id };
    db.prepare("UPDATE users SET status=?, updated_at=datetime('now') WHERE id=?").run(n.status, ex.id);
    if (n.status === 'disabled') {
      try { require('./auth.cjs').destroyUserSessions(ex.id); } catch {}
    }
    return { action: 'updated', target_id: ex.id };
  }
  throw new Error('不支持的同步类型');
}
function executeSync(actor, schoolId, { sync_type, records, mode = 'manual', retryOf = null, idempotency_key = '' }, ip = '') {
  const s = TEN.getSchool(schoolId);
  if (!s) throw U.notFound('学校不存在');
  const type = validateSyncType(sync_type);
  const recs = parseRecords(records);
  const idem = U.str(idempotency_key, 100, '幂等键');
  if (idem) {
    const ex = db.prepare('SELECT * FROM school_sync_jobs WHERE school_id=? AND idempotency_key=?').get(s.id, idem);
    if (ex) return { ...formatJob(ex), idempotent_replay: true };
  }
  const nowStr = now();
  const info = db.prepare('INSERT INTO school_sync_jobs(school_id,sync_type,mode,status,total,started_at,payload_json,retry_of,idempotency_key,created_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(s.id, type, mode, 'running', recs.length, nowStr, JSON.stringify(recs), retryOf, idem || null, actor.id || null);
  const jobId = Number(info.lastInsertRowid);
  const items = [];
  let success = 0, failed = 0, skipped = 0, conflict = 0;
  recs.forEach((rec, i) => {
    try {
      const preview = previewItem(s.id, type, rec);
      if (preview.action === 'conflict') {
        conflict++; failed++;
        items.push({ index: i + 1, input: rec, action: 'conflict', ok: false, message: preview.message });
        return;
      }
      if (preview.action === 'failed') {
        failed++;
        items.push({ index: i + 1, input: rec, action: 'failed', ok: false, message: preview.message });
        return;
      }
      const res = tx(() => applySyncRecord(s.id, type, rec, actor.id || null));
      if (res.action === 'unchanged') success++;
      else success++;
      items.push({ index: i + 1, input: rec, action: res.action, ok: true, target_id: res.target_id, message: res.action === 'created' ? '已创建' : res.action === 'updated' ? '已更新' : '数据一致，已跳过写入（幂等）' });
    } catch (e) {
      failed++;
      items.push({ index: i + 1, input: rec, action: 'failed', ok: false, message: e.message || '同步失败' });
    }
  });
  const status = failed === 0 ? 'completed' : (success > 0 ? 'partial' : 'failed');
  const summary = { total: recs.length, created: items.filter(x => x.action === 'created').length, updated: items.filter(x => x.action === 'updated').length, unchanged: items.filter(x => x.action === 'unchanged').length, conflict, failed: items.filter(x => x.action === 'failed').length + conflict };
  const result = { summary, items };
  db.prepare('UPDATE school_sync_jobs SET status=?, success_count=?, failed_count=?, skipped_count=?, conflict_count=?, finished_at=?, result_json=?, error_message=? WHERE id=?')
    .run(status, success, failed, skipped, conflict, now(), JSON.stringify(result), failed ? (items.find(x => !x.ok) || {}).message || '部分记录同步失败' : null, jobId);
  try {
    writeAudit({ actor, action: 'sync_job_completed', targetType: 'school_sync_job', targetId: jobId, newState: status, detail: `${C.SYNC_TYPES[type]}（${mode}）：共 ${recs.length} 条，成功 ${success}，失败 ${failed}，冲突 ${conflict}`, ip, schoolId: s.id });
  } catch {}
  return formatJob(db.prepare('SELECT * FROM school_sync_jobs WHERE id=?').get(jobId), true);
}
function formatJob(row, withItems = false) {
  if (!row) return null;
  let result = U.jsonParse(row.result_json || 'null', null);
  const out = {
    id: row.id, school_id: row.school_id, sync_type: row.sync_type, sync_type_label: C.SYNC_TYPES[row.sync_type] || row.sync_type,
    mode: row.mode, status: row.status, total: row.total, success_count: row.success_count, failed_count: row.failed_count,
    skipped_count: row.skipped_count, conflict_count: row.conflict_count, started_at: row.started_at, finished_at: row.finished_at,
    error_message: row.error_message || '', retry_of: row.retry_of, idempotency_key: row.idempotency_key || '', created_at: row.created_at,
    summary: result ? result.summary : null
  };
  if (withItems) out.items = result ? result.items : [];
  return out;
}
function syncRun(actor, schoolId, input = {}, ip = '') {
  syncNeed(actor);
  return executeSync(actor, schoolId, { sync_type: input.sync_type, records: input.records, mode: 'manual', idempotency_key: input.idempotency_key || '' }, ip);
}
function syncJobs(actor, params = {}) {
  syncNeed(actor);
  const q = params.get ? params : new URLSearchParams(params);
  const where = [], args = [];
  if (q.get('school_id')) { where.push('j.school_id=?'); args.push(Number(q.get('school_id'))); }
  if (q.get('status')) { where.push('j.status=?'); args.push(q.get('status')); }
  if (q.get('sync_type')) { where.push('j.sync_type=?'); args.push(q.get('sync_type')); }
  const rows = db.prepare(`SELECT j.*, s.name school_name, s.code school_code FROM school_sync_jobs j JOIN schools s ON s.id=j.school_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY j.id DESC LIMIT 200`).all(...args);
  return { rows: rows.map(r => ({ ...formatJob(r), school_name: r.school_name, school_code: r.school_code })) };
}
function syncJobDetail(actor, jobId) {
  syncNeed(actor);
  const r = db.prepare('SELECT j.*, s.name school_name, s.code school_code FROM school_sync_jobs j JOIN schools s ON s.id=j.school_id WHERE j.id=?').get(Number(jobId));
  if (!r) throw U.notFound('同步任务不存在');
  return { ...formatJob(r, true), school_name: r.school_name, school_code: r.school_code };
}
function syncRetry(actor, jobId, ip = '') {
  syncNeed(actor);
  const j = db.prepare('SELECT * FROM school_sync_jobs WHERE id=?').get(Number(jobId));
  if (!j) throw U.notFound('同步任务不存在');
  const payload = U.jsonParse(j.payload_json || '[]', []);
  return executeSync(actor, j.school_id, { sync_type: j.sync_type, records: payload, mode: 'retry', retryOf: j.id }, ip);
}
function schedulesList(actor, params = {}) {
  syncNeed(actor);
  const q = params.get ? params : new URLSearchParams(params);
  const where = [], args = [];
  if (q.get('school_id')) { where.push('sc.school_id=?'); args.push(Number(q.get('school_id'))); }
  const rows = db.prepare(`SELECT sc.*, s.name school_name, s.code school_code FROM school_sync_schedules sc JOIN schools s ON s.id=sc.school_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY sc.id DESC`).all(...args);
  return { rows: rows.map(r => ({ ...r, sync_type_label: C.SYNC_TYPES[r.sync_type] || r.sync_type, records: U.jsonParse(r.records_json || '[]', []), enabled: Boolean(r.enabled), records_json: undefined })) };
}
function scheduleSave(actor, input = {}, scheduleId = null, ip = '') {
  syncNeed(actor);
  const ex = scheduleId ? db.prepare('SELECT * FROM school_sync_schedules WHERE id=?').get(Number(scheduleId)) : null;
  if (scheduleId && !ex) throw U.notFound('定时同步任务不存在');
  const school = TEN.getSchool(input.school_id !== undefined ? input.school_id : (ex ? ex.school_id : null));
  if (!school) throw U.notFound('学校不存在');
  const type = validateSyncType(input.sync_type || (ex ? ex.sync_type : 'users'));
  const records = input.records !== undefined ? parseRecords(input.records) : (ex ? U.jsonParse(ex.records_json || '[]', []) : []);
  const interval = intRange(input.interval_minutes === undefined ? (ex ? ex.interval_minutes : 1440) : input.interval_minutes, 5, 43200, '同步间隔（分钟）');
  const enabled = input.enabled === undefined ? (ex ? ex.enabled : 1) : (input.enabled ? 1 : 0);
  const next = new Date(Date.now() + interval * 60000).toISOString().replace('T', ' ').slice(0, 19);
  if (ex) {
    db.prepare("UPDATE school_sync_schedules SET school_id=?, sync_type=?, records_json=?, interval_minutes=?, enabled=?, next_run_at=?, updated_at=datetime('now') WHERE id=?").run(school.id, type, JSON.stringify(records), interval, enabled, enabled ? next : null, ex.id);
    writeAudit({ actor, action: 'sync_schedule_updated', targetType: 'school_sync_schedule', targetId: ex.id, detail: JSON.stringify({ school_id: school.id, sync_type: type, interval_minutes: interval, enabled }), ip, schoolId: school.id });
    return { ok: true, id: ex.id };
  }
  const info = db.prepare('INSERT INTO school_sync_schedules(school_id,sync_type,records_json,interval_minutes,enabled,next_run_at,created_by) VALUES (?,?,?,?,?,?,?)')
    .run(school.id, type, JSON.stringify(records), interval, enabled, enabled ? next : null, actor.id || null);
  const id = Number(info.lastInsertRowid);
  writeAudit({ actor, action: 'sync_schedule_created', targetType: 'school_sync_schedule', targetId: id, detail: JSON.stringify({ school_id: school.id, sync_type: type, interval_minutes: interval, enabled }), ip, schoolId: school.id });
  return { ok: true, id, next_run_at: enabled ? next : null };
}
function scheduleDelete(actor, scheduleId, ip = '') {
  syncNeed(actor);
  const ex = db.prepare('SELECT * FROM school_sync_schedules WHERE id=?').get(Number(scheduleId));
  if (!ex) throw U.notFound('定时同步任务不存在');
  db.prepare('DELETE FROM school_sync_schedules WHERE id=?').run(ex.id);
  writeAudit({ actor, action: 'sync_schedule_deleted', targetType: 'school_sync_schedule', targetId: ex.id, detail: JSON.stringify({ school_id: ex.school_id, sync_type: ex.sync_type }), ip, schoolId: ex.school_id });
  return { ok: true };
}
function scheduleRunNow(actor, scheduleId, ip = '') {
  syncNeed(actor);
  const ex = db.prepare('SELECT * FROM school_sync_schedules WHERE id=?').get(Number(scheduleId));
  if (!ex) throw U.notFound('定时同步任务不存在');
  const records = U.jsonParse(ex.records_json || '[]', []);
  const job = executeSync(actor, ex.school_id, { sync_type: ex.sync_type, records, mode: 'manual' }, ip);
  const next = new Date(Date.now() + ex.interval_minutes * 60000).toISOString().replace('T', ' ').slice(0, 19);
  db.prepare("UPDATE school_sync_schedules SET last_run_at=datetime('now'), next_run_at=? WHERE id=?").run(next, ex.id);
  return { ok: true, job, next_run_at: next };
}
function runDueSchedules() {
  const due = db.prepare("SELECT * FROM school_sync_schedules WHERE enabled=1 AND (next_run_at IS NULL OR next_run_at<=datetime('now'))").all();
  let ran = 0;
  for (const sc of due) {
    try {
      const actor = { id: null, roles: ['system'], permissions: ['sync.manage'], school_id: sc.school_id };
      const records = U.jsonParse(sc.records_json || '[]', []);
      if (Array.isArray(records) && records.length) executeSync(actor, sc.school_id, { sync_type: sc.sync_type, records, mode: 'scheduled' });
      const next = new Date(Date.now() + sc.interval_minutes * 60000).toISOString().replace('T', ' ').slice(0, 19);
      db.prepare("UPDATE school_sync_schedules SET last_run_at=datetime('now'), next_run_at=? WHERE id=?").run(next, sc.id);
      ran++;
    } catch (e) { /* 单个定时任务失败不影响其它学校 */ }
  }
  return { ran };
}
function platformAuditLogs(actor, params = {}) {
  need(actor, 'platform.manage', 'platform.stats');
  const q = params.get ? params : new URLSearchParams(params);
  const where = [], args = [];
  if (q.get('school_id')) { where.push('a.school_id=?'); args.push(Number(q.get('school_id'))); }
  if (q.get('action')) { where.push('a.action LIKE ?'); args.push('%' + q.get('action') + '%'); }
  if (q.get('module')) { where.push('a.module=?'); args.push(q.get('module')); }
  where.push("(a.module='platform' OR a.action LIKE 'platform_%' OR a.action LIKE 'license_%' OR a.action LIKE 'module_%' OR a.action LIKE 'sync_%' OR a.action LIKE 'domain_%' OR a.action LIKE 'authconfig_%')");
  const rows = db.prepare(`SELECT a.id, a.actor_user_id, a.actor_role, a.action, a.target_type, a.target_id, a.old_state, a.new_state, a.detail, a.result, a.school_id, a.created_at, u.name actor_name, s.name school_name
    FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN schools s ON s.id=a.school_id WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT 200`).all(...args);
  return { rows };
}

module.exports = {
  overview, stats, settingsGet, settingsUpdate, loginsTrend,
  listSchools, getSchoolDetail, createSchool, updateSchool, setSchoolStatus, listAdmins, assignAdmin, removeAdmin,
  onboardingState, syncOnboardingAuto,
  domainList, domainAdd, domainVerify, domainDelete, domainSetPrimary,
  listLicenses, createLicense, updateLicense, transitionLicense, licenseHistory, exportLicenses,
  modulesGet, modulesSet,
  authConfigsGet, authConfigSave,
  syncPreview, syncRun, syncJobs, syncJobDetail, syncRetry, schedulesList, scheduleSave, scheduleDelete, scheduleRunNow, runDueSchedules,
  platformAuditLogs
};