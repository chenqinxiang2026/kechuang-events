// V7.0 多租户上下文：学校识别（路径 / 已验证域名 / 登录态）、软件授权、功能模块、加密与租户统计
const crypto = require('node:crypto');
const fs = require('node:fs');
const { db, now } = require('./db.cjs');
const C = require('./constants.cjs');
const U = require('./util.cjs');
const { writeAudit } = require('./audit.cjs');

const PLATFORM_DEFAULTS = {
  platform_name: '广东科技学院·高校科创赛事软件平台',
  base_domain: process.env.PLATFORM_BASE_DOMAIN || 'kc.example.com',
  support_email: '',
  default_trial_days: 30,
  license_expiring_days: 30
};
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

/* ---------------- 平台设置 ---------------- */
function rawSetting(key) {
  const row = db.prepare('SELECT setting_value FROM platform_settings WHERE setting_key=?').get(key);
  if (!row) return undefined;
  try { return JSON.parse(row.setting_value); } catch { return row.setting_value; }
}
function setRawSetting(key, value, userId = null) {
  db.prepare(`INSERT INTO platform_settings(setting_key,setting_value,updated_by,updated_at) VALUES (?,?,?,datetime('now'))
    ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_by=excluded.updated_by, updated_at=datetime('now')`)
    .run(key, JSON.stringify(value), userId);
}
function getPlatformSettings() {
  const out = { ...PLATFORM_DEFAULTS };
  for (const k of Object.keys(PLATFORM_DEFAULTS)) {
    const v = rawSetting(k);
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  }
  out.default_trial_days = Number(out.default_trial_days) || 30;
  out.license_expiring_days = Number(out.license_expiring_days) || 30;
  return out;
}
function baseDomain() { return String(getPlatformSettings().base_domain || PLATFORM_DEFAULTS.base_domain).toLowerCase().replace(/^\.+|\.+$/g, ''); }
function platformName() { return String(getPlatformSettings().platform_name || PLATFORM_DEFAULTS.platform_name); }

/* ---------------- 学校与品牌 ---------------- */
function isPlatformAdmin(user) { return Boolean(user && user.roles && user.roles.includes('platform_admin')); }
function isSchoolAdmin(user) { return Boolean(user && user.roles && user.roles.includes('school_admin')); }
function getSchool(id) { return db.prepare('SELECT * FROM schools WHERE id=?').get(Number(id)); }
function getSchoolByCode(code) { return db.prepare('SELECT * FROM schools WHERE upper(code)=upper(?)').get(String(code || '').trim()); }
function defaultSchool() { return db.prepare('SELECT * FROM schools WHERE is_default=1 ORDER BY id LIMIT 1').get() || db.prepare('SELECT * FROM schools ORDER BY id LIMIT 1').get(); }
function defaultSchoolId() { const s = defaultSchool(); return s ? s.id : 1; }
function schoolEntryPath(school) { return '/s/' + String(school.code || '').toLowerCase(); }
function schoolSubdomain(school) { return (String(school.code || '').toLowerCase() + '.' + baseDomain()).toLowerCase(); }

function defaultBranding() {
  return {
    english_name: '', platform_name: '', logo_stored: '', logo_mime: '', logo_url: '',
    primary_color: '#2452d6', secondary_color: '#12b5a5', hero_title: '', hero_subtitle: '', footer_text: '',
    homepage: {}, updated_by: null, updated_at: null
  };
}
function getBranding(schoolId) {
  const s = getSchool(schoolId);
  if (!s) return null;
  const row = db.prepare('SELECT * FROM school_branding WHERE school_id=?').get(Number(schoolId));
  const base = { ...defaultBranding(), ...(row || {}) };
  const homepage = U.jsonParse(base.homepage_json || '{}', {});
  const logoUrl = base.logo_stored ? `/api/public/schools/${encodeURIComponent(s.code)}/logo?v=${encodeURIComponent(String(base.updated_at || '').replace(/[^0-9]/g, ''))}` : (base.logo_url || '');
  return {
    school_id: s.id, code: s.code, name: s.name, short_name: s.short_name || '', region: s.region || '',
    intro: s.intro || '', contact_email: s.contact_email || '', contact_phone: s.contact_phone || '',
    english_name: base.english_name || '', platform_name: base.platform_name || '', logo_url: logoUrl, logo_stored: base.logo_stored || '', logo_mime: base.logo_mime || '',
    primary_color: base.primary_color || '#2452d6', secondary_color: base.secondary_color || '#12b5a5',
    hero_title: base.hero_title || '', hero_subtitle: base.hero_subtitle || '', footer_text: base.footer_text || '',
    homepage, updated_by: base.updated_by, updated_at: base.updated_at,
    entry_path: schoolEntryPath(s), subdomain: schoolSubdomain(s)
  };
}

/* ---------------- 软件授权（只读计算 + 判定） ---------------- */
function decorateLicense(lic) {
  if (!lic) return null;
  const today = U.todayCN();
  const expDays = Number(getPlatformSettings().license_expiring_days) || 30;
  let eff = lic.status;
  let daysLeft = null;
  if (lic.end_date) {
    const d1 = Date.parse(today + 'T00:00:00Z'), d2 = Date.parse(lic.end_date + 'T00:00:00Z');
    daysLeft = Math.floor((d2 - d1) / 86400000);
  }
  if (lic.status === 'active') {
    if (lic.start_date && lic.start_date > today) eff = 'pending';
    else if (daysLeft !== null && daysLeft < 0) eff = 'expired';
    else if (daysLeft !== null && daysLeft <= expDays) eff = 'expiring';
    else eff = 'active';
  }
  return {
    id: lic.id, license_no: lic.license_no, school_id: lic.school_id, license_type: lic.license_type,
    license_type_label: C.LICENSE_TYPES[lic.license_type] || lic.license_type,
    start_date: lic.start_date, end_date: lic.end_date, stored_status: lic.status,
    effective_status: eff, status_label: C.LICENSE_STATUS[eff] || eff, days_left: daysLeft,
    feature_scope: U.jsonParse(lic.feature_scope || '[]', []),
    max_users: lic.max_users || 0, max_colleges: lic.max_colleges || 0, note: lic.note || '',
    created_by: lic.created_by, created_at: lic.created_at, updated_at: lic.updated_at
  };
}
function licenseRows(schoolId) { return db.prepare('SELECT * FROM school_licenses WHERE school_id=? ORDER BY id DESC').all(Number(schoolId)); }
// 学校只要存在授权记录，就必须持有有效授权；历史遗留（从未配置过授权的学校）按兼容放行
function effectiveLicense(schoolId) {
  const rows = licenseRows(schoolId);
  if (!rows.length) return null;
  const cur = rows.find(r => r.status !== 'terminated') || rows[0];
  return decorateLicense(cur);
}
function licenseState(schoolId) {
  const rows = licenseRows(schoolId);
  if (!rows.length) return { has_license: false, ok: true, legacy: true, status: 'legacy', license: null };
  const lic = effectiveLicense(schoolId);
  const ok = Boolean(lic && ['active', 'expiring'].includes(lic.effective_status));
  return { has_license: true, ok, legacy: false, status: lic.effective_status, license: lic };
}
function assertLicense(schoolId) {
  const st = licenseState(schoolId);
  if (!st.ok) {
    const label = C.LICENSE_STATUS[st.status] || st.status;
    throw new U.HttpError(403, `当前学校软件授权状态为「${label}」，该功能暂不可用，请联系平台管理员处理授权`, { code: 'LICENSE_INACTIVE', license_status: st.status });
  }
  return st;
}
function assertUserLimit(schoolId) {
  const st = licenseState(schoolId);
  if (!st.license) return;
  const max = Number(st.license.max_users) || 0;
  if (max > 0) {
    const n = db.prepare('SELECT count(*) n FROM users WHERE school_id=?').get(Number(schoolId)).n;
    if (n >= max) throw new U.HttpError(403, `已达到授权用户数量上限（${max} 人），无法继续新增用户`, { code: 'LICENSE_LIMIT', limit: 'users', max });
  }
}
function assertCollegeLimit(schoolId) {
  const st = licenseState(schoolId);
  if (!st.license) return;
  const max = Number(st.license.max_colleges) || 0;
  if (max > 0) {
    const n = db.prepare('SELECT count(*) n FROM colleges WHERE school_id=?').get(Number(schoolId)).n;
    if (n >= max) throw new U.HttpError(403, `已达到授权学院数量上限（${max} 个），无法继续新增学院`, { code: 'LICENSE_LIMIT', limit: 'colleges', max });
  }
}

/* ---------------- 学校功能模块授权 ---------------- */
function moduleRows(schoolId) {
  const rows = db.prepare('SELECT module_code, enabled, granted_by, updated_at FROM school_modules WHERE school_id=?').all(Number(schoolId));
  return Object.fromEntries(rows.map(r => [r.module_code, r]));
}
function modulesForSchool(schoolId) {
  const st = licenseState(schoolId);
  const scope = st.license && Array.isArray(st.license.feature_scope) ? st.license.feature_scope : [];
  const scopeAll = !scope.length || scope.includes('all');
  const rows = moduleRows(schoolId);
  return C.SCHOOL_MODULES.map(([code, name]) => {
    const row = rows[code];
    const granted = row ? Boolean(row.enabled) : true;
    const scopeAllowed = scopeAll || scope.includes(code);
    return {
      code, name,
      enabled: Boolean(st.ok && granted && scopeAllowed),
      granted, scope_allowed: scopeAllowed, license_ok: st.ok,
      updated_at: row ? row.updated_at : null
    };
  });
}
function moduleEnabled(schoolId, code) {
  if (!schoolId) return true;
  const item = modulesForSchool(schoolId).find(m => m.code === code);
  return item ? item.enabled : true;
}
function assertModule(schoolId, code) {
  if (!moduleEnabled(schoolId, code)) {
    const name = (C.SCHOOL_MODULES.find(m => m[0] === code) || [code, code])[1];
    throw new U.HttpError(403, `学校尚未获得功能模块「${name}」授权，无法使用该功能`, { code: 'MODULE_DISABLED', module: code });
  }
}

/* ---------------- 租户解析（只信 Host / 路径 / 登录态，不信前端传来的 school_id） ---------------- */
function normalizeHost(host) { return String(host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '').replace(/\.+$/, ''); }
function findPublicSchoolByHost(host) {
  const h = normalizeHost(host);
  if (!h) return null;
  const row = db.prepare("SELECT s.* FROM school_domains d JOIN schools s ON s.id=d.school_id WHERE lower(d.domain)=? AND d.status='verified' AND d.verified_at IS NOT NULL LIMIT 1").get(h);
  if (row) return row.status === 'active' ? row : null;
  const bd = baseDomain();
  if (bd && h.endsWith('.' + bd)) {
    const code = h.slice(0, -(bd.length + 1)).split('.')[0];
    if (code && !code.includes('.')) {
      const s = getSchoolByCode(code);
      if (s && s.status === 'active') return s;
    }
  }
  return null;
}
// 供公开页面/公开接口识别访问域名对应的学校；普通主域（127.0.0.1/localhost 等）不匹配任何学校
function resolveRequestTenant(req, pathname = '', query = null) {
  const byHost = findPublicSchoolByHost(req.headers.host);
  if (byHost) return { school: byHost, source: 'host' };
  if (pathname) {
    const m = /^\/s\/([A-Za-z0-9_-]{2,20})(?:\/|$)/.exec(pathname);
    if (m) {
      const s = getSchoolByCode(m[1]);
      if (s && s.status === 'active') return { school: s, source: 'path' };
      return { school: null, source: 'path', invalid: true };
    }
  }
  if (query && (query.get('school_code') || query.get('school'))) {
    const s = getSchoolByCode(query.get('school_code') || query.get('school'));
    if (s && s.status === 'active') return { school: s, source: 'query' };
  }
  return { school: null, source: 'none' };
}

/* ---------------- 敏感配置加密（AES-256-GCM，密钥来自环境变量） ---------------- */
function secretKey() {
  const raw = process.env.V7_SECRET_KEY || process.env.VERIFY_PEPPER || 'kechuang-events-v7-local-secret-key';
  return crypto.createHash('sha256').update(String(raw)).digest();
}
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v7enc:' + Buffer.concat([iv, tag, enc]).toString('base64');
}
function decryptSecret(stored) {
  const s = String(stored || '');
  if (!s.startsWith('v7enc:')) return '';
  try {
    const buf = Buffer.from(s.slice(6), 'base64');
    const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), enc = buf.subarray(28);
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch { return ''; }
}
function clearSensitive() { /* 占位：secret 只在保存时加密写入，任何接口都不回显 */ }

/* ---------------- 学校使用量（平台统计 / 学校概览，均基于真实数据库） ---------------- */
function storageBytesForSchool(schoolId) {
  const sid = Number(schoolId);
  const names = new Set();
  try { db.prepare('SELECT logo_stored s FROM school_branding WHERE school_id=? AND logo_stored IS NOT NULL').all(sid).forEach(r => names.add(r.s)); } catch {}
  try { db.prepare('SELECT attachment_stored s FROM announcements WHERE school_id=? AND attachment_stored IS NOT NULL').all(sid).forEach(r => names.add(r.s)); } catch {}
  try { db.prepare('SELECT ra.stored_name s FROM registration_attachments ra JOIN competition_registrations r ON r.id=ra.registration_id WHERE r.school_id=? OR ra.school_id=?').all(sid, sid).forEach(r => names.add(r.s)); } catch {}
  try { db.prepare('SELECT gr.stored_name s FROM guidance_records gr JOIN teacher_guidance g ON g.id=gr.guidance_id JOIN user_profiles p ON p.user_id=g.teacher_user_id WHERE p.school_id=? AND gr.stored_name IS NOT NULL').all(sid).forEach(r => names.add(r.s)); } catch {}
  try { db.prepare('SELECT certificate_stored s FROM awards WHERE school_id=? AND certificate_stored IS NOT NULL').all(sid).forEach(r => names.add(r.s)); } catch {}
  let total = 0;
  for (const n of names) { try { const p = require('./storage.cjs').resolveSafe(n); if (fs.existsSync(p)) total += fs.statSync(p).size; } catch {} }
  return total;
}
function statsForSchool(schoolId) {
  const sid = Number(schoolId);
  const s = getSchool(sid);
  if (!s) return null;
  const n = (sql, ...args) => { try { return db.prepare(sql).get(...args).n || 0; } catch { return 0; } };
  const lic = licenseState(sid);
  const onboarding = db.prepare('SELECT status FROM school_onboarding WHERE school_id=?').get(sid);
  return {
    school_id: sid, code: s.code, name: s.name, short_name: s.short_name || '', status: s.status,
    onboarding_status: onboarding ? onboarding.status : 'in_progress',
    users: n('SELECT count(*) n FROM users WHERE school_id=?', sid),
    teachers: n("SELECT count(DISTINCT u.id) n FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.school_id=? AND ur.status='approved' AND r.code='teacher'", sid),
    admins: n("SELECT count(DISTINCT ra.user_id) n FROM role_assignments ra WHERE ra.school_id=? AND ra.role_code='school_admin' AND ra.status='active'", sid),
    colleges: n('SELECT count(*) n FROM colleges WHERE school_id=?', sid),
    events: n('SELECT count(*) n FROM event_operations WHERE school_id=?', sid),
    events_published: n("SELECT count(*) n FROM event_operations WHERE school_id=? AND visibility<>'archived'", sid),
    registrations: n('SELECT count(*) n FROM competition_registrations WHERE school_id=?', sid),
    announcements: n('SELECT count(*) n FROM announcements WHERE school_id=?', sid),
    awards: n('SELECT count(*) n FROM awards WHERE school_id=?', sid),
    login_count: n("SELECT count(*) n FROM audit_logs WHERE school_id=? AND action IN ('user_login','login_code')", sid),
    active_users: n("SELECT count(DISTINCT actor_user_id) n FROM audit_logs WHERE school_id=? AND actor_user_id IS NOT NULL AND created_at >= datetime('now','-30 day')", sid),
    ai_usage: n('SELECT count(*) n FROM ai_usage_logs WHERE school_id=?', sid),
    storage_bytes: storageBytesForSchool(sid),
    license: lic.license, license_status: lic.status, license_ok: lic.ok, has_license: lic.has_license
  };
}

/* ---------------- AI 使用日志 ---------------- */
function recordAiUsage(schoolId, { feature, action = 'request', userId = null, collegeId = null, tokens = 0, meta = null }) {
  db.prepare('INSERT INTO ai_usage_logs(school_id,college_id,user_id,feature,action,tokens,meta_json) VALUES (?,?,?,?,?,?,?)')
    .run(Number(schoolId) || 1, collegeId || null, userId || null, String(feature || 'unknown'), String(action || 'request'), Number(tokens) || 0, meta ? JSON.stringify(meta).slice(0, 500) : null);
}
function aiUsageSummary(schoolId) {
  const sid = Number(schoolId);
  const total = db.prepare('SELECT count(*) n FROM ai_usage_logs WHERE school_id=?').get(sid).n;
  const by_feature = db.prepare('SELECT feature, count(*) n FROM ai_usage_logs WHERE school_id=? GROUP BY feature ORDER BY n DESC').all(sid);
  const by_day = db.prepare("SELECT substr(created_at,1,10) day, count(*) n FROM ai_usage_logs WHERE school_id=? AND created_at>=datetime('now','-14 day') GROUP BY day ORDER BY day").all(sid);
  const recent = db.prepare('SELECT feature, action, tokens, created_at FROM ai_usage_logs WHERE school_id=? ORDER BY id DESC LIMIT 20').all(sid);
  return { total, by_feature, by_day, recent };
}

module.exports = {
  PLATFORM_DEFAULTS, DOMAIN_RE, COLOR_RE,
  getPlatformSettings, setRawSetting, baseDomain, platformName,
  isPlatformAdmin, isSchoolAdmin, getSchool, getSchoolByCode, defaultSchool, defaultSchoolId,
  schoolEntryPath, schoolSubdomain, defaultBranding, getBranding,
  decorateLicense, licenseRows, effectiveLicense, licenseState, assertLicense, assertUserLimit, assertCollegeLimit,
  moduleRows, modulesForSchool, moduleEnabled, assertModule,
  normalizeHost, findPublicSchoolByHost, resolveRequestTenant,
  encryptSecret, decryptSecret, clearSensitive, storageBytesForSchool, statsForSchool,
  recordAiUsage, aiUsageSummary
};