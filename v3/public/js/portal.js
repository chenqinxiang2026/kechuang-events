/* 门户页逻辑：赛事大厅、筛选、详情、收藏、登录/注册/找回密码 */
(function () {
  const { esc, $, api, modal, closeModal, toast, statusClass, fmtDate, setCsrf } = window.KC;
  const state = { meta: null, events: [], user: null, favorites: new Set(), filters: {} };

  function eventBadge(e) { return `<span class="st ${statusClass(e.status)}">${esc(e.status)}</span>`; }

  async function refreshMe() {
    const me = await api('/api/me');
    state.user = me.user || null;
    if (me.csrfToken) setCsrf(me.csrfToken);
    const box = $('#navRight');
    if (state.user) {
      box.innerHTML = `<a class="btn ghost small" href="/space">${esc(state.user.name)} · 工作台</a>`;
      try {
        const fav = await api('/api/me/favorites');
        state.favorites = new Set(fav.map(f => f.event_id));
      } catch { state.favorites = new Set(); }
    } else {
      box.innerHTML = `<button class="btn small" id="btnLogin">登录</button><button class="btn primary small" id="btnRegister">注册</button>`;
      $('#btnLogin').onclick = () => openAuth('login');
      $('#btnRegister').onclick = () => openAuth('register');
    }
  }

  function cardHtml(e) {
    const fav = state.favorites.has(e.id);
    const modeTag = e.internal_open ? '<span class="tag teal">支持站内报名</span>' : '<span class="tag gray">官网报名</span>';
    return `<article class="event-card">
      <div class="tags"><span class="tag">${esc(e.category)}</span><span class="tag">${esc(e.level || '级别待核实')}</span>${modeTag}${eventBadge(e)}</div>
      <h3>${esc(e.title)}</h3>
      <div class="meta">来源 · ${esc(e.scope)}　｜　主办 · ${esc(e.organizer || '待核实')}</div>
      <p class="muted small">${esc(e.intro || '赛事介绍待官方通知。')}</p>
      <div class="meta"><b>报名截止</b>　${esc(fmtDate(e.signup_end))}<br>比赛时间　${esc(fmtDate(e.final || e.preliminary))}</div>
      <div class="foot">
        <button class="btn primary small" data-detail="${e.id}">查看详情与报名</button>
        <button class="iconbtn" data-fav="${e.id}" title="${fav ? '取消收藏' : '收藏'}" aria-label="收藏">${fav ? '★ 已收藏' : '☆ 收藏'}</button>
      </div>
    </article>`;
  }

  async function loadEvents() {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(state.filters)) if (v) params.set(k, v);
    const box = $('#cards');
    box.innerHTML = '<div class="state loading"><span class="spinner"></span>正在加载赛事…</div>';
    try {
      const rows = await api('/api/events?' + params.toString());
      state.events = rows;
      $('#resultLabel').textContent = `共 ${rows.length} 项赛事` + (rows.length ? '，点击卡片查看详情与报名方式' : '');
      box.innerHTML = rows.length ? rows.map(cardHtml).join('') : '<div class="state empty">暂无符合条件的赛事，试试调整筛选条件。</div>';
    } catch (err) {
      box.innerHTML = `<div class="state error">赛事加载失败：${esc(err.message)}<div style="margin-top:10px"><button class="btn small" id="retryEvents">重试</button></div></div>`;
      const b = $('#retryEvents'); if (b) b.onclick = loadEvents;
    }
  }

  function renderOverview(all) {
    const stats = [['全部赛事', all.length], ['报名中', all.filter(e => e.status === '报名中').length], ['即将开始', all.filter(e => e.status === '即将开始').length], ['支持站内报名', all.filter(e => e.internal_open).length]];
    $('#overview').innerHTML = stats.map(([n, v]) => `<div class="metric"><b>${v}</b><span>${esc(n)}</span></div>`).join('');
  }

  function renderTimeline(all) {
    const rows = all.filter(e => e.signup_end).sort((a, b) => a.signup_end.localeCompare(b.signup_end));
    $('#timeline').innerHTML = rows.length ? rows.map((e, i) => `<div class="timeline-item"><time>${esc(e.signup_end)}${i === 0 ? ' · 最近截止' : ''}</time><div><button class="link" style="border:0;background:none;padding:0;font:inherit;cursor:pointer" data-detail="${e.id}">${esc(e.title)}</button><div class="small muted">报名截止 · ${esc(e.status)} · ${esc(e.place || '地点待定')}</div></div></div>`).join('') : '<div class="state empty">暂无已公布的报名截止日期。</div>';
  }

  function renderNotices(notices) {
    const list = (notices || []).slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
    $('#noticesList').innerHTML = list.length ? list.map(n => `<div class="timeline-item"><time>${esc(n.date)}</time><div><b>${esc(n.title)}</b><p class="muted small" style="white-space:pre-wrap;margin-top:4px">${esc(n.content)}</p></div></div>`).join('') : '<div class="state empty">暂无通知公告，请留意赛事中心后续发布。</div>';
  }

  async function toggleFavorite(id) {
    if (!state.user) return openAuth('login', '登录后即可收藏赛事');
    const fav = state.favorites.has(id);
    try {
      await api('/api/events/' + id + '/favorite', { method: fav ? 'DELETE' : 'POST', body: {} });
      if (fav) state.favorites.delete(id); else state.favorites.add(id);
      toast(fav ? '已取消收藏' : '已收藏，可在个人中心查看', 'ok');
      if (state.events.length) $('#cards').innerHTML = state.events.map(cardHtml).join('');
    } catch (err) { toast(err.message, 'err'); }
  }

  async function openDetail(id) {
    let e;
    try { e = await api('/api/events/' + id); } catch (err) { return toast(err.message, 'err'); }
    const s = e.settings || { fields: [] };
    const fieldHtml = (s.fields || []).map(f => `<span class="tag gray">${esc(f.label)}${f.required ? ' *' : ''}</span>`).join('');
    const info = [
      ['赛事介绍', e.description || e.intro || '待官方通知'],
      ['参赛对象', e.audience], ['专业限制', e.majors], ['年级限制', e.grades], ['参赛形式', e.team_rule], ['团队人数', e.team_size], ['指导教师要求', e.advisor],
      ['报名开始', fmtDate(e.signup_start)], ['报名截止', fmtDate(e.signup_end)], ['初赛', fmtDate(e.preliminary)], ['复赛', fmtDate(e.semifinal)], ['决赛', fmtDate(e.final)], ['比赛地点', e.place],
      ['主办单位', e.organizer], ['承办单位', e.host], ['报名方式', e.registration_method], ['奖项设置', e.awards], ['联系方式', e.contact]
    ].filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    const safeLink = u => { try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) ? x.href : ''; } catch { return ''; } };
    const official = safeLink(e.registration_url || '') || safeLink(e.notice_url || '') || safeLink(e.source_url || '');
    const ext = safeLink(s.external_url || '');
    const fav = state.favorites.has(e.id);
    let actions = '';
    if (s.signup_mode === 'internal' || s.signup_mode === 'both') {
      if (s.team_allowed) actions += `<button class="btn primary" id="signupInternal">站内报名（团队赛：先建队后由队长报名）</button>`;
      else actions += `<button class="btn primary" id="signupInternal">站内报名</button>`;
    }
    if ((s.signup_mode === 'external' || s.signup_mode === 'both') && ext) {
      actions += `<a class="btn teal" href="${esc(ext)}" target="_blank" rel="noopener noreferrer">前往官网报名 ↗</a>`;
      actions += `<button class="btn" id="signupExternal">仅登记报名意向（站内登记）</button>`;
    }
    const externalNote = (s.signup_mode === 'external' || s.signup_mode === 'both')
      ? `<div class="msg warn">请注意：<b>站内登记不等于官方报名</b>。官网报名需你本人前往官方渠道完成；站内登记仅用于赛事中心掌握意向，不会替你提交官网报名，也不代表已报名成功。</div>` : '';
    modal({
      title: e.title, size: 'wide',
      html: `<div class="tags">${`<span class="tag">${esc(e.category)}</span><span class="tag">${esc(e.level || '级别待核实')}</span><span class="tag gray">${esc(e.scope)}</span>`}${eventBadge(e)}<span class="tag teal">${esc({ internal: '站内报名', external: '官网报名', both: '站内报名 / 官网报名均可' }[s.signup_mode] || '')}</span></div>
        <div class="detail-section"><h4>赛事信息</h4><dl class="kv">${info}</dl></div>
        ${s.instructions ? `<div class="detail-section"><h4>报名说明</h4><p class="small" style="white-space:pre-wrap">${esc(s.instructions)}</p></div>` : ''}
        ${s.team_allowed ? `<div class="detail-section"><h4>组队要求</h4><p class="small muted">允许组队：${esc(s.min_team_size)}-${esc(s.max_team_size)} 人，由队长在“我的团队”创建团队、邀请成员后，以团队为单位报名。</p></div>` : ''}
        ${fieldHtml ? `<div class="detail-section"><h4>报名需填写</h4><div class="chips">${fieldHtml}</div></div>` : ''}
        ${externalNote}
        <div class="detail-section row">${official ? `<a class="link small" href="${esc(official)}" target="_blank" rel="noopener noreferrer">官方通知/报名入口 ↗</a>` : ''}<a class="link small" href="${esc(safeLink(e.source_url || '') || '#')}" target="_blank" rel="noopener noreferrer">信息来源 ↗</a></div>`,
      foot: `<button class="btn" id="favBtn">${fav ? '★ 取消收藏' : '☆ 收藏赛事'}</button>${actions}<button class="btn" data-close>关闭</button>`,
      onMount(el) {
        $('#favBtn', el).onclick = async () => { await toggleFavorite(e.id); closeModal(); setTimeout(() => openDetail(e.id), 150); };
        const si = $('#signupInternal', el);
        if (si) si.onclick = async () => {
          if (!state.user) return openAuth('login', '请先登录后再报名');
          si.disabled = true;
          try {
            await api('/api/registrations', { method: 'POST', body: { event_id: e.id, mode: 'internal' } });
            toast('已创建报名草稿，正在前往填写…', 'ok'); closeModal(); location.href = '/space#/registrations';
          } catch (err) { si.disabled = false; toast(err.message, 'err'); }
        };
        const se = $('#signupExternal', el);
        if (se) se.onclick = async () => {
          if (!state.user) return openAuth('login', '请先登录后再登记');
          se.disabled = true;
          try {
            await api('/api/registrations', { method: 'POST', body: { event_id: e.id, mode: 'external' } });
            toast('已创建站内登记，请前往官网完成报名', 'ok'); closeModal(); location.href = '/space#/registrations';
          } catch (err) { se.disabled = false; toast(err.message, 'err'); }
        };
      }
    });
  }

  /* ---------------- 登录 / 注册 / 找回密码 ---------------- */
  function openAuth(tab = 'login', notice = '') {
    const back = modal({
      title: '科创赛事中心账号', size: 'narrow',
      html: `<div class="auth-tabs" role="tablist">
          <button data-tab="login">密码登录</button><button data-tab="code">验证码登录</button><button data-tab="register">注册</button><button data-tab="reset">忘记密码</button>
        </div>${notice ? `<div class="msg info">${esc(notice)}</div>` : ''}<div id="authBody"></div>`,
      onMount(el) {
        el.querySelectorAll('.auth-tabs button').forEach(b => b.onclick = () => { paint(b.dataset.tab); });
        paint(tab);
      }
    });
    function paint(t) {
      const el = back;
      el.querySelectorAll('.auth-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
      const body = $('#authBody', el);
      if (t === 'login') {
        body.innerHTML = `<form id="authForm" class="stack">
          <label class="field"><span>邮箱</span><input class="input" name="email" type="email" required autocomplete="email"></label>
          <label class="field"><span>密码</span><input class="input" name="password" type="password" required autocomplete="current-password"></label>
          <div id="authMsg"></div>
          <button class="btn primary block" type="submit">登录</button></form>`;
        $('#authForm', body).onsubmit = async ev => {
          ev.preventDefault(); const f = new FormData(ev.target);
          try {
            const r = await api('/api/auth/login', { method: 'POST', body: { email: f.get('email'), password: f.get('password') } });
            toast(r.abnormal ? '登录成功（检测到异常登录，已发送提醒）' : '登录成功', 'ok'); closeModal(); location.href = '/space';
          } catch (err) { $('#authMsg', body).innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
        };
      } else if (t === 'code') {
        body.innerHTML = `<form id="authForm" class="stack">
          <label class="field"><span>邮箱</span><input class="input" name="email" type="email" required></label>
          <div class="field"><span>邮箱验证码</span><div class="code-row"><input class="input" name="code" maxlength="6" inputmode="numeric" required><button class="btn" type="button" id="sendCode">获取验证码</button></div></div>
          <div id="authMsg"></div>
          <button class="btn primary block" type="submit">验证码登录</button></form>`;
        $('#sendCode', body).onclick = () => sendCodeFlow(body, 'login');
        $('#authForm', body).onsubmit = async ev => {
          ev.preventDefault(); const f = new FormData(ev.target);
          try {
            const r = await api('/api/auth/login-code', { method: 'POST', body: { email: f.get('email'), code: f.get('code') } });
            toast('登录成功', 'ok'); closeModal(); location.href = '/space';
          } catch (err) { $('#authMsg', body).innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
        };
      } else if (t === 'register') {
        body.innerHTML = `<form id="authForm" class="stack">
          <label class="field"><span>姓名</span><input class="input" name="name" required maxlength="30"></label>
          <label class="field"><span>邮箱</span><input class="input" name="email" type="email" required></label>
          <div class="field"><span>邮箱验证码</span><div class="code-row"><input class="input" name="code" maxlength="6" inputmode="numeric" required><button class="btn" type="button" id="sendCode">获取验证码</button></div></div>
          <label class="field"><span>设置密码（8-64 位，需含字母和数字）</span><input class="input" name="password" type="password" required minlength="8" autocomplete="new-password"></label>
          <div id="authMsg"></div>
          <button class="btn primary block" type="submit">注册并登录</button>
          <p class="tiny muted">注册即默认拥有“学生”角色；教师、学院管理员、赛事中心等角色可在登录后申请，经审核后生效。</p></form>`;
        $('#sendCode', body).onclick = () => sendCodeFlow(body, 'register');
        $('#authForm', body).onsubmit = async ev => {
          ev.preventDefault(); const f = new FormData(ev.target);
          try {
            await api('/api/auth/register', { method: 'POST', body: { email: f.get('email'), code: f.get('code'), password: f.get('password'), name: f.get('name') } });
            toast('注册成功', 'ok'); closeModal(); location.href = '/space';
          } catch (err) { $('#authMsg', body).innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
        };
      } else {
        body.innerHTML = `<form id="authForm" class="stack">
          <label class="field"><span>注册邮箱</span><input class="input" name="email" type="email" required></label>
          <div class="field"><span>邮箱验证码</span><div class="code-row"><input class="input" name="code" maxlength="6" inputmode="numeric" required><button class="btn" type="button" id="sendCode">获取验证码</button></div></div>
          <label class="field"><span>新密码（8-64 位，需含字母和数字）</span><input class="input" name="password" type="password" required minlength="8"></label>
          <div id="authMsg"></div>
          <button class="btn primary block" type="submit">重置密码</button></form>`;
        $('#sendCode', body).onclick = () => sendCodeFlow(body, 'reset_password');
        $('#authForm', body).onsubmit = async ev => {
          ev.preventDefault(); const f = new FormData(ev.target);
          try {
            await api('/api/auth/reset-password', { method: 'POST', body: { email: f.get('email'), code: f.get('code'), password: f.get('password') } });
            toast('密码已重置，请使用新密码登录', 'ok'); paint('login');
          } catch (err) { $('#authMsg', body).innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
        };
      }
    }
  }
  async function sendCodeFlow(root, purpose) {
    const form = $('#authForm', root); const email = form.email.value.trim(); const btn = $('#sendCode', root); const msg = $('#authMsg', root);
    if (!email) { msg.innerHTML = '<div class="msg err">请先填写邮箱</div>'; return; }
    btn.disabled = true; btn.textContent = '发送中…';
    try {
      await api('/api/auth/send-code', { method: 'POST', body: { email, purpose } });
      msg.innerHTML = '<div class="msg ok">验证码已发送到邮箱，5 分钟内有效，请查收（含垃圾邮件箱）。</div>';
      let left = 60; btn.textContent = left + 's'; const timer = setInterval(() => { left--; if (left <= 0) { clearInterval(timer); btn.disabled = false; btn.textContent = '重新获取'; } else btn.textContent = left + 's'; }, 1000);
    } catch (err) {
      msg.innerHTML = `<div class="msg err">${esc(err.message)}</div>`; btn.disabled = false; btn.textContent = '获取验证码';
    }
  }

  async function init() {
    try {
      state.meta = await api('/api/meta');
    } catch (err) {
      $('#cards').innerHTML = `<div class="state error">服务暂时不可用：${esc(err.message)}</div>`;
      $('#overview').innerHTML = '';
      return;
    }
    const m = state.meta;
    if (m.site) {
      $('#brandName').innerHTML = `${esc(m.site.department || '广东科技学院')}<small>${esc(m.site.title || '科创赛事中心')}</small>`;
      if (m.site.intro) $('#heroIntro').textContent = m.site.intro;
      $('#footDept').textContent = m.site.department || '广东科技学院科创部门';
      if (m.site.note) $('#footNote').textContent = m.site.note;
    }
    for (const [k, values] of Object.entries({ category: m.categories, level: m.levels, scope: m.scopes })) {
      const sel = $('#filters [name=' + k + ']');
      for (const v of values) sel.add(new Option(v, v));
    }
    await refreshMe();
    renderNotices(m.notices);
    $('#filters').addEventListener('submit', ev => {
      ev.preventDefault(); const f = new FormData(ev.target); state.filters = Object.fromEntries(f.entries()); loadEvents();
    });
    $('#filters').addEventListener('reset', () => setTimeout(() => { state.filters = {}; loadEvents(); }, 0));
    document.addEventListener('click', ev => {
      const d = ev.target.closest('[data-detail]'); if (d) { ev.preventDefault(); openDetail(d.dataset.detail); return; }
      const f = ev.target.closest('[data-fav]'); if (f) { ev.preventDefault(); toggleFavorite(f.dataset.fav); }
    });
    const all = await api('/api/events');
    state.events = all; renderOverview(all); renderTimeline(all);
    await loadEvents();
    const qid = new URLSearchParams(location.search).get('id');
    if (qid) openDetail(qid);
    if (new URLSearchParams(location.search).get('auth')) openAuth('login');
  }
  init().catch(err => { $('#cards').innerHTML = `<div class="state error">页面初始化失败：${esc(err.message)}</div>`; });
})();