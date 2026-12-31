/* 门户页逻辑：赛事大厅、筛选、详情、收藏、登录/注册/找回密码 */
(function () {
  const { esc, $, api, modal, closeModal, toast, statusClass, setCsrf } = window.KC;
  const state = { meta: null, events: [], pastEvents: [], user: null, favorites: new Set(), filters: {} };
  const OFFICIAL_DATE_FALLBACK = '本届通知未发布';

  function eventBadge(e) { return `<span class="st ${statusClass(e.status)}">${esc(e.status)}</span>`; }
  function fmtOfficialDate(v) { return v || OFFICIAL_DATE_FALLBACK; }
  function fmtCheckedDate(v) { return v ? String(v).slice(0, 10) : '待核实'; }
  function safeLink(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    try { const x = new URL(s); return ['http:', 'https:'].includes(x.protocol) ? x.href : ''; } catch { return ''; }
  }
  function officialSourceUrl(e) { return safeLink(e.official_source_url || e.source_url || '') || safeLink(e.notice_url || ''); }
  function canInternalSignup(e) { return Boolean(e && (e.can_internal_signup !== undefined ? e.can_internal_signup : (e.internal_open && e.status === '报名中'))); }
  function sourceInlineHtml(e) {
    const src = officialSourceUrl(e);
    return src ? `<a class="link small" href="${esc(src)}" target="_blank" rel="noopener noreferrer">官方来源：${esc(e.source_name || '查看官方来源')} ↗</a>` : '<span class="muted small">官方来源：待核实</span>';
  }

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
    const actionLabel = canInternalSignup(e) ? '查看详情与报名' : '查看详情';
    const levelClass = { '国家级': 'level-national', '国际': 'level-intl', '省级': 'level-province', '校级': 'level-school' }[e.level] || 'level-other';
    return `<article class="event-card" data-level="${esc(e.level || '')}">
      <div class="tags"><span class="tag">${esc(e.category)}</span><span class="tag ${levelClass}">${esc(e.level || '级别待核实')}</span>${modeTag}${eventBadge(e)}</div>
      <h3>${esc(e.title)}</h3>
      <div class="meta">来源 · ${esc(e.scope)}　｜　主办 · ${esc(e.organizer || '待核实')}</div>
      <div class="meta small">${sourceInlineHtml(e)}　｜　最后核对：${esc(fmtCheckedDate(e.verified_at))}</div>
      <p class="muted small intro">${esc(e.intro || '赛事介绍待官方通知。')}</p>
      <div class="meta"><b>报名截止</b>　${esc(fmtOfficialDate(e.signup_end))}<br>比赛时间　${esc(fmtOfficialDate(e.final || e.preliminary || e.semifinal))}</div>
      <div class="foot">
        <button class="btn primary small" data-detail="${e.id}">${actionLabel}</button>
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
      const lv = state.filters.level || '';
      $('#resultLabel').textContent = (lv ? lv + '赛事 · ' : '') + `共 ${rows.length} 项赛事` + (rows.length ? '，点击卡片查看详情与报名方式' : '');
      const emptyText = lv ? `暂无${lv}赛事。` + (lv === '省级' || lv === '校级' ? '该级别赛事发布后会在这里显示，可先切换到“全部”或“国家级”查看。' : '试试调整其他筛选条件。') : '暂无符合条件的赛事，试试调整筛选条件。';
      box.innerHTML = rows.length ? rows.map(cardHtml).join('') : `<div class="state empty">${esc(emptyText)}</div>`;
    } catch (err) {
      box.innerHTML = `<div class="state error">赛事加载失败：${esc(err.message)}<div style="margin-top:10px"><button class="btn small" id="retryEvents">重试</button></div></div>`;
      const b = $('#retryEvents'); if (b) b.onclick = loadEvents;
    }
  }

  async function loadPast() {
    const box = $('#pastCards');
    if (!box) return;
    box.innerHTML = '<div class="state loading"><span class="spinner"></span>正在加载往届赛事…</div>';
    try {
      const rows = await api('/api/events?section=past');
      state.pastEvents = rows;
      box.innerHTML = rows.length ? rows.map(cardHtml).join('') : '<div class="state empty">暂无往届赛事记录。</div>';
    } catch (err) {
      state.pastEvents = [];
      box.innerHTML = `<div class="state error">往届赛事加载失败：${esc(err.message)}<div style="margin-top:10px"><button class="btn small" id="retryPast">重试</button></div></div>`;
      const b = $('#retryPast'); if (b) b.onclick = loadPast;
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

  function renderNotices(legacyNotices, announcements, publicityEvents) {
    const items = [];
    for (const n of (legacyNotices || [])) items.push({ date: n.date || '', title: n.title || '', content: n.content || '', tag: '通知' });
    for (const a of (announcements || [])) items.push({ date: a.published_at || a.publish_at || a.updated_at || '', title: a.title || '', content: a.summary || a.content || '', tag: a.category || '公告' });
    for (const e of (publicityEvents || [])) items.push({ date: e.verified_at || e.created_at || '', title: e.title || '', content: e.intro || e.description || '公示类内容，请查看详情。', tag: '公示', eventId: e.id });
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    $('#noticesList').innerHTML = items.length ? items.map(n => `<div class="timeline-item"><time>${esc(n.date ? String(n.date).slice(0, 10) : '—')}</time><div><b>${esc(n.title)}</b>${n.tag ? ` <span class="tag gray">${esc(n.tag)}</span>` : ''}<p class="muted small" style="white-space:pre-wrap;margin-top:4px">${esc(n.content)}</p>${n.eventId ? `<button class="btn small" data-detail="${esc(n.eventId)}">查看详情</button>` : ''}</div></div>`).join('') : '<div class="state empty">暂无通知公告，请留意赛事中心后续发布。</div>';
  }

  async function toggleFavorite(id) {
    if (!state.user) return openAuth('login', '登录后即可收藏赛事');
    const fav = state.favorites.has(id);
    try {
      await api('/api/events/' + id + '/favorite', { method: fav ? 'DELETE' : 'POST', body: {} });
      if (fav) state.favorites.delete(id); else state.favorites.add(id);
      toast(fav ? '已取消收藏' : '已收藏，可在个人中心查看', 'ok');
      if (state.events.length) $('#cards').innerHTML = state.events.map(cardHtml).join('');
      if (state.pastEvents.length) $('#pastCards').innerHTML = state.pastEvents.map(cardHtml).join('');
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
      ['报名开始', fmtOfficialDate(e.signup_start)], ['报名截止', fmtOfficialDate(e.signup_end)], ['初赛', fmtOfficialDate(e.preliminary)], ['复赛', fmtOfficialDate(e.semifinal)], ['决赛', fmtOfficialDate(e.final)], ['比赛地点', e.place],
      ['主办单位', e.organizer], ['承办单位', e.host], ['报名方式', e.registration_method], ['奖项设置', e.awards], ['联系方式', e.contact]
    ].filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
    const regLink = safeLink(e.registration_url || '');
    const noticeLink = safeLink(e.notice_url || '');
    const sourceLink = officialSourceUrl(e);
    const trustHtml = `<div class="detail-section"><h4>来源与核验</h4><dl class="kv">
      <dt>官方来源</dt><dd>${sourceLink ? `<a class="link" href="${esc(sourceLink)}" target="_blank" rel="noopener noreferrer">${esc(e.source_name || '查看官方来源')} ↗</a>` : '<span class="muted">待核实</span>'}</dd>
      <dt>来源类型</dt><dd>${esc(e.source_type || '待核实')}</dd>
      <dt>最后核对日期</dt><dd>${esc(fmtCheckedDate(e.verified_at))}</dd>
      <dt>核验状态</dt><dd>${e.verification === 'verified' ? '已核验' : '待核实'}</dd>
    </dl></div>`;
    const ext = safeLink(s.external_url || '');
    const fav = state.favorites.has(e.id);
    const canInternal = canInternalSignup(e);
    let actions = '';
    if ((s.signup_mode === 'internal' || s.signup_mode === 'both') && canInternal) {
      if (s.team_allowed) actions += `<button class="btn primary" id="signupInternal">站内报名（团队赛：先建队后由队长报名）</button>`;
      else actions += `<button class="btn primary" id="signupInternal">站内报名</button>`;
    } else if (s.signup_mode === 'internal' || s.signup_mode === 'both') {
      actions += `<span class="small muted">当前不可站内报名（${esc(e.status || '待核实')}）</span>`;
    }
    if ((s.signup_mode === 'external' || s.signup_mode === 'both') && ext) {
      actions += `<a class="btn teal" href="${esc(ext)}" target="_blank" rel="noopener noreferrer">前往官网报名 ↗</a>`;
      actions += `<button class="btn" id="signupExternal">仅登记报名意向（站内登记）</button>`;
    }
    const externalNote = (s.signup_mode === 'external' || s.signup_mode === 'both')
      ? `<div class="msg warn">请注意：<b>站内登记不等于官方报名</b>。官网报名需你本人前往官方渠道完成；站内登记仅用于赛事中心掌握意向，不会替你提交官网报名，也不代表已报名成功。</div>` : '';
    modal({
      title: e.title, size: 'wide',
      html: `<div class="tags">${`<span class="tag">${esc(e.category)}</span><span class="tag ${{ '国家级': 'level-national', '国际': 'level-intl', '省级': 'level-province', '校级': 'level-school' }[e.level] || 'level-other'}">${esc(e.level || '级别待核实')}</span><span class="tag gray">${esc(e.scope)}</span>`}${eventBadge(e)}<span class="tag teal">${esc({ internal: '站内报名', external: '官网报名', both: '站内报名 / 官网报名均可' }[s.signup_mode] || '')}</span></div>
        <div class="detail-section"><h4>赛事信息</h4><dl class="kv">${info}</dl></div>
        ${trustHtml}
        ${s.instructions ? `<div class="detail-section"><h4>报名说明</h4><p class="small" style="white-space:pre-wrap">${esc(s.instructions)}</p></div>` : ''}
        ${s.team_allowed ? `<div class="detail-section"><h4>组队要求</h4><p class="small muted">允许组队：${esc(s.min_team_size)}-${esc(s.max_team_size)} 人，由队长在“我的团队”创建团队、邀请成员后，以团队为单位报名。</p></div>` : ''}
        ${fieldHtml ? `<div class="detail-section"><h4>报名需填写</h4><div class="chips">${fieldHtml}</div></div>` : ''}
        ${externalNote}
        ${(regLink || noticeLink) ? `<div class="detail-section row">${regLink ? `<a class="link small" href="${esc(regLink)}" target="_blank" rel="noopener noreferrer">官方报名入口 ↗</a>` : ''}${noticeLink ? `<a class="link small" href="${esc(noticeLink)}" target="_blank" rel="noopener noreferrer">官方通知 ↗</a>` : ''}</div>` : ''}`,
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
        el.querySelectorAll('.auth-tabs button').forEach(b => b.onclick = () => { paint(b.dataset.tab, el); });
        paint(tab, el);
      }
    });
    function paint(t, rootEl) {
      const el = rootEl || back;
      if (!el) return;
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
      if (m.site.contact) $('#footContact').textContent = m.site.contact;
      if (m.site.note) $('#footNote').textContent = m.site.note;
    }
    for (const [k, values] of Object.entries({ category: m.categories, scope: m.scopes })) {
      const sel = $('#filters [name=' + k + ']');
      for (const v of values) sel.add(new Option(v, v));
    }
    function setLevel(level) {
      $('#filters [name=level]').value = level;
      document.querySelectorAll('#levelTabs .level-tab').forEach(b => {
        const on = b.dataset.level === level;
        b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }
    document.querySelectorAll('#levelTabs .level-tab').forEach(b => b.addEventListener('click', () => {
      setLevel(b.dataset.level);
      state.filters = Object.fromEntries(new FormData($('#filters')).entries());
      loadEvents();
    }));
    await refreshMe();
    const noticesData = await Promise.all([
      api('/api/announcements').catch(() => ({ rows: [] })),
      api('/api/events?section=publicity').catch(() => []),
      api('/api/events').catch(() => [])
    ]);
    renderNotices(m.notices, noticesData[0].rows || [], noticesData[1] || []);
    $('#filters').addEventListener('submit', ev => {
      ev.preventDefault(); const f = new FormData(ev.target); state.filters = Object.fromEntries(f.entries()); loadEvents();
    });
    $('#filters').addEventListener('reset', () => setTimeout(() => { setLevel(''); state.filters = {}; loadEvents(); }, 0));
    document.addEventListener('click', ev => {
      const d = ev.target.closest('[data-detail]'); if (d) { ev.preventDefault(); openDetail(d.dataset.detail); return; }
      const f = ev.target.closest('[data-fav]'); if (f) { ev.preventDefault(); toggleFavorite(f.dataset.fav); }
    });
    const all = noticesData[2] || [];
    document.querySelectorAll('[data-level-count]').forEach(el => {
      const lv = el.dataset.levelCount;
      el.textContent = lv ? all.filter(e => e.level === lv).length : all.length;
    });
    state.events = all; renderOverview(all); renderTimeline(all);
    await Promise.all([loadEvents(), loadPast()]);
    const qid = new URLSearchParams(location.search).get('id');
    if (qid) openDetail(qid);
    if (new URLSearchParams(location.search).get('auth')) openAuth('login');
  }
  init().catch(err => { $('#cards').innerHTML = `<div class="state error">页面初始化失败：${esc(err.message)}</div>`; });
})();