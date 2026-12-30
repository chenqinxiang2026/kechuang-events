// 站内通知 + 重要通知邮件。邮件发送失败只记录在通知的 email_status/email_error 中，绝不抛出异常影响报名等业务数据。
const { db } = require('./db.cjs');
const mailer = require('./mailer.cjs');
const { NOTIFY_TYPES } = require('./constants.cjs');

const pendingEmails = new Set();
function track(p) {
  pendingEmails.add(p);
  p.finally(() => pendingEmails.delete(p));
  return p;
}
async function waitForEmails() {
  while (pendingEmails.size) await Promise.allSettled([...pendingEmails]);
}

function defaultSettings() {
  return { email_enabled: 1, deadline_reminder: 1, review_result: 1, invitation: 1, guidance: 1, system_alert: 1 };
}
function getSettings(userId) {
  return db.prepare('SELECT * FROM notification_settings WHERE user_id=?').get(userId) || defaultSettings();
}
function ensureSettings(userId) {
  db.prepare('INSERT OR IGNORE INTO notification_settings(user_id) VALUES (?)').run(userId);
}
function updateSettings(userId, patch) {
  ensureSettings(userId);
  const keys = ['email_enabled', 'deadline_reminder', 'review_result', 'invitation', 'guidance', 'system_alert'];
  const cur = getSettings(userId);
  const next = keys.map(k => (k in patch ? (patch[k] ? 1 : 0) : cur[k]));
  db.prepare(`UPDATE notification_settings SET ${keys.map(k => k + '=?').join(',')}, updated_at=datetime('now') WHERE user_id=?`).run(...next, userId);
  return getSettings(userId);
}

// 创建站内通知；按用户通知设置决定是否同时发邮件。返回通知 id。
function notifyUser(userId, { type, title, content, link = null, eventId = null, email = true }) {
  const def = NOTIFY_TYPES[type] || { setting: null, email: false };
  const settings = getSettings(userId);
  const emailAllowed = Boolean(email && def.email && settings.email_enabled && (!def.setting || settings[def.setting]));
  const targetUser = db.prepare('SELECT school_id FROM users WHERE id=?').get(userId);
  const info = db.prepare(`INSERT INTO notifications(user_id,school_id,type,title,content,link,event_id,email_status) VALUES (?,?,?,?,?,?,?,?)`)
    .run(userId, (targetUser && targetUser.school_id) || 1, type, title, content, link, eventId, emailAllowed ? 'pending' : 'not_requested');
  const id = Number(info.lastInsertRowid);
  if (emailAllowed) {
    const user = db.prepare('SELECT email,name FROM users WHERE id=?').get(userId);
    if (user) {
      const lines = [content];
      if (link) lines.push('查看详情：' + mailer.appLink(link));
      const body = mailer.wrap(title, lines);
      const job = (async () => {
        try {
          await mailer.sendMail({ to: user.email, subject: '【科创赛事中心】' + title, text: body.text, html: body.html });
          db.prepare("UPDATE notifications SET email_status='sent', email_error=NULL WHERE id=?").run(id);
        } catch (err) {
          try { db.prepare("UPDATE notifications SET email_status='failed', email_error=? WHERE id=?").run(String(err.message || err).slice(0, 200), id); } catch {}
        }
      })();
      track(job);
    }
  }
  return id;
}

function listNotifications(userId, { unreadOnly = false, limit = 50 } = {}) {
  const rows = db.prepare(`SELECT * FROM notifications WHERE user_id=? ${unreadOnly ? 'AND read_at IS NULL' : ''} ORDER BY id DESC LIMIT ?`).all(userId, Math.min(Number(limit) || 50, 200));
  return rows;
}

module.exports = { notifyUser, getSettings, ensureSettings, updateSettings, listNotifications, defaultSettings, waitForEmails };