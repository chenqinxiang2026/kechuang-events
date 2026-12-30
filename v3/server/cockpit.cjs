// V5.0 赛事中心管理驾驶舱 与 学院工作台概览（全部数据实时统计，不使用虚构演示数据）
const { db, now } = require('./db.cjs');
const U = require('./util.cjs');
const C = require('./constants.cjs');
const org = require('./org.cjs');
const analytics = require('./analytics.cjs');
const submissions = require('./submissions.cjs');

function settingOf(schoolId, key) {
  const r = db.prepare('SELECT setting_value FROM tenant_settings WHERE school_id=? AND setting_key=?').get(schoolId, key);
  if (!r) return '';
  return U.jsonParse(r.setting_value, r.setting_value);
}
function pendingTasksSchool(sid) {
  const pendingSub = db.prepare("SELECT count(*) n FROM college_competition_submissions WHERE school_id=? AND status IN ('submitted','under_review')").get(sid).n;
  const pendingReg = db.prepare(`SELECT count(*) n FROM competition_registrations r JOIN users u ON u.id=r.user_id WHERE u.school_id=? AND r.status='pending_review'`).get(sid).n;
  const pendingAwardSchool = db.prepare("SELECT count(*) n FROM awards WHERE school_id=? AND official_status='college_approved'").get(sid).n;
  const pendingAwardCollege = db.prepare("SELECT count(*) n FROM awards WHERE school_id=? AND official_status='self_reported'").get(sid).n;
  return [
    { key: 'event_review', label: '待审核学院赛事', count: pendingSub, link: '/space#/event-review', perm: 'event.review' },
    { key: 'registration_review', label: '待审核报名', count: pendingReg, link: '/space#/review', perm: 'registration.review' },
    { key: 'award_school_review', label: '待学校终审获奖', count: pendingAwardSchool, link: '/space#/award-school', perm: 'award.school.review' },
    { key: 'award_college_review', label: '学生自填待学院初审', count: pendingAwardCollege, link: '/space#/award-school', perm: 'award.school.review' }
  ];
}

function cockpit(user, params = {}) {
  if (!user.permissions.includes('center.cockpit')) throw U.forbidden('没有查看赛事中心管理驾驶舱的权限');
  const sid = user.school_id || 1;
  const d = analytics.dashboard(user, {});
  const school = org.getSchool(sid) || {};
  const tasks = pendingTasksSchool(sid);
  const recentSubs = db.prepare(`SELECT s.*, c.name college_name FROM college_competition_submissions s LEFT JOIN colleges c ON c.id=s.college_id WHERE s.school_id=? ORDER BY s.updated_at DESC, s.id DESC LIMIT 6`).all(sid).map(s => submissions.rowOut(s));
  const recentAnns = db.prepare(`SELECT a.id, a.title, a.category, a.visibility, a.status, a.is_pinned, a.published_at, a.updated_at, c.name college_name FROM announcements a LEFT JOIN colleges c ON c.id=a.college_id WHERE a.school_id=? ORDER BY a.updated_at DESC, a.id DESC LIMIT 5`).all(sid);
  const recentAudit = db.prepare(`SELECT a.id, a.action, a.module, a.result, a.actor_college, a.detail, a.target_type, a.target_id, a.created_at, u.name actor_name FROM audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.school_id=? ORDER BY a.id DESC LIMIT 8`).all(sid);
  const colleges = d.colleges || [];
  return {
    generated_at: now(),
    school: { id: school.id, name: school.name, short_name: school.short_name || '', region: school.region || '' },
    term: settingOf(sid, 'current_term') || '',
    semester: settingOf(sid, 'current_semester') || '',
    kpis: d.summary,
    overview: { events: { by_scope: d.evByScope, by_category: d.evByCategory, by_ownership: d.evByOwnership }, registrations: d.regByStatus, awards: d.awardByOfficial, submissions: d.subByStatus, users_by_role: d.userByRole },
    trends: d.trends,
    top_events: d.top_events,
    college_ranking: colleges,
    pending_tasks: tasks.filter(t => !t.perm || user.permissions.includes(t.perm)),
    recent_submissions: recentSubs,
    recent_announcements: recentAnns,
    recent_audit: recentAudit,
    ops: {
      homepage_featured: d.summary.events_homepage, recommended: d.summary.events_recommended
    }
  };
}

function collegeWorkspace(user, params = {}) {
  const q = analytics.qObj(params);
  const reqCollege = q.get('college_id') || null;
  // 学院角色需 college.overview；赛事中心（org.view + 全校范围）可指定学院查看任一学院工作台
  const canCollege = user.permissions.includes('college.overview');
  const canWide = user.permissions.includes('org.view') && (user.permissions.includes('center.cockpit') || ['super_admin', 'center_director', 'center_staff'].includes(user.role));
  if (!canCollege && !canWide) throw U.forbidden('没有查看学院工作台的权限');
  const college = org.resolveWorkspaceCollege(user, reqCollege);
  const sid = user.school_id || 1;
  const cid = college.id;
  const subRows = db.prepare('SELECT * FROM college_competition_submissions WHERE school_id=? AND college_id=? ORDER BY updated_at DESC, id DESC').all(sid, cid);
  const subCounts = {}; for (const s of subRows) subCounts[s.status] = (subCounts[s.status] || 0) + 1;
  const students = db.prepare('SELECT count(*) n FROM user_profiles WHERE school_id=? AND college_id=?').get(sid, cid).n;
  const members = db.prepare(`SELECT om.member_type, count(*) n FROM organization_members om WHERE om.college_id=? AND om.status='active' GROUP BY om.member_type`).all(cid);
  const memberCounts = { leader: 0, admin: 0, staff: 0 }; for (const m of members) memberCounts[m.member_type] = m.n;
  const teams = db.prepare(`SELECT count(*) n FROM teams t LEFT JOIN user_profiles p ON p.user_id=t.captain_user_id WHERE t.status='active' AND (t.college_id=? OR (t.college_id IS NULL AND p.college_id=?))`).get(cid, cid).n;
  const regs = db.prepare(`SELECT r.id, r.status, r.mode, r.created_at, r.event_id, r.user_id, u.name user_name, u.email user_email, p.student_no, p.major, e.title event_title
    FROM competition_registrations r JOIN users u ON u.id=r.user_id LEFT JOIN user_profiles p ON p.user_id=u.id LEFT JOIN events e ON e.id=r.event_id
    WHERE u.school_id=? AND p.college_id=? ORDER BY r.id DESC`).all(sid, cid);
  const regCounts = {}; for (const r of regs) regCounts[r.status] = (regCounts[r.status] || 0) + 1;
  const awards = db.prepare(`SELECT a.id, a.official_status, a.status, a.title, a.award_level, a.award_name, a.award_time, a.created_at, a.user_id, u.name student_name, p.student_no
    FROM awards a JOIN users u ON u.id=a.user_id LEFT JOIN user_profiles p ON p.user_id=a.user_id
    WHERE u.school_id=? AND coalesce(a.college_id, p.college_id)=? ORDER BY a.id DESC`).all(sid, cid);
  const awardCounts = {}; for (const a of awards) awardCounts[a.official_status] = (awardCounts[a.official_status] || 0) + 1;
  const anns = db.prepare('SELECT id, title, category, status, visibility, is_pinned, publish_at, published_at, updated_at FROM announcements WHERE school_id=? AND college_id=? ORDER BY updated_at DESC, id DESC LIMIT 8').all(sid, cid);
  const publishedEvents = subRows.filter(s => s.status === 'published').length;
  const pending = [
    { key: 'sub_draft', label: '赛事草稿待提交', count: (subCounts.draft || 0) + (subCounts.returned || 0), link: '/space#/college-events' },
    { key: 'sub_review', label: '赛事审核中', count: (subCounts.submitted || 0) + (subCounts.under_review || 0), link: '/space#/college-progress' },
    { key: 'reg_review', label: '报名待审核', count: regCounts.pending_review || 0, link: '/space#/college-registrations' },
    { key: 'award_first', label: '获奖待学院初审', count: awardCounts.self_reported || 0, link: '/space#/college-awards' },
    { key: 'award_final', label: '获奖待学校终审', count: awardCounts.college_approved || 0, link: '/space#/college-awards' }
  ].filter(t => t.count >= 0);
  const myColleges = org.collegeOptions(user).filter(c => org.isSchoolWide(user) || org.userCollegeIds(user).includes(c.id)).map(c => ({ id: c.id, name: c.name }));
  const myTypes = (user.assignments || []).filter(a => a.college_id === cid).map(a => ({ role_code: a.role_code, role_name: C.ROLES.find(r => r.code === a.role_code)?.name || a.role_code }));
  return {
    generated_at: now(),
    term: settingOf(sid, 'current_term') || '',
    semester: settingOf(sid, 'current_semester') || '',
    college: { id: college.id, code: college.code, name: college.name, short_name: college.short_name || '', intro: college.intro || '', leader_name: college.leader_name || '', contact_email: college.contact_email || '', contact_phone: college.contact_phone || '', status: college.status },
    my_role_in_college: myTypes,
    my_colleges: myColleges,
    stats: {
      students, teachers: 0, members: memberCounts, teams,
      submissions_total: subRows.length, submissions_published: publishedEvents, submissions_pending_review: (subCounts.submitted || 0) + (subCounts.under_review || 0),
      registrations_total: regs.length, registrations_pending: regCounts.pending_review || 0, registrations_approved: (regCounts.approved || 0) + (regCounts.completed || 0),
      awards_total: awards.length, awards_college_approved: awardCounts.college_approved || 0, awards_school_approved: awardCounts.school_approved || 0, awards_self_reported: awardCounts.self_reported || 0,
      announcements_published: anns.filter(a => a.status === 'published').length
    },
    submission_counts: subCounts, registration_counts: regCounts, award_counts: awardCounts,
    pending_tasks: pending,
    recent_submissions: subRows.slice(0, 6).map(s => submissions.rowOut(s)),
    recent_registrations: regs.slice(0, 6),
    recent_awards: awards.slice(0, 6),
    recent_announcements: anns,
    permissions: { can_event_manage: user.permissions.includes('college.event.manage'), can_people: user.permissions.includes('college.people.manage'), can_award: user.permissions.includes('college.award.manage'), can_notice: user.permissions.includes('college.notice.manage'), can_reg: user.permissions.includes('college.registration.manage'), can_stats: user.permissions.includes('college.stats.view') }
  };
}

module.exports = { settingOf, pendingTasksSchool, cockpit, collegeWorkspace };