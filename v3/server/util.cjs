// 通用工具与校验
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (msg, extra) => new HttpError(400, msg, extra);
const unauthorized = (msg = '请先登录') => new HttpError(401, msg);
const forbidden = (msg = '没有权限执行该操作') => new HttpError(403, msg);
const notFound = (msg = '记录不存在') => new HttpError(404, msg);
const conflict = (msg) => new HttpError(409, msg);
const tooMany = (msg, extra) => new HttpError(429, msg, extra);

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
function normEmail(v) { return String(v ?? '').trim().toLowerCase(); }
function checkEmail(v) {
  const e = normEmail(v);
  if (!e || e.length > 120 || !EMAIL_RE.test(e)) throw bad('请输入正确的邮箱地址');
  return e;
}
function checkPassword(v) {
  const s = String(v ?? '');
  if (s.length < 8 || s.length > 64) throw bad('密码长度需为 8-64 位');
  if (!/[A-Za-z]/.test(s) || !/\d/.test(s)) throw bad('密码需同时包含字母和数字');
  return s;
}
function str(v, max = 200, label = '内容') {
  const s = String(v ?? '').trim();
  if (s.length > max) throw bad(`${label}长度不能超过 ${max} 个字符`);
  return s;
}
function reqStr(v, max, label) {
  const s = str(v, max, label);
  if (!s) throw bad(`请填写${label}`);
  return s;
}
function checkDate(v, label = '日期') {
  if (v === '' || v === null || v === undefined) return '';
  const s = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || !Number.isFinite(Date.parse(s + 'T00:00:00Z')) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s) throw bad(`${label}格式无效，应为 YYYY-MM-DD`);
  return s;
}
function todayCN() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}
function jsonParse(s, fallback) {
  try { return JSON.parse(s); } catch { return fallback; }
}
function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  // 仅当部署在可信反向代理后才采信 X-Forwarded-For 的第一段
  if (process.env.TRUST_PROXY === '1' && xf) return String(xf).split(',')[0].trim();
  return req.socket.remoteAddress || '';
}
function maskEmail(e) {
  const [a, b] = String(e).split('@');
  if (!b) return '***';
  return a.slice(0, 2) + '***@' + b;
}
function csvCell(v) {
  return '"' + String(v ?? '').replace(/"/g, '""') + '"';
}
function toCsv(headers, rows) {
  return '\ufeff' + [headers, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}

module.exports = {
  HttpError, bad, unauthorized, forbidden, notFound, conflict, tooMany,
  normEmail, checkEmail, checkPassword, str, reqStr, checkDate, todayCN, jsonParse,
  parseCookies, clientIp, maskEmail, toCsv
};