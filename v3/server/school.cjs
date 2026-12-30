// V7.0 学校独立空间 / 学校管理员后台：本校概览、品牌配置、授权与模块查看、AI 用量、审计
const fs = require('node:fs');
const { db, tx } = require('./db.cjs');
const C = require('./constants.cjs');
const U = require('./util.cjs');
const TEN = require('./tenant.cjs');
const ST = require('./storage.cjs');
const { writeAudit, listAudit } = require('./audit.cjs');

function need(actor, ...perms) {
  if (!actor || !actor.permissions || !perms.some(p => actor.permissions.includes(p))) throw U.forbidden('没有学校管理相关权限');
  if (!actor.school_id) throw U.forbidden('当前账号未绑定学校');
}
function ownSchool(actor) {
  const s = TEN.getSchool(actor.school_id);
  if (!s) throw U.notFound('学校不存在');
  return s;
}
function audit(actor, action, targetType, targetId, detail, ip, extra = {}) {
  writeAudit({ actor, action, targetType, targetId, detail, ip, schoolId: actor.school_id || 1, ...extra });
}

function overview(actor) {
  need(actor, 'dashboard.view', 'school.license.view', 'school.settings');
  const s = ownSchool(actor);
  const st = TEN.statsForSchool(s.id);
  const licenseState = TEN.licenseState(s.id);
  const modules = TEN.modulesForSchool(s.id);
  const branding = TEN.getBranding(s.id);
  const admins = db.prepare("SELECT ra.user_id, u.name, u.email, ra.granted_at FROM role_assignments ra JOIN users u ON u.id=ra.user_id WHERE ra.school_id=? AND ra.role_code='school_admin' AND ra.status='active' AND ra.college_id IS NULL ORDER BY ra.id").all(s.id);
  const onboarding = db.prepare('SELECT status, completed_at FROM school_onboarding WHERE school_id=?').get(s.id);
  return {
    school: {
      id: s.id, code: s.code, name: s.name, short_name: s.short_name || '', region: s.region || '',
      contact_email: s.contact_email || '', contact_phone: s.contact_phone || '', intro: s.intro || '',
      status: s.status, entry_path: TEN.schoolEntryPath(s), subdomain: TEN.schoolSubdomain(s),
      onboarding_status: onboarding ? onboarding.status : 'in_progress'
    },
    branding, license: licenseState.license, license_status: licenseState.status, license_ok: licenseState.ok, has_license: licenseState.has_license,
    modules, modules_enabled: modules.filter(m => m.enabled).length, modules_total: modules.length,
    admins, stats: st, ai_usage_period: db.prepare("SELECT count(*) n FROM ai_usage_logs WHERE school_id=? AND created_at>=datetime('now','-30 day')").get(s.id).n
  };
}

/* ---------------- 品牌与首页配置 ---------------- */
function brandingGet(actor) {
  need(actor, 'school.settings', 'school.license.view', 'dashboard.view');
  const s = ownSchool(actor);
  return { branding: TEN.getBranding(s.id), school: { id: s.id, code: s.code, name: s.name, short_name: s.short_name || '', region: s.region || '', contact_email: s.contact_email || '', contact_phone: s.contact_phone || '', intro: s.intro || '', status: s.status } };
}
const HEX = /^#[0-9a-fA-F]{6}$/;
function brandingUpdate(actor, input = {}, ip = '') {
  need(actor, 'school.settings');
  const s = ownSchool(actor);
  const cur = TEN.getBranding(s.id);
  const pick = (k, max, label) => input[k] === undefined ? cur[k] || '' : U.str(input[k], max, label);
  const next = {
    english_name: pick('english_name', 80, '英文名称'), platform_name: pick('platform_name', 80, '平台展示名称'),
    hero_title: pick('hero_title', 80, '首页主标题'), hero_subtitle: pick('hero_subtitle', 200, '首页副标题'),
    footer_text: pick('footer_text', 200, '页脚文字'),
    primary_color: input.primary_color === undefined ? cur.primary_color : String(input.primary_color).trim(),
    secondary_color: input.secondary_color === undefined ? cur.secondary_color : String(input.secondary_color).trim()
  };
  if (!HEX.test(next.primary_color)) throw U.bad('主色调需为 #RRGGBB 格式的十六进制颜色');
  if (!HEX.test(next.secondary_color)) throw U.bad('辅助色需为 #RRGGBB 格式的十六进制颜色');
  let homepage = cur.homepage || {};
  if (input.homepage !== undefined) {
    if (!input.homepage || typeof input.homepage !== 'object' || Array.isArray(input.homepage)) throw U.bad('首页配置格式不正确');
    const hp = input.homepage;
    homepage = {
      show_events: hp.show_events === undefined ? true : Boolean(hp.show_events),
      show_announcements: hp.show_announcements === undefined ? true : Boolean(hp.show_announcements),
      show_stats: hp.show_stats === undefined ? true : Boolean(hp.show_stats),
      banner_text: U.str(hp.banner_text ?? '', 120, '横幅文字'),
      contact_note: U.str(hp.contact_note ?? '', 200, '联系说明'),
      quick_links: Array.isArray(hp.quick_links) ? hp.quick_links.slice(0, 6).map(l => ({ label: U.str(l.label ?? '', 20, '链接名称'), url: String(l.url || '').trim().slice(0, 300) })).filter(l => l.label && /^(https?:\/\/|\/)/.test(l.url)) : []
    };
  }
  const raw = db.prepare('SELECT * FROM school_branding WHERE school_id=?').get(s.id) || {};
  let logoUrl = raw.logo_url || null, logoStored = raw.logo_stored || null, logoMime = raw.logo_mime || null;
  if (input.logo_url !== undefined) {
    const v = String(input.logo_url || '').trim();
    if (v && !/^https?:\/\//i.test(v)) throw U.bad('Logo 链接需为 http(s) 地址，或直接上传 Logo 图片');
    if (v.length > 300) throw U.bad('Logo 链接过长');
    logoUrl = v || null; logoStored = null; logoMime = null;
  }
  // 学校基础信息
  const schoolPatch = {};
  for (const [k, max, label] of [['name', 60, '学校名称'], ['short_name', 20, '学校简称'], ['region', 60, '所在地区'], ['contact_email', 80, '联系邮箱'], ['contact_phone', 30, '联系电话'], ['intro', 500, '学校简介']]) {
    if (input[k] === undefined) continue;
    const v = k === 'name' ? U.reqStr(input[k], max, label) : U.str(input[k], max, label);
    if (k === 'contact_email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw U.bad('联系邮箱格式不正确');
    schoolPatch[k] = v;
  }
  tx(() => {
    db.prepare(`INSERT INTO school_branding(school_id,english_name,platform_name,logo_stored,logo_mime,logo_url,primary_color,secondary_color,hero_title,hero_subtitle,footer_text,homepage_json,updated_by,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,datetime('now'))
      ON CONFLICT(school_id) DO UPDATE SET english_name=excluded.english_name, platform_name=excluded.platform_name,
        logo_stored=excluded.logo_stored, logo_mime=excluded.logo_mime, logo_url=excluded.logo_url,
        primary_color=excluded.primary_color, secondary_color=excluded.secondary_color, hero_title=excluded.hero_title, hero_subtitle=excluded.hero_subtitle,
        footer_text=excluded.footer_text, homepage_json=excluded.homepage_json, updated_by=excluded.updated_by, updated_at=datetime('now')`)
      .run(s.id, next.english_name, next.platform_name, logoStored, logoMime, logoUrl, next.primary_color, next.secondary_color, next.hero_title, next.hero_subtitle, next.footer_text, JSON.stringify(homepage), actor.id);
    if (Object.keys(schoolPatch).length) {
      const cols = Object.keys(schoolPatch);
      db.prepare(`UPDATE schools SET ${cols.map(c => c + '=?').join(', ')}, updated_at=datetime('now') WHERE id=?`).run(...cols.map(c => schoolPatch[c]), s.id);
    }
    db.prepare("UPDATE school_onboarding SET steps_json=json_set(coalesce(nullif(steps_json,''),'{}'), '$.branding_configured', json('true')), updated_at=datetime('now') WHERE school_id=?").run(s.id);
    audit(actor, 'school_branding_updated', 'school', s.id, JSON.stringify({ name: schoolPatch.name || s.name, primary_color: next.primary_color, platform_name: next.platform_name }), ip);
  });
  return { ok: true, branding: TEN.getBranding(s.id) };
}
const LOGO_MAGIC = {
  'image/png': b => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  'image/jpeg': b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': b => b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
};
function logoUpload(actor, file, ip = '') {
  need(actor, 'school.settings');
  const s = ownSchool(actor);
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) throw U.bad('请选择要上传的 Logo 图片');
  if (file.buffer.length > 2 * 1024 * 1024) throw U.bad('学校 Logo 图片不能超过 2MB');
  const mime = String(file.mime || '').toLowerCase();
  if (!LOGO_MAGIC[mime]) throw U.bad('Logo 仅支持 PNG / JPG / WEBP 图片');
  if (!LOGO_MAGIC[mime](file.buffer)) throw U.bad('Logo 图片内容与格式不符');
  const ext = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '.webp';
  const saved = ST.saveFile(file.buffer, 'logo' + ext, 'branding');
  tx(() => {
    db.prepare(`INSERT INTO school_branding(school_id,logo_stored,logo_mime,logo_url,updated_by,updated_at) VALUES (?,?,?,?,?,datetime('now'))
      ON CONFLICT(school_id) DO UPDATE SET logo_stored=excluded.logo_stored, logo_mime=excluded.logo_mime, logo_url=excluded.logo_url, updated_by=excluded.updated_by, updated_at=datetime('now')`)
      .run(s.id, saved.stored_name, mime, null, actor.id);
    db.prepare("UPDATE school_onboarding SET steps_json=json_set(coalesce(nullif(steps_json,''),'{}'), '$.branding_configured', json('true')), updated_at=datetime('now') WHERE school_id=?").run(s.id);
    audit(actor, 'school_logo_uploaded', 'school', s.id, JSON.stringify({ stored_name: saved.stored_name, mime, size: saved.size }), ip);
  });
  return { ok: true, logo_url: TEN.getBranding(s.id).logo_url, branding: TEN.getBranding(s.id) };
}

/* ---------------- 授权查看 / 模块 / AI 用量 ---------------- */
function licenseView(actor) {
  need(actor, 'school.license.view', 'dashboard.view');
  const s = ownSchool(actor);
  const st = TEN.licenseState(s.id);
  const rows = TEN.licenseRows(s.id).map(TEN.decorateLicense);
  const history = db.prepare('SELECT r.id, r.license_id, r.action, r.from_status, r.to_status, r.detail, r.created_at, u.name operator_name FROM school_license_records r LEFT JOIN users u ON u.id=r.operator_id WHERE r.school_id=? ORDER BY r.id DESC LIMIT 50').all(s.id);
  const rules = [
    '学校管理员查看本校软件授权类型、状态、有效期与功能模块开关',
    '授权状态由平台超级管理员设置，学校管理员无修改权限',
    '授权过期 / 暂停 / 待开通时，学校业务功能停止服务，数据不删除'
  ];
  return {
    school: { id: s.id, code: s.code, name: s.name }, license: st.license, status: st.status, license_ok: st.ok, has_license: st.has_license, legacy: st.legacy,
    licenses: rows, history, rules,
    modules: TEN.modulesForSchool(s.id), feature_scope: st.license ? st.license.feature_scope : ['all'],
    license_types: C.LICENSE_TYPES, license_status_labels: C.LICENSE_STATUS
  };
}
function modulesView(actor) {
  need(actor, 'school.license.view', 'dashboard.view');
  const s = ownSchool(actor);
  const st = TEN.licenseState(s.id);
  return { school_id: s.id, code: s.code, license_status: st.status, license_ok: st.ok, modules: TEN.modulesForSchool(s.id), module_catalog: C.SCHOOL_MODULES.map(([code, name]) => ({ code, name })) };
}
function aiUsage(actor) {
  need(actor, 'stats.view', 'dashboard.view');
  const s = ownSchool(actor);
  const summary = TEN.aiUsageSummary(s.id);
  return { school_id: s.id, ...summary, period: 'all', generated_at: new Date().toISOString() };
}
// 学校管理员只读查看本校统一身份认证配置（密钥永不明文返回；由平台超级管理员配置）
function authConfigsView(actor) {
  need(actor, 'school.settings', 'school.license.view', 'dashboard.view');
  const s = ownSchool(actor);
  const rows = db.prepare('SELECT * FROM school_integrations WHERE school_id=?').all(s.id);
  const items = Object.entries(C.AUTH_PROTOCOLS).map(([protocol, label]) => {
    const r = rows.find(x => x.integration_type === protocol);
    return {
      protocol, protocol_label: label, name: r ? r.name || '' : '', issuer: r ? r.issuer || '' : '', client_id: r ? r.client_id || '' : '',
      callback_url: r ? r.callback_url || '' : '', configured: Boolean(r && r.configured), enabled: Boolean(r && r.enabled),
      secret_set: Boolean(r && r.secret_enc), updated_at: r ? r.updated_at : null, integration_status: 'reserved',
      note: '统一身份认证仅完成配置预留，未对接真实 IdP 登录；配置由平台超级管理员维护'
    };
  });
  return { school_id: s.id, items, reserved_only: true };
}
function schoolInfo(actor, input = {}, ip = '') {
  need(actor, 'school.settings');
  const s = ownSchool(actor);
  const patch = {};
  for (const [k, max, label] of [['name', 60, '学校名称'], ['short_name', 20, '学校简称'], ['region', 60, '所在地区'], ['contact_email', 80, '联系邮箱'], ['contact_phone', 30, '联系电话'], ['intro', 500, '学校简介']]) {
    if (input[k] === undefined) continue;
    const v = k === 'name' ? U.reqStr(input[k], max, label) : U.str(input[k], max, label);
    if (k === 'contact_email' && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) throw U.bad('联系邮箱格式不正确');
    patch[k] = v;
  }
  if (!Object.keys(patch).length) throw U.bad('没有可更新的学校信息字段');
  const cols = Object.keys(patch);
  tx(() => {
    db.prepare(`UPDATE schools SET ${cols.map(c => c + '=?').join(', ')}, updated_at=datetime('now') WHERE id=?`).run(...cols.map(c => patch[c]), s.id);
    audit(actor, 'school_info_updated', 'school', s.id, JSON.stringify(patch), ip);
  });
  return { ok: true, school: schoolGetPublic(actor) };
}
function schoolGetPublic(actor) {
  const s = ownSchool(actor);
  return { id: s.id, code: s.code, name: s.name, short_name: s.short_name || '', region: s.region || '', contact_email: s.contact_email || '', contact_phone: s.contact_phone || '', intro: s.intro || '', status: s.status };
}
function auditLogs(actor, params = {}) {
  need(actor, 'audit.view', 'dashboard.view');
  const q = params.get ? params : new URLSearchParams(params);
  const r = listAudit({
    schoolId: actor.school_id || 1,
    action: q.get('action') || undefined,
    module: q.get('module') || undefined,
    actorId: q.get('actor_id') || undefined,
    keyword: q.get('q') || undefined,
    limit: Math.min(Number(q.get('limit')) || 100, 300),
    offset: Number(q.get('offset')) || 0
  });
  return r;
}

/* ---------------- 公开学校空间数据（按学校代码 / 已验证域名） ---------------- */
function publicSchool(code) {
  const s = TEN.getSchoolByCode(code);
  if (!s || s.status !== 'active') throw U.notFound('学校不存在或已停用');
  const branding = TEN.getBranding(s.id);
  const st = TEN.statsForSchool(s.id);
  const onb = db.prepare('SELECT status FROM school_onboarding WHERE school_id=?').get(s.id);
  const lic = TEN.licenseState(s.id);
  return {
    id: s.id, code: s.code, name: s.name, short_name: s.short_name || '', region: s.region || '', intro: s.intro || '',
    contact_email: s.contact_email || '', contact_phone: s.contact_phone || '', status: s.status,
    entry_path: TEN.schoolEntryPath(s), subdomain: TEN.schoolSubdomain(s),
    branding: {
      english_name: branding.english_name, platform_name: branding.platform_name || s.name, logo_url: branding.logo_url,
      primary_color: branding.primary_color, secondary_color: branding.secondary_color,
      hero_title: branding.hero_title || s.name, hero_subtitle: branding.hero_subtitle || s.intro || '',
      footer_text: branding.footer_text, homepage: branding.homepage
    },
    stats: { events: st.events, colleges: st.colleges, users: st.users, awards: st.awards },
    license_ok: lic.ok, license_status: lic.status,
    onboarding_status: onb ? onb.status : 'in_progress',
    modules: TEN.modulesForSchool(s.id).map(m => ({ code: m.code, name: m.name, enabled: m.enabled }))
  };
}
function publicAnnouncements(schoolId, params = {}) {
  const q = params.get ? params : new URLSearchParams(params);
  const limit = Math.min(Math.max(Number(q.get('limit')) || 20, 1), 100);
  const rows = db.prepare(`SELECT id, title, category, summary, content, published_at, is_pinned, created_at FROM announcements
    WHERE school_id=? AND status='published' AND visibility='school_public' ORDER BY is_pinned DESC, published_at DESC, id DESC LIMIT ?`).all(Number(schoolId), limit);
  return { rows };
}

module.exports = {
  overview, brandingGet, brandingUpdate, logoUpload,
  licenseView, modulesView, aiUsage, authConfigsView, schoolInfo, schoolGetPublic, auditLogs,
  publicSchool, publicAnnouncements
};