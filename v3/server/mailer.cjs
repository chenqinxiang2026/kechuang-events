// 邮件发送模块：SMTP 配置全部来自环境变量，密钥不写入代码或仓库。
// 环境变量：SMTP_HOST SMTP_PORT SMTP_SECURE(true/false) SMTP_USER SMTP_PASS MAIL_FROM MAIL_FROM_NAME APP_BASE_URL
// 测试/本地无 SMTP 时可设 MAIL_TRANSPORT=json，邮件写入内存 outbox（不真正外发），便于自动化测试。
const nodemailer = require('nodemailer');

const outbox = [];
let cached = null;

function envConfig() {
  return {
    host: process.env.SMTP_HOST || '',
    port: Number(process.env.SMTP_PORT || 465),
    secure: String(process.env.SMTP_SECURE ?? 'true') !== 'false',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.MAIL_FROM || process.env.SMTP_USER || '',
    fromName: process.env.MAIL_FROM_NAME || '广东科技学院科创赛事中心',
    baseUrl: process.env.APP_BASE_URL || 'http://127.0.0.1:3100'
  };
}

function isConfigured() {
  if (process.env.MAIL_TRANSPORT === 'json') return true;
  const c = envConfig();
  return Boolean(c.host && c.user && c.pass && c.from);
}

function buildTransport() {
  if (process.env.MAIL_TRANSPORT === 'json' || process.env.MAIL_TRANSPORT === 'capture') return nodemailer.createTransport({ jsonTransport: true });
  const c = envConfig();
  if (!c.host || !c.user || !c.pass) return null;
  return nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure,
    auth: { user: c.user, pass: c.pass },
    tls: { rejectUnauthorized: String(process.env.SMTP_REJECT_UNAUTHORIZED ?? 'true') !== 'false' },
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000
  });
}

function friendlyError(err) {
  const code = err && (err.code || err.responseCode);
  const msg = String((err && err.message) || err || '未知错误');
  if (code === 'EAUTH' || /535|authentication/i.test(msg)) return '邮箱认证失败，请检查 SMTP 账号与授权码（SMTP_USER / SMTP_PASS）';
  if (code === 'ECONNECTION' || code === 'ETIMEDOUT' || code === 'ESOCKET' || code === 'EDNS') return '无法连接邮件服务器，请检查 SMTP_HOST、SMTP_PORT 与网络';
  if (/self signed|certificate/i.test(msg)) return '邮件服务器证书校验失败，请检查服务器证书配置';
  return '邮件发送失败：' + msg.replace(/[\r\n]+/g, ' ').slice(0, 160);
}

async function sendMail({ to, subject, text, html }) {
  if (process.env.MAIL_TRANSPORT === 'capture' || process.env.MAIL_TRANSPORT === 'json') {
    if (!cached || cached.kind !== process.env.MAIL_TRANSPORT) { cached = { kind: process.env.MAIL_TRANSPORT, transport: buildTransport() }; }
  } else if (!cached || cached.kind !== 'smtp') {
    const t = buildTransport();
    if (!t) throw new Error('邮件服务未配置：请设置 SMTP_HOST、SMTP_PORT、SMTP_USER、SMTP_PASS、MAIL_FROM 环境变量');
    cached = { kind: 'smtp', transport: t };
  }
  const c = envConfig();
  try {
    const info = await cached.transport.sendMail({
      from: `"${c.fromName}" <${c.from || 'no-reply@localhost'}>`,
      to, subject, text, html: html || undefined
    });
    // 仅测试/本地 capture 模式写入内存 outbox 供测试读取验证码；生产模式不落盘、不打印验证码，避免进入日志。
    if (process.env.MAIL_TRANSPORT === 'json' || process.env.MAIL_TRANSPORT === 'capture') {
      outbox.push({ to, subject, text, at: new Date().toISOString(), message: info && info.message ? String(info.message) : undefined });
    }
    return { ok: true };
  } catch (err) {
    const e = new Error(friendlyError(err));
    e.cause = err;
    throw e;
  }
}

function resetTransport() { cached = null; }

function wrap(title, lines) {
  const text = lines.join('\n');
  const html = `<div style="font-family:'Microsoft YaHei',Arial,sans-serif;color:#17243b;line-height:1.7"><h2 style="color:#1f3c88">${title}</h2>${lines.map(l => `<p>${String(l).replace(/[<>&]/g, s => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[s]))}</p>`).join('')}<hr><p style="color:#62728a;font-size:12px">广东科技学院·科创赛事中心 V3.0</p></div>`;
  return { text, html };
}

function appLink(pathname) {
  return envConfig().baseUrl.replace(/\/$/, '') + pathname;
}

module.exports = { sendMail, isConfigured, outbox, resetTransport, wrap, appLink, envConfig };