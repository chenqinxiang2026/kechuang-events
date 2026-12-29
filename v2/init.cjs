const fs=require('node:fs');
const path=require('node:path');
const file=process.env.EVENT_DB||path.join(__dirname,'data','events.sqlite');
if(file!==':memory:' && !fs.existsSync(file)){
 const root=path.resolve(__dirname,'..');
 const json=path.join(root,'events.json');
 const snapshot=fs.existsSync(json)?JSON.parse(fs.readFileSync(json,'utf8')).v2:null;
 if(snapshot?.events?.length){
  const {db,save,transition}=require('./db.cjs');
  const uploads=path.join(__dirname,'data','uploads');fs.mkdirSync(uploads,{recursive:true});
  for(const item of snapshot.events){
   const e={...item};
   if(e.cover?.startsWith('v2/public/published-files/')) e.cover='/files/'+path.basename(e.cover);
   const id=save(e,e.created_by||'快照恢复',null,e.id);transition(id,'published',e.created_by||'快照恢复');
   if(e.verification==='verified') db.prepare('UPDATE events SET verification=?,verified_at=?,reviewed_by=? WHERE id=?').run(e.verification,e.verified_at||null,e.reviewed_by||null,id);
   for(const a of e.attachments||[]){
    const src=path.join(__dirname,'public','published-files',a.path);
    if(fs.existsSync(src)){fs.copyFileSync(src,path.join(uploads,a.path));db.prepare('INSERT INTO attachments(event_id,name,path) VALUES (?,?,?)').run(id,a.name,a.path);}
   }
  }
  for(const h of snapshot.highlights||[]) db.prepare('INSERT INTO highlights(id,title,award,source_url,event_id) VALUES (?,?,?,?,?)').run(h.id,h.title,h.award,h.source_url,h.event_id);
 }else require('./seed.cjs');
}else require('./db.cjs');
