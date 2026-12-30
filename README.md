# 科创赛事中心 V3.0（v3/，本机 Node 服务 + SQLite）

在 V2.0 基础上升级为完整赛事服务平台：六种角色账户、邮箱验证码注册/登录、学生个人中心、站内报名与官网报名登记、团队与指导教师、报名审核（真实写库）、消息通知（站内 + 邮件）、管理后台与审计。V3 代码全部位于 `v3/`，不改动根 `emblem.webp`、`events.json` 与 V2.0 既有文件；数据库与 SMTP 密钥不入库。

```bash
node v2/init.cjs          # 首次：用 events.json 的 v2 快照初始化共享数据库（已有库可跳过）
cd v3 && npm install && npm start   # 默认 http://127.0.0.1:3100 ，工作台 /space
```

SMTP 配置（`.env`）、首个超级管理员（`node server/grant.cjs <邮箱> super_admin`）、测试（`npm test`）、各中心入口与全部交付文档见 [v3/README.md](v3/README.md) 与 `v3/docs/`。

> 注意：V3 需要 Node 服务才能运行，GitHub Pages 只能展示静态页面，下面 V2.0 静态门户继续在原地址展示不变。

---

# 科创赛事中心 V2.0

首页展示由 SQLite 生成的公开赛事快照。原站与通知入口保留在 [legacy.html](legacy.html)，原有校徽和 `events.json` 的既有字段继续保留。

本地数据库与管理服务的启动、Excel 导入导出、快照生成方式见 [v2/README.md](v2/README.md)。GitHub Pages 仅提供静态展示，管理服务需在本机运行。

---

# 科创部门赛事中心

广东科技学院科创部门的赛事信息网页：展示赛事安排、报名时间、比赛日程与通知公告，方便同学们提前规划、准时参赛。

- 网站地址：https://chenqinxiang2026.github.io/kechuang-events/
- 仓库地址：https://github.com/chenqinxiang2026/kechuang-events

## 文件说明

| 文件 | 作用 | 是否需要改 |
|---|---|---|
| `events.json` | 部门信息、赛事、通知数据 | **日常只改这个** |
| `index.html` | 页面结构 | 一般不用改 |
| `styles.css` | 页面样式 | 一般不用改 |
| `script.js` | 页面逻辑 | 一般不用改 |
| `logo.png` | 顶部校名标志 | 替换图片即可 |
| `emblem.webp` | 校徽（首页横幅、浏览器图标） | 替换图片即可 |

## 修改部门名称和联系方式

打开 `events.json`，修改 `site` 部分：

```json
"site": {
  "department": "广东科技学院科创部门",
  "title": "科创部门赛事中心",
  "slogan": "崇德 · 尚学 · 精艺 · 笃行",
  "intro": "页面横幅上的介绍文字。",
  "contact": "咨询电话：13536836192",
  "phone": "13536836192",
  "note": "赛事信息以学校及赛事主办方正式通知为准。"
}
```

## 添加赛事

打开 `events.json`，在 `events` 数组里添加一条（注意每条之间用逗号隔开，最后一条后面不加逗号）：

```json
{
  "id": "2027-innovation-cup",
  "title": "示例：全国大学生创新创业大赛",
  "category": "创新创业",
  "level": "国家级",
  "intro": "一句话介绍这个赛事。",
  "description": "较详细的赛事介绍，可以分段写。",
  "signupStart": "2027-03-01",
  "signupEnd": "2027-03-20",
  "contestDate": "2027-04-10",
  "place": "学校报告厅",
  "audience": "全校学生，可跨专业组队",
  "teamSize": "3 人",
  "requirements": "本科及以上在读学生。",
  "link": "https://example.com",
  "pinned": false
}
```

字段说明：

- `id`：唯一编号，不能与其他赛事重复，建议用"年份-名称"的形式。
- `level`：只能填 国家级、国际、省级、校级（会用于筛选）。
- `signupStart`、`signupEnd`、`contestDate`：日期格式必须是 `年-月-日`，例如 `2027-03-01`。不清楚的留空 `""`，页面会显示"待定"。
- `link`：官方通知或报名网址，必须以 `https://` 或 `http://` 开头，没有就留空 `""`。
- `pinned`：设为 `true` 会置顶到"近期重点"。
- 报名状态（报名中 / 即将开始 / 已结束）和倒计时会根据日期自动计算，不需要手动填写。

## 添加通知

在 `events.json` 的 `notices` 数组里添加：

```json
{ "date": "2027-03-01", "title": "通知标题", "content": "通知内容。" }
```

## 发布和更新

1. 修改 `events.json` 后，把文件提交到仓库的 `main` 分支。
2. GitHub Pages 会在几分钟内自动更新网页，刷新页面即可看到变化。
3. 提交前建议检查：JSON 的括号和逗号是否完整；日期格式是否为 `年-月-日`。

## 本地预览

直接双击打开 `index.html` 时，浏览器会因为安全限制无法读取 `events.json`，页面会显示"数据加载失败"。需要在本文件夹下启动一个本地服务器再预览：

```bash
python -m http.server 8000
```

然后在浏览器打开 http://localhost:8000 。

## 注意事项

- 赛事信息应以学校和赛事主办方的正式通知为准，录入前请核对日期和条件。
- 页面是纯静态网站，没有后台，所有内容都在 `events.json` 中维护。
