// V5.0 公告与内容管理中心：8 类公告、全校公开/指定学院/指定角色/指定用户群体、定时发布、撤回、置顶、附件、已读记录
const { db, tx, now } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const { writeAudit } = require('./audit.cjs');
const { notifyUser } = require('./notify.cjs');
const org = require('./org.cjs');
const ST = require('./storage.cjs');

function parseTargets(annId) {
  return db.prepare('SELECT id, target_type, target_value FROM announcement_targets WHERE announcement_id=? ORDER BY id').all(annId);
}
function format(a) {
  if (!a) return null;
  const college = a.college_id ? db.prepare('SELECT id, name FROM colleges WHERE id=?').get(a.college_id) : null;
  const author = db.prepare('SELECT id, name, email FROM users WHERE id=?').get(a.author_user_id);
  return { ...a, college_name: college ? college.name : '', author_name: author ? author.name : '', visibility_label: C.ANNOUNCEMENT_VISIBILITY[a.visibility] || a.visibility, targets: parseTargets(a.id), read_count: db.prepare('SELECT count(*) n FROM announcement_reads WHERE announcement_id=?').get(a.id).n };
}
function isPublishedNow(a) { return a.status === 'published' && (!a.publish_at || a.publish_at <= now()); }
function publishDueAnnouncements() {
  const due = db.prepare("SELECT id FROM announcements WHERE status='scheduled' AND publish_at IS NOT NULL AND publish_at<=?").all(now());
  for (const { id } of due) db.prepare("UPDATE announcements SET status='published', published_at=coalesce(published_at, ?), updated_at=datetime('now') WHERE id=?").run(now(), id);
  return due.length;
}

// 用户是否能看见某条公告（按学校隔离 + 可见范围匹配）
function canSee(user, a, targets = null) {
  if (!a) return false;
  if (!(a.status === 'published' || a.status === 'scheduled')) return false;
  if (a.status === 'scheduled' && a.publish_at > now()) return false;
  if (a.status === 'published' && a.publish_at && a.publish_at > now()) return false;
  if (!user) return a.visibility === 'school_public' && (a.school_id || 1) === org.defaultSchool().id;
  if ((a.school_id || 1) !== (user.school_id || 1)) return false;
  if (a.visibility === 'school_public') return true;
  if (org.isSchoolWide(user)) return true; // 赛事中心可查看本校全部范围公告
  const ts = targets || parseTargets(a.id);
  if (a.visibility === 'college') {
    const ids = org.viewerCollegeIds(user);
    if (a.college_id && ids.includes(a.college_id)) return true;
    for (const t of ts) {
      if (t.target_type === 'college') {
        if (/^\d+$/.test(t.target_value) && ids.includes(Number(t.target_value))) return true;
        const c = db.prepare('SELECT id FROM colleges WHERE school_id=? AND name=?').get(user.school_id, t.target_value);
        if (c && ids.includes(c.id)) return true;
      }
    }
    return false;
  }
  if (a.visibility === 'role') {
    for (const t of ts) if (t.target_type === 'role' && user.roles.includes(t.target_value)) return true;
    return false;
  }
  if (a.visibility === 'user_group') {
    for (const t of ts) {
      const v = String(t.target_value);
      if (t.target_type === 'college') {
        const ids = org.viewerCollegeIds(user);
        if ((/^\d+$/.test(v) && ids.includes(Number(v))) || (user.profile && user.profile.college === v)) return true;
        if (user.collegeScopes && user.collegeScopes.includes(v)) return true;
      }
      if (t.target_type === 'grade' && user.profile && String(user.profile.grade || '') === v) return true;
      if (t.target_type === 'major' && user.profile && String(user.profile.major || '') === v) return true;
      if (t.target_type === 'user' && String(user.id) === v) return true;
    }
    return false;
  }
  return false;
}
function isRead(userId, annId) { return Boolean(db.prepare('SELECT 1 FROM announcement_reads WHERE announcement_id=? AND user_id=?').get(annId, userId)); }

/* ---------------- 公开读取（校内用户 / 访客） ---------------- */
function listPublic(user, params = {}) {
  publishDueAnnouncements();
  const q = params.get ? params : new URLSearchParams(params);
  const sid = user ? (user.school_id || 1) : org.defaultSchool().id;
  const where = ["school_id=?", "status IN ('published','scheduled')"], args = [sid];
  const cats = require('./settings.cjs').categoriesOf(sid);
  if (q.get('category')) { where.push('category=?'); args.push(q.get('category')); }
  const rows = db.prepare(`SELECT * FROM announcements WHERE ${where.join(' AND ')} ORDER BY is_pinned DESC, coalesce(published_at, publish_at) DESC, id DESC LIMIT 300`).all(...args)
    .filter(a => canSee(user, a))
    .filter(a => { const kw = (q.get('q') || '').trim().toLowerCase(); return !kw || (a.title + ' ' + (a.summary || '') + ' ' + a.content).toLowerCase().includes(kw); });
  const out = rows.map(a => {
    const f = format(a);
    return { id: f.id, title: f.title, summary: f.summary, content: f.content, category: f.category, visibility: f.visibility, visibility_label: f.visibility_label, is_pinned: f.is_pinned, published_at: f.published_at || f.publish_at, college_id: f.college_id, college_name: f.college_name, attachment_name: f.attachment_name, read: user ? isRead(user.id, a.id) : false };
  });
  return { rows: out, categories: cats, unread: user ? out.filter(x => !x.read).length : 0 };
}
function getPublic(user, id) {
  const a = db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id));
  if (!a) throw U.notFound('公告不存在');
  if (a.status === 'draft' || a.status === 'withdrawn' || !canSee(user, a)) throw U.notFound('公告不存在或未发布');
  return format(a);
}
function markRead(user, id) {
  const a = db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id));
  if (!a || !canSee(user, a)) throw U.notFound('公告不存在或未发布');
  db.prepare('INSERT OR IGNORE INTO announcement_reads(announcement_id, user_id) VALUES (?,?)').run(a.id, user.id);
  return { ok: true, read: true };
}

/* ---------------- 管理侧 ---------------- */
function canManageAny(user) { return Boolean(user && user.permissions && user.permissions.includes('announcement.manage')); }
function canManageOwnCollege(user, a) {
  if (!user || !user.permissions || !user.permissions.includes('college.notice.manage')) return false;
  return a.college_id ? org.inCollege(user, a.college_id) : false;
}
function listAdmin(user, params = {}) {
  publishDueAnnouncements();
  if (!canManageAny(user) && !user.permissions.includes('college.notice.manage')) throw U.forbidden('没有公告管理权限');
  const q = params.get ? params : new URLSearchParams(params);
  const sid = user.school_id || 1;
  const where = ['school_id=?'], args = [sid];
  if (!canManageAny(user)) {
    const ids = org.userCollegeIds(user);
    if (!ids.length) throw U.forbidden('当前账号尚未绑定学院，无法管理公告');
    where.push('college_id IN (' + ids.map(() => '?').join(',') + ')'); args.push(...ids);
  }
  if (q.get('status')) { where.push('status=?'); args.push(q.get('status')); }
  if (q.get('category')) { where.push('category=?'); args.push(q.get('category')); }
  if (q.get('visibility')) { where.push('visibility=?'); args.push(q.get('visibility')); }
  if (q.get('college_id')) { where.push('college_id=?'); args.push(Number(q.get('college_id'))); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(title LIKE ? OR coalesce(summary,\'\') LIKE ? OR content LIKE ?)'); args.push(kw, kw, kw); }
  const rows = db.prepare(`SELECT * FROM announcements WHERE ${where.join(' AND ')} ORDER BY is_pinned DESC, updated_at DESC, id DESC LIMIT 500`).all(...args);
  return { rows: rows.map(format), categories: require('./settings.cjs').categoriesOf(sid), visibilities: C.ANNOUNCEMENT_VISIBILITY, can_school_wide: canManageAny(user), colleges: org.collegeOptions(user).map(c => ({ id: c.id, name: c.name })), roles: db.prepare('SELECT code, name FROM roles ORDER BY id').all() };
}
function getAdminRow(user, id) {
  const a = db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id));
  if (!a || (a.school_id || 1) !== (user.school_id || 1)) throw U.notFound('公告不存在');
  if (!canManageAny(user) && !canManageOwnCollege(user, a)) throw U.forbidden('无权管理该公告');
  return a;
}
function getAdmin(user, id) { return format(getAdminRow(user, id)); }

function normalizeTargets(user, visibility, rawTargets, collegeId) {
  const sid = user.school_id || 1;
  if (visibility === 'school_public') return [];
  const list = Array.isArray(rawTargets) ? rawTargets : [];
  if (!list.length) throw U.bad('请指定公告的接收范围（targets）');
  const out = [];
  for (const t of list) {
    const type = String(t.target_type || t.type || '').trim();
    const value = String(t.target_value ?? t.value ?? '').trim();
    if (!value || value.length > 80) throw U.bad('公告接收范围配置无效');
    if (visibility === 'college' && type !== 'college') throw U.bad('指定学院公告的接收范围只能是学院');
    if (visibility === 'role' && type !== 'role') throw U.bad('指定角色公告的接收范围只能是角色');
    if (visibility === 'user_group' && !['college', 'grade', 'major', 'user'].includes(type)) throw U.bad('指定用户群体公告的范围只能是学院/年级/专业/用户');
    if (type === 'college') {
      const c = /^\d+$/.test(value) ? db.prepare('SELECT * FROM colleges WHERE id=? AND school_id=?').get(Number(value), sid) : db.prepare('SELECT * FROM colleges WHERE school_id=? AND name=?').get(sid, value);
      if (!c) throw U.bad('接收范围中的学院不存在：' + value);
      out.push({ target_type: 'college', target_value: String(c.id) });
    } else if (type === 'role') {
      if (!db.prepare('SELECT id FROM roles WHERE code=?').get(value)) throw U.bad('接收范围中的角色不存在：' + value);
      out.push({ target_type: 'role', target_value: value });
    } else if (type === 'user') {
      const u = db.prepare('SELECT id FROM users WHERE (id=? OR email=?) AND school_id=?').get(Number(value) || 0, value, sid);
      if (!u) throw U.bad('接收范围中的用户不存在：' + value);
      out.push({ target_type: 'user', target_value: String(u.id) });
    } else {
      out.push({ target_type: type, target_value: value });
    }
  }
  // 去重
  const seen = new Set();
  return out.filter(t => { const k = t.target_type + ':' + t.target_value; if (seen.has(k)) return false; seen.add(k); return true; });
}
function payload(user, input, existing = null) {
  const v = (k, d = '') => input[k] === undefined ? (existing ? (existing[k] ?? d) : d) : input[k];
  const title = U.reqStr(v('title'), 120, '公告标题');
  const content = U.reqStr(v('content'), 8000, '公告正文');
  const summary = U.str(v('summary'), 200, '公告摘要') || content.replace(/\s+/g, ' ').slice(0, 80);
  const category = String(v('category', '')).trim();
  const cats = require('./settings.cjs').categoriesOf(user.school_id || 1);
  if (!cats.includes(category)) throw U.bad('公告分类无效，只能为：' + cats.join(' / '));
  const visibility = String(v('visibility', 'school_public')).trim();
  if (!C.ANNOUNCEMENT_VISIBILITY[visibility]) throw U.bad('公告可见范围无效');
  const schoolWide = canManageAny(user);
  const myCollegeIds = org.userCollegeIds(user);
  let collegeId = input.college_id !== undefined ? (input.college_id ? Number(input.college_id) : null) : (existing ? existing.college_id : null);
  if (!schoolWide) {
    // 学院端只能发布本学院范围公告，绝不允许直接全校公告
    if (visibility !== 'college') throw U.forbidden('学院账号只能发布「指定学院」范围公告，全校公告需由赛事中心发布');
    if (!myCollegeIds.length) throw U.forbidden('当前账号尚未绑定学院');
    collegeId = myCollegeIds[0];
  } else if (visibility === 'college') {
    if (!collegeId && Array.isArray(input.targets) && input.targets.length) collegeId = Number(input.targets[0].target_value || input.targets[0].value) || null;
    if (!collegeId) throw U.bad('指定学院公告需要选择所属学院');
    const c = db.prepare('SELECT id FROM colleges WHERE id=? AND school_id=?').get(collegeId, user.school_id || 1);
    if (!c) throw U.bad('所属学院不存在');
  } else {
    collegeId = null;
  }
  const targets = visibility === 'college' && !input.targets
    ? [{ target_type: 'college', target_value: String(collegeId) }]
    : normalizeTargets(user, visibility, input.targets, collegeId);
  if (visibility === 'college' && !targets.length) targets.push({ target_type: 'college', target_value: String(collegeId) });
  const pin = input.is_pinned === undefined ? (existing ? existing.is_pinned : 0) : (input.is_pinned === true || input.is_pinned === 1 || input.is_pinned === '1' || input.is_pinned === 'true' ? 1 : 0);
  if (pin && !schoolWide && !user.permissions.includes('college.notice.manage')) throw U.forbidden('没有置顶权限');
  const publishAt = input.publish_at !== undefined ? (input.publish_at ? require('./submissions.cjs').checkDateTime(input.publish_at, '发布时间') : '') : '';
  return { title, summary, content, category, visibility, collegeId, targets, pin, publishAt };
}
function saveTargets(annId, targets) {
  db.prepare('DELETE FROM announcement_targets WHERE announcement_id=?').run(annId);
  const ins = db.prepare('INSERT INTO announcement_targets(announcement_id,target_type,target_value) VALUES (?,?,?)');
  for (const t of targets) ins.run(annId, t.target_type, t.target_value);
}
function recipients(a) {
  const users = db.prepare("SELECT id FROM users WHERE school_id=? AND status='active'").all(a.school_id || 1);
  const out = [];
  for (const { id } of users) {
    try { const u = require('./auth.cjs').getAuthUser(id); if (u && canSee(u, a)) out.push(id); } catch {}
  }
  return out;
}
function create(user, input, ip = '') {
  if (!canManageAny(user) && !user.permissions.includes('college.notice.manage')) throw U.forbidden('没有创建公告的权限');
  const d = payload(user, input, null);
  const id = tx(() => {
    const info = db.prepare(`INSERT INTO announcements(school_id,college_id,title,summary,content,category,visibility,status,is_pinned,publish_at,author_user_id,author_role)
      VALUES (?,?,?,?,?,?,?,'draft',?,?,?,?)`).run(user.school_id || 1, d.collegeId, d.title, d.summary, d.content, d.category, d.visibility, d.pin, d.publishAt || null, user.id, user._primaryRole || '');
    const aid = Number(info.lastInsertRowid);
    saveTargets(aid, d.targets);
    writeAudit({ actor: user, action: 'announcement_created', targetType: 'announcement', targetId: aid, newState: 'draft', detail: `${d.category} · ${d.title}`, ip });
    return aid;
  });
  if (input.action === 'publish') return publish(user, id, { publish_at: input.publish_at }, ip);
  return { ok: true, id, announcement: format(db.prepare('SELECT * FROM announcements WHERE id=?').get(id)) };
}
function update(user, id, input, ip = '') {
  const a = getAdminRow(user, id);
  if (a.status === 'withdrawn' && input.publish_at === undefined && input.title === undefined) throw U.conflict('已撤回公告如需重新发布请使用发布操作');
  const d = payload(user, input, a);
  tx(() => {
    db.prepare(`UPDATE announcements SET college_id=?, title=?, summary=?, content=?, category=?, visibility=?, is_pinned=?, publish_at=COALESCE(?, publish_at), updated_at=datetime('now') WHERE id=?`)
      .run(d.collegeId, d.title, d.summary, d.content, d.category, d.visibility, d.pin, d.publishAt || null, a.id);
    saveTargets(a.id, d.targets);
    writeAudit({ actor: user, action: 'announcement_updated', targetType: 'announcement', targetId: a.id, oldState: a.status, newState: a.status, detail: `${a.title} -> ${d.title}`, ip });
  });
  return { ok: true, announcement: format(db.prepare('SELECT * FROM announcements WHERE id=?').get(a.id)) };
}
function publish(user, id, input = {}, ip = '') {
  const a = getAdminRow(user, id);
  if (a.status === 'published') throw U.conflict('公告已发布，如需修改请直接编辑或先撤回');
  const pubAt = input.publish_at !== undefined ? (input.publish_at ? require('./submissions.cjs').checkDateTime(input.publish_at, '发布时间') : '') : (a.publish_at || '');
  const scheduled = Boolean(pubAt && pubAt > now());
  const status = scheduled ? 'scheduled' : 'published';
  tx(() => {
    db.prepare("UPDATE announcements SET status=?, publish_at=?, published_at=?, withdrawn_at=NULL, updated_at=datetime('now') WHERE id=?")
      .run(status, pubAt || now(), scheduled ? null : now(), a.id);
    writeAudit({ actor: user, action: scheduled ? 'announcement_scheduled' : 'announcement_published', targetType: 'announcement', targetId: a.id, oldState: a.status, newState: status, detail: `${a.title}${scheduled ? ' · 计划 ' + pubAt : ''}`, ip });
  });
  if (!scheduled) {
    const fresh = db.prepare('SELECT * FROM announcements WHERE id=?').get(a.id);
    for (const uid of recipients(fresh)) {
      if (uid === user.id) continue;
      notifyUser(uid, { type: 'announcement_published', title: `新公告：${fresh.title}`, content: fresh.summary || fresh.content.slice(0, 100), link: '/space#/announcements', email: false });
    }
  }
  return { ok: true, status, announcement: format(db.prepare('SELECT * FROM announcements WHERE id=?').get(a.id)) };
}
function withdraw(user, id, ip = '') {
  const a = getAdminRow(user, id);
  if (!['published', 'scheduled'].includes(a.status)) throw U.conflict('只有已发布或待发布的公告可以撤回');
  tx(() => {
    db.prepare("UPDATE announcements SET status='withdrawn', withdrawn_at=datetime('now'), updated_at=datetime('now') WHERE id=?").run(a.id);
    writeAudit({ actor: user, action: 'announcement_withdrawn', targetType: 'announcement', targetId: a.id, oldState: a.status, newState: 'withdrawn', detail: a.title, ip });
  });
  return { ok: true, status: 'withdrawn' };
}
function setPin(user, id, pinned, ip = '') {
  const a = getAdminRow(user, id);
  if (!canManageAny(user) && a.visibility !== 'college') throw U.forbidden('学院账号只能置顶本学院范围公告');
  const v = pinned ? 1 : 0;
  tx(() => {
    db.prepare("UPDATE announcements SET is_pinned=?, updated_at=datetime('now') WHERE id=?").run(v, a.id);
    writeAudit({ actor: user, action: v ? 'announcement_pinned' : 'announcement_unpinned', targetType: 'announcement', targetId: a.id, oldState: a.is_pinned ? 'pinned' : 'normal', newState: v ? 'pinned' : 'normal', detail: a.title, ip });
  });
  return { ok: true, is_pinned: v };
}
function remove(user, id, ip = '') {
  const a = getAdminRow(user, id);
  if (a.status !== 'draft') throw U.conflict('只有草稿公告可以删除，已发布的公告请使用撤回');
  tx(() => {
    if (a.attachment_stored) ST.removeFile(a.attachment_stored);
    db.prepare('DELETE FROM announcements WHERE id=?').run(a.id);
    writeAudit({ actor: user, action: 'announcement_draft_deleted', targetType: 'announcement', targetId: a.id, oldState: 'draft', newState: 'deleted', detail: a.title, ip });
  });
  return { ok: true };
}
function uploadAttachment(user, id, { name, buffer }, ip = '') {
  const a = getAdminRow(user, id);
  if (!['draft', 'scheduled', 'withdrawn'].includes(a.status)) throw U.conflict('已发布公告不可更换附件，请先撤回后再上传');
  const path = require('node:path');
  if (!['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.zip', '.rar', '.7z', '.png', '.jpg', '.jpeg', '.webp', '.txt'].includes(path.extname(String(name || '')).toLowerCase())) throw U.bad('公告附件仅支持 PDF / Office 文档 / 图片 / 压缩包 / txt');
  const meta = ST.saveFile(buffer, name, 'announcements');
  tx(() => {
    const old = a.attachment_stored;
    db.prepare("UPDATE announcements SET attachment_name=?, attachment_stored=?, updated_at=datetime('now') WHERE id=?").run(meta.original_name, meta.stored_name, a.id);
    if (old) ST.removeFile(old);
    writeAudit({ actor: user, action: 'announcement_attachment_uploaded', targetType: 'announcement', targetId: a.id, newState: meta.original_name, detail: meta.original_name, ip });
  });
  return { ok: true, attachment_name: meta.original_name, size: meta.size };
}
function attachmentFile(user, id) {
  const a = db.prepare('SELECT * FROM announcements WHERE id=?').get(Number(id));
  if (!a) throw U.notFound('公告不存在');
  const manage = Boolean(user) && ((canManageAny(user) && (a.school_id || 1) === (user.school_id || 1)) || canManageOwnCollege(user, a));
  if (!manage && !canSee(user, a)) throw U.notFound('公告不存在或未发布');
  if (!a.attachment_stored) throw U.notFound('该公告没有附件');
  return { name: a.attachment_name || '公告附件', stored: a.attachment_stored, mime: ST.MIME[require('node:path').extname(a.attachment_stored).toLowerCase()] || 'application/octet-stream' };
}

module.exports = { publishDueAnnouncements, canSee, isRead, listPublic, getPublic, markRead, listAdmin, getAdmin, create, update, publish, withdraw, setPin, remove, uploadAttachment, attachmentFile, format };