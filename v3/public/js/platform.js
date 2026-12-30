/* V7.0 平台超级管理员后台：学校租户开通、软件授权、模块授权、域名、统一认证预留配置、数据同步与平台统计 */
(function () {
  const { esc, $, $$, api, toast, modal, closeModal, confirmDialog, downloadFile, fmtTime } = window.KC;
  const S = { me: null, tab: 'overview', schoolId: null, schoolTab: 'info', licenseFilter: { status: '', q: '' } };
  const TYPES = { trial: '试用授权', standard: '标准授权', professional: '专业授权', custom: '定制授权' };
  const STATUS = { pending: '待开通', active: '生效中', expiring: '即将到期', expired: '已到期', paused: '已暂停', terminated: '已终止', legacy: '历史兼容（未配置授权）' };
  const MODULES = [['events_hall', '赛事大厅'], ['national_events', '全国赛事库'], ['school_events', '校内赛事库'], ['email_login', '邮箱注册登录'], ['registration', '学生报名'], ['teams', '团队管理'], ['guidance', '教师指导'], ['ai_assistant', 'AI 赛事助手'], ['ai_prep', 'AI 备赛计划'], ['calendar', '赛事日历'], ['email_notify', '邮件提醒'], ['college_manage', '学院管理'], ['analytics', '数据统计'], ['awards', '获奖管理'], ['announcements', '学校公告'], ['files', '文件管理']];
  const SYNC_TYPES = { users: '用户信息同步', teachers: '教师信息同步', colleges: '学院信息同步', majors: '专业信息同步', classes: '班级信息同步', org: '组织架构更新', account_status: '账号状态同步' };
  const TITLES = { overview: ['平台总览', '多高校租户 · 软件授权 · 功能模块 · 平台运营统计'], schools: ['学校租户管理', '学校独立空间开通、品牌配置、访问域名与学校管理员分配'], licenses: ['软件授权管理', '授权新增、编辑、延长、暂停、恢复、终止、变更日志与导出（不含在线支付）'], sync: ['数据同步中心', '用户 / 教师 / 学院 / 专业 / 班级 / 组织架构 / 账号状态同步任务与定时计划'], audits: ['平台操作日志', '平台级管理操作审计（不包含任何学校学生个人信息）'], settings: ['平台全局设置', '平台名称、基础域名、试用天数与到期提醒设置'] };

  function chip(text, tone = '') { return `<span class="v7-chip ${tone}">${esc(text)}</span>`; }
  function licTone(st) { return st === 'active' ? 'green' : st === 'expiring' ? 'amber' : (st === 'expired' || st === 'terminated' || st === 'paused') ? 'red' : st === 'pending' ? 'purple' : 'gray'; }
  function licChip(st) { return chip(STATUS[st] || st, licTone(st)); }
  function fmtBytes(n) { n = Number(n) || 0; if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; }
  function errText(e) { return (e && e.message) || '操作失败'; }
  function jsonOrThrow(text, label) {
    const s = String(text || '').trim();
    if (!s) return [];
    try { const v = JSON.parse(s); if (!Array.isArray(v)) throw new Error('need array'); return v; }
    catch { throw new Error(label + '需为合法的 JSON 数组，例如 [{"email":"a@b.com","name":"张三"}]'); }
  }
  function field(label, name, value = '', attrs = '') { return `<label><span>${esc(label)}</span><input name="${esc(name)}" value="${esc(value ?? '')}" ${attrs}></label>`; }
  function selectField(label, name, map, value = '', attrs = '') {
    return `<label><span>${esc(label)}</span><select name="${esc(name)}" ${attrs}>${Object.entries(map).map(([k, v]) => `<option value="${esc(k)}" ${String(value) === String(k) ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`;
  }
  function formData(form) { const o = {}; new FormData(form).forEach((v, k) => { o[k] = typeof v === 'string' ? v : v; }); $$('input[type=checkbox]', form).forEach(c => { o[c.name] = c.checked; }); return o; }

  function setActions(html) { $('#ptActions').innerHTML = html || ''; }
  function activateNav() {
    $$('#ptNav button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
    const [title, sub] = TITLES[S.tab] || ['平台运营后台', ''];
    $('#ptTitle').textContent = title; $('#ptSub').textContent = sub;
    document.title = title + ' · 平台运营后台';
  }
  function setTab(tab) { S.tab = tab; if (tab === 'schools') S.schoolId = S.schoolId || null; activateNav(); render(); }
  function loading(text = '加载中…') { $('#ptView').innerHTML = `<div class="v7-state">${esc(text)}</div>`; }
  function showErr(e) { $('#ptView').innerHTML = `<div class="v7-state error">加载失败：${esc(errText(e))}<div style="margin-top:10px"><button type="button" class="v7-btn" id="ptRetry">重试</button></div></div>`; const b = $('#ptRetry'); if (b) b.onclick = render; }

  /* ======================= 总览 ======================= */
  async function renderOverview() {
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新数据</button>`);
    $('#ptRefresh').onclick = render;
    loading('正在汇总平台运营数据…');
    const d = await api('/api/platform/overview');
    const t = d.total, ls = d.license_summary;
    const html = `
      <div class="v7-grid c5">
        <div class="v7-kpi"><div class="k">学校租户</div><div class="v">${t.schools}</div><div class="h">启用 ${t.active_schools} · 停用 ${t.disabled_schools}</div></div>
        <div class="v7-kpi green"><div class="k">平台用户总数</div><div class="v">${t.users}</div><div class="h">开通完成学校 ${t.onboarding_completed} 所</div></div>
        <div class="v7-kpi gold"><div class="k">赛事 / 报名</div><div class="v">${t.events} / ${t.registrations}</div><div class="h">学校公告 ${t.announcements} · 获奖 ${t.awards}</div></div>
        <div class="v7-kpi"><div class="k">AI 使用次数</div><div class="v">${t.ai_usage}</div><div class="h">存储占用 ${fmtBytes(t.storage_bytes)}</div></div>
        <div class="v7-kpi red"><div class="k">授权状态</div><div class="v">${ls.active + ls.expiring} 生效</div><div class="h">即将到期 ${ls.expiring} · 已到期 ${ls.expired} · 暂停 ${ls.paused}</div></div>
      </div>
      <div class="v7-split">
        <div class="v7-card">
          <h3>学校租户一览 <span class="sub">点击学校可进入租户详情与开通管理</span></h3>
          <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>学校</th><th>代码</th><th>状态</th><th>开通进度</th><th>授权</th><th>用户</th><th>报名</th><th>AI</th></tr></thead><tbody>
            ${d.schools.map(s => `<tr class="click" data-school="${s.school_id}"><td><b>${esc(s.name)}</b></td><td><span class="v7-code">${esc(s.code)}</span></td><td>${s.status === 'active' ? chip('启用中', 'green') : chip('已停用', 'red')}</td><td>${s.onboarding_status === 'completed' ? chip('已完成', 'green') : chip('开通中', 'amber')}</td><td>${licChip(s.license_status)}${s.license_type ? ` <span class="v7-small v7-muted">${esc(s.license_type)}</span>` : ''}</td><td>${s.users}</td><td>${s.registrations}</td><td>${s.ai_usage}</td></tr>`).join('')}
          </tbody></table></div>
        </div>
        <div class="v7-section">
          <div class="v7-card">
            <h3>授权到期 / 状态提醒</h3>
            ${d.licenses.length ? `<div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>学校</th><th>类型</th><th>有效期至</th><th>状态</th></tr></thead><tbody>
              ${d.licenses.map(l => `<tr><td>${esc(l.school_name)}</td><td>${esc(l.license_type_label)}</td><td>${esc(l.end_date)}${l.days_left !== null ? `<div class="v7-small v7-muted">剩余 ${l.days_left} 天</div>` : ''}</td><td>${licChip(l.effective_status)}</td></tr>`).join('')}
            </tbody></table></div>` : `<div class="v7-state">暂无授权记录（历史学校按兼容策略放行）</div>`}
          </div>
          <div class="v7-card">
            <h3>最近平台操作</h3>
            <div class="v7-log">${(d.recent_audits || []).slice(0, 8).map(a => `<div class="v7-log-item"><b>${esc(a.action)}</b> · ${esc(a.detail || '')}<div class="meta">${esc(a.actor_name || '系统')} · ${esc(a.school_name || '平台')} · ${esc(fmtTime(a.created_at))}</div></div>`).join('') || '<div class="v7-state">暂无平台操作记录</div>'}</div>
          </div>
        </div>
      </div>`;
    $('#ptView').innerHTML = html;
    $$('#ptView tr[data-school]').forEach(tr => tr.onclick = () => { S.tab = 'schools'; S.schoolId = Number(tr.dataset.school); S.schoolTab = 'info'; activateNav(); render(); });
  }

  /* ======================= 学校列表 ======================= */
  function openCreateSchool() {
    modal({
      title: '新建学校租户', size: '', html: `<form id="newSchoolForm" class="v7-form">
        ${field('学校名称 *', 'name', '', 'required maxlength="60" placeholder="如：东莞理工学院"')}
        ${field('学校代码 *（2-20 位大写字母/数字/-/_）', 'code', '', 'required maxlength="20" placeholder="如 DGUT"')}
        ${field('学校简称', 'short_name', '', 'maxlength="20"')}
        ${field('所在地区', 'region', '', 'maxlength="60" placeholder="如：广东东莞"')}
        ${field('联系邮箱', 'contact_email', '', 'type="email" maxlength="80"')}
        ${field('联系电话', 'contact_phone', '', 'maxlength="30"')}
        ${field('试用授权天数', 'trial_days', '30', 'type="number" min="1" max="3650"')}
        ${field('用户上限（0 不限）', 'max_users', '500', 'type="number" min="0"')}
        ${field('学院上限（0 不限）', 'max_colleges', '30', 'type="number" min="0"')}
        <label class="full"><span>学校简介</span><textarea name="intro" maxlength="500"></textarea></label>
      </form>`, foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnCreateSchool">创建并生成试用授权</button>`,
      onMount(el) {
        $('#btnCreateSchool', el).onclick = async () => {
          const f = $('#newSchoolForm', el);
          if (!f.reportValidity()) return;
          const o = formData(f); o.trial_days = Number(o.trial_days) || 30; o.max_users = Number(o.max_users) || 0; o.max_colleges = Number(o.max_colleges) || 0;
          try { const r = await api('/api/platform/schools', { method: 'POST', body: o }); closeModal(); toast('学校已创建并生成试用授权', 'ok'); S.tab = 'schools'; S.schoolId = r.id; S.schoolTab = 'info'; activateNav(); render(); }
          catch (err) { toast(errText(err), 'err'); }
        };
      }
    });
  }
  async function renderSchools() {
    if (S.schoolId) return renderSchoolDetail(S.schoolId);
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新</button><button type="button" class="v7-btn primary" id="ptNewSchool">＋ 新建学校</button>`);
    $('#ptRefresh').onclick = render; $('#ptNewSchool').onclick = openCreateSchool;
    loading('正在加载学校租户列表…');
    const d = await api('/api/platform/schools');
    $('#ptView').innerHTML = `
      <div class="v7-card">
        <h3>学校租户（${d.rows.length}）<span class="sub">学校管理员后台：/space#/school-admin · 独立空间入口：/s/学校代码</span></h3>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>学校名称</th><th>代码</th><th>独立入口</th><th>状态</th><th>开通进度</th><th>授权状态</th><th>学校管理员</th><th>用户 / 学院 / 赛事 / 报名</th><th>操作</th></tr></thead><tbody>
          ${d.rows.map(s => `<tr>
            <td><b>${esc(s.name)}</b><div class="v7-small v7-muted">${esc(s.short_name || s.region || '')}</div></td>
            <td><span class="v7-code">${esc(s.code)}</span></td>
            <td><span class="v7-code">${esc(s.entry_path)}</span><div class="v7-small v7-muted">${esc(s.subdomain)}</div></td>
            <td>${s.status === 'active' ? chip('启用中', 'green') : chip('已停用', 'red')}</td>
            <td>${s.onboarding_status === 'completed' ? chip('已完成', 'green') : chip('开通中', 'amber')}</td>
            <td>${licChip(s.license_status)}</td>
            <td>${s.admins.length ? s.admins.map(a => `<div class="v7-small">${esc(a.name)} <span class="v7-muted">${esc(a.email)}</span></div>`).join('') : '<span class="v7-small v7-muted">未分配</span>'}</td>
            <td class="v7-small">${s.stats.users} / ${s.stats.colleges} / ${s.stats.events} / ${s.stats.registrations}</td>
            <td><div class="v7-actions"><button type="button" class="v7-btn sm" data-open="${s.id}">详情与开通</button><button type="button" class="v7-btn sm ${s.status === 'active' ? 'danger' : ''}" data-toggle="${s.id}" data-status="${s.status === 'active' ? 'disabled' : 'active'}" ${s.is_default && s.status === 'active' ? 'disabled title="默认学校不可停用"' : ''}>${s.status === 'active' ? '停用' : '恢复'}</button></div></td>
          </tr>`).join('')}
        </tbody></table></div>
      </div>`;
    $$('#ptView [data-open]').forEach(b => b.onclick = () => { S.schoolId = Number(b.dataset.open); S.schoolTab = 'info'; render(); });
    $$('#ptView [data-toggle]').forEach(b => b.onclick = async () => {
      if (!await confirmDialog(b.dataset.status === 'disabled' ? '停用学校租户' : '恢复学校租户', b.dataset.status === 'disabled' ? '停用后该校所有用户将无法登录和访问学校空间，数据不会删除。' : '恢复后该校用户可重新登录使用。', b.dataset.status === 'disabled' ? '停用' : '恢复')) return;
      try { await api('/api/platform/schools/' + b.dataset.toggle + '/status', { method: 'POST', body: { status: b.dataset.status } }); toast('已更新学校状态', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); }
    });
  }

  /* ======================= 学校详情 ======================= */
  const SCHOOL_TABS = [['info', '基本信息'], ['onboarding', '开通流程'], ['admins', '学校管理员'], ['domains', '访问域名'], ['license', '软件授权'], ['modules', '功能模块'], ['auth', '统一认证（预留）'], ['sync', '数据同步']];
  function openSchoolEdit(s) {
    modal({
      title: '编辑学校资料 · ' + s.code, html: `<form id="editSchoolForm" class="v7-form">
        ${field('学校名称 *', 'name', s.name, 'required maxlength="60"')}
        ${field('学校代码', 'code', s.code, 'maxlength="20"')}
        ${field('学校简称', 'short_name', s.short_name || '', 'maxlength="20"')}
        ${field('所在地区', 'region', s.region || '', 'maxlength="60"')}
        ${field('联系邮箱', 'contact_email', s.contact_email || '', 'maxlength="80"')}
        ${field('联系电话', 'contact_phone', s.contact_phone || '', 'maxlength="30"')}
        <label class="full"><span>学校简介</span><textarea name="intro" maxlength="500">${esc(s.intro || '')}</textarea></label>
      </form>`, foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnEditSchool">保存</button>`,
      onMount(el) { $('#btnEditSchool', el).onclick = async () => { const f = $('#editSchoolForm', el); if (!f.reportValidity()) return; try { await api('/api/platform/schools/' + s.id, { method: 'PUT', body: formData(f) }); closeModal(); toast('学校资料已保存', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } }; }
    });
  }
  async function renderSchoolDetail(id) {
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新</button>`);
    $('#ptRefresh').onclick = render;
    loading('正在加载学校详情…');
    const d = await api('/api/platform/schools/' + id);
    const s = d.school;
    setActions(`<button type="button" class="v7-btn" id="ptRefresh2">刷新</button><a class="v7-btn" href="/s/${encodeURIComponent(s.code.toLowerCase())}" target="_blank" rel="noopener">打开学校独立空间 ↗</a>`);
    $('#ptRefresh2').onclick = render;
    const onb = d.onboarding;
    const tabs = SCHOOL_TABS.map(([k, label]) => `<button type="button" class="${S.schoolTab === k ? 'on' : ''}" data-stab="${k}">${esc(label)}${k === 'onboarding' && onb.status !== 'completed' ? ' ·' : ''}</button>`).join('');
    let body = '';
    if (S.schoolTab === 'info') {
      body = `<div class="v7-split">
        <div class="v7-card"><h3>学校资料 <button type="button" class="v7-btn sm" id="btnEditSchoolInfo">编辑资料</button></h3>
          <div class="v7-table-wrap"><table class="v7-table"><tbody>
            <tr><th>学校名称</th><td>${esc(s.name)}（${esc(s.short_name || '无简称')}）</td></tr>
            <tr><th>学校代码</th><td><span class="v7-code">${esc(s.code)}</span> ${s.is_default ? chip('默认学校', 'gold') : ''}</td></tr>
            <tr><th>状态</th><td>${s.status === 'active' ? chip('启用中', 'green') : chip('已停用', 'red')}</td></tr>
            <tr><th>所在地区</th><td>${esc(s.region || '—')}</td></tr>
            <tr><th>联系邮箱 / 电话</th><td>${esc(s.contact_email || '—')} / ${esc(s.contact_phone || '—')}</td></tr>
            <tr><th>学校独立空间入口</th><td><span class="v7-code">${esc(s.entry_path)}</span> <a class="v7-small" href="${esc(s.entry_path)}" target="_blank" rel="noopener">打开独立空间 ↗</a></td></tr>
            <tr><th>平台子域名</th><td><span class="v7-code">${esc(s.subdomain)}</span></td></tr>
            <tr><th>学校管理员</th><td>${s.admins.length ? s.admins.map(a => `${esc(a.name)}（${esc(a.email)}）`).join('、') : '<span class="v7-muted">尚未分配</span>'}</td></tr>
            <tr><th>学校简介</th><td>${esc(s.intro || '—')}</td></tr>
          </tbody></table></div>
        </div>
        <div class="v7-section">
          <div class="v7-card"><h3>学校使用概览 <span class="sub">聚合统计，不含学生个人信息</span></h3>
            <div class="v7-grid c2">
              <div class="v7-kpi"><div class="k">用户 / 教师</div><div class="v">${s.stats.users} / ${s.stats.teachers}</div></div>
              <div class="v7-kpi green"><div class="k">学院 / 赛事</div><div class="v">${s.stats.colleges} / ${s.stats.events}</div></div>
              <div class="v7-kpi gold"><div class="k">报名 / 获奖</div><div class="v">${s.stats.registrations} / ${s.stats.awards}</div></div>
              <div class="v7-kpi"><div class="k">AI 使用 / 存储</div><div class="v">${s.stats.ai_usage} / ${fmtBytes(s.stats.storage_bytes)}</div></div>
            </div>
          </div>
          <div class="v7-card"><h3>当前授权</h3>
            ${d.license ? `<div class="v7-row">${licChip(d.license.effective_status)} ${chip(d.license.license_type_label, 'gold')}<span class="v7-small">${esc(d.license.start_date)} ~ ${esc(d.license.end_date)}</span></div><div class="v7-small v7-muted" style="margin-top:6px">编号 ${esc(d.license.license_no)} · 用户上限 ${d.license.max_users || '不限'} · 学院上限 ${d.license.max_colleges || '不限'}</div>` : '<div class="v7-state">该校尚未配置授权记录，按历史兼容策略放行全部模块</div>'}
          </div>
        </div>
      </div>`;
    } else if (S.schoolTab === 'onboarding') {
      body = `<div class="v7-split">
        <div class="v7-card"><h3>学校开通流程 <span class="sub">共 7 步，完成必填步骤后可完成开通</span></h3>
          <div class="v7-steps">${onb.step_list.map(st => `<div class="v7-step ${st.done ? 'done' : ''}"><span class="dot">${st.done ? '✓' : '·'}</span><div><b>${esc(st.label)}</b><div class="v7-small v7-muted">${esc(st.code)}</div></div></div>`).join('')}</div>
          <div class="v7-actions" style="margin-top:14px">
            <button type="button" class="v7-btn" id="btnIsolation">检查数据隔离</button>
            <button type="button" class="v7-btn primary" id="btnCompleteOnb" ${onb.status === 'completed' ? 'disabled' : ''}>${onb.status === 'completed' ? '已完成开通' : '完成开通'}</button>
          </div>
          ${onb.missing_required.length ? `<div class="v7-notice" style="margin-top:10px">尚未完成必填步骤：${esc(onb.missing_required.join('、'))}</div>` : ''}
        </div>
        <div class="v7-card"><h3>数据隔离自检结果</h3>
          ${onb.isolation_result ? `<div class="v7-row" style="margin-bottom:8px">${onb.isolation_result.passed ? chip('隔离检查通过', 'green') : chip('存在隔离异常', 'red')}<span class="v7-small v7-muted">${esc(fmtTime(onb.isolation_result.checked_at))}</span></div>
            <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>检查项</th><th>结果</th><th>越界记录数</th></tr></thead><tbody>${onb.isolation_result.checks.map(c => `<tr><td>${esc(c.key)}</td><td>${c.passed ? chip('通过', 'green') : chip('异常', 'red')}</td><td>${c.violations}</td></tr>`).join('')}</tbody></table></div>` : '<div class="v7-state">尚未执行隔离检查，点击左侧「检查数据隔离」运行只读一致性检查。</div>'}
        </div>
      </div>`;
    } else if (S.schoolTab === 'admins') {
      body = `<div class="v7-card"><h3>学校管理员 <button type="button" class="v7-btn sm primary" id="btnAddAdmin">＋ 分配学校管理员</button></h3>
        <p class="v7-small v7-muted" style="margin:0 0 10px">学校管理员登录后进入 <span class="v7-code">/space#/school-admin</span> 管理本校用户、学院、赛事、公告、统计、品牌与授权查看，不能访问平台设置或其他学校数据。</p>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>姓名</th><th>邮箱</th><th>账号状态</th><th>分配时间</th><th>操作</th></tr></thead><tbody>
          ${d.admins.length ? d.admins.map(a => `<tr><td>${esc(a.name)}</td><td>${esc(a.email)}</td><td>${a.user_status === 'active' ? chip('正常', 'green') : chip('停用', 'red')}</td><td>${esc(fmtTime(a.granted_at))}</td><td><button type="button" class="v7-btn sm danger" data-del-admin="${a.user_id}">撤销</button></td></tr>`).join('') : '<tr><td colspan="5" class="v7-muted">尚未分配学校管理员</td></tr>'}
        </tbody></table></div></div>`;
    } else if (S.schoolTab === 'domains') {
      body = `<div class="v7-card"><h3>访问域名 <button type="button" class="v7-btn sm primary" id="btnAddDomain">＋ 添加域名</button></h3>
        <p class="v7-small v7-muted" style="margin:0 0 10px">学校独立入口始终支持 <span class="v7-code">/s/${esc(s.code.toLowerCase())}</span>；配置并验证自定义域名或子域名后，系统按已验证 Host 识别学校租户（不读取前端传入的 school_id）。平台子域名：<span class="v7-code">${esc(s.subdomain)}</span></p>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>域名</th><th>类型</th><th>状态</th><th>验证 Token（TXT _kc-verify.域名）</th><th>主域名</th><th>操作</th></tr></thead><tbody>
          ${d.domains.length ? d.domains.map(dm => `<tr><td><b>${esc(dm.domain)}</b></td><td>${dm.domain_type === 'subdomain' ? '子域名' : '自定义域名'}</td><td>${dm.status === 'verified' ? chip('已验证', 'green') : chip('待验证', 'amber')}</td><td><span class="v7-code">${esc(dm.verification_token)}</span></td><td>${dm.is_primary ? chip('主域名', 'gold') : '—'}</td><td><div class="v7-actions">
            ${dm.status !== 'verified' ? `<button type="button" class="v7-btn sm primary" data-verify-domain="${dm.id}">验证</button>` : ''}
            ${dm.status === 'verified' && !dm.is_primary ? `<button type="button" class="v7-btn sm" data-primary-domain="${dm.id}">设为主域名</button>` : ''}
            <button type="button" class="v7-btn sm danger" data-del-domain="${dm.id}">删除</button>
          </div></td></tr>`).join('') : '<tr><td colspan="6" class="v7-muted">尚未配置独立域名，可通过 /s/' + esc(s.code.toLowerCase()) + ' 访问</td></tr>'}
        </tbody></table></div></div>`;
    } else if (S.schoolTab === 'license') {
      body = `<div class="v7-card"><h3>软件授权 <button type="button" class="v7-btn sm primary" id="btnSchoolNewLic">＋ 新增 / 重新授权</button></h3>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>授权编号</th><th>类型</th><th>有效期</th><th>状态</th><th>上限（用户/学院）</th><th>功能范围</th><th>备注</th><th>操作</th></tr></thead><tbody>
          ${d.licenses.length ? d.licenses.map(l => `<tr><td><span class="v7-code">${esc(l.license_no)}</span></td><td>${esc(l.license_type_label)}</td><td>${esc(l.start_date)} ~ ${esc(l.end_date)}${l.days_left !== null ? `<div class="v7-small v7-muted">剩余 ${l.days_left} 天</div>` : ''}</td><td>${licChip(l.effective_status)}</td><td>${l.max_users || '不限'} / ${l.max_colleges || '不限'}</td><td class="v7-small">${l.feature_scope.includes('all') ? '全部模块' : l.feature_scope.map(c => (MODULES.find(m => m[0] === c) || [c, c])[1]).join('、')}</td><td class="v7-small">${esc(l.note || '')}</td><td><div class="v7-actions">
            ${l.stored_status !== 'terminated' ? `<button type="button" class="v7-btn sm" data-lic-edit="${l.id}">编辑</button><button type="button" class="v7-btn sm" data-lic-extend="${l.id}">延长</button>` : ''}
            ${l.stored_status === 'active' && l.effective_status !== 'expired' ? `<button type="button" class="v7-btn sm" data-lic-pause="${l.id}">暂停</button>` : ''}
            ${l.stored_status === 'paused' ? `<button type="button" class="v7-btn sm primary" data-lic-resume="${l.id}">恢复</button>` : ''}
            ${l.stored_status !== 'terminated' ? `<button type="button" class="v7-btn sm danger" data-lic-terminate="${l.id}">终止</button>` : ''}
          </div></td></tr>`).join('') : '<tr><td colspan="8" class="v7-muted">该校暂无授权记录（按历史兼容放行，建议新增正式授权）</td></tr>'}
        </tbody></table></div></div>
        <div class="v7-card"><h3>授权变更日志</h3><div class="v7-log">${(d.license_history || []).length ? d.license_history.map(r => `<div class="v7-log-item"><b>${esc(r.action)}</b> · ${esc((r.from_status || '—') + ' → ' + (r.to_status || '—'))}<div class="v7-small v7-muted" style="margin-top:3px">${esc(r.detail || '')}</div><div class="meta">${esc(r.operator_name || '系统')} · ${esc(fmtTime(r.created_at))}</div></div>`).join('') : '<div class="v7-state">暂无变更日志</div>'}</div></div>`;
    } else if (S.schoolTab === 'modules') {
      const st = d.license_status;
      body = `<div class="v7-card"><h3>学校功能模块开关 <span class="sub">关闭模块：前端隐藏 + 后端接口拒绝 + 不删除已有数据 + 重新授权恢复</span></h3>
        <div class="v7-row" style="margin-bottom:10px">${licChip(st)} ${d.license_ok ? chip('授权正常，模块开关立即生效', 'green') : chip('授权无效中，所有模块暂停生效', 'red')}</div>
        <div class="v7-modules" id="moduleGrid">${d.modules.map(m => {
          const editable = m.scope_allowed !== false;
          return `<label class="v7-mod ${m.enabled ? '' : 'off'}"><input type="checkbox" data-module="${esc(m.code)}" ${m.granted ? 'checked' : ''} ${editable ? '' : 'disabled'}><div>${esc(m.name)}<span class="code">${esc(m.code)}${m.scope_allowed === false ? ' · 授权范围未包含' : ''}</span></div></label>`;
        }).join('')}</div>
        <div class="v7-actions" style="margin-top:12px"><button type="button" class="v7-btn primary" id="btnSaveModules">保存模块授权</button></div>
      </div>`;
    } else if (S.schoolTab === 'auth') {
      body = `<div class="v7-notice" style="margin-bottom:12px">统一身份认证当前版本<b>仅预留配置能力</b>（OIDC / OAuth2 / SAML2 / CAS），不会伪装已接入真实登录；客户端密钥使用 AES-256-GCM 加密保存，任何接口都不会明文回显。</div>
        <div class="v7-grid c2">${d.integrations.map(it => `<div class="v7-card"><h3>${esc(it.protocol_label)} ${it.enabled ? chip('已启用配置', 'green') : it.configured ? chip('已配置未启用', 'amber') : chip('未配置', 'gray')}</h3>
          <div class="v7-table-wrap"><table class="v7-table"><tbody>
            <tr><th>Issuer / 认证地址</th><td>${esc(it.issuer || '—')}</td></tr><tr><th>Client ID</th><td>${esc(it.client_id || '—')}</td></tr>
            <tr><th>回调地址</th><td><span class="v7-code">${esc(it.callback_url || '—')}</span></td></tr>
            <tr><th>授权 / Token / UserInfo 端点</th><td class="v7-small">${esc(it.authorization_endpoint || '—')}<br>${esc(it.token_endpoint || '—')}<br>${esc(it.userinfo_endpoint || '—')}</td></tr>
            <tr><th>客户端密钥</th><td>${it.secret_set ? chip('已加密保存（不显示明文）', 'green') : chip('未设置', 'gray')}</td></tr>
            <tr><th>证书引用 / 映射规则</th><td class="v7-small">${esc(it.certificate_ref || '—')} / ${esc(it.mapping_rules || '—')}</td></tr>
          </tbody></table></div>
          <div class="v7-small v7-muted" style="margin:8px 0">${esc(it.note)}</div>
          <button type="button" class="v7-btn primary sm" data-auth-edit="${esc(it.protocol)}">配置 ${esc(it.protocol_label)}</button>
        </div>`).join('')}</div>`;
    } else if (S.schoolTab === 'sync') {
      body = `<div class="v7-card"><h3>数据同步中心 · ${esc(s.name)}</h3>
        <p class="v7-small v7-muted" style="margin:0 0 10px">支持同步用户 / 教师 / 学院 / 专业 / 班级 / 组织架构 / 账号状态；先预览校验冲突，再执行（每条记录独立事务、幂等跳过、冲突不覆盖他校数据），失败任务可重试并保留日志。</p>
        <form id="syncForm" class="v7-form">
          ${selectField('同步类型', 'sync_type', SYNC_TYPES, 'users')}
          <label><span>幂等键（可选，重复提交返回同一任务）</span><input name="idempotency_key" maxlength="100" placeholder="如 2026-12-30-users-batch1"></label>
          <label class="full"><span>同步数据（JSON 数组）</span><textarea name="records" rows="6" class="v7-code" placeholder='[{"email":"stu@example.com","name":"张三","student_no":"20260001","college":"计算机学院"}]'></textarea></label>
          <div class="full v7-actions"><button type="button" class="v7-btn" id="btnSyncPreview">先预览</button><button type="button" class="v7-btn primary" id="btnSyncRun">执行同步</button></div>
        </form>
        <div id="syncResult" style="margin-top:12px"></div>
      </div>
      <div class="v7-card"><h3>最近同步任务</h3>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>ID</th><th>类型</th><th>状态</th><th>总数 / 成功 / 失败 / 冲突</th><th>创建时间</th><th>操作</th></tr></thead><tbody>
          ${(d.sync_jobs || []).map(j => `<tr><td>#${j.id}</td><td>${esc(SYNC_TYPES[j.sync_type] || j.sync_type)}</td><td>${syncChip(j.status)}</td><td>${j.total} / ${j.success_count} / ${j.failed_count} / ${j.conflict_count}</td><td class="v7-small">${esc(fmtTime(j.created_at))}</td><td><div class="v7-actions"><button type="button" class="v7-btn sm" data-job-view="${j.id}">详情</button>${['failed', 'partial'].includes(j.status) ? `<button type="button" class="v7-btn sm primary" data-job-retry="${j.id}">重试</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="6" class="v7-muted">暂无同步任务</td></tr>'}
        </tbody></table></div>
      </div>`;
    }
    $('#ptView').innerHTML = `
      <div><button type="button" class="v7-back" id="backSchools">← 返回学校列表</button></div>
      <div class="v7-card">
        <div class="v7-row between">
          <div><div class="v7-row"><h2 style="margin:0;font-size:18px">${esc(s.name)}</h2><span class="v7-code">${esc(s.code)}</span>${s.status === 'active' ? chip('启用中', 'green') : chip('已停用', 'red')}${licChip(d.license_status)}${chip('开通：' + (onb.status === 'completed' ? '已完成' : '进行中'), onb.status === 'completed' ? 'green' : 'amber')}</div>
          <div class="v7-small v7-muted" style="margin-top:4px">独立入口 ${esc(s.entry_path)} · 子域名 ${esc(s.subdomain)} · 用户 ${s.stats.users} · 学院 ${s.stats.colleges} · 赛事 ${s.stats.events} · 报名 ${s.stats.registrations}</div></div>
          <button type="button" class="v7-btn" id="btnToggleSchool" ${s.is_default && s.status === 'active' ? 'disabled title="默认学校不可停用"' : ''}>${s.status === 'active' ? '停用学校' : '恢复学校'}</button>
        </div>
        <div class="v7-pill-tabs" style="margin-top:12px">${tabs}</div>
      </div>
      ${body}`;
    $('#backSchools').onclick = () => { S.schoolId = null; render(); };
    $('#btnToggleSchool').onclick = async () => {
      const next = s.status === 'active' ? 'disabled' : 'active';
      if (!await confirmDialog(next === 'disabled' ? '停用学校租户' : '恢复学校租户', next === 'disabled' ? '停用后该校所有用户将无法登录和访问学校空间，数据不会删除。' : '恢复后该校用户可重新登录使用。', next === 'disabled' ? '停用' : '恢复')) return;
      try { await api('/api/platform/schools/' + s.id + '/status', { method: 'POST', body: { status: next } }); toast('学校状态已更新', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); }
    };
    $$('#ptView [data-stab]').forEach(b => b.onclick = () => { S.schoolTab = b.dataset.stab; render(); });
    if (S.schoolTab === 'info') {
      $('#btnEditSchoolInfo').onclick = () => openSchoolEdit(s);
    }
    if (S.schoolTab === 'onboarding') {
      $('#btnIsolation').onclick = async () => { try { const r = await api('/api/platform/schools/' + s.id + '/onboarding/check-isolation', { method: 'POST', body: {} }); toast(r.passed ? '数据隔离自检通过' : '自检发现异常，请查看结果', r.passed ? 'ok' : 'err'); render(); } catch (err) { toast(errText(err), 'err'); } };
      $('#btnCompleteOnb').onclick = async () => { try { await api('/api/platform/schools/' + s.id + '/onboarding/complete', { method: 'POST', body: {} }); toast('学校开通流程已完成', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); if (err.data && err.data.onboarding) render(); } };
    }
    if (S.schoolTab === 'admins') {
      $('#btnAddAdmin').onclick = () => modal({
        title: '分配学校管理员 · ' + s.name, html: `<form id="adminForm" class="v7-form">
          ${field('邮箱 *', 'email', '', 'required type="email" maxlength="120"')}
          ${field('姓名（新账号时必填）', 'name', '', 'maxlength="30"')}
          ${field('初始密码（新账号时必填，8-64 位含字母和数字）', 'password', '', 'type="password" maxlength="64" autocomplete="new-password"')}
          <div class="full v7-small v7-muted">若邮箱已在本校注册，只需填写邮箱即可授予学校管理员角色；若未注册，填写姓名和初始密码将同时在本校开通账号。</div>
        </form>`, foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnAssignAdmin">确认分配</button>`,
        onMount(el) { $('#btnAssignAdmin', el).onclick = async () => { const f = $('#adminForm', el); if (!f.reportValidity()) return; try { const r = await api('/api/platform/schools/' + s.id + '/admins', { method: 'POST', body: formData(f) }); closeModal(); toast(r.created ? '已开通账号并分配为学校管理员' : '已分配为学校管理员', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } }; }
      });
      $$('#ptView [data-del-admin]').forEach(b => b.onclick = async () => {
        if (!await confirmDialog('撤销学校管理员', '撤销后该账号将失去本校学校管理权限，不影响其本校其他角色。', '撤销')) return;
        try { await api('/api/platform/schools/' + s.id + '/admins/' + b.dataset.delAdmin, { method: 'DELETE', body: {} }); toast('已撤销学校管理员', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); }
      });
    }
    if (S.schoolTab === 'domains') {
      $('#btnAddDomain').onclick = () => modal({
        title: '添加学校访问域名', html: `<form id="domainForm" class="v7-form">
          ${selectField('域名类型', 'domain_type', { custom: '自定义域名', subdomain: '平台子域名' }, 'custom')}
          ${field('域名（子域名留空将自动使用 ' + s.subdomain + '）', 'domain', '', 'maxlength="253" placeholder="kc.example.edu.cn"')}
          <label class="full v7-row"><input type="checkbox" name="is_primary" ${!d.domains.length ? 'checked' : ''}><span>设为主域名</span></label>
          <div class="full v7-small v7-muted">添加后生成 TXT 验证记录 <span class="v7-code">_kc-verify.域名 = token</span>，验证通过后可按 Host 识别学校租户。平台子域名（*.基础域名）添加后可直接验证。</div>
        </form>`, foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnAddDomainSave">添加域名</button>`,
        onMount(el) { $('#btnAddDomainSave', el).onclick = async () => { try { const o = formData($('#domainForm', el)); const r = await api('/api/platform/schools/' + s.id + '/domains', { method: 'POST', body: o }); closeModal(); toast('域名已添加，TXT 验证值：' + r.domain.verification_token, 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } }; }
      });
      $$('#ptView [data-verify-domain]').forEach(b => b.onclick = async () => { try { const r = await api('/api/platform/schools/' + s.id + '/domains/' + b.dataset.verifyDomain + '/verify', { method: 'POST', body: {} }); toast(r.already ? '域名已验证' : '域名验证通过', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
      $$('#ptView [data-primary-domain]').forEach(b => b.onclick = async () => { try { await api('/api/platform/schools/' + s.id + '/domains/' + b.dataset.primaryDomain + '/primary', { method: 'POST', body: {} }); toast('已设为主域名', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
      $$('#ptView [data-del-domain]').forEach(b => b.onclick = async () => { if (!await confirmDialog('删除域名', '删除后该域名将无法再识别到本校独立空间。', '删除')) return; try { await api('/api/platform/schools/' + s.id + '/domains/' + b.dataset.delDomain, { method: 'DELETE', body: {} }); toast('域名已删除', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
    }
    if (S.schoolTab === 'license') {
      $('#btnSchoolNewLic').onclick = () => openCreateLicense(s.id);
      $$('#ptView [data-lic-edit]').forEach(b => b.onclick = () => { const l = d.licenses.find(x => x.id === Number(b.dataset.licEdit)); openLicenseEdit(l); });
      $$('#ptView [data-lic-extend]').forEach(b => b.onclick = () => openExtendLicense(d.licenses.find(x => x.id === Number(b.dataset.licExtend)), render));
      $$('#ptView [data-lic-pause]').forEach(b => b.onclick = () => licAction(d.licenses.find(x => x.id === Number(b.dataset.licPause)), 'pause', '暂停授权', '暂停后该校业务功能立即停止服务，数据保留；可随时恢复。', render));
      $$('#ptView [data-lic-resume]').forEach(b => b.onclick = () => licAction(d.licenses.find(x => x.id === Number(b.dataset.licResume)), 'resume', '恢复授权', '恢复后按授权有效期重新计算生效状态。', render));
      $$('#ptView [data-lic-terminate]').forEach(b => b.onclick = () => licAction(d.licenses.find(x => x.id === Number(b.dataset.licTerminate)), 'terminate', '终止授权', '终止后不可恢复该授权，需要重新新增授权；学校数据不会被删除。', render));
    }
    if (S.schoolTab === 'modules') {
      $$('#moduleGrid input[data-module]').forEach(inp => inp.onchange = () => { inp.closest('.v7-mod').classList.toggle('off', !inp.checked); });
      $('#btnSaveModules').onclick = async () => {
        const modules = $$('#moduleGrid input[data-module]').map(i => ({ code: i.dataset.module, enabled: i.checked }));
        try { await api('/api/platform/schools/' + s.id + '/modules', { method: 'PUT', body: { modules } }); toast('模块授权已保存', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); }
      };
    }
    if (S.schoolTab === 'auth') {
      $$('#ptView [data-auth-edit]').forEach(b => b.onclick = () => { const it = d.integrations.find(x => x.protocol === b.dataset.authEdit); openAuthEdit(s.id, it); });
    }
    if (S.schoolTab === 'sync') {
      bindSync(s.id, '#syncForm', '#btnSyncPreview', '#btnSyncRun', '#syncResult', render);
      $$('#ptView [data-job-view]').forEach(b => b.onclick = () => showJob(Number(b.dataset.jobView)));
      $$('#ptView [data-job-retry]').forEach(b => b.onclick = async () => { try { const r = await api('/api/platform/sync-jobs/' + b.dataset.jobRetry + '/retry', { method: 'POST', body: {} }); toast('已重试：成功 ' + r.success_count + ' 条，失败 ' + r.failed_count + ' 条', r.failed_count ? 'err' : 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
    }
  }
  function syncChip(st) { const map = { completed: ['completed', 'green', '已完成'], partial: ['partial', 'amber', '部分成功'], failed: ['failed', 'red', '失败'], running: ['running', 'purple', '运行中'], pending: ['pending', 'gray', '待执行'] }; const x = map[st] || [st, 'gray', st]; return chip(x[2], x[1]); }

  /* ======================= 授权弹窗与操作 ======================= */
  function scopeText(l) { return l.feature_scope.includes('all') ? '' : l.feature_scope.join(','); }
  function licenseFormHtml(l = {}) {
    const start = l.start_date || new Date().toISOString().slice(0, 10);
    const end = l.end_date || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
    return `<form class="v7-form lic-form">
      ${selectField('授权类型', 'license_type', TYPES, l.license_type || 'trial')}
      ${field('开始日期 *', 'start_date', start, 'required type="date"')}
      ${field('结束日期 *', 'end_date', end, 'required type="date"')}
      ${field('用户数量上限（0 不限）', 'max_users', l.max_users ?? 500, 'type="number" min="0"')}
      ${field('学院数量上限（0 不限）', 'max_colleges', l.max_colleges ?? 30, 'type="number" min="0"')}
      ${field('功能模块范围（all 或逗号分隔模块编码）', 'feature_scope', l.feature_scope ? scopeText(l) || 'all' : 'all')}
      <label class="full"><span>备注</span><input name="note" maxlength="300" value="${esc(l.note || '')}"></label>
    </form>`;
  }
  function readLicenseForm(form) {
    const o = formData(form);
    return { license_type: o.license_type, start_date: o.start_date, end_date: o.end_date, max_users: o.max_users === '' ? 0 : Number(o.max_users), max_colleges: o.max_colleges === '' ? 0 : Number(o.max_colleges), feature_scope: String(o.feature_scope || 'all').trim(), note: o.note || '' };
  }
  function openCreateLicense(schoolId) {
    modal({
      title: '新增软件授权', html: licenseFormHtml(), foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnCreateLic">保存授权</button>`,
      onMount(el) {
        $('#btnCreateLic', el).onclick = async () => {
          const f = $('.lic-form', el), body = readLicenseForm(f); body.school_id = schoolId;
          try { await api('/api/platform/licenses', { method: 'POST', body }); closeModal(); toast('授权已创建', 'ok'); S.tab = 'schools'; S.schoolTab = 'license'; if (S.schoolId) render(); else { S.schoolId = schoolId; render(); } } catch (err) { toast(errText(err), 'err'); }
        };
      }
    });
  }
  function openLicenseEdit(l) {
    modal({
      title: '编辑授权 · ' + l.license_no, html: licenseFormHtml(l), foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnSaveLic">保存</button>`,
      onMount(el) { $('#btnSaveLic', el).onclick = async () => { try { await api('/api/platform/licenses/' + l.id, { method: 'PUT', body: readLicenseForm($('.lic-form', el)) }); closeModal(); toast('授权已更新', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } }; }
    });
  }
  function openExtendLicense(l, after) {
    modal({
      title: '延长授权 · ' + l.license_no, html: `<form class="v7-form"><p class="full v7-small v7-muted" style="margin:0">当前有效期至 ${esc(l.end_date)}。可按天数延长（已到期则从今天起算）或直接指定新的结束日期。</p>
        ${field('延长天数', 'days', '30', 'type="number" min="1" max="3650"')}
        ${field('或指定新的结束日期', 'end_date', '', 'type="date"')}
        <label class="full"><span>备注</span><input name="note" maxlength="200"></label></form>`,
      foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnExtendLic">确认延长</button>`,
      onMount(el) { $('#btnExtendLic', el).onclick = async () => { const o = formData($('form', el)); const body = o.end_date ? { end_date: o.end_date, note: o.note } : { days: Number(o.days) || 30, note: o.note }; try { await api('/api/platform/licenses/' + l.id + '/extend', { method: 'POST', body }); closeModal(); toast('授权已延长', 'ok'); after ? after() : render(); } catch (err) { toast(errText(err), 'err'); } }; }
    });
  }
  async function licAction(l, action, title, text, after) {
    if (!l) return;
    if (!await confirmDialog(title, text, '确认')) return;
    try { await api('/api/platform/licenses/' + l.id + '/' + action, { method: 'POST', body: {} }); toast('操作成功', 'ok'); after ? after() : render(); } catch (err) { toast(errText(err), 'err'); }
  }
  function showHistory(schoolId) { return api('/api/platform/licenses/history?school_id=' + schoolId).then(r => modal({ title: '授权变更日志', html: `<div class="v7-log">${r.rows.map(x => `<div class="v7-log-item"><b>${esc(x.license_no || '')} · ${esc(x.action)}</b><div class="v7-small v7-muted">${esc(x.detail || '')}</div><div class="meta">${esc(x.operator_name || '系统')} · ${esc(fmtTime(x.created_at))}</div></div>`).join('') || '<div class="v7-state">暂无记录</div>'}</div>`, foot: `<button type="button" class="v7-btn" data-close>关闭</button>` })); }

  /* ======================= 授权管理页 ======================= */
  async function renderLicenses() {
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新</button><button type="button" class="v7-btn" id="btnExportLic">导出 CSV</button><button type="button" class="v7-btn primary" id="btnNewLic">＋ 新增授权</button>`);
    $('#ptRefresh').onclick = render;
    $('#btnExportLic').onclick = async () => { try { await downloadFile('/api/platform/licenses/export', 'licenses.csv'); } catch (err) { toast(errText(err), 'err'); } };
    loading('正在加载授权列表…');
    const [d, schools] = await Promise.all([api('/api/platform/licenses'), api('/api/platform/schools')]);
    $('#btnNewLic').onclick = () => {
      if (!schools.rows.length) return toast('请先创建学校', 'err');
      const first = schools.rows[0];
      modal({
        title: '新增软件授权', html: `<form class="v7-form lic-form">${selectField('所属学校 *', 'school_id', Object.fromEntries(schools.rows.map(s => [s.id, s.name + '（' + s.code + '）'])), first.id)}${licenseFormHtml().replace(/^<form[^>]*>|<\/form>$/g, '')}</form>`,
        foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnCreateLic">保存授权</button>`,
        onMount(el) { $('#btnCreateLic', el).onclick = async () => { const f = $('.lic-form', el); const body = readLicenseForm(f); body.school_id = Number(formData(f).school_id); try { await api('/api/platform/licenses', { method: 'POST', body }); closeModal(); toast('授权已创建', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } }; }
      });
    };
    const rows = d.rows;
    $('#ptView').innerHTML = `
      <div class="v7-card">
        <div class="v7-toolbar v7-row" style="margin-bottom:10px">
          <select id="licFilterStatus" style="border:1px solid #d5dceb;border-radius:8px;padding:7px 9px;font-size:12.5px"><option value="">全部状态</option>${Object.entries(STATUS).filter(([k]) => k !== 'legacy').map(([k, v]) => `<option value="${k}" ${S.licenseFilter.status === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
          <input id="licFilterQ" placeholder="搜索授权编号 / 学校名称 / 代码" value="${esc(S.licenseFilter.q)}" style="border:1px solid #d5dceb;border-radius:8px;padding:7px 10px;font-size:12.5px;min-width:220px">
          <button type="button" class="v7-btn sm" id="btnLicFilter">筛选</button>
        </div>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>授权编号</th><th>学校</th><th>类型</th><th>有效期</th><th>状态</th><th>上限（用户/学院）</th><th>功能范围</th><th>备注</th><th>操作</th></tr></thead><tbody>
          ${rows.filter(r => (!S.licenseFilter.status || r.effective_status === S.licenseFilter.status) && (!S.licenseFilter.q || (r.license_no + ' ' + (r.school_name || '') + ' ' + (r.school_code || '')).toLowerCase().includes(S.licenseFilter.q.toLowerCase()))).map(l => `<tr>
            <td><span class="v7-code">${esc(l.license_no)}</span></td><td><b>${esc(l.school_name || '')}</b><div class="v7-small v7-muted">${esc(l.school_code || '')}</div></td>
            <td>${esc(l.license_type_label)}</td><td>${esc(l.start_date)} ~ ${esc(l.end_date)}${l.days_left !== null ? `<div class="v7-small v7-muted">剩余 ${l.days_left} 天</div>` : ''}</td>
            <td>${licChip(l.effective_status)}${l.stored_status === 'active' && l.effective_status === 'expired' ? `<div class="v7-small v7-muted">存储状态：生效中（已过期）</div>` : ''}</td>
            <td>${l.max_users || '不限'} / ${l.max_colleges || '不限'}</td>
            <td class="v7-small">${l.feature_scope.includes('all') ? '全部模块' : l.feature_scope.length + ' 个模块'}</td>
            <td class="v7-small">${esc(l.note || '')}</td>
            <td><div class="v7-actions">
              ${l.stored_status !== 'terminated' ? `<button type="button" class="v7-btn sm" data-edit-lic="${l.id}">编辑</button><button type="button" class="v7-btn sm" data-ext-lic="${l.id}">延长</button>` : ''}
              ${l.stored_status === 'active' && l.effective_status !== 'expired' ? `<button type="button" class="v7-btn sm" data-pause-lic="${l.id}">暂停</button>` : ''}
              ${l.stored_status === 'paused' ? `<button type="button" class="v7-btn sm primary" data-resume-lic="${l.id}">恢复</button>` : ''}
              ${l.stored_status !== 'terminated' ? `<button type="button" class="v7-btn sm danger" data-term-lic="${l.id}">终止</button>` : ''}
              <button type="button" class="v7-btn sm" data-hist="${l.school_id}">日志</button>
            </div></td>
          </tr>`).join('') || '<tr><td colspan="9" class="v7-muted">暂无匹配的授权记录</td></tr>'}
        </tbody></table></div>
      </div>`;
    $('#btnLicFilter').onclick = () => { S.licenseFilter.status = $('#licFilterStatus').value; S.licenseFilter.q = $('#licFilterQ').value.trim(); render(); };
    $$('#ptView [data-edit-lic]').forEach(b => b.onclick = () => openLicenseEdit(rows.find(x => x.id === Number(b.dataset.editLic))));
    $$('#ptView [data-ext-lic]').forEach(b => b.onclick = () => openExtendLicense(rows.find(x => x.id === Number(b.dataset.extLic)), render));
    $$('#ptView [data-pause-lic]').forEach(b => b.onclick = () => licAction(rows.find(x => x.id === Number(b.dataset.pauseLic)), 'pause', '暂停授权', '暂停后该校业务功能立即停止服务，数据保留；可随时恢复。', render));
    $$('#ptView [data-resume-lic]').forEach(b => b.onclick = () => licAction(rows.find(x => x.id === Number(b.dataset.resumeLic)), 'resume', '恢复授权', '恢复后按授权有效期重新计算生效状态。', render));
    $$('#ptView [data-term-lic]').forEach(b => b.onclick = () => licAction(rows.find(x => x.id === Number(b.dataset.termLic)), 'terminate', '终止授权', '终止后不可恢复该授权，需要重新新增授权；学校数据不会被删除。', render));
    $$('#ptView [data-hist]').forEach(b => b.onclick = () => showHistory(b.dataset.hist));
  }

  /* ======================= 数据同步中心 ======================= */
  function parseRecordsInput(form) {
    const fd = new FormData(form);
    const records = jsonOrThrow(fd.get('records'), '同步数据');
    return { sync_type: String(fd.get('sync_type') || 'users'), records, idempotency_key: String(fd.get('idempotency_key') || '').trim() };
  }
  function renderSyncResult(container, r, preview) {
    const s = r.summary || {};
    const items = (r.items || []).slice(0, 100);
    container.innerHTML = `<div class="v7-card" style="box-shadow:none"><h3>${preview ? '同步预览（未写入）' : '同步执行结果'} ${syncChip(r.status || 'pending')}</h3>
      <div class="v7-row"><span class="v7-chip">总数 ${s.total || 0}</span><span class="v7-chip green">新增 ${s.create ?? s.created ?? 0}</span><span class="v7-chip">更新 ${s.update ?? s.updated ?? 0}</span><span class="v7-chip gray">一致跳过 ${s.unchanged ?? 0}</span><span class="v7-chip red">冲突 ${s.conflict ?? 0}</span><span class="v7-chip red">失败 ${s.failed ?? 0}</span></div>
      <div class="v7-table-wrap" style="margin-top:10px"><table class="v7-table"><thead><tr><th>#</th><th>结果</th><th>说明</th><th>数据</th></tr></thead><tbody>${items.map(it => `<tr><td>${it.index}</td><td>${it.action === 'create' || it.action === 'created' ? chip(it.action === 'created' ? '已创建' : '将创建', 'green') : it.action === 'update' || it.action === 'updated' ? chip(it.action === 'updated' ? '已更新' : '将更新', 'blue') : it.action === 'unchanged' ? chip('一致跳过', 'gray') : it.action === 'conflict' ? chip('冲突', 'red') : chip('失败', 'red')}</td><td class="v7-small">${esc(it.message || '')}</td><td><span class="v7-code">${esc(JSON.stringify(it.record || it.input || {}).slice(0, 160))}</span></td></tr>`).join('')}</tbody></table></div></div>`;
  }
  function bindSync(schoolId, formSel, previewBtnSel, runBtnSel, resultSel, afterRun) {
    const form = $(formSel), result = $(resultSel);
    const btnPreview = $(previewBtnSel), btnRun = $(runBtnSel);
    if (btnPreview) btnPreview.onclick = async () => {
      try { const body = parseRecordsInput(form); const r = await api('/api/platform/schools/' + schoolId + '/sync/preview', { method: 'POST', body }); renderSyncResult(result, { ...r, items: r.items.map(x => ({ ...x, input: x.record })) }, true); }
      catch (err) { toast(errText(err), 'err'); }
    };
    if (btnRun) btnRun.onclick = async () => {
      try { const body = parseRecordsInput(form); const r = await api('/api/platform/schools/' + schoolId + '/sync/run', { method: 'POST', body }); renderSyncResult(result, r, false); toast('同步完成：成功 ' + r.success_count + ' 条，失败 ' + r.failed_count + ' 条', r.failed_count ? 'err' : 'ok'); if (afterRun && !r.idempotent_replay) afterRun(); }
      catch (err) { toast(errText(err), 'err'); }
    };
  }
  async function showJob(jobId) {
    try {
      const r = await api('/api/platform/sync-jobs/' + jobId);
      modal({ title: `同步任务 #${r.id} · ${r.sync_type_label}`, size: '', html: `<div class="v7-row" style="margin-bottom:8px">${syncChip(r.status)}<span class="v7-small v7-muted">${esc(r.school_name || '')} · 成功 ${r.success_count} / 失败 ${r.failed_count} / 冲突 ${r.conflict_count} · ${esc(fmtTime(r.created_at))}</span></div>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>#</th><th>结果</th><th>说明</th><th>数据</th></tr></thead><tbody>${(r.items || []).map(it => `<tr><td>${it.index}</td><td>${esc(it.action)}</td><td class="v7-small">${esc(it.message || '')}</td><td><span class="v7-code">${esc(JSON.stringify(it.input || {}).slice(0, 160))}</span></td></tr>`).join('')}</tbody></table></div>`,
        foot: `<button type="button" class="v7-btn" data-close>关闭</button>` });
    } catch (err) { toast(errText(err), 'err'); }
  }
  async function renderSync() {
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新</button><button type="button" class="v7-btn primary" id="btnNewSchedule">＋ 新建定时同步</button>`);
    $('#ptRefresh').onclick = render;
    loading('正在加载同步任务与定时计划…');
    const [jobs, scs, schools] = await Promise.all([api('/api/platform/sync-jobs'), api('/api/platform/sync-schedules'), api('/api/platform/schools')]);
    $('#ptView').innerHTML = `
      <div class="v7-card"><h3>同步任务记录 <span class="sub">共 ${jobs.rows.length} 条，点击学校详情内「数据同步」可发起新同步</span></h3>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>ID</th><th>学校</th><th>类型</th><th>方式</th><th>状态</th><th>总数 / 成功 / 失败 / 冲突</th><th>创建 / 完成</th><th>操作</th></tr></thead><tbody>
          ${jobs.rows.map(j => `<tr><td>#${j.id}${j.retry_of ? `<div class="v7-small v7-muted">重试自 #${j.retry_of}</div>` : ''}</td><td>${esc(j.school_name || '')}</td><td>${esc(j.sync_type_label)}</td><td>${esc(j.mode)}</td><td>${syncChip(j.status)}</td><td>${j.total} / ${j.success_count} / ${j.failed_count} / ${j.conflict_count}</td><td class="v7-small">${esc(fmtTime(j.created_at))}<br>${esc(j.finished_at ? fmtTime(j.finished_at) : '—')}</td><td><div class="v7-actions"><button type="button" class="v7-btn sm" data-job-view="${j.id}">详情</button>${['failed', 'partial'].includes(j.status) ? `<button type="button" class="v7-btn sm primary" data-job-retry="${j.id}">重试</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="8" class="v7-muted">暂无同步任务</td></tr>'}
        </tbody></table></div>
      </div>
      <div class="v7-card"><h3>定时同步计划 <span class="sub">服务每分钟检查到期计划并自动执行；幂等不重复写入</span></h3>
        <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>ID</th><th>学校</th><th>同步类型</th><th>记录数</th><th>间隔（分钟）</th><th>启用</th><th>上次 / 下次执行</th><th>操作</th></tr></thead><tbody>
          ${scs.rows.map(sc => `<tr><td>#${sc.id}</td><td>${esc(sc.school_name || '')}</td><td>${esc(sc.sync_type_label)}</td><td>${(sc.records || []).length}</td><td>${sc.interval_minutes}</td><td>${sc.enabled ? chip('启用', 'green') : chip('停用', 'gray')}</td><td class="v7-small">${esc(sc.last_run_at ? fmtTime(sc.last_run_at) : '—')}<br>${esc(sc.next_run_at ? fmtTime(sc.next_run_at) : '—')}</td><td><div class="v7-actions"><button type="button" class="v7-btn sm primary" data-sched-run="${sc.id}">立即执行</button><button type="button" class="v7-btn sm danger" data-sched-del="${sc.id}">删除</button></div></td></tr>`).join('') || '<tr><td colspan="8" class="v7-muted">暂无定时同步计划</td></tr>'}
        </tbody></table></div>
      </div>`;
    $('#btnNewSchedule').onclick = () => modal({
      title: '新建定时同步计划', html: `<form id="schedForm" class="v7-form">
        ${selectField('学校 *', 'school_id', Object.fromEntries(schools.rows.map(s => [s.id, s.name + '（' + s.code + '）'])), schools.rows[0] && schools.rows[0].id)}
        ${selectField('同步类型', 'sync_type', SYNC_TYPES, 'users')}
        ${field('执行间隔（分钟，5-43200）', 'interval_minutes', '1440', 'type="number" min="5" max="43200"')}
        <label><span>启用</span><input type="checkbox" name="enabled" checked style="width:16px;height:16px"></label>
        <label class="full"><span>同步数据（JSON 数组）</span><textarea name="records" rows="6" class="v7-code" placeholder='[{"email":"stu@example.com","name":"张三"}]'></textarea></label>
      </form>`, foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnSaveSched">保存计划</button>`,
      onMount(el) { $('#btnSaveSched', el).onclick = async () => {
        const f = $('#schedForm', el); const fd = new FormData(f);
        try {
          const body = { school_id: Number(fd.get('school_id')), sync_type: String(fd.get('sync_type')), interval_minutes: Number(fd.get('interval_minutes')) || 1440, enabled: $('input[name=enabled]', f).checked, records: jsonOrThrow(fd.get('records'), '同步数据') };
          await api('/api/platform/sync-schedules', { method: 'POST', body }); closeModal(); toast('定时同步计划已保存', 'ok'); render();
        } catch (err) { toast(errText(err), 'err'); }
      }; }
    });
    $$('#ptView [data-job-view]').forEach(b => b.onclick = () => showJob(Number(b.dataset.jobView)));
    $$('#ptView [data-job-retry]').forEach(b => b.onclick = async () => { try { const r = await api('/api/platform/sync-jobs/' + b.dataset.jobRetry + '/retry', { method: 'POST', body: {} }); toast('已重试：成功 ' + r.success_count + ' 条，失败 ' + r.failed_count + ' 条', r.failed_count ? 'err' : 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
    $$('#ptView [data-sched-run]').forEach(b => b.onclick = async () => { try { const r = await api('/api/platform/sync-schedules/' + b.dataset.schedRun + '/run', { method: 'POST', body: {} }); toast('已执行：成功 ' + r.job.success_count + ' 条，失败 ' + r.job.failed_count + ' 条', r.job.failed_count ? 'err' : 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
    $$('#ptView [data-sched-del]').forEach(b => b.onclick = async () => { if (!await confirmDialog('删除定时同步计划', '删除后不再按计划自动执行，已有同步记录保留。', '删除')) return; try { await api('/api/platform/sync-schedules/' + b.dataset.schedDel, { method: 'DELETE', body: {} }); toast('已删除', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); } });
  }

  /* ======================= 平台操作日志 ======================= */
  async function renderAudits() {
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新</button>`);
    $('#ptRefresh').onclick = render;
    loading('正在加载平台操作日志…');
    const d = await api('/api/platform/audit-logs');
    $('#ptView').innerHTML = `<div class="v7-card"><h3>平台级操作审计 <span class="sub">共 ${d.rows.length} 条</span></h3>
      <div class="v7-table-wrap"><table class="v7-table"><thead><tr><th>时间</th><th>操作人</th><th>学校</th><th>动作</th><th>目标</th><th>详情</th><th>结果</th></tr></thead><tbody>
        ${d.rows.map(a => `<tr><td class="v7-small">${esc(fmtTime(a.created_at))}</td><td>${esc(a.actor_name || '系统')}</td><td>${esc(a.school_name || '平台')}</td><td><span class="v7-code">${esc(a.action)}</span></td><td class="v7-small">${esc(a.target_type || '')} ${esc(a.target_id || '')}</td><td class="v7-small">${esc(a.detail || '')}</td><td>${a.result === 'success' ? chip('成功', 'green') : chip('失败', 'red')}</td></tr>`).join('') || '<tr><td colspan="7" class="v7-muted">暂无平台操作日志</td></tr>'}
      </tbody></table></div></div>`;
  }

  /* ======================= 平台全局设置 ======================= */
  async function renderSettings() {
    setActions(`<button type="button" class="v7-btn" id="ptRefresh">刷新</button>`);
    $('#ptRefresh').onclick = render;
    loading('正在加载平台设置…');
    const d = await api('/api/platform/settings');
    const s = d.settings;
    $('#ptView').innerHTML = `<div class="v7-card"><h3>平台全局设置</h3>
      <form id="settingsForm" class="v7-form">
        ${field('平台名称 *', 'platform_name', s.platform_name, 'required maxlength="80"')}
        ${field('平台基础域名 *（用于学校子域名 <学校代码>.基础域名）', 'base_domain', s.base_domain, 'required maxlength="253"')}
        ${field('支持邮箱', 'support_email', s.support_email, 'type="email" maxlength="120"')}
        ${field('默认试用授权天数（1-3650）', 'default_trial_days', s.default_trial_days, 'type="number" min="1" max="3650"')}
        ${field('授权即将到期提醒天数（1-365）', 'license_expiring_days', s.license_expiring_days, 'type="number" min="1" max="365"')}
      </form>
      <div class="v7-actions" style="margin-top:12px"><button type="button" class="v7-btn primary" id="btnSaveSettings">保存平台设置</button></div>
      <p class="v7-small v7-muted" style="margin:12px 0 0">基础域名与平台名称用于生成各学校平台子域名提示（如 <span class="v7-code">gdust.kc.example.com</span>）与平台展示；修改基础域名不会删除已配置的学校域名。</p>
    </div>`;
    $('#btnSaveSettings').onclick = async () => {
      const f = $('#settingsForm'); if (!f.reportValidity()) return;
      const o = formData(f); o.default_trial_days = Number(o.default_trial_days); o.license_expiring_days = Number(o.license_expiring_days);
      try { await api('/api/platform/settings', { method: 'PUT', body: o }); toast('平台设置已保存', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); }
    };
  }

  /* ======================= 认证配置弹窗 ======================= */
  function openAuthEdit(schoolId, it) {
    modal({
      title: `统一身份认证预留配置 · ${it.protocol_label}`, html: `<div class="v7-notice" style="margin-bottom:10px">当前版本仅预留配置能力，不接入真实 IdP 登录流程；密钥加密保存且不会明文回显。</div>
      <form id="authForm" class="v7-form">
        ${field('配置名称', 'name', it.name, 'maxlength="80"')}
        ${field('Issuer / 认证地址', 'issuer', it.issuer, 'maxlength="200" placeholder="https://idp.example.edu.cn"')}
        ${field('Client ID', 'client_id', it.client_id, 'maxlength="200"')}
        ${field('Client Secret（留空表示不修改）', 'client_secret', '', 'type="password" maxlength="500" autocomplete="new-password" placeholder="' + (it.secret_set ? '已设置，留空保持不变' : '尚未设置') + '"')}
        ${field('回调地址', 'callback_url', it.callback_url, 'maxlength="300"')}
        ${field('授权端点', 'authorization_endpoint', it.authorization_endpoint, 'maxlength="300"')}
        ${field('Token 端点', 'token_endpoint', it.token_endpoint, 'maxlength="300"')}
        ${field('UserInfo 端点', 'userinfo_endpoint', it.userinfo_endpoint, 'maxlength="300"')}
        ${field('证书引用（SAML2 / CAS）', 'certificate_ref', it.certificate_ref, 'maxlength="200"')}
        <label class="full"><span>字段映射规则</span><input name="mapping_rules" maxlength="500" value="${esc(it.mapping_rules || '')}" placeholder="如 email=mail, name=displayName"></label>
        <label class="v7-row"><input type="checkbox" name="enabled" ${it.enabled ? 'checked' : ''} style="width:16px;height:16px"><span>保存后启用该协议配置（需配置完整）</span></label>
        <label class="v7-row"><input type="checkbox" name="clear_secret" style="width:16px;height:16px"><span>清除已保存的客户端密钥</span></label>
      </form>`, foot: `<button type="button" class="v7-btn" data-close>取消</button><button type="button" class="v7-btn primary" id="btnSaveAuth">保存配置</button>`,
      onMount(el) { $('#btnSaveAuth', el).onclick = async () => {
        const f = $('#authForm', el); const o = formData(f);
        o.enabled = $('input[name=enabled]', f).checked; o.clear_secret = $('input[name=clear_secret]', f).checked;
        try { await api('/api/platform/schools/' + schoolId + '/auth-configs/' + it.protocol, { method: 'PUT', body: o }); closeModal(); toast('认证预留配置已保存（密钥已加密存储）', 'ok'); render(); } catch (err) { toast(errText(err), 'err'); }
      }; }
    });
  }

  /* ======================= 启动 ======================= */
  async function render() {
    try {
      if (S.tab === 'overview') await renderOverview();
      else if (S.tab === 'schools') await renderSchools();
      else if (S.tab === 'licenses') await renderLicenses();
      else if (S.tab === 'sync') await renderSync();
      else if (S.tab === 'audits') await renderAudits();
      else if (S.tab === 'settings') await renderSettings();
    } catch (err) {
      if (err && err.status === 401) { location.href = '/?auth=1'; return; }
      if (err && err.status === 403) { $('#ptView').innerHTML = `<div class="v7-state error">没有平台超级管理员权限：${esc(errText(err))}</div>`; return; }
      showErr(err);
    }
  }
  async function boot() {
    let me;
    try { me = await api('/api/me'); } catch (err) { $('#ptView').innerHTML = `<div class="v7-state error">${esc(errText(err))}</div>`; return; }
    if (!me.user) { location.href = '/?auth=1'; return; }
    S.me = me.user;
    $('#ptUser').innerHTML = `<b>${esc(me.user.name)}</b><div class="tiny">${esc(me.user.email)}</div><span class="tag">${me.user.roles.includes('platform_admin') ? '平台超级管理员' : '无平台权限'}</span>`;
    if (!me.user.roles.includes('platform_admin') && !(me.user.permissions || []).includes('platform.manage')) {
      $('#ptView').innerHTML = `<div class="v7-state error">当前账号不是平台超级管理员，无法访问平台运营后台。<div style="margin-top:10px"><a class="v7-btn" href="/space">前往我的工作台</a></div></div>`;
      return;
    }
    $$('#ptNav button').forEach(b => b.onclick = () => { if (b.dataset.tab === 'schools') S.schoolId = null; setTab(b.dataset.tab); });
    $('#ptLogout').onclick = async () => { try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch {} location.href = '/'; };
    const hash = location.hash.replace(/^#\/?/, '');
    if (TITLES[hash]) S.tab = hash;
    activateNav();
    render();
  }
  boot().catch(err => { $('#ptView').innerHTML = `<div class="v7-state error">${esc(errText(err))}</div>`; });
})();