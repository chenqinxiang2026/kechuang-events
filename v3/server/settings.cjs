// V5.0 系统设置中心：学校基础信息、学期设置、公告分类、邮件/上传/AI 接入展示、备份与平台参数
const fs = require('node:fs');
const path = require('node:path');
const { db, tx, now } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const org = require('./org.cjs');
const ST = require('./storage.cjs');

const BACKUP_DIR = process.env.V3_BACKUP_DIR || path.join(__dirname, '..', 'data', 'backups');
const DEFAULT_SETTINGS = {
  current_term: '2026-2027学年第一学期',
  current_semester: '第一学期',
  announcement_categories: C.ANNOUNCEMENT_CATEGORIES,
  ai_config: { enabled: false, provider: '', model: '', api_base: '', note: 'V5.0 未集成生成式 AI 服务，此处仅保存接入元数据；后续版本接入时密钥通过环境变量配置，不保存在数据库。' },
  mail_config: { transport: 'json', from: '', note: '邮件发送参数由 v3/.env 的 SMTP_* / MAIL_TRANSPORT / MAIL_FROM 控制；此处仅展示当前生效配置。' },
  upload_limit_mb: Number(process.env.V3_MAX_UPLOAD_MB || 10),
  backup_config: { auto: false },
  security_config: { login_max_fails: C.LOGIN_MAX_FAILS, login_lock_minutes: C.LOGIN_LOCK_MINUTES, session_days: C.SESSION_DAYS, code_ttl_seconds: C.CODE_TTL_SECONDS }
};
function getRaw(schoolId, key) {
  const r = db.prepare('SELECT setting_value FROM tenant_settings WHERE school_id=? AND setting_key=?').get(schoolId, key);
  if (!r) return null;
  return U.jsonParse(r.setting_value, r.setting_value);
}
function setRaw(schoolId, key, value, userId) {
  db.prepare(`INSERT INTO tenant_settings(school_id,setting_key,setting_value,updated_by,updated_at) VALUES (?,?,?,?,datetime('now'))
    ON CONFLICT(school_id,setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_by=excluded.updated_by, updated_at=datetime('now')`).run(schoolId, key, JSON.stringify(value), userId || null);
}
function categoriesOf(schoolId) {
  const v = getRaw(schoolId || 1, 'announcement_categories');
  return Array.isArray(v) && v.length ? v : C.ANNOUNCEMENT_CATEGORIES;
}
function getValue(schoolId, key) {
  const v = getRaw(schoolId, key);
  return v === null ? DEFAULT_SETTINGS[key] : v;
}

function getSettings(user) {
  if (!user.permissions.includes('settings.manage') && !user.permissions.includes('org.view')) throw U.forbidden('没有查看系统设置的权限');
  const sid = user.school_id || 1;
  const s = org.getSchool(sid) || {};
  const mailEnv = {
    transport: process.env.MAIL_TRANSPORT || 'json',
    smtp_host: process.env.SMTP_HOST || '', smtp_port: process.env.SMTP_PORT || '', smtp_secure: process.env.SMTP_SECURE === 'true',
    smtp_user_configured: Boolean(process.env.SMTP_USER), smtp_pass_configured: Boolean(process.env.SMTP_PASS), from: process.env.MAIL_FROM || '',
    app_base_url: process.env.APP_BASE_URL || ''
  };
  return {
    school: { id: s.id, code: s.code, name: s.name, short_name: s.short_name || '', region: s.region || '', contact_email: s.contact_email || '', contact_phone: s.contact_phone || '', intro: s.intro || '', status: s.status, is_default: s.is_default },
    current_term: getValue(sid, 'current_term'),
    current_semester: getValue(sid, 'current_semester'),
    announcement_categories: categoriesOf(sid),
    ai_config: { ...DEFAULT_SETTINGS.ai_config, ...(getRaw(sid, 'ai_config') || {}), env_key_configured: Boolean(process.env.AI_API_KEY) },
    mail_config: { ...mailEnv, note: 'SMTP 密码/授权码仅通过服务器环境变量配置，不在数据库或页面中保存；修改后需重启服务生效。' },
    upload_limit_mb: Number(process.env.V3_MAX_UPLOAD_MB || 10),
    backup_config: { ...DEFAULT_SETTINGS.backup_config, ...(getRaw(sid, 'backup_config') || {}) },
    last_backup_at: getRaw(sid, 'last_backup_at') || '',
    backups: listBackups(user, true),
    security_config: DEFAULT_SETTINGS.security_config,
    meta: { version: '5.0.0', node: process.version, time: now(), upload_dir: ST.UPLOAD_DIR, backup_dir: BACKUP_DIR },
    can_edit: user.permissions.includes('settings.manage')
  };
}

function updateSettings(user, input, ip = '') {
  if (!user.permissions.includes('settings.manage')) throw U.forbidden('没有修改系统设置的权限');
  const sid = user.school_id || 1;
  const s = org.getSchool(sid);
  if (!s) throw U.notFound('学校不存在');
  const changed = [];
  tx(() => {
    if (input.school && typeof input.school === 'object') {
      const name = input.school.name === undefined ? s.name : U.reqStr(input.school.name, 60, '学校名称');
      const shortName = input.school.short_name === undefined ? (s.short_name || '') : U.str(input.school.short_name, 20, '学校简称');
      const region = input.school.region === undefined ? (s.region || '') : U.str(input.school.region, 60, '所在地区');
      const contactEmail = input.school.contact_email === undefined ? (s.contact_email || '') : U.str(input.school.contact_email, 80, '联系邮箱');
      if (contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contactEmail)) throw U.bad('联系邮箱格式不正确');
      const contactPhone = input.school.contact_phone === undefined ? (s.contact_phone || '') : U.str(input.school.contact_phone, 30, '联系电话');
      const intro = input.school.intro === undefined ? (s.intro || '') : U.str(input.school.intro, 500, '学校简介');
      db.prepare("UPDATE schools SET name=?, short_name=?, region=?, contact_email=?, contact_phone=?, intro=?, updated_at=datetime('now') WHERE id=?")
        .run(name, shortName || null, region || null, contactEmail || null, contactPhone || null, intro || null, sid);
      changed.push('school');
    }
    if (input.current_term !== undefined) { setRaw(sid, 'current_term', U.reqStr(input.current_term, 40, '当前学期'), user.id); changed.push('current_term'); }
    if (input.current_semester !== undefined) { setRaw(sid, 'current_semester', U.str(input.current_semester, 20, '学期说明') || '第一学期', user.id); changed.push('current_semester'); }
    if (input.announcement_categories !== undefined) {
      if (!Array.isArray(input.announcement_categories)) throw U.bad('公告分类格式不正确');
      const list = [...new Set(input.announcement_categories.map(x => U.str(x, 20, '公告分类')).filter(Boolean))];
      if (list.length < 3 || list.length > 20) throw U.bad('公告分类至少 3 个、最多 20 个');
      const all = db.prepare('SELECT DISTINCT category FROM announcements WHERE school_id=?').all(sid).map(r => r.category);
      const missing = all.filter(c => !list.includes(c));
      if (missing.length) throw U.bad('以下分类已被历史公告使用，不能移除：' + missing.join('、'));
      setRaw(sid, 'announcement_categories', list, user.id); changed.push('announcement_categories');
    }
    if (input.ai_config && typeof input.ai_config === 'object') {
      const cur = { ...DEFAULT_SETTINGS.ai_config, ...(getRaw(sid, 'ai_config') || {}) };
      if (input.ai_config.api_key !== undefined) throw U.bad('AI 密钥不能通过页面或接口保存，请通过服务器环境变量配置');
      const next = {
        enabled: input.ai_config.enabled === undefined ? cur.enabled : Boolean(input.ai_config.enabled),
        provider: input.ai_config.provider === undefined ? cur.provider : U.str(input.ai_config.provider, 40, 'AI 服务商'),
        model: input.ai_config.model === undefined ? cur.model : U.str(input.ai_config.model, 60, 'AI 模型'),
        api_base: input.ai_config.api_base === undefined ? cur.api_base : U.str(input.ai_config.api_base, 120, 'AI 接口地址'),
        note: input.ai_config.note === undefined ? cur.note : U.str(input.ai_config.note, 300, 'AI 接入备注')
      };
      setRaw(sid, 'ai_config', next, user.id); changed.push('ai_config');
    }
    if (input.backup_config && typeof input.backup_config === 'object') {
      setRaw(sid, 'backup_config', { auto: Boolean(input.backup_config.auto) }, user.id); changed.push('backup_config');
    }
    if (!changed.length) throw U.bad('没有可更新的设置项');
    writeAudit({ actor: user, action: 'settings_updated', targetType: 'settings', targetId: sid, newState: changed.join(','), detail: '更新系统设置：' + changed.join('、'), ip });
  });
  return { ok: true, changed, settings: getSettings(user) };
}

/* ---------------- 数据库备份 ---------------- */
function ensureBackupDir() { fs.mkdirSync(BACKUP_DIR, { recursive: true }); return BACKUP_DIR; }
function listBackups(user, internal = false) {
  if (!internal && !user.permissions.includes('settings.manage')) throw U.forbidden('没有查看备份的权限');
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter(f => /^kechuang_backup_[0-9]{8}-[0-9]{6}\.sqlite$/.test(f)).map(f => {
    const st = fs.statSync(path.join(BACKUP_DIR, f));
    return { name: f, size: st.size, created_at: st.mtime.toISOString().slice(0, 19).replace('T', ' ') };
  }).sort((a, b) => b.name.localeCompare(a.name)).slice(0, 30);
}
function backupNow(user, ip = '') {
  if (!user.permissions.includes('settings.manage')) throw U.forbidden('没有数据库备份权限');
  ensureBackupDir();
  const d = new Date(Date.now() + 8 * 3600 * 1000); // 北京时间文件名
  const ts = d.toISOString().slice(0, 19).replace(/[-:T]/g, '').replace(/^(\d{8})(\d{6})$/, '$1-$2');
  const name = `kechuang_backup_${ts}.sqlite`;
  const full = path.join(BACKUP_DIR, name);
  if (!full.startsWith(path.resolve(BACKUP_DIR) + path.sep)) throw U.bad('备份路径无效');
  if (fs.existsSync(full)) fs.rmSync(full, { force: true }); // 同一秒内重复点击：覆盖同名备份而不是报错
  db.exec(`VACUUM INTO '${full.replace(/'/g, "''")}'`);
  setRaw(user.school_id || 1, 'last_backup_at', now(), user.id);
  const size = fs.statSync(full).size;
  writeAudit({ actor: user, action: 'backup_created', targetType: 'backup', targetId: name, newState: 'success', detail: `数据库备份 ${name}（${Math.round(size / 1024)}KB）`, ip });
  return { ok: true, backup: { name, size, created_at: now() } };
}
function backupFile(user, name) {
  if (!user.permissions.includes('settings.manage')) throw U.forbidden('没有下载备份的权限');
  if (!/^kechuang_backup_[0-9]{8}-[0-9]{6}\.sqlite$/.test(String(name || ''))) throw U.bad('备份文件名无效');
  const full = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(full)) throw U.notFound('备份文件不存在');
  return { name, path: full };
}

module.exports = { DEFAULT_SETTINGS, getRaw, setRaw, categoriesOf, getValue, getSettings, updateSettings, listBackups, backupNow, backupFile };