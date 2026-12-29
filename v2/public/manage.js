const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels={code:'赛事编号',title:'赛事名称',category:'赛事分类',scope:'来源范围',level:'赛事级别',source_name:'来源名称',source_url:'来源网址',source_type:'来源类型',intro:'赛事简介',description:'详细介绍',organizer:'主办单位',host:'承办单位',coorganizer:'协办单位',audience:'参赛对象',majors:'专业限制',grades:'年级限制',team_rule:'参赛形式',team_size:'团队人数限制',advisor:'指导教师要求',place:'比赛地点',registration_method:'报名方式',registration_url:'官方报名链接',notice_url:'官方通知链接',awards:'奖项设置',contact:'联系方式',cover:'封面地址',signup_start:'报名开始',signup_end:'报名截止',preliminary:'初赛',semifinal:'复赛',final:'决赛'};
let meta,records=[],editing=null,previewRows=[];
function message(s,error=false){$('#message').textContent=s;$('#message').className=error?'error':'';}
function actor(){const v=$('#actor').value.trim();if(!v) throw Error('请填写操作人员姓名');return v;}
async function request(url,data,raw=false){
 const r=await fetch(url,data===undefined?{}:{method:'POST',headers:raw?{}:{'Content-Type':'application/json'},body:raw?data:JSON.stringify(data)});
 const v=await r.json();if(!r.ok) throw Error(v.error||'请求失败');return v;
}
const run=fn=>async e=>{try{await fn(e);}catch(err){message(err.message,true);}};
async function refresh(){
 records=await request('/api/manage/events');
 $('#records').innerHTML=records.length?records.map(e=>`<article class="panel"><div class="tags"><span class="tag">${esc(e.publication)}</span> <span class="tag">${esc(e.scope)}</span></div><h3>${esc(e.title)}</h3><div class="actions">
 <button class="outline" data-action="edit" data-id="${e.id}">编辑</button><button class="outline" data-action="published" data-id="${e.id}">发布</button><button class="outline" data-action="draft" data-id="${e.id}">撤销发布</button><button class="outline" data-action="offline" data-id="${e.id}">下架</button><button class="outline" data-action="archived" data-id="${e.id}">归档</button>
 ${e.publication==='draft'?`<button class="outline" data-action="delete" data-id="${e.id}">删除草稿</button>`:''}
 <button class="outline" data-action="verify" data-id="${e.id}">核验</button><button class="outline" data-action="history" data-id="${e.id}">修改记录</button></div>
 <label>上传附件 <input type="file" data-upload="file" data-id="${e.id}"></label>　<label>上传封面 <input type="file" accept=".png,.jpg,.jpeg,.webp" data-upload="cover" data-id="${e.id}"></label></article>`).join(''):'<div class="empty">暂无赛事，请新增或导入。</div>';
}
function edit(e={}){
 editing=e.id||null;$('#editTitle').textContent=editing?'编辑赛事':'新增赛事';
 const choices={category:meta.categories,scope:meta.scopes,source_type:meta.sourceTypes,level:meta.levels};
 const dates=['signup_start','signup_end','preliminary','semifinal','final'];
 $('#fields').innerHTML=Object.entries(labels).map(([k,l])=>{
 const req=['code','title','category','scope','source_name','source_type'].includes(k);
 const input=choices[k]?`<select name="${k}" ${req?'required':''}><option value="">请选择</option>${choices[k].map(v=>`<option ${e[k]===v?'selected':''}>${esc(v)}</option>`).join('')}</select>`:['description','intro','awards'].includes(k)?`<textarea name="${k}">${esc(e[k])}</textarea>`:`<input name="${k}" type="${dates.includes(k)?'date':'text'}" value="${esc(e[k])}" ${req?'required':''}>`;
 return `<label>${l}${req?' *':''}${input}</label>`;
 }).join('');
 $('#editor').classList.remove('hidden');$('#editor').scrollIntoView({behavior:'smooth'});
}
$('#new').onclick=run(()=>edit());$('#cancel').onclick=()=>$('#editor').classList.add('hidden');
$('#editForm').onsubmit=run(async e=>{e.preventDefault();const v=Object.fromEntries(new FormData(e.target));v.actor=actor();if(editing)v.id=editing;await request('/api/manage/events',v);$('#editor').classList.add('hidden');message('已保存');await refresh();});
$('#records').onclick=run(async e=>{
 const b=e.target.closest('[data-action]');if(!b)return;
 const id=Number(b.dataset.id),action=b.dataset.action;
 if(action==='edit') return edit(records.find(r=>r.id===id));
 if(action==='history'){
 const rows=await request('/api/manage/'+id+'/history');$('#history').innerHTML='<h3>修改记录</h3>'+rows.map(r=>`<div class="row">${esc(r.created_at)} · ${esc(r.actor)} · ${esc(r.action)}</div>`).join('');$('#history').classList.remove('hidden');$('#history').scrollIntoView();return;
 }
 const name=actor();
 if(action==='verify'){
 const result=confirm('是否确认该赛事已完成官方来源核验？取消将标记为待核实。')?'verified':'pending';
 await request('/api/manage/'+id+'/verify',{reviewer:name,result});
 }else if(action==='delete'){
 if(!confirm('确定删除这条草稿？'))return;await request('/api/manage/'+id+'/delete',{actor:name});
 }else await request('/api/manage/'+id+'/state',{state:action,actor:name});
 message('操作完成');await refresh();
});
$('#records').onchange=run(async e=>{
 const f=e.target;if(!f.dataset.upload||!f.files[0])return;actor();
 const file=f.files[0],id=f.dataset.id;
 await request('/api/manage/'+id+'/file?name='+encodeURIComponent(file.name)+'&cover='+(f.dataset.upload==='cover'?'1':'0'),file,true);message('上传完成');await refresh();
});
$('#excel').onchange=run(async e=>{
 if(!e.target.files[0])return;
 previewRows=await request('/api/manage/preview',e.target.files[0],true);
 const bad=previewRows.filter(r=>r.errors.length).length;
 $('#preview').innerHTML=`<h3>导入预览</h3><p>共 ${previewRows.length} 行，${bad} 行存在错误。</p><div>${previewRows.map(r=>`<div class="row"><span>第 ${r.row} 行</span><b>${esc(r.values.title||'未填写名称')}</b><span class="${r.errors.length?'error':''}">${esc(r.errors.join('；')||'可导入')}</span></div>`).join('')}</div><div class="actions"><button id="confirmImport" class="primary">确认导入</button><button id="report" class="outline">下载错误报告</button><button id="closePreview" class="outline">取消</button></div>`;
 $('#preview').classList.remove('hidden');
 $('#closePreview').onclick=()=>{$('#preview').classList.add('hidden');e.target.value='';};
 $('#report').onclick=()=>report(previewRows.filter(r=>r.errors.length));
 $('#confirmImport').onclick=run(async()=>{
 actor();const r=await request('/api/manage/import',previewRows.map(x=>x.values));
 $('#preview').classList.add('hidden');e.target.value='';message('导入成功 '+r.success+' 条，失败 '+r.failed+' 条');
 if(r.failed){const b=document.createElement('button');b.className='outline';b.textContent='下载错误报告';b.onclick=()=>report(r.errors);$('#message').append(' ',b);}
 await refresh();
 });
});
function report(rows){
 const quote=v=>'"'+String(v??'').replaceAll('"','""')+'"';
 const csv='\ufeff'+[['行号','赛事编号','赛事名称','错误'],...rows.map(r=>[r.row,r.values.code,r.values.title,r.errors.join('；')])].map(r=>r.map(quote).join(',')).join('\r\n');
 const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='导入错误报告.csv';a.click();URL.revokeObjectURL(url);
}
(async()=>{meta=await request('/api/meta');await refresh();})().catch(e=>message(e.message,true));
