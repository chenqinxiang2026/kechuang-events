/* V7.0 学校独立空间公开主页：按 /s/<学校代码> 或已验证自定义域名加载学校品牌、赛事与公告 */
(function () {
  const { esc, $, api, fmtTime } = window.KC;
  const S = { code: '', school: null };

  function codeFromPath() {
    const m = /^\/s\/([A-Za-z0-9_-]{2,20})\/?$/.exec(location.pathname);
    return m ? m[1] : '';
  }
  function setNotice(html) { $('#schNotice').innerHTML = html ? `<div class="v7p-notice">${html}</div>` : ''; }
  function eventStatusTone(st) { return st === '报名中' ? 'green' : st === '即将开始' ? 'amber' : 'gray'; }
  function eventDate(e) {
    const a = e.signup_start || '待定', b = e.signup_end || '待定';
    return `报名时间：${esc(a)} ~ ${esc(b)}`;
  }

  async function loadEvents() {
    const box = $('#schEvents');
    if (S.school.license_ok === false) {
      box.innerHTML = `<div class="v7p-empty">当前学校软件授权状态为「${esc(S.school.license_status)}」，校内赛事大厅暂不可用；学校公告与基础信息仍可查看。</div>`;
      return;
    }
    try {
      const rows = await api('/api/events?school_code=' + encodeURIComponent(S.code));
      if (!Array.isArray(rows) || !rows.length) { box.innerHTML = '<div class="v7p-empty">本校暂无已发布的公开赛事，欢迎登录工作台查看全国共享赛事。</div>'; return; }
      box.innerHTML = rows.slice(0, 12).map(e => {
        const st = e.status || '待核实';
        return `<article class="v7p-event">
          <div class="v7p-tags"><span class="v7p-tag">${esc(st)}</span>${e.category ? `<span class="v7p-tag">${esc(e.category)}</span>` : ''}${e.level ? `<span class="v7p-tag">${esc(e.level)}</span>` : ''}</div>
          <h3>${esc(e.title)}</h3>
          <div class="meta"><span>${eventDate(e)}</span>${e.place ? `<span>地点：${esc(e.place)}</span>` : ''}</div>
          <div class="meta"><span>主办：${esc(e.organizer || e.host || '—')}</span></div>
        </article>`;
      }).join('');
    } catch (err) { box.innerHTML = `<div class="v7p-empty">赛事加载失败：${esc(err.message || err)}</div>`; }
  }
  async function loadAnnouncements() {
    const box = $('#schAnnouncements');
    try {
      const r = await api('/api/public/schools/' + encodeURIComponent(S.code) + '/announcements?limit=10');
      const rows = r.rows || [];
      if (!rows.length) { box.innerHTML = '<div class="v7p-empty">本校暂无公开公告。</div>'; return; }
      box.innerHTML = rows.map(a => `<div class="v7p-ann-item"><b>${(a.is_pinned || a.pinned) ? '【置顶】' : ''}${esc(a.title)}</b><div class="meta">${esc(a.category || '学校公告')} · ${esc(fmtTime(a.published_at || a.created_at))}</div>${a.summary ? `<p>${esc(a.summary)}</p>` : (a.content ? `<p>${esc(String(a.content).slice(0, 180))}${String(a.content).length > 180 ? '…' : ''}</p>` : '')}</div>`).join('');
    } catch (err) { box.innerHTML = `<div class="v7p-empty">公告加载失败：${esc(err.message || err)}</div>`; }
  }
  async function loadMe() {
    try {
      const me = await api('/api/me');
      if (me && me.user) {
        const roles = me.user.roles || [];
        if (roles.includes('school_admin')) {
          const a = $('#schAdminLink'); a.style.display = ''; a.textContent = '学校管理后台 →';
        }
        const link = $('#schSpaceLink'); link.textContent = '进入工作台';
      }
    } catch { /* 未登录不影响公开主页 */ }
  }

  async function boot() {
    S.code = codeFromPath();
    if (!S.code) { document.body.innerHTML = '<div class="v7p-main"><div class="v7p-card"><h2>无效的学校入口</h2><p>请通过 /s/学校代码 访问学校独立空间。</p></div></div>'; return; }
    let school;
    try { school = (await api('/api/public/schools/' + encodeURIComponent(S.code))).school; }
    catch (err) {
      $('#schName').textContent = '学校独立空间不存在';
      $('#schEnglish').textContent = S.code;
      $('#schHeroTitle').textContent = '无法访问该学校空间';
      $('#schHeroSub').textContent = err.message || '学校不存在或已停用';
      $('#schEvents').innerHTML = '<div class="v7p-empty">请核对学校独立空间地址。</div>';
      $('#schAnnouncements').innerHTML = '<div class="v7p-empty">—</div>';
      return;
    }
    S.school = school;
    const b = school.branding || {};
    const rootStyle = document.documentElement.style;
    if (b.primary_color) rootStyle.setProperty('--school-primary', b.primary_color);
    if (b.secondary_color) rootStyle.setProperty('--school-secondary', b.secondary_color);
    document.title = `${b.platform_name || school.name} · 科创赛事中心`;
    $('#schName').textContent = b.platform_name || school.name;
    $('#schEnglish').textContent = b.english_name || (school.name + (school.short_name ? ' · ' + school.short_name : ''));
    const logo = $('#schLogo');
    if (b.logo_url) { logo.src = b.logo_url; logo.alt = school.name + ' 校徽 / Logo'; } else { logo.src = '/emblem.webp'; logo.alt = school.name; }
    logo.onerror = () => { logo.onerror = null; logo.src = '/emblem.webp'; };
    $('#schHeroTitle').textContent = b.hero_title || school.name;
    $('#schHeroSub').textContent = b.hero_subtitle || school.intro || '欢迎来到本校科创赛事独立空间，查看校内赛事与学校公告。';
    $('#schHeroMeta').innerHTML = [
      school.region ? `<span>${esc(school.region)}</span>` : '',
      `<span>学校代码 ${esc(school.code)}</span>`,
      school.contact_email ? `<span>${esc(school.contact_email)}</span>` : '',
      school.contact_phone ? `<span>${esc(school.contact_phone)}</span>` : ''
    ].join('');
    const st = school.stats || {};
    $('#schStats').innerHTML = `
      <div class="v7p-stat"><b>${st.events || 0}</b><small>校内赛事</small></div>
      <div class="v7p-stat"><b>${st.colleges || 0}</b><small>学院</small></div>
      <div class="v7p-stat"><b>${st.users || 0}</b><small>注册师生</small></div>
      <div class="v7p-stat"><b>${st.awards || 0}</b><small>获奖记录</small></div>`;
    $('#schFooter').textContent = b.footer_text || `${school.name} · 科创赛事中心`;
    if (school.license_ok === false) setNotice(`当前学校软件授权状态为「${esc(school.license_status)}」，部分在线业务暂不可用，请联系学校管理员。`);
    await Promise.all([loadEvents(), loadAnnouncements(), loadMe()]);
  }
  boot();
})();