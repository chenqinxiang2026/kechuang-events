/* 广东科技学院·科创赛事中心 V5.0 工作台
 * 学院工作台 / 赛事中心总控驾驶舱 / 赛事审核发布 / 赛事运营 / 公告中心 / 数据中心 / 组织架构 / 学校管理 / 系统设置
 * 通过 window.KC5 向 space.js 注册菜单与页面；所有请求走 window.KC.api（自带 CSRF 头）；全量 HTML 经 esc() 转义。
 */
(function () {
  'use strict';
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function ui() { return window.KC || {}; }
  async function call(url, opts) { return ui().api(url, opts); }
  function toast(t, type) { if (ui().toast) ui().toast(t, type || ''); }
  function dlg(o) { return ui().modal ? ui().modal(o) : null; }
  function closeDlg() { if (ui().closeModal) ui().closeModal(); }
  async function confirmDlg(title, text, ok) { if (ui().confirmDialog) return ui().confirmDialog(title, text, ok); return window.confirm(text); }
  function fmtTime(s) { if (!s) return '—'; const str = String(s).replace('T', ' '); return str.slice(0, 16); }
  function fmtDay(s) { return s ? String(s).slice(0, 10) : '—'; }
  function num(v) { return Number(v) || 0; }
  function short(v, n) { const s = String(v == null ? '' : v); return s.length > n ? s.slice(0, n - 1) + '…' : s; }
  function objFromForm(form) { const o = {}; new FormData(form).forEach((v, k) => { o[k] = typeof v === 'string' ? v.trim() : v; }); return o; }
  function qs(o) { const p = new URLSearchParams(); Object.entries(o || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') p.set(k, v); }); const s = p.toString(); return s ? '?' + s : ''; }
  function loading(text) { return `<div class="v5-card"><div class="state loading"><span class="spinner"></span>${esc(text || '正在加载…')}</div></div>`; }
  function empty(text) { return `<div class="v5-empty">${esc(text || '暂无数据')}</div>`; }

  const V = { me: null, collegeId: null, collegeCache: {} };
  async function me() {
    if (!V.me) { const r = await call('/api/me'); V.me = r && r.user ? r.user : null; }
    return V.me;
  }
  function hasPerm(p) { return !!(V.me && (V.me.permissions || []).includes(p)); }
  function on(root, sel, fn) { root.querySelectorAll(sel).forEach(el => { el.onclick = ev => fn(ev, el); }); }

  /* ============================== 通用 UI 片段 ============================== */
  const TONE = {
    published: 'green', approved: 'green', school_approved: 'green', completed: 'green', active: 'green', verified: 'green', success: 'green',
    submitted: 'blue', under_review: 'blue', pending_review: 'blue', college_approved: 'blue', scheduled: 'blue', pending_submit: 'blue',
    draft: '', returned: 'amber', offline: 'amber', rejected: 'red', cancelled: 'red', withdrawn: 'amber', archived: '', disabled: 'red',
    self_reported: 'amber', failed: 'red'
  };
  function chip(label, tone) { return `<span class="v5-chip ${tone || ''}">${esc(label == null ? '—' : label)}</span>`; }
  function stChip(label, key) { return chip(label, TONE[key] || ''); }

  function kpi(label, value, sub, tone) {
    return `<div class="v5-kpi ${tone ? 'tone-' + tone : ''}"><div class="k-label">${esc(label)}</div><div class="k-value">${esc(value)}</div>${sub ? `<div class="k-sub">${esc(sub)}</div>` : ''}</div>`;
  }
  function card(title, body, extra) {
    return `<section class="v5-card"><div class="v5-card-head"><h3>${esc(title)}</h3>${extra ? `<div class="sub">${extra}</div>` : ''}</div>${body}</section>`;
  }
  function table(cols, rows, renderRow, emptyText) {
    if (!rows || !rows.length) return `<div class="v5-table-empty">${esc(emptyText || '暂无数据')}</div>`;
    return `<div class="v5-table-wrap"><table class="v5-table"><thead><tr>${cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map(renderRow).join('')}</tbody></table></div>`;
  }
  function field(label, input, cls) { return `<label class="field ${cls || ''}"><span>${esc(label)}</span>${input}</label>`; }
  function selectInput(name, options, current, placeholder, extraAttr) {
    const opts = options.map(o => { const [val, label] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(current == null ? '' : current) === String(val) ? 'selected' : ''}>${esc(label)}</option>`; }).join('');
    return `<select name="${esc(name)}" ${extraAttr || ''}>${placeholder ? `<option value="">${esc(placeholder)}</option>` : ''}${opts}</select>`;
  }
  function formModal(title, bodyHtml, submitText, onSubmit, size) {
    dlg({
      title, size: size || '', html: `<form id="v5Form" class="v5-form" autocomplete="off">${bodyHtml}<div class="full v5-form-actions"><span class="v5-form-msg small" id="v5FormMsg"></span><button type="button" class="btn" id="v5Cancel">取消</button><button type="submit" class="btn primary">${esc(submitText || '保存')}</button></div></form>`,
      onMount(root) {
        const form = root.querySelector('#v5Form');
        const msg = root.querySelector('#v5FormMsg');
        root.querySelector('#v5Cancel').onclick = closeDlg;
        form.onsubmit = async ev => {
          ev.preventDefault();
          const btn = form.querySelector('button[type=submit]'); btn.disabled = true; msg.textContent = '';
          try { await onSubmit(objFromForm(form), form); } catch (err) { msg.textContent = '操作失败：' + (err.message || err); } finally { btn.disabled = false; }
        };
      }
    });
  }

  /* ============================== 内联 SVG 图表（无外部库） ============================== */
  const PALETTE = ['#2b5fd9', '#17794a', '#b8892b', '#c8102e', '#5b3bb5', '#0e7490', '#a15c07', '#64708a'];
  function chartBars(items, opts) {
    const data = (items || []).map(d => ({ label: String(d.label == null ? '' : d.label), value: num(d.value), color: d.color })).filter(d => d.value > 0);
    if (!data.length) return '<div class="v5-chart-empty">暂无数据</div>';
    const W = 560, rowH = 28, top = 6, labelW = 132, valW = 44;
    const H = top * 2 + data.length * rowH;
    const max = Math.max(1, ...data.map(d => d.value));
    const barMax = W - labelW - valW - 10;
    let rows = '';
    data.forEach((d, i) => {
      const y = top + i * rowH, w = Math.max(d.value > 0 ? 3 : 0, Math.round(d.value / max * barMax));
      const color = d.color || PALETTE[i % PALETTE.length];
      rows += `<text x="${labelW - 8}" y="${y + 18}" text-anchor="end" font-size="12" fill="#44506b">${esc(short(d.label, 11))}</text>`
        + `<rect x="${labelW}" y="${y + 6}" width="${barMax}" height="14" rx="4" fill="#eef2fa"></rect>`
        + `<rect x="${labelW}" y="${y + 6}" width="${w}" height="14" rx="4" fill="${color}"></rect>`
        + `<text x="${labelW + w + 6}" y="${y + 18}" font-size="12" font-weight="600" fill="#1b2742">${esc(d.value)}</text>`;
    });
    return `<div class="v5-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc((opts && opts.label) || '条形统计图')}" preserveAspectRatio="xMinYMin meet">${rows}</svg></div>`;
  }
  function chartDonut(items, opts) {
    const data = (items || []).map((d, i) => ({ label: String(d.label == null ? '' : d.label), value: num(d.value), color: d.color || PALETTE[i % PALETTE.length] })).filter(d => d.value > 0);
    const total = data.reduce((s, d) => s + d.value, 0);
    if (!total) return '<div class="v5-chart-empty">暂无数据</div>';
    const R = 54, C = 2 * Math.PI * R; let off = 0, segs = '';
    data.forEach(d => {
      const len = d.value / total * C;
      segs += `<circle cx="80" cy="80" r="${R}" fill="none" stroke="${d.color}" stroke-width="22" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 80 80)"></circle>`;
      off += len;
    });
    const legend = `<div class="v5-legend">${data.map(d => `<span><i style="background:${d.color}"></i>${esc(d.label)} · ${esc(d.value)}</span>`).join('')}</div>`;
    return `<div class="v5-chart"><svg viewBox="0 0 160 160" role="img" aria-label="${esc((opts && opts.label) || '占比图')}" style="max-width:210px;margin:0 auto"><circle cx="80" cy="80" r="${R}" fill="none" stroke="#eef2fa" stroke-width="22"></circle>${segs}<text x="80" y="78" text-anchor="middle" font-size="20" font-weight="700" fill="#0f1b33">${esc(total)}</text><text x="80" y="96" text-anchor="middle" font-size="11" fill="#64708a">${esc((opts && opts.center) || '总计')}</text></svg></div>${legend}`;
  }
  function chartLine(keys, series, opts) {
    if (!keys || !keys.length) return '<div class="v5-chart-empty">暂无数据</div>';
    const W = 560, H = 200, L = 42, R = 14, T = 16, B = 30;
    const all = [];
    series.forEach(s => keys.forEach(k => all.push(num(s.values && s.values[k]))));
    const max = Math.max(1, ...all);
    const step = (W - L - R) / Math.max(1, keys.length - 1);
    let grid = '';
    for (let i = 0; i <= 4; i++) {
      const y = T + (H - T - B) * i / 4, val = Math.round(max * (1 - i / 4));
      grid += `<line x1="${L}" y1="${y}" x2="${W - R}" y2="${y}" stroke="#edf1f8" stroke-width="1"></line><text x="${L - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#8a95ac">${val}</text>`;
    }
    let xs = '', lines = '';
    keys.forEach((k, i) => { const x = L + step * i; xs += `<text x="${x}" y="${H - 10}" text-anchor="middle" font-size="10" fill="#64708a">${esc(String(k).slice(2).replace('-', '/'))}</text>`; });
    series.forEach(s => {
      const pts = keys.map((k, i) => { const x = L + step * i, v = num(s.values && s.values[k]), y = T + (H - T - B) * (1 - v / max); return [x, y, v]; });
      lines += `<polyline fill="none" stroke="${s.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}"></polyline>`;
      lines += pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.2" fill="#fff" stroke="${s.color}" stroke-width="2"><title>${esc(p[2])}</title></circle>`).join('');
    });
    const legend = `<div class="v5-legend">${series.map(s => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`).join('')}</div>`;
    return `<div class="v5-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc((opts && opts.label) || '趋势图')}">${grid}${xs}${lines}</svg></div>${legend}`;
  }

  /* ============================== 学院工作台上下文 ============================== */
  function wsUrl() { return '/api/college/workspace' + (V.collegeId ? '?college_id=' + encodeURIComponent(V.collegeId) : ''); }
  async function wsSafe() {
    try { return { ws: await call(wsUrl()) }; }
    catch (err) {
      if (err.status === 400) { const r = await call('/api/org/college-options'); return { need: true, options: (r.rows || []).filter(c => c.status === 'active') }; }
      throw err;
    }
  }
  function collegeSelectHtml(list, current) {
    if (!list || list.length <= 1 && !current) return '';
    return `<select id="v5CollegeSel" aria-label="切换学院" style="min-width:190px">${(list || []).map(c => `<option value="${esc(c.id)}" ${String(current || '') === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>`;
  }
  function bindCollegeSelect(root, view, loader) {
    const sel = root.querySelector('#v5CollegeSel');
    if (!sel) return;
    sel.onchange = () => { V.collegeId = sel.value || null; V.collegeCache = {}; loader(); };
  }
  function needCollege(view, options, loader) {
    const sel = `<select id="v5CollegeSel" class="v5-college-need"><option value="">请选择要查看的学院</option>${options.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>`;
    view.innerHTML = `<div class="v5-page"><div class="v5-card"><div class="v5-card-head"><h3>请选择学院</h3></div><div class="v5-note">当前账号为校级范围，请选择要进入的学院工作台。</div><div class="v5-toolbar" style="margin-top:12px">${sel}</div></div></div>`;
    bindCollegeSelect(view, view, loader);
  }

  /* ============================== 1. 学院概览 ============================== */
  async function renderCollege(view) {
    const load = async () => {
      view.innerHTML = loading('正在加载学院工作台…');
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const st = d.stats || {};
      const counts = d.registration_counts || {};
      const subCounts = d.submission_counts || {};
      const awardCounts = d.award_counts || {};
      const tasks = (d.pending_tasks || []).map(t => {
        const href = String(t.link || '#/college').replace('/space#/', '#/');
        const hot = t.count > 0;
        return `<a class="v5-task ${hot ? 'hot' : 'zero'}" href="${esc(href)}"><span class="t-label">${esc(t.label)}</span><span class="t-count">${esc(t.count)}</span></a>`;
      }).join('');
      const sel = collegeSelectHtml(d.my_colleges, d.college.id);
      const regDonut = chartDonut([
        { label: '待审核', value: counts.pending_review || 0, color: '#2b5fd9' },
        { label: '已通过', value: (counts.approved || 0) + (counts.completed || 0), color: '#17794a' },
        { label: '已退回', value: counts.returned || 0, color: '#a15c07' },
        { label: '草稿/待提交', value: (counts.draft || 0) + (counts.pending_submit || 0), color: '#94a3b8' },
        { label: '已取消', value: counts.cancelled || 0, color: '#c8102e' }
      ], { label: '报名状态分布', center: '报名' });
      const awardDonut = chartDonut([
        { label: '学生自填（未认证）', value: awardCounts.self_reported || 0, color: '#b8892b' },
        { label: '学院审核通过', value: awardCounts.college_approved || 0, color: '#2b5fd9' },
        { label: '学校赛事中心认证', value: awardCounts.school_approved || 0, color: '#17794a' },
        { label: '审核未通过', value: awardCounts.rejected || 0, color: '#c8102e' }
      ], { label: '获奖认证分布', center: '获奖' });
      const subBars = chartBars((Object.keys(subCounts).length ? Object.keys(subCounts).map(k => ({ label: (d.recent_submissions && d.recent_submissions.find(s => s.status === k) && d.recent_submissions.find(s => s.status === k).status_label) || k, value: subCounts[k] })) : []), { label: '学院赛事状态分布' });
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero">
          <div>
            <h2>${esc(d.college.name)} · 学院工作台</h2>
            <p>${esc(d.college.code)}${d.college.short_name ? ' · ' + esc(d.college.short_name) : ''}${d.term ? ' · ' + esc(d.term) : ''}${d.semester ? ' · ' + esc(d.semester) : ''}</p>
            <div class="v5-hero-meta">${(d.my_role_in_college || []).map(x => `<span class="v5-chip">${esc(x.role_name)}</span>`).join('') || '<span class="v5-chip">成员</span>'}${d.permissions && d.permissions.can_event_manage ? '<span class="v5-chip gold">可提交学院赛事</span>' : ''}</div>
          </div>
          <div class="v5-hero-actions">${sel}<button type="button" class="btn small" id="v5WsRefresh">刷新数据</button></div>
        </div>
        <section class="v5-card"><div class="v5-card-head"><h3>待处理事项</h3><span class="sub">点击跳转到对应办理页面</span></div><div class="v5-tasks">${tasks || empty('暂无待办')}</div></section>
        <div class="v5-grid cols-4">
          ${kpi('学院学生', st.students, '已绑定本学院学籍资料')}
          ${kpi('学院团队', st.teams, '正常运行中的团队', 'purple')}
          ${kpi('学院提交赛事', st.submissions_total, '已发布 ' + num(st.submissions_published) + ' · 审核中 ' + num(st.submissions_pending_review))}
          ${kpi('待审核报名', st.registrations_pending, '报名总数 ' + num(st.registrations_total) + ' · 通过 ' + num(st.registrations_approved), 'gold')}
          ${kpi('获奖总数', st.awards_total, '学校认证 ' + num(st.awards_school_approved) + ' · 学院通过 ' + num(st.awards_college_approved), 'green')}
          ${kpi('待学院初审获奖', st.awards_self_reported, '学生自填、尚未认证', 'red')}
          ${kpi('学院工作人员', ((st.members || {}).leader || 0) + '/' + ((st.members || {}).admin || 0) + '/' + ((st.members || {}).staff || 0), '负责人 / 管理员 / 工作人员')}
          ${kpi('学院公告', st.announcements_published, '已发布公告')}
        </div>
        <div class="v5-grid side">
          ${card('报名状态分布', regDonut)}
          ${card('获奖认证分布', awardDonut)}
        </div>
        ${card('学院赛事状态分布', subBars)}
        <div class="v5-grid side">
          ${card('最近赛事提交', table(['赛事', '类型', '状态', '更新'], d.recent_submissions || [], s => `<tr><td><div class="cell-main">${esc(s.title)}</div><div class="cell-sub">${esc(s.type_label || '')}</div></td><td>${esc(s.type_label || '')}</td><td>${stChip(s.status_label || s.status, s.status)}</td><td class="small">${esc(fmtTime(s.updated_at))}</td></tr>`, '暂无赛事提交'))}
          ${card('最近公告', table(['标题', '状态', '发布时间'], d.recent_announcements || [], a => `<tr><td>${a.is_pinned ? chip('置顶', 'gold') + ' ' : ''}${esc(a.title)}</td><td>${stChip(a.status_label || a.status, a.status)}</td><td class="small">${esc(fmtTime(a.published_at || a.updated_at))}</td></tr>`, '暂无公告'))}
        </div>
        <div class="v5-grid side">
          ${card('最近报名', table(['学生', '赛事', '状态', '时间'], d.recent_registrations || [], r => `<tr><td><div class="cell-main">${esc(r.user_name)}</div><div class="cell-sub">${esc(r.student_no || r.major || r.user_email || '')}</div></td><td>${esc(r.event_title || '')}</td><td>${stChip((ui().REG_STATUS && ui().REG_STATUS[r.status]) || r.status, r.status)}</td><td class="small">${esc(fmtTime(r.created_at))}</td></tr>`, '暂无报名'))}
          ${card('最近获奖', table(['学生', '赛事/项目', '认证状态'], d.recent_awards || [], a => `<tr><td>${esc(a.student_name)}</td><td>${esc(short(a.title, 18))}</td><td>${stChip(({ self_reported: '学生自填（未认证）', college_approved: '学院审核通过', school_approved: '学校赛事中心认证', rejected: '审核未通过' })[a.official_status] || a.official_status, a.official_status)}</td></tr>`, '暂无获奖'))}
        </div>
      </div>`;
      bindCollegeSelect(view, view, load);
      view.querySelector('#v5WsRefresh').onclick = load;
    };
    await load();
  }

  /* ============================== 2. 学院赛事提交 ============================== */
  const SUB_TYPES = { college_internal: '学院内部赛事', college_hosted: '学院承办赛事', school_level_apply: '学院组织的校级赛事申请', national_recommend: '学院推荐的全国赛事' };
  async function metaOptions() {
    if (!V.meta) V.meta = await call('/api/meta');
    return V.meta;
  }
  function submissionFormBody(meta, s) {
    const cats = (meta.categories || []).map(c => [c, c]);
    const types = Object.entries(SUB_TYPES);
    const v = s || {};
    return `
      ${field('赛事名称 *', `<input name="title" required maxlength="120" value="${esc(v.title || '')}">`, 'full')}
      ${field('赛事类型 *', selectInput('type', types, v.type || 'college_internal', ''))}
      ${field('赛事分类', selectInput('category', cats, v.category || '其他综合类竞赛', ''))}
      ${field('赛事级别', selectInput('level', meta.levels || [], v.level || '', '请选择'))}
      ${field('主办单位 *', `<input name="organizer" required maxlength="80" value="${esc(v.organizer || '')}">`)}
      ${field('承办单位', `<input name="host" maxlength="80" value="${esc(v.host || '')}">`)}
      ${field('报名开始 *', `<input name="signup_start" type="date" required value="${esc(fmtDay(v.signup_start || '')) === '—' ? '' : esc(fmtDay(v.signup_start))}">`)}
      ${field('报名截止 *', `<input name="signup_end" type="date" required value="${esc(fmtDay(v.signup_end || '')) === '—' ? '' : esc(fmtDay(v.signup_end))}">`)}
      ${field('报名方式', `<input name="registration_method" maxlength="500" value="${esc(v.registration_method || '')}" placeholder="如：站内报名 / 邮箱报名">`)}
      ${field('报名链接', `<input name="registration_url" maxlength="300" value="${esc(v.registration_url || '')}" placeholder="https://">`)}
      ${field('通知链接', `<input name="notice_url" maxlength="300" value="${esc(v.notice_url || '')}" placeholder="https://">`)}
      ${field('举办地点', `<input name="place" maxlength="80" value="${esc(v.place || '')}">`)}
      ${field('初赛日期', `<input name="preliminary" type="date" value="${esc(v.preliminary || '')}">`)}
      ${field('决赛日期', `<input name="final" type="date" value="${esc(v.final || '')}">`)}
      ${field('组队规则', `<input name="team_rule" maxlength="200" value="${esc(v.team_rule || '')}">`)}
      ${field('联系方式', `<input name="contact" maxlength="80" value="${esc(v.contact || '')}">`)}
      ${field('参赛对象', `<input name="audience" maxlength="500" value="${esc(v.audience || '')}">`, 'full')}
      ${field('报名条件', `<input name="requirements" maxlength="1000" value="${esc(v.requirements || '')}">`, 'full')}
      ${field('赛事简介 *', `<textarea name="intro" required maxlength="500">${esc(v.intro || '')}</textarea>`, 'full')}
      ${field('赛事说明', `<textarea name="description" maxlength="5000">${esc(v.description || '')}</textarea>`, 'full')}`;
  }
  function submissionPayload(o) {
    const keys = ['title', 'type', 'category', 'level', 'organizer', 'host', 'intro', 'description', 'audience', 'requirements', 'registration_method', 'registration_url', 'notice_url', 'signup_start', 'signup_end', 'preliminary', 'final', 'place', 'team_rule', 'contact'];
    const out = {}; keys.forEach(k => { if (o[k] !== undefined) out[k] = o[k]; });
    if (V.collegeId) out.college_id = Number(V.collegeId);
    return out;
  }
  async function openSubmissionForm(s, reload) {
    const meta = await metaOptions();
    formModal(s ? '编辑学院赛事（草稿）' : '新建学院赛事草稿', submissionFormBody(meta, s), s ? '保存草稿' : '创建草稿', async (o) => {
      if (s) await call('/api/college/submissions/' + s.id, { method: 'PUT', body: submissionPayload(o) });
      else await call('/api/college/submissions', { method: 'POST', body: submissionPayload(o) });
      closeDlg(); toast(s ? '草稿已保存' : '草稿已创建', 'ok'); reload();
    }, 'wide');
  }
  async function openSubmissionDetail(id, isReviewer, reload) {
    const d = await call((isReviewer ? '/api/admin/submissions/' : '/api/college/submissions/') + id);
    const s = d.submission || {};
    const records = d.records || [];
    const tl = records.length ? `<div class="v5-timeline">${records.map(r => `<div class="v5-tl-item"><div class="tl-time">${esc(fmtTime(r.created_at))}${r.reviewer_name ? ' · ' + esc(r.reviewer_name) : ''}</div><div class="tl-title">${esc(r.action_label || r.action)} ${r.from_status || r.to_status ? `<span class="tiny muted">${esc(r.from_status || '—')} → ${esc(r.to_status || '—')}</span>` : ''}</div><div class="tl-desc">${esc(r.note || '')}</div></div>`).join('')}</div>` : empty('暂无流转记录');
    const info = `<dl class="v5-kv">
      <dt>赛事名称</dt><dd>${esc(s.title)}</dd><dt>类型 / 分类</dt><dd>${esc(s.type_label || '')} · ${esc(s.category || '')}</dd>
      <dt>级别</dt><dd>${esc(s.level || '—')}</dd><dt>所属学院</dt><dd>${esc(s.college_name || '')}</dd>
      <dt>当前状态</dt><dd>${stChip(s.status_label || s.status, s.status)} × 第 ${esc(s.version_no || 1)} 版</dd>
      <dt>主办 / 承办</dt><dd>${esc(s.organizer || '—')} / ${esc(s.host || '—')}</dd>
      <dt>报名时间</dt><dd>${esc(fmtDay(s.signup_start))} 至 ${esc(fmtDay(s.signup_end))}</dd>
      <dt>报名方式</dt><dd>${esc(s.registration_method || '—')} ${s.registration_url ? ' · ' + esc(s.registration_url) : ''}</dd>
      <dt>初赛 / 决赛</dt><dd>${esc(fmtDay(s.preliminary))} / ${esc(fmtDay(s.final))}</dd>
      <dt>简介</dt><dd>${esc(s.intro || '')}</dd>
      <dt>说明</dt><dd>${esc(s.description || '')}</dd>
      <dt>附件</dt><dd>${s.attachment_name ? esc(s.attachment_name) + ` <button type="button" class="btn small" id="v5SubAtt">下载附件</button>` : '无'}</dd>
    </dl>`;
    dlg({ title: '学院赛事详情', size: 'wide', html: `<div class="v5-stack">${info}<h4 style="margin:14px 0 6px">审核流转记录</h4>${tl}</div>` });
    const b = document.querySelector('#v5SubAtt');
    if (b) b.onclick = async () => { try { await ui().downloadFile((isReviewer ? '/api/college/submissions/' : '/api/college/submissions/') + id + '/attachment', s.attachment_name || '赛事附件'); } catch (e) { toast(e.message, 'error'); } };
  }
  async function renderCollegeEvents(view) {
    const load = async () => {
      view.innerHTML = loading();
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const canManage = !!(d.permissions && d.permissions.can_event_manage);
      const list = await call('/api/college/submissions' + (V.collegeId ? '?college_id=' + encodeURIComponent(V.collegeId) : ''));
      const labels = list.status_labels || {};
      let rows = list.rows || [];
      const filter = V.evFilter || '';
      if (filter) rows = rows.filter(x => x.status === filter);
      const steps = ['draft', 'submitted', 'under_review', 'approved', 'scheduled', 'published', 'returned', 'withdrawn', 'archived'];
      const body = table(['赛事名称', '类型 / 分类', '状态', '版本', '更新', '操作'], rows, s => {
        const canEdit = canManage && ['draft', 'returned'].includes(s.status);
        return `<tr>
          <td><div class="cell-main">${esc(s.title)}</div><div class="cell-sub">${esc(s.organizer || '')}${s.publish_at ? ' · 计划发布 ' + esc(fmtTime(s.publish_at)) : ''}</div></td>
          <td>${esc(s.type_label || '')}<div class="cell-sub">${esc(s.category || '')}</div></td>
          <td>${stChip(s.status_label || labels[s.status] || s.status, s.status)}${s.reviewer_name ? `<div class="cell-sub">审核人 ${esc(s.reviewer_name)}</div>` : ''}</td>
          <td class="cell-num">v${esc(s.version_no || 1)}</td>
          <td class="small">${esc(fmtTime(s.updated_at))}</td>
          <td><div class="actions">
            <button type="button" class="btn small" data-act="detail" data-id="${esc(s.id)}">详情</button>
            ${canEdit ? `<button type="button" class="btn small" data-act="edit" data-id="${esc(s.id)}">编辑</button><button type="button" class="btn small primary" data-act="submit" data-id="${esc(s.id)}">提交审核</button><button type="button" class="btn small" data-act="del" data-id="${esc(s.id)}">删除</button>` : ''}
          </div></td></tr>`;
      }, canManage ? '暂无学院赛事，点击右上角「新建赛事草稿」开始' : '暂无学院赛事');
      const sel = collegeSelectHtml(d.my_colleges, d.college.id);
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院赛事提交</h2><p>学院发布/承办的赛事需经赛事中心审核（初审通过 → 发布上线）；草稿仅本院管理员可见</p><div class="v5-hero-meta"><span class="v5-chip">共 ${list.rows.length} 项</span><span class="v5-chip green">已发布 ${list.counts.published || 0}</span><span class="v5-chip blue">审核中 ${(list.counts.submitted || 0) + (list.counts.under_review || 0)}</span><span class="v5-chip amber">草稿/退回 ${(list.counts.draft || 0) + (list.counts.returned || 0)}</span></div></div>
          <div class="v5-hero-actions">${sel}${canManage ? '<button type="button" class="btn primary small" id="v5NewSub">新建赛事草稿</button>' : ''}</div></div>
        ${card('流程说明', `<div class="v5-steps">${steps.map(k => `<span class="v5-step">${esc(labels[k] || k)}</span>`).join('<span class="v5-arrow">→</span>')}</div><div class="v5-note" style="margin-top:10px">提交后进入赛事中心审核；审核通过后由赛事中心发布到公开赛事目录。被退回的赛事可修改后重新提交（版本号自动 +1）。</div>`)}
        ${card('学院赛事列表', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>状态筛选</span><select id="v5EvFilter"><option value="">全部状态</option>${Object.entries(labels).map(([k, v]) => `<option value="${esc(k)}" ${filter === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label></div>${body}`)}
      </div>`;
      bindCollegeSelect(view, view, load);
      const f = view.querySelector('#v5EvFilter'); if (f) f.onchange = () => { V.evFilter = f.value; load(); };
      const nb = view.querySelector('#v5NewSub'); if (nb) nb.onclick = () => openSubmissionForm(null, load).catch(e => toast(e.message, 'error'));
      on(view, '[data-act="detail"]', async (ev, el) => { try { await openSubmissionDetail(el.dataset.id, false, load); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="edit"]', async (ev, el) => { const s = (list.rows || []).find(x => String(x.id) === String(el.dataset.id)); if (s) openSubmissionForm(s, load).catch(e => toast(e.message, 'error')); });
      on(view, '[data-act="submit"]', async (ev, el) => {
        if (!(await confirmDlg('提交审核', '提交后赛事将进入赛事中心审核，确认提交？', '确认提交'))) return;
        try { await call('/api/college/submissions/' + el.dataset.id + '/submit', { method: 'POST', body: {} }); toast('已提交，等待赛事中心审核', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
      });
      on(view, '[data-act="del"]', async (ev, el) => {
        if (!(await confirmDlg('删除草稿', '删除后不可恢复，确认删除该赛事草稿？', '删除'))) return;
        try { await call('/api/college/submissions/' + el.dataset.id, { method: 'DELETE' }); toast('草稿已删除', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
      });
    };
    await load();
  }

  /* ============================== 3. 学院赛事进度（只读跟踪 + 审核记录） ============================== */
  async function renderCollegeProgress(view) {
    const load = async () => {
      view.innerHTML = loading();
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const list = await call('/api/college/submissions' + (V.collegeId ? '?college_id=' + encodeURIComponent(V.collegeId) : ''));
      const rows = (list.rows || []).filter(s => s.status !== 'draft');
      const flow = ['submitted', 'under_review', 'approved', 'scheduled', 'published'];
      const body = table(['赛事', '当前进度', '状态', '提交 / 发布', '操作'], rows, s => {
        const idx = flow.indexOf(s.status);
        const stepHtml = s.status === 'published' ? `<span class="v5-step done">已发布上线</span>` : flow.map((k, i) => `<span class="v5-step ${i <= idx ? 'done' : ''} ${i === idx ? 'cur' : ''}">${esc((list.status_labels || {})[k] || k)}</span>`).join('<span class="v5-arrow">→</span>');
        return `<tr><td><div class="cell-main">${esc(s.title)}</div><div class="cell-sub">${esc(s.college_name || '')} · v${esc(s.version_no || 1)}</div></td><td><div class="v5-steps">${stepHtml}</div></td><td>${stChip(s.status_label || s.status, s.status)}</td><td class="small">${esc(fmtTime(s.submitted_at))}<div class="cell-sub">${s.publish_at ? '计划发布 ' + esc(fmtTime(s.publish_at)) : ''}${s.published_at ? '已发布 ' + esc(fmtTime(s.published_at)) : ''}</div></td><td><button type="button" class="btn small" data-act="detail" data-id="${esc(s.id)}">流转记录</button></td></tr>`;
      }, '暂无可跟踪的学院赛事');
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院赛事进度</h2><p>跟踪已提交学院赛事的审核、发布进度与历史版本</p></div><div class="v5-hero-actions">${collegeSelectHtml(d.my_colleges, d.college.id)}</div></div>
        ${card('进度总览', body)}
      </div>`;
      bindCollegeSelect(view, view, load);
      on(view, '[data-act="detail"]', async (ev, el) => { try { await openSubmissionDetail(el.dataset.id, false, load); } catch (e) { toast(e.message, 'error'); } });
    };
    await load();
  }

  /* ============================== 4. 学院报名管理 ============================== */
  async function renderCollegeRegistrations(view) {
    const load = async () => {
      view.innerHTML = loading();
      const meU = await me();
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const canReview = (meU.permissions || []).includes('registration.review');
      const hero = `<div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院报名管理</h2><p>${canReview ? '审核本学院学生站内报名（通过 / 退回 / 标记完成），退回须填写原因' : '当前角色为协助查看：仅展示本学院最近的报名记录，审核操作由学院管理员或赛事中心完成'}</p></div><div class="v5-hero-actions">${collegeSelectHtml(d.my_colleges, d.college.id)}</div></div>`;
      if (!canReview) {
        view.innerHTML = `<div class="v5-page">${hero}${card('本学院最近报名', table(['学生', '赛事', '方式', '状态', '报名时间'], d.recent_registrations || [], x => `<tr><td><div class="cell-main">${esc(x.user_name)}</div><div class="cell-sub">${esc(x.student_no || '')} ${esc(x.major || '')}</div></td><td>${esc(x.event_title || '')}</td><td>${esc(x.mode === 'internal' ? '站内报名' : '官网报名登记')}</td><td>${stChip((ui().REG_STATUS && ui().REG_STATUS[x.status]) || x.status, x.status)}</td><td class="small">${esc(fmtTime(x.created_at))}</td></tr>`, '暂无报名记录'))}</div>`;
        bindCollegeSelect(view, view, load);
        return;
      }
      const status = V.regStatus || '';
      const data = await call('/api/review/registrations' + qs({ status: status || '', limit: 200 }));
      const rows = data.rows || [];
      const body = table(['学生', '赛事 / 团队', '方式', '状态', '提交时间', '操作'], rows, x => {
        const acts = [];
        if (x.status === 'pending_review') acts.push(`<button type="button" class="btn small primary" data-act="approve" data-id="${esc(x.id)}">通过</button><button type="button" class="btn small" data-act="return" data-id="${esc(x.id)}">退回</button>`);
        if (x.status === 'approved') acts.push(`<button type="button" class="btn small" data-act="complete" data-id="${esc(x.id)}">标记完成</button>`);
        return `<tr><td><div class="cell-main">${esc(x.applicant_name)}</div><div class="cell-sub">${esc(x.student_no || '')} ${esc(x.college || '')} ${esc(x.major || '')}</div></td><td>${esc(x.event_title || '')}<div class="cell-sub">${esc(x.team_name || '个人')} · ${esc(x.mode_label || '')}</div></td><td>${esc(x.mode_label || '')}</td><td>${stChip(x.status_label || x.status, x.status)}${x.review_note ? `<div class="cell-sub">${esc(x.review_note)}</div>` : ''}</td><td class="small">${esc(fmtTime(x.submitted_at || x.created_at))}</td><td><div class="actions">${acts.join('') || '<span class="small muted">—</span>'}</div></td></tr>`;
      }, '暂无符合条件的报名');
      const statusOpts = Object.entries(ui().REG_STATUS || {}).map(([k, v]) => [k, v]);
      view.innerHTML = `<div class="v5-page">${hero}
        ${card('报名审核列表', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>状态筛选</span>${selectInput('regStatus', statusOpts, status, '全部状态', 'id="v5RegStatus"')}</label><span class="v5-chip">共 ${esc(data.total || rows.length)} 条</span></div>${body}`)}
      </div>`;
      bindCollegeSelect(view, view, load);
      const fs = view.querySelector('#v5RegStatus'); if (fs) fs.onchange = () => { V.regStatus = fs.value; load(); };
      const act = async (id, action) => {
        let note = '';
        if (action === 'return') {
          const input = window.prompt('请填写退回原因（必填）：'); if (input == null) return; note = input.trim(); if (!note) { toast('退回必须填写原因', 'error'); return; }
        } else if (!(await confirmDlg('确认操作', ({ approve: '确认通过该报名？', complete: '确认将该报名标记为已完成？' })[action] || '确认执行？', '确认'))) return;
        try { await call('/api/review/registrations/' + id, { method: 'POST', body: { action, note } }); toast('操作成功', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
      };
      on(view, '[data-act="approve"]', (ev, el) => act(el.dataset.id, 'approve'));
      on(view, '[data-act="return"]', (ev, el) => act(el.dataset.id, 'return'));
      on(view, '[data-act="complete"]', (ev, el) => act(el.dataset.id, 'complete'));
    };
    await load();
  }

  /* ============================== 5. 学院学生 ============================== */
  async function renderCollegeStudents(view) {
    const load = async () => {
      view.innerHTML = loading();
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const kw = V.stuQ || '';
      const data = await call(`/api/org/colleges/${d.college.id}/students` + qs({ q: kw }));
      const rows = data.rows || [];
      const body = table(['学生', '学号', '专业 / 班级', '年级', '报名数', '获奖数', '资料核验'], rows, s => `<tr><td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub">${esc(s.email)}</div></td><td>${esc(s.student_no || '—')}</td><td>${esc(s.major || '—')}<div class="cell-sub">${esc(s.class_name || '')}</div></td><td>${esc(s.grade || '—')}</td><td class="cell-num">${esc(s.reg_count || 0)}</td><td class="cell-num">${esc(s.award_count || 0)}</td><td>${stChip(s.verify_status || '待核验', s.verify_status === '已核验' ? 'green' : 'amber')}</td></tr>`, '本学院暂无已绑定学籍资料的学生');
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院学生</h2><p>学院学生名册（学号 / 专业 / 班级 / 年级来自学生填写的学籍资料，标注「待核验」者尚未经管理员核验）</p><div class="v5-hero-meta"><span class="v5-chip">共 ${rows.length} 人</span></div></div><div class="v5-hero-actions">${collegeSelectHtml(d.my_colleges, d.college.id)}</div></div>
        ${card('学生名册', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>搜索姓名 / 邮箱 / 学号</span><input id="v5StuQ" value="${esc(kw)}" placeholder="输入关键词"></label><button type="button" class="btn small primary" id="v5StuSearch">查询</button></div>${body}`, d.permissions && d.permissions.can_people ? '可在「学院人员」中将学生归入本学院' : '')}
      </div>`;
      bindCollegeSelect(view, view, load);
      const go = () => { V.stuQ = (view.querySelector('#v5StuQ') || {}).value || ''; load(); };
      const b = view.querySelector('#v5StuSearch'); if (b) b.onclick = go;
      const inp = view.querySelector('#v5StuQ'); if (inp) inp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); go(); } };
    };
    await load();
  }

  /* ============================== 6. 学院获奖初审 ============================== */
  const OFFICIAL = { self_reported: '学生自填（未认证）', college_approved: '学院审核通过', school_approved: '学校赛事中心认证', rejected: '审核未通过' };
  async function awardRecordsModal(id) {
    const d = await call('/api/college/awards/' + id + '/records');
    const rows = d.rows || [];
    const html = rows.length ? `<div class="v5-timeline">${rows.map(r => `<div class="v5-tl-item"><div class="tl-time">${esc(fmtTime(r.created_at))}${r.reviewer_name ? ' · ' + esc(r.reviewer_name) : ''} · ${esc(r.stage === 'school' ? '学校终审' : r.stage === 'college' ? '学院初审' : r.stage || '')}</div><div class="tl-title">${esc(r.action === 'approve' ? '审核通过' : r.action === 'reject' ? '审核不通过' : (r.action || ''))}</div><div class="tl-desc">${esc(r.note || '')}</div></div>`).join('')}</div>` : empty('暂无审核记录');
    dlg({ title: '获奖审核记录', html });
  }
  function openAwardReview(a, action, reload, endpoint) {
    const isReject = action === 'reject';
    formModal((isReject ? '驳回' : '通过') + ' · ' + short(a.title, 22), `<div class="full v5-note">学生：${esc(a.student_name || '')}（${esc(a.student_no || '')}） · 赛事/项目：${esc(a.title)} · 获奖：${esc(a.award_level || '')} ${esc(a.award_name || '')}</div>${field(isReject ? '驳回原因（必填）' : '审核意见（选填）', `<textarea name="note" maxlength="300" ${isReject ? 'required' : ''}></textarea>`, 'full')}`, isReject ? '确认驳回' : '确认通过', async (o) => {
      await call(endpoint, { method: 'POST', body: { action, note: o.note || '' } });
      closeDlg(); toast(isReject ? '已驳回' : '审核通过', 'ok'); reload();
    });
  }
  async function renderCollegeAwards(view) {
    const load = async () => {
      view.innerHTML = loading();
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const st = V.awardStatus || '';
      const kw = V.awardQ || '';
      const data = await call('/api/college/awards' + qs({ official_status: st, q: kw }));
      const rows = data.rows || [];
      const canReview = !!data.can_review;
      const body = table(['学生', '赛事 / 项目', '获奖', '时间 / 指导教师', '认证状态', '操作'], rows, a => {
        const acts = [`<button type="button" class="btn small" data-act="records" data-id="${esc(a.id)}">记录</button>`];
        if (canReview && ['self_reported', 'rejected'].includes(a.official_status)) {
          acts.push(`<button type="button" class="btn small primary" data-act="approve" data-id="${esc(a.id)}">初审通过</button><button type="button" class="btn small" data-act="reject" data-id="${esc(a.id)}">驳回</button>`);
        }
        return `<tr><td><div class="cell-main">${esc(a.student_name || '')}</div><div class="cell-sub">${esc(a.student_no || '')} ${esc(a.major || '')}</div></td><td><div class="cell-main">${esc(a.title || '')}</div><div class="cell-sub">${esc(a.college_name || '')}</div></td><td>${esc(a.award_level || '')}<div class="cell-sub">${esc(a.award_name || '')}</div></td><td class="small">${esc(fmtDay(a.award_time))}<div class="cell-sub">${esc(a.teacher_names || '')}</div></td><td>${stChip(a.official_label || OFFICIAL[a.official_status] || a.official_status, a.official_status)}${a.college_verifier_name ? `<div class="cell-sub">初审：${esc(a.college_verifier_name)}</div>` : ''}${a.school_verifier_name ? `<div class="cell-sub">终审：${esc(a.school_verifier_name)}</div>` : ''}</td><td><div class="actions">${acts.join('')}</div></td></tr>`;
      }, '暂无获奖记录');
      const byId = {}; rows.forEach(a => { byId[a.id] = a; });
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院获奖初审</h2><p>学生自填获奖 → 学院初审（通过 / 驳回）→ 学校赛事中心终审认证；全流程留痕可追溯</p><div class="v5-hero-meta"><span class="v5-chip gold">学生自填 ${num(data.counts && data.counts.self_reported)}</span><span class="v5-chip blue">学院通过 ${num(data.counts && data.counts.college_approved)}</span><span class="v5-chip green">学校认证 ${num(data.counts && data.counts.school_approved)}</span><span class="v5-chip red">未通过 ${num(data.counts && data.counts.rejected)}</span></div></div><div class="v5-hero-actions">${collegeSelectHtml(d.my_colleges, d.college.id)}</div></div>
        ${card('获奖记录', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>认证状态</span>${selectInput('awardStatus', Object.entries(OFFICIAL), st, '全部状态', 'id="v5AwardStatus"')}</label><label class="field"><span>搜索学生 / 赛事 / 学号</span><input id="v5AwardQ" value="${esc(kw)}" placeholder="关键词"></label><button type="button" class="btn small primary" id="v5AwardSearch">查询</button></div>${body}`)}
      </div>`;
      bindCollegeSelect(view, view, load);
      const fs = view.querySelector('#v5AwardStatus'); if (fs) fs.onchange = () => { V.awardStatus = fs.value; load(); };
      const bq = view.querySelector('#v5AwardSearch'); if (bq) bq.onclick = () => { V.awardQ = (view.querySelector('#v5AwardQ') || {}).value || ''; load(); };
      on(view, '[data-act="records"]', async (ev, el) => { try { await awardRecordsModal(el.dataset.id); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="approve"]', (ev, el) => { const a = byId[el.dataset.id]; if (a) openAwardReview(a, 'approve', load, '/api/college/awards/' + a.id + '/review'); });
      on(view, '[data-act="reject"]', (ev, el) => { const a = byId[el.dataset.id]; if (a) openAwardReview(a, 'reject', load, '/api/college/awards/' + a.id + '/review'); });
    };
    await load();
  }

  /* ============================== 7. 公告中心（学院公告 / 校级公告管理共用） ============================== */
  async function openAnnouncementForm(existing, data, reload) {
    const a = existing || {};
    const cats = data.categories || [];
    const vis = data.visibilities || {};
    const canWide = !!data.can_school_wide;
    const visKeys = Object.keys(vis).filter(k => canWide || k === 'college');
    const prevVis = a.visibility || (canWide ? 'school_public' : 'college');
    const targetsHtml = (a.targets || []).map(t => `<input type="hidden" name="__t_${esc(t.target_type)}" value="${esc(t.target_value)}">`).join('');
    const catSel = cats.includes(a.category) ? a.category : (cats[0] || '通知公告');
    const html = `${field('标题 *', `<input name="title" required maxlength="120" value="${esc(a.title || '')}">`, 'full')}
      ${field('公告分类', selectInput('category', cats, catSel, ''))}
      ${field('可见范围', selectInput('visibility', visKeys.map(k => [k, vis[k] || k]), prevVis, '', 'id="v5AnnVis"'))}
      ${canWide ? field('所属学院（仅「指定学院」需要）', selectInput('college_id', (data.colleges || []).map(c => [c.id, c.name]), a.college_id || '', '不指定')) : `<input type="hidden" name="college_id" value="${esc(a.college_id || '')}">`}
      ${field('计划发布时间（留空立即发布）', `<input name="publish_at" type="datetime-local" value="${esc(a.publish_at ? String(a.publish_at).replace(' ', 'T').slice(0, 16) : '')}">`)}
      ${field('摘要', `<input name="summary" maxlength="300" value="${esc(a.summary || '')}">`, 'full')}
      ${field('正文 *', `<textarea name="content" required maxlength="8000" style="min-height:140px">${esc(a.content || '')}</textarea>`, 'full')}
      <div class="full v5-checks"><label class="check"><input type="checkbox" name="is_pinned" ${a.is_pinned ? 'checked' : ''}> 置顶公告</label><label class="check"><input type="checkbox" name="publish_now" ${existing && existing.status === 'published' ? 'checked' : ''}> 保存后立即发布</label></div>
      ${targetsHtml}`;
    formModal(existing ? '编辑公告' : '新建公告', html, existing ? '保存修改' : '创建公告', async (o, form) => {
      const body = { title: o.title, summary: o.summary || '', content: o.content, category: o.category || catSel, visibility: o.visibility, college_id: o.college_id ? Number(o.college_id) : null, is_pinned: !!form.querySelector('[name=is_pinned]').checked, publish_at: o.publish_at ? String(o.publish_at).replace('T', ' ').slice(0, 16) : '' };
      let id;
      if (existing) { await call('/api/admin/announcements/' + existing.id, { method: 'PUT', body }); id = existing.id; }
      else { const r = await call('/api/admin/announcements', { method: 'POST', body }); id = r.id; }
      if (form.querySelector('[name=publish_now]').checked && (!existing || existing.status !== 'published')) { await call('/api/admin/announcements/' + id + '/publish', { method: 'POST', body: {} }); }
      closeDlg(); toast('公告已保存', 'ok'); reload();
    }, 'wide');
  }
  async function openAnnouncementAttachment(id, reload) {
    const input = document.createElement('input'); input.type = 'file';
    input.onchange = async () => {
      const f = input.files && input.files[0]; if (!f) return;
      try { const buf = await f.arrayBuffer(); await call('/api/admin/announcements/' + id + '/attachment?name=' + encodeURIComponent(f.name), { method: 'POST', raw: buf }); toast('附件已上传', 'ok'); reload(); } catch (e) { toast(e.message, 'error'); }
    };
    input.click();
  }
  async function renderAnnouncementManager(view, titleText, subText) {
    const load = async () => {
      view.innerHTML = loading();
      const st = V.annStatus || ''; const kw = V.annQ || '';
      let data;
      try { data = await call('/api/admin/announcements' + qs({ status: st, q: kw })); }
      catch (err) { view.innerHTML = `<div class="v5-page"><div class="v5-card"><div class="v5-note danger">${esc(err.message || '无法加载公告')}</div></div></div>`; return; }
      const rows = data.rows || [];
      const STATUS_LABEL = { draft: '草稿', scheduled: '定时待发布', published: '已发布', withdrawn: '已撤回' };
      const byId = {}; rows.forEach(a => { byId[a.id] = a; });
      const body = table(['标题', '可见范围', '状态', '发布 / 更新', '操作'], rows, a => {
        const acts = [];
        acts.push(`<button type="button" class="btn small" data-act="edit" data-id="${esc(a.id)}">编辑</button>`);
        if (a.status !== 'published') acts.push(`<button type="button" class="btn small primary" data-act="publish" data-id="${esc(a.id)}">发布</button>`);
        if (a.status === 'published') acts.push(`<button type="button" class="btn small" data-act="withdraw" data-id="${esc(a.id)}">撤回</button>`);
        if (data.can_school_wide) acts.push(`<button type="button" class="btn small" data-act="pin" data-id="${esc(a.id)}">${a.is_pinned ? '取消置顶' : '置顶'}</button>`);
        acts.push(`<button type="button" class="btn small" data-act="attach" data-id="${esc(a.id)}">上传附件</button>`);
        if (a.status === 'draft' || a.status === 'withdrawn') acts.push(`<button type="button" class="btn small" data-act="del" data-id="${esc(a.id)}">删除</button>`);
        return `<tr><td><div class="cell-main">${a.is_pinned ? chip('置顶', 'gold') + ' ' : ''}${esc(a.title)}</div><div class="cell-sub">${esc(a.category || '')}${a.attachment_name ? ' · 附件：' + esc(a.attachment_name) : ''}${a.author_name ? ' · ' + esc(a.author_name) : ''}</div></td><td>${chip(a.visibility_label || a.visibility, a.visibility === 'school_public' ? 'blue' : '')}<div class="cell-sub">${esc(a.college_name || '')}</div></td><td>${stChip(STATUS_LABEL[a.status] || a.status, a.status)}</td><td class="small">${a.published_at ? '发布 ' + esc(fmtTime(a.published_at)) : '—'}<div class="cell-sub">更新 ${esc(fmtTime(a.updated_at))}${a.publish_at ? ' · 计划 ' + esc(fmtTime(a.publish_at)) : ''}</div></td><td><div class="actions">${acts.join('')}</div></td></tr>`;
      }, '暂无公告');
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(titleText)}</h2><p>${esc(subText)}</p><div class="v5-hero-meta"><span class="v5-chip">共 ${rows.length} 条</span>${data.can_school_wide ? '<span class="v5-chip gold">可发布全校公告</span>' : '<span class="v5-chip blue">仅限本学院范围公告</span>'}</div></div><div class="v5-hero-actions"><button type="button" class="btn primary small" id="v5NewAnn">新建公告</button></div></div>
        ${card('公告列表', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>状态</span>${selectInput('annStatus', Object.entries(STATUS_LABEL), st, '全部状态', 'id="v5AnnStatus"')}</label><label class="field"><span>搜索标题 / 正文</span><input id="v5AnnQ" value="${esc(kw)}" placeholder="关键词"></label><button type="button" class="btn small primary" id="v5AnnSearch">查询</button><span class="v5-spacer"></span><a class="btn small" href="#/college-notices">我的学院公告</a></div>${body}`)}
      </div>`;
      const fs = view.querySelector('#v5AnnStatus'); if (fs) fs.onchange = () => { V.annStatus = fs.value; load(); };
      const bq = view.querySelector('#v5AnnSearch'); if (bq) bq.onclick = () => { V.annQ = (view.querySelector('#v5AnnQ') || {}).value || ''; load(); };
      view.querySelector('#v5NewAnn').onclick = () => openAnnouncementForm(null, data, load).catch(e => toast(e.message, 'error'));
      on(view, '[data-act="edit"]', (ev, el) => { const a = byId[el.dataset.id]; if (a) openAnnouncementForm(a, data, load).catch(e => toast(e.message, 'error')); });
      on(view, '[data-act="publish"]', async (ev, el) => { try { await call('/api/admin/announcements/' + el.dataset.id + '/publish', { method: 'POST', body: {} }); toast('已发布', 'ok'); load(); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="withdraw"]', async (ev, el) => { if (!(await confirmDlg('撤回公告', '撤回后师生将不再看到该公告，确认撤回？', '撤回'))) return; try { await call('/api/admin/announcements/' + el.dataset.id + '/withdraw', { method: 'POST', body: {} }); toast('已撤回', 'ok'); load(); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="pin"]', async (ev, el) => { const a = byId[el.dataset.id]; try { await call('/api/admin/announcements/' + a.id + '/pin', { method: 'POST', body: { pinned: !a.is_pinned } }); toast('已更新', 'ok'); load(); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="del"]', async (ev, el) => { if (!(await confirmDlg('删除公告', '仅草稿/已撤回公告可删除，确认删除？', '删除'))) return; try { await call('/api/admin/announcements/' + el.dataset.id, { method: 'DELETE' }); toast('已删除', 'ok'); load(); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="attach"]', (ev, el) => openAnnouncementAttachment(el.dataset.id, load));
    };
    await load();
  }
  async function renderCollegeNotices(view) { return renderAnnouncementManager(view, '学院公告中心', '发布本学院范围公告（指定学院可见、可定向到本学院角色/年级）；全校公告由赛事中心发布'); }
  async function renderAnnouncements(view) { return renderAnnouncementManager(view, '赛事中心 · 公告中心', '发布校级公告、指定学院公告、角色公告与用户群体公告；支持定时发布、置顶、撤回、附件与已读统计'); }

  /* ============================== 8. 学院数据中心（按学院范围） ============================== */
  function dashboardFilterBar(prefix, d, extra) {
    const f = (d.scope && d.scope.filters) || {};
    const cols = d.colleges || [];
    return `<div class="v5-toolbar">
      <label class="field"><span>年份</span><input id="${prefix}Year" value="${esc(f.year || '')}" placeholder="如 2026" maxlength="4" style="width:96px"></label>
      <label class="field"><span>开始日期</span><input id="${prefix}From" type="date" value="${esc(f.from || '')}"></label>
      <label class="field"><span>结束日期</span><input id="${prefix}To" type="date" value="${esc(f.to || '')}"></label>
      ${cols.length ? `<label class="field"><span>学院</span><select id="${prefix}College"><option value="">全校</option>${cols.map(c => `<option value="${esc(c.id)}" ${String(d.scope.college_id || '') === String(c.id) ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      <button type="button" class="btn small primary" id="${prefix}Apply">应用筛选</button><button type="button" class="btn small" id="${prefix}Reset">重置</button>${extra || ''}
    </div>`;
  }
  function bindFilterBar(root, prefix, apply) {
    const g = id => ((root.querySelector('#' + prefix + id) || {}).value || '');
    const b = root.querySelector('#' + prefix + 'Apply'); if (b) b.onclick = () => apply({ year: g('Year'), from: g('From'), to: g('To'), college_id: g('College') });
    const r = root.querySelector('#' + prefix + 'Reset'); if (r) r.onclick = () => apply({ year: '', from: '', to: '', college_id: '' });
  }
  function dashboardHtml(d, opts) {
    const s = d.summary || {};
    const reg = d.regByStatus || {}, aw = d.awardByOfficial || {}, sub = d.subByStatus || {}, ev = d.evByScope || {}, cat = d.evByCategory || {}, urole = d.userByRole || {};
    const t = d.trends || { months: [], registrations: {}, awards: {}, submissions: {}, users: {} };
    const line = chartLine(t.months, [{ name: '报名数', color: '#2b5fd9', values: t.registrations }, { name: '获奖数', color: '#b8892b', values: t.awards }, { name: '学院赛事提交', color: '#17794a', values: t.submissions }], { label: '近 6 个月趋势' });
    const donutAward = chartDonut([{ label: OFFICIAL.self_reported, value: aw.self_reported || 0, color: '#b8892b' }, { label: OFFICIAL.college_approved, value: aw.college_approved || 0, color: '#2b5fd9' }, { label: OFFICIAL.school_approved, value: aw.school_approved || 0, color: '#17794a' }, { label: OFFICIAL.rejected, value: aw.rejected || 0, color: '#c8102e' }], { label: '获奖认证分布', center: '获奖' });
    const donutReg = chartDonut([{ label: '待审核', value: reg.pending_review || 0, color: '#2b5fd9' }, { label: '已通过', value: (reg.approved || 0) + (reg.completed || 0), color: '#17794a' }, { label: '已退回', value: reg.returned || 0, color: '#a15c07' }, { label: '草稿', value: (reg.draft || 0) + (reg.pending_submit || 0), color: '#94a3b8' }, { label: '已取消', value: reg.cancelled || 0, color: '#c8102e' }], { label: '报名状态分布', center: '报名' });
    const barScope = chartBars(Object.entries(ev).map(([k, v]) => ({ label: k, value: v })), { label: '已发布赛事来源范围' });
    const barCat = chartBars(Object.entries(cat).map(([k, v]) => ({ label: k, value: v })), { label: '已发布赛事分类分布' });
    const barRole = chartBars(Object.entries(urole).map(([k, v]) => ({ label: k, value: v })), { label: '用户角色分布' });
    const barSub = chartBars(Object.entries(sub).map(([k, v]) => ({ label: k, value: v })), { label: '学院赛事提交状态' });
    const top = table(['赛事', '类别', '报名数'], d.top_events || [], x => `<tr><td>${esc(x.title)}</td><td>${esc(x.category || '')}</td><td class="cell-num">${esc(x.registrations)}</td></tr>`, '暂无报名数据');
    return `<div class="v5-grid cols-4">
        ${kpi('用户总数', s.users, '其中学生 ' + num(s.students) + ' · 教师 ' + num(s.teachers))}
        ${kpi('已发布赛事', s.events_published, '赛事总数 ' + num(s.events_total) + ' · 首页展示 ' + num(s.events_homepage), 'gold')}
        ${kpi('报名总数', s.registrations_total, '待审核 ' + num(s.registrations_pending) + ' · 通过率 ' + num(s.registration_approval_rate) + '%', 'purple')}
        ${kpi('获奖总数', s.awards_total, '学校认证 ' + num(s.awards_school_approved) + ' · 官方认证率 ' + num(s.award_official_rate) + '%', 'green')}
        ${kpi('学院提交赛事', s.submissions_total, '审核中 ' + num(s.submissions_pending_review) + ' · 已发布 ' + num(s.submissions_published))}
        ${kpi('团队数', s.teams_total, '正常运行中的团队')}
        ${kpi('报名中赛事', s.events_registering, '即将开始 ' + num(s.events_soon) + ' · 已截止 ' + num(s.events_ended))}
        ${kpi('已发布公告', s.announcements_published, '公告中心')}
      </div>
      ${card('近 6 个月趋势', line)}
      <div class="v5-grid cols-3">${card('报名状态', donutReg)}${card('获奖认证', donutAward)}${card('用户角色', barRole)}</div>
      <div class="v5-grid cols-2">${card('赛事范围分布', barScope)}${card('赛事分类分布', barCat)}</div>
      <div class="v5-grid cols-2">${card('学院赛事提交状态', barSub)}${card('热门赛事 Top', top)}</div>${opts && opts.extraHtml ? opts.extraHtml : ''}`;
  }
  async function renderCollegeStats(view) {
    const load = async () => {
      view.innerHTML = loading();
      const meU = await me();
      const ws = await wsSafe();
      if (ws.need) { needCollege(view, ws.options, load); return; }
      const d = ws.ws;
      const q = V.statQ || {};
      const params = Object.assign({}, q, V.collegeId ? { college_id: V.collegeId } : { college_id: d.college.id });
      const dash = await call('/api/stats/dashboard' + qs(params));
      const canExport = (meU.permissions || []).includes('college.stats.view');
      const exp = canExport ? `<div class="v5-toolbar" style="margin-top:6px">${[['summary', '汇总指标'], ['colleges', '学院排行'], ['events', '赛事明细'], ['registrations', '报名明细'], ['awards', '获奖明细'], ['submissions', '学院赛事提交']].map(([k, v]) => `<button type="button" class="btn small" data-export="${esc(k)}">导出${esc(v)} CSV</button>`).join('')}</div>` : '';
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院数据中心</h2><p>仅统计本学院范围数据（学生、报名、获奖、学院赛事），导出文件带 UTF-8 BOM 可直接用 Excel 打开</p><div class="v5-hero-meta"><span class="v5-chip">数据生成于 ${esc(fmtTime(dash.generated_at))}</span>${dash.scope && dash.scope.is_school_wide ? '<span class="v5-chip gold">校级视图</span>' : '<span class="v5-chip blue">学院范围</span>'}</div></div><div class="v5-hero-actions">${collegeSelectHtml(d.my_colleges, d.college.id)}</div></div>
        ${card('筛选与导出', dashboardFilterBar('cs', dash, exp))}
        ${dashboardHtml(dash)}
      </div>`;
      bindCollegeSelect(view, view, load);
      bindFilterBar(view, 'cs', o => { V.statQ = o; load(); });
      on(view, '[data-export]', async (ev, el) => {
        try { const type = el.dataset.export; await ui().downloadFile('/api/stats/export' + qs(Object.assign({}, params, { type })), '统计报表_' + type + '.csv'); toast('已开始下载', 'ok'); } catch (e) { toast(e.message, 'error'); }
      });
    };
    await load();
  }

  /* ============================== 9. 学院人员与角色分配 ============================== */
  async function renderCollegePeople(view) {
    const load = async () => {
      view.innerHTML = loading();
      const r = await wsSafe();
      if (r.need) { needCollege(view, r.options, load); return; }
      const d = r.ws;
      const cid = d.college.id;
      const data = await call('/api/org/colleges/' + cid + '/members');
      const members = data.members || [];
      let matrix = null; try { matrix = await call('/api/org/role-matrix'); } catch (e) { matrix = null; }
      const myUid = (V.me || {}).id;
      const TYPE = { leader: '学院负责人', admin: '学院赛事管理员', staff: '学院普通工作人员' };
      const body = table(['姓名', '邮箱', '学院角色', '状态', '加入时间', '操作'], members, m => `<tr><td><div class="cell-main">${esc(m.name)}</div><div class="cell-sub">${esc(m.student_no || m.major || '')}</div></td><td>${esc(m.email)}</td><td>${chip(TYPE[m.member_type] || m.member_type, m.member_type === 'leader' ? 'gold' : m.member_type === 'admin' ? 'blue' : '')}</td><td>${stChip(m.status === 'active' ? '在职' : m.status, m.status === 'active' ? 'green' : 'red')}</td><td class="small">${esc(fmtTime(m.created_at))}</td><td><div class="actions">${String(m.user_id) === String(myUid) ? '<span class="small muted">当前账号</span>' : `<button type="button" class="btn small" data-act="revoke" data-id="${esc(m.id)}" data-name="${esc(m.name)}">撤销</button>`}</div></td></tr>`, '暂未分配学院人员');
      const matrixHtml = matrix ? `<div class="v5-matrix"><table><thead><tr><th>权限</th>${(matrix.roles || []).map(x => `<th>${esc(x.name)}</th>`).join('')}</tr></thead><tbody>${(matrix.permissions || []).map(p => `<tr><td>${esc(p.name)}<div class="cell-sub">${esc(p.code)}</div></td>${(matrix.roles || []).map(x => { const on = (matrix.matrix[x.code] || []).includes(p.code); return `<td class="${on ? 'yes' : 'no'}">${on ? '✓' : '—'}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>` : '';
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc(d.college.name)} · 学院人员</h2><p>为学院分配负责人 / 赛事管理员 / 普通工作人员；角色即时生效并写入分级 RBAC 数据范围</p></div><div class="v5-hero-actions">${collegeSelectHtml(d.my_colleges, d.college.id)}</div></div>
        ${card('学院成员', `${body}<form id="v5Assign" class="v5-toolbar" style="margin-top:12px"><label class="field"><span>用户邮箱（已注册账号）</span><input name="email" type="email" required placeholder="name@example.com"></label><label class="field"><span>角色</span>${selectInput('member_type', Object.entries(TYPE), 'admin', '')}</label><button type="submit" class="btn primary small">分配角色</button><span id="v5AssignMsg" class="small"></span></form>`)}
        ${matrix ? card('角色权限矩阵（只读）', matrixHtml) : ''}
      </div>`;
      bindCollegeSelect(view, view, load);
      const form = view.querySelector('#v5Assign');
      form.onsubmit = async ev => {
        ev.preventDefault(); const o = objFromForm(form); const msg = view.querySelector('#v5AssignMsg'); msg.textContent = '';
        try { await call('/api/org/colleges/' + cid + '/members', { method: 'POST', body: { email: o.email, member_type: o.member_type } }); toast('角色已分配', 'ok'); load(); } catch (e) { msg.textContent = e.message; }
      };
      on(view, '[data-act="revoke"]', async (ev, el) => {
        if (!(await confirmDlg('撤销学院角色', `确认撤销「${el.dataset.name}」在 ${d.college.name} 的角色？撤销后立即失去学院管理权限。`, '撤销'))) return;
        try { await call('/api/org/members/' + el.dataset.id, { method: 'DELETE' }); toast('已撤销', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
      });
    };
    await load();
  }

  /* ============================== 10. 学院赛事审核（赛事中心） ============================== */
  async function submissionAction(id, action, reload, extra) {
    const needNote = action === 'return';
    formModal(({ 'start-review': '开始审核', approve: '审核通过并拟定发布', return: '退回学院修改', publish: '发布上线', withdraw: '撤回发布', archive: '归档' })[action] + ' · 学院赛事', `<div class="full v5-note">${action === 'publish' ? '发布后赛事将进入公开赛事目录并通知学院；可选择计划发布时间（留空立即发布）。' : action === 'return' ? '退回后学院可修改并重新提交，须填写退回原因。' : action === 'withdraw' ? '撤回后赛事将从公开目录下线，学院可修改后重新提交。' : '本次操作将写入审核流转记录与审计日志。'}</div>${extra && extra.publish ? field('计划发布时间（可选）', `<input name="publish_at" type="datetime-local">`) : ''}${field(action === 'return' ? '退回原因 *' : '审核意见', `<textarea name="note" maxlength="300" ${needNote ? 'required' : ''}></textarea>`, 'full')}`, '确认执行', async (o) => {
      const body = { note: o.note || '' }; if (extra && extra.publish && o.publish_at) body.publish_at = o.publish_at.replace('T', ' ');
      if (extra && extra.adjust) { Object.assign(body, o); }
      await call('/api/admin/submissions/' + id + '/' + action, { method: 'POST', body });
      closeDlg(); toast('操作成功', 'ok'); reload();
    });
  }
  async function renderEventReview(view) {
    const load = async () => {
      view.innerHTML = loading();
      const st = V.rvStatus || '';
      const data = await call('/api/admin/submissions' + qs({ status: st }));
      const rows = data.rows || [];
      const labels = data.status_labels || {};
      const body = table(['赛事 / 学院', '类型', '状态', '版本', '提交', '操作'], rows, s => {
        const acts = [`<button type="button" class="btn small" data-act="detail" data-id="${esc(s.id)}">详情</button>`];
        if (s.status === 'submitted') { acts.push(`<button type="button" class="btn small" data-act="start-review" data-id="${esc(s.id)}">开始审核</button>`); }
        if (s.status === 'submitted' || s.status === 'under_review') { acts.push(`<button type="button" class="btn small primary" data-act="approve" data-id="${esc(s.id)}">通过</button><button type="button" class="btn small" data-act="return" data-id="${esc(s.id)}">退回</button>`); }
        if (s.status === 'approved') { acts.push(`<button type="button" class="btn small primary" data-act="publish" data-id="${esc(s.id)}">发布上线</button>`); }
        if (s.status === 'published' || s.status === 'scheduled') { acts.push(`<button type="button" class="btn small" data-act="withdraw" data-id="${esc(s.id)}">撤回</button>`); }
        if (s.status === 'published' || s.status === 'withdrawn') { acts.push(`<button type="button" class="btn small" data-act="archive" data-id="${esc(s.id)}">归档</button>`); }
        return `<tr><td><div class="cell-main">${esc(s.title)}</div><div class="cell-sub">${esc(s.college_name || '')} · ${esc(s.organizer || '')}</div></td><td>${esc(s.type_label || '')}</td><td>${stChip(s.status_label || labels[s.status] || s.status, s.status)}${s.reviewer_name ? `<div class="cell-sub">审核人 ${esc(s.reviewer_name)}</div>` : ''}</td><td class="cell-num">v${esc(s.version_no || 1)}</td><td class="small">${esc(fmtTime(s.submitted_at || s.created_at))}</td><td><div class="actions">${acts.join('')}</div></td></tr>`;
      }, '暂无学院提交的赛事');
      const counts = data.counts || {};
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>学院赛事审核</h2><p>审核各学院提交的赛事申请：开始审核 → 通过 → 发布上线 / 退回修改；所有版本与审核意见全程留痕</p><div class="v5-hero-meta"><span class="v5-chip blue">待受理 ${num(counts.submitted)}</span><span class="v5-chip blue">审核中 ${num(counts.under_review)}</span><span class="v5-chip green">已通过 ${num(counts.approved)}</span><span class="v5-chip green">已发布 ${num(counts.published)}</span><span class="v5-chip amber">已退回 ${num(counts.returned)}</span></div></div></div>
        ${card('待审核与全部学院赛事', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>状态</span>${selectInput('rvStatus', Object.entries(labels), st, '全部状态', 'id="v5RvStatus"')}</label><span class="v5-chip">共 ${rows.length} 条</span></div>${body}`)}
      </div>`;
      const fs = view.querySelector('#v5RvStatus'); if (fs) fs.onchange = () => { V.rvStatus = fs.value; load(); };
      on(view, '[data-act="detail"]', async (ev, el) => { try { await openSubmissionDetail(el.dataset.id, true, load); } catch (e) { toast(e.message, 'error'); } });
      ['start-review', 'approve', 'return', 'publish', 'withdraw', 'archive'].forEach(a => on(view, `[data-act="${a}"]`, (ev, el) => { submissionAction(el.dataset.id, a, load, { publish: a === 'publish' }).catch(e => toast(e.message, 'error')); }));
    };
    await load();
  }

  /* ============================== 11. 获奖终审（赛事中心） ============================== */
  async function renderAwardSchool(view) {
    const load = async () => {
      view.innerHTML = loading();
      const st = V.asStatus || '';
      const kw = V.asQ || '';
      const data = await call('/api/admin/awards' + qs({ official_status: st, q: kw }));
      const rows = data.rows || [];
      const byId = {}; rows.forEach(a => { byId[a.id] = a; });
      const meU = await me();
      const canDirect = (meU.permissions || []).includes('award.verify');
      const body = table(['学生 / 学院', '赛事 / 项目', '获奖', '时间 / 指导教师', '认证状态与审核人', '操作'], rows, a => {
        const acts = [`<button type="button" class="btn small" data-act="records" data-id="${esc(a.id)}">审核记录</button>`];
        if (a.official_status === 'college_approved') acts.push(`<button type="button" class="btn small primary" data-act="verify" data-id="${esc(a.id)}">终审认证</button><button type="button" class="btn small" data-act="reject" data-id="${esc(a.id)}">驳回</button>`);
        else if (a.official_status === 'self_reported' && canDirect) acts.push(`<button type="button" class="btn small" data-act="direct" data-id="${esc(a.id)}">直接认证</button>`);
        else if (a.official_status === 'rejected') acts.push(`<span class="small muted">已驳回</span>`);
        else if (a.official_status === 'self_reported') acts.push(`<span class="small muted">待学院初审</span>`);
        return `<tr><td><div class="cell-main">${esc(a.student_name || '')}</div><div class="cell-sub">${esc(a.student_no || '')} · ${esc(a.college_name || a.college || '')}</div></td><td><div class="cell-main">${esc(a.title || '')}</div></td><td>${esc(a.award_level || '')}<div class="cell-sub">${esc(a.award_name || '')}</div></td><td class="small">${esc(fmtDay(a.award_time))}<div class="cell-sub">${esc(a.teacher_names || '')}</div></td><td>${stChip(a.official_label || OFFICIAL[a.official_status] || a.official_status, a.official_status)}<div class="cell-sub">${a.college_verifier_name ? '学院初审：' + esc(a.college_verifier_name) : ''}${a.school_verifier_name ? ' · 终审：' + esc(a.school_verifier_name) : ''}</div></td><td><div class="actions">${acts.join('')}</div></td></tr>`;
      }, '暂无获奖记录');
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>获奖终审与官方认证</h2><p>学院初审通过 → 学校赛事中心终审认证；学院尚未初审的学生自填记录可由赛事中心直接认证（留痕）</p><div class="v5-hero-meta"><span class="v5-chip blue">待终审 ${num(data.counts && data.counts.college_approved)}</span><span class="v5-chip gold">学生自填 ${num(data.counts && data.counts.self_reported)}</span><span class="v5-chip green">已认证 ${num(data.counts && data.counts.school_approved)}</span><span class="v5-chip red">未通过 ${num(data.counts && data.counts.rejected)}</span></div></div></div>
        ${card('获奖记录列表', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>认证状态</span>${selectInput('asStatus', Object.entries(OFFICIAL), st, '全部状态', 'id="v5AsStatus"')}</label><label class="field"><span>搜索学生 / 赛事 / 学号</span><input id="v5AsQ" value="${esc(kw)}" placeholder="关键词"></label><button type="button" class="btn small primary" id="v5AsSearch">查询</button></div>${body}`)}
      </div>`;
      const fs = view.querySelector('#v5AsStatus'); if (fs) fs.onchange = () => { V.asStatus = fs.value; load(); };
      const bq = view.querySelector('#v5AsSearch'); if (bq) bq.onclick = () => { V.asQ = (view.querySelector('#v5AsQ') || {}).value || ''; load(); };
      on(view, '[data-act="records"]', async (ev, el) => { try { await awardRecordsModal(el.dataset.id); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-act="verify"]', (ev, el) => { const a = byId[el.dataset.id]; if (a) openAwardReview(a, 'approve', load, '/api/admin/awards/' + a.id + '/school-review'); });
      on(view, '[data-act="reject"]', (ev, el) => { const a = byId[el.dataset.id]; if (a) openAwardReview(a, 'reject', load, '/api/admin/awards/' + a.id + '/school-review'); });
      on(view, '[data-act="direct"]', (ev, el) => { const a = byId[el.dataset.id]; if (a) openAwardReview(a, 'approve', load, '/api/admin/awards/' + a.id + '/school-review'); });
    };
    await load();
  }

  /* ============================== 12. 赛事运营（推荐/首页/标签/排序/发布） ============================== */
  const PUB_LABEL = { draft: '草稿', published: '已发布', offline: '已下架', archived: '已归档' };
  const VER_LABEL = { verified: '已核验', pending: '待核实', rejected: '核验未通过' };
  const SECTION_LABEL = { current: '赛事大厅', past: '往届回顾', publicity: '通知公告（公示类）' };
  function openOpsForm(e, data, reload) {
    const rec = data.recommend_labels || { 0: '普通', 1: '推荐', 2: '重点', 3: '品牌重点' };
    const disp = data.display_scopes || { all: '全部页面展示' };
    const html = `<div class="full v5-note">${esc(e.title)} · ${esc(e.scope || '')} · 当前发布状态：${esc(PUB_LABEL[e.publication] || e.publication)} · 核验状态：${esc(VER_LABEL[e.verification || 'pending'] || e.verification || '待核实')}${e.verification !== 'verified' ? '（发布前需先在「赛事报名配置」中核验通过）' : ''}${e.college_name ? ' · 学院：' + esc(e.college_name) : ''}</div>
      ${field('推荐等级', selectInput('recommend_level', Object.entries(rec), e.recommend_level, ''))}
      ${field('展示范围', selectInput('display_scope', Object.entries(disp), e.display_scope || 'all', ''))}
      ${field('热门标签', `<input name="hot_tag" maxlength="20" value="${esc(e.hot_tag || '')}" placeholder="如：热门、报名中">`)}
      ${field('排序权重（-999 ~ 999，越大越靠前）', `<input name="sort_weight" type="number" min="-999" max="999" value="${esc(e.sort_weight || 0)}">`)}
      ${field('展示开始日期', `<input name="display_start" type="date" value="${esc(e.display_start || '')}">`)}
      ${field('展示结束日期', `<input name="display_end" type="date" value="${esc(e.display_end || '')}">`)}
      <div class="full v5-checks"><label class="check"><input type="checkbox" name="is_recommended" ${e.is_recommended ? 'checked' : ''}> 推荐赛事</label><label class="check"><input type="checkbox" name="is_key" ${e.is_key ? 'checked' : ''}> 重点赛事</label><label class="check"><input type="checkbox" name="homepage_featured" ${e.homepage_featured ? 'checked' : ''}> 首页展示</label></div>
      ${field('运营备注', `<textarea name="ops_note" maxlength="300">${esc(e.ops_note || '')}</textarea>`, 'full')}`;
    formModal('赛事运营设置 · ' + short(e.title, 18), html, '保存运营设置', async (o, form) => {
      const body = { recommend_level: Number(o.recommend_level || 0), display_scope: o.display_scope || 'all', hot_tag: o.hot_tag || '', sort_weight: Number(o.sort_weight || 0), display_start: o.display_start || '', display_end: o.display_end || '', ops_note: o.ops_note || '', is_recommended: form.querySelector('[name=is_recommended]').checked, is_key: form.querySelector('[name=is_key]').checked, homepage_featured: form.querySelector('[name=homepage_featured]').checked };
      await call('/api/admin/ops/events/' + e.id, { method: 'PUT', body });
      closeDlg(); toast('运营设置已保存', 'ok'); reload();
    });
  }
  async function renderOps(view) {
    const selected = new Set();
    let currentRows = [], currentData = null, currentIntel = null;
    const load = async (clearSel = false) => {
      if (clearSel) selected.clear();
      view.innerHTML = loading('正在加载赛事智能运营中心…');
      const f = V.opsQ || {};
      const days = V.opsDays || 30;
      let intel, data;
      try {
        await me();
        [intel, data] = await Promise.all([
          call('/api/admin/ops/intelligence?days=' + encodeURIComponent(days)),
          call('/api/admin/ops/events' + qs({ publication: f.publication || '', ownership: f.ownership || '', featured: f.featured || '', health: f.health || '', alert: f.alert || '', q: f.q || '' }))
        ]);
      } catch (err) {
        view.innerHTML = `<div class="v5-page"><div class="v5-hero"><div><h2>赛事智能运营中心</h2><p>实时运营指标、智能健康度诊断、风险预警与运营调度</p></div></div>${card('加载失败', `<div class="v8-error"><b>无法加载运营数据：</b>${esc(err.message || err)}<div class="v8-error-actions"><button type="button" class="btn small primary" id="v8OpsRetry">重新加载</button></div></div>`)}</div>`;
        const retry = view.querySelector('#v8OpsRetry'); if (retry) retry.onclick = () => load();
        return;
      }
      currentData = data; currentIntel = intel;
      const rows = data.rows || [];
      currentRows = rows;
      const byId = {}; rows.forEach(e => { byId[e.id] = e; });
      const k = intel.kpis || {};
      const dist = intel.health_distribution || {};
      const alerts = intel.alerts || [];
      const alertIds = new Set(alerts.map(a => a.event_id));
      // 只保留当前筛选结果中仍存在的勾选项
      for (const id of [...selected]) if (!byId[id]) selected.delete(id);

      const alertHtml = alerts.length ? alerts.map(a => `<article class="v8-alert sev-${esc(a.severity)}">
          <div class="v8-alert-top"><span class="v8-sev ${esc(a.severity)}">${esc(a.severity_label)}优先级</span><span class="v8-alert-type">${esc(a.type_label)}</span><span class="v8-alert-event">${esc(a.event_title)}</span></div>
          <div class="v8-alert-msg">${esc(a.message)}</div>
          <div class="v8-alert-sugg">建议：${esc(a.suggestion)}</div>
          <div class="v8-alert-actions"><button type="button" class="btn small primary" data-act="alert-go" data-id="${esc(a.event_id)}" data-code="${esc(a.action_code)}">${esc(a.action_label)}</button><button type="button" class="btn small" data-act="alert-ack" data-key="${esc(a.key)}">标记已处理</button></div>
        </article>`).join('') : `<div class="v5-empty">当前没有待处理的运营风险预警，赛事运营状态良好。</div>`;
      const insightHtml = (intel.insights || []).map(ins => {
        let href = ins.href || '';
        if (href === '#/stats' && !hasPerm('stats.view')) href = '';
        return `<article class="v8-insight tone-${esc(ins.tone || 'blue')}"><div class="v8-insight-title">${esc(ins.title)}</div><div class="v8-insight-detail">${esc(ins.detail)}</div>${href ? `<a class="v8-insight-link" href="${esc(href)}">${esc(ins.action_label || '查看')} →</a>` : ''}</article>`;
      }).join('') || empty('暂无运营建议');
      const trendLine = chartLine((intel.trend || {}).dates || [], [
        { name: '有效报名', color: '#2b5fd9', values: (intel.trend || {}).registrations || [] },
        { name: '新增收藏', color: '#b8892b', values: (intel.trend || {}).favorites || [] }
      ], { label: '近' + days + '天报名与收藏趋势' });
      const funnelBars = chartBars((intel.funnel || []).map((x, i) => ({ label: x.label, value: x.value, color: ['#14306b', '#2b5fd9', '#17794a', '#b8892b'][i] })), { label: '赛事报名转化漏斗' });
      const healthDonut = chartDonut([
        { label: '优秀', value: dist.excellent || 0, color: '#17794a' },
        { label: '良好', value: dist.good || 0, color: '#2b5fd9' },
        { label: '待完善', value: dist.fair || 0, color: '#b8892b' },
        { label: '风险', value: dist.risk || 0, color: '#c8102e' }
      ], { label: '赛事运营健康度分布', center: '赛事' });
      const hotTable = table(['赛事', '热度', '有效报名', '通过报名', '收藏', '团队'], (intel.hot_events || []).map(h => ({ ...h })), h => {
        const row = rows.find(r => r.id === h.id) || {};
        return `<tr><td><div class="cell-main">${esc(h.title)}</div><div class="cell-sub">${esc(h.category || '')} · ${esc(h.signup_status || '')}</div></td><td class="cell-num"><b>${esc(h.heat_score ?? 0)}</b></td><td class="cell-num">${esc(h.registrations_count ?? 0)}</td><td class="cell-num">${esc(row.approved_registrations_count ?? 0)}</td><td class="cell-num">${esc(h.favorites_count ?? 0)}</td><td class="cell-num">${esc(h.teams_count ?? 0)}</td></tr>`;
      }, '暂无互动数据，产生报名、收藏或团队后自动统计');
      const logsHtml = (intel.recent_logs || []).length ? `<ul class="v8-loglist">${intel.recent_logs.map(a => `<li><span class="v8-log-time">${esc(fmtTime(a.created_at))}</span><span class="v8-log-main"><b>${esc(a.action_label || a.action)}</b> · ${esc(a.actor_name || '系统')}<em>${esc(short(a.detail || '', 48))}</em></span></li>`).join('')}</ul>` : empty('暂无运营操作记录');

      const body = table(['选择', '赛事', '运营健康度', '发布 / 核验状态', '归属 / 可见性', '推荐 / 展示', '互动数据', '操作'], rows, e => {
        const verified = e.verification === 'verified';
        const acts = [`<button type="button" class="btn small primary" data-act="ops" data-id="${esc(e.id)}">运营设置</button>`];
        if (!verified) acts.push(`<a class="btn small" href="#/event-config">先去核验</a>`);
        const pubMap = { draft: [['publish', '发布上线']], offline: [['publish', '重新发布']], published: [['offline', '下架'], ['archive', '归档']], archived: [['publish', '重新发布']] };
        if (verified) (pubMap[e.publication] || []).forEach(([a, label]) => { acts.push(`<button type="button" class="btn small" data-act="pub" data-pub="${esc(a)}" data-id="${esc(e.id)}">${esc(label)}</button>`); });
        const issues = (e.health_issues || []).slice(0, 2).join('、');
        return `<tr>
          <td><input type="checkbox" class="v8-rowck" data-id="${esc(e.id)}" aria-label="选择赛事 ${esc(e.title)}" ${selected.has(e.id) ? 'checked' : ''}></td>
          <td><div class="cell-main">${esc(e.title)} ${alertIds.has(e.id) ? '<span class="v5-chip red">预警</span>' : ''}</div><div class="cell-sub">${esc(e.category || '')} · ${esc(e.scope || '')} · ${esc(e.level || '')}${e.content_section ? ' · ' + esc(SECTION_LABEL[e.content_section] || e.content_section) : ''}</div><div class="cell-sub">报名状态：${esc(e.signup_status || '待核实')}${e.signup_end ? ' · 截止 ' + esc(e.signup_end) : ' · 截止日期未公布'}</div></td>
          <td><span class="v8-health ${esc(e.health_tone || '')}"><b>${esc(e.health_score ?? 0)}</b><small>${esc(e.health_label || '')}</small></span>${issues ? `<div class="cell-sub" title="${esc((e.health_issues || []).join('、'))}">${esc(issues)}${(e.health_issues || []).length > 2 ? ' 等' : ''}</div>` : '<div class="cell-sub">关键信息完整</div>'}</td>
          <td>${stChip(PUB_LABEL[e.publication] || e.publication, e.publication === 'published' ? 'green' : e.publication === 'offline' ? 'amber' : '')}<div class="cell-sub">${chip(VER_LABEL[e.verification || 'pending'] || e.verification || '待核实', verified ? 'green' : 'amber')}${e.verified_at ? ' 最后核对 ' + esc(e.verified_at) : ''}</div></td>
          <td>${chip(e.ownership || 'school', e.ownership === 'national' ? 'purple' : e.ownership === 'college' ? 'blue' : '')}<div class="cell-sub">${esc(e.visibility || '')}${e.college_name ? ' · ' + esc(e.college_name) : ''}</div></td>
          <td>${chip(e.recommend_label || ('等级 ' + e.recommend_level), e.recommend_level > 0 ? 'gold' : '')}<div class="cell-sub">首页 ${e.homepage_featured ? '✓' : '—'} · 推荐 ${e.is_recommended ? '✓' : '—'} · 重点 ${e.is_key ? '✓' : '—'}</div><div class="cell-sub">${e.hot_tag ? esc(e.hot_tag) + ' · ' : ''}权重 ${esc(e.sort_weight || 0)}${e.display_end ? ' · 展示至 ' + esc(e.display_end) : ''}</div></td>
          <td class="cell-num"><b>${esc(e.registrations_count ?? 0)}</b> 报名<div class="cell-sub">通过 ${esc(e.approved_registrations_count ?? 0)} · 收藏 ${esc(e.favorites_count ?? 0)} · 团队 ${esc(e.teams_count ?? 0)} · 热度 ${esc(e.heat_score ?? 0)}</div></td>
          <td><div class="actions">${acts.join('')}</div></td>
        </tr>`;
      }, '暂无赛事，请调整筛选条件或先在「赛事报名配置」中创建赛事');

      view.innerHTML = `<div class="v5-page v8-ops-page">
        <div class="v5-hero"><div><h2>赛事智能运营中心</h2><p>基于真实赛事、报名、收藏与团队数据，自动生成运营健康度、风险预警、转化分析与运营建议</p><div class="v5-hero-meta"><span class="v5-chip">近 ${esc(days)} 天</span><span class="v5-chip">更新 ${esc(fmtTime(intel.generated_at))}</span><span class="v5-chip green">已发布 ${esc(k.published_events ?? 0)} 场</span><span class="v5-chip gold">平均健康度 ${esc(k.avg_health_score ?? 0)} 分</span><span class="v5-chip red">高优先级预警 ${esc(k.high_alerts ?? 0)} 项</span></div></div>
          <div class="v5-hero-actions"><label class="v8-hero-select"><span>统计周期</span><select id="v8OpsDays" aria-label="统计周期">${[[7, '近 7 天'], [30, '近 30 天'], [90, '近 90 天']].map(([v, l]) => `<option value="${v}" ${days === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label><button type="button" class="btn small" id="v8OpsRefresh">刷新数据</button>${hasPerm('event.config') ? '<button type="button" class="btn small" id="v8OpsRemind">发送截止提醒</button>' : ''}<a class="btn small" href="#/event-config">赛事配置与核验</a></div></div>
        <div class="v8-summary"><span class="v8-summary-dot"></span><div><b>智能运营摘要</b><p>${esc(intel.summary || '')}</p></div></div>
        <div class="v5-grid cols-4">
          ${kpi('可见赛事总数', k.total_events ?? 0, '已发布 ' + num(k.published_events) + ' 场 · 报名中 ' + num(k.registering_events) + ' 场')}
          ${kpi('待核验赛事', k.pending_verify_events ?? 0, '其中已发布未核验 ' + num(k.published_unverified) + ' 场', num(k.published_unverified) ? 'red' : '')}
          ${kpi('累计有效报名', k.registrations_total ?? 0, '审核通过 ' + num(k.registrations_approved) + ' 人')}
          ${kpi('产生报名赛事率', num(k.registration_event_rate) + '%', num(k.registered_event_count) + ' 场赛事已产生报名', 'green')}
          ${kpi('收藏 / 团队', num(k.favorites_total) + ' / ' + num(k.teams_total), '累计收藏与团队互动')}
          ${kpi('首页展示 / 推荐', num(k.featured_events) + ' / ' + num(k.recommended_events), '当前运营位配置')}
          ${kpi('平均运营健康度', num(k.avg_health_score) + ' 分', '待完善 ' + num((dist.fair || 0) + (dist.risk || 0)) + ' 场 · 优秀 ' + num(dist.excellent || 0) + ' 场', k.avg_health_score >= 60 ? 'green' : 'gold')}
          ${kpi('待处理运营预警', k.active_alerts ?? 0, '高优先级 ' + num(k.high_alerts) + ' 项 · 已处理 ' + num(k.handled_alerts) + ' 项', num(k.high_alerts) ? 'red' : 'green')}
        </div>
        <div class="v5-grid side">
          ${card('智能运营预警', `<div class="v8-alert-list">${alertHtml}</div>`, '待处理 ' + alerts.length + ' 项 · 已处理 ' + num(intel.handled_count) + ' 项')}
          ${card('智能运营建议', `<div class="v8-insight-list">${insightHtml}</div>`, '基于真实统计数据自动生成')}
        </div>
        <div class="v5-grid cols-2">
          ${card('报名与收藏趋势', trendLine, '近 ' + days + ' 天真实数据')}
          ${card('赛事报名转化', funnelBars + `<div class="v8-funnel-note">已发布 → 报名中 → 产生报名 → 有审核通过报名（按赛事场次统计）</div>`)}
        </div>
        <div class="v5-grid cols-2">
          ${card('热门赛事排行', hotTable, '按报名、通过报名、收藏与团队综合热度')}
          ${card('运营健康度分布', healthDonut, '按赛事健康度模型计算')}
        </div>
        <div class="v5-grid cols-2">
          ${card('最近运营操作', logsHtml, '来自审计日志')}
          ${card('运营工作台入口', `<div class="v8-quick-links"><a href="#/event-config"><b>赛事配置与核验</b><span>完善官方来源、日期、核验与报名设置</span></a><a href="#/event-review"><b>学院赛事审核</b><span>处理学院提交的赛事审核任务</span></a><a href="#/announcements"><b>公告中心</b><span>发布赛事通知与报名提醒公告</span></a>${hasPerm('stats.view') ? '<a href="#/stats"><b>数据中心</b><span>查看全校统计报表与导出</span></a>' : ''}</div>`, '常用功能')}
        </div>
        ${card('赛事运营列表', `<div class="v5-toolbar v8-filterbar">
            <label class="field"><span>发布状态</span>${selectInput('publication', Object.entries(PUB_LABEL), f.publication || '', '全部', 'id="v5OpsPub"')}</label>
            <label class="field"><span>归属</span>${selectInput('ownership', [['school', '学校'], ['college', '学院'], ['national', '全国共享']], f.ownership || '', '全部', 'id="v5OpsOwn"')}</label>
            <label class="field"><span>运营健康度</span>${selectInput('health', [['risk', '需关注（待完善/风险）'], ['good', '健康（优秀/良好）']], f.health || '', '全部', 'id="v8OpsHealth"')}</label>
            <label class="field"><span>风险筛选</span>${selectInput('alert', [['1', '仅看有预警赛事']], f.alert || '', '不限', 'id="v8OpsAlert"')}</label>
            <label class="field"><span>仅看首页展示</span>${selectInput('featured', [['1', '是']], f.featured || '', '不限', 'id="v5OpsFeat"')}</label>
            <label class="field"><span>搜索赛事名称</span><input id="v5OpsKw" value="${esc(f.q || '')}" placeholder="关键词 / 编号 / 主办单位"></label>
            <button type="button" class="btn small primary" id="v5OpsSearch">查询</button><button type="button" class="btn small" id="v8OpsReset">重置</button>
          </div>
          <div class="v8-batchbar"><label class="check"><input type="checkbox" id="v8OpsAll"> 全选当前列表</label><span class="v8-selcount" id="v8SelCount">已选 0 场</span><span class="v5-spacer"></span><select id="v8BatchAct" aria-label="批量操作"><option value="recommend">批量设为推荐赛事</option><option value="unrecommend">批量取消推荐</option><option value="feature">批量设为首页展示</option><option value="unfeature">批量取消首页展示</option></select><button type="button" class="btn small primary" id="v8BatchApply">执行批量操作</button></div>
          ${body}`, '共 ' + rows.length + ' 场')}
      </div>`;

      const syncSel = () => { view.querySelectorAll('.v8-rowck').forEach(ck => { ck.checked = selected.has(Number(ck.dataset.id)); }); const all = view.querySelector('#v8OpsAll'); if (all) all.checked = rows.length > 0 && rows.every(r => selected.has(r.id)); const cnt = view.querySelector('#v8SelCount'); if (cnt) cnt.textContent = '已选 ' + selected.size + ' 场'; };
      syncSel();
      view.querySelectorAll('.v8-rowck').forEach(ck => { ck.onchange = () => { const id = Number(ck.dataset.id); if (ck.checked) selected.add(id); else selected.delete(id); syncSel(); }; });
      const allCk = view.querySelector('#v8OpsAll'); if (allCk) allCk.onchange = () => { selected.clear(); if (allCk.checked) rows.forEach(r => selected.add(r.id)); syncSel(); };
      const read = (reset = false) => {
        if (reset) { V.opsQ = {}; }
        else V.opsQ = { publication: (view.querySelector('#v5OpsPub') || {}).value || '', ownership: (view.querySelector('#v5OpsOwn') || {}).value || '', health: (view.querySelector('#v8OpsHealth') || {}).value || '', alert: (view.querySelector('#v8OpsAlert') || {}).value || '', featured: (view.querySelector('#v5OpsFeat') || {}).value || '', q: (view.querySelector('#v5OpsKw') || {}).value || '' };
        load(true);
      };
      ['#v5OpsPub', '#v5OpsOwn', '#v5OpsFeat', '#v8OpsHealth', '#v8OpsAlert'].forEach(id => { const el = view.querySelector(id); if (el) el.onchange = () => read(); });
      const sb = view.querySelector('#v5OpsSearch'); if (sb) sb.onclick = () => read();
      const rs = view.querySelector('#v8OpsReset'); if (rs) rs.onclick = () => read(true);
      const daysSel = view.querySelector('#v8OpsDays'); if (daysSel) daysSel.onchange = () => { V.opsDays = Number(daysSel.value) || 30; load(); };
      const refresh = view.querySelector('#v8OpsRefresh'); if (refresh) refresh.onclick = () => load();
      const remindBtn = view.querySelector('#v8OpsRemind'); if (remindBtn) remindBtn.onclick = async () => {
        if (!(await confirmDlg('发送截止提醒', '将扫描未来 3 天内报名截止的已核验赛事，向已收藏未报名或报名未提交的用户发送站内提醒（按用户设置同时发送邮件）。确认发送？', '发送提醒'))) return;
        try { const r = await call('/api/admin/remind', { method: 'POST', body: { days: 3 } }); toast(`已扫描 ${r.events || 0} 场临近截止赛事，发送 ${r.sent || 0} 条站内提醒`, 'ok'); load(); } catch (err) { toast(err.message, 'error'); }
      };
      const publishAction = async (e, action, note = '') => {
        try { await call('/api/admin/ops/events/' + e.id + '/publication', { method: 'POST', body: { action, note } }); toast('操作成功', 'ok'); load(); } catch (err) { toast(err.message, 'error'); }
      };
      on(view, '[data-act="ops"]', (ev, el) => { const e = byId[el.dataset.id]; if (e) openOpsForm(e, data, load); });
      on(view, '[data-act="pub"]', async (ev, el) => {
        const e = byId[el.dataset.id]; if (!e) return; const action = el.dataset.pub;
        if (action === 'publish' && e.verification !== 'verified') return toast('赛事尚未核验通过，请先在「赛事报名配置」中完成核验再发布', 'error');
        if (action === 'offline' || action === 'archive') {
          const label = action === 'offline' ? '下架' : '归档';
          formModal(label + '赛事 · ' + short(e.title, 18), `${field('操作说明（可选）', '<input name="note" maxlength="200" placeholder="填写' + label + '原因或说明">', 'full')}`, '确认' + label, async o => { await publishAction(e, action, o.note || ''); closeDlg(); });
        } else if (await confirmDlg('确认发布', `确认${PUB_LABEL[e.publication] === '草稿' ? '发布' : '重新发布'}「${e.title}」？`, '发布')) {
          await publishAction(e, action);
        }
      });
      on(view, '[data-act="alert-ack"]', async (ev, el) => {
        if (!(await confirmDlg('处理运营预警', '确认将这条预警标记为已处理？处理后不再出现在待处理列表。', '确认处理'))) return;
        try { await call('/api/admin/ops/alerts/ack', { method: 'POST', body: { alert_key: el.dataset.key } }); toast('预警已标记处理', 'ok'); load(); } catch (err) { toast(err.message, 'error'); }
      });
      on(view, '[data-act="alert-go"]', async (ev, el) => {
        const code = el.dataset.code; const e = byId[el.dataset.id];
        if (code === 'ops' && e) return openOpsForm(e, data, load);
        if (code === 'publish' && e) return publishAction(e, 'publish');
        location.hash = '#/event-config';
      });
      const batchBtn = view.querySelector('#v8BatchApply'); if (batchBtn) batchBtn.onclick = async () => {
        if (!selected.size) return toast('请先勾选要操作的赛事', 'error');
        const action = (view.querySelector('#v8BatchAct') || {}).value || 'recommend';
        const actionLabel = { recommend: '设为推荐赛事', unrecommend: '取消推荐', feature: '设为首页展示', unfeature: '取消首页展示' }[action] || action;
        if (!(await confirmDlg('确认批量操作', `确认将已选的 ${selected.size} 场赛事${actionLabel}？`, '执行操作'))) return;
        try {
          const r = await call('/api/admin/ops/events/batch', { method: 'POST', body: { action, event_ids: [...selected] } });
          const skipped = (r.skipped || []).length;
          toast(`已处理 ${r.updated || 0} 场赛事${skipped ? '，跳过 ' + skipped + ' 场：' + (r.skipped[0].reason || '') : ''}`, 'ok');
          selected.clear(); load();
        } catch (err) { toast(err.message, 'error'); }
      };
    };
    await load();
  }

  /* ============================== 13. 赛事中心总控驾驶舱 ============================== */
  async function renderCockpit(view) {
    const load = async () => {
      view.innerHTML = loading('正在加载总控驾驶舱…');
      const d = await call('/api/cockpit');
      const k = d.kpis || {};
      const o = d.overview || {};
      const t = d.trends || { months: [] };
      const pending = (d.pending_tasks || []).map(x => { const href = String(x.link || '#/').replace('/space#/', '#/'); const hot = x.count > 0; return `<a class="v5-task ${hot ? 'hot' : 'zero'}" href="${esc(href)}"><span class="t-label">${esc(x.label)}</span><span class="t-count">${esc(x.count)}</span></a>`; }).join('');
      const line = chartLine(t.months, [{ name: '报名数', color: '#2b5fd9', values: t.registrations }, { name: '获奖数', color: '#b8892b', values: t.awards }, { name: '通知公告', color: '#17794a', values: t.announcements }, { name: '新增用户', color: '#5b3bb5', values: t.users }], { label: '全校趋势' });
      const rank = chartBars((d.college_ranking || []).slice(0, 12).map(c => ({ label: c.college_name, value: c.score, color: c.rank <= 3 ? '#b8892b' : '#2b5fd9' })), { label: '学院综合得分排行' });
      const regDonut = chartDonut([{ label: '待审核', value: (o.registrations || {}).pending_review || 0, color: '#2b5fd9' }, { label: '已通过', value: ((o.registrations || {}).approved || 0) + ((o.registrations || {}).completed || 0), color: '#17794a' }, { label: '已退回', value: (o.registrations || {}).returned || 0, color: '#a15c07' }, { label: '其他', value: ((o.registrations || {}).draft || 0) + ((o.registrations || {}).pending_submit || 0) + ((o.registrations || {}).cancelled || 0), color: '#94a3b8' }], { label: '报名审核分布', center: '报名' });
      const awardDonut = chartDonut([{ label: OFFICIAL.self_reported, value: (o.awards || {}).self_reported || 0, color: '#b8892b' }, { label: OFFICIAL.college_approved, value: (o.awards || {}).college_approved || 0, color: '#2b5fd9' }, { label: OFFICIAL.school_approved, value: (o.awards || {}).school_approved || 0, color: '#17794a' }, { label: OFFICIAL.rejected, value: (o.awards || {}).rejected || 0, color: '#c8102e' }], { label: '获奖认证分布', center: '获奖' });
      const subBars = chartBars(Object.entries(o.submissions || {}).map(([k, v]) => ({ label: ({ draft: '草稿', submitted: '已提交', under_review: '审核中', approved: '已通过', scheduled: '定时发布', published: '已发布', returned: '已退回', withdrawn: '已撤回', archived: '已归档' })[k] || k, value: v })), { label: '学院赛事提交分布' });
      const rankTable = table(['排名', '学院', '学生', '已发布赛事', '报名', '通过报名', '获奖', '学校认证', '学院赛事', '综合分'], d.college_ranking || [], c => `<tr><td class="cell-num">${esc(c.rank)}</td><td class="cell-main">${esc(c.college_name)}</td><td class="cell-num">${esc(c.students)}</td><td class="cell-num">${esc(c.events_published)}</td><td class="cell-num">${esc(c.registrations)}</td><td class="cell-num">${esc(c.registrations_approved)}</td><td class="cell-num">${esc(c.awards_total)}</td><td class="cell-num">${esc(c.awards_school_approved)}</td><td class="cell-num">${esc(c.submissions_published)}</td><td class="cell-num"><b>${esc(c.score)}</b></td></tr>`, '暂无学院数据');
      const auditTable = table(['时间', '操作人', '模块', '动作', '详情'], d.recent_audit || [], a => `<tr><td class="small">${esc(fmtTime(a.created_at))}</td><td class="small">${esc(a.actor_name || '系统')}${a.actor_college ? `<div class="cell-sub">${esc(a.actor_college)}</div>` : ''}</td><td>${chip(a.module || '—')}</td><td class="mono small">${esc(a.action)}</td><td class="small">${esc(short(a.detail || '', 40))}</td></tr>`, '暂无审计记录');
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>${esc((d.school || {}).name || '学校')} · 赛事中心总控驾驶舱</h2><p>${esc(d.term || '当前学期未设置')}${d.semester ? ' · ' + esc(d.semester) : ''} · 数据生成 ${esc(fmtTime(d.generated_at))}</p><div class="v5-hero-meta"><span class="v5-chip">全校用户 ${num(k.users)}</span><span class="v5-chip gold">已发布赛事 ${num(k.events_published)}</span><span class="v5-chip blue">报名 ${num(k.registrations_total)}</span><span class="v5-chip green">认证获奖 ${num(k.awards_school_approved)}</span></div></div>
          <div class="v5-hero-actions"><a class="btn small" href="#/stats">进入数据中心</a><a class="btn small" href="#/event-review">审核学院赛事</a><button type="button" class="btn small" id="v5CkRefresh">刷新</button></div></div>
        <section class="v5-card"><div class="v5-card-head"><h3>待办任务</h3><span class="sub">按权限汇总当前需要处理的事项</span></div><div class="v5-tasks">${pending || empty('暂无待办')}</div></section>
        <div class="v5-grid cols-4">
          ${kpi('用户总数', k.users, '学生 ' + num(k.students) + ' · 教师 ' + num(k.teachers))}
          ${kpi('已发布赛事', k.events_published, '赛事总数 ' + num(k.events_total) + ' · 首页 ' + num(k.events_homepage), 'gold')}
          ${kpi('报名总数', k.registrations_total, '待审核 ' + num(k.registrations_pending) + ' · 通过率 ' + num(k.registration_approval_rate) + '%', 'purple')}
          ${kpi('获奖总数', k.awards_total, '学校认证 ' + num(k.awards_school_approved) + ' · 认证率 ' + num(k.award_official_rate) + '%', 'green')}
          ${kpi('学院提交赛事', k.submissions_total, '审核中 ' + num(k.submissions_pending_review) + ' · 已发布 ' + num(k.submissions_published))}
          ${kpi('报名中赛事', k.events_registering, '即将开始 ' + num(k.events_soon) + ' · 已截止 ' + num(k.events_ended))}
          ${kpi('运营推荐', num((d.ops || {}).recommended), '首页展示 ' + num((d.ops || {}).homepage_featured), 'red')}
          ${kpi('已发布公告', k.announcements_published, '公告中心')}
        </div>
        ${card('全校近 6 个月趋势', line)}
        <div class="v5-grid side">${card('学院综合得分排行（Top 12）', rank)}${card('报名状态分布', regDonut)}</div>
        <div class="v5-grid side">${card('获奖认证分布', awardDonut)}${card('学院赛事提交状态', subBars)}</div>
        ${card('学院排行榜（综合分 = 报名数 + 获奖×3 + 学院发布赛事×2 + 通过报名×2）', rankTable)}
        <div class="v5-grid side">
          ${card('最近学院赛事提交', table(['赛事', '学院', '状态', '更新'], d.recent_submissions || [], s => `<tr><td>${esc(short(s.title, 18))}</td><td class="small">${esc(s.college_name || '')}</td><td>${stChip(s.status_label || s.status, s.status)}</td><td class="small">${esc(fmtTime(s.updated_at))}</td></tr>`, '暂无'))}
          ${card('最近公告', table(['标题', '状态', '时间'], d.recent_announcements || [], a => `<tr><td>${a.is_pinned ? chip('置顶', 'gold') + ' ' : ''}${esc(short(a.title, 16))}</td><td>${stChip(a.status === 'published' ? '已发布' : a.status === 'scheduled' ? '定时待发布' : a.status === 'withdrawn' ? '已撤回' : '草稿', a.status)}</td><td class="small">${esc(fmtTime(a.published_at || a.updated_at))}</td></tr>`, '暂无'))}
        </div>
        ${card('最近审计动态', auditTable)}
      </div>`;
      view.querySelector('#v5CkRefresh').onclick = load;
    };
    await load();
  }

  /* ============================== 14. 数据中心（校级：统计/排行/导出/快照） ============================== */
  async function renderStats(view) {
    const load = async () => {
      view.innerHTML = loading('正在加载数据中心…');
      const q = V.statQ || {};
      const dash = await call('/api/stats/dashboard' + qs(q));
      const canSchool = (dash.scope || {}).is_school_wide;
      let rankRows = [];
      if (canSchool) { try { rankRows = (await call('/api/stats/colleges' + qs(q))).rows || []; } catch (e) { rankRows = []; } }
      let snaps = [];
      try { snaps = (await call('/api/stats/snapshots')).rows || []; } catch (e) { snaps = []; }
      const expTypes = [['summary', '汇总指标'], ['colleges', '学院排行'], ['events', '赛事明细'], ['registrations', '报名明细'], ['awards', '获奖明细'], ['submissions', '学院赛事提交']];
      const exp = `<div class="v5-toolbar" style="margin-top:6px"><b class="small">导出 CSV：</b>${expTypes.map(([k, v]) => `<button type="button" class="btn small" data-export="${esc(k)}">${esc(v)}</button>`).join('')}<span class="v5-spacer"></span><button type="button" class="btn small primary" data-snap="day">保存今日快照</button><button type="button" class="btn small" data-snap="month">保存本月快照</button></div>`;
      const rankHtml = canSchool ? card('学院排行榜（综合分 = 报名数 + 获奖×3 + 学院发布赛事×2 + 通过报名×2）', `${chartBars(rankRows.map(c => ({ label: c.college_name, value: c.score, color: c.rank <= 3 ? '#b8892b' : '#2b5fd9' })), { label: '学院综合得分' })}
        ${table(['排名', '学院', '学生', '已发布赛事', '报名', '通过报名', '通过率%', '获奖', '学院通过', '学校认证', '学院提交', '已发布学院赛事', '团队', '综合得分'], rankRows, c => `<tr><td class="cell-num">${esc(c.rank)}</td><td class="cell-main">${esc(c.college_name)}</td><td class="cell-num">${esc(c.students)}</td><td class="cell-num">${esc(c.events_published)}</td><td class="cell-num">${esc(c.registrations)}</td><td class="cell-num">${esc(c.registrations_approved)}</td><td class="cell-num">${esc(c.approval_rate)}</td><td class="cell-num">${esc(c.awards_total)}</td><td class="cell-num">${esc(c.awards_college_approved)}</td><td class="cell-num">${esc(c.awards_school_approved)}</td><td class="cell-num">${esc(c.submissions)}</td><td class="cell-num">${esc(c.submissions_published)}</td><td class="cell-num">${esc(c.teams)}</td><td class="cell-num"><b>${esc(c.score)}</b></td></tr>`, '暂无学院排行（仅赛事中心/超级管理员可见）')}`) : card('学院排行榜', `<div class="v5-note">学院维度的横向排行仅赛事中心主任 / 超级管理员可查看；学院账号可在「学院数据中心」查看本院数据。</div>`);
      const snapHtml = snaps.length ? table(['周期', '快照日期', '生成人', '生成时间', '当时汇总（用户 / 赛事 / 报名 / 获奖）'], snaps, s => { const p = s.payload || {}; const sm = p.summary || {}; return `<tr><td>${chip(s.period === 'month' ? '按月' : '按日', s.period === 'month' ? 'purple' : 'blue')}</td><td class="cell-main">${esc(s.snapshot_date)}</td><td>${esc(s.created_by_name || '—')}</td><td class="small">${esc(fmtTime(s.created_at))}</td><td class="small">${num(sm.users)} / ${num(sm.events_published)} / ${num(sm.registrations_total)} / ${num(sm.awards_total)}</td></tr>`; }, '暂无统计快照，可点击上方「保存今日快照 / 保存本月快照」') : empty('暂无统计快照，可点击上方「保存今日快照 / 保存本月快照」');
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>数据中心 · 统计与运营分析</h2><p>全校维度总览指标、学院下钻、分布与趋势分析、Excel(CSV) 报表导出与统计快照留存；全部指标直接取自数据库实时计算</p><div class="v5-hero-meta"><span class="v5-chip">生成于 ${esc(fmtTime(dash.generated_at))}</span>${canSchool ? '<span class="v5-chip gold">全校视图</span>' : '<span class="v5-chip blue">学院范围</span>'}</div></div></div>
        ${card('筛选与导出', dashboardFilterBar('st', dash, exp))}
        ${dashboardHtml(dash)}
        ${rankHtml}
        ${card('统计快照（按日/按月覆盖保存）', snapHtml)}
      </div>`;
      const apply = (vals) => {
        const next = Object.assign({}, V.statQ || {}, vals);
        ['year', 'from', 'to', 'college_id'].forEach(k => { if (!next[k]) delete next[k]; });
        V.statQ = next; load();
      };
      bindFilterBar(view, 'st', apply);
      on(view, '[data-export]', async (ev, el) => { try { const type = el.dataset.export; await ui().downloadFile('/api/stats/export' + qs(Object.assign({}, V.statQ || {}, { type })), '统计报表_' + type + '.csv'); toast('已开始下载 ' + type + '.csv', 'ok'); } catch (e) { toast(e.message, 'error'); } });
      on(view, '[data-snap]', async (ev, el) => { try { const r = await call('/api/stats/snapshots', { method: 'POST', body: { period: el.dataset.snap } }); toast('快照已保存：' + ((r.snapshot || {}).snapshot_date || ''), 'ok'); load(); } catch (e) { toast(e.message, 'error'); } });
    };
    await load();
  }

  /* ============================== 15. 组织架构（学院 / 专业 / 班级） ============================== */
  function openCollegeForm(c, reload) {
    const v = c || {};
    const html = `${field('学院名称 *', `<input name="name" required maxlength="60" value="${esc(v.name || '')}">`)}${field('学院编号 *（2-20 位字母/数字/-/_）', `<input name="code" required maxlength="20" value="${esc(v.code || '')}" ${c ? 'readonly' : ''}>`)}
      ${field('学院简称', `<input name="short_name" maxlength="20" value="${esc(v.short_name || '')}">`)}${field('学院负责人', `<input name="leader_name" maxlength="40" value="${esc(v.leader_name || '')}">`)}
      ${field('联系邮箱', `<input name="contact_email" type="email" maxlength="80" value="${esc(v.contact_email || '')}">`)}${field('联系方式', `<input name="contact_phone" maxlength="30" value="${esc(v.contact_phone || '')}">`)}
      ${field('学院简介', `<textarea name="intro" maxlength="500">${esc(v.intro || '')}</textarea>`, 'full')}`;
    formModal(c ? '编辑学院' : '新增学院', html, c ? '保存修改' : '创建学院', async (o) => {
      const body = { name: o.name, code: o.code, short_name: o.short_name || '', leader_name: o.leader_name || '', contact_email: o.contact_email || '', contact_phone: o.contact_phone || '', intro: o.intro || '' };
      if (c) { delete body.code; await call('/api/org/colleges/' + c.id, { method: 'PUT', body }); } else await call('/api/org/colleges', { method: 'POST', body });
      closeDlg(); toast(c ? '学院已更新' : '学院已创建', 'ok'); reload();
    });
  }
  async function openCollegeStructure(c, reload) {
    const [mj, cl] = await Promise.all([call('/api/org/colleges/' + c.id + '/majors'), call('/api/org/colleges/' + c.id + '/classes')]);
    const majors = mj.rows || [], classes = cl.rows || [];
    const html = `<div class="full v5-note">${esc(c.name)}（${esc(c.code)}）专业与班级设置；专业需先于班级创建，可作为学籍资料与班级归属的依据。</div>
      <div class="full"><h4 style="margin:0 0 6px">专业（${majors.length}）</h4>${table(['编号', '专业名称', '学生数', '状态'], majors, m => `<tr><td>${esc(m.code)}</td><td class="cell-main">${esc(m.name)}</td><td class="cell-num">${esc(m.students || 0)}</td><td>${stChip(m.status === 'active' ? '启用' : '停用', m.status)}</td></tr>`, '暂无专业')}
        <div class="v5-toolbar" style="margin-top:8px"><label class="field"><span>专业编号</span><input id="v5MjCode" maxlength="20" placeholder="如 CS01"></label><label class="field"><span>专业名称</span><input id="v5MjName" maxlength="60" placeholder="如 软件工程"></label><button type="button" class="btn small primary" id="v5MjAdd">添加专业</button></div></div>
      <div class="full"><h4 style="margin:10px 0 6px">班级（${classes.length}）</h4>${table(['班级', '年级', '所属专业', '状态'], classes, x => `<tr><td class="cell-main">${esc(x.name)}</td><td>${esc(x.grade || '—')}</td><td>${esc(x.major_name || '—')}</td><td>${stChip(x.status === 'active' ? '启用' : '停用', x.status)}</td></tr>`, '暂无班级')}
        <div class="v5-toolbar" style="margin-top:8px"><label class="field"><span>班级名称</span><input id="v5ClName" maxlength="60" placeholder="如 2026级软件工程1班"></label><label class="field"><span>年级</span><input id="v5ClGrade" maxlength="20" placeholder="2026级"></label><label class="field"><span>专业</span><select id="v5ClMajor"><option value="">不指定</option>${majors.map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('')}</select></label><button type="button" class="btn small primary" id="v5ClAdd">添加班级</button></div></div>`;
    dlg({
      title: '专业与班级 · ' + c.name, size: 'wide', html, onMount(root) {
        root.querySelector('#v5MjAdd').onclick = async () => {
          try { await call('/api/org/majors', { method: 'POST', body: { college_id: c.id, code: root.querySelector('#v5MjCode').value.trim(), name: root.querySelector('#v5MjName').value.trim() } }); toast('专业已添加', 'ok'); closeDlg(); openCollegeStructure(c, reload).catch(e => toast(e.message, 'error')); reload(); } catch (e) { toast(e.message, 'error'); }
        };
        root.querySelector('#v5ClAdd').onclick = async () => {
          try { await call('/api/org/classes', { method: 'POST', body: { college_id: c.id, name: root.querySelector('#v5ClName').value.trim(), grade: root.querySelector('#v5ClGrade').value.trim(), major_id: root.querySelector('#v5ClMajor').value ? Number(root.querySelector('#v5ClMajor').value) : null } }); toast('班级已添加', 'ok'); closeDlg(); openCollegeStructure(c, reload).catch(e => toast(e.message, 'error')); reload(); } catch (e) { toast(e.message, 'error'); }
        };
      }
    });
  }
  async function renderOrg(view) {
    const load = async () => {
      view.innerHTML = loading('正在加载组织架构…');
      const kw = V.orgQ || '';
      const data = await call('/api/org/colleges' + qs({ q: kw }));
      const rows = data.rows || [];
      let matrix = null; try { matrix = await call('/api/org/role-matrix'); } catch (e) { matrix = null; }
      const byId = {}; rows.forEach(c => { byId[c.id] = c; });
      const body = table(['学院', '编号', '负责人 / 管理员 / 工作人员', '学生数', '专业数', '状态', '操作'], rows, c => `<tr>
          <td><div class="cell-main">${esc(c.name)}</div><div class="cell-sub">${esc(c.short_name || '')}${c.contact_email ? ' · ' + esc(c.contact_email) : ''}</div></td>
          <td><span class="mono">${esc(c.code)}</span></td>
          <td class="small">${(c.leaders || []).map(x => esc(x.name)).join('、') || '—'} / ${(c.admins || []).map(x => esc(x.name)).join('、') || '—'} / ${(c.staff || []).length}</td>
          <td class="cell-num">${esc(c.students || 0)}</td><td class="cell-num">${esc(c.majors || 0)}</td>
          <td>${stChip(c.status === 'active' ? '启用' : '停用', c.status)}</td>
          <td><div class="actions">
            <button type="button" class="btn small" data-act="edit" data-id="${esc(c.id)}">编辑</button>
            <button type="button" class="btn small" data-act="struct" data-id="${esc(c.id)}">专业/班级</button>
            <button type="button" class="btn small" data-act="toggle" data-id="${esc(c.id)}">${c.status === 'active' ? '停用' : '启用'}</button>
          </div></td></tr>`, '暂无学院，请点击右上角「新增学院」');
      let matrixHtml = '';
      if (matrix) {
        const pol = {}; (matrix.policies || []).forEach(p => { pol[p.role_code + '|' + p.permission_code] = p.effect; });
        matrixHtml = `<div class="v5-matrix"><table><thead><tr><th>权限</th>${(matrix.roles || []).map(x => `<th>${esc(x.name)}</th>`).join('')}</tr></thead><tbody>${(matrix.permissions || []).map(p => `<tr><td>${esc(p.name)}<div class="cell-sub">${esc(p.code)}</div></td>${(matrix.roles || []).map(x => { const on = (matrix.matrix[x.code] || []).includes(p.code); const eff = pol[x.code + '|' + p.code]; return `<td class="${on ? 'yes' : 'no'}">${on ? '✓' : '—'}${eff ? ` <span class="policy">${eff === 'deny' ? '禁' : '允'}</span>` : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div>`;
      }
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>组织架构与权限矩阵</h2><p>学校 / 学院 / 专业 / 班级四级组织；8 类角色分级 RBAC，支持按学校配置权限策略（allow / deny）即时生效</p><div class="v5-hero-meta"><span class="v5-chip">学院 ${rows.length} 个</span><span class="v5-chip blue">角色 ${(matrix && matrix.roles || []).length} 类</span><span class="v5-chip purple">权限 ${(matrix && matrix.permissions || []).length} 项</span></div></div>
          <div class="v5-hero-actions"><button type="button" class="btn primary small" id="v5NewCollege">新增学院</button></div></div>
        ${card('学院列表', `<div class="v5-toolbar" style="margin-bottom:10px"><label class="field"><span>搜索名称 / 编号 / 负责人</span><input id="v5OrgQ" value="${esc(kw)}" placeholder="关键词"></label><button type="button" class="btn small primary" id="v5OrgSearch">查询</button></div>${body}`)}
        ${matrix ? card('角色权限矩阵（✓ 允许 · — 默认不含 · 金标「允/禁」为校级策略调整）', matrixHtml) : ''}
      </div>`;
      const go = () => { V.orgQ = (view.querySelector('#v5OrgQ') || {}).value || ''; load(); };
      const sb = view.querySelector('#v5OrgSearch'); if (sb) sb.onclick = go;
      view.querySelector('#v5NewCollege').onclick = () => openCollegeForm(null, load);
      on(view, '[data-act="edit"]', (ev, el) => { const c = byId[el.dataset.id]; if (c) openCollegeForm(c, load); });
      on(view, '[data-act="struct"]', (ev, el) => { const c = byId[el.dataset.id]; if (c) openCollegeStructure(c, load).catch(e => toast(e.message, 'error')); });
      on(view, '[data-act="toggle"]', async (ev, el) => {
        const c = byId[el.dataset.id]; if (!c) return; const next = c.status === 'active' ? 'disabled' : 'active';
        if (!(await confirmDlg(next === 'disabled' ? '停用学院' : '启用学院', next === 'disabled' ? `停用「${c.name}」后将不能新增专业与提交学院赛事，确认停用？` : `确认重新启用「${c.name}」？`, '确认'))) return;
        try { await call('/api/org/colleges/' + c.id + '/status', { method: 'POST', body: { status: next } }); toast('状态已更新', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
      });
    };
    await load();
  }

  /* ============================== 16. 学校管理（多租户，超级管理员） ============================== */
  function openSchoolForm(s, reload) {
    const v = s || {};
    const html = `${field('学校名称 *', `<input name="name" required maxlength="60" value="${esc(v.name || '')}">`)}${field('学校简称', `<input name="short_name" maxlength="20" value="${esc(v.short_name || '')}">`)}
      ${field('学校标识 *（唯一，如 GDUST）', `<input name="code" required maxlength="20" value="${esc(v.code || '')}" ${s ? 'readonly' : ''}>`)}${field('所在地区', `<input name="region" maxlength="60" value="${esc(v.region || '')}">`)}
      ${field('联系邮箱', `<input name="contact_email" type="email" maxlength="80" value="${esc(v.contact_email || '')}">`)}${field('联系电话', `<input name="contact_phone" maxlength="30" value="${esc(v.contact_phone || '')}">`)}
      ${field('学校简介', `<textarea name="intro" maxlength="500">${esc(v.intro || '')}</textarea>`, 'full')}`;
    formModal(s ? '编辑学校（租户）' : '新增学校（租户）', html, s ? '保存修改' : '创建学校', async (o) => {
      const body = { name: o.name, short_name: o.short_name || '', region: o.region || '', contact_email: o.contact_email || '', contact_phone: o.contact_phone || '', intro: o.intro || '' };
      if (s) { body.code = o.code; await call('/api/org/schools/' + s.id, { method: 'PUT', body }); } else { body.code = o.code; await call('/api/org/schools', { method: 'POST', body }); }
      closeDlg(); toast('已保存', 'ok'); reload();
    });
  }
  async function renderSchools(view) {
    const load = async () => {
      view.innerHTML = loading();
      const data = await call('/api/org/schools');
      const rows = data.rows || [];
      const byId = {}; rows.forEach(s => { byId[s.id] = s; });
      const body = table(['学校', '标识', '地区', '联系方式', '状态', '学院/用户', '操作'], rows, s => `<tr><td><div class="cell-main">${esc(s.name)}</div><div class="cell-sub">${esc(s.short_name || '')}${s.is_default ? ' · 默认租户' : ''}</div></td><td><span class="mono">${esc(s.code)}</span></td><td>${esc(s.region || '—')}</td><td class="small">${esc(s.contact_email || '—')}<div class="cell-sub">${esc(s.contact_phone || '')}</div></td><td>${stChip(s.status === 'active' ? '启用' : '停用', s.status)}</td><td class="cell-num">${esc(s.colleges != null ? s.colleges : '—')} / ${esc(s.users != null ? s.users : '—')}</td><td><div class="actions"><button type="button" class="btn small" data-act="edit" data-id="${esc(s.id)}">编辑</button>${s.is_default ? '' : `<button type="button" class="btn small" data-act="toggle" data-id="${esc(s.id)}">${s.status === 'active' ? '停用' : '启用'}</button>`}</div></td></tr>`, '暂无学校');
      const html = `<div class="v5-page">
        <div class="v5-hero"><div><h2>学校管理（多租户）</h2><p>每个学校是一个独立租户：学院、用户、赛事、公告、获奖、审计与统计按学校隔离；全国共享赛事对所有学校可见，默认学校对公众保持门户展示</p><div class="v5-hero-meta"><span class="v5-chip">学校 ${rows.length} 所</span><span class="v5-chip gold">全国共享赛事跨校可见</span></div></div><div class="v5-hero-actions"><button type="button" class="btn primary small" id="v5NewSchool">新增学校</button></div></div>
        ${card('租户列表', body)}
        ${card('跨校账号开通', `<div class="v5-note">新建其他学校的账号需要超级管理员（user.manage）：通过 <code>POST /api/org/users</code> 指定学校与角色开通；不同学校之间除「全国共享」的公开赛事外，学院、用户、报名、获奖、公告、统计均互相不可见。</div>`)}
      </div>`;
      view.innerHTML = html;
      view.querySelector('#v5NewSchool').onclick = () => openSchoolForm(null, load);
      on(view, '[data-act="edit"]', (ev, el) => { const s = byId[el.dataset.id]; if (s) openSchoolForm(s, load); });
      on(view, '[data-act="toggle"]', async (ev, el) => {
        const s = byId[el.dataset.id]; if (!s) return; const next = s.status === 'active' ? 'disabled' : 'active';
        if (!(await confirmDlg(next === 'disabled' ? '停用学校' : '启用学校', `确认${next === 'disabled' ? '停用' : '启用'}「${s.name}」？`, '确认'))) return;
        try { await call('/api/org/schools/' + s.id + '/status', { method: 'POST', body: { status: next } }); toast('状态已更新', 'ok'); load(); } catch (e) { toast(e.message, 'error'); }
      });
    };
    await load();
  }

  /* ============================== 17. 系统设置 ============================== */
  async function renderSettings(view) {
    const load = async () => {
      view.innerHTML = loading('正在加载系统设置…');
      const d = await call('/api/settings');
      const canEdit = !!d.can_edit;
      const dis = canEdit ? '' : 'disabled';
      const cats = d.announcement_categories || [];
      const bk = d.backups || [];
      const bcfg = d.backup_config || {};
      const ai = d.ai_config || {};
      const bkRows = bk.length ? table(['备份文件', '大小', '生成时间', '操作'], bk, b => `<tr><td class="mono small">${esc(b.name)}</td><td class="cell-num">${esc((num(b.size) / 1024).toFixed(1))} KB</td><td class="small">${esc(fmtTime(b.created_at))}</td><td><button type="button" class="btn small" data-backup="${esc(b.name)}">下载</button></td></tr>`, '暂无备份') : empty('暂无备份，点击「立即备份」生成');
      const saved = (d.backup_config && d.backup_config) || {};
      view.innerHTML = `<div class="v5-page">
        <div class="v5-hero"><div><h2>系统设置</h2><p>学校基础信息、当前学期、公告分类、AI 配置（仅元数据，密钥只走环境变量）、备份与安全策略</p><div class="v5-hero-meta"><span class="v5-chip">数据目录：上传 ${esc((d.meta || {}).upload_dir || '')}</span><span class="v5-chip">备份目录：${esc((d.meta || {}).backup_dir || '')}</span><span class="v5-chip blue">版本 ${esc((d.meta || {}).version || '5.0.0')}</span></div></div><div class="v5-hero-actions">${canEdit ? '<button type="button" class="btn primary small" id="v5Backup">立即备份</button>' : chip('只读模式', 'amber')}</div></div>
        ${!canEdit ? '<div class="v5-note warn">当前账号没有 settings.manage 权限，仅可查看设置；修改设置与备份需赛事中心主任或超级管理员操作。</div>' : ''}
        <form id="v5SetForm" class="v5-settings-grid">
          ${card('学校基础信息', `<dl class="v5-kv"><dt>学校名称</dt><dd><input name="school_name" value="${esc((d.school || {}).name || '')}" ${dis} maxlength="60"></dd><dt>简称</dt><dd><input name="school_short" value="${esc((d.school || {}).short_name || '')}" ${dis} maxlength="20"></dd><dt>所在地区</dt><dd><input name="school_region" value="${esc((d.school || {}).region || '')}" ${dis} maxlength="60"></dd><dt>联系邮箱</dt><dd><input name="school_email" type="email" value="${esc((d.school || {}).contact_email || '')}" ${dis} maxlength="80"></dd><dt>联系电话</dt><dd><input name="school_phone" value="${esc((d.school || {}).contact_phone || '')}" ${dis} maxlength="30"></dd><dt>学校标识</dt><dd><span class="mono">${esc((d.school || {}).code || '')}</span></dd></dl>`)}
          ${card('当前学期（驱动驾驶舱与工作台）', `<dl class="v5-kv"><dt>当前学期名称</dt><dd><input name="current_term" value="${esc(d.current_term || '')}" ${dis} required maxlength="40" placeholder="如 2026-2027学年第一学期"></dd><dt>学期阶段</dt><dd><input name="current_semester" value="${esc(d.current_semester || '')}" ${dis} maxlength="30" placeholder="如 秋季学期"></dd><dt>公告分类</dt><dd>${cats.map(c => chip(c)).join(' ') || '—'}<div class="cell-sub">可在下方修改公告分类（每行一个，逗号也可）</div><textarea name="announcement_categories" ${dis} style="min-height:70px;margin-top:6px">${esc(cats.join('\n'))}</textarea></dd></dl><div class="v5-note" style="margin-top:8px">修改后点击页面底部「保存设置」；学期信息即时体现在总控驾驶舱与学院工作台。</div>`)}
          ${card('AI 配置（仅元数据）', `<dl class="v5-kv"><dt>启用 AI 能力</dt><dd><label class="check"><input type="checkbox" name="ai_enabled" ${ai.enabled ? 'checked' : ''} ${dis}> 预留元数据开关（V5 不调用真实模型）</label></dd><dt>AI 服务商</dt><dd><input name="ai_provider" value="${esc(ai.provider || '')}" ${dis} maxlength="40" placeholder="如 doubao / deepseek"></dd><dt>模型名称</dt><dd><input name="ai_model" value="${esc(ai.model || '')}" ${dis} maxlength="60" placeholder="如 doubao-seed-1.6"></dd><dt>接口地址</dt><dd><input name="ai_api_base" value="${esc(ai.api_base || '')}" ${dis} maxlength="120" placeholder="https://..."></dd><dt>接入备注</dt><dd><input name="ai_note" value="${esc(ai.note || '')}" ${dis} maxlength="300"></dd><dt>API Key</dt><dd>${ai.env_key_configured ? chip('服务端已配置 AI_API_KEY 环境变量', 'green') : chip('未配置（请通过服务端环境变量 AI_API_KEY 设置）', 'amber')}<div class="cell-sub">密钥永不入库、不回显、不可通过页面保存。</div></dd></dl>`)}
          ${card('邮件 / SMTP（只读）', `<dl class="v5-kv"><dt>投递方式</dt><dd>${esc((d.mail_config || {}).transport || 'json')} ${(d.mail_config || {}).transport === 'json' ? chip('JSON 文件（开发/测试）', 'amber') : chip('SMTP', 'green')}</dd><dt>SMTP 主机 / 端口</dt><dd>${esc((d.mail_config || {}).smtp_host || '—')} : ${esc((d.mail_config || {}).smtp_port || '—')}</dd><dt>账号 / 密码</dt><dd>${(d.mail_config || {}).smtp_user_configured ? '已配置' : '未配置'} / ${(d.mail_config || {}).smtp_pass_configured ? '已配置' : '未配置'}</dd><dt>发件人</dt><dd>${esc((d.mail_config || {}).from || '—')}</dd><dt>站点地址</dt><dd>${esc((d.mail_config || {}).app_base_url || '—')}</dd></dl><div class="cell-sub" style="margin-top:8px">${esc((d.mail_config || {}).note || '')}</div>`)}
          ${card('备份配置', `<dl class="v5-kv"><dt>自动备份计划</dt><dd><label class="check"><input type="checkbox" name="backup_auto" ${bcfg.auto ? 'checked' : ''} ${dis}> 标记启用自动备份（需服务端计划任务触发执行）</label></dd><dt>最近备份时间</dt><dd>${esc(d.last_backup_at || '—')}</dd><dt>上传大小上限</dt><dd>${esc(d.upload_limit_mb || 0)} MB（环境变量 V3_MAX_UPLOAD_MB）</dd></dl>`)}
          ${card('安全配置（只读）', `<dl class="v5-kv">${Object.entries(d.security_config || {}).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</dd>`).join('')}</dl>`)}
          <div class="full v5-toolbar">${canEdit ? `<button type="submit" class="btn primary">保存设置</button>` : ''}<span id="v5SetMsg" class="small"></span></div>
        </form>
        ${card('数据备份（SQLite 在线快照 VACUUM INTO，可直接用于恢复）', bkRows)}
        <div class="v5-note">服务器部署提示：数据库文件、上传目录、备份目录均在 .gitignore 中，不会提交到代码仓库；SMTP 密码、AI Key 等敏感配置一律通过服务端环境变量提供。</div>
      </div>`;
      const form = view.querySelector('#v5SetForm');
      if (form) form.onsubmit = async ev => {
        ev.preventDefault(); const msg = view.querySelector('#v5SetMsg'); msg.textContent = '';
        const o = objFromForm(form);
        const body = {
          school: { name: o.school_name, short_name: o.school_short, region: o.school_region, contact_email: o.school_email, contact_phone: o.school_phone },
          current_term: o.current_term, current_semester: o.current_semester,
          announcement_categories: (o.announcement_categories || '').split(/[\n,，]+/).map(x => x.trim()).filter(Boolean),
          ai_config: { enabled: form.querySelector('[name=ai_enabled]').checked, provider: o.ai_provider || '', model: o.ai_model || '', api_base: o.ai_api_base || '', note: o.ai_note || '' },
          backup_config: { auto: form.querySelector('[name=backup_auto]').checked }
        };
        try { await call('/api/settings', { method: 'PUT', body }); toast('设置已保存', 'ok'); load(); } catch (e) { msg.textContent = '保存失败：' + e.message; toast(e.message, 'error'); }
      };
      const bkBtn = view.querySelector('#v5Backup');
      if (bkBtn) bkBtn.onclick = async () => {
        try { bkBtn.disabled = true; const r = await call('/api/settings/backup', { method: 'POST', body: {} }); toast('备份已生成：' + ((r.backup || {}).name || ''), 'ok'); load(); } catch (e) { toast(e.message, 'error'); bkBtn.disabled = false; }
      };
      on(view, '[data-backup]', async (ev, el) => { try { await ui().downloadFile('/api/settings/backups/' + encodeURIComponent(el.dataset.backup), el.dataset.backup); } catch (e) { toast(e.message, 'error'); } });
    };
    await load();
  }

  /* ============================== 菜单与页面注册 ============================== */
  const PAGES = {
    college: { title: '学院工作台', sub: '学院数据概览、待办事项、最近动态与状态分布', perm: 'college.overview', render: renderCollege },
    'college-events': { title: '学院赛事提交', sub: '新建 / 编辑学院赛事草稿并提交赛事中心审核', perm: 'college.event.manage', render: renderCollegeEvents },
    'college-progress': { title: '学院赛事进度', sub: '跟踪学院赛事的审核、发布进度与历史版本', perm: 'college.event.manage', render: renderCollegeProgress },
    'college-registrations': { title: '学院报名管理', sub: '审核本学院学生报名，通过 / 退回 / 标记完成', perm: 'college.registration.manage', render: renderCollegeRegistrations },
    'college-students': { title: '学院学生', sub: '学院学生名册与学籍资料核验情况', perm: 'college.overview', render: renderCollegeStudents },
    'college-awards': { title: '学院获奖初审', sub: '学生自填获奖的学院初审、驳回与流转记录', perm: 'college.award.manage', render: renderCollegeAwards },
    'college-notices': { title: '学院公告中心', sub: '发布与管理本学院范围公告', perm: 'college.notice.manage', render: renderCollegeNotices },
    'college-stats': { title: '学院数据中心', sub: '本学院统计指标、趋势图表与 CSV 报表导出', perm: 'college.stats.view', render: renderCollegeStats },
    'college-people': { title: '学院人员', sub: '分配学院负责人 / 管理员 / 工作人员与权限矩阵', perm: 'college.people.manage', render: renderCollegePeople },
    cockpit: { title: '赛事中心总控驾驶舱', sub: '全校关键指标、待办任务、学院排行、趋势与近期动态', perm: 'center.cockpit', render: renderCockpit },
    'event-review': { title: '学院赛事审核', sub: '审核学院提交的赛事并发布上线 / 退回 / 撤回 / 归档', perm: 'event.review', render: renderEventReview },
    ops: { title: '赛事智能运营中心', sub: '真实运营指标、赛事健康度诊断、智能预警、转化分析与批量运营调度', perm: 'event.ops', render: renderOps },
    announcements: { title: '公告中心', sub: '校级 / 学院 / 角色 / 用户群体公告管理与已读统计', perm: 'announcement.manage', render: renderAnnouncements },
    stats: { title: '数据中心', sub: '全校统计总览、学院下钻、趋势分析、报表导出与快照', perm: 'stats.view', render: renderStats },
    'award-school': { title: '获奖终审认证', sub: '学院初审通过后的学校终审与官方认证', perm: 'award.school.review', render: renderAwardSchool },
    org: { title: '组织架构与权限矩阵', sub: '学院 / 专业 / 班级管理与 8 角色分级权限矩阵', perm: 'org.view', render: renderOrg },
    schools: { title: '学校管理（多租户）', sub: '学校租户的新增、编辑、启停与跨校账号开通', perm: 'tenant.manage', render: renderSchools },
    settings: { title: '系统设置', sub: '学校信息、当前学期、公告分类、AI 元数据、备份与安全配置', perm: 'settings.manage', render: renderSettings }
  };
  const MENUS = [
    { group: '学院工作台', items: [
      { path: 'college', label: '学院概览', perm: 'college.overview' },
      { path: 'college-events', label: '学院赛事提交', perm: 'college.event.manage' },
      { path: 'college-progress', label: '学院赛事进度', perm: 'college.event.manage' },
      { path: 'college-registrations', label: '学院报名管理', perm: 'college.registration.manage' },
      { path: 'college-students', label: '学院学生', perm: 'college.overview' },
      { path: 'college-awards', label: '学院获奖初审', perm: 'college.award.manage' },
      { path: 'college-notices', label: '学院公告', perm: 'college.notice.manage' },
      { path: 'college-stats', label: '学院数据中心', perm: 'college.stats.view' },
      { path: 'college-people', label: '学院人员', perm: 'college.people.manage' }
    ] },
    { group: '赛事中心总控', items: [
      { path: 'cockpit', label: '总控驾驶舱', perm: 'center.cockpit' },
      { path: 'event-review', label: '学院赛事审核', perm: 'event.review' },
      { path: 'ops', label: '赛事智能运营', perm: 'event.ops' },
      { path: 'announcements', label: '公告中心', perm: 'announcement.manage' },
      { path: 'award-school', label: '获奖终审认证', perm: 'award.school.review' },
      { path: 'stats', label: '数据中心', perm: 'stats.view' }
    ] },
    { group: '组织与系统', items: [
      { path: 'org', label: '组织架构', perm: 'org.view' },
      { path: 'schools', label: '学校管理', perm: 'tenant.manage' },
      { path: 'settings', label: '系统设置', perm: 'settings.manage' }
    ] }
  ];
  // 路由表（#/college、#/college-events、#/college-awards、#/college-notices、#/college-stats、#/cockpit、#/ops、#/announcements、#/stats、#/org、#/settings、#/award-school、#/schools 等）
  const ROUTES = ['/college', '/college-events', '/college-progress', '/college-registrations', '/college-students', '/college-awards', '/college-notices', '/college-stats', '/college-people', '/cockpit', '/event-review', '/ops', '/announcements', '/stats', '/award-school', '/org', '/schools', '/settings'];
  Object.keys(PAGES).forEach(k => { PAGES[k].route = '/' + k; });
  window.KC5 = { version: '5.0.0', menus: MENUS, pages: PAGES, titles: PAGES, routes: ROUTES, perms: Object.fromEntries(Object.entries(PAGES).map(([k, p]) => [k, p.perm])) };
})();