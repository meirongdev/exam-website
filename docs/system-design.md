# 系统设计：KET 在线练习平台

> 状态：草案 v0.1（2026-12-05）
> 参考：Cambridge 机考（Inspera 播放器）的作答体验；素材来自 `WeDrive/翰林国际教育A/试题库/KET套题（整套练习用）`

## 1. 目标与范围

把机构内部的 KET（A2 Key，2020 新版题型）纸质/扫描套题转换成**接近 Cambridge 机考体验**的网页试卷，让学生反复练习、自动判分。

**本期范围**
- 素材：本地 `1/` 中的 Test 1（见 §2）。
- Reading & Writing（Part 1–7）在线作答；Listening 题目一并导入，**补齐音频后再开放**。
- Speaking：口语脚本与看图材料只读展示。
- 客观题自动判分；写作题（R&W Part 6、7）收集作答，由老师批改（后续可加 AI 辅助评分）。
- 管理员（老师）端：导入扫描 PDF → AI 识别 + 建议答案 → 人工审核确认 → 发布。

**不在本期**
- Speaking 在线作答（口试需要考官互动）。
- 公开注册/对外售卖。这是个人网站，部署在自己 homelab 的 k3s 集群，无需 ICP 备案，不接入企业微信。**题目来自 Cambridge 官方出版物，网站必须登录才能访问，不得公开。**

## 2. 素材现状（调研结果）

**范围决定：只使用本地已有的文件。** 微盘中 `2/`–`32/` 未下载到本地，不纳入；以后有新素材再按同一流程导入。

本地实际可用文件（全部在 `1/`）：

| 文件 | 内容 | 处理 |
|---|---|---|
| `Test.pdf`（16 页） | Test 1 完整试卷：Reading & Writing Part 1–7（题 1–32）+ Listening Part 1–5（题 1–25）。**纯扫描图片，无文字层** | 视觉识别导入 |
| `Speaking.pdf`（3 页） | Test 1 口语考官脚本（Part 1–2，含中文注释） | 作为“口语材料”只读展示 |
| `Speaking(1).pdf`（1 页） | Test 1 口语看图材料（不同食物的图片） | 同上，与口语脚本一起展示 |
| `Test 1 audio/` | **空**（音频未下载） | — |

由此得到的约束：

| 缺失 | 影响与对策 |
|---|---|
| **没有答案键** | 所有答案在审核编辑器中录入。允许 AI 先给出“建议答案”，但必须由管理员逐题确认后才能发布（见 §7） |
| **没有听力音频** | Listening 题目照常导入，但**音频缺失的 Part 不可发布**；后台支持之后为每个 Part 上传音频。首期上线只开放 Reading & Writing |
| 每部分右上角的“Listening test audio”二维码 | 忽略，不依赖外部音频链接 |

## 3. KET 题型 → 系统题型映射

A2 Key（2020 版）结构，与样卷 Test 1 一致：

| 试卷 | Part | 题号 | 形式 | 系统 `itemType` | 判分 |
|---|---|---|---|---|---|
| R&W | 1 | 1–6 | 看告示/便条，三选一 | `mcq` | 自动 |
| R&W | 2 | 7–13 | 3 篇短文，题目匹配 A/B/C | `mcq`（共享选项组） | 自动 |
| R&W | 3 | 14–18 | 长文章三选一 | `mcq` | 自动 |
| R&W | 4 | 19–24 | 完形填空（选词） | `cloze_select`（文中下拉框） | 自动 |
| R&W | 5 | 25–30 | 开放式完形，每空一个词 | `cloze_text`（文中输入框） | 自动 |
| R&W | 6 | 31 | 短邮件写作（25+ 词） | `writing` | 老师批改 |
| R&W | 7 | 32 | 看三幅图写故事（35+ 词） | `writing` | 老师批改 |
| Listening | 1 | 1–5 | 听音选图 | `mcq_image` | 自动 |
| Listening | 2 | 6–10 | 听音填表（一个词/数字/日期/时间） | `gap_text` | 自动 |
| Listening | 3 | 11–15 | 三选一 | `mcq` | 自动 |
| Listening | 4 | 16–20 | 三选一（可能带图） | `mcq` | 自动 |
| Listening | 5 | 21–25 | 人物/地点与 A–H 匹配 | `matching`（下拉或拖拽，选项可复用/不可复用可配置） | 自动 |

每个 Part 自带的 **Example（第 0 题）** 作为只读示例展示，不计分。

## 4. 学生端体验（对标 Inspera）

> 参考链接需要登录（返回 403），以下基于 Cambridge 机考的公开体验整理，后续可按实际截图补充。

```
┌────────────────────────────────────────────────────────────────────┐
│ 学生名  ·  KET Test 1 · Reading & Writing      ⏱ 52:14    ☰  🔊   │  ← 顶栏：计时、菜单、音量
├──────────────────────────────┬─────────────────────────────────────┤
│                              │  Part 3 · Questions 14–18           │
│   阅读材料 / 图片              │  14  What does Anna say ...?         │
│   （可滚动、可高亮）            │     ○ A ...   ○ B ...   ○ C ...      │
│                              │                       [🚩 标记复查]  │
├──────────────────────────────┴─────────────────────────────────────┤
│ Part1 ①②③④⑤⑥ │ Part2 ⑦⑧… │ Part3 ⑭⑮… │ …           ◀  ▶  [交卷] │  ← 底部导航
└────────────────────────────────────────────────────────────────────┘
```

**核心功能**
- **分栏布局**：材料在左、题目在右（窄屏改为上下）；Part 4/5 直接在文章中内嵌下拉框/输入框。
- **底部题号导航**：显示已答/未答/已标记状态，可任意跳题；上一题/下一题。
- **标记复查**（flag）、**交卷前检查页**（列出未答、已标记的题）。
- **计时器**：考试模式按官方时长（R&W 60 分钟、Listening 约 30 分钟），到时自动交卷；练习模式可关闭计时。
- **听力**：考试模式每段自动播放两遍、不可拖动进度（贴近真考）；练习模式可暂停、回放、调速。
- **写作**：带实时词数统计的文本框（提示 25+/35+ 词）。
- **文字高亮、放大**：阅读材料可高亮；全局字号调节。
- **自动保存**：每次作答即保存到服务端，断网/刷新后可续答。

**两种模式**
| | 考试模式 | 练习模式 |
|---|---|---|
| 范围 | 整卷（R&W 或 Listening） | 任选 Part，或“只练错题” |
| 计时 | 有，到时自动交卷 | 可选 |
| 反馈 | 交卷后统一出分 | 每题提交后即时显示对错与答案 |
| 听力 | 自动播放两遍 | 自由控制 |

**成绩页**：总分、各 Part 得分、每题对错与正确答案、原文/听力原文定位（若有）；入口“重做错题”“再做一遍”；历次成绩趋势。

## 5. 老师端

1. **导入**：选择一个套题文件夹（或上传 PDF + 音频 + 答案）。
2. **自动识别**：生成整卷草稿（见 §7）。
3. **审核编辑器**：左侧原扫描页，右侧识别结果，逐题核对；可编辑题干/选项/答案、调整裁剪图片、为听力 Part 绑定音频片段。`needsReview` 的题高亮，全部确认前不能发布。
4. **发布**：选择可见班级、默认模式（考试/练习）。
5. **批改写作**：按 Cambridge 写作评分标准打分 + 评语。
6. **班级报表**：每套题平均分、每题正确率（找出普遍错题）、学生个人进度。

## 6. 总体架构

```
                ┌──────────────────────────────┐
  学生/老师浏览器 │  Next.js (App Router, React) │
  (手机/平板/PC) ─▶  · 学生作答 UI · 老师后台     │
                │  · Route Handlers / Server    │
                │    Actions（API）              │
                │  · 判分服务（纯函数，服务端）     │
                └───────┬──────────────┬────────┘
                        │              │
              ┌─────────▼───┐   ┌──────▼──────────┐
              │ PostgreSQL  │   │ 本地文件卷 /data  │
              │ (Drizzle)   │   │ 扫描页/裁剪图/音频 │
              └─────────────┘   └──────▲──────────┘
                                       │
              ┌────────────────────────┴───────────┐
              │ 导入 CLI（本地运行：pnpm ingest <目录>）│
              │ PDF→图片 → 多模态模型识别 → 校验      │
              │ → 草稿入库 → 裁剪图片 → 音频分段        │
              └────────────────────────────────────┘
```

| 层 | 选型 | 理由 |
|---|---|---|
| 前后端 | Next.js + TypeScript | 一个仓库搞定 UI 与 API；服务端判分，答案不下发给浏览器 |
| 数据库 | PostgreSQL + Drizzle ORM；本地开发/测试用 PGlite（进程内 Postgres，无需服务） | 关系清晰（卷/Part/题/作答）；JSONB 存题型特有字段；纯 JS 驱动，无原生二进制，amd64/arm64 通用 |
| 校验 | Zod | 题目 schema 唯一来源，识别结果、API、前端共用 |
| 存储 | PVC 挂载到 `/data/assets`，通过存储接口封装，需要时可换 MinIO/S3 | 用户少，无需 CDN；**图片/音频经 Next.js 鉴权后才返回**，版权素材不会被直链访问 |
| 识别 | 自托管多模态模型（Qwen-VL 系），OpenAI 兼容接口，JSON schema 约束输出 + Zod 校验 | 扫描件无文字层；需理解 KET 版式并输出结构化 JSON；版权素材不出本地网络 |
| PDF 渲染 | pdftoppm（poppler）或 pdf.js | 页面转 PNG |
| 导入执行 | CLI（`pnpm ingest <目录>`）：在 Mac 上读取微盘文件夹，经 `kubectl port-forward` 连接集群数据库并上传资源；或打包素材后以 k8s Job 运行；无需队列 | 导入是低频任务；审核编辑仍在网站后台完成 |
| 登录 | Auth.js：管理员（你）邮箱登录；学生账号由管理员创建（用户名 + 密码），不开放注册 | 个人网站、用户少；学生可能是未成年人，不采集非必要信息 |
| 部署 | homelab **k3s**：见 §6.1 | 已有集群，统一用 k8s 清单管理 |
| 备份 | CronJob 每日 `pg_dump` + 资源 PVC 备份，同步到集群外（NAS/另一台机器） | 题库审核结果和学生成绩是人工成果，丢失代价高 |

### 6.1 k3s 部署

集群已具备 PostgreSQL、Longhorn/NFS、cert-manager、Cloudflare Tunnel、镜像仓库与 GitOps，节点为 amd64 + arm64 混合。本项目**只部署应用本身，基础设施全部复用**。

```
                 Internet
                    │  Cloudflare Tunnel（已有）
             ┌──────▼───────┐
             │ Traefik      │  k3s Ingress；cert-manager（已有）签证书
             └──────┬───────┘
     namespace: exam│
   ┌────────────────▼──────────────┐      ┌──────────────────────────┐
   │ Deployment: exam-app (2 副本)  │─────▶│ 集群已有 PostgreSQL        │
   │  多架构镜像，可调度到任意节点      │      │  新建库 exam + 专用账号     │
   │  initContainer: pnpm db:migrate│      └──────────────────────────┘
   │  挂载 PVC: exam-assets (RWX)   │
   └────────────────────────────────┘
   CronJob: exam-db-backup（每日 pg_dump → 集群外存储；若已有统一备份方案则复用）
   Job: exam-import（按需，导入一套题）
```

| 资源 | 说明 |
|---|---|
| 镜像 | 多阶段 Dockerfile，Next.js `output: "standalone"`；`docker buildx` 构建 **`linux/amd64,linux/arm64` 多架构镜像**，推送到集群已有 registry；基础镜像选 `node:XX-bookworm-slim`（两种架构都有，poppler 可用 apt 安装） |
| 原生依赖 | `sharp`（裁图）有 amd64/arm64 预编译包；`mupdf`（PDF 渲染）与 PGlite 为 WASM，无架构限制 |
| 清单 | `deploy/k8s/`：Kustomize（`base/` + `overlays/homelab/`），由现有 GitOps 同步；镜像 tag 用 git SHA，不用 `latest` |
| 数据库 | 在已有 PostgreSQL 中建 `exam` 库与专用最小权限账号；连接串放 Secret |
| 配置 | `ConfigMap`：站点 URL 等；`Secret`：`DATABASE_URL`、`AUTH_SECRET`（识别在本地运行；若以 k8s Job 导入，再加 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`），按集群现有方式加密管理，**明文密钥不进仓库** |
| 存储 | `exam-assets` PVC 使用 Longhorn RWX 或 NFS StorageClass → app 可多副本、可跨节点漂移 |
| Ingress | Traefik `Ingress` + cert-manager 注解；外网经现有 Cloudflare Tunnel 暴露。可选：Cloudflare Access 作为额外一层登录保护 |
| 迁移 | `initContainer` 执行 `pnpm db:migrate`（drizzle 迁移，记录在 `__drizzle_migrations` 表，已执行的不会重复） |
| 健康检查 | `/api/health`（检查 DB 连接）作为 readiness/liveness 探针 |
| 资源 | app `requests 128Mi / limits 512Mi`；导入 Job 渲染 PDF 时 limits ~1Gi |
| 会话 | 使用数据库会话或 JWT，不依赖单实例内存，保证多副本下登录状态一致 |

## 7. 导入识别管线

```
Test.pdf ──▶ ① 渲染页面 PNG（200 dpi）
             ② 版面切分：按 "PART n / QUESTIONS a–b" 识别 Part 边界
             ③ 每个 Part 调一次模型（附该 Part 的页面图 + 对应题型的 JSON schema + KET 题型说明）
             ④ 输出：题干、选项、示例题、图片区域坐标（bbox）
             ⑤ 按 bbox 裁剪图片（告示、听力选图、写作看图）→ 资源卷
             ⑥ 另一次独立调用让模型作答阅读题 → 作为“建议答案”（answerSource = ai_suggested）
             ⑦ Zod 校验 + 一致性检查 → 草稿入库，问题项标记 needsReview
（可选）答案键文件 ──▶ 识别后覆盖建议答案（answerSource = answer_key）
（可选）音频文件 ────▶ 后台为对应 Listening Part 上传/绑定
```

**答案来源与发布规则**
- `answerSource`：`answer_key`（来自答案文件）| `ai_suggested`（模型作答）| `admin`（管理员手填或确认）。
- **只有 `answer_key` 或 `admin` 来源的答案可以发布**；`ai_suggested` 必须经管理员逐题点“确认”或修改后才变为 `admin`。
- 听力题没有音频，模型无法作答，答案只能由管理员填写。
- 写作题无标准答案，可录入范文/评分要点（可选）。

**一致性检查（自动）**
- 题号连续且数量符合 KET 规格（R&W 32 题、Listening 25 题）。
- 选择题答案在选项范围内；Part 2 答案 ∈ {A,B,C}；Listening Part 5 答案 ∈ {A..H} 且不与示例重复。
- Part 5 / Listening Part 2 答案为单个词（或数字/日期/时间）。
- 存在未确认的 `ai_suggested` 答案 → 禁止发布。
- 有答案键时，若模型作答与答案键不一致则提示复核（常能发现识别错误）。

**成本估算**：Test 1 共 16 页，约 12 次识别调用 + 1 次建议答案调用，一次性成本很低；结果入库后不再重复调用。

## 8. 数据模型

```
Test(id, number, title, status: draft|published, sourceFolder)
Paper(id, testId, kind: reading_writing|listening, durationMin)
Part(id, paperId, number, instructions, stimulus JSONB, audioAssetId?)
     -- stimulus: 共享材料（文章、告示图、表格、选项组 A–H 等）
Item(id, partId, number, itemType, prompt JSONB, answerKey JSONB,
     answerSource: answer_key|ai_suggested|admin, points, isExample, needsReview, sourcePage, explanation?)
Asset(id, kind: page|image|audio|pdf, url, testId, meta JSONB)
SpeakingMaterial(id, testId, scriptAssetId, visualsAssetId)   -- 只读展示

Student(id, username, displayName, passwordHash, disabled, failedLogins, lockedUntil)   -- M2 已实现；管理员为单账号（ADMIN_PASSWORD）
Class(id, teacherId, name, joinCode)
Enrollment(classId, studentId)
Assignment(id, classId, testId|paperId|partIds[], mode: exam|practice, dueAt?)

Attempt(id, studentId, paperId, mode, itemIds JSONB, retryOf?, startedAt, deadlineAt?,
        submittedAt?, score?, maxScore?)                         -- M2 已实现
        -- 每个学生每份试卷最多一个未交卷的考试（部分唯一索引）
Response(attemptId, itemId, value, flagged, checked, status?, score?,
         maxScore?, correctAnswer?, explanation?, updatedAt)   -- M2 已实现；后三项为判分时的快照；写作批改字段在 M3 增加
```

`answerKey` 示例：
```json
{ "type": "mcq", "correct": "B" }
{ "type": "cloze_text", "accepted": ["to"], "caseSensitive": false }
{ "type": "gap_text", "accepted": ["7.15", "7:15", "quarter past seven"], "kind": "time" }
{ "type": "matching", "correct": "F" }
```

**答案不随题目下发**：作答期间 API 只返回 `prompt`；交卷（考试模式）或单题提交（练习模式）后才返回 `answerKey` 与解析。

## 9. 判分规则

- 客观题每题 1 分（与 KET 一致）。
- 文本题规范化：去首尾空格、合并多余空格、统一全角/半角、忽略大小写、去句末标点；时间/日期/数字按 `kind` 做格式归一（`7.15` ≡ `7:15`；`3` ≡ `three` 可配置）。
- **拼写必须正确**（KET 官方要求），不做模糊匹配；允许的变体全部显式写进 `accepted`。
- 写作题不计入自动分，成绩页显示“待批改”；老师批改后更新总分。
- 成绩显示：原始分 / 满分、百分比、各 Part 得分。Cambridge English Scale 换算表作为后续可选配置（各套换算不同，不硬编码）。
- 判分函数纯函数化，放在 `src/grading/`，每种题型 + 每条规范化规则都有单元测试。

## 10. 主要接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/tests` | 学生可见的套题列表 |
| POST | `/api/attempts` | 开始一次作答（paper/part 范围、模式） |
| GET | `/api/attempts/:id` | 题目（不含答案）+ 已保存作答 + 剩余时间 |
| PUT | `/api/attempts/:id/responses/:itemId` | 自动保存单题作答/标记 |
| POST | `/api/attempts/:id/items/:itemId/check` | 练习模式单题判分 |
| POST | `/api/attempts/:id/submit` | 交卷 → 判分 → 返回成绩 |
| POST | `/api/attempts/retry-wrong` | 基于某次作答生成“错题重做” |
| PATCH | `/api/admin/items/:id` | 审核编辑 |
| POST | `/api/admin/tests/:id/publish` | 发布 |
| PUT | `/api/admin/responses/:id/grade` | 写作批改 |

计时以服务端 `startedAt + duration` 为准，前端倒计时仅作展示；超时提交按截止时刻判定。

## 11. 里程碑

| 阶段 | 内容 | 验收 |
|---|---|---|
| M1 ✅ | schema + 判分模块；导入管线跑通 Test 1；管理员审核编辑器（含确认建议答案） | Test 1 R&W 全部题目与答案经确认入库（代码已完成；答案待管理员逐题确认） |
| M2 ✅ | 学生端练习模式 + 考试模式（计时、导航、标记、交卷检查）、成绩页、错题重做；最小学生账号（管理员创建，无自助注册）（方案见 [`m2-plan.md`](m2-plan.md)） | 学生可完整做 Test 1 R&W 并正确出分（需先在后台确认答案并发布） |
| M3 | 写作作答收集与批改；口语材料只读页 | 管理员可批改 Part 6/7 |
| M4 | 成绩历史/趋势、班级与布置作业（如需要）；k3s 部署上线 | 学生通过域名登录使用 |
| 后续 | 上传听力音频后开放 Listening；导入更多套题 | — |

## 12. 待确认问题

1. ~~答案来源~~ 已确认：只用本地文件，无答案键 → AI 建议答案 + 管理员确认。
2. ~~素材范围~~ 已确认：只导入 `1/` 中的 Test 1。
3. ~~部署环境~~ 已确认：个人网站，部署在 homelab k3s，无需备案。
4. ~~账号方式~~ 已确认：不接入企业微信；管理员创建学生账号。
5. **写作批改**：管理员人工批改即可，还是希望接入 AI 给出建议分与评语？
6. **Inspera 参考页**需要登录才能访问，如有特别想复刻的交互（如拖拽、笔记、高亮），请提供截图。
7. ~~k3s 现有设施~~ 已确认：基础设施齐全，节点 amd64 + arm64，镜像需多架构构建。
