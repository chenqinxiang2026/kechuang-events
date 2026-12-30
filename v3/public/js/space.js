/* 工作台逻辑：按权限动态生成菜单；学生中心 / 教师中心 / 审核与管理后台 */
(function () {
  const { esc, $, $$, api, downloadFile, toast, modal, closeModal, confirmDialog, statusClass, REG_STATUS, fmtTime, fmtDate, courseLabel, roleLabel, setCsrf } = window.KC;
  const S = { me: null, rolesDetail: [], unread: 0, meta: null, events: null };

  const MENUS = [
    { group: '我的空间', items: [
      { path: 'profile', label: '个人资料', perm: 'profile.view' },
      { path: 'registrations', label: '我的赛事', perm: 'registration.apply' },
      { path: 'teams', label: '我的团队', perm: 'team.manage' },
      { path: 'favorites', label: '我的收藏', perm: 'favorite.manage' },
      { path: 'awards', label: '我的获奖', perm: 'award.submit' },
      { path: 'notifications', label: '消息通知', perm: 'notification.view' },
      { path: 'roles', label: '角色申请', perm: 'role.apply' }
    ] },
    { group: '教师中心', items: [{ path: 'teacher', label: '教师指导中心', perm: 'guidance.give' }] },
    { group: '审核与管理', items: [
      { path: 'review', label: '报名审核', perm: 'registration.review' },
      { path: 'award-review', label: '获奖核验', perm: 'award.verify' },
      { path: 'event-config', label: '赛事报名配置', perm: 'event.config' },
      { path: 'role-review', label: '角色申请审核', perm: 'role.review' },
      { path: 'users', label: '用户管理', perm: 'user.manage' },
      { path: 'audit', label: '审计日志', perm: 'audit.view' }
    ] }
  ];
  const TITLES = {
    profile: ['个人资料', '学号/学院/专业在对接学籍系统前标注“待核验”；可在此修改密码与绑定邮箱'],
    registrations: ['我的赛事', '站内报名与官网报名登记；站内登记不等于官方报名'],
    teams: ['我的团队', '创建团队、邀请成员（站内/邮箱）、申请指导教师'],
    favorites: ['我的收藏', '你收藏的赛事'],
    awards: ['我的获奖', '区分“学生自填”与“管理员核验/录入”'],
    notifications: ['消息通知', '报名、审核、邀请、指导等事件通知与邮件设置'],
    roles: ['角色申请', '同一账号可经审核拥有多个角色'],
    teacher: ['教师指导中心', '处理指导申请、发布指导意见/进度/材料（仅可查看已接受指导的团队）'],
    review: ['报名审核', '按权限与学院范围审核报名、退回修改、标记完成与导出'],
    'award-review': ['获奖核验', '核验学生自填获奖，或直接录入获奖记录'],
    'event-config': ['赛事报名配置', '配置站内/官网报名方式、动态表单字段、团队人数与报名时间'],
    'role-review': ['角色申请审核', '审批教师、学院管理员、赛事中心等角色申请'],
    users: ['用户管理', '停用/启用账号、解锁、核验学籍资料'],
    audit: ['审计日志', '关键操作留痕：操作人、角色、目标、原状态、新状态、意见']
  };

  const hasPerm = p => S.me && S.me.permissions.includes(p);
  const hasRole = (...r) => S.me && r.some(x => S.me.roles.includes(x));

  function firstPath() {
    for (const g of MENUS) for (const it of g.items) if (hasPerm(it.perm)) return it.path;
    return 'profile';
  }
  function renderSidebar() {
    $('#sideUser').innerHTML = `<b>${esc(S.me.name)}</b><div class="tiny" style="color:#b9c9ea;word-break:break-all">${esc(S.me.email)}</div>
      <div class="roles">${S.me.roleNames.map(n => `<span>${esc(n)}</span>`).join('')}</div>`;
    const cur = (location.hash.replace(/^#\/?/, '').split('/')[0]) || firstPath();
    let html = '';
    for (const g of MENUS) {
      const items = g.items.filter(it => hasPerm(it.perm));
      if (!items.length) continue;
      html += `<div class="group">${esc(g.group)}</div>`;
      for (const it of items) {
        const badge = it.path === 'notifications' && S.unread ? `<span class="dot">${S.unread}</span>` : '';
        html += `<a href="#/${it.path}" class="${it.path === cur ? 'on' : ''}">${esc(it.label)}${badge}</a>`;
      }
    }
    $('#sideMenu').innerHTML = html;
  }

  function stateLoading(text = '加载中…') { return `<div class="state loading"><span class="spinner"></span>${esc(text)}</div>`; }
  function stateError(err, retryId = '') { return `<div class="state error">加载失败：${esc(err.message || err)}${retryId ? `<div style="margin-top:10px"><button class="btn small" id="${retryId}">重试</button></div>` : ''}</div>`; }
  function stateEmpty(text) { return `<div class="state empty">${esc(text)}</div>`; }
  function badge(label) { return `<span class="st ${statusClass(label)}">${esc(label)}</span>`; }
  function regBadge(status) { return badge(REG_STATUS[status] || status); }
  function readFile(input) { return input.files && input.files[0]; }
  async function uploadRaw(url, file) {
    const buf = await file.arrayBuffer();
    return api(url, { method: 'POST', raw: buf });
  }
  function formToObj(form) { const o = {}; new FormData(form).forEach((v, k) => { if (typeof v === 'string') o[k] = v; }); return o; }
  function options(values, current, placeholder = '请选择') {
    return `<option value="">${esc(placeholder)}</option>` + values.map(v => {
      const [val, label] = Array.isArray(v) ? v : [v, v];
      return `<option value="${esc(val)}" ${String(current ?? '') === String(val) ? 'selected' : ''}>${esc(label)}</option>`;
    }).join('');
  }
  async function ensureEvents(force = false) {
    if (!S.events || force) S.events = await api('/api/events');
    return S.events;
  }

  /* ======================= 个人资料 ======================= */
  async function renderProfile(view) {
    const me = await api('/api/me');
    S.me = me.user; S.rolesDetail = me.rolesDetail || []; S.unread = me.unread;
    const p = me.user.profile || {};
    view.innerHTML = `
      <section class="panel">
        <div class="row between"><h3>基本资料</h3>${badge(p.verify_status || '待核验')}</div>
        <p class="small muted" style="margin-top:6px">核验状态说明：学号、学院、专业在未接入学校学籍系统前仅作登记并标注“待核验”；修改学号/学院/专业会重置为待核验。赛事中心负责人或超级管理员可进行学籍资料核验。</p>
        <form id="profileForm" class="form-grid" style="margin-top:12px">
          <label class="field"><span>姓名 <b>*</b></span><input name="name" required maxlength="30" value="${esc(me.user.name)}"></label>
          <label class="field"><span>绑定邮箱</span><input value="${esc(me.user.email)}" disabled></label>
          <label class="field"><span>学号</span><input name="student_no" value="${esc(p.student_no || '')}" maxlength="30"></label>
          <label class="field"><span>学院</span><input name="college" value="${esc(p.college || '')}" maxlength="60" placeholder="如：低空技术与电子信息学院"></label>
          <label class="field"><span>专业</span><input name="major" value="${esc(p.major || '')}" maxlength="60"></label>
          <label class="field"><span>班级</span><input name="class_name" value="${esc(p.class_name || '')}" maxlength="40"></label>
          <label class="field"><span>年级</span><input name="grade" value="${esc(p.grade || '')}" maxlength="20" placeholder="如：2026级"></label>
          <label class="field"><span>联系电话</span><input name="phone" value="${esc(p.phone || '')}" maxlength="20"></label>
          <label class="field"><span>职称/职务（教师或管理人员填写）</span><input name="title" value="${esc(p.title || '')}" maxlength="40"></label>
          <label class="field span2"><span>个人简介</span><textarea name="bio" maxlength="300">${esc(p.bio || '')}</textarea></label>
          <div class="span2 row"><button class="btn primary" type="submit">保存资料</button><span id="profileMsg" class="small"></span></div>
        </form>
      </section>
      <section class="panel">
        <h3>账号安全</h3>
        <div class="form-grid" style="margin-top:12px">
          <form id="pwdForm" class="panel" style="box-shadow:none">
            <h4>修改密码</h4>
            <div class="stack" style="margin-top:8px">
              <label class="field"><span>当前密码</span><input name="oldPassword" type="password" required autocomplete="current-password"></label>
              <label class="field"><span>新密码（8-64 位，含字母与数字）</span><input name="newPassword" type="password" required minlength="8" autocomplete="new-password"></label>
              <button class="btn primary small" type="submit">修改密码</button>
              <span id="pwdMsg" class="small"></span>
            </div>
          </form>
          <div class="panel" style="box-shadow:none">
            <h4>修改绑定邮箱</h4>
            <p class="small muted" style="margin-top:6px">需先向新邮箱发送验证码，验证通过后生效；修改后使用新邮箱登录。</p>
            <div class="stack" style="margin-top:8px">
              <label class="field"><span>新邮箱</span><input id="newEmail" type="email" placeholder="new@example.com"></label>
              <div class="field"><span>新邮箱验证码</span><div class="code-row"><input id="emailCode" maxlength="6" inputmode="numeric"><button class="btn small" type="button" id="sendEmailCode">发送验证码</button></div></div>
              <button class="btn primary small" type="button" id="changeEmailBtn">确认修改邮箱</button>
              <span id="emailMsg" class="small"></span>
            </div>
          </div>
        </div>
      </section>
      <section class="panel">
        <h3>我的角色</h3>
        <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>角色</th><th>状态</th><th>数据范围/学院绑定</th><th>申请说明</th><th>审核意见</th><th>申请/生效时间</th></tr></thead><tbody>
          ${S.rolesDetail.map(r => `<tr><td>${esc(r.name)}</td><td>${badge({ approved: '已生效', pending: '待审核', rejected: '未通过' }[r.status] || r.status)}</td><td>${esc(r.scope_college || '—')}</td><td>${esc(r.apply_note || '—')}</td><td>${esc(r.review_note || '—')}</td><td class="small muted">${esc(fmtTime(r.reviewed_at || r.created_at))}</td></tr>`).join('')}
        </tbody></table></div>
        ${hasPerm('role.apply') ? '<p class="small" style="margin-top:10px"><a class="link" href="#/roles">前往角色申请 →</a></p>' : ''}
      </section>`;
    $('#profileForm').onsubmit = async ev => {
      ev.preventDefault();
      const msg = $('#profileMsg'); msg.textContent = '保存中…';
      try { await api('/api/me/profile', { method: 'PATCH', body: formToObj(ev.target) }); toast('资料已保存', 'ok'); renderProfile(view); }
      catch (err) { msg.innerHTML = `<span style="color:var(--err)">${esc(err.message)}</span>`; }
    };
    $('#pwdForm').onsubmit = async ev => {
      ev.preventDefault(); const msg = $('#pwdMsg');
      try { await api('/api/auth/change-password', { method: 'POST', body: formToObj(ev.target) }); ev.target.reset(); msg.innerHTML = '<span style="color:var(--ok)">密码已修改，其他设备会话已失效</span>'; }
      catch (err) { msg.innerHTML = `<span style="color:var(--err)">${esc(err.message)}</span>`; }
    };
    $('#sendEmailCode').onclick = async () => {
      const email = $('#newEmail').value.trim(); const msg = $('#emailMsg');
      if (!email) return msg.innerHTML = '<span style="color:var(--err)">请先填写新邮箱</span>';
      try { await api('/api/auth/send-code', { method: 'POST', body: { email, purpose: 'change_email' } }); msg.innerHTML = '<span style="color:var(--ok)">验证码已发送至新邮箱，5 分钟内有效</span>'; }
      catch (err) { msg.innerHTML = `<span style="color:var(--err)">${esc(err.message)}</span>`; }
    };
    $('#changeEmailBtn').onclick = async () => {
      const msg = $('#emailMsg');
      try { const r = await api('/api/auth/change-email', { method: 'POST', body: { newEmail: $('#newEmail').value.trim(), code: $('#emailCode').value.trim() } }); toast('绑定邮箱已修改为 ' + r.email, 'ok'); renderProfile(view); }
      catch (err) { msg.innerHTML = `<span style="color:var(--err)">${esc(err.message)}</span>`; }
    };
  }

  /* ======================= 我的赛事 ======================= */
  function fieldInputHtml(f, val) {
    const v = val === undefined || val === null ? '' : val;
    if (f.type === 'textarea') return `<textarea name="f_${esc(f.key)}" data-key="${esc(f.key)}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>`;
    if (f.type === 'select') return `<select name="f_${esc(f.key)}" data-key="${esc(f.key)}" ${f.required ? 'required' : ''}><option value="">请选择</option>${(f.options || []).map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    if (f.type === 'checkbox') return `<label class="check"><input type="checkbox" name="f_${esc(f.key)}" data-key="${esc(f.key)}" data-type="checkbox" ${v ? 'checked' : ''}>${esc(f.label)}${f.required ? ' *' : ''}</label>`;
    const t = ['number', 'date', 'email', 'phone', 'text'].includes(f.type) ? (f.type === 'phone' ? 'tel' : f.type) : 'text';
    return `<input type="${t}" name="f_${esc(f.key)}" data-key="${esc(f.key)}" value="${esc(v)}" ${f.required ? 'required' : ''} placeholder="${esc(f.placeholder || '')}">`;
  }
  function dynamicFieldsHtml(fields, values = {}, editable = true) {
    if (!fields || !fields.length) return '<p class="small muted">该赛事无需填写额外动态字段。</p>';
    if (!editable) return `<dl class="kv">${fields.map(f => `<dt>${esc(f.label)}</dt><dd>${esc(values[f.key] === true ? '是' : (values[f.key] || '—'))}</dd>`).join('')}</dl>`;
    return `<div class="form-grid">${fields.map(f => f.type === 'checkbox'
      ? `<div class="span2">${fieldInputHtml(f, values[f.key])}</div>`
      : `<label class="field ${f.type === 'textarea' ? 'span2' : ''}"><span>${esc(f.label)}${f.required ? ' <b>*</b>' : ''}</span>${fieldInputHtml(f, values[f.key])}</label>`).join('')}</div>`;
  }
  function collectDynamic(root) {
    const out = {};
    $$('[data-key]', root).forEach(el => { out[el.dataset.key] = el.dataset.type === 'checkbox' ? el.checked : el.value; });
    return out;
  }

  async function openRegistrationModal(id) {
    let d;
    try { d = await api('/api/registrations/' + id); } catch (err) { return toast(err.message, 'err'); }
    const r = d.registration, s = d.settings;
    const note = r.review_note ? `<div class="msg warn"><b>审核意见：</b>${esc(r.review_note)}</div>` : '';
    const extNote = r.mode === 'external' ? `<div class="msg warn"><b>站内登记不等于官方报名：</b>请本人前往官方渠道完成报名；这里的“已完成”仅代表你本人确认已在官网完成，未经赛事中心审核。</div>` : '';
    modal({
      title: `报名 #${r.id} · ${d.event.title}`, size: 'wide',
      html: `<div class="tags">${regBadge(r.status)}<span class="tag">${esc(r.mode === 'internal' ? '站内报名' : '官网报名登记')}</span>${d.team ? `<span class="tag teal">团队：${esc(d.team.name)}</span>` : '<span class="tag gray">个人报名</span>'}${r.submitted_at ? `<span class="tag gray">提交于 ${esc(fmtTime(r.submitted_at))}</span>` : ''}</div>
        ${note}${extNote}
        <div class="detail-section"><h4>报名信息</h4>${s.instructions ? `<p class="small muted" style="white-space:pre-wrap">${esc(s.instructions)}</p>` : ''}
          <form id="regForm">${dynamicFieldsHtml(s.fields, r.form_data || {}, Boolean(d.can.edit))}</form>
          ${r.mode === 'internal' && s.team_allowed ? `<p class="small muted">团队赛报名成员以“我的团队”当前成员为准，提交时自动生成成员快照（${esc(s.min_team_size)}-${esc(s.max_team_size)} 人）。</p>` : ''}
        </div>
        <div class="detail-section"><h4>报名成员（${d.members.length}）</h4>${d.members.length ? `<div class="table-wrap"><table><thead><tr><th>姓名</th><th>学号</th><th>邮箱</th><th>手机</th><th>角色</th></tr></thead><tbody>${d.members.map(m => `<tr><td>${esc(m.name)}</td><td>${esc(m.student_no || '待补充')}</td><td>${esc(m.email || '—')}</td><td>${esc(m.phone || '—')}</td><td>${esc(m.role === 'captain' ? '队长' : m.role === 'applicant' ? '申请人' : '成员')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">提交报名后生成成员快照。</p>'}</div>
        <div class="detail-section"><h4>附件（${d.attachments.length}/10）</h4>
          ${d.attachments.length ? `<ul class="small">${d.attachments.map(a => `<li><a class="link" href="/api/attachments/${a.id}" target="_blank" rel="noopener">${esc(a.name)}</a> <span class="muted">(${Math.round(a.size / 1024)}KB)</span> ${d.can.edit ? `<button class="btn small danger" data-delatt="${a.id}">删除</button>` : ''}</li>`).join('')}</ul>` : '<p class="small muted">暂无附件</p>'}
          ${d.can.edit ? `<div class="row"><input type="file" id="attFile"><button class="btn small" type="button" id="attUpload">上传附件</button><span class="tiny muted">支持 pdf/图片/Office/zip 等，单个 ≤10MB</span></div>` : ''}
        </div>
        <div class="detail-section"><h4>审核与操作记录</h4>${d.history.length ? d.history.map(h => `<div class="record"><div class="record-head"><span>${esc(h.actor_name || '系统')} · ${esc(h.action)}</span><span>${esc(fmtTime(h.created_at))}</span></div><div class="small">${h.old_state && h.new_state ? `${esc(REG_STATUS[h.old_state] || h.old_state || '—')} → ${esc(REG_STATUS[h.new_state] || h.new_state || '—')}` : ''} ${h.detail ? '· ' + esc(h.detail) : ''}</div></div>`).join('') : '<p class="small muted">暂无记录</p>'}</div>`,
      foot: `${d.can.edit ? '<button class="btn" id="saveReg">保存草稿</button>' : ''}
        ${d.can.submit ? '<button class="btn primary" id="submitReg">提交审核</button>' : ''}
        ${d.can.confirm_external ? `<a class="btn teal" href="${esc(r.external_url || d.settings.external_url)}" target="_blank" rel="noopener noreferrer">前往官网报名 ↗</a><button class="btn primary" id="confirmExt">我已在官网完成报名（本人确认）</button>` : ''}
        ${d.can.cancel ? '<button class="btn danger" id="cancelReg">取消报名</button>' : ''}
        <button class="btn" data-close>关闭</button>`,
      onMount(el) {
        const reload = () => { openRegistrationModal(id); renderRegistrations($('#view')); };
        const save = async (silent = false) => {
          const fd = collectDynamic($('#regForm', el));
          await api('/api/registrations/' + id, { method: 'PATCH', body: { form_data: fd } });
          if (!silent) toast('已保存', 'ok');
        };
        const bSave = $('#saveReg', el); if (bSave) bSave.onclick = async () => { try { await save(); reload(); } catch (err) { toast(err.message, 'err'); } };
        const bSubmit = $('#submitReg', el);
        if (bSubmit) bSubmit.onclick = async () => {
          try {
            const form = $('#regForm', el);
            if (!$('[data-key]', form) || form.checkValidity()) { /* 先保存再提交 */ }
            if ($('[data-key]', form)) await save(true);
            await api('/api/registrations/' + id + '/submit', { method: 'POST', body: {} });
            toast('报名已提交，等待审核', 'ok'); reload();
          } catch (err) { toast(err.message, 'err'); }
        };
        const bExt = $('#confirmExt', el);
        if (bExt) bExt.onclick = async () => {
          if (!await confirmDialog('确认已在官网完成报名？', '此操作仅表示你本人在站内确认已在官方渠道完成报名，赛事中心不会代为核实，也不代表审核通过。')) return openRegistrationModal(id);
          try { await api('/api/registrations/' + id + '/confirm-external', { method: 'POST', body: {} }); toast('已记录本人确认', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); }
        };
        const bCancel = $('#cancelReg', el);
        if (bCancel) bCancel.onclick = async () => {
          if (!await confirmDialog('取消报名', '取消后该记录不可恢复，确定取消吗？', '确定取消')) return openRegistrationModal(id);
          try { await api('/api/registrations/' + id + '/cancel', { method: 'POST', body: {} }); toast('已取消报名', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); }
        };
        const bUp = $('#attUpload', el);
        if (bUp) bUp.onclick = async () => {
          const f = readFile($('#attFile', el)); if (!f) return toast('请选择文件', 'err');
          try { await uploadRaw('/api/registrations/' + id + '/attachments?name=' + encodeURIComponent(f.name), f); toast('附件已上传', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); }
        };
        $$('[data-delatt]', el).forEach(b => b.onclick = async () => {
          if (!await confirmDialog('删除附件', '确定删除该附件吗？', '删除')) return openRegistrationModal(id);
          try { await api('/api/attachments/' + b.dataset.delatt, { method: 'DELETE', body: {} }); toast('已删除', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); }
        });
      }
    });
  }

  function openNewRegistrationModal() {
    ensureEvents().then(events => {
      const candidates = events.filter(e => (e.signup_mode === 'internal' || e.signup_mode === 'both') || ((e.signup_mode === 'external' || e.signup_mode === 'both') && e.external_url));
      modal({
        title: '新建报名', size: 'narrow',
        html: candidates.length ? `<div class="stack">
            <label class="field"><span>选择赛事</span><select id="nrEvent">${options(candidates.map(e => [e.id, e.title + '（' + e.status + '）']), '', '请选择赛事')}</select></label>
            <div id="nrModes" class="stack"></div>
            <div id="nrMsg"></div>
          </div>` : stateEmpty('暂无支持报名的赛事'),
        foot: `<button class="btn" data-close>取消</button><button class="btn primary" id="nrSubmit" ${candidates.length ? '' : 'disabled'}>创建报名草稿</button>`,
        onMount(el) {
          const sel = $('#nrEvent', el), modes = $('#nrModes', el);
          const paint = () => {
            const e = candidates.find(x => String(x.id) === sel.value);
            if (!e) { modes.innerHTML = ''; return; }
            const canI = e.signup_mode === 'internal' || e.signup_mode === 'both';
            const canE = (e.signup_mode === 'external' || e.signup_mode === 'both') && e.external_url;
            let opts = '';
            if (canI) opts += `<label class="check"><input type="radio" name="nrmode" value="internal" checked> 站内报名${e.team_allowed ? '（团队赛：需先建队并由队长提交）' : ''}</label>`;
            if (canE) opts += `<label class="check"><input type="radio" name="nrmode" value="external" ${canI ? '' : 'checked'}> 官网报名登记（站内仅登记意向，不等于官方报名）</label>`;
            modes.innerHTML = `<div class="field"><span>报名方式</span>${opts}</div>${e.signup_end ? `<p class="small muted">报名截止：${esc(e.signup_end)}</p>` : ''}`;
          };
          sel.onchange = paint; paint();
          $('#nrSubmit', el).onclick = async () => {
            const modeEl = $('input[name=nrmode]:checked', el);
            if (!sel.value || !modeEl) return $('#nrMsg', el).innerHTML = '<div class="msg err">请选择赛事与报名方式</div>';
            try {
              const d = await api('/api/registrations', { method: 'POST', body: { event_id: Number(sel.value), mode: modeEl.value } });
              toast('报名草稿已创建', 'ok'); closeModal(); await renderRegistrations($('#view')); openRegistrationModal(d.registration.id);
            } catch (err) { $('#nrMsg', el).innerHTML = `<div class="msg err">${esc(err.message)}</div>`; }
          };
        }
      });
    }).catch(err => toast(err.message, 'err'));
  }

  async function renderRegistrations(view) {
    if (view.dataset.loaded === '1') { /* 可重复渲染 */ }
    $('#topActions').innerHTML = '<button class="btn primary small" id="newRegBtn">＋ 新建报名</button>';
    $('#newRegBtn').onclick = openNewRegistrationModal;
    const rows = await api('/api/me/registrations');
    if (!rows.length) { view.innerHTML = stateEmpty('你还没有报名记录。点击右上角“新建报名”开始，或到门户赛事大厅查看赛事。'); return; }
    view.innerHTML = `<div class="table-wrap"><table><thead><tr><th>编号</th><th>赛事</th><th>方式</th><th>状态</th><th>团队</th><th>提交时间</th><th>审核意见</th><th>操作</th></tr></thead><tbody>
      ${rows.map(r => `<tr><td>#${r.id}</td><td><b>${esc(r.event_title)}</b><div class="tiny muted">截止 ${esc(fmtDate(r.signup_end))}</div></td><td>${esc(courseLabel(r.mode))}</td><td>${regBadge(r.status)}</td><td>${esc(r.team_name || '—')}</td><td class="small muted">${esc(fmtTime(r.submitted_at))}</td><td class="small">${esc(r.review_note || '—')}</td><td><button class="btn small ghost" data-openreg="${r.id}">查看 / 编辑</button></td></tr>`).join('')}
    </tbody></table></div>`;
    $$('[data-openreg]', view).forEach(b => b.onclick = () => openRegistrationModal(b.dataset.openreg));
  }

  /* ======================= 我的团队 ======================= */
  function openGuidanceModal(gid, afterChange) {
    api('/api/guidance/' + gid).then(d => {
      const g = d.guidance;
      const recHtml = d.records.length ? d.records.map(rec => `<div class="record ${esc(rec.type)}">
        <div class="record-head"><span>${esc(rec.author_name)} · ${esc({ comment: '指导意见', progress: '备赛进度', material: '指导材料', meeting: '会议记录' }[rec.type] || rec.type)}</span><span>${esc(fmtTime(rec.created_at))}</span></div>
        <b class="small">${esc(rec.title || '')}</b>${rec.content ? `<div class="small" style="white-space:pre-wrap;margin-top:2px">${esc(rec.content)}</div>` : ''}
        ${rec.type === 'progress' && rec.progress !== null ? `<div class="progress-bar"><i style="width:${Number(rec.progress)}%"></i></div><div class="tiny muted">当前进度 ${Number(rec.progress)}%</div>` : ''}
        ${rec.stored_name ? `<div class="small"><a class="link" href="/api/guidance-files/${rec.id}" target="_blank" rel="noopener">${esc(rec.original_name || '指导材料')} ↓</a></div>` : ''}
      </div>`).join('') : '<p class="small muted">暂无指导记录</p>';
      modal({
        title: `指导 · ${d.guidance.team_name} · ${d.event.title}`, size: 'wide',
        html: `<div class="tags">${badge({ pending: '待教师处理', accepted: '指导中', rejected: '教师已婉拒', revoked: '已终止' }[g.status] || g.status)}<span class="tag">教师：${esc(d.teacher.name)}</span><span class="tag gray">申请人：${esc(d.requester.name)}</span></div>
          ${g.message ? `<div class="detail-section"><h4>申请说明</h4><p class="small" style="white-space:pre-wrap">${esc(g.message)}</p></div>` : ''}
          ${g.response_note ? `<div class="msg info"><b>教师回复：</b>${esc(g.response_note)}</div>` : ''}
          ${g.status === 'accepted' ? `<div class="detail-section"><h4>团队成员（仅已接受指导的教师可见）</h4><div class="table-wrap"><table><thead><tr><th>姓名</th><th>学号</th><th>学院/专业</th><th>角色</th></tr></thead><tbody>${d.members.map(m => `<tr><td>${esc(m.name)}</td><td>${esc(m.student_no || '待补充')}</td><td>${esc([m.college, m.major].filter(Boolean).join(' / ') || '待补充')}</td><td>${esc(m.role === 'captain' ? '队长' : '成员')}</td></tr>`).join('')}</tbody></table></div></div>` : ''}
          <div class="detail-section"><h4>指导记录</h4>${recHtml}</div>
          ${d.permissions.can_respond ? `<div class="detail-section"><h4>处理指导申请</h4><label class="field"><span>回复说明（可选）</span><textarea id="gReply" maxlength="500"></textarea></label><div class="row" style="margin-top:8px"><button class="btn primary small" id="gAccept">接受指导</button><button class="btn danger small" id="gReject">暂时无法指导</button></div></div>` : ''}
          ${d.permissions.can_write ? `<div class="detail-section"><h4>发布指导记录</h4><div class="form-grid">
              <label class="field"><span>类型</span><select id="grType"><option value="comment">指导意见</option><option value="progress">备赛进度</option><option value="material">指导材料（需上传文件）</option><option value="meeting">会议记录</option></select></label>
              <label class="field"><span>标题</span><input id="grTitle" maxlength="80" placeholder="可选"></label>
              <label class="field" id="grProgressWrap" style="display:none"><span>进度（0-100）</span><input id="grProgress" type="number" min="0" max="100" value="50"></label>
              <label class="field span2"><span>内容</span><textarea id="grContent" maxlength="4000" placeholder="填写指导意见、进度说明或会议记录"></textarea></label>
              <div class="span2 row" id="grFileWrap" style="display:none"><input type="file" id="grFile"><span class="tiny muted">材料将作为附件发送给团队成员</span></div>
              <div class="span2"><button class="btn primary small" id="grSubmit">发布</button></div>
            </div></div>` : ''}`,
        foot: `${d.permissions.can_revoke ? '<button class="btn danger" id="gRevoke">终止指导关系</button>' : ''}<button class="btn" data-close>关闭</button>`,
        onMount(el) {
          const refresh = () => { openGuidanceModal(gid, afterChange); if (afterChange) afterChange(); };
          const bA = $('#gAccept', el), bR = $('#gReject', el);
          const respond = async action => { try { await api('/api/guidance/' + gid + '/respond', { method: 'POST', body: { action, note: $('#gReply', el).value } }); toast(action === 'accept' ? '已接受指导申请' : '已婉拒', 'ok'); refresh(); } catch (err) { toast(err.message, 'err'); } };
          if (bA) bA.onclick = () => respond('accept');
          if (bR) bR.onclick = () => respond('reject');
          const bRev = $('#gRevoke', el);
          if (bRev) bRev.onclick = async () => { if (!await confirmDialog('终止指导关系', '终止后教师将无法继续查看团队信息与提交指导记录。', '终止')) return openGuidanceModal(gid, afterChange); try { await api('/api/guidance/' + gid + '/revoke', { method: 'POST', body: {} }); toast('已终止指导关系', 'ok'); refresh(); } catch (err) { toast(err.message, 'err'); } };
          const tSel = $('#grType', el);
          if (tSel) {
            const paint = () => { $('#grProgressWrap', el).style.display = tSel.value === 'progress' ? '' : 'none'; $('#grFileWrap', el).style.display = tSel.value === 'material' ? '' : 'none'; };
            tSel.onchange = paint; paint();
          }
          const bGr = $('#grSubmit', el);
          if (bGr) bGr.onclick = async () => {
            try {
              const type = tSel.value;
              if (type === 'material') {
                const f = readFile($('#grFile', el)); if (!f) return toast('请选择指导材料文件', 'err');
                const q = new URLSearchParams({ name: f.name, type, title: $('#grTitle', el).value, content: $('#grContent', el).value });
                await uploadRaw('/api/guidance/' + gid + '/records/upload?' + q.toString(), f);
              } else {
                await api('/api/guidance/' + gid + '/records', { method: 'POST', body: { type, title: $('#grTitle', el).value, content: $('#grContent', el).value, progress: type === 'progress' ? Number($('#grProgress', el).value) : undefined } });
              }
              toast('已发布', 'ok'); refresh();
            } catch (err) { toast(err.message, 'err'); }
          };
        }
      });
    }).catch(err => toast(err.message, 'err'));
  }

  function openTeamModal(teamId) {
    api('/api/teams/' + teamId).then(d => {
      const t = d.team;
      const captain = d.my_role === 'captain';
      const canManage = d.is_member && captain && t.status === 'active';
      modal({
        title: `团队 · ${t.name}`, size: 'wide',
        html: `<div class="tags">${badge(t.status === 'active' ? '进行中' : t.status === 'disbanded' ? '已解散' : '已锁定')}<span class="tag">${esc(d.event.title)}</span><span class="tag teal">${esc(captain ? '你是队长' : d.is_member ? '我是成员' : '教师/管理视角')}</span><span class="tag gray">人数 ${d.members.length}/${d.settings.max_team_size}</span>${d.registration ? `<span class="tag">${esc(courseLabel(d.registration.mode))}：${esc(REG_STATUS[d.registration.status])}</span>` : ''}</div>
          ${d.registration && d.registration.review_note ? `<div class="msg warn">审核意见：${esc(d.registration.review_note)}</div>` : ''}
          <div class="detail-section"><h4>团队成员</h4><div class="table-wrap"><table><thead><tr><th>姓名</th><th>学号</th><th>学院 / 专业</th><th>角色</th><th>加入时间</th>${d.is_member ? '<th>操作</th>' : ''}</tr></thead><tbody>
            ${d.members.map(m => `<tr><td>${esc(m.name)}<div class="tiny muted">${esc(m.email)}</div></td><td>${esc(m.student_no || '待补充')} ${m.verify_status === '已核验' ? '<span class="st st-green">已核验</span>' : '<span class="st st-orange">待核验</span>'}</td><td>${esc([m.college, m.major, m.class_name].filter(Boolean).join(' / ') || '待补充')}</td><td>${m.role === 'captain' ? '队长' : '成员'}</td><td class="small muted">${esc(fmtTime(m.joined_at))}</td>
              ${d.is_member ? `<td>${d.my_role === 'captain' && m.user_id !== S.me.id ? `<button class="btn small" data-transfer="${m.user_id}">设为队长</button> <button class="btn small danger" data-remove="${m.user_id}">移除</button>` : ''}</td>` : ''}</tr>`).join('')}
          </tbody></table></div></div>
          ${captain ? `<div class="detail-section"><h4>邀请成员</h4><div class="form-grid">
              <label class="field"><span>成员邮箱（已注册将收到站内通知，未注册将收到邀请邮件）</span><input id="invEmail" type="email" placeholder="member@example.com"></label>
              <label class="field"><span>留言（可选）</span><input id="invMsg" maxlength="200"></label>
              <div class="span2"><button class="btn primary small" id="invSend">发送邀请</button></div>
            </div>
            ${d.invitations.length ? `<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>受邀邮箱</th><th>状态</th><th>留言</th><th>发出时间</th><th>操作</th></tr></thead><tbody>${d.invitations.map(i => `<tr><td>${esc(i.invitee_email)}</td><td>${badge({ pending: '待处理', accepted: '已接受', rejected: '已拒绝', withdrawn: '已撤回', expired: '已过期' }[i.status] || i.status)}</td><td class="small">${esc(i.message || '—')}</td><td class="small muted">${esc(fmtTime(i.created_at))}</td><td>${i.status === 'pending' ? `<button class="btn small" data-withdraw="${i.id}">撤回</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted" style="margin-top:8px">暂无邀请记录</p>'}</div>` : ''}
          <div class="detail-section"><h4>指导教师</h4>
            ${d.settings.allow_teacher ? '' : '<p class="small muted">该赛事未开放指导教师功能。</p>'}
            ${d.guidance.length ? d.guidance.map(g => `<div class="record"><div class="record-head"><span>${esc(g.teacher_name)}（${esc(g.teacher_email)}）</span><span>${esc(fmtTime(g.created_at))}</span></div><div class="small">${badge({ pending: '待教师处理', accepted: '指导中', rejected: '教师已婉拒', revoked: '已终止' }[g.status] || g.status)} ${g.message ? '· 申请说明：' + esc(g.message) : ''}</div><div style="margin-top:6px"><button class="btn small ghost" data-guidance="${g.id}">查看指导记录</button></div></div>`).join('') : '<p class="small muted">尚未申请指导教师</p>'}
            ${captain && d.settings.allow_teacher && t.status === 'active' ? `<div class="form-grid" style="margin-top:10px">
              <label class="field"><span>指导教师注册邮箱（需已通过“指导教师”角色审核）</span><input id="gdEmail" type="email" placeholder="teacher@example.com"></label>
              <label class="field"><span>申请说明</span><input id="gdMsg" maxlength="500" placeholder="简要说明项目与需要的指导方向"></label>
              <div class="span2"><button class="btn primary small" id="gdSend">发起指导申请</button></div>
            </div>` : ''}
          </div>
          <div class="detail-section"><h4>团队操作记录</h4>${(d.logs || []).length ? d.logs.map(l => `<div class="small" style="padding:4px 0;border-bottom:1px dashed var(--line)"><span class="muted">${esc(fmtTime(l.created_at))}</span> · ${esc(l.actor_name || '系统')} · ${esc(l.detail || l.action)}</div>`).join('') : '<p class="small muted">暂无记录</p>'}</div>`,
        foot: `${d.is_member && captain && t.status === 'active' ? '<button class="btn danger" id="teamDisband">解散团队</button><button class="btn primary" id="teamSignup">去团队报名</button>' : ''}${d.is_member && !captain ? '<button class="btn danger" id="teamLeave">退出团队</button>' : ''}<button class="btn" data-close>关闭</button>`,
        onMount(el) {
          const reload = () => { openTeamModal(teamId); renderTeams($('#view')); };
          const bInv = $('#invSend', el);
          if (bInv) bInv.onclick = async () => { try { await api('/api/teams/' + teamId + '/invite', { method: 'POST', body: { email: $('#invEmail', el).value.trim(), message: $('#invMsg', el).value } }); toast('邀请已发送', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); } };
          $$('[data-withdraw]', el).forEach(b => b.onclick = async () => { try { await api('/api/invitations/' + b.dataset.withdraw + '/withdraw', { method: 'POST', body: {} }); toast('已撤回邀请', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); } });
          $$('[data-remove]', el).forEach(b => b.onclick = async () => { if (!await confirmDialog('移除成员', '确定将该成员移出团队吗？', '移除')) return openTeamModal(teamId); try { await api('/api/teams/' + teamId + '/members/' + b.dataset.remove + '/remove', { method: 'POST', body: {} }); toast('已移除', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); } });
          $$('[data-transfer]', el).forEach(b => b.onclick = async () => { if (!await confirmDialog('转让队长', '转让后你将变为普通成员，确定继续吗？', '转让')) return openTeamModal(teamId); try { await api('/api/teams/' + teamId + '/transfer', { method: 'POST', body: { user_id: Number(b.dataset.transfer) } }); toast('队长已转让', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); } });
          $$('[data-guidance]', el).forEach(b => b.onclick = () => openGuidanceModal(b.dataset.guidance, () => openTeamModal(teamId)));
          const bGd = $('#gdSend', el);
          if (bGd) bGd.onclick = async () => { try { await api('/api/teams/' + teamId + '/guidance', { method: 'POST', body: { teacher_email: $('#gdEmail', el).value.trim(), message: $('#gdMsg', el).value } }); toast('指导申请已发送', 'ok'); reload(); } catch (err) { toast(err.message, 'err'); } };
          const bDis = $('#teamDisband', el);
          if (bDis) bDis.onclick = async () => { if (!await confirmDialog('解散团队', '解散后将清除所有成员且不可恢复，确定解散吗？', '解散')) return openTeamModal(teamId); try { await api('/api/teams/' + teamId + '/disband', { method: 'POST', body: {} }); toast('团队已解散', 'ok'); closeModal(); renderTeams($('#view')); } catch (err) { toast(err.message, 'err'); } };
          const bLeave = $('#teamLeave', el);
          if (bLeave) bLeave.onclick = async () => { if (!await confirmDialog('退出团队', '确定退出该团队吗？', '退出')) return openTeamModal(teamId); try { await api('/api/teams/' + teamId + '/leave', { method: 'POST', body: {} }); toast('已退出团队', 'ok'); closeModal(); renderTeams($('#view')); } catch (err) { toast(err.message, 'err'); } };
          const bSign = $('#teamSignup', el);
          if (bSign) bSign.onclick = () => { closeModal(); location.hash = '#/registrations'; };
        }
      });
    }).catch(err => toast(err.message, 'err'));
  }

  async function renderTeams(view) {
    const [teams, invs] = await Promise.all([api('/api/me/teams'), api('/api/me/invitations')]);
    const events = await ensureEvents();
    const teamEvents = events.filter(e => e.team_allowed && e.internal_open);
    let html = '';
    if (invs.length) html += `<section class="panel"><h3>待处理的团队邀请</h3><div class="stack" style="margin-top:10px">${invs.map(i => `<div class="record"><div class="record-head"><span>「${esc(i.team_name)}」· ${esc(i.event_title)} · 邀请人 ${esc(i.inviter_name)}</span><span>${esc(fmtTime(i.created_at))}</span></div><div class="small">${esc(i.message || '无留言')}</div><div class="row" style="margin-top:8px"><button class="btn primary small" data-inv-accept="${i.id}">接受邀请</button><button class="btn small" data-inv-reject="${i.id}">拒绝</button></div></div>`).join('')}</div></section>`;
    html += `<section class="panel"><div class="row between"><h3>我的团队</h3>${teamEvents.length ? '<button class="btn primary small" id="newTeamBtn">＋ 创建团队</button>' : '<span class="small muted">暂无支持站内组队的赛事</span>'}</div>`;
    html += teams.length ? `<div class="cards" style="margin-top:12px">${teams.map(t => `<article class="event-card"><div class="tags">${badge(t.status === 'active' ? '进行中' : t.status === 'disbanded' ? '已解散' : '已锁定')}<span class="tag">${esc(t.event_title)}</span><span class="tag teal">${t.my_role === 'captain' ? '队长' : '成员'}</span></div><h3>${esc(t.name)}</h3><div class="meta">成员 ${t.member_count} 人 · 报名状态：${esc(t.registration_status ? (REG_STATUS[t.registration_status] || t.registration_status) : '未报名')}</div><div class="foot"><button class="btn primary small" data-team="${t.id}">进入团队</button></div></article>`).join('')}</div>` : stateEmpty('你还没有加入任何团队。团队赛需要先创建团队并邀请成员。');
    html += '</section>';
    view.innerHTML = html;
    $$('[data-team]', view).forEach(b => b.onclick = () => openTeamModal(b.dataset.team));
    $$('[data-inv-accept]', view).forEach(b => b.onclick = async () => { try { await api('/api/invitations/' + b.dataset.invAccept + '/accept', { method: 'POST', body: {} }); toast('已加入团队', 'ok'); renderTeams(view); } catch (err) { toast(err.message, 'err'); } });
    $$('[data-inv-reject]', view).forEach(b => b.onclick = async () => { try { await api('/api/invitations/' + b.dataset.invReject + '/reject', { method: 'POST', body: {} }); toast('已拒绝邀请', 'ok'); renderTeams(view); } catch (err) { toast(err.message, 'err'); } });
    const nb = $('#newTeamBtn', view);
    if (nb) nb.onclick = () => modal({
      title: '创建团队', size: 'narrow',
      html: `<div class="stack"><label class="field"><span>选择团队赛赛事</span><select id="ntEvent">${options(teamEvents.map(e => [e.id, e.title]), '', '请选择赛事')}</select></label><label class="field"><span>团队名称（同一赛事不可重名）</span><input id="ntName" maxlength="40" placeholder="如：低空先锋队"></label><div id="ntMsg"></div></div>`,
      foot: '<button class="btn" data-close>取消</button><button class="btn primary" id="ntSubmit">创建</button>',
      onMount(el) { $('#ntSubmit', el).onclick = async () => { try { const d = await api('/api/teams', { method: 'POST', body: { event_id: Number($('#ntEvent', el).value), name: $('#ntName', el).value.trim() } }); toast('团队已创建', 'ok'); closeModal(); renderTeams(view); openTeamModal(d.team.id); } catch (err) { $('#ntMsg', el).innerHTML = `<div class="msg err">${esc(err.message)}</div>`; } }; }
    });
  }

  /* ======================= 收藏 / 获奖 / 通知 / 角色 ======================= */
  async function renderFavorites(view) {
    const rows = await api('/api/me/favorites');
    view.innerHTML = rows.length ? `<div class="cards">${rows.map(f => `<article class="event-card"><div class="tags"><span class="tag">${esc(f.category)}</span></div><h3>${esc(f.title)}</h3><div class="meta">报名截止：${esc(fmtDate(f.signup_end))} · 地点：${esc(f.place || '待定')}</div><div class="foot"><a class="btn primary small" href="/?id=${f.event_id}" target="_blank" rel="noopener">查看赛事</a><button class="btn small danger" data-unfav="${f.event_id}">取消收藏</button></div></article>`).join('')}</div>` : stateEmpty('暂无收藏。到门户赛事大厅点击“☆ 收藏”即可添加。');
    $$('[data-unfav]', view).forEach(b => b.onclick = async () => { try { await api('/api/events/' + b.dataset.unfav + '/favorite', { method: 'DELETE', body: {} }); toast('已取消收藏', 'ok'); renderFavorites(view); } catch (err) { toast(err.message, 'err'); } });
  }

  async function renderAwards(view) {
    const [rows, events] = await Promise.all([api('/api/me/awards'), ensureEvents()]);
    view.innerHTML = `<section class="panel"><h3>申报我的获奖</h3><p class="small muted" style="margin-top:4px">学生自填的获奖状态为“自填 · 待核验”，需管理员核验后才算“已核验”；管理员录入的记录直接显示“管理员录入 · 已核验”。</p>
      <form id="awardForm" class="form-grid" style="margin-top:10px">
        <label class="field span2"><span>获奖赛事 / 项目名称 <b>*</b></span><input name="title" required maxlength="120"></label>
        <label class="field"><span>关联赛事（可选）</span><select name="event_id">${options(events.map(e => [e.id, e.title]), '', '不关联')}</select></label>
        <label class="field"><span>获奖级别</span><input name="award_level" maxlength="40" placeholder="国家级 / 省级 / 校级"></label>
        <label class="field"><span>奖项名称</span><input name="award_name" maxlength="80" placeholder="如：一等奖"></label>
        <label class="field"><span>备注</span><input name="remark" maxlength="300"></label>
        <div class="span2"><button class="btn primary small" type="submit">提交自填获奖</button></div>
      </form></section>
      <section class="panel"><h3>我的获奖记录</h3>
      ${rows.length ? `<div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>获奖赛事/项目</th><th>级别/奖项</th><th>来源</th><th>状态</th><th>证明材料</th><th>申报时间</th><th>操作</th></tr></thead><tbody>
        ${rows.map(a => `<tr><td><b>${esc(a.title)}</b>${a.event_title ? `<div class="tiny muted">${esc(a.event_title)}</div>` : ''}</td><td>${esc([a.award_level, a.award_name].filter(Boolean).join(' · ') || '—')}</td><td><span class="tag ${a.source === 'admin' ? 'teal' : 'gray'}">${esc(a.source_label)}</span></td><td>${badge(a.status_label)}</td>
          <td>${a.has_certificate ? `<a class="link small" href="/api/me/awards/${a.id}/certificate" target="_blank" rel="noopener">${esc(a.certificate_name || '查看')}</a>` : '<span class="small muted">未上传</span>'}</td><td class="small muted">${esc(fmtTime(a.created_at))}</td>
          <td><div class="actions">${a.source === 'self' ? `<label class="btn small">上传证明<input type="file" data-cert="${a.id}" hidden></label>` : ''}${a.source === 'self' && a.status !== 'verified' ? `<button class="btn small danger" data-delaward="${a.id}">删除</button>` : ''}</div></td></tr>`).join('')}
      </tbody></table></div>` : stateEmpty('暂无获奖记录')}</section>`;
    $('#awardForm').onsubmit = async ev => { ev.preventDefault(); const o = formToObj(ev.target); o.event_id = o.event_id ? Number(o.event_id) : null; try { await api('/api/me/awards', { method: 'POST', body: o }); toast('已提交，等待核验', 'ok'); renderAwards(view); } catch (err) { toast(err.message, 'err'); } };
    $$('[data-cert]', view).forEach(inp => inp.onchange = async () => { const f = readFile(inp); if (!f) return; try { await uploadRaw('/api/me/awards/' + inp.dataset.cert + '/certificate?name=' + encodeURIComponent(f.name), f); toast('证明材料已上传', 'ok'); renderAwards(view); } catch (err) { toast(err.message, 'err'); } });
    $$('[data-delaward]', view).forEach(b => b.onclick = async () => { if (!await confirmDialog('删除获奖记录', '确定删除这条自填获奖记录吗？', '删除')) return; try { await api('/api/me/awards/' + b.dataset.delaward, { method: 'DELETE', body: {} }); toast('已删除', 'ok'); renderAwards(view); } catch (err) { toast(err.message, 'err'); } });
  }

  async function renderNotifications(view) {
    const d = await api('/api/me/notifications');
    const st = d.settings;
    const s = d.rows; S.unread = s.filter(n => !n.read_at).length; renderSidebar();
    const typeLabel = { welcome: '欢迎', abnormal_login: '安全提醒', password_changed: '安全提醒', email_changed: '安全提醒', registration_submitted: '报名', registration_result: '审核结果', registration_status: '报名', team_invitation: '团队邀请', team_event: '团队', guidance_request: '指导', guidance_result: '指导', guidance_record: '指导', award_result: '获奖', role_result: '角色', deadline_reminder: '截止提醒', event_changed: '时间变更' };
    view.innerHTML = `<section class="panel"><div class="row between"><h3>消息通知（未读 ${S.unread}）</h3><button class="btn small" id="readAll">全部标为已读</button></div>
      ${s.length ? `<div class="stack" style="margin-top:10px">${s.map(n => `<div class="record" style="${n.read_at ? 'opacity:.72' : ''}"><div class="record-head"><span><span class="tag ${n.type === 'abnormal_login' || n.type.includes('password') ? 'gray' : ''}">${esc(typeLabel[n.type] || n.type)}</span> ${esc(n.title)}</span><span>${esc(fmtTime(n.created_at))}${n.email_status === 'failed' ? ' · 邮件发送失败' : n.email_status === 'sent' ? ' · 已发邮件' : ''}</span></div><div class="small" style="white-space:pre-wrap">${esc(n.content)}</div><div class="row" style="margin-top:6px">${n.link ? `<a class="link small" href="${esc(n.link)}">查看详情 →</a>` : ''}${!n.read_at ? `<button class="btn small" data-read="${n.id}">标为已读</button>` : ''}</div>${n.email_error ? `<div class="tiny" style="color:var(--err)">邮件失败原因：${esc(n.email_error)}</div>` : ''}</div>`).join('')}</div>` : stateEmpty('暂无消息通知')}
    </section>
    <section class="panel"><h3>通知与邮件设置</h3><form id="nsForm" class="form-grid" style="margin-top:10px">
      ${[['email_enabled', '允许发送重要通知邮件'], ['deadline_reminder', '报名截止提醒 / 赛事时间变更'], ['review_result', '报名审核/报名提交结果'], ['invitation', '团队邀请'], ['guidance', '指导教师与指导记录'], ['system_alert', '账号安全提醒（异常登录、密码修改等）']].map(([k, l]) => `<label class="check span2"><input type="checkbox" name="${k}" ${st[k] ? 'checked' : ''}>${esc(l)}</label>`).join('')}
      <div class="span2"><button class="btn primary small" type="submit">保存通知设置</button></div></form></section>`;
    $('#readAll').onclick = async () => { try { await api('/api/me/notifications/read-all', { method: 'POST', body: {} }); toast('已全部标为已读', 'ok'); renderNotifications(view); } catch (err) { toast(err.message, 'err'); } };
    $$('[data-read]', view).forEach(b => b.onclick = async () => { try { await api('/api/me/notifications/' + b.dataset.read + '/read', { method: 'POST', body: {} }); renderNotifications(view); } catch (err) { toast(err.message, 'err'); } });
    $('#nsForm').onsubmit = async ev => {
      ev.preventDefault(); const body = {}; for (const k of ['email_enabled', 'deadline_reminder', 'review_result', 'invitation', 'guidance', 'system_alert']) body[k] = ev.target[k].checked;
      try { await api('/api/me/notification-settings', { method: 'PUT', body }); toast('通知设置已保存', 'ok'); renderNotifications(view); } catch (err) { toast(err.message, 'err'); }
    };
  }

  async function renderRoles(view) {
    const d = await api('/api/me/roles');
    const owned = d.roles.filter(r => r.status === 'approved' || r.status === 'pending').map(r => r.code);
    const applyable = d.applyable.filter(c => !owned.includes(c));
    view.innerHTML = `<section class="panel"><h3>已拥有 / 审核中角色</h3><div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>角色</th><th>状态</th><th>绑定学院</th><th>申请说明</th><th>审核意见</th><th>时间</th></tr></thead><tbody>
      ${d.roles.map(r => `<tr><td>${esc(r.name)}</td><td>${badge({ approved: '已生效', pending: '待审核', rejected: '未通过' }[r.status] || r.status)}</td><td>${esc(r.scope_college || '—')}</td><td>${esc(r.apply_note || '—')}</td><td>${esc(r.review_note || '—')}</td><td class="small muted">${esc(fmtTime(r.reviewed_at || r.created_at))}</td></tr>`).join('')}
    </tbody></table></div></section>
    <section class="panel"><h3>申请新角色</h3><p class="small muted" style="margin-top:4px">角色需经审核后生效，同一账号可同时拥有多个角色。学院赛事管理员审核时会绑定所属学院（默认取你个人资料中的学院），数据范围仅限绑定学院。</p>
      ${applyable.length ? `<form id="roleForm" class="stack" style="margin-top:10px">
        <label class="field"><span>申请角色</span><select name="role_code">${options(applyable.map(c => [c, roleLabel(c) + ' — ' + (d.catalog.find(x => x.code === c) || {}).description]), '', '请选择角色')}</select></label>
        <label class="field"><span>申请说明 <b>*</b></span><textarea name="note" required maxlength="300" placeholder="说明申请理由与相关身份/经历"></textarea></label>
        <div><button class="btn primary" type="submit">提交角色申请</button></div></form>` : '<p class="small muted" style="margin-top:10px">当前没有可申请的角色（已拥有或审核中）。</p>'}
    </section>`;
    const f = $('#roleForm'); if (f) f.onsubmit = async ev => { ev.preventDefault(); try { await api('/api/me/roles/apply', { method: 'POST', body: formToObj(ev.target) }); toast('角色申请已提交，等待审核', 'ok'); renderRoles(view); } catch (err) { toast(err.message, 'err'); } };
  }

  /* ======================= 教师指导中心 ======================= */
  async function renderTeacher(view) {
    const d = await api('/api/teacher/guidance');
    view.innerHTML = d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>团队 / 赛事</th><th>申请人</th><th>申请说明</th><th>状态</th><th>指导记录</th><th>申请时间</th><th>操作</th></tr></thead><tbody>
      ${d.rows.map(g => `<tr><td><b>${esc(g.team_name)}</b><div class="tiny muted">${esc(g.event_title)} · 报名截止 ${esc(fmtDate(g.signup_end))} · 成员 ${g.member_count} 人</div></td><td>${esc(g.requester_name)}</td><td class="small">${esc(g.message || '—')}</td><td>${badge({ pending: '待处理', accepted: '指导中', rejected: '已婉拒', revoked: '已终止' }[g.status] || g.status)}</td><td>${g.record_count}</td><td class="small muted">${esc(fmtTime(g.created_at))}</td><td><button class="btn small ghost" data-gd="${g.id}">处理 / 查看</button></td></tr>`).join('')}
    </tbody></table></div>` : stateEmpty('暂无指导申请。团队队长在“我的团队”中邀请你后将显示在这里。');
    $$('[data-gd]', view).forEach(b => b.onclick = () => openGuidanceModal(b.dataset.gd, () => renderTeacher(view)));
  }

  /* ======================= 报名审核 ======================= */
  function openReviewModal(id, afterChange) {
    api('/api/review/registrations/' + id).then(d => {
      const r = d.registration, ev = d.event;
      const fieldLabels = Object.fromEntries((d.settings.fields || []).map(f => [f.key, f.label]));
      const formKv = Object.entries(r.form_data || {}).map(([k, v]) => `<dt>${esc(fieldLabels[k] || k)}</dt><dd>${esc(v === true ? '是' : v === false ? '否' : (v || '—'))}</dd>`).join('');
      let actions = '';
      if (d.can.review && r.status === 'pending_review') actions = `<div class="detail-section"><h4>审核操作</h4><label class="field"><span>审核意见（退回时必填）</span><textarea id="rvNote" maxlength="500"></textarea></label><div class="row" style="margin-top:8px"><button class="btn primary" id="rvApprove">审核通过</button><button class="btn danger" id="rvReturn">退回修改</button></div></div>`;
      else if (d.can.review && r.status === 'approved') actions = `<div class="detail-section"><h4>审核操作</h4><label class="field"><span>备注（可选）</span><input id="rvNote" maxlength="500"></label><div class="row" style="margin-top:8px"><button class="btn teal" id="rvComplete">标记已完成</button></div></div>`;
      modal({
        title: `报名审核 #${r.id} · ${ev.title}`, size: 'wide',
        html: `<div class="tags">${regBadge(r.status)}<span class="tag">${esc(courseLabel(r.mode))}</span>${d.team ? `<span class="tag teal">团队：${esc(d.team.name)}</span>` : ''}<span class="tag gray">提交时间 ${esc(fmtTime(r.submitted_at))}</span></div>
          ${r.review_note ? `<div class="msg warn">审核意见：${esc(r.review_note)}</div>` : ''}
          <div class="detail-section"><h4>报名表单内容</h4>${formKv ? `<dl class="kv">${formKv}</dl>` : '<p class="small muted">无动态字段内容</p>'}</div>
          <div class="detail-section"><h4>报名成员（${d.members.length}）</h4><div class="table-wrap"><table><thead><tr><th>姓名</th><th>学号</th><th>邮箱</th><th>手机</th><th>角色</th></tr></thead><tbody>
            ${d.members.map(m => `<tr><td>${esc(m.name)}</td><td>${esc(m.student_no || '—')}</td><td>${esc(m.email || '—')}</td><td>${esc(m.phone || '—')}</td><td>${esc(m.role === 'captain' ? '队长' : m.role === 'applicant' ? '申请人' : '成员')}</td></tr>`).join('')}</tbody></table></div></div>
          <div class="detail-section"><h4>附件（${d.attachments.length}）</h4>${d.attachments.length ? `<ul class="small">${d.attachments.map(a => `<li><a class="link" href="/api/attachments/${a.id}" target="_blank" rel="noopener">${esc(a.name)}</a> <span class="muted">(${Math.round(a.size / 1024)}KB)</span></li>`).join('')}</ul>` : '<p class="small muted">无附件</p>'}</div>
          <div class="detail-section"><h4>审核记录</h4>${d.history.map(h => `<div class="record"><div class="record-head"><span>${esc(h.actor_name || '系统')} · ${esc(h.action)}</span><span>${esc(fmtTime(h.created_at))}</span></div><div class="small">${h.old_state || h.new_state ? `${esc(REG_STATUS[h.old_state] || h.old_state || '—')} → ${esc(REG_STATUS[h.new_state] || h.new_state || '—')}` : ''} ${h.detail ? '· ' + esc(h.detail) : ''}</div></div>`).join('')}</div>
          ${actions}`,
        foot: '<button class="btn" data-close>关闭</button>',
        onMount(el) {
          const act = async action => {
            const note = $('#rvNote', el).value;
            if (action === 'return' && !note.trim()) return toast('退回时必须填写退回意见', 'err');
            const ok = await confirmDialog({ approve: '审核通过', return: '退回修改', complete: '标记完成' }[action], '确认执行该操作？操作将记入审核记录并通知报名人。');
            if (!ok) return openReviewModal(id, afterChange);
            try { await api('/api/review/registrations/' + id, { method: 'POST', body: { action, note } }); toast('操作成功', 'ok'); openReviewModal(id, afterChange); if (afterChange) afterChange(); } catch (err) { toast(err.message, 'err'); }
          };
          const a = $('#rvApprove', el); if (a) a.onclick = () => act('approve');
          const b = $('#rvReturn', el); if (b) b.onclick = () => act('return');
          const c = $('#rvComplete', el); if (c) c.onclick = () => act('complete');
        }
      });
    }).catch(err => toast(err.message, 'err'));
  }

  async function renderReview(view) {
    const events = await ensureEvents();
    view.innerHTML = `<div id="ovBox" class="panel">${stateLoading('加载统计…')}</div>
      <form id="rvFilters" class="filters">
        <input name="q" placeholder="搜索姓名/邮箱/学号/团队/赛事">
        <select name="status"><option value="">全部状态</option>${Object.entries(REG_STATUS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select>
        <select name="event_id"><option value="">全部赛事</option>${events.map(e => `<option value="${e.id}">${esc(e.title)}</option>`).join('')}</select>
        <button class="btn primary" type="submit">筛选</button><button class="btn" type="reset">重置</button>
        <button class="btn teal" type="button" id="exportBtn">导出当前筛选 CSV</button>
      </form>
      <div id="rvScope" class="small muted"></div>
      <div id="rvList">${stateLoading('加载报名列表…')}</div>`;
    let lastParams = {};
    const load = async () => {
      const list = $('#rvList');
      try {
        const d = await api('/api/review/registrations?' + new URLSearchParams(lastParams).toString());
        $('#rvScope').textContent = d.scope && d.scope.all === false ? `数据范围：仅绑定学院（${(d.scope.colleges || []).join('、') || '未绑定学院，暂无数据'}）· 共 ${d.total} 条` : `数据范围：全部学院 · 共 ${d.total} 条`;
        list.innerHTML = d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>编号</th><th>赛事</th><th>申请人 / 学院</th><th>方式</th><th>状态</th><th>团队/人数</th><th>提交时间</th><th>审核人</th><th>操作</th></tr></thead><tbody>
          ${d.rows.map(r => `<tr><td>#${r.id}</td><td><b>${esc(r.event_title)}</b><div class="tiny muted">截止 ${esc(fmtDate(r.signup_end))}</div></td><td>${esc(r.applicant_name)}<div class="tiny muted">${esc(r.college || '学院未填')} · ${esc(r.major || '专业未填')} · ${esc(r.student_no || '学号未填')}</div></td><td>${esc(r.mode_label)}</td><td>${regBadge(r.status)}</td><td>${esc(r.team_name || '个人')} <span class="tiny muted">${r.member_count}人</span></td><td class="small muted">${esc(fmtTime(r.submitted_at))}</td><td class="small">${esc(r.reviewer_name || '—')}</td><td><button class="btn small ghost" data-rv="${r.id}">审核</button></td></tr>`).join('')}
        </tbody></table></div>` : stateEmpty('没有符合条件的报名记录');
        $$('[data-rv]', list).forEach(b => b.onclick = () => openReviewModal(b.dataset.rv, () => { load(); loadOverview(); }));
      } catch (err) { list.innerHTML = stateError(err); }
    };
    const loadOverview = async () => {
      try {
        const o = await api('/api/review/overview');
        const r = o.registrations;
        $('#ovBox').innerHTML = `<div class="row between"><h3>工作台概览</h3><span class="small muted">数据范围：${esc(Array.isArray(o.scope) ? '未绑定学院' : (o.scope || '—'))}</span></div>
          <div class="stat-row" style="margin-top:10px">
            <div class="metric"><b>${r.pending_review}</b><span>待审核</span></div><div class="metric"><b>${r.approved}</b><span>审核通过</span></div>
            <div class="metric"><b>${r.returned}</b><span>审核退回</span></div><div class="metric"><b>${r.completed}</b><span>已完成</span></div>
            <div class="metric"><b>${o.awards_pending}</b><span>待核验获奖</span></div><div class="metric"><b>${o.teams}</b><span>活跃团队</span></div>
          </div>`;
      } catch (err) { $('#ovBox').innerHTML = stateError(err); }
    };
    $('#rvFilters').onsubmit = ev => { ev.preventDefault(); lastParams = Object.fromEntries(new URLSearchParams(new FormData(ev.target)).entries()); load(); };
    $('#rvFilters').onreset = () => setTimeout(() => { lastParams = {}; load(); }, 0);
    $('#exportBtn').onclick = async () => { try { await downloadFile('/api/review/registrations/export?' + new URLSearchParams(lastParams).toString(), '报名数据导出.csv'); toast('导出完成', 'ok'); } catch (err) { toast(err.message, 'err'); } };
    await Promise.all([load(), loadOverview()]);
  }

  /* ======================= 获奖核验 ======================= */
  function openAwardReviewModal(a, afterChange) {
    modal({
      title: `获奖核验 · ${a.title}`, size: 'narrow',
      html: `<p class="small muted">${esc(a.student_name)}（${esc(a.student_email)}）· ${esc(a.college || '学院未填')} · ${esc([a.award_level, a.award_name].filter(Boolean).join(' · ') || '—')}</p>
        <div class="tags">${badge(a.status_label)}<span class="tag">${esc(a.source_label)}</span></div>
        <label class="field" style="margin-top:12px"><span>核验意见（不通过时必填）</span><textarea id="awNote" maxlength="300"></textarea></label>`,
      foot: '<button class="btn danger" id="awReject">核验不通过</button><button class="btn primary" id="awVerify">核验通过</button><button class="btn" data-close>关闭</button>',
      onMount(el) {
        const act = async action => {
          const note = $('#awNote', el).value;
          if (action === 'reject' && !note.trim()) return toast('不通过时请填写原因', 'err');
          try { await api('/api/review/awards/' + a.id, { method: 'POST', body: { action, note } }); toast('操作成功', 'ok'); closeModal(); if (afterChange) afterChange(); } catch (err) { toast(err.message, 'err'); }
        };
        $('#awVerify', el).onclick = () => act('verify');
        $('#awReject', el).onclick = () => act('reject');
      }
    });
  }
  async function renderAwardReview(view) {
    const events = await ensureEvents();
    view.innerHTML = `<form id="awFilters" class="filters">
        <input name="q" placeholder="搜索学生/项目名称/学号">
        <select name="status"><option value="self_reported">待核验（自填）</option><option value="verified">已核验</option><option value="rejected">核验未通过</option><option value="">全部</option></select>
        <button class="btn primary" type="submit">筛选</button>
      </form>
      <div id="awList">${stateLoading('加载获奖记录…')}</div>
      <section class="panel"><h3>管理员直接录入获奖（视为已核验）</h3>
        <form id="awCreate" class="form-grid" style="margin-top:10px">
          <label class="field"><span>学生注册邮箱 <b>*</b></span><input name="user_email" type="email" required></label>
          <label class="field"><span>获奖赛事/项目名称 <b>*</b></span><input name="title" required maxlength="120"></label>
          <label class="field"><span>关联赛事（可选）</span><select name="event_id">${options(events.map(e => [e.id, e.title]), '', '不关联')}</select></label>
          <label class="field"><span>级别</span><input name="award_level" maxlength="40"></label>
          <label class="field"><span>奖项</span><input name="award_name" maxlength="80"></label>
          <div class="span2"><button class="btn primary small" type="submit">录入获奖</button></div>
        </form></section>`;
    const load = async () => {
      const params = Object.fromEntries(new URLSearchParams(new FormData($('#awFilters'))).entries());
      const list = $('#awList'); list.innerHTML = stateLoading('加载中…');
      try {
        const d = await api('/api/review/awards?' + new URLSearchParams(params).toString());
        list.innerHTML = d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>学生</th><th>获奖赛事/项目</th><th>级别/奖项</th><th>来源</th><th>状态</th><th>证明材料</th><th>操作</th></tr></thead><tbody>
          ${d.rows.map(a => `<tr><td>${esc(a.student_name)}<div class="tiny muted">${esc(a.college || '学院未填')} · ${esc(a.student_no || '学号未填')}</div></td><td><b>${esc(a.title)}</b>${a.event_title ? `<div class="tiny muted">${esc(a.event_title)}</div>` : ''}</td><td>${esc([a.award_level, a.award_name].filter(Boolean).join(' · ') || '—')}</td><td><span class="tag ${a.source === 'admin' ? 'teal' : 'gray'}">${esc(a.source_label)}</span></td><td>${badge(a.status_label)}${a.verifier_name ? `<div class="tiny muted">${esc(a.verifier_name)} · ${esc(fmtTime(a.verified_at))}</div>` : ''}</td>
            <td>${a.has_certificate ? `<button class="btn small" data-awcert="${a.id}" data-awname="${esc(a.certificate_name || '证明材料')}">下载</button>` : '<span class="small muted">无</span>'}</td>
            <td><button class="btn small ghost" data-aw="${a.id}">核验</button></td></tr>`).join('')}
        </tbody></table></div>` : stateEmpty('暂无记录');
        $$('[data-aw]', list).forEach(b => b.onclick = () => openAwardReviewModal(d.rows.find(x => String(x.id) === b.dataset.aw), load));
        $$('[data-awcert]', list).forEach(b => b.onclick = async () => { try { await downloadFile('/api/review/awards/' + b.dataset.awcert + '/certificate', b.dataset.awcert && '证明材料'); } catch (err) { toast(err.message, 'err'); } });
      } catch (err) { list.innerHTML = stateError(err); }
    };
    $('#awFilters').onsubmit = ev => { ev.preventDefault(); load(); };
    $('#awFilters').onchange = () => load();
    $('#awCreate').onsubmit = async ev => { ev.preventDefault(); const o = formToObj(ev.target); o.event_id = o.event_id ? Number(o.event_id) : null; try { await api('/api/review/awards/create', { method: 'POST', body: o }); toast('已录入并标记为已核验', 'ok'); ev.target.reset(); load(); } catch (err) { toast(err.message, 'err'); } };
    await load();
  }

  /* ======================= 赛事报名配置 ======================= */
  async function renderEventConfig(view) {
    const events = await api('/api/admin/events');
    view.innerHTML = `<section class="panel"><div class="row between"><h3>选择赛事</h3><button class="btn small" id="remindBtn">立即执行截止提醒</button></div>
      <label class="field" style="margin-top:10px"><span>赛事（含未发布与未核实，未核实赛事仅管理员可见）</span><select id="ecEvent">${options(events.map(e => [e.id, `${e.title}（${e.publication === 'published' ? '已发布' : '未发布'} · ${e.verification === 'verified' ? '已核验' : '待核实'} · ${e.status}）`]), '', '请选择赛事')}</select></label></section>
      <div id="ecBody"></div>`;
    $('#remindBtn').onclick = async () => { try { const r = await api('/api/admin/remind', { method: 'POST', body: { days: Number($('#ecDays') ? $('#ecDays').value : 3) } }); toast(`已扫描 ${r.events} 个临近截止赛事，发送 ${r.sent} 条提醒`, 'ok'); } catch (err) { toast(err.message, 'err'); } };
    $('#ecEvent').onchange = async () => {
      const id = $('#ecEvent').value; const body = $('#ecBody');
      if (!id) { body.innerHTML = ''; return; }
      body.innerHTML = stateLoading('加载赛事配置…');
      try {
        const d = await api('/api/admin/events/' + id + '/settings');
        const s = d.settings, e = d.event;
        const sections = d.sections || { current: '当前赛事', past: '往届回顾', publicity: '通知公告（公示类）' };
        const sourceTypes = d.source_types || ['官方赛事网站', '主办单位官方网站', '政府或教育主管部门网站', '学校官方通知', '学院提交', '工作人员人工录入', '其他可靠公开来源'];
        const verified = e.verification === 'verified';
        const pubLabels = { draft: '草稿', published: '已发布', offline: '已下架', archived: '已归档' };
        const fieldRow = (f = {}) => `<div class="field-row" data-frow>
          <label class="field"><span>字段标识（英文）</span><input data-f="key" value="${esc(f.key || '')}" placeholder="project_name"></label>
          <label class="field"><span>显示名称</span><input data-f="label" value="${esc(f.label || '')}" placeholder="项目名称"></label>
          <label class="field"><span>类型</span><select data-f="type">${options([['text', '单行文本'], ['textarea', '多行文本'], ['number', '数字'], ['date', '日期'], ['select', '下拉选择'], ['email', '邮箱'], ['phone', '电话'], ['checkbox', '勾选确认']], f.type || 'text')}</select></label>
          <label class="check"><input type="checkbox" data-f="required" ${f.required ? 'checked' : ''}>必填</label>
          <label class="field"><span>选项（下拉用逗号分隔）</span><input data-f="options" value="${esc((f.options || []).join('，'))}"></label>
          <label class="field"><span>提示文字</span><input data-f="placeholder" value="${esc(f.placeholder || '')}"></label>
          <button class="btn small danger" type="button" data-delrow>删除字段</button></div>`;
        body.innerHTML = `<section class="panel"><h3>赛事内容、官方来源与核验 · ${esc(e.title)}</h3>
          <p class="small muted" style="margin-top:4px">未核实赛事仅管理员可见；核验通过后才对公众展示，发布动作要求先核验通过。赛程日期仅填写官方通知明确公布的时间，未公布请留空，门户将显示“本届通知未发布”。</p>
          <div class="tags" style="margin-top:8px"><span class="tag ${verified ? 'teal' : 'gray'}">${verified ? '已核验' : '待核实'}</span><span class="tag gray">最后核对：${esc(e.verified_at || '待核实')}</span><span class="tag gray">发布状态：${esc(pubLabels[e.publication] || e.publication)}</span></div>
          <div class="form-grid" style="margin-top:10px">
            <label class="field"><span>展示板块</span><select id="ecSection">${options(Object.entries(sections), e.content_section || 'current')}</select></label>
            <label class="field"><span>官方来源名称</span><input id="ecSourceName" maxlength="100" value="${esc(e.source_name || '')}" placeholder="如：赛事官网 / 学校教务处"></label>
            <label class="field"><span>官方来源链接（http/https）</span><input id="ecSourceUrl" maxlength="500" value="${esc(e.source_url || '')}" placeholder="https://..."></label>
            <label class="field"><span>来源类型</span><select id="ecSourceType">${options(sourceTypes.map(x => [x, x]), e.source_type || sourceTypes[0])}</select></label>
          </div>
          <div class="row" style="margin-top:10px"><button class="btn primary small" type="button" id="ecSaveContent">保存内容与来源</button><span id="ecContentMsg" class="small"></span></div>
          <div class="row" style="margin-top:12px">
            <button class="btn small primary" type="button" id="ecVerify">${verified ? '重新核验并更新核对日期' : '核验通过'}</button>
            ${verified ? '<button class="btn small" type="button" id="ecUnverify">重置为待核实</button>' : ''}
            <span class="small muted">核验通过后记录今天为最后核对日期。</span>
          </div>
        </section>
        <section class="panel"><h3>报名方式与表单字段 · ${esc(e.title)}</h3>
          <form id="ecForm" class="stack" style="margin-top:12px">
            <div class="form-grid">
              <label class="field"><span>报名方式</span><select id="ecMode">${options([['internal', '仅站内报名'], ['external', '仅官网报名（站内仅登记意向）'], ['both', '站内报名 + 官网报名登记']], s.signup_mode)}</select></label>
              <label class="field"><span>官方报名链接（http/https）</span><input id="ecUrl" value="${esc(s.external_url || '')}" placeholder="https://..."></label>
              <label class="check"><input type="checkbox" id="ecTeam" ${s.team_allowed ? 'checked' : ''}>允许组队报名（团队赛）</label>
              <label class="check"><input type="checkbox" id="ecTeacher" ${s.allow_teacher ? 'checked' : ''}>开放指导教师功能</label>
              <label class="field"><span>最少人数</span><input id="ecMin" type="number" min="1" max="50" value="${s.min_team_size}"></label>
              <label class="field"><span>最多人数</span><input id="ecMax" type="number" min="1" max="50" value="${s.max_team_size}"></label>
            </div>
            <label class="field"><span>报名说明（展示在赛事详情与报名页）</span><textarea id="ecIns" maxlength="2000">${esc(s.instructions || '')}</textarea></label>
            <div><div class="row between"><b class="small">动态报名字段（提交时按此校验）</b><button class="btn small" type="button" id="ecAddField">＋ 添加字段</button></div><div id="ecFields" class="stack" style="margin-top:8px">${(s.fields || []).map(fieldRow).join('')}</div></div>
            <div class="row"><button class="btn primary" type="submit">保存报名设置</button><span id="ecMsg" class="small"></span></div>
          </form></section>
          <section class="panel"><h3>官方日期（报名与赛程）</h3><p class="small muted" style="margin-top:4px">只按官方通知填写；未公布请留空。修改报名时间后会向收藏该赛事、已有报名/团队的用户发送“赛事时间变更”通知（站内 + 邮件）。</p>
            <div class="form-grid" style="margin-top:10px">
              <label class="field"><span>报名开始日期</span><input id="ecStart" type="date" value="${esc(e.signup_start || '')}"></label>
              <label class="field"><span>报名截止日期</span><input id="ecEnd" type="date" value="${esc(e.signup_end || '')}"></label>
              <label class="field"><span>初赛日期</span><input id="ecPre" type="date" value="${esc(e.preliminary || '')}"></label>
              <label class="field"><span>复赛日期</span><input id="ecSemi" type="date" value="${esc(e.semifinal || '')}"></label>
              <label class="field"><span>决赛日期</span><input id="ecFinal" type="date" value="${esc(e.final || '')}"></label>
              <div class="span2"><button class="btn primary small" id="ecSaveTime">保存官方日期并通知</button></div>
            </div></section>
          <section class="panel"><h3>截止提醒设置</h3><p class="small muted" style="margin-top:4px">每天由计划任务执行一次即可（npm run remind）；也可在此手动触发。同一用户同一赛事每天只提醒一次。</p>
            <div class="row" style="margin-top:10px"><label class="field"><span>提前天数</span><input id="ecDays" type="number" min="1" max="30" value="3" style="width:100px"></label></div></section>`;
        const fieldsBox = $('#ecFields', body);
        const bindDel = () => $$('[data-delrow]', fieldsBox).forEach(b => b.onclick = () => b.closest('[data-frow]').remove());
        bindDel();
        $('#ecAddField', body).onclick = () => { fieldsBox.insertAdjacentHTML('beforeend', fieldRow({ type: 'text' })); bindDel(); };
        $('#ecSaveContent', body).onclick = async () => {
          const msg = $('#ecContentMsg', body);
          msg.textContent = '保存中…';
          const payload = { content_section: $('#ecSection', body).value, source_name: $('#ecSourceName', body).value.trim(), source_url: $('#ecSourceUrl', body).value.trim(), source_type: $('#ecSourceType', body).value };
          try {
            await api('/api/admin/events/' + id + '/content', { method: 'PUT', body: payload });
            toast('赛事内容与官方来源已保存', 'ok');
            await $('#ecEvent').onchange();
          } catch (err) { msg.innerHTML = `<span style="color:var(--err)">${esc(err.message)}</span>`; }
        };
        $('#ecVerify', body).onclick = async () => {
          if (!(await confirmDialog('确认核验通过', '确认该赛事官方来源与日期已核对，并将最后核对日期记录为今天？', '核验通过'))) return;
          try { await api('/api/admin/events/' + id + '/verify', { method: 'POST', body: { result: 'verified' } }); toast('已核验通过，赛事可在门户公开展示', 'ok'); await $('#ecEvent').onchange(); } catch (err) { toast(err.message, 'err'); }
        };
        const unverifyBtn = $('#ecUnverify', body);
        if (unverifyBtn) unverifyBtn.onclick = async () => {
          if (!(await confirmDialog('重置为待核实', '重置为待核实后，该赛事将不再对公众展示，确认继续？', '确认重置'))) return;
          try { await api('/api/admin/events/' + id + '/verify', { method: 'POST', body: { result: 'pending' } }); toast('已重置为待核实', 'ok'); await $('#ecEvent').onchange(); } catch (err) { toast(err.message, 'err'); }
        };
        $('#ecForm', body).onsubmit = async ev => {
          ev.preventDefault();
          const fields = $$('[data-frow]', fieldsBox).map(row => {
            const g = k => $(`[data-f="${k}"]`, row);
            const type = g('type').value;
            return { key: g('key').value.trim(), label: g('label').value.trim(), type, required: g('required').checked, options: type === 'select' ? g('options').value.split(/[,，\n]/).map(x => x.trim()).filter(Boolean) : [], placeholder: g('placeholder').value.trim() };
          }).filter(f => f.key || f.label);
          const payload = { signup_mode: $('#ecMode', body).value, external_url: $('#ecUrl', body).value.trim(), team_allowed: $('#ecTeam', body).checked, allow_teacher: $('#ecTeacher', body).checked, min_team_size: Number($('#ecMin', body).value), max_team_size: Number($('#ecMax', body).value), instructions: $('#ecIns', body).value, fields };
          try { await api('/api/admin/events/' + id + '/settings', { method: 'PUT', body: payload }); $('#ecMsg', body).innerHTML = '<span style="color:var(--ok)">已保存，已写入数据库与审计日志</span>'; toast('报名设置已保存', 'ok'); } catch (err) { $('#ecMsg', body).innerHTML = `<span style="color:var(--err)">${esc(err.message)}</span>`; }
        };
        $('#ecSaveTime', body).onclick = async () => {
          try {
            const r = await api('/api/admin/events/' + id + '/schedule', { method: 'POST', body: { signup_start: $('#ecStart', body).value, signup_end: $('#ecEnd', body).value, preliminary: $('#ecPre', body).value, semifinal: $('#ecSemi', body).value, final: $('#ecFinal', body).value } });
            toast(r.changed ? `官方日期已更新，已通知 ${r.notified} 位相关用户` : '日期未变化', 'ok');
          } catch (err) { toast(err.message, 'err'); }
        };
      } catch (err) { body.innerHTML = stateError(err); }
    };
  }

  /* ======================= 角色申请审核 ======================= */
  async function renderRoleReview(view) {
    view.innerHTML = `<div class="pill-tabs" id="rrTabs"><button data-st="pending" class="on">待审核</button><button data-st="approved">已通过</button><button data-st="rejected">已驳回</button></div><div id="rrList">${stateLoading('加载中…')}</div>`;
    const load = async st => {
      const list = $('#rrList');
      try {
        const d = await api('/api/admin/role-requests?status=' + st);
        list.innerHTML = d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>申请人</th><th>学院/专业</th><th>申请角色</th><th>申请说明</th><th>状态</th><th>时间</th><th>操作</th></tr></thead><tbody>
          ${d.rows.map(r => `<tr><td>${esc(r.user_name)}<div class="tiny muted">${esc(r.user_email)}</div></td><td class="small">${esc(r.college || '未填学院')}<div class="tiny muted">${esc(r.major || '')} ${esc(r.student_no || '')}</div></td><td><b>${esc(r.role_name)}</b>${r.scope_college ? `<div class="tiny muted">绑定学院：${esc(r.scope_college)}</div>` : ''}</td><td class="small">${esc(r.apply_note || '—')}</td><td>${badge({ pending: '待审核', approved: '已通过', rejected: '已驳回' }[r.status] || r.status)}${r.review_note ? `<div class="tiny muted">${esc(r.review_note)}</div>` : ''}</td><td class="small muted">${esc(fmtTime(r.created_at))}</td><td>${r.status === 'pending' ? `<button class="btn small ghost" data-rr="${r.id}" data-role="${esc(r.role_code)}" data-college="${esc(r.college || '')}">审核</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div>` : stateEmpty('暂无记录');
        $$('[data-rr]', list).forEach(b => b.onclick = () => openRoleReviewModal(d.rows.find(x => String(x.id) === b.dataset.rr), () => load(st)));
      } catch (err) { list.innerHTML = stateError(err); }
    };
    $$('#rrTabs button', view).forEach(b => b.onclick = () => { $$('#rrTabs button', view).forEach(x => x.classList.remove('on')); b.classList.add('on'); load(b.dataset.st); });
    await load('pending');
  }
  function openRoleReviewModal(r, after) {
    modal({
      title: `角色申请审核 · ${r.user_name}`, size: 'narrow',
      html: `<div class="tags"><span class="tag">${esc(r.role_name)}</span><span class="tag gray">${esc(r.user_email)}</span></div>
        <p class="small" style="margin-top:10px"><b>申请说明：</b>${esc(r.apply_note || '—')}</p>
        ${r.role_code === 'college_admin' ? `<label class="field"><span>绑定学院（决定该管理员可审核的学生范围）</span><input id="rrCollege" value="${esc(r.college || '')}" maxlength="60"></label>` : ''}
        <label class="field" style="margin-top:10px"><span>审核意见（驳回时必填）</span><textarea id="rrNote" maxlength="300"></textarea></label>`,
      foot: '<button class="btn danger" id="rrReject">驳回</button><button class="btn primary" id="rrApprove">批准</button><button class="btn" data-close>关闭</button>',
      onMount(el) {
        const act = async action => {
          const note = $('#rrNote', el).value; const body = { action, note };
          if (r.role_code === 'college_admin') body.college = $('#rrCollege', el).value.trim();
          if (action === 'reject' && !note.trim()) return toast('驳回时请填写原因', 'err');
          try { await api('/api/admin/role-requests/' + r.id, { method: 'POST', body }); toast('操作成功', 'ok'); closeModal(); after(); } catch (err) { toast(err.message, 'err'); }
        };
        $('#rrApprove', el).onclick = () => act('approve');
        $('#rrReject', el).onclick = () => act('reject');
      }
    });
  }

  /* ======================= 用户管理 ======================= */
  async function renderUsers(view) {
    view.innerHTML = `<form id="usFilters" class="filters">
        <input name="q" placeholder="搜索姓名/邮箱/学号">
        <select name="role"><option value="">全部角色</option>${['student', 'teacher', 'college_admin', 'center_staff', 'center_director', 'super_admin'].map(c => `<option value="${c}">${roleLabel(c)}</option>`).join('')}</select>
        <select name="status"><option value="">全部状态</option><option value="active">正常</option><option value="disabled">已停用</option></select>
        <button class="btn primary" type="submit">搜索</button>
      </form><div id="usList">${stateLoading('加载用户…')}</div>`;
    const load = async () => {
      const list = $('#usList'); list.innerHTML = stateLoading('加载中…');
      try {
        const q = new URLSearchParams(new FormData($('#usFilters'))).toString();
        const d = await api('/api/admin/users?' + q);
        list.innerHTML = d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>ID</th><th>姓名 / 邮箱</th><th>学院资料</th><th>角色</th><th>状态</th><th>最近登录</th><th>操作</th></tr></thead><tbody>
          ${d.rows.map(u => `<tr><td>#${u.id}</td><td><b>${esc(u.name)}</b><div class="tiny muted">${esc(u.email)}</div></td><td class="small">${esc(u.college || '未填')} · ${esc(u.major || '')} ${u.student_no ? '· ' + esc(u.student_no) : ''}<div class="tiny">${badge(u.verify_status || '待核验')}</div></td>
            <td>${u.roles.map(r => `<span class="tag" title="${esc(r.scope_college || '')}">${esc(r.name)}</span>`).join(' ')}</td>
            <td>${badge(u.status === 'active' ? '正常' : '停用')}${u.locked ? ' <span class="st st-red">已锁定</span>' : ''}</td>
            <td class="small muted">${esc(fmtTime(u.last_login_at))}<div class="tiny">${esc(u.last_login_ip || '')}</div></td>
            <td><div class="actions">
              <button class="btn small ${u.status === 'active' ? 'danger' : 'primary'}" data-ustatus="${u.id}" data-cur="${u.status}">${u.status === 'active' ? '停用' : '启用'}</button>
              ${u.locked ? `<button class="btn small" data-uunlock="${u.id}">解锁</button>` : ''}
              ${u.verify_status !== '已核验' && u.student_no && u.college ? `<button class="btn small ghost" data-uverify="${u.id}">核验学籍</button>` : ''}
            </div></td></tr>`).join('')}
        </tbody></table></div>` : stateEmpty('未找到用户');
        $$('[data-ustatus]', list).forEach(b => b.onclick = async () => {
          const next = b.dataset.cur === 'active' ? 'disabled' : 'active';
          if (!await confirmDialog(next === 'disabled' ? '停用账号' : '启用账号', next === 'disabled' ? '停用后该用户现有登录会立即失效且无法登录，确定停用吗？' : '确定恢复该账号吗？')) return load();
          try { await api('/api/admin/users/' + b.dataset.ustatus + '/status', { method: 'POST', body: { status: next } }); toast('操作成功', 'ok'); load(); } catch (err) { toast(err.message, 'err'); }
        });
        $$('[data-uunlock]', list).forEach(b => b.onclick = async () => { try { await api('/api/admin/users/' + b.dataset.uunlock + '/unlock', { method: 'POST', body: {} }); toast('已解锁', 'ok'); load(); } catch (err) { toast(err.message, 'err'); } });
        $$('[data-uverify]', list).forEach(b => b.onclick = async () => { try { await api('/api/admin/users/' + b.dataset.uverify + '/verify-profile', { method: 'POST', body: { note: '管理员核验' } }); toast('已标记为已核验', 'ok'); load(); } catch (err) { toast(err.message, 'err'); } });
      } catch (err) { list.innerHTML = stateError(err); }
    };
    $('#usFilters').onsubmit = ev => { ev.preventDefault(); load(); };
    await load();
  }

  /* ======================= 审计日志 ======================= */
  async function renderAudit(view) {
    view.innerHTML = `<form id="auFilters" class="filters">
        <input name="action" placeholder="动作关键字，如 registration_approve">
        <select name="target_type"><option value="">全部对象</option>${['competition_registration', 'user', 'user_role', 'team', 'teacher_guidance', 'award', 'event', 'email'].map(t => `<option value="${t}">${t}</option>`).join('')}</select>
        <input name="from" type="date" aria-label="开始日期"><input name="to" type="date" aria-label="结束日期">
        <button class="btn primary" type="submit">查询</button>
      </form><div id="auList">${stateLoading('加载审计日志…')}</div>`;
    const load = async () => {
      const list = $('#auList'); list.innerHTML = stateLoading('加载中…');
      try {
        const q = new URLSearchParams(new FormData($('#auFilters'))).toString();
        const d = await api('/api/admin/audit?limit=200&' + q);
        list.innerHTML = `<div class="small muted" style="margin-bottom:8px">共 ${d.total} 条，显示最近 ${d.rows.length} 条</div>` + (d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>时间</th><th>操作人 / 角色</th><th>动作</th><th>对象</th><th>状态变化</th><th>详情 / 意见</th><th>IP</th></tr></thead><tbody>
          ${d.rows.map(r => `<tr><td class="small muted">${esc(fmtTime(r.created_at))}</td><td class="small">${esc(r.actor_name || '系统')}<div class="tiny muted">${esc(r.actor_role || '')}</div></td><td class="mono">${esc(r.action)}</td><td class="small">${esc(r.target_type)} ${esc(r.target_id || '')}</td><td class="small">${r.old_state || r.new_state ? `${esc(r.old_state || '—')} → ${esc(r.new_state || '—')}` : '—'}</td><td class="small" style="max-width:280px;word-break:break-word">${esc(r.detail || '')}</td><td class="tiny muted">${esc(r.ip || '')}</td></tr>`).join('')}
        </tbody></table></div>` : stateEmpty('暂无审计记录'));
      } catch (err) { list.innerHTML = stateError(err); }
    };
    $('#auFilters').onsubmit = ev => { ev.preventDefault(); load(); };
    await load();
  }

  /* ======================= 路由 ======================= */
  const RENDERERS = { profile: renderProfile, registrations: renderRegistrations, teams: renderTeams, favorites: renderFavorites, awards: renderAwards, notifications: renderNotifications, roles: renderRoles, teacher: renderTeacher, review: renderReview, 'award-review': renderAwardReview, 'event-config': renderEventConfig, 'role-review': renderRoleReview, users: renderUsers, audit: renderAudit };
  const PERMS = { profile: 'profile.view', registrations: 'registration.apply', teams: 'team.manage', favorites: 'favorite.manage', awards: 'award.submit', notifications: 'notification.view', roles: 'role.apply', teacher: 'guidance.give', review: 'registration.review', 'award-review': 'award.verify', 'event-config': 'event.config', 'role-review': 'role.review', users: 'user.manage', audit: 'audit.view' };

  /* ===== V5.0：合并 KC5 注册的学院工作台 / 赛事中心总控 / 数据中心 / 组织架构 / 系统设置页面 ===== */
  if (window.KC5) {
    const k5 = window.KC5;
    for (const g of (k5.menus || [])) {
      const exists = MENUS.find(x => x.group === g.group);
      if (exists) exists.items.push(...g.items); else MENUS.push(g);
    }
    for (const [k, p] of Object.entries(k5.pages || {})) {
      if (typeof p.render !== 'function') continue;
      RENDERERS[k] = p.render;
      PERMS[k] = p.perm || 'profile.view';
      TITLES[k] = [p.title || '工作台', p.sub || ''];
    }
  }

  /* ===== V7.0：合并 KC7 注册的学校管理员页面（学校概览 / 品牌与首页配置 / 软件授权与模块 / AI 使用统计） ===== */
  if (window.KC7) {
    const k7 = window.KC7;
    for (const g of (k7.menus || [])) {
      const exists = MENUS.find(x => x.group === g.group);
      if (exists) exists.items.push(...g.items); else MENUS.push(g);
    }
    for (const [k, p] of Object.entries(k7.pages || {})) {
      if (typeof p.render !== 'function') continue;
      RENDERERS[k] = p.render;
      PERMS[k] = p.perm || 'profile.view';
      TITLES[k] = [p.title || '工作台', p.sub || ''];
    }
  }

  async function route() {
    const path = (location.hash.replace(/^#\/?/, '').split('/')[0]) || firstPath();
    const key = RENDERERS[path] ? path : firstPath();
    const view = $('#view');
    $('#topActions').innerHTML = '';
    const [title, sub] = TITLES[key] || ['工作台', ''];
    $('#pageTitle').textContent = title; $('#pageSub').textContent = sub;
    document.title = title + ' · 科创赛事中心';
    renderSidebar();
    if (!hasPerm(PERMS[key])) { view.innerHTML = stateError({ message: '当前账号没有访问该页面的权限' }); return; }
    view.innerHTML = stateLoading();
    try { await RENDERERS[key](view); }
    catch (err) {
      if (err.status === 401) { location.href = '/?auth=1'; return; }
      view.innerHTML = stateError(err, 'pageRetry');
      const b = $('#pageRetry'); if (b) b.onclick = route;
    }
  }

  async function boot() {
    let me;
    try { me = await api('/api/me'); } catch (err) { $('#view').innerHTML = stateError(err); return; }
    if (!me.user) { $('#view').innerHTML = `<div class="state empty"><h3>请先登录</h3><p class="muted" style="margin-top:8px">登录后进入个人/管理工作台。</p><a class="btn primary" href="/?auth=1">前往登录 / 注册</a></div>`; $('#pageTitle').textContent = '未登录'; $('#pageSub').textContent = ''; return; }
    S.me = me.user; S.rolesDetail = me.rolesDetail || []; S.unread = me.unread; setCsrf(me.csrfToken);
    if (S.me.roles.includes('platform_admin')) { location.href = '/platform'; return; }
    renderSidebar();
    window.addEventListener('hashchange', route);
    $('#btnLogout').onclick = async () => { try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch {} location.href = '/'; };
    await route();
  }
  boot().catch(err => { $('#view').innerHTML = stateError(err); });
})();