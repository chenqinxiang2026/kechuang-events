const test=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const fs=require('node:fs');
const path=require('node:path');
process.env.EVENT_DB=':memory:';
const {server}=require('../server.cjs');
const {db,categories,sourceTypes}=require('../db.cjs');
const Excel=require('exceljs');
let base;
test.before(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.after(async()=>{await new Promise(r=>server.close(r));db.close();});
async function call(url,data,raw=false){
 const r=await fetch(base+url,data===undefined?{}:{method:'POST',body:raw?data:JSON.stringify(data)});
 return {status:r.status,data:await r.json()};
}
const sample={code:'TEST-001',title:'测试赛事',category:categories[0],scope:'全国',source_name:'测试来源',source_type:sourceTypes[0],organizer:'测试主办',signup_start:'2027-03-01',signup_end:'2027-03-20',actor:'测试人员'};
test('empty public catalog and metadata',async()=>{
 assert.equal((await call('/api/meta')).data.categories.length,15);
 assert.deepEqual((await call('/api/events')).data,[]);
 assert.equal((await fetch(base+'/')).status,200);
 assert.equal((await fetch(base+'/manage')).status,200);
});
test('draft, publish, search, verify, history and archive',async()=>{
 const created=await call('/api/manage/events',sample);assert.equal(created.status,200);
 const id=created.data.id;
 assert.equal((await call('/api/events')).data.length,0);
 await call('/api/manage/'+id+'/state',{state:'published',actor:'测试人员'});
 const found=(await call('/api/events?q=测试主办&category='+encodeURIComponent(categories[0]))).data;
 assert.equal(found.length,1);assert.equal(found[0].signup_end,'2027-03-20');
 await call('/api/manage/'+id+'/verify',{reviewer:'测试人员',result:'verified'});
 assert.equal((await call('/api/events/'+id)).data.verification,'verified');
 assert.ok((await call('/api/manage/'+id+'/history')).data.length>=3);
 await call('/api/manage/'+id+'/state',{state:'archived',actor:'测试人员'});
 assert.equal((await call('/api/events')).data.length,0);
});
test('validation and draft deletion',async()=>{
 assert.equal((await call('/api/manage/events',{...sample,signup_end:'2027-02-31'})).status,400);
 const id=(await call('/api/manage/events',{...sample,code:'TEST-002'})).data.id;
 assert.equal((await call('/api/manage/'+id+'/delete',{actor:'测试人员'})).status,200);
 assert.equal(db.prepare("SELECT count(*) n FROM operation_log WHERE event_id=? AND action='delete'").get(id).n,1);
});
test('Excel preview does not write, import handles errors and export works',async()=>{
 const template=await fetch(base+'/api/manage/template');
 const w=new Excel.Workbook();await w.xlsx.load(Buffer.from(await template.arrayBuffer()));
 const s=w.worksheets[0],header=s.getRow(1).values.slice(1);
 const row=header.map(h=>({'赛事编号':'XLS-001','赛事名称':'导入测试','赛事分类':categories[1],'来源范围':'校内','来源名称':'测试来源','来源类型':sourceTypes[3]})[h]||'');
 s.addRow(row);s.addRow(row);
 const bytes=await w.xlsx.writeBuffer();
 const before=db.prepare('SELECT count(*) n FROM events').get().n;
 const p=await call('/api/manage/preview',bytes,true);
 assert.equal(p.data.length,2);assert.ok(p.data[1].errors.length);
 assert.equal(db.prepare('SELECT count(*) n FROM events').get().n,before);
 const result=await call('/api/manage/import',p.data.map(r=>r.values));
 assert.equal(result.data.success,1);assert.equal(result.data.failed,1);
 assert.equal((await fetch(base+'/api/manage/export')).status,200);
});
