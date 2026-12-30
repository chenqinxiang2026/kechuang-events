/* V7.0 学校管理员工作台页面：学校概览 / 品牌与首页配置 / 软件授权与模块查看 / AI 使用统计 */
(function () {
  const { esc, $, $$, api, toast, fmtTime } = window.KC;
  const TYPES = { trial: '试用授权', standard: '标准授权', professional: '专业授权', custom: '定制授权' };
  const STATUS = { pending: '待开通', active: '生效中', expiring: '即将到期', expired: '已到期', paused: '已暂停', terminated: '已终止', legacy: '历史兼容（未配置授权）' };
  function chip(text, tone = '') { return `<span class="v7-chip ${tone}">${esc(text)}</span>`; }
  function licTone(st) { return st === 'active' ? 'green' : st === 'expiring' ? 'amber' : (st === 'expired' || st === 'terminated' || st === 'paused') ? 'red' : st === 'pending' ? 'purple' : 'gray'; }
  function fmtBytes(n) { n = Number(n) || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }
  function errText(e) { return (e && e.message) || '操作失败'; }

  /* ---------------- 学校概览 ---------------- */
  async function renderSchoolOverview(view) {
    view.innerHTML = '<div class="v7-state">正在加载学校概览…</div>';
    const d = await api('/api/school/overview');
    const s = d.school, st = d.stats;
    const enrolled = d.modules.filter(m => m.enabled).length;
    view.innerHTML = `<div class="v7-section">
      <div class="v7-card">
        <div class="v7-row between" style="flex-wrap:wrap;gap:12px">
          <div>
            <div class="v7-row"><h2 style="margin:0;font-size:19px">${esc(s.name)}</h2><span class="v7-code">${esc(s.code)}</span>${d.license_ok ? chip('授权正常 · ' + (STATUS[d.license_status] || d.license_status), 'green') : chip('授权不可用 · ' + (STATUS[d.license_status] || d.license_status), 'red')}</div>
            <div class="v7-small v7-muted" style="margin-top:5px">独立空间入口 <span class="v7-code">${esc(s.entry_path)}</span> · 平台子域名 <span class="v7-code">${esc(s.subdomain)}</span> · 开通状态：${s.onboarding_status === 'completed' ? '已完成' : '进行中'}</div>
          </div>
          <div class="v7-actions"><a class="v7-btn" href="${esc(s.entry_path)}" target="_blank" rel="noopener">查看学校独立空间 ↗</a><button type="button" class="v7-btn primary" id="schNavBrand">配置品牌首页</button><button type="button" class="v7-btn" id="schNavLic">查看授权与模块</button></div>
        </div>
      </div>
      <div class="v7-grid c4">
        <div class="v7-kpi"><div class="k">本校注册用户</div><div class="v">${st.users}</div><div class="h">教师 ${st.teachers} · 管理员 ${st.admins}</div></div>
        <div class="v7-kpi green"><div class="k">学院 / 赛事</div><div class="v">${st.colleges} / ${st.events}</div><div class="h">公告 ${st.announcements} · 获奖 ${st.awards}</div></div>
        <div class="v7-kpi gold"><div class="k">报名总数</div><div class="v">${st.registrations}</div><div class="h">近 30 天活跃 ${st.active_users} 人 · 登录 ${st.login_count} 次</div></div>
        <div class="v7-kpi"><div class="k">AI 使用 / 存储</div><div class="v">${st.ai_usage} / ${fmtBytes(st.storage_bytes)}</div><div class="h">已授权功能模块 ${enrolled} / ${d.modules_total}</div></div>
      </div>
      <div class="v7-split">
        <div class="v7-card">
          <h3>学校功能模块授权状态 <span class="sub">未授权模块前端入口隐藏、后端接口拒绝，数据不会删除</span></h3>
          <div class="v7-modules">${d.modules.map(m => `<div class="v7-mod ${m.enabled ? '' : 'off'}"><span style="font-size:15px">${m.enabled ? '✅' : '🚫'}</span><div>${esc(m.name)}<span class="code">${esc(m.code)} · ${m.enabled ? '已授权' : !m.license_ok ? '授权无效' : m.scope_allowed === false ? '不在授权范围' : '已关闭'}</span></div></div>`).join('')}</div>
        </div>
        <div class="v7-section">
          <div class="v7-card"><h3>学校管理员</h3>
            <div class="v7-log">${(d.admins || []).map(a => `<div class="v7-log-item"><b>${esc(a.name)}</b><div class="small v7-muted">${esc(a.email)}</div><div class="meta">分配时间 ${esc(fmtTime(a.granted_at))}</div></div>`).join('') || '<div class="v7-state">暂无学校管理员，请联系平台管理员分配</div>'}</div>
          </div>
          <div class="v7-card"><h3>快捷入口</h3>
            <div class="v7-actions">
              <a class="v7-btn" href="#/users">用户管理</a>
              <a class="v7-btn" href="#/org">组织架构</a>
              <a class="v7-btn" href="#/announcements">公告管理</a>
              <a class="v7-btn" href="#/announcement-admin">公告发布</a>
              <a class="v7-btn" href="#/college">学院工作台</a>
              <a class="v7-btn" href="#/cockpit">赛事中心驾驶舱</a>
              <a class="v7-btn" href="#/school-ai">AI 使用统计</a>
            </div>
          </div>
        </div>
      </div>
    </div>`;
    const nb = $('#schNavBrand'); if (nb) nb.onclick = () => { location.hash = '#/school-branding'; };
    const nl = $('#schNavLic'); if (nl) nl.onclick = () => { location.hash = '#/school-license'; };
  }

  /* ---------------- 品牌与首页配置 ---------------- */
  async function renderSchoolBranding(view) {
    view.innerHTML = '<div class="v7-state">正在加载学校品牌配置…</div>';
    const d = await api('/api/school/branding');
    const b = d.branding, s = d.school, hp = b.homepage || {};
    view.innerHTML = `<div class="v7-section">
      <div class="v7-card"><h3>品牌与首页配置 <span class="sub">仅作用于本校独立空间与展示信息，不影响其他学校</span></h3>
        <div class="v7-row" style="margin-bottom:12px;gap:14px;align-items:center">
          <img id="brandLogoPreview" src="${esc(b.logo_url || '/emblem.webp')}" alt="学校 Logo 预览" style="width:64px;height:64px;border-radius:12px;object-fit:contain;border:1px solid #e3e8f2;background:#f8faff;padding:4px">
          <div>
            <div class="v7-small v7-muted" style="margin-bottom:6px">上传学校 Logo（PNG / JPG / WEBP，不超过 2MB，覆盖原 Logo）</div>
            <div class="v7-actions"><input type="file" id="brandLogoFile" accept="image/png,image/jpeg,image/webp"><button type="button" class="v7-btn primary sm" id="btnUploadLogo">上传 Logo</button></div>
          </div>
        </div>
        <form id="brandForm" class="v7-form">
          <label><span>学校名称 *</span><input name="name" required maxlength="60" value="${esc(s.name)}"></label>
          <label><span>学校简称</span><input name="short_name" maxlength="20" value="${esc(s.short_name || '')}"></label>
          <label><span>所在地区</span><input name="region" maxlength="60" value="${esc(s.region || '')}"></label>
          <label><span>联系邮箱</span><input name="contact_email" type="email" maxlength="80" value="${esc(s.contact_email || '')}"></label>
          <label><span>联系电话</span><input name="contact_phone" maxlength="30" value="${esc(s.contact_phone || '')}"></label>
          <label><span>英文名称 / 副标题</span><input name="english_name" maxlength="80" value="${esc(b.english_name || '')}"></label>
          <label><span>平台展示名称</span><input name="platform_name" maxlength="80" value="${esc(b.platform_name || '')}" placeholder="${esc(s.name)}"></label>
          <label><span>Logo 外链（可选，填写将替换已上传的本地 Logo）</span><input name="logo_url" maxlength="300" placeholder="https://..."></label>
          <label><span>主色调（#RRGGBB）</span><div class="v7-row"><input type="color" name="primary_color" value="${esc(b.primary_color || '#2452d6')}"></div></label>
          <label><span>辅助色（#RRGGBB）</span><div class="v7-row"><input type="color" name="secondary_color" value="${esc(b.secondary_color || '#12b5a5')}"></div></label>
          <label><span>首页主标题</span><input name="hero_title" maxlength="80" value="${esc(b.hero_title || '')}" placeholder="${esc(s.name)}"></label>
          <label><span>首页副标题</span><input name="hero_subtitle" maxlength="200" value="${esc(b.hero_subtitle || '')}"></label>
          <label class="full"><span>学校简介</span><textarea name="intro" maxlength="500">${esc(s.intro || '')}</textarea></label>
          <label class="full"><span>页脚文字</span><input name="footer_text" maxlength="200" value="${esc(b.footer_text || '')}" placeholder="${esc(s.name)} · 科创赛事中心"></label>
          <label class="full"><span>横幅文字（首页顶部通知条）</span><input name="banner_text" maxlength="120" value="${esc(hp.banner_text || '')}" placeholder="展示在独立空间首页的简短横幅"></label>
          <label class="full"><span>联系说明（首页底部）</span><input name="contact_note" maxlength="200" value="${esc(hp.contact_note || '')}"></label>
          <div class="full v7-row" style="gap:18px">
            <label class="v7-row" style="flex-direction:row;align-items:center"><input type="checkbox" name="show_events" ${hp.show_events === false ? '' : 'checked'} style="width:16px;height:16px"><span>首页展示校内赛事</span></label>
            <label class="v7-row" style="flex-direction:row;align-items:center"><input type="checkbox" name="show_announcements" ${hp.show_announcements === false ? '' : 'checked'} style="width:16px;height:16px"><span>首页展示学校公告</span></label>
            <label class="v7-row" style="flex-direction:row;align-items:center"><input type="checkbox" name="show_stats" ${hp.show_stats === false ? '' : 'checked'} style="width:16px;height:16px"><span>首页展示统计数字</span></label>
          </div>
        </form>
        <div class="v7-actions" style="margin-top:12px"><button type="button" class="v7-btn primary" id="btnSaveBrand">保存品牌与首页配置</button><span class="v7-small v7-muted">保存后立即在本校独立空间生效</span></div>
      </div>
    </div>`;
    $('#btnUploadLogo').onclick = async () => {
      const inp = $('#brandLogoFile'); const f = inp.files && inp.files[0];
      if (!f) return toast('请先选择 Logo 图片', 'err');
      if (f.size > 2 * 1024 * 1024) return toast('Logo 图片不能超过 2MB', 'err');
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(f.type)) return toast('仅支持 PNG / JPG / WEBP 图片', 'err');
      try {
        const buf = await f.arrayBuffer();
        const r = await api('/api/school/logo?name=' + encodeURIComponent(f.name || 'logo') + '&mime=' + encodeURIComponent(f.type), { method: 'POST', raw: buf });
        toast('学校 Logo 已上传', 'ok');
        $('#brandLogoPreview').src = r.logo_url + '&t=' + Date.now();
      } catch (err) { toast(errText(err), 'err'); }
    };
    $('#brandLogoFile').onchange = () => { const f = $('#brandLogoFile').files[0]; if (f) $('#brandLogoPreview').src = URL.createObjectURL(f); };
    $('#btnSaveBrand').onclick = async () => {
      const form = $('#brandForm'); if (!form.reportValidity()) return;
      const fd = new FormData(form);
      const body = {};
      ['name', 'short_name', 'region', 'contact_email', 'contact_phone', 'english_name', 'platform_name', 'primary_color', 'secondary_color', 'hero_title', 'hero_subtitle', 'intro', 'footer_text'].forEach(k => { body[k] = fd.get(k) || ''; });
      const logoUrl = String(fd.get('logo_url') || '').trim();
      if (logoUrl) body.logo_url = logoUrl;
      body.homepage = {
        show_events: $('input[name=show_events]', form).checked, show_announcements: $('input[name=show_announcements]', form).checked,
        show_stats: $('input[name=show_stats]', form).checked, banner_text: String(fd.get('banner_text') || ''), contact_note: String(fd.get('contact_note') || ''), quick_links: (hp.quick_links || [])
      };
      try { await api('/api/school/branding', { method: 'PUT', body }); toast('品牌与首页配置已保存', 'ok'); renderSchoolBranding(view); } catch (err) { toast(errText(err), 'err'); }
    };
  }

  /* ---------------- 软件授权与功能模块（只读） ---------------- */
  async function renderSchoolLicense(view) {
    view.innerHTML = '<div class="v7-state">正在加载本校软件授权信息…</div>';
    const d = await api('/api/school/license');
    const l = d.license;
    view.innerHTML = `<div class="v7-section">
      ${d.license_ok ? '' : `<div class="v7-notice">当前学校软件授权状态为「${esc(STATUS[d.status] || d.status)}」，学校业务功能已暂停服务，数据不会删除。请联系平台超级管理员处理授权（延长 / 恢复 / 新增授权）。</div>`}
      <div class="v7-card"><h3>当前软件授权 <span class="sub">学校管理员仅可查看，授权由平台超级管理员统一管理</span></h3>
        ${l ? `<div class="v7-grid c4">
          <div class="v7-kpi"><div class="k">授权类型</div><div class="v">${esc(TYPES[l.license_type] || l.license_type)}</div><div class="h">编号 ${esc(l.license_no)}</div></div>
          <div class="v7-kpi ${l.effective_status === 'active' || l.effective_status === 'expiring' ? 'green' : 'red'}"><div class="k">授权状态</div><div class="v">${esc(STATUS[l.effective_status] || l.effective_status)}</div><div class="h">存储状态：${esc(STATUS[l.stored_status] || l.stored_status)}${l.days_left !== null ? ' · 剩余 ' + l.days_left + ' 天' : ''}</div></div>
          <div class="v7-kpi gold"><div class="k">授权有效期</div><div class="v" style="font-size:15px">${esc(l.start_date)} ~ ${esc(l.end_date)}</div><div class="h">到期后业务功能自动停止，数据保留</div></div>
          <div class="v7-kpi"><div class="k">授权上限</div><div class="v">${l.max_users || '不限'} / ${l.max_colleges || '不限'}</div><div class="h">用户上限 / 学院上限（0 为不限）</div></div>
        </div>
        <div class="v7-row" style="margin-top:10px"><span class="v7-small v7-muted">功能模块范围：</span>${l.feature_scope.includes('all') ? chip('全部模块', 'green') : l.feature_scope.map(c => chip(c, 'gold')).join(' ')}${l.note ? `<span class="v7-small v7-muted">备注：${esc(l.note)}</span>` : ''}</div>`
          : '<div class="v7-state">本校尚未配置软件授权记录，当前按历史兼容策略放行全部功能模块。</div>'}
      </div>
      <div class="v7-card"><h3>学校功能模块授权（${d.modules.filter(m => m.enabled).length} / ${d.modules.length} 已启用）<span class="sub">未授权模块前端导航隐藏、后端接口拒绝；重新授权后自动恢复</span></h3>
        <div class="v7-modules">${d.modules.map(m => `<div class="v7-mod ${m.enabled ? '' : 'off'}"><span style="font-size:15px">${m.enabled ? '✅' : '🚫'}</span><div>${esc(m.name)}<span class="code">${esc(m.code)} · ${m.enabled ? '已启用' : !m.license_ok ? '授权无效' : m.scope_allowed === false ? '不在授权范围' : '已关闭'}</span></div></div>`).join('')}</div>
      </div>
      <div class="v7-split">
        <div class="v7-card"><h3>本校授权记录</h3>
          <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>编号</th><th>类型</th><th>有效期</th><th>状态</th><th>上限</th></tr></thead><tbody>
            ${d.licenses.map(x => `<tr><td><span class="v7-code">${esc(x.license_no)}</span></td><td>${esc(TYPES[x.license_type] || x.license_type)}</td><td>${esc(x.start_date)} ~ ${esc(x.end_date)}</td><td>${chip(STATUS[x.effective_status] || x.effective_status, licTone(x.effective_status))}</td><td>${x.max_users || '不限'} / ${x.max_colleges || '不限'}</td></tr>`).join('') || '<tr><td colspan="5" class="v7-muted">暂无授权记录</td></tr>'}
          </tbody></table></div>
        </div>
        <div class="v7-card"><h3>授权变更记录</h3>
          <div class="v7-log">${(d.history || []).map(r => `<div class="v7-log-item"><b>${esc(r.action)}</b> · ${esc((r.from_status || '—') + ' → ' + (r.to_status || '—'))}<div class="meta">${esc(r.operator_name || '系统')} · ${esc(fmtTime(r.created_at))}</div></div>`).join('') || '<div class="v7-state">暂无授权变更记录</div>'}</div>
        </div>
      </div>
      <div class="v7-card"><h3>授权规则说明</h3><div class="v7-log">${d.rules.map(r => `<div class="v7-log-item">${esc(r)}</div>`).join('')}</div></div>
    </div>`;
  }

  /* ---------------- AI 使用统计 ---------------- */
  async function renderSchoolAi(view) {
    view.innerHTML = '<div class="v7-state">正在加载 AI 使用统计…</div>';
    const d = await api('/api/school/ai-usage');
    const max = Math.max(1, ...d.by_day.map(x => x.n));
    view.innerHTML = `<div class="v7-section">
      <div class="v7-card"><h3>AI 使用统计 <span class="sub">仅展示本校聚合使用次数，不含其他学校数据与学生个人信息</span></h3>
        <div class="v7-grid c4">
          <div class="v7-kpi"><div class="k">累计 AI 使用次数</div><div class="v">${d.total}</div><div class="h">含备赛计划、知识库等学校级 AI 功能</div></div>
          <div class="v7-kpi green"><div class="k">常用功能数</div><div class="v">${d.by_feature.length}</div><div class="h">按功能分组统计</div></div>
          <div class="v7-kpi gold"><div class="k">近 14 天活跃天数</div><div class="v">${d.by_day.length}</div><div class="h">按日统计使用次数</div></div>
          <div class="v7-kpi"><div class="k">统计口径</div><div class="v" style="font-size:15px">租户隔离</div><div class="h">仅统计 school_id = 本校的记录</div></div>
        </div>
      </div>
      <div class="v7-split">
        <div class="v7-card"><h3>近 14 天使用趋势</h3>
          ${d.by_day.length ? `<div style="display:flex;align-items:flex-end;gap:8px;height:140px;padding:8px 4px;border-bottom:1px solid #e3e8f2">${d.by_day.map(x => `<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:4px;min-width:0"><div style="font-size:11px;color:#64708a">${x.n}</div><div style="width:70%;max-width:28px;height:${Math.max(4, Math.round(x.n / max * 92))}px;background:linear-gradient(180deg,#2b5fd9,#14306b);border-radius:5px 5px 0 0"></div><div style="font-size:10px;color:#8a94a8;white-space:nowrap">${esc(String(x.day).slice(5))}</div></div>`).join('')}</div>` : '<div class="v7-state">近 14 天暂无 AI 使用记录</div>'}
        </div>
        <div class="v7-card"><h3>按功能统计</h3>
          <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>功能编码</th><th>使用次数</th></tr></thead><tbody>
            ${d.by_feature.map(x => `<tr><td><span class="v7-code">${esc(x.feature)}</span></td><td>${x.n}</td></tr>`).join('') || '<tr><td colspan="2" class="v7-muted">暂无数据</td></tr>'}
          </tbody></table></div>
        </div>
      </div>
      <div class="v7-card"><h3>最近 AI 使用记录 <span class="sub">仅展示功能、动作、Token 与时间，不展示学生个人数据</span></h3>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>功能</th><th>动作</th><th>Token</th><th>时间</th></tr></thead><tbody>
          ${d.recent.map(r => `<tr><td>${esc(r.feature)}</td><td>${esc(r.action)}</td><td>${r.tokens || 0}</td><td class="v7-small">${esc(fmtTime(r.created_at))}</td></tr>`).join('') || '<tr><td colspan="4" class="v7-muted">暂无 AI 使用记录</td></tr>'}
        </tbody></table></div>
      </div>
    </div>`;
  }

  window.KC7 = {
    menus: [{ group: '学校管理', items: [
      { path: 'school-overview', label: '学校概览', perm: 'school.license.view' },
      { path: 'school-branding', label: '品牌与首页配置', perm: 'school.settings' },
      { path: 'school-license', label: '软件授权与模块', perm: 'school.license.view' },
      { path: 'school-ai', label: 'AI 使用统计', perm: 'dashboard.view' }
    ] }],
    pages: {
      'school-overview': { perm: 'school.license.view', title: '学校概览', sub: '本校用户、学院、赛事、报名、授权与模块使用概览', render: renderSchoolOverview },
      'school-branding': { perm: 'school.settings', title: '品牌与首页配置', sub: '本校独立空间 Logo、主题色、首页内容与学校基础信息', render: renderSchoolBranding },
      'school-license': { perm: 'school.license.view', title: '软件授权与模块', sub: '查看本校软件授权状态、有效期、功能模块授权与变更记录', render: renderSchoolLicense },
      'school-ai': { perm: 'dashboard.view', title: 'AI 使用统计', sub: '本校 AI 功能使用趋势、按功能统计与最近使用记录', render: renderSchoolAi }
    }
  };
})();