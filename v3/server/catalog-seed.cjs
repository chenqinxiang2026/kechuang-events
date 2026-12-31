// 2023 竞赛目录种子导入：服务启动时幂等执行。
// 数据来源：中国高等教育学会《全国普通高校大学生竞赛分析报告》竞赛目录（2023），
// 由钦响上传的 PDF 提取（类别、竞赛名、官网、主办单位、备注）。
// 目录未给出报名/赛程时间，因此不写入任何日期，公开状态按现有机制显示“待核实”，
// 以各赛事官网当届通知为准。按 code 或标题去重，只补缺失，不覆盖已有人工数据。
const { db, tx, v2 } = require('./db.cjs');
const catalog = require('./catalog2023.json');

const SOURCE_NAME = '中国高等教育学会《全国普通高校大学生竞赛分析报告》竞赛目录（2023）';
const ACTOR = '2023竞赛目录导入';

function todayCN() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
}

function seedCatalog2023() {
  const categoryId = Object.fromEntries(db.prepare('SELECT id,name FROM categories').all().map(r => [r.name, r.id]));
  const byCode = db.prepare('SELECT id FROM events WHERE code=?');
  const byTitle = db.prepare('SELECT id FROM events WHERE title=?');
  const findSource = db.prepare('SELECT id FROM sources WHERE name=? AND url IS ? AND type=?');
  const insSource = db.prepare('INSERT INTO sources(name,url,type) VALUES (?,?,?)');
  const insEvent = db.prepare(`INSERT INTO events(
    code,title,category_id,source_id,scope,level,intro,description,organizer,
    registration_method,registration_url,notice_url,publication,verification,verified_at,created_by,reviewed_by,content_section)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insSchedule = db.prepare('INSERT OR IGNORE INTO schedules(event_id,kind,date) VALUES (?,?,NULL)');
  const insOps = db.prepare(`INSERT OR IGNORE INTO event_operations(event_id,school_id,college_id,ownership,visibility)
    VALUES (?,(SELECT id FROM schools WHERE is_default=1 ORDER BY id LIMIT 1),NULL,'national','public')`);
  const insSettings = db.prepare(`INSERT OR IGNORE INTO event_settings(event_id,signup_mode,external_url,instructions)
    VALUES (?,'external',?,?)`);
  const insVerification = db.prepare('INSERT INTO verification_records(event_id,reviewer,result,note) VALUES (?,?,?,?)');

  let inserted = 0;
  let skipped = 0;
  tx(() => {
    // 公开列表按 id 倒序，倒序插入使大厅按目录原顺序展示
    for (const e of [...catalog.events].reverse()) {
      if (!categoryId[e.category]) throw new Error(`目录种子分类不存在：${e.category}（${e.title}）`);
      if (byCode.get(e.code) || byTitle.get(e.title)) { skipped += 1; continue; }
      const sourceType = '其他可靠公开来源';
      let sourceId = (findSource.get(SOURCE_NAME, e.official_url, sourceType) || {}).id;
      if (!sourceId) sourceId = Number(insSource.run(SOURCE_NAME, e.official_url, sourceType).lastInsertRowid);
      const intro = `《全国普通高校大学生竞赛分析报告》竞赛目录（2023）· ${e.catalog_category}。报名时间待核实，以赛事官网当届通知为准。`;
      const description = [
        `目录类别：${e.catalog_category}`,
        e.remark ? `目录备注：${e.remark}` : '',
        '本条目由2023年竞赛目录导入，目录未给出报名与赛程时间；具体安排以赛事官网当届通知为准。'
      ].filter(Boolean).join('\n');
      const id = Number(insEvent.run(
        e.code, e.title, categoryId[e.category], sourceId, e.scope || '全国', e.level || '国家级',
        intro, description, e.organizer || null,
        '官网报名（以当届通知为准）', e.official_url, e.official_url,
        'published', 'verified', todayCN(), ACTOR, ACTOR, 'current'
      ).lastInsertRowid);
      for (const kind of v2.kinds) insSchedule.run(id, kind);
      insOps.run(id);
      insSettings.run(id, e.official_url, '报名时间待核实，请前往赛事官网查看当届通知后报名。');
      insVerification.run(id, ACTOR, 'verified', '按2023年竞赛目录核对竞赛名称、官网与主办单位；报名时间目录未给出，标待核实。');
      v2.revision(id, ACTOR, 'catalog2023_import');
      inserted += 1;
    }
  });
  return { total: catalog.events.length, inserted, skipped };
}

module.exports = { seedCatalog2023, catalog, SOURCE_NAME };
