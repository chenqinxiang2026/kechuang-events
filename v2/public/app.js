const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=s=>document.querySelector(s);
const date=v=>v||'待官方通知';
const detailUrl=id=>window.PORTAL_STATIC?'?id='+id:'/detail?id='+id;
let snapshot;
async function api(url){
 if(window.PORTAL_STATIC){
 if(!snapshot){const r=await fetch('./events.json',{cache:'no-cache'});if(!r.ok) throw Error('赛事快照加载失败');snapshot=(await r.json()).v2;if(!snapshot) throw Error('赛事快照尚未生成');
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
 snapshot.events.forEach(e=>{e.status=e.signup_end&&e.signup_end<today?'已截止':e.signup_start&&e.signup_start>today?'即将开始':e.signup_start&&e.signup_end?'报名中':'待核实';});
 }
 const u=new URL(url,location.origin);
 if(u.pathname==='/api/meta') return snapshot.meta;
 if(u.pathname==='/api/highlights') return snapshot.highlights||[];
 if(u.pathname==='/api/events') return snapshot.events;
 if(u.pathname.startsWith('/api/events/')){const e=snapshot.events.find(x=>String(x.id)===u.pathname.split('/').pop());if(!e) throw Error('赛事不存在');return e;}
 }
 const r=await fetch(url);const v=await r.json();if(!r.ok) throw Error(v.error||'请求失败');return v;
}
function card(e){return `<article class="card"><div class="tags"><span class="tag">${esc(e.category)}</span><span class="tag">${esc(e.level||'级别待核实')}</span><span class="tag status">${esc(e.status)}</span></div>
<h3>${esc(e.title)}</h3><div class="meta">来源 · ${esc(e.scope)}　｜　主办 · ${esc(e.organizer||'待核实')}</div><p>${esc(e.intro||'赛事介绍待官方通知。')}</p><div class="meta"><b>报名截止</b>　${esc(date(e.signup_end))}<br>参赛对象　${esc(e.audience||'待核实')}</div><a class="link" href="${detailUrl(e.id)}">查看详情 →</a></article>`;}
function empty(t){return `<div class="empty">${esc(t)}</div>`;}
async function search(){
 const params=new URLSearchParams(new FormData($('#filters')));
 let rows=await api('/api/events?'+params);
 if(window.PORTAL_STATIC){
 const kw=(params.get('q')||'').toLowerCase();
 rows=rows.filter(e=>(!kw||[e.title,e.organizer,e.host].some(v=>v?.toLowerCase().includes(kw))) &&
 ['category','level','scope','status'].every(k=>!params.get(k)||e[k]===params.get(k)) &&
 (!params.get('year')||(e.signup_start||e.signup_end||e.created_at).slice(0,4)===params.get('year')));
 if(params.get('sort')==='deadline') rows.sort((a,b)=>(a.signup_end||'9999').localeCompare(b.signup_end||'9999'));
 }
 $('#resultLabel').textContent='共 '+rows.length+' 项赛事';
 $('#cards').innerHTML=rows.length?rows.map(card).join(''):empty('暂无符合条件的赛事，试试调整筛选条件。');
}
async function detail(){
 const id=new URLSearchParams(location.search).get('id');
 const e=await api('/api/events/'+encodeURIComponent(id));
 const pairs=(title,items)=>`<section><h3>${title}</h3>${items.map(([k,v])=>`<p><b>${k}</b>　${esc(v||'待核实')}</p>`).join('')}</section>`;
 const link=(url,label)=>{try{const u=new URL(url);return ['http:','https:'].includes(u.protocol)?`<a class="outline" href="${esc(u.href)}" target="_blank" rel="noopener">${label} ↗</a>`:'';}catch{return '';}};
 $('main').innerHTML=`<div class="shell section detail"><a class="link" href="${window.PORTAL_STATIC?'./#hall':'/#hall'}">← 返回赛事大厅</a><article class="panel"><div class="tags"><span class="tag">${esc(e.category)}</span> <span class="tag">${esc(e.scope)}</span> <span class="tag">${esc(e.status)}</span></div><h2>${esc(e.title)}</h2>
 ${e.cover && (e.cover.startsWith('/files/')||e.cover.startsWith('v2/public/published-files/')||/^https?:\/\//.test(e.cover))?`<img src="${esc(e.cover)}" alt="赛事封面" style="max-width:100%;max-height:260px;border-radius:12px">`:''}
 <h3>赛事介绍</h3><p>${esc(e.description||e.intro||'待官方通知')}</p>
 ${pairs('参赛条件',[['参赛对象',e.audience],['专业限制',e.majors],['年级限制',e.grades],['参赛形式',e.team_rule],['团队人数',e.team_size],['指导教师',e.advisor]])}
 ${pairs('赛事赛程',[['报名开始',date(e.signup_start)],['报名截止',date(e.signup_end)],['初赛',e.preliminary],['复赛',e.semifinal],['决赛',e.final],['地点',e.place]])}
 ${pairs('组织与报名',[['主办单位',e.organizer],['承办单位',e.host],['协办单位',e.coorganizer],['报名方式',e.registration_method],['奖项设置',e.awards],['联系方式',e.contact]])}
 <div class="actions">${link(e.notice_url,'官方通知')}${link(e.registration_url,'官方报名')}${link(e.source_url,'来源网址')}</div>
 <h3>相关附件</h3>${e.attachments.length?e.attachments.map(a=>`<p><a class="link" href="${window.PORTAL_STATIC?'v2/public/published-files/':'/files/'}${encodeURIComponent(a.path)}">${esc(a.name)} ↓</a></p>`).join(''):'<p>暂无公开附件</p>'}
 ${pairs('数据核验',[['来源',e.source_name],['来源类型',e.source_type],['核验状态',e.verification==='verified'?'已核验':'待核实'],['最近核验',e.verified_at],['核验人员',e.reviewed_by]])}</article></div>`;
 document.title=e.title+' · 科创赛事中心';
}
async function init(){
 if(location.pathname==='/detail'||(window.PORTAL_STATIC&&new URLSearchParams(location.search).has('id'))) return detail();
 const [meta,all]=await Promise.all([api('/api/meta'),api('/api/events')]);
 const highlights=await api('/api/highlights');
 if(highlights.length) $('#highlights').innerHTML=highlights.map(h=>`<div class="row"><b>${esc(h.title)}</b><span>${esc(h.award)}</span><a class="link" href="${esc(h.source_url)}" target="_blank" rel="noopener">查看来源 ↗</a></div>`).join('');
 for(const [k,values] of Object.entries({category:meta.categories,level:meta.levels,scope:meta.scopes})){
 const select=$('#filters [name='+k+']');for(const v of values) select.add(new Option(v,v));
 }
 $('#overview').innerHTML=[['全部赛事',all.length],['全国赛事',all.filter(e=>e.scope==='全国').length],['广东省赛事',all.filter(e=>e.scope==='广东省').length],['校内赛事',all.filter(e=>e.scope==='校内').length]].map(([n,v])=>`<div class="metric"><b>${v}</b><span>${n}</span></div>`).join('');
 const groups=[['全国热门赛事',all.filter(e=>e.scope==='全国')],['广东省重点赛事',all.filter(e=>e.scope==='广东省')],['校内最新赛事',all.filter(e=>e.scope==='校内')],['即将截止报名',all.filter(e=>e.status==='报名中'&&e.signup_end).sort((a,b)=>a.signup_end.localeCompare(b.signup_end))],['最新发布',all]];
 $('#featureGrid').innerHTML=groups.map(([n,rows])=>`<article class="panel"><b>${n}</b>${rows.length?rows.slice(0,3).map(e=>`<p><a class="link" href="${detailUrl(e.id)}">${esc(e.title)} →</a></p>`).join(''):'<p>暂无发布记录</p>'}</article>`).join('');
 $('#categoryGrid').innerHTML=meta.categories.map((c,i)=>`<button class="category" data-index="${i}"><span>${esc(c)}</span><small>${all.filter(e=>e.category===c).length} 项</small></button>`).join('');
 $('#categoryGrid').addEventListener('click',ev=>{const b=ev.target.closest('button');if(!b)return;$('#filters [name=category]').value=meta.categories[Number(b.dataset.index)];search().catch(fail);location.hash='hall';});
 const dates=all.filter(e=>e.signup_end).sort((a,b)=>a.signup_end.localeCompare(b.signup_end));
 $('#timeline').innerHTML=dates.length?dates.map(e=>`<div class="row"><time>${esc(e.signup_end)}</time><a class="link" href="${detailUrl(e.id)}">${esc(e.title)}</a><span class="muted">报名截止</span></div>`).join(''):'<p>暂无已公布的报名截止日期。</p>';
 $('#filters').addEventListener('submit',e=>{e.preventDefault();search().catch(fail);});
 $('#filters').addEventListener('reset',()=>setTimeout(()=>search().catch(fail),0));
 await search();
}
function fail(e){const p=document.createElement('p');p.className='error';p.textContent=e.message;document.body.prepend(p);}
init().catch(fail);
