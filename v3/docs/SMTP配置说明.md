# SMTP 配置说明（邮箱验证码与通知邮件）

V3.0 的注册、验证码登录、重置密码、改绑邮箱、审核结果、团队邀请、指导通知、时间变更、截止提醒等邮件全部通过 `nodemailer` 走标准 SMTP 发送。**所有 SMTP 配置只从环境变量读取，不写入代码、不写入数据库、不下发前端；`v3/.env` 已被 `.gitignore` 忽略，不会进入 Git。**

## 1. 环境变量

| 变量 | 必填 | 说明 | 示例 |
|---|---|---|---|
| `SMTP_HOST` | 是 | SMTP 服务器地址 | `smtp.qq.com` |
| `SMTP_PORT` | 是 | 端口，SSL 用 465，STARTTLS 用 587 | `465` |
| `SMTP_SECURE` | 否 | `true`（默认）= SSL/TLS 直连（465）；`false` = 明文/STARTTLS（587） | `true` |
| `SMTP_USER` | 是 | 完整邮箱账号 | `someone@qq.com` |
| `SMTP_PASS` | 是 | 邮箱 **授权码 / 应用专用密码**（不是登录密码） | 16 位授权码 |
| `MAIL_FROM` | 是 | 发件人邮箱（一般与 `SMTP_USER` 相同） | `someone@qq.com` |
| `MAIL_FROM_NAME` | 否 | 发件人显示名 | `广东科技学院科创赛事中心` |
| `APP_BASE_URL` | 否 | 网站对外访问地址，用于邮件里的链接 | `http://127.0.0.1:3100` 或 `https://your.domain` |
| `SMTP_REJECT_UNAUTHORIZED` | 否 | 默认 `true` 校验证书；仅自签证书内网测试才设 `false` | `true` |
| `MAIL_TRANSPORT` | 否 | 仅本地/自动化测试：`json` 或 `capture` 时邮件写入内存 outbox（不真正外发，不打印验证码到日志）；**生产不设置** | （留空） |

## 2. 配置方式（二选一）

### 方式 A：`v3/.env` 文件（推荐本机使用）

```bash
cd v3
copy .env.example .env      # Windows；Linux/macOS: cp .env.example .env
```

编辑 `v3/.env`（已被 git 忽略）：

```ini
PORT=3100
HOST=127.0.0.1
SMTP_HOST=smtp.qq.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-account@qq.com
SMTP_PASS=your-authorization-code
MAIL_FROM=your-account@qq.com
MAIL_FROM_NAME=广东科技学院科创赛事中心
APP_BASE_URL=http://127.0.0.1:3100
VERIFY_PEPPER=请改成一段随机长字符串
```

`npm start` / `npm run remind` / `npm run grant` 都已带 `--env-file-if-exists=.env`，会自动读取 `v3/.env`。直接 `node server/index.cjs` 不会读取 `.env`，请改用 `node --env-file=.env server/index.cjs` 或使用方法 B。

### 方式 B：终端 / 系统环境变量

PowerShell（当前窗口生效）：

```powershell
$env:SMTP_HOST='smtp.qq.com'; $env:SMTP_PORT='465'; $env:SMTP_SECURE='true'
$env:SMTP_USER='your-account@qq.com'; $env:SMTP_PASS='your-authorization-code'
$env:MAIL_FROM='your-account@qq.com'; $env:APP_BASE_URL='http://127.0.0.1:3100'
cd v3; npm start
```

## 3. 常见邮箱参数与授权码获取

| 服务商 | SMTP_HOST | 端口 / SECURE | 授权码获取 |
|---|---|---|---|
| QQ 邮箱 | `smtp.qq.com` | 465 / true（或 587 / false） | 网页版邮箱 → 设置 → 账号 → 开启「POP3/SMTP 服务」→ 短信验证后生成 16 位授权码 |
| 163 邮箱 | `smtp.163.com` | 465 / true（或 25/587） | 设置 → POP3/SMTP/IMAP → 开启 SMTP 服务并新增授权码 |
| 腾讯企业邮 | `smtp.exmail.qq.com` | 465 / true | 邮箱设置 → 客户端设置 → 开启 SMTP，使用登录密码或客户端专用密码 |
| 阿里个人邮箱 | `smtp.aliyun.com` | 465 / true | 设置 → 账户安全 → 开启 SMTP 并使用授权码 |
| Gmail | `smtp.gmail.com` | 465 / true | 开启两步验证后生成「应用专用密码」 |

注意：QQ/163 的授权码只在生成时显示，请妥善保存；`SMTP_PASS` 填授权码而不是邮箱登录密码。

## 4. 启动时如何判断是否已生效

- 启动日志若出现 `[提示] SMTP 未配置…`，说明 4 个必填项（HOST/USER/PASS/FROM）不完整。
- 在门户点「注册 → 获取验证码」：
  - 成功：按钮进入 60 秒倒计时，提示「验证码已发送到邮箱，5 分钟内有效」。
  - 失败：接口返回 502 和具体中文原因（如「邮箱认证失败，请检查 SMTP 账号与授权码（SMTP_USER / SMTP_PASS）」「无法连接邮件服务器，请检查 SMTP_HOST、SMTP_PORT 与网络」「邮件服务器证书校验失败」），本次验证码作废且不消耗该邮箱的冷却额度，修正配置后可直接重试。
- 修改 SMTP 配置后需重启服务。
- 应用密码/授权码若曾泄露，请立刻在邮箱后台吊销并更换，同时更新 `.env`。

## 5. 本地无 SMTP 时如何体验 / 自动化测试

- 自动化测试（`npm test`）使用 `MAIL_TRANSPORT=json`：邮件写入内存 outbox 供断言读取验证码，不对外发信；第 29 项用例还会启动本地模拟 SMTP 服务器验证真实 SMTP 协议收发。
- 本地手动体验若暂未配置 SMTP，可临时设置 `MAIL_TRANSPORT=json`，但验证码只存在进程内存中（设计如此，不打印日志、不返回前端），**无法在页面上看到验证码**，仅能验证「发送成功」的交互；要真正完成注册请配置真实 SMTP，或用管理员在数据库/命令行协助。

## 6. 排错速查

| 现象 | 可能原因与处理 |
|---|---|
| 认证失败 535 / EAUTH | `SMTP_PASS` 填成登录密码，或未开启 SMTP 服务；改为授权码 |
| 无法连接 / 超时 | 端口被网络或防火墙拦截；QQ 邮箱 465 需 `SMTP_SECURE=true`，587 需 `false` |
| 证书校验失败 | 服务器证书不被信任或中间盒代理；生产不要关闭 `SMTP_REJECT_UNAUTHORIZED` |
| 收件人收不到 | 查看垃圾邮件箱；确认 `MAIL_FROM` 与 `SMTP_USER` 一致（部分服务商要求同域发件）；发送频率过高被临时限流，稍后再试（同邮箱每小时上限 5 次、每日 10 次） |
| 通知邮件没发但站内通知有 | 用户关闭了对应通知开关或「允许发送重要通知邮件」；或在「消息通知」里该条显示「邮件发送失败」并附原因；业务数据不受影响 |
| 提示验证码错误或已过期 | 5 分钟有效、一次性使用、输错 5 次作废；请重新获取（60 秒冷却） |