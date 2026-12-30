// V7.0 学校级 AI 数据（备赛计划 / 赛事知识库）：严格按学校隔离，记录 AI 使用日志，受模块授权与软件授权约束
const { db, tx } = require('./db.cjs');
const U = require('./util.cjs');
const TEN = require('./tenant.cjs');
const { writeAudit } = require('./audit.cjs');

function requireUser(user) {
  if (!user) throw U.unauthorized('请先登录');
  if (!user.school_id) throw U.forbidden('当前账号未绑定学校');
  return user;
}
function canManage(user) {
  return Boolean(user && user.roles && user.roles.some(r => ['school_admin', 'super_admin', 'center_director', 'center_staff'].includes(r)));
}
function assertAi(user, moduleCode) {
  requireUser(user);
  TEN.assertLicense(user.school_id);
  TEN.assertModule(user.school_id, moduleCode);
}
const PLAN_VISIBLE = '该备赛计划仅本人及本校管理员可见';

/* ---------------- AI 备赛计划 ---------------- */
function listPlans(user, params = {}) {
  assertAi(user, 'ai_prep');
  const q = params.get ? params : new URLSearchParams(params);
  const where = ['school_id=?'], args = [user.school_id];
  if (!canManage(user)) { where.push('user_id=?'); args.push(user.id); }
  else if (q.get('mine') === '1') { where.push('user_id=?'); args.push(user.id); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(title LIKE ? OR coalesce(goal,\'\') LIKE ?)'); args.push(kw, kw); }
  const rows = db.prepare(`SELECT id, school_id, user_id, college_id, title, goal, plan_json, created_at, updated_at FROM preparation_plans WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 100`).all(...args);
  return { rows: rows.map(r => ({ ...r, plan: U.jsonParse(r.plan_json || '{}', {}), plan_json: undefined })), note: PLAN_VISIBLE };
}
function createPlan(user, input = {}, ip = '') {
  assertAi(user, 'ai_prep');
  const title = U.reqStr(input.title, 80, '计划名称');
  const goal = U.str(input.goal, 300, '备赛目标');
  let plan = input.plan !== undefined ? input.plan : (input.plan_json !== undefined ? input.plan_json : {});
  if (typeof plan === 'string') {
    if (plan.length > 20000) throw U.bad('计划内容过长');
    try { plan = JSON.parse(plan); } catch { plan = { text: plan }; }
  }
  if (!plan || typeof plan !== 'object') throw U.bad('备赛计划内容格式不正确');
  const planStr = JSON.stringify(plan);
  if (planStr.length > 20000) throw U.bad('备赛计划内容不能超过 20000 字符');
  if (planStr === '{}' && !goal) throw U.bad('请填写备赛目标或计划内容');
  const prof = db.prepare('SELECT college_id FROM user_profiles WHERE user_id=?').get(user.id) || {};
  const id = tx(() => {
    const info = db.prepare('INSERT INTO preparation_plans(school_id,user_id,college_id,title,goal,plan_json) VALUES (?,?,?,?,?,?)')
      .run(user.school_id, user.id, prof.college_id || null, title, goal || null, planStr);
    const pid = Number(info.lastInsertRowid);
    TEN.recordAiUsage(user.school_id, { feature: 'preparation_plan', action: 'generate', userId: user.id, collegeId: prof.college_id || null, tokens: Number(input.tokens) || 0, meta: { plan_id: pid } });
    writeAudit({ actor: user, action: 'ai_prep_plan_created', targetType: 'preparation_plan', targetId: pid, newState: 'created', detail: title, ip });
    return pid;
  });
  return { ok: true, plan: getPlan(user, id) };
}
function getPlan(user, id) {
  assertAi(user, 'ai_prep');
  const r = db.prepare('SELECT * FROM preparation_plans WHERE id=? AND school_id=?').get(Number(id), user.school_id);
  if (!r) throw U.notFound('备赛计划不存在');
  if (r.user_id !== user.id && !canManage(user)) throw U.forbidden('无权查看他人的备赛计划');
  return { ...r, plan: U.jsonParse(r.plan_json || '{}', {}), plan_json: undefined };
}
function updatePlan(user, id, input = {}, ip = '') {
  const cur = getPlan(user, id);
  if (cur.user_id !== user.id && !canManage(user)) throw U.forbidden('无权修改他人的备赛计划');
  const title = input.title === undefined ? cur.title : U.reqStr(input.title, 80, '计划名称');
  const goal = input.goal === undefined ? cur.goal : U.str(input.goal, 300, '备赛目标');
  let plan = input.plan !== undefined ? input.plan : (input.plan_json !== undefined ? input.plan_json : cur.plan);
  if (typeof plan === 'string') { try { plan = JSON.parse(plan); } catch { plan = { text: plan }; } }
  const planStr = JSON.stringify(plan || {});
  if (planStr.length > 20000) throw U.bad('备赛计划内容不能超过 20000 字符');
  tx(() => {
    db.prepare("UPDATE preparation_plans SET title=?, goal=?, plan_json=?, updated_at=datetime('now') WHERE id=? AND school_id=?").run(title, goal || null, planStr, cur.id, user.school_id);
    writeAudit({ actor: user, action: 'ai_prep_plan_updated', targetType: 'preparation_plan', targetId: cur.id, detail: title, ip });
  });
  return { ok: true, plan: getPlan(user, cur.id) };
}
function deletePlan(user, id, ip = '') {
  const cur = getPlan(user, id);
  if (cur.user_id !== user.id && !canManage(user)) throw U.forbidden('无权删除他人的备赛计划');
  tx(() => {
    db.prepare('DELETE FROM preparation_plans WHERE id=? AND school_id=?').run(cur.id, user.school_id);
    writeAudit({ actor: user, action: 'ai_prep_plan_deleted', targetType: 'preparation_plan', targetId: cur.id, detail: cur.title, ip });
  });
  return { ok: true };
}

/* ---------------- 赛事知识库文档 ---------------- */
function visibleKnowledgeWhere(user) {
  const where = ['school_id=?'], args = [user.school_id];
  if (canManage(user)) return { where, args };
  const prof = db.prepare('SELECT college_id FROM user_profiles WHERE user_id=?').get(user.id) || {};
  where.push("(visibility='school' OR owner_user_id=?)");
  args.push(user.id);
  if (prof.college_id) { where[where.length - 1] = "((visibility='school' OR owner_user_id=?) OR (visibility='college' AND college_id=?))"; args.push(prof.college_id); }
  return { where, args };
}
function listKnowledge(user, params = {}) {
  assertAi(user, 'ai_assistant');
  const q = params.get ? params : new URLSearchParams(params);
  const { where, args } = visibleKnowledgeWhere(user);
  if (q.get('category')) { where.push('category=?'); args.push(q.get('category').trim()); }
  if (q.get('q')) { const kw = '%' + q.get('q').trim() + '%'; where.push('(title LIKE ? OR content LIKE ? OR coalesce(tags,\'\') LIKE ?)'); args.push(kw, kw, kw); }
  const rows = db.prepare(`SELECT id, school_id, college_id, owner_user_id, title, category, content, tags, visibility, created_at, updated_at FROM knowledge_documents WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 100`).all(...args);
  return { rows, scope: canManage(user) ? 'school' : 'visible' };
}
function createKnowledge(user, input = {}, ip = '') {
  assertAi(user, 'ai_assistant');
  const title = U.reqStr(input.title, 100, '文档标题');
  const content = U.reqStr(input.content, 20000, '文档内容');
  const category = U.str(input.category, 40, '分类');
  const tags = U.str(input.tags, 100, '标签');
  const visibility = String(input.visibility || 'school');
  if (!['school', 'college', 'private'].includes(visibility)) throw U.bad('可见范围只能为 school / college / private');
  const prof = db.prepare('SELECT college_id FROM user_profiles WHERE user_id=?').get(user.id) || {};
  if (visibility === 'college' && !prof.college_id) throw U.bad('你尚未绑定学院，不能创建仅本学院可见的知识文档');
  const id = tx(() => {
    const info = db.prepare('INSERT INTO knowledge_documents(school_id,college_id,title,category,content,tags,owner_user_id,visibility) VALUES (?,?,?,?,?,?,?,?)')
      .run(user.school_id, visibility === 'college' ? prof.college_id : (prof.college_id || null), title, category || null, content, tags || null, user.id, visibility);
    const kid = Number(info.lastInsertRowid);
    TEN.recordAiUsage(user.school_id, { feature: 'knowledge_document', action: 'create', userId: user.id, collegeId: prof.college_id || null, meta: { document_id: kid } });
    writeAudit({ actor: user, action: 'knowledge_document_created', targetType: 'knowledge_document', targetId: kid, detail: title, ip });
    return kid;
  });
  return { ok: true, document: getKnowledge(user, id) };
}
function getKnowledge(user, id) {
  assertAi(user, 'ai_assistant');
  const r = db.prepare('SELECT * FROM knowledge_documents WHERE id=? AND school_id=?').get(Number(id), user.school_id);
  if (!r) throw U.notFound('知识文档不存在');
  if (!canManage(user) && r.owner_user_id !== user.id && r.visibility !== 'school') {
    if (r.visibility === 'college') {
      const prof = db.prepare('SELECT college_id FROM user_profiles WHERE user_id=?').get(user.id) || {};
      if (!prof.college_id || prof.college_id !== r.college_id) throw U.notFound('知识文档不存在');
    } else throw U.notFound('知识文档不存在');
  }
  return r;
}
function updateKnowledge(user, id, input = {}, ip = '') {
  const cur = getKnowledge(user, id);
  if (cur.owner_user_id !== user.id && !canManage(user)) throw U.forbidden('无权修改他人创建的知识文档');
  const title = input.title === undefined ? cur.title : U.reqStr(input.title, 100, '文档标题');
  const content = input.content === undefined ? cur.content : U.reqStr(input.content, 20000, '文档内容');
  const category = input.category === undefined ? cur.category : (U.str(input.category, 40, '分类') || null);
  const tags = input.tags === undefined ? cur.tags : (U.str(input.tags, 100, '标签') || null);
  const visibility = input.visibility === undefined ? cur.visibility : String(input.visibility);
  if (!['school', 'college', 'private'].includes(visibility)) throw U.bad('可见范围只能为 school / college / private');
  const prof = db.prepare('SELECT college_id FROM user_profiles WHERE user_id=?').get(user.id) || {};
  if (visibility === 'college' && !cur.college_id && !prof.college_id) throw U.bad('缺少学院信息，不能设为仅本学院可见');
  tx(() => {
    db.prepare(`UPDATE knowledge_documents SET title=?, category=?, content=?, tags=?, visibility=?, college_id=CASE WHEN ?='college' THEN coalesce(college_id, ?) ELSE college_id END, updated_at=datetime('now') WHERE id=? AND school_id=?`)
      .run(title, category, content, tags, visibility, prof.college_id || null, cur.id, user.school_id);
    writeAudit({ actor: user, action: 'knowledge_document_updated', targetType: 'knowledge_document', targetId: cur.id, detail: title, ip });
  });
  return { ok: true, document: getKnowledge(user, cur.id) };
}
function deleteKnowledge(user, id, ip = '') {
  const cur = getKnowledge(user, id);
  if (cur.owner_user_id !== user.id && !canManage(user)) throw U.forbidden('无权删除他人创建的知识文档');
  tx(() => {
    db.prepare('DELETE FROM knowledge_documents WHERE id=? AND school_id=?').run(cur.id, user.school_id);
    writeAudit({ actor: user, action: 'knowledge_document_deleted', targetType: 'knowledge_document', targetId: cur.id, detail: cur.title, ip });
  });
  return { ok: true };
}

module.exports = {
  listPlans, createPlan, getPlan, updatePlan, deletePlan,
  listKnowledge, createKnowledge, getKnowledge, updateKnowledge, deleteKnowledge
};