# 发布日志

每个部署到 `exam.meirong.dev` 的版本一条：改了什么、怎么部署的、怎么验证、怎么回滚。

- **一个版本 = 一次换镜像 pin 的部署**，用镜像标签 `sha-<提交>` 标识，按部署时间排序，最新的在最上面。应用没有语义化版本号，也不打 git tag：部署的真相源是 homelab 仓库里 `exam-website.yaml` 的镜像 pin（`k8s/helm/manifests/personal-services/`），这里记的是它每一次变化的内容和做法。
- 部署的通用步骤和命令在 [`deploy/README.md`](../deploy/README.md)（§3 部署入口、§4 部署步骤、§5 数据库迁移）。这里只写**这一版特有的**：有没有迁移、有没有新环境变量、homelab 仓库侧要不要改、验证什么、回滚要注意什么。

## 怎么维护

1. **发布之前**：在"待发布"一节写好变更和部署步骤。凡是带迁移（`drizzle/`）、新环境变量、homelab 仓库侧改动（Vault、NetworkPolicy、清单）的提交，**同一个提交里**更新这一节，不要等到发布那天才回忆。
2. **发布时**：照"待发布"里的步骤做，做的时候和写的不一样就改这一节。
3. **发布并验证之后**：把"待发布"整节移到"已发布"最上面，标题换成"第 N 版 · `sha-xxxxxxx` · 部署日期"，填上镜像 pin、homelab 提交、实际执行的步骤和验证结果；"待发布"重新留一个空模板。**部署时间和镜像 pin 以 homelab 提交为准**，不要凭记忆。
4. 写**事实**：验证过的写"已验证"并说怎么验证的，没验证的写"未验证"。当时没留记录的写没留记录，不补。

条目模板：

```
## 第 N 版 · `sha-xxxxxxx` · YYYY-MM-DD

- 镜像：`ghcr.io/meirongdev/exam-website:sha-<提交>@sha256:<index digest>`
- homelab 提交：`<短哈希>`（部署时间）　应用提交：`<上一版>..<这一版>`

### 变更
### 数据库迁移
### 部署步骤（按顺序）
### 验证
### 回滚
### 已知遗留
```

---

## 待发布

状态：暂无待发布变更。

### 变更
### 数据库迁移
### 部署步骤（按顺序）
### 验证
### 回滚
### 已知遗留

---

## 已发布

### 第 8 版 · `sha-2322d2e` · 2026-12-12

- 镜像：`ghcr.io/meirongdev/exam-website:sha-2322d2e416c06041e0b8e01a0b9d81ff5b428e3a@sha256:f96c0f41e15fe0c04a22405b9ec617aafc3f20af8d72fbd92f9accca3d54c4f9`
- homelab 提交：`d27286e5`（2026-12-12 23:07:07 +0800，换镜像 pin；清单只改了这一行）　应用提交：`25c27bd..2322d2e`
- **现在线上跑的就是这一版。**

#### 变更

- **全站听力播放倍速与快进/快退**：所有听力播放器（学生考试模式、练习模式、精听听写、交卷原文复盘、后台审核试听）新增显式 `0.75x / 0.85x / 1x / 1.15x / 1.25x / 1.5x` 语速调节（浏览器端 `playbackRate` + 保持原音调，兼容 iOS Safari，偏好记住在 `localStorage`）；非考试模式额外提供 `-5秒` / `+5秒` 快捷跳转。
- **听力精听听写与原文重点词汇（Section 2 & 3）**：
  - 新增 `src/schema/study.ts` 与纯函数判分模块 `src/grading/dictation.ts`（同一份 `scriptBlocks` 驱动听写挖空、服务端判分与原文高亮）；
  - 新增学生端 `/papers/[paperId]/dictation` 精听页（按 Part 切换、分段音频跳转、自动保存、服务端判分、`只重填错空`/`全部重听`、以及「原文与重点词」与遮罩自测词汇表），并在交卷成绩页 `/attempts/[attemptId]/result` 展示「听力原文与重点词汇」；
  - 考试模式防泄题守卫：有未交卷的考试作答时，服务端拒绝访问该卷的精听听写与原文词汇接口，交卷后解锁；
  - 新增 `pnpm attach-study` 离线运维脚本（默认干跑、带 homelab 目标校验、支持已发布试卷增量挂载精听资料与集合标签）；后台审核页 `/admin/tests/[id]` 折叠展示各 Part 精听资料预览；
  - 学生首页 `/` 新增分类标签（「全部 / 完整套题 / 听力专项 · 满分一本通」）与科目筛选（「Reading & Writing / Listening」），展示精听完成进度。
- 管理员使用说明（`src/features/admin/help/content.ts`）同步更新。

#### 数据库迁移

`0008_listening_study`：向后兼容的纯增量迁移——`tests` 新增 `study_collection` / `study_order` / `study_label` 三列（可空），新增 `part_study_materials` 与 `dictation_attempts` 两张表及索引 `dictation_attempts_student_part`。已先于换镜像对线上 `exam` 库执行 `pnpm db:migrate`。

#### 部署步骤（实际做的）

1. 推送 `main`（`25c27bd..2322d2e`），本地 `pnpm check`（gitleaks、eslint、typecheck、57 个测试文件 / 705 个单元测试、`drizzle-kit check`）和 `pnpm test:e2e`（24/24 Playwright 用例）全部通过；GitHub Actions `ci`（`48988852155`）与 `image`（`48988852109`，`linux/amd64` + `linux/arm64` 原生构建 + 双架构 `Smoke test`）全部通过；从 GHCR 拉取 OCI image index 确认含 `linux/arm64` 与 `linux/amd64` 且 `Docker-Content-Digest` 与 pin 一致。
2. **[集群 · 数据]** 用 Vault 动态凭据 `database/creds/exam`（临时角色 `v-exam-rvFOUoR7-1797087699`）经 `kubectl --context k3s-homelab -n databases port-forward svc/apps-pg 15432:5432` 执行 `pnpm db:migrate`：回读确认迁移共 9 条，表 `dictation_attempts` / `part_study_materials` 与 `tests` 三列已存在，随后按 `lease_id` 吊销临时租约并确认 `vault lease lookup` 返回 `invalid lease`，`/api/health` 保持 200。
3. **[集群]** homelab 提交 `d27286e5`：只改 `k8s/helm/manifests/personal-services/exam-website.yaml` 的镜像 pin，`just check` 通过后 push；ArgoCD 自动同步并完成滚动更新。

#### 验证

- 已验证：ArgoCD `personal-services` 与 `gateway` 均为 `Synced + Healthy`；Pod `exam-website-56d87b598d-v6zgz` 处于 `1/1 Running`（0 restarts），日志确认 Next.js 16.5.0 就绪且 AI 预批 worker 启动；`https://exam.meirong.dev/api/health` 返回 200，`/` 返回 307，`/login` 返回 200。
- 注：本地 macOS 沙箱环境下 `pnpm build` 触发 Turbopack loopback `EPERM`，生产独立镜像构建由 GitHub Actions `image` workflow（`48988852109`）在 amd64 / arm64 Linux 上完成并通过 `scripts/smoke-image.sh`。

#### 回滚

换回第 7 版镜像 pin（`sha-25c27bd`）。`0008_listening_study` 新增的列与表旧版代码不读取，可直接向后兼容回滚。

#### 已知遗留

- 无。

### 第 7 版 · `sha-25c27bd` · 2026-12-10

- 镜像：`ghcr.io/meirongdev/exam-website:sha-25c27bd8a2f6b633045a2b04b2000fa9dadcba90@sha256:ee95c89c7408379d56497e2f5461fbf10e73316b40f99e7da5e8082a91c5cf95`
- homelab 提交：`d5795e5a`（2026-12-10 11:24:35 +0800，换镜像 pin；清单只改了这一行）　应用提交：`c5880e5..25c27bd`

#### 变更

- **写作满分 5 → 15，AI 预批分三项打分**（老师指出总分不对；方案与改动见 [`writing-grading-plan.md`](writing-grading-plan.md) §11）：`DEFAULT_WRITING_POINTS` 改为 15（A2 Key 第 6、7 部分各 15 分 = 内容、逻辑、拼写语法各 0–5）；提示词升到 `mark-writing-v2`，模型分别给三项分，程序相加再按题目满分换算；批改页的 AI 草稿显示三项分；按旧满分生成的草稿会写明满分不一致，「套用到表单」不填分数，并可「重新生成」。使用说明同步更新。

#### 数据库迁移

无。`writing_ai_drafts.details` 只是 jsonb 的 TypeScript 类型多了可选的 `criteria`，`drizzle-kit` 不会生成迁移。

#### 部署步骤（实际做的）

1. 推送 `main`（`c5880e5..25c27bd`），`pre-push`（`pnpm check`：gitleaks、lint、类型、693 个单元测试、`drizzle-kit check`）通过；GitHub Actions `ci`（`48463186829`）、`image`（`48463186680`，两种架构原生构建 + `SMOKE OK`）通过；从 GHCR 匿名取 index，`linux/amd64` + `linux/arm64`，digest 与 pin 一致。
2. **[集群]** homelab `d5795e5a`：只换 `exam-website.yaml` 的镜像 pin，`just check` 通过后 push；ArgoCD 同步，滚动更新完成。
3. **[数据]** 换镜像之后做（新代码对旧行只是显示旧满分，不出错）。先想用 `postgres` 超级用户 `exec psql` 只读统计，被拒；改为用户 `just vault login` 后，经 `port-forward svc/apps-pg 15432:5432` 用 Vault 动态凭据 `database/creds/exam`（临时角色 `v-exam-ELq8393p-1796873476`）跑一次性脚本 `scripts/tmp-writing-15.ts`（不入库；默认干跑，`--apply` 才写；事先在 e2e 数据库的副本上试过两轮，第二次运行无事可做）。
   - 干跑：已交卷的写作 100 条：留空自动记 0 的 /5 52 条；**老师已批改的 /5 44 条**（22 份作答、6 个学生，2026-12-10 10:27–11:13 SGT 批的，**分数和评语与 v1 草稿 44 条全部一致**，即都是「套用到表单」直接保存的）；第 3 版之前交卷、留空却从没记分的 3 条（作答 2、3，一直显示"写作待批改"、又不能批改）；待批改 1 条（作答 2，没有草稿）。
   - `--apply`：52 条留空 /5 → 0/15；3 条从没记分的留空按现在交卷的做法记 0/15（`graded_at` 为执行时间）；28 份作答用 `buildAttemptResult` 重算 `attempts.score / max_score`（留空写作的阅读写作卷从 /40 变 /60，作答 2 仍有 1 条待批改所以不含写作）；给作答 2 的待批改那条排队生成 v2 草稿。回读：改过的行没有剩下旧满分的。
   - 老师已批改的 44 条当时没动，见第 4 步。
   - 做完按 `lease_id` 吊销了自己的租约（`vault lease lookup` 回 `invalid lease`），没用 `-prefix`；之后 `/api/health`（会查库）仍 200，Pod 没重启。
4. **[数据]** 用户决定："退回待批改，用新版 AI 重新出草稿"。新的 Vault 动态凭据（临时角色 `v-exam-ZRh2dZOx-1796873761`）跑一次性脚本 `scripts/tmp-w15-reset.ts`（不入库；只退回保存的分数和评语**仍与 v1 草稿完全一致**的，老师改过的跳过并列出；事先在 e2e 数据库副本上试过：原样套用的被退回、改过评语的被跳过、再跑一次无事可做）。
   - 干跑：44 条全部仍与 v1 草稿一致，22 份作答，跳过 0。
   - `--apply`：44 条退回成刚交卷的样子（`manual`、0/0、评语清空、`graded_at` 为空：成绩页只要有评语就显示，所以旧评语必须清掉）；22 份作答用 `buildAttemptResult` 重算，总分回到只含客观题（如 33/40 → 25/30，"写作待批改"）；44 条草稿重新排队。回读：没有仍是已批改或带评语的，草稿全部在队列里。
   - 旧的 /5 分数和 v1 评语没有另外备份（和 v1 草稿一样，重新排队时清掉了），只在之前的夜备 `pg_dump exam` 里。
   - 线上 worker 约 80 秒出完 44 份，全部 `done`，没有重试、没有失败（连同第 3 步那份，v2 草稿共 45 份）。v2 分数 3–13/15，多数在 8–12；和旧 v1 分 ×3 比：平均 9.2 对 9.7（低 0.5），44 份里 36 份相差 1 分以内、41 份 2 分以内，v2 低 3 分以上的 3 份，高 3 分以上的 0 份。只看了分数，没看作文和评语。
   - 做完按 `lease_id` 吊销租约（`invalid lease`），`/api/health` 200，Pod 没重启。一次性脚本已删除。

#### 验证

- 发布前（已验证）：本地 `pnpm check`、`pnpm test:e2e` 22 个全部通过；CI 同上。
- 部署后（2026-12-10，已验证）：ArgoCD `personal-services`、`gateway` 均 `Synced + Healthy`（修订 `d5795e5a`）；只剩新 Pod `exam-website-65c84dc646-zn6qt`（1/1 Running、重启 0、镜像 digest `ee95c89c…` 与 pin 一致）；日志有 `ai_worker_started`（`studio/main`）；公网 `/api/health` 200、`/api/health/live` 200、`/api/metrics` 401、未登录取素材 401。
- 数据步骤之后（已验证）：worker 在 23 秒内领到排队的那条，一次成功、1.9 秒，`prompt_version = mark-writing-v2`，三项 2/2/2 → 6/15，JSON 解析没出错（只看了分数，没看作文和评语）。
- **未验证**：没登录管理员后台看批改页（「得分（0–15）」、草稿三项分）；v2 只出过这一份，三项分准不准还没和老师的判断对照。

#### 回滚

换回第 6 版的 pin。新版本在回滚前已批改或自动记 0 的响应的 `max_score` 是 15，旧代码照样按存下的满分显示（满分只在第一次批改时取默认值）；v2 草稿多出的 `details.criteria` 旧代码不读。

#### 已知遗留

- **44 条写作要老师按新草稿重新批改保存**（6 个学生、22 份作答），在那之前学生看到的是"待老师批改"、总分只含客观题。
- 老师的批改表单仍只填一个总分，学生看不到三项分。

---

### 第 6 版 · `sha-d58c44e` · 2026-12-09

- 镜像：`ghcr.io/meirongdev/exam-website:sha-d58c44eccd1e802471fd02fb77b783d17ab4bee7@sha256:782f3bb8c4b24377768ef3a44e5b339ef23dec6ebf99788edca177d03f9a4984`
- homelab 提交：`670bcd5b`（2026-12-09 16:23:14 +0800，换镜像 pin；清单只改了这一行）　应用提交：`74fc149..d58c44e`（`0731eb6` 后端性能与领域模块化、`f46179b` 前端拆分/错误边界/架构守卫、`4eadc3b` 架构文档与 ADR、`d58c44e` 零依赖可观测性）

#### 变更

- **数据库与服务端性能优化**：
  - 交卷（`submitAttempt`）和练习检查（`checkItems`）改为单条批量 `INSERT ... ON CONFLICT DO UPDATE`，交卷写入包在同一事务内；自动保存（`saveResponse`）在更新答案时通过带条件的 `ON CONFLICT DO UPDATE ... WHERE checked = false` 原子合并查改。
  - 新增精简的单卷查询 `loadSinglePaper`（并行查卷头/Part/Item，不加载整页扫描 `assets` 与兄弟卷）；去除 `getAttemptDetail` 与 `gradeWriting` 中的重复 `loadPaper` 查询；`listPublishedPapers` 的已发布试卷元数据与题数进进程内共享缓存（仅含学生安全元数据，变更时随 `invalidateContent` 立即失效）；管理后台首页和成绩页独立查询改为 `Promise.all` 并行。
  - `getActiveStudent` 增加按 `Db` 隔离的短 TTL 进程内缓存（30 秒，`setStudentDisabled` 立即失效，保持停用即时踢出），`getCurrentStudent` 增加 `React.cache` 单次渲染去重。
  - `/api/assets/*` 响应体改为零拷贝 `Uint8Array` 视图，避免每次请求整块拷贝缓存中的图片/音频字节。
- **架构模块化、前端拆分与异常处理加固**：
  - 题型能力收敛为编译期穷尽注册表（`src/schema/item-types.ts`）；`src/attempts/` 按子域拆分为 `types`/`helpers`/`listing`/`session`/`results`/`service`；受保护 Server Actions 统一经 `src/lib/action.ts`（显式 `retryable` 分级 + `unstable_rethrow`），客户端经 `src/lib/client-action.ts` 兜底网络中断；动态路由参数统一 `parsePgId` 校验（越界返回 404）；`getDb()` 启动失败不再缓存永久失败 Promise；新增 `error.tsx` / `admin/error.tsx` / `global-error.tsx` / `not-found.tsx` 与 `src/architecture.test.ts` 模块边界守卫。
  - 将 824 行 `Player.tsx` 拆分为 `ExamTimer.tsx`、`useAutosave.ts`、`QuestionViews.tsx`、`ReviewDialog.tsx` 与精简后的 `Player.tsx`；倒计时状态收敛到独立 `ExamTimer` 内，消除考试模式下每秒全树重渲染和每次按键重建定时器的问题；`Passage` 缓存已解析的 Markdown 子树。
  - 补充 [`docs/architecture.md`](architecture.md)（真实架构、9 表 ER 图、索引表、关键时序、ADR 与扩展指南）。
- **可观测性（零新增依赖）**：
  - 全链路服务端日志统一为单行 JSON（`src/lib/logger.ts`，受 `LOG_LEVEL` 控制，默认 `info`），供集群 Loki 直接 `| json` 检索；`src/proxy.ts` 为每个请求生成或透传 `x-request-id` 并写回响应头，关联服务端错误日志；接入 Next.js 16 `instrumentation.ts` 的 `onRequestError` 捕获未处理服务端异常。
  - 新增认证保护的 Prometheus 指标端点 `GET /api/metrics`（`src/lib/metrics.ts` + `src/app/api/metrics/route.ts`），支持 `Authorization: Bearer <METRICS_TOKEN>` 或管理员会话，未认证一律 401；暴露 Server Action 吞吐/耗时、登录与锁定事件、`/api/assets/*` 请求与回源耗时、AI 写作预批结果与队列深度、进程内存、PostgreSQL 连接池状态以及 5 个进程内缓存的命中/未命中/驱逐统计。

#### 数据库迁移

`0007_performance_indexes`：新增 4 条纯增量索引（`assets_test_kind`、`attempts_student_paper`、`attempts_paper_id`、以及 `responses_manual_ungraded` 部分索引）。向后兼容，**已先于换镜像对线上 `exam` 库执行并回读**：迁移记录 8 条，4 条新索引全部存在；临时 Vault 角色吊销后回读 `pg_roles` 确认计数为 0；迁移后、换镜像前第 5 版 `/api/health` 保持 200。

#### 部署步骤（实际做的）

1. 推送 `main`（`74fc149..d58c44e`），`pre-push`（`pnpm check`）与 GitHub Actions `ci`（`48252761471`）、`image`（`48252761579`）均通过；从 GHCR 匿名拉取清单核对多架构 index digest（含 `linux/arm64` 与 `linux/amd64`）。
2. **[集群]** 经 `kubectl --context k3s-homelab -n databases port-forward svc/apps-pg 15432:5432`，用 Vault 动态凭据 `database/creds/exam`（临时角色 `v-exam-16e3205L-1796804389`）运行 `scripts/migrate.ts` 并回读验证 8 条迁移与 4 条新索引，随后按单条 `lease_id` 吊销租约并核对临时角色已移除。
3. **[集群]** homelab `670bcd5b`：仅更新 `k8s/helm/manifests/personal-services/exam-website.yaml` 的镜像 pin（未加新必填环境变量，`METRICS_TOKEN` 暂未配置，保持仅管理员会话可访问 `/api/metrics`），`just check` 通过后 push；ArgoCD 自动同步并完成零中断滚动更新。

#### 验证

- 发布前（本地与 CI，已验证）：`pnpm check`（gitleaks 全历史 41 commits 0 leaks、`eslint`、`next typegen && tsc --noEmit`、`vitest run` 52 个测试文件 685 passed / 6 skipped、`drizzle-kit check`）全部通过；GitHub Actions `image` 工作流在 `ubuntu-24.04-arm` 与 `ubuntu-latest` 上分别完成原生 `docker build` 与真实 PostgreSQL 冒烟测试（`scripts/smoke-image.sh`）；GHCR 匿名请求多架构 manifest 返回 200 且 `Docker-Content-Digest` 与 pin 一致。
- 部署后（2026-12-09，已验证）：ArgoCD `personal-services` 与 `gateway` 均为 `Synced + Healthy`（修订 `670bcd5bcb23da51738277401f93b18aa158e55f`）；滚动更新完成，仅剩新 Pod `exam-website-7f7b975846-gjxst`（1/1 Running、重启 0 次、镜像与 pin 一致）；Pod 日志确认输出单行 JSON `ai_worker_started`（`[ai-marking] worker started: studio/main @ litellm.litellm.svc.cluster.local:4000, 1 at a time`）及带 `requestId` 的 `asset_access_denied`；公网 `https://exam.meirong.dev` 探查全部带 `x-request-id` 响应头：`/api/health` 200、`/api/health/live` 200、`/api/metrics` 401（`Cache-Control: no-store`）、`/` 307 到 `/login`、`/admin/help` 307 到 `/admin/login`、`/api/assets/tests/smoke/crops/a.png` 401。
- **未验证**：管理员/学生登录后的页面交互与新拆分答题器真机体验；`/api/metrics` 认证后的 200 抓取输出（线上尚未配 `METRICS_TOKEN` 与 Prometheus ScrapeConfig）；本地 Playwright `pnpm test:e2e`（受限于构建环境回环端口限制，本次未在本地跑 e2e）。

#### 回滚

`git revert 670bcd5b`（homelab 仓库）并 push 即可回到第 5 版。迁移 `0007_performance_indexes` 只增加索引，旧镜像兼容，不需要回滚数据库。

#### 已知遗留

- 如需 Prometheus 自动抓取 `GET /api/metrics`，后续在 Vault `secret/homelab/exam-website` 补充 `metrics_token`、在 `exam-website.yaml` 的 ExternalSecret 映射 `METRICS_TOKEN` 并添加对应的 ServiceMonitor / ScrapeConfig。

---

### 第 5 版 · `sha-c957a77` · 2026-12-09

- 镜像：`ghcr.io/meirongdev/exam-website:sha-c957a77c75ae6bca1fab647aff7701995e48fb90@sha256:eee29b8d42632d9735566debfc9a6a417bebb8ca45c3c8cdbac2a64f34f39c0f`
- homelab 提交：`6f9960e1`（2026-12-09 06:25:35 +0800，换镜像 pin；清单只改了这一行）　应用提交：`774ba20..c957a77`（`8ef2321` 应用侧、`c957a77` 离线流水线；中间的 `18fdba4` 只是第 4 版的记录）
- 18 套听力音频（90 个 Part）已链接到各自的听力卷，18 份听力卷已于 2026-12-09 发布，学生可以开始做听力。见部署步骤第 6 步：发布是你的决定，在还没有任何人听过这些音频的情况下做的。

#### 变更

- **管理员使用说明**：后台导航多了「使用说明」，页面 `/admin/help` 是完整手册（一份卷子的全流程、按任务查的步骤、各页面说明、名词、常见问题）；每个后台页（题库、审核试卷、学生账号、试卷成绩、学生作答）标题下多了一个默认收起的"这个页面怎么用"，里面是这一页的步骤和注意事项，链到手册对应的位置。只有管理员能看。
- **AI 预批写进手册**：不论有没有启用都在。手册页里有一行状态（已启用，模型名 / 未启用；和后台各页要不要显示 AI 控件是同一个判断），老师怎么用，以及一节默认收起的"技术人员：怎么启用 / 关闭"（环境变量、步骤、怎么确认生效、怎么关）。状态行只显示模型名，不显示接口地址和密钥。
- 手册的文字是 `src/features/admin/help/content.ts` 里的数据（镜像里没有 `src/`、`docs/`，运行时读不到文件）。`content.test.ts` 防过时：每个后台页要有条目；手册里写成「…」的界面文字必须在后台或学生端源码里存在；AI 预批的环境变量名必须和代码读的一致；"发布前需要解决"里英文提示的对照表必须是 `checks.ts` 真有的。
- **听力音频的应用侧**（音频已经在工作站做好，18 套，并归档到 Garage，见下一条和 [`listening-plan.md`](listening-plan.md) §5.13；**部署后已逐套链接到各自的草稿卷**，见部署步骤第 4 步）：
  - 音频**不经站点上传**：做好的 mp3 由 `pnpm attach-audio` 存进 Garage、更新 `parts.audio_asset`（key 带内容哈希，一个 URL 背后的内容永远不变）。站点只负责按链接播放。
  - 缓存（多人同时考同一份听力）：音频响应 `private, max-age=31536000, immutable`，浏览器一台设备只下载一次；服务端 8 MB 以内的文件整份放内存、并发未命中合并成一次存储读取，带哈希的音频不设短过期；`/api/assets/*` 支持单区间 `Range`（206/416，先鉴权），iOS Safari 播音频需要。
  - 学生端播放器：每个听力 Part 的播放器一直挂在页面上，切到别的 Part 录音不中断；考试模式一个按钮、没有进度条，**播完才算用掉一次**，次数存在浏览器本地（刷新、切 Part 都不归零，服务端不强制）；被来电等打断不算；加载失败有提示，不再白白用掉一次。次数由新列 `parts.audio_plays` 决定，默认 1（合成音频把“再听一遍”拼进了文件）；原来写死的“两次”不再有。练习模式仍用浏览器自带控件。
  - 审核页：听力 Part 标题下显示“听力录音 · 考试模式可播 N 次”和一个播放器，发布前可以逐个试听；没有音频的 Part 写“未关联音频”；发布前的问题提示从 `no audio uploaded` 改为 `no audio linked`（手册对照表同步）。
  - 手册：审核页说明和新增的“听力卷怎么配音频”写明音频不在后台上传。
  - **离线流水线 `pnpm listening`**（`scripts/`、`src/listening/`、`src/tts/`）：从答案键 PDF 的听力原文做出每个 Part 的 mp3。**只在工作站运行，不进镜像，对部署没有影响**（应用不引用这些目录）；列在这里是因为 `package.json` 和 `.env.example`（`TTS_*`、`ASR_*`、`SELF_HOSTED_HOSTS`，只给脚本用，线上 Pod 不需要）有变化。见 [`listening-plan.md`](listening-plan.md) §5。2026-12-09 已对 18 套真实卷子跑完（`ket-test-1` 没有答案键）：每套 20–21 分钟，质检 0 红；原文没有逐字人工校对，没有人听过成品。后来又加了每个 Part 的字幕（WebVTT / SRT）、批量运行（`--all`）、`status`，以及 `archive`：把音频、字幕、原文归档到对象存储的 `archive/listening/<slug>/<日期>-<哈希>/`（学生读不到，有测试；这一步是工作站对 Garage 的写入，不属于部署，每次要你点头，步骤见 deploy/README §5）。**2026-12-09 已执行：18 套 × 21 个文件（约 154 MB）写入 `archive/listening/<slug>/2026-12-08-<哈希>/`，逐个读回比对通过，再干跑全部是“已存在”**；只增加了 `archive/` 前缀下的对象，学生读不到，不影响线上行为。

#### 数据库迁移

`0006_part_audio_plays`：`parts` 加一列 `audio_plays smallint not null default 1`。向后兼容（旧镜像在迁移后仍能跑，只是不认这一列），**已先于换镜像对线上 `exam` 库执行并回读**：迁移记录 7 条；该列是 `smallint`、`not null`、默认 1，216 个 Part 全是默认值 1。迁移后、换镜像前，第 4 版照常运行（`/api/health` 200）。

#### 部署步骤（实际做的）

1. 推送 `main`（`8ef2321`、`c957a77`），`ci` 与 `image` 都通过。
2. **[集群]** 对线上库执行 `pnpm db:migrate`：经 port-forward 到 apps-pg，登录用 Vault 动态凭据 `database/creds/exam`（口令只在环境变量里）。**迁完按 `lease_id` 吊销自己这一条租约，不用 `-prefix`**（`-prefix` 会把线上 Pod 正在用的凭据一起吊销）；回读确认临时用户已不在。
3. **[集群]** homelab `6f9960e1`：换镜像 pin，push；没有新环境变量，没有改别的。ArgoCD 约 200 秒后同步，滚动更新完成（旧 Pod 终止后只剩一个新 Pod）。⚠️ pin 用的是 index digest（内含 linux/arm64 与 linux/amd64），不是 `image` workflow 日志里印出的单架构 digest，和第 4 版同一个注意点。
4. **[集群]** `pnpm attach-audio --slug <slug>`：18 套全部先干跑（全部通过，没有任何拒绝）再 `--apply`，每套 5 个 Part、`--plays` 取默认 1。每套输出「linked 5 Part(s): 5 file(s) uploaded」。登录库用 Vault 动态凭据（同第 2 步，同样按 `lease_id` 吊销），写 Garage 用 `exam-website` 的密钥（只在环境变量里）。（这一步结束时卷子仍是草稿，发布见第 6 步。）

5. **[集群] 部署后的数据修正（2026-12-09，对线上 18 份草稿听力卷）**。起因是复核发现 32 道听力题在库里还不能判分或被标了“需复核”，让 6 份卷子过不了发布闸：
   - `ket10-test-3` 的 25 道听力题：库里一直是 AI 建议，因为答案键没应用过。原因是它的 `key.json` 里没有阅读写作的答案（答案键 PDF 的第 119 页后直接是第 123 页，阅读写作答案那几页在扫描件里缺了），而 `apply-key` 一题被拒整份不写。做法：只拿听力那份卷子作临时文档应用 `apply-key --sheet`（25 题、0 个异议），再 `sync-keys ket10-test-3 --write`（先干跑，正好 25 题）。听力答案已逐个对过答案键 PDF 上印的答案表，25 题一致。**这套的阅读写作卷还是 AI 建议答案（31 题，另有 1 题标了需复核），答案键缺页，补不了，仍是草稿。**
   - 6 道标了“需复核”的题（AI 建议和答案键不一致）：都对着录音原文核过，答案键全部正确，AI 建议是错的（`ket-tests-12` 第 2 题还核对了三张选项图）。清掉“需复核”，来源仍是 `answer_key`，复核备注写明了依据。
   - 4 处加了可接受答案（来源记为 `admin`，因为可接受答案不再只是印的答案键）：`a2-key-2020-sample` 第 10 题加口语短形式；标签里已印 `£` 的两道价格题（`ket10-test-8` 第 9 题、`a2-key-2020-sample` 第 9 题）加带 `£` 的写法；`ket10-test-9` 第 9 题加连字符写成空格的写法。**没有改判分规则的代码**，也没有放宽拼写（拼错、复数仍判错，已用判分的规范化函数验过）。
   - 做法：一次性脚本，经 `updateItem`（过 Zod 校验），每题先核对库里现值正是复核过的那个才改，重跑是空操作；Vault 租约同样按 `lease_id` 吊销。只改了草稿听力卷。

6. **[集群] 发布 18 份听力卷（2026-12-09，你的决定：“先将能发布的听力都发布了，让用户可以开始听力练习”）**。一次性脚本，和后台“发布”按钮是同一个检查（`publishBlockers`）、同一个函数（`setPaperStatus`），只处理听力卷：18 份全部通过并发布，没有一份被拦下；阅读写作的 2 份草稿没动。从工作站发布不会让线上 Pod 的缓存立刻失效，靠过期时间兜底：已发布列表最多 30 秒，卷子内容最多 5 分钟，所以学生最迟几分钟内能看到，没有重启 Pod。

#### 验证

- 发布前（本地，提交前，已验证）：单元测试 652 个（含听力离线流水线的测试，那部分不进镜像）、e2e 22 个（新增 7 个：手册 3 个——导航进手册并且 AI 一节始终在、五个后台页的折叠说明能展开并链到手册、手册只给管理员；听力 4 个——管理员逐个听到已链接的音频并发布、`Range` 切片 / `immutable` 缓存头 / 未登录一律 401、考试模式按“播完才算”计次且刷新和切 Part 不归零、练习模式用浏览器控件）、`pnpm typecheck`、`pnpm lint` 通过；听力 e2e 里 Chromium 真的解码并播完了手工拼出的静音 mp3；`pnpm build` 通过，`/admin/help` 是部分预渲染。用同一份生产构建分别带、不带 `LLM_BASE_URL` / `LLM_MODEL` 启动，手册的状态行分别是“已启用，模型：…”和“未启用”，页面里没有接口地址和密钥。防过时的测试做过反向验证：故意改错一个按钮名、一个环境变量名、一条提示对照，对应的测试都失败。
- 部署后（2026-12-09，已验证）：ArgoCD `personal-services`、`gateway` 都是 Synced + Healthy，修订是 `6f9960e1`；新 Pod 1/1 Running、重启 0 次，镜像是上面的 pin；日志有 `[ai-marking] worker started: studio/main …`；`/api/health` 200，未登录访问 `/` 307 到 `/login`、`/admin/help` 307 到 `/admin/login`、`/api/assets/*` 401。
- 数据修正（2026-12-09，已验证）：库里 `updated_at` 在这次修正时间内的题恰好 33 道（25 + 8），全部在草稿听力卷里，已发布的 16 份阅读写作卷没动；听力题现在全部不是 AI 建议、没有“需复核”（`answer_key` 446、`admin` 4）；**用发布闸本身（`publishBlockers`，和后台发布按钮同一个检查）对线上 18 份听力卷逐份检查：18 份都没有阻塞项**，仍都是草稿。
- 发布后（2026-12-09，已验证）：库里听力卷 18 份都是 `published`、`published_at` 都有值，已发布的听力卷里没有一个 Part 缺音频；阅读写作仍是 16 份已发布、2 份草稿；Pod 仍是同一个（1/1 Running，没重启），近 5 分钟日志没有 error，`/api/health` 200，未登录访问 `/` 307、访问音频 URL 401。
- 音频链接（2026-12-09，已验证）：库里有音频的 Part 恰好 90 个，分属 18 份卷子，**全部是草稿**，`audio_plays` 全是 1；Garage 的 `tests/` 前缀下形如 `…/audio/listening-partN-<12位哈希>.mp3` 的对象恰好 90 个（151.9 MB，最大 2.35 MB，没超过 8 MB 的缓存上限），key 和库里的 90 个链接逐个一致；链接之后再干跑一遍，90 个全是「already linked」。
- **未验证**：管理员登录后的页面（`/admin/help` 的 AI 状态行、审核页每个 Part 下面的播放器）：没有用管理员口令登录线上，只验证了未登录的行为；线上的 `Range`（206/416）和 `immutable` 缓存头，只在 e2e 里验证过；iPhone / 安卓真机播放；**没有任何人听过这些音频**（质检是机器做的：逐句语音识别回读，加原文和答案键的对照）。

#### 回滚

- 回滚镜像：`git revert` homelab 的 `6f9960e1`，回到第 4 版。迁移 `0006` 只加了一列、带默认值，旧镜像不读它，**不需要回滚数据库**。已经链接的音频留在 Garage 和库里，旧镜像的播放器会按旧规则（写死两次）播它们，不会出错。⚠️ 但听力卷现在已发布，回滚镜像后学生用的是旧播放器：没有“播完才算”的计数、没有 `Range` 支持（iOS Safari 可能播不出来）。更稳的做法是先把听力卷取消发布，再回滚镜像。
- 某一套的音频有问题：先在后台审核页「取消发布」那份听力卷（学生立刻看不到；已经开着的作答不会被打断，已交卷的成绩保留），再用 `attach-audio` 指向新文件（key 带内容哈希，旧链接不受影响）后重新发布。`attach-audio` 只能改草稿卷。Garage 里的文件默认不删。

#### 已知遗留

- **学生在练习模式点"检查本部分答案"时，写作题会显示范文（没有范文就显示评分要点）作为"正确答案"**（`checkItems` 不跳过写作题，`displayAnswer` 对评分要点返回 `modelAnswer ?? notes`）。手册已如实写明，并提醒老师别把不想让学生看到的内容写进去；要不要改成不显示评分要点，另行决定。
- 已生成的 AI 草稿没有"重新生成"的入口（「再试一次」只在失败时出现）；老师补填评分要点后，已有草稿不会更新。手册已如实写"不能"。
- 手册没写、因为还没法从代码确认的：取消发布时正在进行的作答会怎样；已有人交卷的试卷取消发布、改答案再发布后，已交卷的成绩会不会变。
- 听力：考试模式的播放次数只在浏览器里限制（学生清了本地存储或换设备就有新的次数）；这是有意的，没有要防的对象。被 `attach-audio` 替换下来的旧音频默认留在 Garage 里，不会自动清理。听力卷的时长（`durationMin`）还是导入时的默认 30 分钟，后台没有地方改；合成音频的总长出来之后再看够不够：18 套的总长是 20.0–21.0 分钟（两份 A2 样卷允许 35 分钟，其余 30 分钟），都够，不需要改。
- **音色没有用耳朵选过**：`scripts/listening/voices.json` 是第一次猜的默认值。听力原文没有逐字人工校对，成品没有人听过，**卷子已经发布了，所以这件事现在是“边用边查”**：在后台审核页逐个 Part 听。特别要听拼写人名、电话、日期、价格的句子（`ket10-test-6` Part 2、`ket10-test-4`、`ket-tests-12` 里最多）。
- 判分的规范化没有处理货币符号：标签里已印 `£` 的数字题，学生再写 `£` 会被判错。现在只给两道听力题加了带 `£` 的写法；要不要在 `normalizeNumber` 里统一去掉前导货币符号（会影响已发布的卷子，需要新版本），另行决定。
- `ket10-test-3` 的阅读写作卷没有答案键（见部署步骤第 5 步），仍是草稿；它的听力卷已发布。
- **学生端的音频播放在线上还没有真人验证过**：`/api/assets` 的 `Range`（206/416）、`immutable` 缓存头、学生账号读得到已发布卷的音频，只在 e2e 里验过；没有用学生账号在线上点过，也没有 iPhone / 安卓真机。第一时间用一个学生账号在手机上做一份听力，发现问题就把那份卷子取消发布。
- `ket-test-1` 没有答案键 PDF，所以没有它的听力原文，也没有音频。`ket-tests-12` 的 `check.md` 里还留着一行已核实的误报。
- 最后一次改应用侧代码之后没有重跑 e2e（只跑了单元测试 652 个）。

### 第 4 版 · `sha-774ba20` · 2026-12-08

- 镜像：`ghcr.io/meirongdev/exam-website:sha-774ba202aa1cb419ff42797e467673d783d455ed@sha256:8d9793c12a1c5489e0edd9eb4ac931537d4cca334bbc6c9f892e855ccc8c88d3`
- homelab 提交：`53cb3448`（2026-12-08 21:12 +0800，开 AI 预批）、`92cfbc07`（21:19，换镜像 pin），一起 push　应用提交：`dd37f70..774ba20`
- 第 5 版上线前线上跑的是这一版（2026-12-09 核对：AI 预批是开着的，Studio 首选、DGX 兜底，日志有 `[ai-marking] worker started`）。

#### 变更

- **写作题 AI 预批**：学生交卷后，有内容的写作题进队列，一个串行 worker 经 LiteLLM 调自托管模型出草稿（建议分、评语、覆盖的内容要点、主要语言错误）。草稿只有管理员看得到，批改页上方的"AI 草稿"区块里点"套用到表单"只会填进表单，老师改完保存的才是最终结果，学生只看最终结果。草稿不计入任何总分，老师批改后留作对照。没配置 `LLM_BASE_URL` 和 `LLM_MODEL` 时不入队、页面没有任何 AI 控件。方案和实测见 [`writing-grading-plan.md`](writing-grading-plan.md) §8.3、§10。
- 管理员首页在"n 份写作待批改"后补"（m 份已有 AI 草稿）"；批改页在草稿排队或生成时每 4 秒自动刷新。
- 识别管线和 AI 预批共用的 LLM 客户端从 `src/ingest/llm.ts` 挪到 `src/llm/client.ts`（多了 `reasoningEffort`、单次超时和输出上限）；JSON 输出指令从读文件改成代码常量，因为镜像里没有 `src/`。
- 学生写作页和 AI 共用一个数字数的函数，学生看到的字数不变。
- 新增 `src/instrumentation.ts`：服务启动时按配置启动 worker。
- **Dockerfile**：构建后改成按白名单只留 `.next`、`node_modules`、`package.json`、`server.js`、`drizzle`。原因：`instrumentation.ts` 的 trace 不受 `outputFileTracingExcludes` 管，会把整个项目扫进 standalone，原来的"有源码就让构建失败"守卫会让 CI 挂掉（详见 [`writing-grading-plan.md`](writing-grading-plan.md) §10 第 6 条）。

#### 数据库迁移

`0005_writing_ai_drafts`：新表 `writing_ai_drafts`（AI 草稿和队列），只增不改。**已先于换镜像对线上 `exam` 库执行并回读**：迁移记录 6 条；表、主键、索引的属主都是 `exam`，外键 `writing_ai_drafts_response_fk` 在；原有的 25 份作答、484 条答案没动。迁移后、换镜像前，第 3 版照常运行（`/api/health` 200，Pod 没重启）。

#### 部署步骤（实际做的）

1. 推送 `main`（`ca52aac`、`774ba20`），`ci` 与 `image` 都通过。构建日志里 Dockerfile 的两段守卫（数据 / 密钥检查、白名单清理）在 amd64、arm64 上都执行成功。
2. **[集群]** 对线上库执行 `pnpm db:migrate`：经 port-forward 到 apps-pg，登录用 Vault 动态凭据 `database/creds/exam`（登录即 `SET ROLE exam`，表归 `exam`；口令只在环境变量里），迁完立即 `vault lease revoke`，临时用户随之删除。回读见上。
3. **[集群]** LiteLLM 专用虚拟 key `key_alias=exam-website`。按用户的决定 **Studio 首选、DGX 兜底**（原方案是不带 `aliases`、DGX 首选）：带 key 级 `aliases`（`studio/main`、`studio/qwen3.8-27b`、`qwen3.8-flash-next-tp2` 都改道到 `homelab/studio-first`，和 homelab 其他内部 key 同一个形状），白名单只有 `studio/main` 和 `homelab/studio-first`（不含云端模型），`max_parallel_requests: 1`、`rpm_limit: 60`、不过期。key 存在 LiteLLM 的 Postgres 里，git 管不到。原文放进 Vault `secret/homelab/exam-website` 的 `llm_api_key` 字段（经 stdin 写入）。
4. **[集群]** homelab `53cb3448`：ExternalSecret 加 `LLM_API_KEY`，Deployment 加 `LLM_BASE_URL=http://litellm.litellm.svc.cluster.local:4000/v1`、`LLM_MODEL=studio/main`。**没有改 NetworkPolicy**（原计划以为要）：exam-website 没有出站白名单，`personal-services` 的 `guard-private-egress` 只拒私网段、Pod CIDR 是例外，集群内的 LiteLLM 本来就连得上。
5. **[集群]** homelab `92cfbc07`：换镜像 pin。⚠️ `image` workflow 日志里 merge 的"Verify both architectures"那步印出的两行是**单架构** digest（arm64 `013d3bc…`、amd64 `fb146b9…`），不能钉；钉的 index digest 是按 index 媒体类型向 ghcr 取 manifest 得到的 `Docker-Content-Digest`（内含 linux/arm64 与 linux/amd64）。两个提交一起 push，ArgoCD 同步；ExternalSecret 多了字段后 Reloader 又滚动了一次，属预期。

#### 验证

- 发布前：单元测试 282 个、e2e 15 个、`pnpm check` 通过；对 Studio 的 Qwen4-35B-A3B 做过两次一次性的真实检查（14 篇合成作文 14/14 在期望范围内，平均 1.4 秒；e2e 服务器上学生交卷约 5 秒后出草稿，学生页没有）。
- key（2026-12-08，已验证）：LiteLLM 库里回读 `has_aliases`、`has_group` 都是 t；用这把 key 发一条批改形状的请求（`studio/main`、`reasoning_effort: none`、`max_tokens: 800`）200，`x-litellm-model-api-base` 是 Studio，推理 token 0，约 0.7 秒，spend log 的 `model_group` 是 `homelab/studio-first`；指名 `dgx/main` 403。
- 部署后（2026-12-08，已验证）：ArgoCD `personal-services`、`gateway` 都是 Synced + Healthy；只剩一个新 Pod 1/1 Running，镜像是上面的 pin；ExternalSecret `Ready=True`，Secret 里有 `LLM_API_KEY`；日志有 `[ai-marking] worker started: studio/main @ litellm.litellm.svc.cluster.local:4000, 1 at a time`；在 Pod 里用注入的 key 访问网关 `/v1/models` 返回 200；`/api/health` 200，未登录访问 `/` 307，`/api/assets/*` 401。
- **未验证**：线上还没出过一份真的草稿（没有用测试学生交卷，也没有在管理员页点过"生成 AI 草稿"），所以"交卷 → 入队 → 出草稿 → 学生页看不到"这条链路只在 e2e 环境里验证过。

#### 回滚

- 只关 AI 预批：`git revert` homelab 的 `53cb3448`（去掉 `LLM_*`），已排队的行留在表里不起作用，不影响批改和学生。
- 回滚镜像：`git revert` homelab 的 `92cfbc07`，回到第 3 版。迁移不用回滚：0005 只加了一张表，第 3 版不碰它；第 3 版也不读 `LLM_*`。

#### 已知遗留

- 打分还没有和老师的批改对照过；提示词措辞对分数敏感。开启后抽 20–30 份对照老师的批改（草稿表的 `score` 对 `responses.score`），再决定要不要继续显示建议分。
- 第 7 部分（看图）的图不会发给模型，要靠管理员在评分要点里写图的内容。
- Studio 不可用时网关会把请求降到 DGX（另一个模型），但草稿的 `model` 列记的仍是配置的 `studio/main`，对照分数时从草稿表分不出是谁出的；要分就按时间对 LiteLLM spend log 的 `api_base`（`key_alias=exam-website`）。
- 第 4 版上线前就已交卷、还没批改的写作没有草稿（只有新交卷的会自动入队），要在批改页点"生成 AI 草稿"。
- 学生首页的"最高分 / 最近一次"在待批改期间只含客观题（第 3 版起就有）。

### 第 3 版 · `sha-dd37f70` · 2026-12-08

- 镜像：`ghcr.io/meirongdev/exam-website:sha-dd37f708f00b6bb8230598b21f25d702dc2b20e2@sha256:fd12fb547fef467f2a7fbb9939afb8e493a54d940bafb23f1a0777a61f3d80a6`
- homelab 提交：`87a761fb`（2026-12-08 14:39 +0800）　应用提交：`66bcd0c..dd37f70`
- 第 4 版上线前线上跑的是这一版（2026-12-08 核对：Pod 1/1 Running，ArgoCD `personal-services`、`gateway` 都是 Synced + Healthy，`/api/health` 200，未登录访问 `/` 307 到 `/login`，未登录访问 `/api/assets/*` 401）。

#### 变更

- **管理员批改写作题**：管理员在学生作答页给每道写作题打 0 到满分的整数分、写评语；满分取题目分值，为 0 时默认 5，第一次批改后固定。
- **总分口径**：一份作答的写作全部批改完才并入总分和百分比，此前成绩页写"写作待批改"、总分只含客观题；没作答的写作交卷时自动记 0 分（所以留空写作的卷子满分变大，如 3/5 变 3/10）。
- 学生在成绩页看到自己的得分和老师评语，不能批改；管理员首页和试卷成绩页提示"n 份写作待批改"。
- 批改在一个事务里完成，并按成绩页同一个函数重算 `attempts.score / maxScore`，列表和成绩页不会不一致。

#### 数据库迁移

`0004_writing_grading`：`responses` 加 `feedback`（text）、`graded_at`（timestamptz），都可空。**已先于换镜像对线上 `exam` 库执行并回读**（迁移记录到第 5 条，两列可空，属主仍是 `exam`）。

#### 部署步骤（实际做的）

1. 推送 `main`，CI 构建多架构镜像（amd64 + arm64）。
2. **[集群]** 对线上库执行 `pnpm db:migrate`，回读确认两列存在。
3. homelab 仓库把镜像 pin 换成 `sha-dd37f70` 的多架构 index digest（由 ghcr 按 index 媒体类型取 manifest 得到，不要钉构建日志里的单架构 digest），并在镜像行旁边补了一条"带迁移的版本先迁移再换镜像"的注释；push，ArgoCD 同步。

#### 验证

- 单元测试 244 个、e2e 14 个、`pnpm check` 通过（合成数据）。
- 部署后的状态见上面（2026-12-08 核对）。**没有在真实学生数据上验证**：线上还没有学生作答。

#### 回滚

`git revert` homelab 的 `87a761fb`，镜像回到第 2 版。迁移不用回滚：两列可空，第 2 版不读它们。

#### 已知遗留

- 学生首页的"最高分 / 最近一次"待批改期间只含客观题，没有"写作待批改"标记（作答历史页有）。
- 管理员总览的平均 / 最高 / 最低混合了"已含写作"和"暂只含客观题"的百分比，页面有脚注。
- 改分直接覆盖不留历史；批改动作没有限流。

### 第 2 版 · `sha-66bcd0c` · 2026-12-07

- 镜像：`ghcr.io/meirongdev/exam-website:sha-66bcd0cd70a4ea26cc3a0f451341cd50c98b93d6@sha256:596780e347cf981ff15e9c8855064389c7e26fdd784c4d8c69b9eecb889a583b`
- homelab 提交：`b81e5a09`（2026-12-07 17:31 +0800）　应用提交：`7445d49..66bcd0c`

#### 变更

- **管理员查看学生成绩**：按试卷看每个学生（含没做的）的得分，点进看逐题作答、对错和答案键；未交卷的考试只显示状态，不代为判分（方案 [`admin-results-plan.md`](admin-results-plan.md)）。
- **时间统一用新加坡时区**：此前学生页按容器的 UTC 显示，早 8 小时；现在所有给用户看的时间经 `src/time.ts`（`APP_TIME_ZONE` 可改）。

#### 数据库迁移

无。

#### 部署步骤（实际做的）

换镜像即可：homelab 仓库换镜像 pin → push → ArgoCD 同步。Vault 和数据库都不用动。

#### 验证

没有留下仓库记录。

#### 回滚

`git revert` homelab 的 `b81e5a09`，镜像回到第 1 版；没有迁移，不涉及数据库。

### 第 1 版 · `sha-7445d49` · 2026-12-07（首次部署）

- 镜像：`ghcr.io/meirongdev/exam-website:sha-7445d499211a598a2b11f0fff72e455b653f8105@sha256:ae2dd214a8f9d5d1ae83d98be6e3531a18b938571cde7f4998de994ea5255a8b`
- homelab 提交：`a9d16488`（2026-12-07 13:02 +0800）　应用提交：从项目起点到 `7445d49`

#### 变更

首次部署，应用当时的全部功能：

- **题库与审核**：KET 套题的结构化模型和服务端判分；扫描件经自托管多模态模型识别导入；答案键 PDF 填答案（与 AI 建议不一致的题会标记复核）；管理员审核编辑器（确认 AI 建议答案，发布 / 取消发布；未确认的答案不能用于判分）。
- **学生端**：管理员创建账号（没有自助注册）；练习模式和考试模式（计时、题目导航、标记、交卷检查）；自动保存，网络断了未发送的答案存在浏览器、恢复后补发；成绩页、只重做错题 / 全部重做；连续输错口令锁定、管理员解锁。
- **运行方式**：页面图、裁剪图、音频放 Garage（S3），经鉴权后由应用转发；同一份卷子的学生视图在进程内共享缓存，资源只做浏览器私有缓存；单副本、非 root、只读根文件系统；镜像由 GitHub Actions 原生构建 amd64 + arm64。

#### 数据库迁移

`0000_init`、`0001_students_attempts`、`0002_attempt_snapshots`、`0003_login_lockout`：首次初始化库时执行（`pnpm db:migrate`）。

#### 部署步骤（实际做的）

完整步骤和命令在 `deploy/README.md` §4–§5。概括：

1. 镜像由 CI 构建并推到 ghcr（包是 public，集群不需要 `imagePullSecret`）。
2. **[集群]** Garage 里建 bucket `exam-assets` 和 key `exam-website`；Vault 写 `secret/homelab/exam-website`（`auth_secret`、`admin_password`、S3 凭据）；apps-pg 里建租户 `exam`（属主组 `NOLOGIN`，只走 Vault 动态凭据）。
3. **[集群]** 先初始化数据库和数据，再部署：`pnpm db:migrate`，`pnpm migrate-data`（干跑 → `--apply` → `--verify-only`）：728 个素材文件读回一致，数据库逐表摘要一致，学生表为空。Pod 里没有 initContainer，不建表、不导数据。
4. homelab 仓库侧：清单复制进 `personal-services`（Deployment、Service、ServiceAccount、VaultDynamicSecret、ExternalSecret）和 `gateway`（HTTPRoute）；apps-pg 的 initdb、`database.tf`、夜备脚本、homepage、Uptime Kuma 一并补上。
5. push 后 ArgoCD 同步。

#### 验证

2026-12-07 当时：`personal-services` 与 `gateway` 都是 Synced + Healthy，Pod 1/1 Running，HTTPRoute `Accepted` 与 `ResolvedRefs` 为 True，`https://exam.meirong.dev/api/health` 返回 200，未登录访问 `/` 与 `/admin` 跳登录页，`/api/assets/*` 返回 401。**没做的**：管理员登录后看 18 套试卷、16 份已发布、图片正常（需要管理员口令，由人来做）；还没有看到过一次真正的夜备产物（见 `deploy/README.md` §4 第 8 步）。

#### 回滚

首次部署，没有可回滚到的上一版；撤销部署 = 在 homelab 仓库删掉清单。

#### 已知遗留

- 管理员登录没有限流。
- 数据库只有夜备一份，没有 PVC。
