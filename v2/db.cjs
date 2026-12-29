const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const categories = ['人工智能与大数据','计算机与软件开发','电子信息与通信工程','数学建模与统计分析','机器人与智能制造','创新创业与商业策划','电子商务与数字营销','设计艺术与广告创意','机械工程与工业设计','外语与国际交流','财经与管理','职业技能与综合素质','生命科学与医学','文化创意与社会实践','其他综合类竞赛'];
const dbPath = process.env.EVENT_DB || path.join(__dirname,'data','events.sqlite');
if(dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath),{recursive:true});
const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS categories(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS sources(id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT, type TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, title TEXT NOT NULL, category_id INTEGER NOT NULL REFERENCES categories(id), source_id INTEGER NOT NULL REFERENCES sources(id), scope TEXT NOT NULL, level TEXT, intro TEXT, description TEXT, organizer TEXT, host TEXT, coorganizer TEXT, audience TEXT, majors TEXT, grades TEXT, team_rule TEXT, team_size TEXT, advisor TEXT, place TEXT, registration_method TEXT, registration_url TEXT, notice_url TEXT, awards TEXT, contact TEXT, cover TEXT, publication TEXT NOT NULL DEFAULT 'draft', verification TEXT NOT NULL DEFAULT 'pending', verified_at TEXT, created_by TEXT NOT NULL, reviewed_by TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS schedules(id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id), kind TEXT NOT NULL, date TEXT, UNIQUE(event_id,kind));
CREATE TABLE IF NOT EXISTS attachments(id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id), name TEXT NOT NULL, path TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS verification_records(id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id), reviewer TEXT NOT NULL, result TEXT NOT NULL, note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS revisions(id INTEGER PRIMARY KEY, event_id INTEGER NOT NULL REFERENCES events(id), actor TEXT NOT NULL, action TEXT NOT NULL, snapshot TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS import_jobs(id INTEGER PRIMARY KEY, actor TEXT NOT NULL, status TEXT NOT NULL, result TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS operation_log(id INTEGER PRIMARY KEY, event_id INTEGER, actor TEXT NOT NULL, action TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS highlights(id INTEGER PRIMARY KEY, title TEXT NOT NULL, award TEXT NOT NULL, source_url TEXT NOT NULL, event_id INTEGER REFERENCES events(id));
CREATE VIEW IF NOT EXISTS national_events AS SELECT * FROM events WHERE scope IN ('全国','广东省');
CREATE VIEW IF NOT EXISTS campus_events AS SELECT * FROM events WHERE scope='校内';
INSERT OR IGNORE INTO migrations VALUES(1);`);
for(const name of categories) db.prepare('INSERT OR IGNORE INTO categories(name) VALUES (?)').run(name);
const fields = ['code','title','scope','level','intro','description','organizer','host','coorganizer','audience','majors','grades','team_rule','team_size','advisor','place','registration_method','registration_url','notice_url','awards','contact','cover'];
const kinds = ['signup_start','signup_end','preliminary','semifinal','final'];
const scopes = ['全国','广东省','校内'];
const sourceTypes = ['官方赛事网站','主办单位官方网站','政府或教育主管部门网站','学校官方通知','学院提交','工作人员人工录入','其他可靠公开来源'];
function validate(v){
 const errors=[];
 for(const k of ['code','title','category','scope','source_name','source_type']) if(!String(v[k]||'').trim()) errors.push(k+' 为必填项');
 if(v.category && !categories.includes(v.category)) errors.push('分类不存在');
 if(v.scope && !scopes.includes(v.scope)) errors.push('来源范围无效');
 if(v.source_type && !sourceTypes.includes(v.source_type)) errors.push('来源类型无效');
 for(const k of kinds) if(v[k] && (!/^\d{4}-\d{2}-\d{2}$/.test(v[k]) || !Number.isFinite(Date.parse(v[k])) || new Date(v[k]).toISOString().slice(0,10)!==v[k])) errors.push(k+' 日期无效');
 if(v.signup_start && v.signup_end && v.signup_start>v.signup_end) errors.push('报名开始晚于截止');
 return errors;
}
function getEvent(id){
 const e=db.prepare('SELECT e.*, c.name category,s.name source_name,s.url source_url,s.type source_type FROM events e JOIN categories c ON c.id=e.category_id JOIN sources s ON s.id=e.source_id WHERE e.id=?').get(id);
 if(!e) return null;
 for(const s of db.prepare('SELECT kind,date FROM schedules WHERE event_id=?').all(id)) e[s.kind]=s.date;
 e.attachments=db.prepare('SELECT * FROM attachments WHERE event_id=?').all(id);
 return e;
}
function log(id,actor,action){db.prepare('INSERT INTO operation_log(event_id,actor,action) VALUES (?,?,?)').run(id,actor,action);}
function revision(id,actor,action){db.prepare('INSERT INTO revisions(event_id,actor,action,snapshot) VALUES (?,?,?,?)').run(id,actor,action,JSON.stringify(getEvent(id)));log(id,actor,action);}
function save(v,actor,id,restoreId){
 const errors=validate(v); if(errors.length) throw Error(errors.join('；'));
 db.exec('BEGIN');
 try{
 const category=db.prepare('SELECT id FROM categories WHERE name=?').get(v.category).id;
 const source=db.prepare('SELECT id FROM sources WHERE name=? AND url IS ? AND type=?').get(v.source_name,v.source_url||null,v.source_type)?.id ?? db.prepare('INSERT INTO sources(name,url,type) VALUES (?,?,?)').run(v.source_name,v.source_url||null,v.source_type).lastInsertRowid;
 const values=fields.map(k=>v[k]||null);
 if(id){if(!getEvent(id)) throw Error('赛事不存在'); db.prepare(`UPDATE events SET ${fields.map(k=>k+'=?').join(',')},category_id=?,source_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(...values,category,source,id);}
 else{
 const columns=[...fields,'category_id','source_id','created_by'],args=[...values,category,source,actor];
 if(restoreId){columns.unshift('id');args.unshift(restoreId);}
 id=Number(db.prepare(`INSERT INTO events(${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`).run(...args).lastInsertRowid);
 }
 for(const k of kinds) db.prepare('INSERT INTO schedules(event_id,kind,date) VALUES (?,?,?) ON CONFLICT(event_id,kind) DO UPDATE SET date=excluded.date').run(id,k,v[k]||null);
 revision(id,actor,'save'); db.exec('COMMIT'); return id;
 }catch(e){db.exec('ROLLBACK');throw e;}
}
function transition(id,state,actor){
 if(!['draft','published','offline','archived'].includes(state)) throw Error('状态无效');
 if(!getEvent(id)) throw Error('赛事不存在');
 db.prepare('UPDATE events SET publication=?,updated_at=CURRENT_TIMESTAMP WHERE id=?').run(state,id);revision(id,actor,state);
}
module.exports={db,categories,scopes,sourceTypes,fields,kinds,validate,getEvent,save,transition,revision,log};
