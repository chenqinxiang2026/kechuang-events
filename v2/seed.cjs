// 公开来源整理，保留待核实状态。缺失的赛程与条件留空。
const {db,save,transition}=require('./db.cjs');
const entries=[
 {code:'PUB-MCM',title:'全国大学生数学建模竞赛',category:'数学建模与统计分析',scope:'全国',level:'国家级',organizer:'中国工业与应用数学学会',source_name:'全国大学生数学建模竞赛官网',source_url:'https://www.mcm.edu.cn/index_cn.html',source_type:'官方赛事网站'},
 {code:'PUB-COMP-DESIGN',title:'中国大学生计算机设计大赛',category:'计算机与软件开发',scope:'全国',level:'国家级',source_name:'中国大学生计算机设计大赛官网',source_url:'https://jsjds.blcu.edu.cn/',source_type:'官方赛事网站'},
 {code:'GD-2025-HUM',title:'广东省2025年大学生新文科实践创新大赛',category:'文化创意与社会实践',scope:'广东省',level:'省级',source_name:'广东科技学院创新创业学院项目推荐公示',source_url:'https://www.gdust.edu.cn/cxcy/cxcy/20250929/5517.html',source_type:'学校官方通知'},
 {code:'GKD-2025-NB',title:'第十届“南博杯”大学生创新创业大赛暨第十一届中国国际大学生创新大赛广东科技学院选拔赛',category:'创新创业与商业策划',scope:'校内',level:'校级',organizer:'广东科技学院',source_name:'广东科技学院2025年创新创业教育十件大事',source_url:'https://www.gdust.edu.cn/cxcy/cxcy/20260123/5532.html',source_type:'学校官方通知'}
];
const introductions={
 'PUB-MCM':'面向大学生的数学建模竞赛，创办于1992年。各届安排以竞赛官网通知为准。',
 'PUB-COMP-DESIGN':'面向高校学生的计算机设计赛事，具体赛项和参赛安排以大赛官网通知为准。',
 'GD-2025-HUM':'广东科技学院创新创业学院发布了该赛事的项目推荐公示。',
 'GKD-2025-NB':'广东科技学院于2025年举办的大学生创新创业赛事选拔活动。'
};
for(const e of entries){
 e.intro=introductions[e.code];
 if(db.prepare('SELECT id FROM events WHERE code=?').get(e.code)){
  db.prepare("UPDATE events SET intro=? WHERE code=? AND (intro IS NULL OR intro='')").run(e.intro,e.code);continue;
 }
 const id=save(e,'公开资料整理');transition(id,'published','公开资料整理');
}
const campus=db.prepare("SELECT id FROM events WHERE code='GKD-2025-NB'").get();
if(campus && !db.prepare('SELECT id FROM highlights WHERE title=? AND event_id=?').get('广州绿炎能源科技有限公司',campus.id)){
 db.prepare('INSERT INTO highlights(title,award,source_url,event_id) VALUES (?,?,?,?)').run('广州绿炎能源科技有限公司','高教赛道一等奖','https://www.gdust.edu.cn/cxcy/cxcy/20260123/5532.html',campus.id);
}
console.log('公开来源基础记录已整理，核验状态为待核实。');
