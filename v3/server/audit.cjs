// 审计日志：所有关键写操作记录操作人、操作角色、所属学院、模块、目标、原状态、新状态、结果与意见
// 审计记录只允许追加（数据库触发器禁止 UPDATE / DELETE），系统不提供修改或删除审计日志的接口
const { db } = require('./db.cjs');

const MODULE_RULES = [
  [/^(user_login|login_failed|login_locked|logout|password_|email_|user_registered|email_code)/, 'auth'],
  [/^(org_|college_|role_granted|role_assigned|role_revoked|member_|school_)/, 'org'],
  [/^event_/, 'event'],
  [/^submission_|^competition_/, 'submission'],
  [/^registration_/, 'registration'],
  [/^team_/, 'team'],
  [/^guidance_/, 'guidance'],
  [/^award_/, 'award'],
  [/^announcement_/, 'announcement'],
  [/^settings_|^tenant_/, 'settings'],
  [/^platform_|^license_|^module_|^sync_|^domain_|^onboarding_|^authconfig_/, 'platform'],
  [/^file_|^upload_/, 'file'],
  [/^audit_/, 'audit']
];
function moduleOf(action) {
  for (const [re, m] of MODULE_RULES) if (re.test(String(action || ''))) return m;
  return 'other';
}
function actorCollegeOf(actor) {
  if (!actor) return '';
  if (Array.isArray(actor.collegeScopes) && actor.collegeScopes.length) return [...new Set(actor.collegeScopes.map(x => String(x).trim()).filter(Boolean))].join('、');
  if (actor.profile && actor.profile.college) return String(actor.profile.college).trim();
  return '';
}

function writeAudit({ actor = null, action, targetType, targetId = null, oldState = null, newState = null, detail = '', ip = '', module = null, result = 'success', schoolId = null, actorCollege = null }) {
  const roleCodes = actor && actor.roles ? actor.roles.join(',') : (actor && actor._primaryRole) || '';
  const college = actorCollege !== null ? actorCollege : actorCollegeOf(actor);
  const school = schoolId || (actor && actor.school_id) || 1;
  const mod = module || moduleOf(action);
  const info = db.prepare(`INSERT INTO audit_logs(actor_user_id,actor_role,action,target_type,target_id,old_state,new_state,detail,ip,module,result,actor_college,school_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(actor ? actor.id : null, roleCodes, action, targetType, targetId === null ? null : String(targetId), oldState === null || oldState === undefined ? null : String(oldState),
      newState === null || newState === undefined ? null : String(newState), typeof detail === 'string' ? detail : JSON.stringify(detail), ip || '', mod, result === 'failed' ? 'failed' : 'success', college || null, school);
  return Number(info.lastInsertRowid);
}

function listAudit({ action, targetType, targetId, actorId, module, result, actorCollege, keyword, schoolId, from, to, limit = 100, offset = 0 } = {}) {
  const where = ['1=1'], args = [];
  if (schoolId) { where.push('a.school_id=?'); args.push(Number(schoolId)); }
  if (action) { where.push('a.action LIKE ?'); args.push('%' + action + '%'); }
  if (targetType) { where.push('a.target_type=?'); args.push(targetType); }
  if (targetId) { where.push('a.target_id=?'); args.push(String(targetId)); }
  if (actorId) { where.push('a.actor_user_id=?'); args.push(Number(actorId)); }
  if (module) { where.push('a.module=?'); args.push(module); }
  if (result) { where.push('a.result=?'); args.push(result); }
  if (actorCollege) { where.push("a.actor_college LIKE ?"); args.push('%' + actorCollege + '%'); }
  if (keyword) {
    const kw = '%' + String(keyword).trim() + '%';
    where.push("(a.action LIKE ? OR a.target_type LIKE ? OR coalesce(a.target_id,'') LIKE ? OR coalesce(a.detail,'') LIKE ? OR coalesce(u.name,'') LIKE ?)");
    args.push(kw, kw, kw, kw, kw);
  }
  if (from) { where.push('a.created_at>=?'); args.push(from); }
  if (to) { where.push('a.created_at<=?'); args.push(to + ' 23:59:59'); }
  const total = db.prepare(`SELECT count(*) n FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT a.*, u.name actor_name, u.email actor_email FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...args, Math.min(Number(limit) || 100, 500), Number(offset) || 0);
  return { total, rows };
}

module.exports = { writeAudit, listAudit, moduleOf };