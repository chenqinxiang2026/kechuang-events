const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const {db,categories,scopes,sourceTypes,getEvent,save,transition,revision,log}=require('./db.cjs');
const {template,exportBook,preview,commit}=require('./sheets.cjs');
const root=__dirname, files=path.join(root,'data','uploads');
fs.mkdirSync(files,{recursive:true});
function status(e){
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());
 if(!e.signup_start && !e.signup_end) return '待核实';
 if(e.signup_end && e.signup_end<today) return '已截止';
 if(e.signup_start && e.signup_start>today) return '即将开始';
 return e.signup_start && e.signup_end?'报名中':'待核实';
}
function list(q,admin=false){
 const clauses=admin?['1=1']:["e.publication='published'"],args=[];
 if(q.get('q')){clauses.push("(instr(lower(coalesce(e.title,'')),lower(?)) OR instr(lower(coalesce(e.organizer,'')),lower(?)) OR instr(lower(coalesce(e.host,'')),lower(?)))");args.push(...Array(3).fill(q.get('q')));}
 for(const [key,col] of [['category','c.name'],['level','e.level'],['scope','e.scope']]) if(q.get(key)){clauses.push(col+'=?');args.push(q.get(key));}
 let rows=db.prepare('SELECT e.id FROM events e JOIN categories c ON c.id=e.category_id WHERE '+clauses.join(' AND ')+' ORDER BY e.created_at DESC,e.id DESC').all(...args).map(r=>getEvent(r.id));
 rows=rows.map(e=>({...e,status:status(e)}));
 const kw=(q.get('q')||'').toLowerCase();
 rows=rows.filter(e=>(!kw || [e.title,e.organizer,e.host].some(v=>v?.toLowerCase().includes(kw))) &&
 ['category','level','scope','status'].every(k=>!q.get(k)||e[k]===q.get(k)) &&
 (!q.get('year') || (e.signup_start||e.signup_end||e.created_at).slice(0,4)===q.get('year')));
 if(q.get('sort')==='deadline') rows.sort((a,b)=>(a.signup_end||'9999').localeCompare(b.signup_end||'9999'));
 return rows;
}
async function body(req){
 let chunks=[],size=0;
 for await(const c of req){size+=c.length;if(size>15*1024*1024) throw Error('文件过大');chunks.push(c);}
 return Buffer.concat(chunks);
}
const send=(res,data,code=200)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
const server=http.createServer(async(req,res)=>{
 try{
 const u=new URL(req.url,'http://localhost'), p=u.pathname, q=u.searchParams;
 if(req.method==='GET' && p==='/api/meta') return send(res,{categories,scopes,sourceTypes,levels:['国家级','国际','省级','校级','院级','其他']});
 if(req.method==='GET' && p==='/api/events') return send(res,list(q));
 if(req.method==='GET' && p==='/api/highlights') return send(res,db.prepare("SELECT h.* FROM highlights h JOIN events e ON e.id=h.event_id WHERE e.publication='published'").all());
 if(req.method==='GET' && /^\/api\/events\/\d+$/.test(p)){
 const e=getEvent(Number(p.split('/').pop()));
 return e && e.publication==='published'?send(res,{...e,status:status(e)}):send(res,{error:'赛事不存在'},404);
 }
 // The management interface runs on the local machine only.
 if(req.method==='GET' && p==='/api/manage/events') return send(res,list(q,true));
 if(req.method==='POST' && p==='/api/manage/events'){
 const v=JSON.parse((await body(req)).toString());return send(res,{id:save(v,v.actor||'本地管理员',v.id)});
 }
 if(req.method==='POST' && /^\/api\/manage\/\d+\/state$/.test(p)){
 const v=JSON.parse((await body(req)).toString());transition(Number(p.split('/')[3]),v.state,v.actor||'本地管理员');return send(res,{ok:true});
 }
 if(req.method==='POST' && /^\/api\/manage\/\d+\/delete$/.test(p)){
 const id=Number(p.split('/')[3]), e=getEvent(id);if(!e||e.publication!=='draft') throw Error('仅可删除草稿');
 const v=JSON.parse((await body(req)).toString());
 db.exec('BEGIN');try{for(const t of ['schedules','attachments','verification_records','revisions','highlights']) db.prepare('DELETE FROM '+t+' WHERE event_id=?').run(id);db.prepare('DELETE FROM events WHERE id=?').run(id);log(id,v.actor||'本地管理员','delete');db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}return send(res,{ok:true});
 }
 if(req.method==='POST' && /^\/api\/manage\/\d+\/verify$/.test(p)){
 const id=Number(p.split('/')[3]),v=JSON.parse((await body(req)).toString());if(!getEvent(id)||!v.reviewer||!['verified','pending'].includes(v.result)) throw Error('核验信息不完整');
 db.prepare('INSERT INTO verification_records(event_id,reviewer,result,note) VALUES (?,?,?,?)').run(id,v.reviewer,v.result,v.note||'');
 db.prepare('UPDATE events SET verification=?,verified_at=CURRENT_TIMESTAMP,reviewed_by=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(v.result,v.reviewer,id);revision(id,v.reviewer,'verify');return send(res,{ok:true});
 }
 if(req.method==='GET' && /^\/api\/manage\/\d+\/history$/.test(p)) return send(res,db.prepare('SELECT * FROM revisions WHERE event_id=? ORDER BY id DESC').all(Number(p.split('/')[3])));
 if(req.method==='POST' && /^\/api\/manage\/\d+\/file$/.test(p)){
 const id=Number(p.split('/')[3]),name=path.basename(q.get('name')||'');if(!getEvent(id)||!name) throw Error('附件信息无效');
 const data=await body(req),file=require('node:crypto').randomUUID()+path.extname(name);
 fs.writeFileSync(path.join(files,file),data);
 if(q.get('cover')==='1'){
 db.prepare('UPDATE events SET cover=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run('/files/'+file,id);
 db.prepare('INSERT INTO attachments(event_id,name,path) VALUES (?,?,?)').run(id,name,file);
 revision(id,'本地管理员','cover');return send(res,{ok:true});
 }
 db.prepare('INSERT INTO attachments(event_id,name,path) VALUES (?,?,?)').run(id,name,file);revision(id,'本地管理员','attachment');return send(res,{ok:true});
 }
 if(req.method==='GET' && /^\/files\/[a-zA-Z0-9.-]+$/.test(p)){
 const file=p.slice(7),a=db.prepare("SELECT a.name FROM attachments a JOIN events e ON e.id=a.event_id WHERE a.path=? AND e.publication='published'").get(file);
 if(!a) return send(res,{error:'附件不存在'},404);
 const imageTypes={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'};
 const mime=imageTypes[path.extname(file).toLowerCase()];
 res.writeHead(200,mime?{'Content-Type':mime}:{'Content-Type':'application/octet-stream','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(a.name)});return fs.createReadStream(path.join(files,file)).pipe(res);
 }
 if(req.method==='GET' && ['/api/manage/template','/api/manage/export'].includes(p)){
 const bytes=p.endsWith('template')?await template():await exportBook(list(q,true));
 res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename=events.xlsx'});return res.end(bytes);
 }
 if(req.method==='POST' && p==='/api/manage/preview') return send(res,await preview(await body(req)));
 if(req.method==='POST' && p==='/api/manage/import') return send(res,commit(JSON.parse((await body(req)).toString())));
 const assets={'/':'public/index.html','/app.js':'public/app.js','/style.css':'public/style.css','/manage':'public/manage.html','/manage.js':'public/manage.js','/detail':'public/index.html','/emblem.webp':'public/emblem.webp'};
 if(req.method==='GET' && assets[p]){
 const file=assets[p],ext=path.extname(file);res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'text/javascript','.css':'text/css','.webp':'image/webp'})[ext]+(ext==='.webp'?'':'; charset=utf-8')});return fs.createReadStream(path.join(root,file)).pipe(res);
 }
 send(res,{error:'未找到'},404);
 }catch(e){send(res,{error:e.message},400);}
});
if(require.main===module) server.listen(Number(process.env.PORT||3000),'127.0.0.1',()=>console.log('本地赛事中心 http://127.0.0.1:'+server.address().port));
module.exports={server,list,status};
