// 上传文件存储：随机文件名、扩展名白名单、大小限制；原始文件名仅用于展示与下载
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const U = require('./util.cjs');

const UPLOAD_DIR = process.env.V3_UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
const MAX_SIZE = Number(process.env.V3_MAX_UPLOAD_MB || 10) * 1024 * 1024;
const MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip', '.rar': 'application/vnd.rar', '.7z': 'application/x-7z-compressed', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8'
};
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp'];

function ensureDir(sub = '') {
  const dir = sub ? path.join(UPLOAD_DIR, sub) : UPLOAD_DIR;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function cleanName(name) {
  const base = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(-120);
  if (!base || base === '.' || base === '..') throw U.bad('文件名无效');
  return base;
}
function saveFile(buffer, originalName, sub = '') {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw U.bad('上传内容为空');
  if (buffer.length > MAX_SIZE) throw U.bad(`文件大小不能超过 ${Math.round(MAX_SIZE / 1024 / 1024)}MB`);
  const original = cleanName(originalName);
  const ext = path.extname(original).toLowerCase();
  if (!MIME[ext]) throw U.bad('不支持的文件类型，仅支持 pdf/图片/Office 文档/zip/rar/7z/txt');
  const stored = crypto.randomUUID() + ext;
  const dir = ensureDir(sub);
  fs.writeFileSync(path.join(dir, stored), buffer);
  return { stored_name: sub ? sub + '/' + stored : stored, original_name: original, size: buffer.length, mime: MIME[ext], ext };
}
function resolveSafe(storedName) {
  const full = path.resolve(UPLOAD_DIR, String(storedName));
  if (!full.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) throw U.bad('文件路径无效');
  return full;
}
function fileExists(storedName) { try { return fs.existsSync(resolveSafe(storedName)); } catch { return false; } }
function readPath(storedName) { return resolveSafe(storedName); }
function removeFile(storedName) { try { const p = resolveSafe(storedName); if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} }

module.exports = { UPLOAD_DIR, MAX_SIZE, MIME, IMAGE_EXT, ensureDir, saveFile, resolveSafe, fileExists, readPath, removeFile, cleanName };