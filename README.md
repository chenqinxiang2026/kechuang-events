# 科创部门赛事中心

科创部门赛事信息网页：展示赛事安排、报名时间、比赛日程与通知公告，方便同学们提前规划、准时参赛。

网页地址：https://chenqinxiang2026.github.io/kechuang-events/

## 如何更新赛事

打开 `index.html`，找到 `<script>` 里的 `EVENTS` 数组，按下面格式添加一条赛事（注意每条末尾的逗号）：

```js
{
  title: "赛事名称",
  category: "创新创业",
  intro: "一句话介绍这个赛事。",
  signupStart: "2027-03-01",
  signupEnd: "2027-03-20",
  contestDate: "2027-04-10",
  place: "学校报告厅",
  audience: "全校学生，可跨专业组队",
  link: "https://example.com"
},
```

- 状态（报名中 / 即将开始 / 已结束）和报名倒计时会按日期自动计算，不用手动改。
- 通知公告加在 `NOTICES` 数组里：`{ date: "2027-03-01", title: "标题", content: "内容" }`
- 部门全称和联系方式在 `SITE` 里修改。

提交修改后，GitHub Pages 会在几分钟内自动更新网页。
