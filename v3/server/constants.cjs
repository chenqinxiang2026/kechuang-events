// V3.0 / V5.0 角色、权限与状态常量（后端与种子数据共用）
// V5.0 在 V3.0 六角色基础上新增「学院负责人」「学院普通工作人员」两个角色，并扩充为分级 RBAC 权限目录（共 8 角色 / 43 权限）。
const ROLES = [
  { code: 'student', name: '学生', description: '查看赛事、报名参赛、管理个人团队、查看个人报名记录' },
  { code: 'teacher', name: '指导教师', description: '接收指导邀请、发布指导意见、查看备赛进度与材料' },
  { code: 'college_staff', name: '学院普通工作人员', description: '在授权学院内协助处理报名、获奖登记与学院通知' },
  { code: 'college_admin', name: '学院赛事管理员', description: '创建与管理本学院赛事并提交审核、管理本学院报名与获奖' },
  { code: 'college_leader', name: '学院负责人', description: '查看本学院数据、赛事、报名、获奖与管理报表，管理授权范围内的学院人员' },
  { code: 'center_staff', name: '赛事中心工作人员', description: '根据授权管理赛事、审核赛事信息、维护赛事公告、处理报名' },
  { code: 'center_director', name: '赛事中心负责人', description: '全校赛事总控、审核学院赛事、运营与统计、系统设置与审计' },
  { code: 'super_admin', name: '超级管理员', description: '系统级管理、学校组织与多租户、全局角色权限、系统配置与数据维护' },
  // ===== V7.0 平台运营与学校管理员 =====
  { code: 'platform_admin', name: '平台超级管理员', description: '平台运营后台：学校租户开通、软件授权、功能模块、域名、统一认证配置、数据同步与平台统计' },
  { code: 'school_admin', name: '学校管理员', description: '学校独立管理员后台：本校用户、学院、赛事、公告、统计、获奖、授权查看与学校品牌配置' }
];

// 权限目录：V3.0 原有 21 项 + V5.0 新增 22 项
const PERMISSIONS = [
  // ===== V3.0 =====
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
  ['audit.view', '查看审计日志'],
  // ===== V5.0 组织与分级权限 =====
  ['org.view', '查看学校组织架构'],
  ['org.manage', '管理学校组织架构（学院/专业/班级）'],
  ['school.manage', '管理学校（租户）信息'],
  ['college.overview', '查看学院工作台与概览'],
  ['college.event.manage', '创建/编辑学院赛事并提交审核'],
  ['college.people.manage', '管理学院人员与角色分配'],
  ['college.registration.manage', '管理学院报名'],
  ['college.award.manage', '学院获奖管理/初审'],
  ['college.notice.manage', '发布学院通知公告'],
  ['college.stats.view', '查看学院统计报表'],
  ['center.cockpit', '查看赛事中心管理驾驶舱'],
  ['event.review', '审核学院提交的赛事'],
  ['event.publish', '发布/撤销/归档赛事'],
  ['event.ops', '赛事运营（推荐/首页/标签/排序/备注）'],
  ['event.manage', '创建与维护全校赛事'],
  ['announcement.view', '查看公告通知'],
  ['announcement.manage', '管理全校公告'],
  ['award.school.review', '学校赛事中心终审获奖'],
  ['stats.view', '查看全校数据中心'],
  ['stats.export', '导出统计报表'],
  ['settings.manage', '管理系统设置'],
  ['tenant.manage', '管理多租户学校与授权部署'],
  // ===== V7.0 平台运营 / 租户授权 / 学校独立空间 =====
  ['platform.manage', '平台学校租户管理（创建/编辑/停用恢复/开通）'],
  ['platform.stats', '查看平台运营统计'],
  ['platform.settings', '管理平台全局设置'],
  ['license.manage', '软件授权管理（新增/编辑/延长/暂停/恢复/终止/导出）'],
  ['module.manage', '学校功能模块授权'],
  ['domain.manage', '学校访问域名管理'],
  ['authconfig.manage', '学校统一身份认证配置'],
  ['sync.manage', '学校数据同步中心'],
  ['school.settings', '管理本校配置（品牌/首页/公告分类/学校信息）'],
  ['school.license.view', '查看本校软件授权与功能模块']
];

const ROLE_PERMISSIONS = {
  student: ['profile.view', 'profile.edit', 'event.view', 'favorite.manage', 'registration.apply', 'team.manage',
    'guidance.request', 'guidance.view', 'award.submit', 'notification.view', 'notification.settings', 'role.apply', 'announcement.view'],
  teacher: ['profile.view', 'profile.edit', 'event.view', 'favorite.manage', 'guidance.give', 'guidance.view',
    'notification.view', 'notification.settings', 'role.apply', 'announcement.view'],
  college_staff: ['profile.view', 'profile.edit', 'event.view', 'notification.view', 'notification.settings', 'role.apply',
    'announcement.view', 'college.overview', 'college.registration.manage', 'college.award.manage', 'college.notice.manage'],
  college_admin: ['profile.view', 'profile.edit', 'event.view', 'notification.view', 'notification.settings', 'role.apply',
    'announcement.view', 'registration.review', 'registration.export', 'award.verify', 'dashboard.view',
    'college.overview', 'college.event.manage', 'college.registration.manage', 'college.award.manage',
    'college.notice.manage', 'college.stats.view'],
  college_leader: ['profile.view', 'profile.edit', 'event.view', 'notification.view', 'notification.settings', 'role.apply',
    'announcement.view', 'dashboard.view', 'college.overview', 'college.stats.view', 'college.people.manage', 'college.notice.manage'],
  center_staff: ['profile.view', 'profile.edit', 'event.view', 'notification.view', 'notification.settings', 'role.apply',
    'announcement.view', 'registration.review', 'registration.export', 'award.verify', 'award.school.review', 'dashboard.view',
    'event.config', 'event.review', 'event.publish', 'event.ops', 'event.manage', 'announcement.manage', 'org.view'],
  center_director: ['profile.view', 'profile.edit', 'event.view', 'notification.view', 'notification.settings', 'role.apply',
    'announcement.view', 'registration.review', 'registration.export', 'award.verify', 'award.school.review', 'dashboard.view',
    'event.config', 'event.review', 'event.publish', 'event.ops', 'event.manage', 'announcement.manage', 'org.view', 'org.manage',
    'center.cockpit', 'stats.view', 'stats.export', 'role.review', 'audit.view', 'settings.manage'],
  super_admin: PERMISSIONS.map(p => p[0]).filter(p => !p.startsWith('platform.') && !['license.manage', 'module.manage', 'domain.manage', 'authconfig.manage', 'sync.manage'].includes(p) && !['school.settings', 'school.license.view'].includes(p)),
  // V7.0：平台超级管理员仅负责平台级运营，不默认拥有任何学校内部业务数据权限
  platform_admin: ['platform.manage', 'platform.stats', 'platform.settings', 'license.manage', 'module.manage', 'domain.manage', 'authconfig.manage', 'sync.manage'],
  // V7.0：学校管理员负责本校日常全部业务与配置（不含平台级设置、不含系统备份设置）
  school_admin: [
    'profile.view', 'profile.edit', 'event.view', 'favorite.manage', 'notification.view', 'notification.settings', 'dashboard.view',
    'user.manage', 'role.review', 'audit.view', 'org.view', 'org.manage',
    'college.overview', 'college.event.manage', 'college.people.manage', 'college.registration.manage', 'college.award.manage', 'college.notice.manage', 'college.stats.view',
    'center.cockpit', 'event.review', 'event.publish', 'event.ops', 'event.manage', 'event.config',
    'registration.review', 'registration.export', 'award.verify', 'award.school.review', 'announcement.view', 'announcement.manage',
    'stats.view', 'stats.export', 'school.settings', 'school.license.view'
  ]
};

// 角色层级（用于首页默认入口与菜单优先顺序）
const ROLE_PRIORITY = ['platform_admin', 'super_admin', 'school_admin', 'center_director', 'center_staff', 'college_leader', 'college_admin', 'college_staff', 'teacher', 'student'];

// ===== V7.0 平台多高校：功能模块、授权、统一认证、数据同步 =====
const SCHOOL_MODULES = [
  ['events_hall', '赛事大厅'],
  ['national_events', '全国赛事库'],
  ['school_events', '校内赛事库'],
  ['email_login', '邮箱注册登录'],
  ['registration', '学生报名'],
  ['teams', '团队管理'],
  ['guidance', '教师指导'],
  ['ai_assistant', 'AI 赛事助手'],
  ['ai_prep', 'AI 备赛计划'],
  ['calendar', '赛事日历'],
  ['email_notify', '邮件提醒'],
  ['college_manage', '学院管理'],
  ['analytics', '数据统计'],
  ['awards', '获奖管理'],
  ['announcements', '学校公告'],
  ['files', '文件管理']
];
const SCHOOL_MODULE_CODES = SCHOOL_MODULES.map(m => m[0]);
const LICENSE_TYPES = { trial: '试用授权', standard: '标准授权', professional: '专业授权', custom: '定制授权' };
const LICENSE_STATUS = { pending: '待开通', active: '生效中', expiring: '即将到期', expired: '已到期', paused: '已暂停', terminated: '已终止' };
const AUTH_PROTOCOLS = { oidc: 'OIDC', oauth2: 'OAuth 2.0', saml2: 'SAML 2.0', cas: 'CAS' };
const SYNC_TYPES = {
  users: '用户信息同步', teachers: '教师信息同步', colleges: '学院信息同步', majors: '专业信息同步',
  classes: '班级信息同步', org: '组织架构更新', account_status: '账号状态同步'
};
const SCHOOL_ONBOARDING_STEPS = [
  ['school_created', '新建学校资料'], ['tenant_created', '创建学校租户'], ['admin_assigned', '分配学校管理员'],
  ['branding_configured', '设置学校基础配置'], ['entry_configured', '配置访问入口'], ['isolation_checked', '检查数据隔离'], ['completed', '完成开通']
];

// 校园组织成员类型
const ORG_MEMBER_TYPES = { leader: '学院负责人', admin: '学院赛事管理员', staff: '学院普通工作人员' };

// 学院赛事提交类型
const SUBMISSION_TYPES = {
  college_internal: '学院内部赛事',
  college_hosted: '学院承办赛事',
  school_level_apply: '学院组织的校级赛事申请',
  national_recommend: '学院推荐的全国赛事'
};
// 赛事审核状态机
const SUBMISSION_STATUS = {
  draft: '草稿',
  submitted: '待审核',
  under_review: '审核中',
  approved: '审核通过',
  returned: '审核退回',
  scheduled: '待发布（定时）',
  published: '已发布',
  withdrawn: '已撤销发布',
  archived: '已归档'
};
// 动作 -> 允许的来源状态 -> 目标状态
const SUBMISSION_TRANSITIONS = {
  submit: { draft: 'submitted', returned: 'submitted' },
  start_review: { submitted: 'under_review' },
  approve: { submitted: 'approved', under_review: 'approved' },
  return: { submitted: 'returned', under_review: 'returned' },
  publish: { approved: 'published' },
  schedule: { approved: 'scheduled' },
  withdraw: { published: 'withdrawn' },
  archive: { published: 'archived', withdrawn: 'archived', approved: 'archived' }
};

// 公告分类与可见范围
const ANNOUNCEMENT_CATEGORIES = ['学校赛事通知', '全国赛事通知', '省级赛事通知', '学院赛事通知', '报名提醒', '获奖公示', '赛事政策', '平台维护通知'];
const ANNOUNCEMENT_VISIBILITY = { school_public: '全校公开', college: '指定学院', role: '指定角色', user_group: '指定用户群体' };
const ANNOUNCEMENT_MODES = { school_public: '全校公开', college: '指定学院', role: '指定角色', user_group: '指定用户群体' };

// 获奖审核阶段 / 官方认证状态
const AWARD_OFFICIAL = {
  self_reported: '学生自填（未认证）',
  college_approved: '学院审核通过',
  school_approved: '学校赛事中心认证',
  rejected: '审核未通过'
};

// 多租户赛事归属与可见性
const EVENT_OWNERSHIP = { national: '全国共享赛事', school: '学校私有赛事', college: '学院内部赛事' };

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
  event_changed: { setting: 'deadline_reminder', email: true },
  // ===== V5.0 =====
  event_submission_result: { setting: 'review_result', email: true },
  event_review_task: { setting: 'review_result', email: true },
  award_review_result: { setting: 'review_result', email: true },
  college_assignment: { setting: 'system_alert', email: true },
  announcement_published: { setting: null, email: false }
};

module.exports = {
  ROLES, PERMISSIONS, ROLE_PERMISSIONS, ROLE_PRIORITY, ORG_MEMBER_TYPES, SUBMISSION_TYPES, SUBMISSION_STATUS,
  SUBMISSION_TRANSITIONS, ANNOUNCEMENT_CATEGORIES, ANNOUNCEMENT_VISIBILITY, ANNOUNCEMENT_MODES, AWARD_OFFICIAL,
  EVENT_OWNERSHIP, REG_STATUS, REG_TRANSITIONS, FIELD_TYPES, FIELD_KEY_RE, SIGNUP_MODES, VERIFY_PURPOSES,
  CODE_TTL_SECONDS, CODE_MAX_ATTEMPTS, CODE_EMAIL_COOLDOWN, CODE_EMAIL_HOURLY, CODE_EMAIL_DAILY, CODE_IP_HOURLY,
  LOGIN_MAX_FAILS, LOGIN_LOCK_MINUTES, SESSION_DAYS, NOTIFY_TYPES,
  SCHOOL_MODULES, SCHOOL_MODULE_CODES, LICENSE_TYPES, LICENSE_STATUS, AUTH_PROTOCOLS, SYNC_TYPES, SCHOOL_ONBOARDING_STEPS
};