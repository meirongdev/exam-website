# 架构与详细设计文档

> 本文档描述 **`exam-website` 当前已实现的真实架构、模块划分、数据模型、性能与安全边界以及核心架构决策（ADR）**。
>
> 历史初期设计草案见 [`system-design.md`](system-design.md)（v0.1，含原始产品背景与 KET 题型对照）；各专题实施细节见 [`m2-plan.md`](m2-plan.md)、[`admin-results-plan.md`](admin-results-plan.md)、[`writing-grading-plan.md`](writing-grading-plan.md)、[`admin-help-plan.md`](admin-help-plan.md)、[`listening-plan.md`](listening-plan.md)；部署与版本变更见 [`../deploy/README.md`](../deploy/README.md) 与 [`release-log.md`](release-log.md)。

---

## 1. 设计目标与核心不变量

本系统是一个部署在 homelab k3s 集群上的 KET（A2 Key）在线练习与阅卷平台。架构围绕五条硬性不变量构建：

1. **题目准确性优先于一切**：所有导入内容默认为草稿，未经确认的 AI 建议答案（`answerSource = ai_suggested`）与缺少音频的听力卷会被发布闸（`publishBlockers`）拒绝发布；学生端开卷前也会再次校验。
2. **答案键永不提前下发**：发往学生浏览器的试卷对象必须经过 `src/attempts/view.ts` 脱敏并深度冻结（`deepFreeze`）；判分只在服务端纯函数模块 `src/grading/` 中执行，交卷/检查时将判分依据冻结为响应快照。
3. **版权素材与学生作文不出自托管边界**：仓库与容器镜像不含任何真实试卷数据；线上素材仅存于 homelab 的 `apps-pg` 与 Garage S3，且只经应用鉴权后返回；视觉识别、听力 TTS/ASR 与写作 AI 预批均只允许调用自托管端点。
4. **单副本甜点架构**：面对数十人规模的班级练习，线上固定单副本运行，用进程内缓存与 PostgreSQL `SKIP LOCKED` 队列替代 Redis/独立消息中间件，以最低运维复杂度获得毫秒级响应。
5. **以静态测试和类型守卫约束架构不漂移**：题型穷尽检查（`src/schema/item-types.ts`）、客户端/服务端与学生/管理端模块边界（`src/architecture.test.ts`）、后台手册与界面文案一致性（`src/features/admin/help/content.test.ts`）均在 `pnpm test` 中自动执行。

---

## 2. 总体架构

系统分为**在线 Web 服务**（运行在 k3s 单副本 Pod）与**离线工作站制作管线**（本地运行，不打进容器镜像）两大部分：

```mermaid
flowchart TB
  subgraph Client["浏览器 (手机 / 平板 / PC)"]
    StudentUI["学生端 UI (Player / 成绩 / 错题重做)"]
    AdminUI["管理端 UI (审题 / 学生 / 成绩 / 写作批改 / 手册)"]
  end

  subgraph Ingress["集群入口"]
    CF["Cloudflare Tunnel + Cilium Gateway (exam.meirong.dev)"]
  end

  subgraph WebApp["Next.js 16 单副本服务 (output: standalone)"]
    Proxy["src/proxy.ts (x-request-id 关联 + Cookie 快检)"]
    RSC["App Router RSC + Error/NotFound 边界"]
    Actions["Server Actions (src/lib/action.ts 统一鉴权、日志、指标与错误处理)"]
    AssetAPI["Route Handler: /api/assets/* (鉴权 + ByteCache + 零拷贝 Range/304)"]
    OpsAPI["Route Handlers: /api/health* & /api/metrics (鉴权)"]
    Domain["领域服务层 (attempts / content / grading / auth)"]
    Caches["进程内缓存 (contentCaches / activeStudentCaches / ByteCache)"]
    AIWorker["后台写作预批 Worker (instrumentation.ts 启动 + onRequestError)"]
  end

  subgraph Infra["homelab 基础设施"]
    PG[("PostgreSQL (apps-pg / 本地 PGlite)")]
    S3[("Garage S3 (本地 ASSETS_DIR)")]
    LLM["自托管 LiteLLM (仅私网/集群内)"]
  end

  subgraph Workstation["离线工作站 CLI (不进镜像)"]
    Ingest["pnpm ingest / apply-key / sync-keys"]
    Listening["pnpm listening (extract → check → plan → synth → build → qa → archive)"]
    Ops["pnpm db:migrate / migrate-data / attach-audio"]
  end

  StudentUI & AdminUI --> CF --> Proxy
  Proxy --> RSC & Actions & AssetAPI
  CF --> OpsAPI
  RSC & Actions --> Domain
  AssetAPI --> Domain & Caches
  Domain --> Caches & PG
  Caches -.回源.-> PG & S3
  AIWorker --> PG & LLM

  Ingest & Listening & Ops -.port-forward / 内网.-> PG & S3 & LLM
```

---

## 3. 目录结构与模块划分

### 3.1 在线 Web 运行时（`src/` 核心）

| 目录 / 文件 | 职责 | 边界特性 |
|---|---|---|
| `src/schema/` | `content.ts`（Zod 4 唯一真相源）与 `item-types.ts`（编译期穷尽题型注册表） | 纯 TS，零 IO，前后端与脚本共用 |
| `src/grading/` | `grade.ts`（客观题判分、总分汇总）、`normalize.ts`（答案规范化）、`words.ts`（词数统计）、`prompts/mark-writing.ts`（写作预批提示词） | 纯函数，零 IO |
| `src/db/` | `schema.ts`（9 张表与索引定义）、`index.ts`（Postgres Pool / PGlite 双驱动）、`pglite-dirs.ts` | 仅服务端与 CLI 脚本 |
| `src/storage/` | `store.ts`（`AssetStore` 接缝、路径规范化与不可变 key 判断）、`fs-store.ts`、`s3-store.ts`、`byte-cache.ts`（LRU + 单飞去重 + ETag）、`range.ts`、`assets.ts` | 仅服务端与 CLI 脚本 |
| `src/cache/` | `ttl-cache.ts`（带 TTL、LRU 上限、并发单飞去重与代次失效的通用缓存） | 纯内存结构 |
| `src/auth/` | `admin.ts`、`student.ts`（HMAC-SHA256 签名 Cookie、`React.cache` 渲染级去重） | `import "server-only"` |
| `src/lib/` | `action.ts`（`adminAction` / `studentAction` 统一鉴权、耗时指标、日志、错误分级 `retryable`、`refresh()`、`unstable_rethrow`）、`logger.ts`（零依赖单行 JSON 日志与错误脱敏）、`metrics.ts`（零依赖 Prometheus v0.0.4 指标注册表与 Bearer 常量时间校验）、`request-id.ts`（读取 `x-request-id`）、`client-action.ts`（客户端网络异常兜底）、`params.ts`（`parsePgId`） | `action.ts` 与 `request-id.ts` 标记 `server-only`；`logger.ts`/`metrics.ts` 无 `server-only` 供 CLI 复用；`architecture.test.ts` 禁止客户端导入服务端工具 |
| `src/content/` | `types.ts`（纯读模型类型）、`repository.ts`（内容读写与 `loadSinglePaper`）、`cache.ts`（`WeakMap<Db, ContentCaches>`）、`checks.ts`（一致性与发布闸）、`crops.ts`、`audio.ts`、`attach-audio.ts` | `types.ts` 可被客户端引用；其余仅服务端 |
| `src/attempts/` | 按子域拆分：`types.ts`（纯类型）、`errors.ts`、`helpers.ts`、`view.ts`（学生脱敏视图）、`paper-cache.ts`、`listing.ts`、`session.ts`、`results.ts`、`service.ts`（统一对外门面）、`students.ts`（账号、防爆破锁定与缓存）；管理端专用：`admin-results.ts`、`grade-writing.ts` | `admin-results.ts` 与 `grade-writing.ts` 标记 `server-only` |
| `src/ai-marking/` | `config.ts`、`queue.ts`（Postgres `SKIP LOCKED` 队列）、`worker.ts`（串行处理循环）、`request.ts`、`runtime.ts`（进程单例与唤醒）、`view.ts` | 管理端专用；学生路径仅允许交卷后调 `kickAiMarking()` |
| `src/app/` | App Router 页面、布局、错误/404 边界（`error.tsx`、`admin/error.tsx`、`global-error.tsx`、`not-found.tsx`）、管理端 Actions（`admin/actions.ts`）及 4 个 Route Handlers | Next.js 16 Cache Components + `<Suspense>` |
| `src/features/student/` | `Player.tsx`（布局编排）、`ExamTimer.tsx`、`useAutosave.ts`、`QuestionViews.tsx`、`ReviewDialog.tsx`、`Passage.tsx`、`ListeningAudio.tsx`、`pending.ts`、`audio-plays.ts`、`actions.ts` | 客户端交互组件 + 学生端 Server Actions |
| `src/features/admin/` | `ItemEditor.tsx`、`PartEditor.tsx`、`PublishPanel.tsx`、`StudentForms.tsx`、`GradeWritingForm.tsx`、`AutoRefresh.tsx`、`help/`（内嵌使用手册数据与渲染） | 后台审核、账号、批改与文档 |
| `src/features/results/` | `AttemptResultView.tsx`、`format.ts` | 学生成绩页与后台查看页共用的结果展示组件 |
| `src/components/` | `AssetImage.tsx`、`ExamMarkdown.tsx`、`ErrorFallback.tsx` | 跨页面通用 UI 组件 |

### 3.2 离线工作站模块（不进运行时镜像）

* `src/ingest/`：PDF 渲染（`mupdf` WASM）、多模态模型抽题与答案键识别。
* `src/listening/` & `src/tts/`：听力原文抽取、校验、时间轴编排、语音合成（自托管校验 `assertSelfHosted`）、ASR 回读质检。
* `src/ops/`：数据迁移核对与目标环境安全检查（`nonHomelabTarget`）。
* `scripts/`：所有 `pnpm` CLI 入口（`ingest`、`apply-key`、`sync-keys`、`attach-audio`、`listening`、`migrate`、`migrate-data`、`s3-check`、`demo`）与 `.githooks/` 检查脚本。

---

## 4. 模块接缝与架构守卫

系统只在**真正存在多个适配器或跨运行时边界**的位置设立接缝：

| 接缝 | 抽象界面 | 适配器实现 | 目的 |
|---|---|---|---|
| 数据存储 | `Db`（Drizzle `NodePgDatabase<typeof schema>`） | PostgreSQL `pg.Pool`（线上） / PGlite（本地与单测） | 661 个单测零外部依赖直跑真 Postgres SQL |
| 二进制资源 | `AssetStore`（`src/storage/store.ts`） | `createFsStore`（本地目录） / `createS3Store`（Garage S3） | 本地开发免搭建对象存储，线上无缝切 Garage |
| 大模型调用 | `LlmClient`（`src/llm/client.ts`） | OpenAI 兼容自托管网关 / 测试桩 | 识别管线与写作 AI 预批共用，强制 Zod 校验与一次自纠重试 |
| 题型能力 | `ITEM_TYPE_REGISTRY`（`src/schema/item-types.ts`） | 7 种题型的声明式描述符 | 把题型标签、答案种类、内联/人工属性、选项与题干格式化收口在一处 |

### 自动化架构守卫

1. **客户端 / 服务端边界**：
   * 纯类型抽离到 `src/attempts/types.ts` 与 `src/content/types.ts`，客户端组件无需引用任何含数据库或服务端逻辑的文件。
   * 纯 Web 管理端模块显式声明 `import "server-only"`，Next.js 客户端打包器会在编译期直接拒绝误导入；CLI 脚本仍可直接导入核心数据层模块。
   * [src/architecture.test.ts](../src/architecture.test.ts) 在每次测试时静态扫描全部 `src/` 源码，禁止任何 `"use client"` 文件导入 `db`、`auth`、`storage`、`lib/action`、`repository`、`attempts` 服务端实现或 `ai-marking` 队列，同时禁止任何学生路由/组件导入管理端成绩、批改或 AI 草稿模块。
2. **文档防漂移守卫**：
   * [src/features/admin/help/content.test.ts](../src/features/admin/help/content.test.ts) 自动校验：每个 `/admin/**` 页面都有对应帮助条目、手册中所有 `「按钮/文案」` 均存在于页面源码、环境变量清单与代码读取一致、发布阻塞提示对照表与 `checks.ts` 一致。

---

## 5. 领域模型与题型注册表

核心题目模型由 [src/schema/content.ts](../src/schema/content.ts) 的 Zod 4 schema 唯一定义，层级为 `TestDocument → Paper → Part → Item`。`Item.superRefine` 在解析阶段即强校验 `prompt.type` 与 `answer.kind` 匹配，且存在答案时必须带 `answerSource`。

全部 7 种题型的能力矩阵集中定义在 [src/schema/item-types.ts](../src/schema/item-types.ts)（`Record<ItemType, ItemTypeSpec>`）：

| `ItemType` | 后台中文名 | `answerKind` | 文中内联（`inline`） | 人工批改（`manual`） | 选项来源 | 对应 KET 题型 |
|---|---|---|---|---|---|---|
| `mcq` | 单选 | `choice` | 否 | 否 | `prompt.options` | R&W P1–3、Listening P3–4 |
| `mcq_image` | 看图单选 | `choice` | 否 | 否 | `prompt.options`（图片裁剪） | Listening P1 |
| `cloze_select` | 完形选词 | `choice` | 是 | 否 | `prompt.options` | R&W P4 |
| `cloze_text` | 完形填词 | `text` | 是 | 否 | 无 | R&W P5 |
| `gap_text` | 听力填空 | `text` | 是 | 否 | 无 | Listening P2 |
| `matching` | 匹配 | `choice` | 否 | 否 | `part.stimulus.options`（A–H） | Listening P5 |
| `writing` | 写作 | `rubric` | 否 | 是 | 无 | R&W P6–7 |

**判分与总分口径**（[src/grading/grade.ts](../src/grading/grade.ts)）：
* 客观题交卷或练习检查时即时判分，并将 `status / score / maxScore / correctAnswer / explanation` 冻结写入 `responses` 快照——此后管理员修改题库不影响历史成绩。
* 写作题留空时交卷直接记 `0` 分并写入 `gradedAt`；有内容时保持 `status = 'manual'`、`gradedAt = null`。
* 同一份作答中只要还有任意一道写作题未批改，`summarize()` 仅将客观题计入 `attempts.score / maxScore` 与百分比，避免总分在多道写作逐题批改期间反复跳动；全部批改完后一次性并入总分。

---

## 6. 数据库设计与索引策略

数据库共 9 张表，定义在 [src/db/schema.ts](../src/db/schema.ts)，对应 `drizzle/0000`–`0007` 共 8 条迁移记录。

```mermaid
erDiagram
  tests ||--o{ papers : "has (cascade)"
  tests ||--o{ assets : "has (cascade)"
  papers ||--o{ parts : "has (cascade)"
  parts ||--o{ items : "has (cascade)"
  students ||--o{ attempts : "takes (cascade)"
  papers ||--o{ attempts : "attempted in (cascade)"
  attempts ||--o{ responses : "contains (cascade)"
  items ||--o{ responses : "answered by (cascade)"
  responses ||--o| writing_ai_drafts : "queued draft (composite FK cascade)"

  tests {
    serial id PK
    text slug UK
    text title
    text source_file
    int page_count
    timestamptz created_at
  }
  papers {
    serial id PK
    int test_id FK
    text kind
    int duration_min
    text status
    timestamptz published_at
  }
  parts {
    serial id PK
    int paper_id FK
    int number
    text instructions
    text context
    jsonb source_pages
    jsonb stimulus
    jsonb example
    text audio_asset
    smallint audio_plays
  }
  items {
    serial id PK
    int part_id FK
    int number
    text type
    jsonb prompt
    jsonb answer
    text answer_source
    int points
    boolean needs_review
    text review_note
    int source_page
    text explanation
    timestamptz updated_at
  }
  assets {
    serial id PK
    int test_id FK
    text kind
    text path
    int page
    int width
    int height
  }
  students {
    serial id PK
    text username UK
    text display_name
    text password_hash
    boolean disabled
    int failed_logins
    timestamptz locked_until
    timestamptz created_at
  }
  attempts {
    serial id PK
    int student_id FK
    int paper_id FK
    text mode
    jsonb item_ids
    int retry_of
    timestamptz started_at
    timestamptz deadline_at
    timestamptz submitted_at
    int score
    int max_score
  }
  responses {
    int attempt_id PK
    int item_id PK
    text value
    boolean flagged
    boolean checked
    text status
    int score
    int max_score
    text correct_answer
    text explanation
    text feedback
    timestamptz graded_at
    timestamptz updated_at
  }
  writing_ai_drafts {
    int attempt_id PK
    int item_id PK
    text status
    int tries
    int score
    int max_score
    text feedback
    jsonb details
    text model
    text prompt_version
    text error
    timestamptz queued_at
    timestamptz started_at
    timestamptz finished_at
  }
```

### 关键约束与索引

| 索引名 | 表与列 | 类型 | 服务场景 / 约束目的 |
|---|---|---|---|
| `papers_test_kind` | `papers(test_id, kind)` | UNIQUE | 每套卷最多一份 `reading_writing` 与一份 `listening` |
| `parts_paper_number` | `parts(paper_id, number)` | UNIQUE | Part 编号唯一，同时服务单卷按 `paper_id` 顺序查 Part |
| `items_part_number` | `items(part_id, number)` | UNIQUE | 题号在 Part 内唯一，服务按 `part_id` 顺序查题 |
| `assets_test_kind` | `assets(test_id, kind)` | BTREE | 加速 `loadTest` / `loadTestPages` 按套题查整页扫描图 |
| `attempts_one_open_exam` | `attempts(student_id, paper_id) WHERE mode='exam' AND submitted_at IS NULL` | PARTIAL UNIQUE | 并发开考幂等保障：同一学生同一试卷最多一个未交卷考试，避免双标签页重置计时 |
| `attempts_student_paper` | `attempts(student_id, paper_id, started_at)` | BTREE | 加速学生首页、单卷历史页、后台同生同卷历史查询 |
| `attempts_paper_id` | `attempts(paper_id)` | BTREE | 加速后台试卷成绩总览与按卷统计交卷人数 |
| `responses_manual_ungraded` | `responses(attempt_id) WHERE status='manual' AND graded_at IS NULL` | PARTIAL BTREE | 极小部分索引，让后台待批改写作计数走 `Index Only Scan`，避免扫描整张 `responses` |
| `writing_ai_drafts_queue` | `writing_ai_drafts(status, queued_at)` | BTREE | 加速 AI 预批 Worker `FOR UPDATE SKIP LOCKED` 领取队头任务 |

**迁移纪律**：生产容器不含迁移程序也不在启动时自动建表；每次变更 `src/db/schema.ts` 必须通过 `pnpm db:generate` 生成迁移并同步更新 `docs/release-log.md` 的「待发布」节，上线前由运维从工作站执行 `pnpm db:migrate`（带 Postgres advisory lock）。

---

## 7. 路由、接口与核心数据流

### 7.1 App Router 页面与 HTTP 入口

系统采用 **Server Components 直读数据 + Typed Server Actions 提交变更**，仅对需要流式/二进制响应或探针的场景暴露 HTTP Route Handler：

| 类别 | 路由 | 权限 | 说明 |
|---|---|---|---|
| 学生端页面 | `/login` | 公开 | 学生登录（防爆破锁定） |
| 学生端页面 | `/` | `requireStudent` | 已发布试卷列表与进度 |
| 学生端页面 | `/papers/[paperId]` | `requireStudent` | 开考/练习配置与历次成绩 |
| 学生端页面 | `/attempts/[attemptId]` | `requireStudent` | 沉浸式答题播放器（超时进入自动交卷并跳转成绩页） |
| 学生端页面 | `/attempts/[attemptId]/result` | `requireStudent` | 成绩单、逐题解析、老师评语、错题/全部重做 |
| 管理端页面 | `/admin/login` | 公开 | 单管理员登录 |
| 管理端页面 | `/admin` | `requireAdmin` | 题库列表、已交卷与待批改/AI 草稿计数 |
| 管理端页面 | `/admin/tests/[id]` | `requireAdmin` | 审核编辑器（原卷扫图与结构化题目并排、裁图微调、确认答案、试听听力、发布/取消发布） |
| 管理端页面 | `/admin/students` | `requireAdmin` | 创建学生、重置密码、停用/启用、解除锁定 |
| 管理端页面 | `/admin/papers/[paperId]/results` | `requireAdmin` | 试卷成绩汇总与学生维度列表 |
| 管理端页面 | `/admin/attempts/[attemptId]` | `requireAdmin` | 查看学生逐题作答、批改写作、查看/套用/重试 AI 草稿 |
| 管理端页面 | `/admin/help` | `requireAdmin` | 内嵌完整管理员使用手册与 AI 预批实时状态 |
| 错误与空态 | `error.tsx`、`admin/error.tsx`、`global-error.tsx`、`not-found.tsx` | — | 中文友好异常恢复（含根布局兜底）与 404 页面 |
| HTTP 路由 | `GET /api/assets/[...path]` | 管理员全部；学生仅已发布卷的 `crops/` 与 `audio/` | 鉴权 → `ByteCache` → 304 ETag / 206 单区间 Range / 416 / 零拷贝返回 |
| HTTP 路由 | `GET /api/health`、`GET /api/health/live` | 公开 | Readiness（`SELECT 1`）与 Liveness 探针 |
| HTTP 路由 | `GET /api/metrics` | `Bearer <METRICS_TOKEN>` 或 `isAdmin()`（未认证一律 401） | Prometheus v0.0.4 指标导出（进程内存、PG 连接池、缓存统计、Action/资源/鉴权/AI 预批指标） |

### 7.2 Server Actions 统一模式

管理端（[src/app/admin/actions.ts](../src/app/admin/actions.ts)）与学生端（[src/features/student/actions.ts](../src/features/student/actions.ts)）的所有受保护写操作均经 [src/lib/action.ts](../src/lib/action.ts) 封装，前端调用统一经 [src/lib/client-action.ts](../src/lib/client-action.ts) 的 `callAction` 捕获断网/传输层异常：
* 服务端先执行 `requireAdmin()` / `requireStudent()`，再统一错误映射（`AttemptError`、`DuplicateUsernameError`、`ZodError` 标记 `retryable: false`；未预期异常记录服务端错误日志并标记 `retryable: true`）；
* `catch` 入口第一时间调用 `unstable_rethrow(e)`，客户端 `callAction` 同样透传 `NEXT_REDIRECT` / `NEXT_HTTP_ERROR_FALLBACK`，确保不截断 Next.js 导航；
* 自动保存（`useAutosave.ts`）依据显式 `retryable` 字段区分“退避重试并保留离线缓存”与“业务拒绝立即清理”，不再依赖比对中文报错文案；
* 动态路由统一通过 `parsePgId` 校验正 32 位整数（非法 URL 返回 404 而非 PostgreSQL 500），`AttemptError.code` 让未交卷访问成绩页自动重定向回答题页。

### 7.3 关键链路时序

#### 链路 A：学生作答、断网恢复、原子交卷与 AI 预批

```mermaid
sequenceDiagram
  autonumber
  actor S as 学生浏览器 (Player)
  participant SA as Server Actions (studentAction)
  participant DB as PostgreSQL
  participant W as AI Marking Worker
  participant LLM as 自托管 LiteLLM

  S->>S: 输入答案 / 标记 → 立即写入 localStorage (pending.ts)
  S->>SA: saveResponseAction (文本 700ms 防抖 / 选项即时 / 退避重试)
  SA->>DB: ownAttempt + INSERT ... ON CONFLICT DO UPDATE WHERE checked=false
  DB-->>SA: 返回成功 (已检查题返回 0 行 → 拒绝修改)
  SA-->>S: ok → 清理对应 localStorage pending 项

  S->>SA: submitAttemptAction (先 flushPending)
  SA->>DB: 并行 loadSinglePaper + 查当前 responses
  SA->>SA: 纯函数 gradeItem() 逐题判分，留空写作直接记 0 + gradedAt
  SA->>DB: 事务: 1 条批量 INSERT...ON CONFLICT + UPDATE attempts
  SA->>DB: 若有非空写作且启用 AI: enqueueDrafts (失败不阻断交卷)
  SA->>W: after(() => kickAiMarking())
  SA-->>S: redirect(/attempts/:id/result)

  W->>DB: claimNext (FOR UPDATE SKIP LOCKED)
  W->>LLM: 发送写作题干/评分要点/学生作文 (reasoning_effort=none)
  LLM-->>W: 结构化 JSON → Zod DraftOutput 校验
  W->>DB: finishDraft (仅管理员可见，不计入总分)
```

#### 链路 B：受版权保护的图片与听力音频分发

```mermaid
sequenceDiagram
  autonumber
  actor B as 浏览器 / iOS Safari
  participant R as GET /api/assets/[...path]
  participant Auth as isAdmin / getCurrentStudent
  participant Cache as ByteCache (LRU + Single-flight)
  participant S3 as Garage S3 / 本地目录

  B->>R: GET /api/assets/tests/<slug>/audio/listening-part1-<hash>.mp3 (可选 Range / If-None-Match)
  R->>R: normalizeAssetKey (拒绝 .. / 绝对路径 / 非法字符)
  R->>Auth: 先鉴权 (未登录或无权一律 401，不泄漏 304/206/416)
  Auth-->>R: 管理员放行；学生查 activeStudentCache + publishedTestSlugs (拒绝 pages/ 与 archive/)
  R->>Cache: readAssetForServing(key)
  alt 缓存未命中
    Cache->>S3: 并发未命中合并为 1 次读盘/读 S3，计算 SHA-1 ETag
    S3-->>Cache: Buffer (≤8MB 缓存；带内容哈希音频长 TTL)
  end
  Cache-->>R: { data: Buffer, etag }
  R->>R: 校验 If-None-Match (304) → 校验 If-Range & parseRange (206/416)
  R-->>B: 零拷贝 Uint8Array 视图 + Cache-Control: private (音频带 immutable)
```

---

## 8. 缓存、并发与性能架构

### 8.1 三层进程内缓存

| 缓存 | 位置 | 缓存内容 | 生命周期与上限 | 失效机制 |
|---|---|---|---|---|
| 试卷内容与列表缓存 | `src/content/cache.ts`（`WeakMap<Db, ContentCaches>`） | 已发布试卷的学生视图（`deepFreeze`，无答案）、已发布试卷列表及题数、已发布 `slug` 集合 | 试卷 5 分钟 / 最多 200 份；列表与 slug 30 秒 | 任何 `updateItem` / `updatePart` / `setPartAudios` / `setPaperStatus` 立即调用 `invalidateContent(db)` |
| 活跃学生缓存 | `src/attempts/students.ts`（`WeakMap<Db, TtlCache>`） | `{ id, displayName, username }` 或 `null` | 30 秒 / 最多 500 人 | `setStudentDisabled` / `createStudent` 立即 `delete(id)`；单次 RSC 渲染内另有 `React.cache` 去重 |
| 静态资源字节缓存 | `src/storage/assets.ts`（`ByteCache`） | 图片裁剪与 ≤8 MB 听力 MP3 字节及 ETag | 默认 64 MB（线上 48 MB，环境变量 `ASSET_CACHE_MB`）；普通资源 10 分钟，带哈希音频 6 小时 | 写/删资源时立即删 key 或前缀，并发未命中单飞合并，代次计数防旧回源写脏 |

* **为什么挂在 `WeakMap<Db, ...>` 而非模块全局**：避免单测中不同内存 PGlite 实例互相污染，且生产单进程只有一个 `Db` 实例。
* **为什么不用 Cloudflare 边缘缓存**：Cloudflare 会按扩展名（`.png`、`.mp3`）缓存且命中时绕过源站鉴权；因此资源统一返回 `Cache-Control: private`（仅浏览器私有缓存），边缘只缓存 `/_next/static`。

### 8.2 数据库访问优化

* **单卷精准加载**：`loadSinglePaper` 并行执行 3 条聚焦 SQL（`papers+tests`、`parts`、`items`），不再扫描 `assets` 整页扫图与兄弟卷。
* **批量写入与事务**：`submitAttempt` 与 `checkItems` 将逐题循环写入合并为单条批量 `INSERT ... ON CONFLICT DO UPDATE`，交卷写入与 `attempts` 分数更新在同一事务中完成。
* **原子防改**：`saveResponse` 使用 `ON CONFLICT DO UPDATE ... WHERE responses.checked = false RETURNING item_id`，用 1 次往返同时完成“已检查题禁止修改”校验与写入，消除 TOCTOU 竞态。
* **并行无依赖查询**：后台首页、`listPaperResults`、`getAttemptDetail`、`getPaperOverview`、`getAttemptState` 等独立查询全部 `Promise.all` 并行。

### 8.3 前端答题页渲染隔离

答题器（`src/features/student/`）按变化频率拆分为 5 个低耦合模块：
* [ExamTimer.tsx](../src/features/student/ExamTimer.tsx)：独占每秒（1 Hz）倒计时状态，到期回调经 ref 持有，**不触发整页每秒重渲染，也不因输入重建 `setInterval`**。
* [Passage.tsx](../src/features/student/Passage.tsx)：`memo` + 按 `body` 缓存已解析的 `<Markdown>` 子树，通过 `GapContext` 把变化直接送到内联 `<Code>` 节点，打字时不重解析 Markdown 且不丢失输入框焦点。
* [QuestionViews.tsx](../src/features/student/QuestionViews.tsx)：`QuestionItem`、`QuestionTile`、`StimulusPanel` 均 `memo` 化并仅接收各自题目的状态切片。
* [useAutosave.ts](../src/features/student/useAutosave.ts)：集中管理防抖、指数退避重试、`beforeunload` 离开提醒与 `localStorage` 断网补发。
* [ListeningAudio.tsx](../src/features/student/ListeningAudio.tsx)：所有听力 Part 的 `<audio>` 常驻挂载，切换 Part 不断播，考试模式“播完才扣次数”并持久化在浏览器本地。

---

## 9. 安全与隐私设计

* **认证机制**：`proxy.ts` 仅做 Cookie 存在性的快速重定向；真正的 HMAC-SHA256 签名校验、过期检查与学生停用检查在每个页面、Server Action 和 `/api/assets/*` 中通过 `requireAdmin()` / `requireStudent()` 执行。
* **防爆破保护**：学生密码使用 `crypto.scrypt` 加随机 16 字节盐存储、`timingSafeEqual` 比对；连续输错 5 次（原子 SQL 自增防并发绕过）锁定 15 分钟，管理员可手动解锁或重置密码。
* **静态资源隔离**：所有路径先经 `normalizeAssetKey` 规范化，授权与读取使用同一个规范化 key；学生正则白名单只放行 `^tests/[a-z0-9-]+/(crops|audio)/[^/]+$`，显式阻断原卷整页扫描（`pages/`）与含原文/字幕答案的归档前缀（`archive/`）。
* **镜像与仓库防泄漏**：`.githooks/` 在 pre-commit 拦截 `.data/`、`materials/`（除 README）、PDF、音频、`.env*` 并执行 `gitleaks`；`next.config.ts` 的 `outputFileTracingExcludes` 与 `Dockerfile` 构建期守卫 + 白名单清理保证镜像只含编译产物与依赖，不含任何源码、测试或试卷数据。

---

## 10. 可观测性与监控

系统在不引入外部 APM SDK 或额外运行时依赖的前提下，直接对接 homelab 集群已有的 **Loki**（采集 Pod stdout/stderr）、**Prometheus** 与 **Uptime Kuma**。

### 10.1 结构化日志与请求关联

* **统一单行 JSON 输出**（[src/lib/logger.ts](../src/lib/logger.ts)）：所有服务端日志均包含 `ts`、`level`、`event` 及结构化字段（如 `requestId`、`action`、`durationMs`、`errCode`、`digest`），Loki 可直接用 `| json` 过滤与聚合；受 `LOG_LEVEL` 控制（`debug|info|warn|error|silent`，默认 `info`）。
* **脱敏纪律**：严禁记录密码、Cookie、答案键或学生作文原文；AI 预批失败原因经 `reasonOf()` 将可能被模型回显的作文正文替换为 `[作文]` 并截断至 200 字符；错误对象经 `serializeError()` 仅提取 `errName` / 截断后的 `errMessage` / `errCode` / `digest`。
* **端到端 `x-request-id`**：[src/proxy.ts](../src/proxy.ts) 对所有非静态资源请求复用合法的入站 `x-request-id` 或生成 UUID，注入下游请求头与响应头；`action_failed`、`action_slow`、登录失败/锁定、`/api/assets/*` 401/502/503 与 `onRequestError` 均携带同一个 `requestId`。
* **Next.js 未处理异常捕获**：[src/instrumentation.ts](../src/instrumentation.ts) 导出 `onRequestError`，记录被框架兜底但未进入自定义 `catch` 的 RSC / Route Handler / Action 异常，并递增 `exam_unhandled_request_errors_total`（日志路径剥离 query string，防止敏感参数入日志）。

### 10.2 Prometheus 指标与安全边界

[src/lib/metrics.ts](../src/lib/metrics.ts) 实现零依赖 Prometheus v0.0.4 文本导出，所有标签严格限制为低基数枚举，避免单副本 640 MiB Pod 出现时间序列膨胀。

| 指标 | 类型 | 维度标签 | 观测问题 |
|---|---|---|---|
| `exam_action_total` / `exam_action_duration_seconds` | Counter / Histogram | `role`, `action`, `outcome` | 自动保存、交卷、批改等核心写操作成功率与 P95 延迟（超过 1 秒同时写 `action_slow` 日志） |
| `exam_auth_events_total` | Counter | `actor`, `outcome` | 管理员/学生登录失败、暴力破解触发锁定（`locked`） |
| `exam_asset_requests_total` / `exam_asset_origin_read_duration_seconds` | Counter / Histogram | `kind`, `status_class` | 听力音频与裁图请求分布、401/502/503 异常与 Garage S3 回源耗时 |
| `exam_ai_draft_total` / `exam_ai_draft_duration_seconds` / `exam_ai_draft_queue_size` | Counter / Histogram / Gauge | `outcome` / `status` | AI 写作预批成功率、重试/失败量、模型耗时与队列积压 |
| `exam_cache_entries` / `exam_cache_hits_total` / `exam_cache_misses_total` / `exam_cache_evictions_total` | Gauge / Counter | `cache` | 5 个进程内缓存（`papers`、`published_papers`、`published_slugs`、`active_students`、`assets`）命中率与驱逐情况 |
| `exam_asset_cache_bytes` / `exam_asset_cache_max_bytes` | Gauge | — | 资源字节缓存水位，防止逼近 Pod 内存上限 |
| `exam_db_pool_connections` | Gauge | `state` | PostgreSQL `pg.Pool` 总连接、空闲连接与等待队列（`waiting > 0` 说明池紧张） |
| `exam_unhandled_request_errors_total` | Counter | `route_type` | Next.js `onRequestError` 捕获的未处理请求异常 |
| `process_resident_memory_bytes` / `nodejs_heap_*` / `process_uptime_seconds` | Gauge | — | 进程 RSS/堆内存趋势与重启感知 |

**公网暴露防护**：`HTTPRoute` 将公网 `exam.meirong.dev` 的 `/` 直接转发到应用，因此 `GET /api/metrics`（[src/app/api/metrics/route.ts](../src/app/api/metrics/route.ts)）强制鉴权：必须提供与环境变量 `METRICS_TOKEN`（不少于 16 字符，SHA-256 + `timingSafeEqual` 常量时间比对）匹配的 `Authorization: Bearer` 请求头，或持有有效管理员会话 Cookie，否则返回 `401`。当数据库异常时，`/api/metrics` 捕获 DB 采集错误并仍返回进程、内存、缓存与错误计数指标，确保故障期间监控不失明。

---

## 11. 核心架构决策记录（ADR）

### ADR-001：双驱动 Postgres（线上 `pg` + 本地/测试 `PGlite`）
* **背景**：需要关系型事务、JSONB、部分索引与 `SKIP LOCKED`，同时希望开发者和测试零配置启动。
* **决策**：使用 Drizzle ORM，设置 `DATABASE_URL` 时连 PostgreSQL，未设置时自动启动进程内 WASM PGlite，测试使用内存 PGlite 跑真实迁移。
* **否决方案**：SQLite（方言与生产 Postgres 差异大，无 `JSONB`/`SKIP LOCKED`）；Docker Compose 强依赖（增加本地演示与 CI 成本）。
* **后果**：几乎 100% SQL 在单测中真实执行；约束是 PGlite 为单进程占用，运行离线导入脚本前需先停 `pnpm dev`。

### ADR-002：单副本 + 进程内缓存，不引入 Redis
* **背景**：用户为小班学生，同一份卷子与裁剪图/音频高度共享，容器资源有限（640 MiB 内存上限）。
* **决策**：Deployment 固定 1 副本，使用进程内 `TtlCache`（内容/学生）与 `ByteCache`（字节与 ETag），配合浏览器 `private` 缓存。
* **否决方案**：Redis（增加额外部署、凭据与网络跳数，当前规模收益远小于运维成本）；Cloudflare 边缘缓存资源（会绕过鉴权泄露版权素材）。
* **后果**：单节点内写入失效即时生效，内存与延迟极低；若未来扩多副本需先改造失效通知机制（见 §12.4）。

### ADR-003：PostgreSQL 表即队列（`writing_ai_drafts` + `SKIP LOCKED`）
* **背景**：写作 AI 预批是低频后台任务（每次 1–2 秒，单并发调用共享本地模型），需要重启不丢任务且不影响交卷成功率。
* **决策**：直接在 `writing_ai_drafts` 表实现状态机与任务队列，由 `src/instrumentation.ts` 在进程内启动串行 Worker，交卷后用 `after()` 唤醒，并带超时任务恢复（`recoverStale`）。
* **否决方案**：BullMQ + Redis / RabbitMQ（为每小时几十次任务引入完整消息中间件过于沉重）；交卷请求内同步调 LLM（拖慢交卷并在模型故障时阻断交卷）。
* **后果**：零额外基础设施，数据与草稿同库级联删除；约束是只适合低吞吐异步任务。

### ADR-004：App Router Server Components + Typed Server Actions（而非完整 REST API）
* **背景**：项目只有自研 Web 前端，无第三方客户端接入需求。
* **决策**：页面读数据由 RSC 直调领域服务，写操作通过 `src/lib/action.ts` 封装的 Server Actions 完成；仅资产流分发（`/api/assets/*`）与 k8s 探针（`/api/health*`）保留 Route Handlers。
* **否决方案**：手写全套 REST CRUD + 客户端全局状态管理（双倍样板代码且需维护额外 API 契约）。
* **后果**：端到端类型自动打通、代码量小；需要用 `unstable_rethrow` 确保 `redirect()` 不被错误处理层截断。

### ADR-005：编译期穷尽题型注册表（`ITEM_TYPE_REGISTRY`）
* **背景**：7 种 KET 题型的标签、答案种类、内联/人工属性、选项与题干格式化曾散落在 8 个文件中，新增题型极易遗漏分支。
* **决策**：在 `src/schema/item-types.ts` 中以 `Record<ItemType, ItemTypeSpec>` 集中声明并导出统一查询函数，跨校验、判分、视图、播放器、编辑器复用。
* **否决方案**：为每种题型建继承类层次（对 JSONB 序列化数据反而不自然）；继续在各业务文件里手写 `switch`。
* **后果**：新增题型时编译器直接指明所有待补齐的非 UI 能力点，维护局部性显著提升。

### ADR-006：版权素材与音频站外制作、应用鉴权代理、内容寻址 URL
* **背景**：试卷图文与听力原文受 Cambridge 版权保护，严禁外发云端或暴露公开直链；iOS Safari 播放音频必须支持 `Range` 206。
* **决策**：扫描识别与听力合成全在工作站自托管模型完成（`assertSelfHosted` 强校验）；音频按字节 SHA-256 前 12 位命名后由 `pnpm attach-audio` 写入存储；站点无上传入口，`/api/assets/*` 先鉴权再零拷贝响应 `Range`/`304`/`immutable`。
* **否决方案**：S3 预签名直链（难以防转发且跨不过内网 Garage）；站内上传大文件（增加攻击面与内存峰值）。
* **后果**：音频可安全使用 `max-age=31536000, immutable` 让 30 名学生与反复回放几乎零回源；换音频只需生成新 key 而不影响正在作答的旧链接。

### ADR-007：部署前由工作站手动执行数据库迁移
* **背景**：应用 Pod 使用最小权限与只读根文件系统，且希望避免启动竞争或镜像携带迁移脚本。
* **决策**：镜像与 Pod 不执行迁移；先由运维在工作站执行 `pnpm db:migrate`（带 advisory lock），再通过 homelab GitOps 仓库更新镜像 digest pin 由 ArgoCD 同步；要求所有迁移保持向后兼容（先增后删）。
* **否决方案**：k8s initContainer 或应用启动自动迁移（放大镜像权限与回滚风险）。
* **后果**：迁移与发版解耦、回滚镜像通常无需回滚数据库；要求开发者严格遵守 `release-log.md` 的先迁移后换 pin 顺序。

### ADR-008：零依赖内置可观测性（JSON 日志 + `/api/metrics`）
* **背景**：Pod 内存上限 640 MiB 且需同时构建 `linux/amd64` + `linux/arm64`；集群已有 Loki 与 Prometheus，只需应用产出标准 JSON 日志与 Prometheus 文本指标。
* **决策**：以 ~220 行纯 TypeScript 实现 `logger.ts`（单行 JSON）与 `metrics.ts`（Prometheus v0.0.4 Counter/Histogram/Gauge），配合 `proxy.ts` 的 `x-request-id`、Next.js 16 `onRequestError` 与带 Bearer/管理员鉴权的 `/api/metrics`。
* **否决方案**：引入 `pino` + `prom-client` + `@opentelemetry/*` 全套（增加数十 MB 依赖、多架构原生编译风险和额外内存常驻，在单副本场景下过度工程化）。
* **后果**：零依赖体积增量、无冷启动开销、不阻断 CLI 脚本运行；若未来拆分为多服务微服务体系再引入 OpenTelemetry 分布式追踪。

---

## 12. 常见扩展指南

### 12.1 新增一种题型
1. 在 [src/schema/content.ts](../src/schema/content.ts) 的 `ITEM_TYPES`、`ItemPrompt`、`ANSWER_KIND_FOR_TYPE` 中新增定义。
2. 运行 `pnpm typecheck` —— 编译器会直接指向 [src/schema/item-types.ts](../src/schema/item-types.ts)，补齐该题型的注册表项。
3. 如涉及新的判分/规范化规则，更新 [src/grading/grade.ts](../src/grading/grade.ts) 与 `normalize.ts` 并补充单元测试（pre-commit 会强制要求带测试）。
4. 补充学生端渲染（[src/features/student/QuestionViews.tsx](../src/features/student/QuestionViews.tsx)）、管理端编辑（[src/features/admin/ItemEditor.tsx](../src/features/admin/ItemEditor.tsx)）与结果展示（[src/features/results/AttemptResultView.tsx](../src/features/results/AttemptResultView.tsx)）。

### 12.2 新增管理端页面
1. 在 `src/app/admin/<route>/page.tsx` 创建页面，数据读取组件放入 `<Suspense>` 内，入口调用 `await requireAdmin()`。
2. 在 [src/features/admin/help/content.ts](../src/features/admin/help/content.ts) 的 `PAGE_HELP` 中新增页面条目并在页面标题下挂 `<PageHelp page="..." />`（否则 `content.test.ts` 会失败）。

### 12.3 修改数据库 Schema
1. 修改 [src/db/schema.ts](../src/db/schema.ts)（尽量保持增量向后兼容，支持不停机回滚）。
2. 运行 `pnpm db:generate` 生成迁移并运行 `pnpm db:check` 校验一致性。
3. 在同一个提交里更新 [docs/release-log.md](release-log.md) 的「待发布」节，写明迁移内容、部署顺序与回滚说明。

### 12.4 未来若扩展至多副本的演进路径
当前单副本已充分满足班级并发需求；若未来需要水平扩展：
1. **缓存跨实例失效**：将 `invalidateContent(db)` 与 `setStudentDisabled` 接入 PostgreSQL `LISTEN/NOTIFY` 广播通道（零新组件），或替换为 Next.js 16 `"use cache"` + `cacheTag` 配合共享缓存后端（如 Redis / Valkey）。
2. **AI 预批队列**：`writing_ai_drafts` 已使用 `FOR UPDATE SKIP LOCKED`，天然支持多副本安全竞争，无需改动队列协议。
3. **会话**：Cookie 已是无状态 HMAC 签名，天然支持多副本。
