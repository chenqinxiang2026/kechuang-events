# Git 分支与提交记录

- 仓库：https://github.com/chenqinxiang2026/kechuang-events
- 基线：`origin/main` = `2d8fc251c3ebdd1efca7454cc07d4b669d03e097`（开发开始时从远端拉取核对；V2.0 内容与 main 一致，未覆盖 `emblem.webp`、`events.json` 与 V2 任何文件）
- 开发分支：**`feature/v3.0`**（未直接改动 `main`，`main` 与 GitHub Pages 静态站点保持原样）
- 远端分支：`origin/feature/v3.0` 已推送，可在 GitHub 创建 Pull Request：https://github.com/chenqinxiang2026/kechuang-events/pull/new/feature/v3.0

## 提交记录（`git log --oneline feature/v3.0`）

| 提交 | 说明 |
|---|---|
| `6946015` | `feat(v3.0): 账户/报名/团队/教师指导/审核/通知/管理后台与 V3.0 交付文档` —— 在 `origin/main` 之上新增 `v3/` 全部代码、测试、文档与 `.env.example`，修改根 `README.md`（顶部增加 V3 说明）与 `.gitignore`（追加忽略规则）；共 39 个文件、6454 行新增，无删除 |
| `42f504e` | `docs(v3.0): 补充 Git 分支与提交记录文档，校正文件数量说明` —— 新增 `v3/docs/Git分支与提交记录.md` 并校正文档中的文件数量表述 |
| `2d8fc25` | （远端 main 基线）`添加 V2 本地服务校徽` |
| `9895171` | （远端 main 基线）`合并 V2.0：赛事门户快照、本地数据库与管理服务` |
| `743f2cc` | （远端 main 基线）`添加 V3.0 用户账户与赛事报名系统开发指令` |

## 本次改动统计（相对 `origin/main`）

- 新增：`v3/` 下 38 个文件（后端 18、前端 6、测试 1、工程 4：`package.json`/`package-lock.json`/`.env.example`/`README.md`、文档 9）
- 修改：`.gitignore`、`README.md`（仅在开头追加 V3 章节，V2 内容原样保留）；相对 `origin/main` 共新增 40 个文件
- 未改动：`emblem.webp`、`events.json`、`index.html`、`styles.css`、`script.js`、`legacy.html`、`logo.png`、`V3.0开发指令.md`、`完善指令.md`、`v2/` 全部文件
- 未纳入版本库（被 `.gitignore` 忽略）：`v3/node_modules/`、`v3/data/`、`v2/data/`（含本机验收生成的 `events.sqlite`）、`v3/.env`、`*.sqlite*`

## 说明：为何没有直接推送 `main`

- `main` 是 GitHub Pages 的发布分支。V3.0 的主体是本地 Node 服务（`v3/`），不会影响 `main` 上的静态站点；但为了便于审阅与回滚，本次改动放在独立分支 `feature/v3.0`，确认后再在 GitHub 上合并到 `main` 即可（合并后 Pages 站点仍由根目录 `index.html` 等 V2 文件提供，不受影响）。
- 合并建议：在 GitHub 打开上面的 PR 链接 → 检查 Files changed 仅包含上表文件 → Merge。若只需要静态站点继续运行，可以暂不合并。

## 复现方式

```bash
git clone https://github.com/chenqinxiang2026/kechuang-events.git
cd kechuang-events
git checkout feature/v3.0
node v2/init.cjs
cd v3 && npm install && npm start
```