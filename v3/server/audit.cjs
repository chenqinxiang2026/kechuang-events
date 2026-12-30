// 审计日志：所有关键写操作记录操作人、角色、目标、原状态、新状态与意见
const { db } = require('./db.cjs');

function writeAudit({ actor = null, action, targetType, targetId = null, oldState = null, newState = null, detail = '', ip = '' }) {
  const roleCodes = actor && actor.roles ? actor.roles.join(',') : (actor && actor._primaryRole) || '';
  const info = db.prepare(`INSERT INTO audit_logs(actor_user_id,actor_role,action,target_type,target_id,old_state,new_state,detail,ip) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(actor ? actor.id : null, roleCodes, action, targetType, targetId === null ? null : String(targetId), oldState, newState, typeof detail === 'string' ? detail : JSON.stringify(detail), ip || '');
  return Number(info.lastInsertRowid);
}

function listAudit({ action, targetType, targetId, actorId, from, to, limit = 100, offset = 0 } = {}) {
  const where = ['1=1'], args = [];
  if (action) { where.push('a.action LIKE ?'); args.push('%' + action + '%'); }
  if (targetType) { where.push('a.target_type=?'); args.push(targetType); }
  if (targetId) { where.push('a.target_id=?'); args.push(String(targetId)); }
  if (actorId) { where.push('a.actor_user_id=?'); args.push(Number(actorId)); }
  if (from) { where.push('a.created_at>=?'); args.push(from); }
  if (to) { where.push('a.created_at<=?'); args.push(to + ' 23:59:59'); }
  const total = db.prepare(`SELECT count(*) n FROM audit_logs a WHERE ${where.join(' AND ')}`).get(...args).n;
  const rows = db.prepare(`SELECT a.*, u.name actor_name, u.email actor_email FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ? OFFSET ?`).all(...args, Math.min(Number(limit) || 100, 500), Number(offset) || 0);
  return { total, rows };
}

module.exports = { writeAudit, listAudit };