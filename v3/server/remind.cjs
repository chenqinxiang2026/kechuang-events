// 报名截止提醒任务：可配置为系统计划任务每日运行一次；也可由有权限的管理员在页面/接口触发
const { db } = require('./db.cjs');
const RG = require('./registrations.cjs');
const NT = require('./notify.cjs');

(async () => {
  const days = Number(process.argv[2] || process.env.REMIND_DAYS || 3);
  const r = RG.sendDeadlineReminders(days);
  await NT.waitForEmails();
  console.log(`截止提醒完成：扫描 ${r.events} 个临近截止赛事，发送 ${r.sent} 条站内提醒（同时按用户设置发送邮件）。`);
  db.close();
})();