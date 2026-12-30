/* 公共前端工具：所有动态文本插入页面前统一经过 esc() 转义，防止 XSS */
(function () {
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  let csrf = '';

  async function api(url, opts = {}) {
    const method = opts.method || 'GET';
    const headers = { ...(opts.headers || {}) };
    let body;
    if (opts.raw !== undefined) { body = opts.raw; headers['Content-Type'] = 'application/octet-stream'; }
    else if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body); }
    if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
    let r;
    try { r = await fetch(url, { method, headers, body, credentials: 'same-origin' }); }
    catch (e) { throw new Error('网络连接失败，请检查服务是否已启动'); }
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await r.json() : await r.text();
    if (!r.ok) {
      const err = new Error((data && data.error) || ('请求失败（' + r.status + '）'));
      err.status = r.status; err.data = data;
      if (r.status === 401 && opts.onUnauthorized) opts.onUnauthorized(err);
      throw err;
    }
    return data;
  }
  async function downloadFile(url, fallbackName) {
    const headers = {};
    let r;
    try { r = await fetch(url, { headers, credentials: 'same-origin' }); } catch { throw new Error('网络连接失败'); }
    if (!r.ok) { let msg = '下载失败'; try { const j = await r.json(); msg = j.error || msg; } catch {} throw new Error(msg); }
    const blob = await r.blob();
    let name = fallbackName || 'download';
    const cd = r.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/);
    if (m) name = decodeURIComponent(m[1]);
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 3000);
  }

  function toast(text, type = '') {
    let wrap = $('#kc-toast-wrap');
    if (!wrap) { wrap = document.createElement('div'); wrap.id = 'kc-toast-wrap'; wrap.className = 'toast-wrap'; document.body.appendChild(wrap); }
    const t = document.createElement('div'); t.className = 'toast ' + type; t.textContent = text; wrap.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }

  function closeModal() { const b = $('#kc-modal'); if (b) b.remove(); document.body.style.overflow = ''; }
  function modal({ title = '', html = '', foot = '', size = '', onMount = null } = {}) {
    closeModal();
    const back = document.createElement('div'); back.id = 'kc-modal'; back.className = 'modal-backdrop';
    back.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true">
      <div class="modal-head"><h3>${esc(title)}</h3><button class="iconbtn" data-close aria-label="关闭">✕</button></div>
      <div class="modal-body">${html}</div>${foot ? `<div class="modal-foot">${foot}</div>` : ''}</div>`;
    back.addEventListener('click', e => { if (e.target === back || e.target.closest('[data-close]')) closeModal(); });
    document.body.appendChild(back); document.body.style.overflow = 'hidden';
    if (onMount) onMount(back);
    return back;
  }
  function confirmDialog(title, text, okLabel = '确定') {
    return new Promise(resolve => {
      const back = modal({
        title, size: 'narrow', html: `<p class="muted">${esc(text)}</p>`,
        foot: `<button class="btn" data-cancel>取消</button><button class="btn primary" data-ok>${esc(okLabel)}</button>`,
        onMount(el) {
          $('[data-cancel]', el).onclick = () => { closeModal(); resolve(false); };
          $('[data-ok]', el).onclick = () => { closeModal(); resolve(true); };
        }
      });
      back.addEventListener('click', e => { if (e.target === back) resolve(false); });
    });
  }

  function statusClass(label) {
    if (['报名中', '已核验', '审核通过', '已完成', 'accepted', 'approved', 'active', 'verified', '已接受'].includes(label)) return 'st-green';
    if (['即将开始', '待核验', '审核退回', '已取消', 'self_reported', '自填 · 待核验', 'pending', '待审核', 'returned', 'rejected', 'rejected', '未通过', '核验未通过'].includes(label)) {
      if (['审核退回', 'rejected', '核验未通过', 'rejected'].includes(label)) return 'st-red';
      if (['pending', '待审核', 'pending_review'].includes(label)) return 'st-blue';
      return 'st-orange';
    }
    if (['pending_review', '待审核', '待提交', 'pending_submit', 'draft', '草稿'].includes(label)) return 'st-blue';
    if (['已截止', '已结束', 'cancelled', 'revoked', 'disbanded', 'disabled', '停用'].includes(label)) return 'st-gray';
    if (['已完成', 'completed', 'verified', '已核验', 'approved', '审核通过', 'accepted'].includes(label)) return 'st-green';
    if (['审核退回', 'returned', 'rejected', '核验未通过'].includes(label)) return 'st-red';
    return 'st-gray';
  }
  const REG_STATUS = { draft: '草稿', pending_submit: '待提交', pending_review: '待审核', approved: '审核通过', returned: '审核退回', cancelled: '已取消', completed: '已完成' };
  function fmtTime(s) {
    if (!s) return '—';
    const d = new Date(String(s).replace(' ', 'T') + (String(s).includes('Z') ? '' : 'Z'));
    if (isNaN(d)) return String(s);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtDate(s) { return s || '待定'; }
  function courseLabel(mode) { return mode === 'internal' ? '站内报名' : mode === 'external' ? '官网报名登记' : (mode === 'both' ? '站内/官网均可' : mode); }
  function roleLabel(code) { return { student: '学生', teacher: '指导教师', college_admin: '学院赛事管理员', center_staff: '赛事中心工作人员', center_director: '赛事中心负责人', super_admin: '超级管理员' }[code] || code; }

  window.KC = { esc, $, $$, api, downloadFile, toast, modal, closeModal, confirmDialog, statusClass, REG_STATUS, fmtTime, fmtDate, courseLabel, roleLabel, setCsrf: v => { csrf = v || ''; }, getCsrf: () => csrf };
})();