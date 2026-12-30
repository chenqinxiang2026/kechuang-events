// V3.0 角色、权限与状态常量（后端与种子数据共用）
const ROLES = [
  { code: 'student', name: '学生', description: '浏览赛事、报名参赛、组建团队、申请指导、申报获奖' },
  { code: 'teacher', name: '指导教师', description: '接收指导邀请、发布指导意见、查看备赛进度与材料' },
  { code: 'college_admin', name: '学院赛事管理员', description: '审核本学院报名、核验本学院获奖' },
  { code: 'center_staff', name: '赛事中心工作人员', description: '审核全部报名、导出数据、配置赛事报名、核验获奖' },
  { code: 'center_director', name: '赛事中心负责人', description: '工作人员全部权限 + 角色审核 + 审计日志' },
  { code: 'super_admin', name: '超级管理员', description: '用户管理、全部权限与审计' }
];

const PERMISSIONS = [
  ['profile.view', '查看本人资料'],
  ['profile.edit', '修改本人资料'],
  ['event.view', '浏览已发布赛事'],
  ['favorite.manage', '管理收藏'],
  ['registration.apply', '站内报名与外部报名登记'],
  ['team.manage', '创建与管理团队'],
  ['guidance.request', '向教师发起指导申请'],
  ['guidance.give', '以指导教师身份处理指导'],
  ['guidance.view', '查看获授权的指导记录'],
  ['registration.review', '审核报名'],
  ['registration.export', '导出报名数据'],
  ['award.submit', '申报本人获奖'],
  ['award.verify', '核验获奖'],
  ['dashboard.view', '查看管理工作台数据'],
  ['event.config', '配置赛事报名设置与时间变更通知'],
  ['notification.view', '查看本人消息通知'],
  ['notification.settings', '管理本人通知设置'],
  ['role.apply', '申请其他角色'],
  ['role.review', '审核角色申请'],
  ['user.manage', '管理用户账户'],
  ['audit.view', '查看审计日志']
];

const ROLE_PERMISSIONS = {
  student: ['profile.view', 'profile.edit', 'event.view', 'favorite.manage', 'registration.apply', 'team.manage',
    'guidance.request', 'guidance.view', 'award.submit', 'notification.view', 'notification.settings', 'role.apply'],
  teacher: ['profile.view', 'profile.edit', 'event.view', 'favorite.manage', 'guidance.give', 'guidance.view',
    'notification.view', 'notification.settings', 'role.apply'],
  college_admin: ['profile.view', 'profile.edit', 'event.view', 'registration.review', 'registration.export',
    'award.verify', 'dashboard.view', 'notification.view', 'notification.settings', 'audit.view', 'role.apply'],
  center_staff: ['profile.view', 'profile.edit', 'event.view', 'registration.review', 'registration.export',
    'award.verify', 'dashboard.view', 'event.config', 'notification.view', 'notification.settings', 'role.apply'],
  center_director: ['profile.view', 'profile.edit', 'event.view', 'registration.review', 'registration.export',
    'award.verify', 'dashboard.view', 'event.config', 'notification.view', 'notification.settings',
    'role.review', 'audit.view', 'role.apply'],
  super_admin: PERMISSIONS.map(p => p[0])
};

// 报名状态。中文名用于界面与导出；外部官方报名只有 draft（站内登记）与 completed（本人确认已在官网完成）。
const REG_STATUS = {
  draft: '草稿',
  pending_submit: '待提交',
  pending_review: '待审核',
  approved: '审核通过',
  returned: '审核退回',
  cancelled: '已取消',
  completed: '已完成'
};

// 允许的状态迁移：动作 -> [来源状态] -> 目标状态
const REG_TRANSITIONS = {
  submit: { draft: 'pending_review', pending_submit: 'pending_review', returned: 'pending_review' },
  start_review: { pending_review: 'pending_review' },
  approve: { pending_review: 'approved' },
  return: { pending_review: 'returned' },
  complete: { approved: 'completed' },
  cancel: { draft: 'cancelled', pending_submit: 'cancelled', pending_review: 'cancelled', returned: 'cancelled' },
  confirm_external: { draft: 'completed' }
};

const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'email', 'phone', 'checkbox'];
const FIELD_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
const SIGNUP_MODES = ['internal', 'external', 'both'];

const VERIFY_PURPOSES = ['register', 'login', 'reset_password', 'change_email'];
const CODE_TTL_SECONDS = 300;          // 验证码 5 分钟有效
const CODE_MAX_ATTEMPTS = 5;           // 单个验证码最多尝试 5 次
const CODE_EMAIL_COOLDOWN = 60;        // 同邮箱同用途 60 秒冷却
const CODE_EMAIL_HOURLY = 5;           // 同邮箱每小时最多 5 次
const CODE_EMAIL_DAILY = 10;           // 同邮箱每天最多 10 次
const CODE_IP_HOURLY = Number(process.env.CODE_IP_HOURLY_LIMIT || 20); // 同 IP 每小时最多 20 次（测试可通过环境变量覆盖）
const LOGIN_MAX_FAILS = 5;             // 连续 5 次密码错误锁定
const LOGIN_LOCK_MINUTES = 15;         // 锁定 15 分钟
const SESSION_DAYS = 7;

const NOTIFY_TYPES = {
  welcome: { setting: null, email: false },
  abnormal_login: { setting: 'system_alert', email: true },
  password_changed: { setting: 'system_alert', email: true },
  email_changed: { setting: 'system_alert', email: true },
  registration_submitted: { setting: 'review_result', email: false },
  registration_result: { setting: 'review_result', email: true },
  registration_status: { setting: 'review_result', email: false },
  team_invitation: { setting: 'invitation', email: true },
  team_event: { setting: 'invitation', email: false },
  guidance_request: { setting: 'guidance', email: true },
  guidance_result: { setting: 'guidance', email: true },
  guidance_record: { setting: 'guidance', email: false },
  award_result: { setting: 'review_result', email: true },
  role_result: { setting: 'system_alert', email: false },
  deadline_reminder: { setting: 'deadline_reminder', email: true },
  event_changed: { setting: 'deadline_reminder', email: true }
};

module.exports = {
  ROLES, PERMISSIONS, ROLE_PERMISSIONS, REG_STATUS, REG_TRANSITIONS, FIELD_TYPES, FIELD_KEY_RE,
  SIGNUP_MODES, VERIFY_PURPOSES, CODE_TTL_SECONDS, CODE_MAX_ATTEMPTS, CODE_EMAIL_COOLDOWN,
  CODE_EMAIL_HOURLY, CODE_EMAIL_DAILY, CODE_IP_HOURLY, LOGIN_MAX_FAILS, LOGIN_LOCK_MINUTES,
  SESSION_DAYS, NOTIFY_TYPES
};