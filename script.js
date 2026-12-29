/* =====================================================
   广东科技学院科创部门赛事中心 · 页面逻辑
   数据来自同目录的 events.json，维护时只需改那个文件。
   ===================================================== */

const DATA_URL = "events.json";
const LEVELS = ["国家级", "国际", "省级", "校级"];   // 级别选项（固定顺序）

let SITE = {};
let EVENTS = [];
let NOTICES = [];
let today = new Date();
today.setHours(0, 0, 0, 0);                          // 统一用本地零点计算日期

const $ = id => document.getElementById(id);

/* ---------- 工具函数 ---------- */

// 转义 HTML，防止数据中的特殊字符破坏页面或注入脚本
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// 只允许 http/https 链接，避免 javascript: 等危险地址
function safeUrl(u) {
  return typeof u === "string" && /^https?:\/\//i.test(u.trim()) ? u.trim() : "";
}

// 把 "2027-03-01" 解析为本地时区的日期（不用 new Date(字符串)，避免时区偏移差一天）
function parseDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return isNaN(dt) ? null : dt;
}

// 显示为 "2027年3月1日"
function fmtDate(s) {
  const d = parseDate(s);
  return d ? `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日` : "待定";
}

// 根据报名时间自动判断状态：已结束 / 即将开始 / 报名中
function statusOf(e) {
  const start = parseDate(e.signupStart), end = parseDate(e.signupEnd);
  if (end && today > end) return "ended";
  if (start && today < start) return "soon";
  return "open";
}
const STATUS_LABEL = { open: "报名中", soon: "即将开始", ended: "已结束" };

// 报名截止倒计时文字
function daysLeft(e) {
  const end = parseDate(e.signupEnd);
  if (!end) return "";
  const d = Math.round((end - today) / 86400000);
  if (d > 0) return `报名截止还剩 ${d} 天`;
  if (d === 0) return "今天报名截止";
  return "报名已截止";
}

// 排序用的截止日期（没有日期的排到最后）
const endKey = e => e.signupEnd || "9999-12-31";

/* ---------- 渲染：卡片 ---------- */

function cardHTML(e) {
  const st = statusOf(e);
  const badges = [
    `<span class="badge ${st}">${STATUS_LABEL[st]}</span>`,
    e.pinned ? `<span class="badge pin">置顶</span>` : "",
    e.level ? `<span class="badge lv-${esc(e.level)}">${esc(e.level)}</span>` : "",
    e.category ? `<span class="badge cat">${esc(e.category)}</span>` : ""
  ].join("");
  return `<article class="card" data-id="${esc(e.id)}" tabindex="0">
    <div class="badges">${badges}</div>
    <h3>${esc(e.title)}</h3>
    <p>${esc(e.intro || "")}</p>
    <div class="meta">
      <b>报名：</b>${fmtDate(e.signupStart)} — ${fmtDate(e.signupEnd)}<br>
      <b>比赛：</b>${fmtDate(e.contestDate)}<br>
      <b>地点：</b>${esc(e.place || "待定")}
    </div>
    <div class="countdown">${esc(daysLeft(e))}</div>
    <button class="card-btn" type="button">查看详情</button>
  </article>`;
}

/* ---------- 渲染：近期重点 ---------- */

function renderFocus() {
  // 置顶的优先，其次是未结束的赛事按截止日期从近到远
  const pinned = EVENTS.filter(e => e.pinned);
  const upcoming = EVENTS
    .filter(e => !e.pinned && statusOf(e) !== "ended")
    .sort((a, b) => endKey(a).localeCompare(endKey(b)));
  const list = [...pinned, ...upcoming].slice(0, 3);
  $("focusList").innerHTML = list.length
    ? list.map(cardHTML).join("")
    : `<div class="state-box"><b>暂无近期重点</b>赛事发布后，这里会显示置顶和最近截止的赛事。</div>`;
}

/* ---------- 渲染：赛事列表（含筛选） ---------- */

function applyFilters() {
  const kw = $("keyword").value.trim().toLowerCase();
  const st = $("statusFilter").value;
  const cat = $("categoryFilter").value;
  const lv = $("levelFilter").value;
  return EVENTS.filter(e =>
    (!kw || [e.title, e.intro, e.category, e.place].some(v => String(v || "").toLowerCase().includes(kw))) &&
    (!st || statusOf(e) === st) &&
    (!cat || e.category === cat) &&
    (!lv || e.level === lv))
    .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || endKey(a).localeCompare(endKey(b)));
}

function renderEvents() {
  const list = applyFilters();
  if (!EVENTS.length) {
    $("eventGrid").innerHTML = `<div class="state-box"><b>赛事信息更新中</b>新的赛事安排发布后会第一时间更新在这里，敬请关注。</div>`;
    return;
  }
  $("eventGrid").innerHTML = list.length
    ? list.map(cardHTML).join("")
    : `<div class="state-box"><b>没有符合条件的赛事</b>可以试试清空筛选条件，或换个关键词搜索。</div>`;
}

// 下拉框选项由数据自动生成，新增类别时无需改代码
function fillFilterOptions() {
  const cats = [...new Set(EVENTS.map(e => e.category).filter(Boolean))];
  $("categoryFilter").innerHTML = `<option value="">全部类别</option>` +
    cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
  const lvs = [...new Set([...LEVELS, ...EVENTS.map(e => e.level).filter(Boolean)])];
  $("levelFilter").innerHTML = `<option value="">全部级别</option>` +
    lvs.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join("");
}

/* ---------- 渲染：日历时间线 ---------- */

function renderTimeline() {
  const list = [...EVENTS].sort((a, b) => endKey(a).localeCompare(endKey(b)));
  $("timeline").innerHTML = list.length
    ? list.map(e => `<div class="trow" data-id="${esc(e.id)}" tabindex="0">
        <div class="tdate">${fmtDate(e.signupEnd)}</div>
        <div><b>${esc(e.title)}</b><br>
        <small>报名截止 · 比赛 ${fmtDate(e.contestDate)} · ${esc(daysLeft(e))}</small></div>
      </div>`).join("")
    : `<div class="trow"><div>暂无赛事安排，更新后这里会按报名截止时间自动排序。</div></div>`;
}

/* ---------- 渲染：通知公告 ---------- */

function renderNotices() {
  const list = [...NOTICES].sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  $("noticeList").innerHTML = list.length
    ? list.map(n => `<article class="card" style="cursor:default">
        <span class="badge cat">${fmtDate(n.date)}</span>
        <h3>${esc(n.title)}</h3>
        <p>${esc(n.content)}</p>
      </article>`).join("")
    : `<div class="state-box"><b>暂无通知</b>部门通知发布后会显示在这里。</div>`;
}

/* ---------- 统计与站点信息 ---------- */

function renderSite() {
  $("siteTitle").textContent = SITE.title || "科创部门赛事中心";
  $("slogan").textContent = SITE.slogan || "";
  $("siteIntro").textContent = SITE.intro || "";
  $("contactText").textContent = SITE.contact || "";
  $("footDept").textContent = SITE.department || "科创部门";
  $("footNote").textContent = SITE.note || "";
  document.title = `${SITE.department || "科创部门"} · 赛事中心`;
}

function renderStats() {
  $("statTotal").textContent = EVENTS.length;
  $("statOpen").textContent = EVENTS.filter(e => statusOf(e) === "open").length;
  $("statSoon").textContent = EVENTS.filter(e => statusOf(e) === "soon").length;
}

/* ---------- 详情弹层 ---------- */

function openDetail(id) {
  const e = EVENTS.find(x => String(x.id) === String(id));
  if (!e) return;
  const st = statusOf(e);
  const link = safeUrl(e.link);
  $("modalBody").innerHTML = `
    <div class="badges">
      <span class="badge ${st}">${STATUS_LABEL[st]}</span>
      ${e.level ? `<span class="badge lv-${esc(e.level)}">${esc(e.level)}</span>` : ""}
      ${e.category ? `<span class="badge cat">${esc(e.category)}</span>` : ""}
    </div>
    <h3 id="modalTitle">${esc(e.title)}</h3>
    <div class="desc">${esc(e.description || e.intro || "")}</div>
    <dl class="kv">
      <dt>报名时间</dt><dd>${fmtDate(e.signupStart)} — ${fmtDate(e.signupEnd)}</dd>
      <dt>比赛时间</dt><dd>${fmtDate(e.contestDate)}</dd>
      <dt>比赛地点</dt><dd>${esc(e.place || "待定")}</dd>
      <dt>参赛对象</dt><dd>${esc(e.audience || "待定")}</dd>
      <dt>团队人数</dt><dd>${esc(e.teamSize || "待定")}</dd>
      <dt>参赛条件</dt><dd>${esc(e.requirements || "待定")}</dd>
      <dt>当前提示</dt><dd>${esc(daysLeft(e) || "—")}</dd>
    </dl>
    ${link ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener">查看通知 / 报名</a>` : ""}`;
  $("modal").hidden = false;
  document.body.classList.add("lock");
  $("modalClose").focus();
}

function closeDetail() {
  $("modal").hidden = true;
  document.body.classList.remove("lock");
}

/* ---------- 事件绑定 ---------- */

function bindEvents() {
  // 卡片和时间线点击（含键盘回车）打开详情
  document.addEventListener("click", ev => {
    const el = ev.target.closest("[data-id]");
    if (el && el.closest("#focusList, #eventGrid, #timeline")) openDetail(el.dataset.id);
  });
  document.addEventListener("keydown", ev => {
    if (ev.key === "Escape" && !$("modal").hidden) closeDetail();
    if (ev.key === "Enter" && ev.target.matches("[data-id]")) openDetail(ev.target.dataset.id);
  });
  $("modalClose").addEventListener("click", closeDetail);
  $("modal").addEventListener("click", ev => { if (ev.target.id === "modal") closeDetail(); });

  // 筛选
  ["keyword", "statusFilter", "categoryFilter", "levelFilter"]
    .forEach(id => $(id).addEventListener("input", renderEvents));
  $("resetFilter").addEventListener("click", () => {
    ["keyword", "statusFilter", "categoryFilter", "levelFilter"].forEach(id => $(id).value = "");
    renderEvents();
  });

  // 手机菜单
  const btn = $("menuBtn"), nav = $("siteNav");
  btn.addEventListener("click", () => {
    const open = nav.classList.toggle("open");
    btn.setAttribute("aria-expanded", String(open));
  });
  nav.querySelectorAll("a").forEach(a => a.addEventListener("click", () => {
    nav.classList.remove("open");
    btn.setAttribute("aria-expanded", "false");
  }));
}

/* ---------- 启动：读取 events.json ---------- */

function showLoadError() {
  $("loadError").hidden = false;
  $("loadError").textContent = "赛事数据加载失败，请稍后刷新页面；如持续出现，请联系科创部门。";
  ["focusList", "eventGrid", "timeline", "noticeList"].forEach(id => {
    $(id).innerHTML = `<div class="state-box"><b>暂时无法显示</b>数据读取失败，请刷新页面重试。</div>`;
  });
}

async function init() {
  // 加载中提示，防止白屏
  ["focusList", "eventGrid", "noticeList"].forEach(id => {
    $(id).innerHTML = `<div class="state-box"><b>加载中…</b></div>`;
  });
  try {
    const res = await fetch(DATA_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    SITE = data.site || {};
    // 只保留是数组的数据，缺字段的条目也不会导致报错
    EVENTS = Array.isArray(data.events) ? data.events.filter(e => e && e.title) : [];
    NOTICES = Array.isArray(data.notices) ? data.notices.filter(n => n && n.title) : [];
  } catch (err) {
    console.error("读取 events.json 失败：", err);
    renderSite();
    showLoadError();
    return;
  }
  renderSite();
  renderStats();
  fillFilterOptions();
  renderFocus();
  renderEvents();
  renderTimeline();
  renderNotices();
  bindEvents();
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}

// 供本地测试使用，浏览器中无影响
if (typeof module !== "undefined") module.exports = { esc, safeUrl, parseDate, statusOf, daysLeft, applyFilters };
