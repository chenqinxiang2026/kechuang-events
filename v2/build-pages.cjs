const fs=require('node:fs');
const path=require('node:path');
const {categories,scopes,sourceTypes,db}=require('./db.cjs');
const {list}=require('./server.cjs');
const root=path.resolve(__dirname,'..');
const jsonPath=path.join(root,'events.json');
const data=JSON.parse(fs.readFileSync(jsonPath,'utf8'));
const out=path.join(__dirname,'public','published-files');
const events=list(new URLSearchParams()).map(e=>{
 const copy={...e,attachments:e.attachments.map(a=>({name:a.name,path:a.path}))};
 for(const a of copy.attachments){
  const src=path.join(__dirname,'data','uploads',a.path);
  if(fs.existsSync(src)){fs.mkdirSync(out,{recursive:true});fs.copyFileSync(src,path.join(out,a.path));}
 }
 if(copy.cover?.startsWith('/files/')) copy.cover='v2/public/published-files/'+copy.cover.slice(7);
 return copy;
});
const highlights=db.prepare("SELECT h.* FROM highlights h JOIN events e ON e.id=h.event_id WHERE e.publication='published'").all();
data.v2={generated_at:new Date().toISOString(),meta:{categories,scopes,sourceTypes,levels:['国家级','国际','省级','校级','院级','其他']},events,highlights};
fs.writeFileSync(jsonPath,JSON.stringify(data,null,2)+'\n');
let html=fs.readFileSync(path.join(__dirname,'public','index.html'),'utf8');
html=html.replace('href="/style.css"','href="./v2/public/style.css"')
 .replace('src="/app.js"','src="./v2/public/app.js"')
 .replace('src="/emblem.webp"','src="./emblem.webp"')
 .replace('href="/"','href="./"')
 .replaceAll('href="/#','href="#')
 .replace('<a class="outline" href="/manage">本地管理</a>','<a class="outline" href="./legacy.html">原站与通知</a>')
 .replace('<head>','<head><script>window.PORTAL_STATIC=true;</script>')
 .replace('<title>','<link rel="icon" href="./emblem.webp" type="image/webp"><title>');
fs.writeFileSync(path.join(root,'index.html'),html);
console.log('已生成 GitHub Pages 快照，共 '+events.length+' 条公开赛事。');
db.close();
