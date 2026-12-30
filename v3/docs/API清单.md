# 科创赛事中心 V3.0 · API 清单

- 基础地址（本机默认）：`http://127.0.0.1:3100`
- 所有接口返回 JSON（导出 CSV 与文件下载除外）；错误统一 `{ "error": "中文原因" }` + 对应 HTTP 状态码（400 参数错误 / 401 未登录 / 403 无权限或跨站 / 404 不存在 / 409 状态冲突 / 413 过大 / 429 限频 / 502 邮件发送失败）。
- 鉴权：Cookie `kc_sid`（HttpOnly、SameSite=Lax）。**已登录用户的非 `/api/auth/*` 写请求（POST/PUT/PATCH/DELETE）必须带请求头 `X-CSRF-Token`**，其值来自 `/api/me` 返回的 `csrfToken`；带 `Origin` 头的请求必须与 `Host` 同源。
- 权限列：`公开` / `需登录`（任意已登录账号，业务层再校验资源归属）/ 具体权限码（见下表末尾权限矩阵）。
- 文件上传接口：请求体为原始二进制（`application/octet-stream`），文件名与元信息放在查询串（`?name=...`），上限 10MB，扩展名白名单。

## 1. 认证 `/api/auth/*`（免 CSRF）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/auth/send-code` | 公开（改绑邮箱时需登录） | 发送邮箱验证码。`{email, purpose}`，`purpose` ∈ `register` / `login` / `reset_password` / `change_email`。5 分钟有效；同邮箱 60 秒冷却、每小时 5 次、每日 10 次、同 IP 每小时 20 次；发送失败返回 502 中文原因且不消耗额度、不记录验证码 |
| POST | `/api/auth/register` | 公开 | `{email, code, password, name}` 注册并登录（默认学生角色），返回 `{user, csrfToken, pendingInvitations}`，同时记审计、发欢迎通知 |
| POST | `/api/auth/login` | 公开 | `{email, password}` 密码登录；连续 5 次错误锁定 15 分钟；IP 登录限流；IP 变化触发异常登录提醒，返回 `{user, csrfToken, abnormal}` |
| POST | `/api/auth/login-code` | 公开 | `{email, code}` 邮箱验证码登录（须已注册） |
| POST | `/api/auth/logout` | 公开 | 销毁当前会话并清 Cookie |
| POST | `/api/auth/reset-password` | 公开 | `{email, code, password}` 忘记密码重置；旧密码失效、旧会话全部下线 |
| POST | `/api/auth/change-password` | 需登录 | `{oldPassword, newPassword}` 修改密码；保留当前会话、踢出其它会话 |
| POST | `/api/auth/change-email` | 需登录 | `{newEmail, code}` 改绑邮箱（code 由 `send-code` 的 `change_email` 用途下发到新邮箱） |

## 2. 公开信息

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/meta` | 公开 | 分类、级别、范围 + `events.json` 的 `site` 与 `notices` |
| GET | `/api/events` | 公开 | 已发布赛事列表；筛选 `q` `category` `level` `scope` `status` `signup=internal` `year` `sort=deadline`；每项含 `status`、`signup_mode`、`internal_open`、`external_url`、`team_allowed`、`min/max_team_size`、`allow_teacher` |
| GET | `/api/events/:id` | 公开 | 赛事详情，附 `settings`（含 `signup_mode`、`external_url`、`fields` 动态字段定义、`team_allowed`、`min/max_team_size`、`allow_teacher`、`instructions`） |

## 3. 当前用户 `/api/me*`

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/me` | 公开（可选登录） | 未登录 `{user:null}`；已登录 `{user, csrfToken, unread, rolesDetail}`（`user` 含 `roles`、`roleNames`、`permissions`、`collegeScopes`、`profile`） |
| PATCH | `/api/me/profile` | profile.edit | 修改姓名、学号、学院、专业、班级、年级、电话、职称、简介；学号/学院/专业变更重置核验状态为「待核验」 |
| GET | `/api/me/roles` | 需登录 | `{roles, catalog, applyable}` 我的角色、角色目录、可申请角色代码 |
| POST | `/api/me/roles/apply` | role.apply | `{role_code, note}` 申请角色（teacher / college_admin / center_staff / center_director / super_admin）；被驳回后不可重复提交待审申请 |
| GET | `/api/me/favorites` | 需登录 | 我的收藏（仅已发布赛事） |
| POST | `/api/events/:id/favorite` | favorite.manage | 收藏赛事 |
| DELETE | `/api/events/:id/favorite` | favorite.manage | 取消收藏 |
| GET | `/api/me/registrations` | 需登录 | 我的报名（含作为团队成员的报名），含 `status_label`、`event_title`、`team_name`、`review_note`、起止日期 |
| GET | `/api/me/invitations` | 需登录 | 待处理的团队邀请 |
| GET | `/api/me/teams` | 需登录 | 我加入的团队（含 `my_role`、`member_count`、`registration_status`） |
| GET | `/api/me/awards` | 需登录 | 我的获奖（`source_label` 学生自填/管理员录入，`status_label` 自填·待核验/已核验/核验未通过，`has_certificate`） |
| POST | `/api/me/awards` | award.submit | `{title, event_id?, award_level?, award_name?, remark?}` 学生自填获奖（状态 `self_reported`） |
| POST | `/api/me/awards/:id/certificate?name=` | 需登录 | 上传证明材料（本人、自填、未核验可传；原始二进制） |
| GET | `/api/me/awards/:id/certificate` | 需登录 | 下载/查看本人证明材料（本人或具备 award.verify 的审核人） |
| DELETE | `/api/me/awards/:id` | award.submit | 删除自填且未核验的获奖 |
| GET | `/api/me/notifications` | notification.view | `{rows, settings}` 最近 50 条通知与通知设置；`?unread=1` 仅未读 |
| POST | `/api/me/notifications/:id/read` | notification.view | 单条标为已读 |
| POST | `/api/me/notifications/read-all` | notification.view | 全部标为已读 |
| GET | `/api/me/notification-settings` | notification.view | 六项通知/邮件开关 |
| PUT | `/api/me/notification-settings` | notification.settings | 更新开关：`email_enabled`、`deadline_reminder`、`review_result`、`invitation`、`guidance`、`system_alert` |

## 4. 报名与附件

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/registrations` | registration.apply | `{event_id, mode}` 创建报名草稿（`internal` / `external`）；校验赛事报名方式、重复报名、团队赛须先建队且仅队长可建；返回报名详情 |
| GET | `/api/registrations/:id` | 需登录 | 报名详情：`{registration, event, settings(fields…), team, members, attachments, history, can:{edit,submit,confirm_external,cancel,review}}`；仅报名人/队友/审核人/超管可见 |
| PATCH | `/api/registrations/:id` | registration.apply | `{form_data}` 保存动态字段（仅草稿/退回状态、仅本人；按赛事配置校验，未知字段丢弃） |
| POST | `/api/registrations/:id/submit` | registration.apply | 提交站内报名：校验必填字段、截止日期、团队人数、成员重复参赛；生成成员快照；状态 → `pending_review` |
| POST | `/api/registrations/:id/confirm-external` | registration.apply | 官网报名登记草稿 → `completed`（仅本人确认，审计注明非赛事中心审核） |
| POST | `/api/registrations/:id/cancel` | registration.apply | 取消报名（草稿/待提交/待审核/退回可取消） |
| POST | `/api/registrations/:id/attachments?name=` | registration.apply | 上传报名附件（原始二进制，≤10MB，白名单扩展名，单报名最多 10 个） |
| DELETE | `/api/attachments/:id` | registration.apply | 删除附件（仅本人且可编辑状态） |
| GET | `/api/attachments/:id` | 需登录 | 下载附件（报名人、队友、有权限的审核人、超管） |

## 5. 团队与指导教师

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| POST | `/api/teams` | team.manage | `{event_id, name}` 创建团队（仅允许组队的站内报名赛事；同赛事团队名唯一），创建者为队长 |
| GET | `/api/teams/:id` | 需登录 | 团队详情：成员（含学号/学院/专业/核验状态）、邀请（队长可见）、操作记录、指导关系、报名状态、`settings`、`my_role`；教师仅能看已发起指导关系的团队 |
| POST | `/api/teams/:id/invite` | team.manage | `{email, message}` 队长邀请成员；已注册发站内通知+邮件；未注册必须真实发出邮件否则回滚并返回 502；校验人数上限（含待处理邀请） |
| POST | `/api/invitations/:id/accept` | 需登录 | 接受邀请（校验重复参赛/人数上限/锁定状态） |
| POST | `/api/invitations/:id/reject` | 需登录 | 拒绝邀请 |
| POST | `/api/invitations/:id/withdraw` | team.manage | 队长撤回待处理邀请 |
| POST | `/api/teams/:id/members/:userId/remove` | team.manage | 队长移除成员（报名待审/通过/完成后锁定） |
| POST | `/api/teams/:id/leave` | 需登录 | 成员退出（队长需先转让或解散） |
| POST | `/api/teams/:id/transfer` | team.manage | `{user_id}` 队长转让 |
| POST | `/api/teams/:id/disband` | team.manage | 队长解散团队（报名锁定后不可） |
| POST | `/api/teams/:id/guidance` | guidance.request | `{teacher_email, message}` 队长向具有指导教师角色的账号发起指导申请 |
| GET | `/api/teacher/guidance` | guidance.give | 教师指导中心列表（`rows`） |
| GET | `/api/guidance/:id` | 需登录 | 指导详情：`{guidance, event, teacher, requester, members（仅 accepted 时）, records, permissions:{can_respond,can_write,can_revoke}}` |
| POST | `/api/guidance/:id/respond` | guidance.give | `{action: accept|reject, note?}` 教师处理指导申请 |
| POST | `/api/guidance/:id/records` | guidance.give | `{type: comment|progress|meeting, title?, content?, progress?}` 发布指导意见/进度/会议记录，通知全体成员 |
| POST | `/api/guidance/:id/records/upload?name=&type=material&title=&content=` | guidance.give | 上传指导材料（原始二进制）并生成记录 |
| POST | `/api/guidance/:id/revoke` | guidance.request | 队长终止指导关系（教师随即失去查看权限） |
| GET | `/api/guidance-files/:recordId` | 需登录 | 下载指导材料（当前指导教师、该团队成员、负责人/超管） |

## 6. 审核与管理

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/review/overview` | dashboard.view | 工作台总览（按学院范围）：`{scope, registrations:{各状态计数}, awards_pending, teams, events}` |
| GET | `/api/review/registrations` | registration.review | 报名列表，筛选 `status` `event_id` `mode` `team_id` `college` `q` `sort=deadline` `limit` `offset`；返回 `{total, rows, scope}`，学院管理员仅绑定学院数据 |
| GET | `/api/review/registrations/export` | registration.export | 按相同筛选导出 CSV（UTF-8 带 BOM，`Content-Disposition` 附件），写导出审计 |
| GET | `/api/review/registrations/:id` | registration.review | 审核详情（同报名详情结构，`can.review` 标识审核权限，越权 403） |
| POST | `/api/review/registrations/:id` | registration.review | `{action: approve|return|complete, note}` 审核通过/退回（退回必填意见）/标记完成；合法状态机迁移校验；写审计并通知报名人 |
| GET | `/api/review/awards` | award.verify | 获奖列表，筛选 `status`（`self_reported`/`verified`/`rejected`）、`q`；学院范围隔离 |
| POST | `/api/review/awards/create` | award.verify | `{user_email, title, event_id?, award_level?, award_name?, remark?}` 管理员直接录入获奖（来源 `admin`，状态 `verified`） |
| POST | `/api/review/awards/:id` | award.verify | `{action: verify|reject, note}` 核验自填获奖（不通过需说明原因），通知学生 |
| GET | `/api/review/awards/:id/certificate` | award.verify | 下载获奖证明材料 |
| GET | `/api/admin/events` | event.config | 全部赛事（含未发布）及其当前报名设置 |
| GET | `/api/admin/events/:id/settings` | event.config | 赛事报名设置详情 |
| PUT | `/api/admin/events/:id/settings` | event.config | 保存报名设置：`signup_mode`、`external_url`、`team_allowed`、`min_team_size`、`max_team_size`、`allow_teacher`、`instructions`、`fields[]`（`{key,label,type,required,options,placeholder}`，≤20 个）；写审计 |
| POST | `/api/admin/events/:id/schedule` | event.config | `{signup_start, signup_end}` 修改报名起止日期；更新 `schedules`、写 `revisions` 与审计，并向已报名/收藏/团队成员发送「赛事时间变更」通知（站内+邮件）；返回 `{changed, notified}` |
| POST | `/api/admin/remind` | event.config | `{days}` 立即执行报名截止提醒（同用户同赛事每天去重）；返回 `{events, sent}` |
| GET | `/api/admin/role-requests` | role.review | 角色申请列表，`?status=pending|approved|rejected`（默认 pending）；非超管看不到超管申请 |
| POST | `/api/admin/role-requests/:id` | role.review | `{action: approve|reject, note, college?}` 审批；驳回必填原因；批准 `college_admin` 时绑定学院（取 `college` 或申请人资料学院）；仅超管可批 `super_admin`；通知申请人 |
| GET | `/api/admin/users` | user.manage | 用户列表，筛选 `q` `role` `status`；返回 `rows`（含角色、学院资料、核验状态、`locked`、最近登录 IP） |
| POST | `/api/admin/users/:id/status` | user.manage | `{status: active|disabled}` 停用/启用（不能停用自己；停用即销毁其全部会话） |
| POST | `/api/admin/users/:id/unlock` | user.manage | 解锁登录失败锁定 |
| POST | `/api/admin/users/:id/verify-profile` | user.manage | `{note}` 核验学籍资料（→「已核验」，写审计并通知本人） |
| GET | `/api/admin/audit` | audit.view | 审计日志，筛选 `action`（模糊）`target_type` `target_id` `from` `to` `limit`（≤500）`offset`；返回 `{total, rows}` |

## 7. 静态资源

| 路径 | 说明 |
|---|---|
| `/`、`/index.html` | V3 门户页（`v3/public/index.html`，带 CSP） |
| `/space`、`/space/`、`/space.html` | V3 工作台（`v3/public/space.html`，hash 路由） |
| `/assets/*` | `v3/public/*`（`css/app.css`、`js/common.js`、`js/portal.js`、`js/space.js`） |
| `/emblem.webp` | 仓库根校徽（原样提供） |

## 8. 权限矩阵（21 项权限）

| 权限码 | 含义 | student | teacher | college_admin | center_staff | center_director | super_admin |
|---|---|:-:|:-:|:-:|:-:|:-:|:-:|
| profile.view / profile.edit | 查看/修改本人资料 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| event.view | 浏览已发布赛事 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| favorite.manage | 管理收藏 | ✓ | ✓ | | | | ✓ |
| registration.apply | 站内报名与官网报名登记 | ✓ | | | | | ✓ |
| team.manage | 创建与管理团队 | ✓ | | | | | ✓ |
| guidance.request | 向教师发起/终止指导申请 | ✓ | | | | | ✓ |
| guidance.give | 教师指导中心 | | ✓ | | | | ✓ |
| guidance.view | 查看获授权的指导记录 | ✓ | ✓ | | | | ✓ |
| award.submit | 申报本人获奖 | ✓ | | | | | ✓ |
| notification.view / notification.settings | 消息通知查看与设置 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| role.apply | 申请其他角色 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| registration.review | 报名审核 | | | ✓ | ✓ | ✓ | ✓ |
| registration.export | 导出报名数据 | | | ✓ | ✓ | ✓ | ✓ |
| award.verify | 获奖核验/录入 | | | ✓ | ✓ | ✓ | ✓ |
| dashboard.view | 管理工作台总览 | | | ✓ | ✓ | ✓ | ✓ |
| event.config | 赛事报名配置/时间/提醒 | | | | ✓ | ✓ | ✓ |
| role.review | 角色申请审核 | | | | | ✓ | ✓ |
| audit.view | 审计日志 | | | ✓ | | ✓ | ✓ |
| user.manage | 用户管理 | | | | | | ✓ |

> 以 `v3/server/constants.cjs` 的 `ROLE_PERMISSIONS` 与数据库 `role_permissions` 表（77 条映射）为准。普通 `student` 权限包含在 super_admin 之外各角色的基础权限中（教师/管理员默认也具有学生角色时的能力需另行申请学生角色）。学院赛事管理员、学院数据范围由 `user_roles.scope_college` 决定；中心工作人员/负责人的 `audit.view` 情况见上表（负责人有、工作人员无）。