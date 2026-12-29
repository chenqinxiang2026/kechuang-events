const Excel=require('exceljs');
const {db,fields,kinds,validate,save}=require('./db.cjs');
const columns=['code','title','category','scope','level','source_name','source_url','source_type',...fields.filter(k=>!['code','title','scope','level'].includes(k)),...kinds];
const labels={code:'赛事编号',title:'赛事名称',category:'赛事分类',scope:'来源范围',level:'赛事级别',source_name:'来源名称',source_url:'来源网址',source_type:'来源类型',intro:'简介',description:'详细介绍',organizer:'主办单位',host:'承办单位',coorganizer:'协办单位',audience:'参赛对象',majors:'专业限制',grades:'年级限制',team_rule:'参赛形式',team_size:'团队人数',advisor:'指导教师要求',place:'比赛地点',registration_method:'报名方式',registration_url:'报名链接',notice_url:'通知链接',awards:'奖项设置',contact:'联系方式',cover:'封面地址',signup_start:'报名开始',signup_end:'报名截止',preliminary:'初赛',semifinal:'复赛',final:'决赛'};
async function book(rows){
 const w=new Excel.Workbook(),s=w.addWorksheet('赛事');
 s.addRow(columns.map(k=>labels[k]||k));s.getRow(1).font={bold:true};
 s.columns.forEach(c=>{c.width=22;});
 for(const r of rows) s.addRow(columns.map(k=>r[k]||''));
 s.views=[{state:'frozen',ySplit:1}];
 return Buffer.from(await w.xlsx.writeBuffer());
}
const template=()=>book([]);
const exportBook=rows=>book(rows);
function inspect(rows){
 const seen=new Set(), titles=new Set();
 const existing=db.prepare('SELECT code,title FROM events').all();
 const codes=new Set(existing.map(e=>e.code)), names=new Set(existing.map(e=>e.title));
 return rows.map((v,i)=>{
 const errors=validate(v);
 if(codes.has(v.code)||seen.has(v.code)) errors.push('赛事编号重复');
 if(names.has(v.title)||titles.has(v.title)) errors.push('赛事名称重复');
 if(v.code) seen.add(v.code);if(v.title) titles.add(v.title);
 return {row:i+2,values:v,errors};
 });
}
async function preview(bytes){
 const w=new Excel.Workbook();await w.xlsx.load(bytes);
 const s=w.worksheets[0];if(!s) throw Error('工作表为空');
 const headers=s.getRow(1).values.slice(1).map(v=>String(v||''));
 const keys=headers.map(h=>columns.find(k=>labels[k]===h||k===h));
 for(const k of ['code','title','category','scope','source_name','source_type']) if(!keys.includes(k)) throw Error('缺少列 '+labels[k]);
 const rows=[];
 s.eachRow((r,n)=>{
 if(n===1) return;
 const v={};keys.forEach((k,i)=>{
 if(!k) return;let x=r.getCell(i+1).value;
 if(x instanceof Date) x=x.toISOString().slice(0,10);
 if(x && typeof x==='object') x=x.text||x.result||'';
 v[k]=String(x??'').trim();
 });
 if(Object.values(v).some(Boolean)) rows.push(v);
 });
 return inspect(rows);
}
function commit(input){
 if(!Array.isArray(input)||input.length>10000) throw Error('导入数据无效');
 const checks=inspect(input),errors=[];let success=0;
 for(const r of checks){
 if(r.errors.length){errors.push(r);continue;}
 try{save(r.values,'本地管理员');success++;}catch(e){errors.push({...r,errors:[e.message]});}
 }
 const result={success,failed:errors.length,errors};
 db.prepare('INSERT INTO import_jobs(actor,status,result) VALUES (?,?,?)').run('本地管理员','completed',JSON.stringify(result));
 return result;
}
module.exports={template,exportBook,preview,commit,inspect};
