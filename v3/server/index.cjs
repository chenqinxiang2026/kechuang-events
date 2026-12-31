// V3.0 服务启动入口：默认 http://127.0.0.1:3100（可用 PORT / HOST 覆盖）
const { server } = require('./app.cjs');
const { db } = require('./db.cjs');
const mailer = require('./mailer.cjs');

// 启动时幂等导入 2023 竞赛目录（只补缺失、不覆盖已有数据）；失败不阻断服务启动
try {
  const r = require('./catalog-seed.cjs').seedCatalog2023();
  console.log(`[竞赛目录] 2023目录共 ${r.total} 项，本次新导入 ${r.inserted} 项，已存在跳过 ${r.skipped} 项`);
} catch (e) { console.error('[竞赛目录] 导入失败：', e.message); }

// 启动时幂等创建/恢复演示账号（普通学生角色，密码见 demo-seed.cjs）；失败不阻断服务启动
try {
  const d = require('./demo-seed.cjs').seedDemoAccount();
  console.log(`[演示账号] ${d.email}（${d.created ? '新建' : '已存在，密码已恢复'}，角色 ${d.roles.join(',')}）`);
} catch (e) { console.error('[演示账号] 创建失败：', e.message); }

const port = Number(process.env.PORT || 3100);
const host = process.env.HOST || '127.0.0.1';
server.listen(port, host, () => {
  console.log(`科创赛事中心 V8.0 已启动：http://${host}:${port}`);
  console.log(`门户首页：http://${host}:${port}/    工作台：http://${host}:${port}/space（学院工作台 /space#/college · 赛事中心驾驶舱 /space#/cockpit）`);
  console.log(`学校独立空间入口：http://${host}:${port}/s/<学校代码>    平台超级管理员后台：http://${host}:${port}/platform`);
  // 启动时执行一次到期任务：定时发布的学院赛事、定时发布的公告、到期的学校数据定时同步
  try { const n1 = require('./submissions.cjs').publishDue(null); const n2 = require('./announcements.cjs').publishDueAnnouncements(); if (n1 || n2) console.log(`[定时任务] 已发布到期学院赛事 ${n1} 项、到期公告 ${n2} 条`); } catch (e) { console.error('[定时任务] 启动扫描失败：', e.message); }
  try { const r = require('./platform.cjs').runDueSchedules(); if (r.ran) console.log(`[定时任务] 已执行到期数据同步任务 ${r.ran} 个`); } catch (e) { console.error('[定时任务] 数据同步扫描失败：', e.message); }
  // V7：每分钟检查一次学校数据定时同步任务
  setInterval(() => { try { require('./platform.cjs').runDueSchedules(); } catch (e) { /* ignore */ } }, 60_000).unref();
  if (!mailer.isConfigured()) console.log('[提示] SMTP 未配置：邮箱验证码与通知邮件无法发送，请按 v3/README.md 设置 SMTP_* 环境变量（或设置 MAIL_TRANSPORT=json 仅本地测试）。');
});
function shutdown() { try { db.close(); } catch {} server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1500).unref(); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);