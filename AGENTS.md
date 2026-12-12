# AGENTS.md

本文件为在此仓库中工作的 AI 编码代理（Claude Code、Codex、Cursor 等）提供项目背景与约定。

## 项目目标

> 当前架构、模块边界、真实表结构与 ADR 见 [`docs/architecture.md`](docs/architecture.md)；立项初期的产品背景与 KET 题型映射见 [`docs/system-design.md`](docs/system-design.md)。当前内容为 KET（A2 Key）套题。

一个练习题网站：

1. **老师**把纸质资料（试卷、练习册、讲义）扫描或拍照上传，系统将其识别、整理成结构化的网页题目。
2. 老师在发布前**审核和修正**识别结果（题干、选项、答案、解析、分值）。
3. **学生**在网站上反复做题自我练习；提交后系统**自动判分**，并显示对错、正确答案和解析。

核心原则：**题目数据的准确性优先于一切**。错误的答案键比没有题目更糟糕——学生会被误判并学到错误知识。

## 角色与核心流程

```
老师: 上传扫描件 → OCR/AI 识别 → 生成题目草稿 → 人工审核编辑 → 发布题集
学生: 选择题集 → 作答 → 提交 → 自动判分 → 查看解析 → 重做（错题 / 全部）
```

- 未经老师审核确认的题目**不得**对学生可见。识别结果始终是“草稿”状态。
- 学生可以无限次重做同一题集，每次作答都单独记录，便于查看进步情况。

## 技术栈

> 仓库目前为空。以下为默认选型；若实际代码与此不符，以代码为准，并同步更新本文件。

- 语言：TypeScript（strict 模式）
- 全栈：Next.js（App Router）+ React；判分在服务端进行
- 数据库：PostgreSQL + Drizzle ORM（`src/db/`，迁移在 `drizzle/`）；本地开发和测试用 PGlite（`.data/pglite`，单进程：运行 `pnpm ingest` 前先停掉 `pnpm dev`）
- 资源：图片/音频经 `src/storage/`（`AssetStore` 接口）读写：本地开发是磁盘目录（`ASSETS_DIR`，默认 `.data/assets`），线上是 homelab 集群里的 Garage（S3 兼容；设置 `S3_BUCKET` 即切换，且必须同时给 `S3_ENDPOINT`，没有 AWS 默认值）。只通过 `/api/assets/*` 鉴权后返回；学生只能读取已发布试卷的裁剪图与音频，整页扫描仅管理员可见。对象 key 一律先过 `normalizeAssetKey`，授权和读取用同一个 key
- 听力音频：**站点没有上传入口**。音频在站外做好（每个 Part 一个 mp3，方案和流水线见 `docs/listening-plan.md`），做法是工作站上的 `pnpm listening`（`scripts/listening/`、`src/listening/`、`src/tts/`：答案键 PDF → 原文 → 校对 → 编排 → 合成 → 拼接 → 质检；产物在 `materials/<slug>/listening/`，不入库、不进镜像，应用不引用这些目录）。语音合成和识别（TTS/ASR）只经 `src/tts/client.ts`，地址和模型名来自环境变量，**主机必须是自己的**（`assertSelfHosted`：回环、私网、tailnet、集群内；其他要列进 `SELF_HOSTED_HOSTS`），听力原文受版权保护，不得发给云端服务；合成逐句串行（M2 是共享的）、按（模型、音色、文字）缓存；改了规范化规则（`NORMALIZE_VERSION`）、编排模板（`PLAN_VERSION`）要升版本号，`audio.json` 记录了用的模型和音色设置。除音频外还留下 `transcript.txt` 和每个 Part 的字幕（`subtitles/part-N.vtt|srt`）；`pnpm listening archive` 把音频、字幕、原文归档到对象存储的 **`archive/listening/<slug>/<日期>-<哈希>/`**（默认干跑，`--apply` 才写，只能写 homelab，目录名带内容哈希、从不覆盖）。**字幕和原文里有答案，绝不能放进学生读得到的前缀（`tests/<slug>/crops|audio/`）**，`studentCanReadAsset` 对 `archive/` 一律拒绝（有测试）。最后由 `pnpm attach-audio`（`src/content/attach-audio.ts`）把它存进对象存储、再更新 `parts.audio_asset`（一个相对 key，和图片同一套 `/api/assets/*` 鉴权）。key 带字节的哈希（`tests/<slug>/audio/listening-part<N>-<12位十六进制>.mp3`，`audioKey`），所以一个 URL 背后的内容永远不变：换音频 = 新 key + 新链接，响应用 `private, max-age=31536000, immutable`，服务端内存缓存不设短过期（`isImmutableKey`）。单个文件不超过 `MAX_AUDIO_BYTES`（= 服务端缓存的单文件上限 8 MB），保证每次请求都从内存回答、多人同时考试只读一次存储。`/api/assets` 支持单区间 `Range`（206/416，`src/storage/range.ts`，iOS Safari 播音频要）；**先鉴权再处理 Range/304/416**。只能改草稿卷的音频；被替换的旧文件默认留在存储里（可能有人还开着旧链接），`--delete-replaced` 才删。考试模式播放次数是 `parts.audio_plays`（默认 1：合成音频已把“再听一遍”拼进文件），计数在浏览器本地、播完才算一次，服务端不强制
- 缓存：多个学生做同一份卷子，共享进程内缓存（`src/cache/`、`src/content/cache.ts`、`src/attempts/paper-cache.ts`、`src/attempts/students.ts` 的活跃学生短缓存、`src/storage/byte-cache.ts`），浏览器侧资源用 `Cache-Control: private` + ETag。**共享缓存里只能放学生视图（经 `src/attempts/view.ts`，不含答案）**；任何修改试卷内容、状态的代码都必须调用 `invalidateContent`，停用/启用学生必须立即失效该学生缓存；资源不放边缘缓存（Cloudflare 按扩展名缓存且命中时不过鉴权），边缘只缓存 `/_next/static`。线上固定单副本，缓存是进程内的
- 账号：管理员单账号（`ADMIN_PASSWORD`）；学生账号由管理员在 `/admin/students` 创建；会话为 `AUTH_SECRET` 签名的 cookie（`src/auth/`，`getCurrentStudent` 带 `React.cache` 渲染级去重）
- 作答逻辑：`src/attempts/` 按子域拆分为 `types.ts`（纯类型）、`helpers.ts`、`listing.ts`、`session.ts`、`results.ts`，由 `service.ts` 统一 re-export；服务端判分，交卷与检查走单条批量 upsert；发给学生的题目只能经过 `src/attempts/view.ts`（去掉答案）
- Server Actions 与架构边界：受保护的 Server Actions 统一经 `src/lib/action.ts`（`adminAction` / `studentAction`，含鉴权、错误处理、`refresh()` 与 `unstable_rethrow`）；题型能力集中在 `src/schema/item-types.ts` 的编译期穷尽注册表；`src/architecture.test.ts` 静态守卫客户端/服务端与学生/管理端模块边界
- 管理员查看学生成绩：`src/attempts/admin-results.ts`（只读，含学生答案和答案键，只能在 `requireAdmin()` 之后调用，直接读库、不进共享缓存；读请求不写库，超时未交卷的考试只显示状态、不代为判分），方案见 `docs/admin-results-plan.md`
- 写作题批改：`src/attempts/grade-writing.ts` 是写作分的唯一写入口（只被管理员 action 引用，必须在 `requireAdmin()` 之后）。写作题的状态始终是 `manual`，用 `responses.gradedAt` 区分待批改 / 已批改；这份作答的写作全部批改完才并入总分（`summarize`），`attempts.score / maxScore` 与成绩页必须同口径；没作答的写作交卷时自动记 0。方案见 `docs/writing-grading-plan.md`
- 写作题 AI 预批（`src/ai-marking/`，设了 `LLM_BASE_URL` 和 `LLM_MODEL` 才启用）：交卷时有内容的写作入队（`writing_ai_drafts` 表就是队列，进程内一个串行 worker，由 `src/instrumentation.ts` 启动、交卷后 `after()` 唤醒），模型经 LiteLLM、只许自托管，**不得把学生作文发给云端模型**。草稿只给管理员：只能在 `requireAdmin()` 之后读，学生路径不得引用该表；草稿不计入任何总分，老师在批改表单里保存的才是最终结果，学生只看最终结果。提示词在 `src/grading/prompts/mark-writing.ts`，改措辞要升 `PROMPT_VERSION`（分数对措辞敏感）并重新对照老师的批改
- 管理员使用说明：`src/features/admin/help/content.ts`（类型化数据；每个后台页标题下的"这个页面怎么用"和 `/admin/help` 手册读同一份，AI 预批一节始终在、状态行由 `aiMarkingStatus()` 在请求时读环境变量）。**改了后台页面的行为、按钮名或 AI 预批相关的环境变量，同一个提交里更新这里**；新增后台页要加 `PAGE_HELP` 条目。`content.test.ts` 会拦：每个后台页要有条目，手册里写成「…」的界面文字必须在后台或学生端源码里存在，手册列的环境变量必须和代码读的一致。只写能从代码确认的行为。方案见 `docs/admin-help-plan.md`
- 部署：homelab k3s（命名空间 `personal-services`，域名 `exam.meirong.dev`），复用集群已有基础设施（`apps-pg` + Vault 动态凭据、Garage S3、Cloudflare Tunnel + Cilium Gateway、ArgoCD）。**只通过 ArgoCD（homelab 仓库的 GitOps）部署**，不要 `kubectl apply/edit/set image`（selfHeal 会改回去）；本仓库的 `deploy/k8s/` 只是要复制进 homelab 仓库的参考清单，步骤与验证状态见 `deploy/README.md`，架构见 `docs/system-design.md` §6.1
- **发布日志** `docs/release-log.md`：每个部署的版本（= 一次换镜像 pin）记变更、数据库迁移、实际执行的部署步骤、验证和回滚。凡是带迁移（`drizzle/`）、新环境变量、homelab 仓库侧改动的提交，同一个提交里更新"待发布"一节；换了 pin 并验证之后，把它移到"已发布"，部署时间和镜像 pin 以 homelab 提交为准。部署前先读"待发布"里的步骤，做的和写的不一样就改它
- 镜像由 GitHub Actions（`.github/workflows/image.yml`）原生构建 amd64 + arm64，按 digest 推送 ghcr.io 后合并成多架构 manifest；清单里的镜像必须用 `sha-<commit>@sha256:<digest>`（集群拒绝 `:latest`）
- 镜像必须构建 `linux/amd64` + `linux/arm64` 多架构版本（集群节点混合架构）；新增原生依赖时确认两种架构都可用
- 样式：Tailwind CSS
- 数学公式渲染：KaTeX
- 数据校验：Zod（题目 schema 唯一来源，前后端共用）
- 扫描识别：自托管的多模态 LLM（Qwen-VL 系），经 OpenAI 兼容接口（`src/llm/client.ts`）直接从图片中提取结构化题目；必要时辅以 OCR。素材受版权保护，识别不把原图发给第三方云服务
- 测试：Vitest（单元）+ Playwright（端到端）
- 包管理：pnpm

## 目录结构（约定）

```
src/
  schema/        # 题目 Zod schema 唯一来源（content.ts）与编译期穷尽题型注册表（item-types.ts）
  grading/       # 判分逻辑与写作预批提示词（纯函数，无 UI / IO 依赖）
  db/            # Drizzle schema（9 表 + 索引）与 Postgres / PGlite 双驱动入口
  storage/       # AssetStore（本地目录 / Garage S3）、ByteCache、Range 切片
  cache/         # 通用 TTL + LRU + 单飞去重进程内缓存
  auth/          # HMAC-SHA256 会话签名与鉴权（server-only）
  lib/           # Typed Server Action 包装器（action.ts）
  content/       # 题库读写（types / repository / cache / checks / crops / audio）
  attempts/      # 学生作答子域（types / helpers / listing / session / results / service / view / students）与管理端只读成绩/写作批改
  ai-marking/    # 写作 AI 预批队列与后台串行 Worker（仅管理端）
  app/           # Next.js 16 App Router 页面、错误/404 边界、管理端 Actions、Route Handlers
  features/
    admin/       # 审题编辑、学生账号、写作批改、内置使用手册（help/）
    student/     # 答题器（Player / ExamTimer / useAutosave / QuestionViews / ReviewDialog / Passage / ListeningAudio）与学生 Actions
    results/     # 学生与管理员共用的成绩单视图
  components/    # 通用 UI 组件（AssetImage / ExamMarkdown / ErrorFallback）
  ingest/        # 离线：扫描件 → 题目草稿 / 答案键识别管线
  listening/     # 离线：听力原文、编排、合成时间轴与质检
  tts/           # 离线：自托管 TTS / ASR 客户端与主机白名单校验
  ops/           # 离线：数据迁移核对与目标环境安全检查
scripts/         # 离线 CLI 入口与 git hook 检查脚本
tests/
  e2e/           # Playwright 端到端测试与合成数据种子
materials/       # 原始资料与抽取结果，每套题一个目录（仅 README.md 入库，真实资料与音频不入库）
```

## 题目数据模型

所有题目必须符合 `src/schema/` 中的 schema。KET 专用题型（`mcq`、`mcq_image`、`cloze_select`、`cloze_text`、`gap_text`、`matching`、`writing`）及其映射见 `docs/system-design.md` §3；下表为通用判分原则：

| 类型 | `type` | 判分方式 |
|---|---|---|
| 单选题 | `single_choice` | 选中项与答案完全一致 |
| 多选题 | `multiple_choice` | 默认全对才得分；可配置“少选得部分分、错选不得分” |
| 判断题 | `true_false` | 完全一致 |
| 填空题 | `fill_blank` | 每空独立判分；按规范化后的字符串比较，支持多个可接受答案 |
| 简答/主观题 | `short_answer` | **不自动判分**，仅展示参考答案供学生自评，不计入自动总分 |

每道题至少包含：`id`、`type`、`stem`（题干，支持 Markdown + LaTeX）、`answer`、`points`，可选 `options`、`explanation`、`images`、`sourcePage`（对应扫描件页码，便于老师核对）。

修改 schema 时：同时更新类型、校验、判分逻辑、迁移已有数据，并补充测试。

## 判分规则

- 判分逻辑放在 `src/grading/`，必须是**纯函数**：输入（题目, 学生作答）→ 输出（得分, 是否正确, 详情）。
- 填空题答案比较前统一规范化：去除首尾空白、全角/半角统一、忽略大小写（可按题配置）、数字形式统一（如 `0.5` 与 `.5`）。规范化规则要写明并有测试覆盖。
- 总分 = 各题得分之和；同时显示百分比。主观题单独列出，不计入自动得分。
- 每一种题型、每一条规范化规则都必须有单元测试，包括边界情况（空作答、多余空格、全角字符等）。
- 不要在前端可轻易查看的地方暴露尚未提交题集的答案（若有服务端，判分应在服务端进行）。

## 扫描识别管线（ingest）

- 输入：图片（JPG/PNG）或 PDF；输出：符合 schema 的题目**草稿**数组。
- 识别结果必须通过 Zod 校验；校验失败的条目标记为需人工处理，而不是静默丢弃。
- 对识别不确定的内容（模糊字迹、无法确定的答案）标记 `needsReview: true`，在审核界面中高亮。
- 保留每道题与原始扫描页的对应关系，审核界面应并排展示原图与识别结果。
- 本地素材没有答案键：模型可以给出建议答案（`answerSource: ai_suggested`），但**必须经管理员逐题确认后才能发布**；未确认的建议答案永远不能用于判分。听力题无音频，答案只能人工填写。
- 调用 LLM 的 prompt 放在独立文件中维护，不要散落在业务代码里。
- 模型只经 `src/llm/client.ts` 调用（识别管线和写作 AI 预批共用）（端点、模型名、密钥全部来自环境变量）；不要在管线里直接依赖某家厂商的 SDK，也不要在代码里写死模型名或网关地址。模型输出一律过 Zod 校验，不信任原始回复。
- 新增或修改识别逻辑时，用 `tests/fixtures/` 中的样例回归验证。

## 用户体验要求

- 面向学生，界面以中文为主，简洁清晰，**移动端优先**（学生常用手机做题）。
- 做题过程中自动保存作答进度，刷新页面不丢失。
- 提交后展示：总分、每题对错、正确答案、解析；提供“只重做错题”和“全部重做”。
- 数学公式、化学式、图片必须正确渲染。
- 基本无障碍：可键盘操作、表单有 label、颜色不是唯一的对错提示。

## 隐私与安全

- 用户为学生（可能是未成年人）：只收集必要信息，不引入第三方追踪/广告脚本。
- 上传的资料可能受版权保护，默认仅对该老师及其班级可见。
- API Key 等密钥只通过环境变量读取，不得提交到仓库；提供 `.env.example`。
- 校验并限制上传文件的类型和大小。

## 开发命令

```bash
pnpm install       # 安装依赖
pnpm dev           # 本地开发（需要 .env.local，参考 .env.example）
pnpm build         # 生产构建（standalone 输出）
pnpm test          # 单元测试（Vitest）
pnpm test:e2e      # 端到端测试（Playwright；使用 .data/e2e 下的独立数据库与合成数据）
pnpm demo          # 用合成数据（.data/demo，每次重建）启动演示并打印账号；详见 docs/local-dev.md
pnpm lint          # 代码检查
pnpm typecheck     # 类型检查（先生成 Next 路由类型）
pnpm check         # gitleaks 历史扫描 + lint + typecheck + 单元测试 + 迁移一致性检查（pre-push hook 运行的就是它）
pnpm secrets       # 只跑 gitleaks，扫描整个 git 历史（需要 brew install gitleaks；配置见 .gitleaks.toml）
pnpm ingest --pdf materials/<slug>/source/test.pdf --slug <slug> --title <标题>     # 用多模态模型识别并导入（需环境变量 LLM_BASE_URL、LLM_MODEL，可选 LLM_API_KEY），草稿写到 materials/<slug>/test.json
pnpm ingest --pdf materials/<slug>/source/test.pdf --document materials/<slug>/test.json  # 导入已有 test.json，不调用模型
pnpm apply-key --document materials/<slug>/test.json --key materials/<slug>/source/key.pdf   # 用答案键 PDF 填答案（answer_key；与 AI 建议不一致的题会被标记复核）；--sheet key.json 不调用模型
pnpm listening <audition|extract|check|plan|synth|build|qa|all|archive|status> [--slug a,b | --all] [--part N] [--force] [--dry-run] [--apply]   # 做听力音频、字幕，并归档到对象存储（工作站上，需要 ffmpeg 和自托管的 LLM/TTS/ASR 环境变量，说明在 scripts/listening.ts 顶部；extract 和 check 之间要人工核对 script.json；status 看每套做到哪一步、还缺哪些 key.pdf；archive 默认干跑）
pnpm attach-audio --slug <slug> [--dir <含 part-N.mp3 的目录>] [--plays 1] [--apply] [--delete-replaced]   # 把做好的听力音频存进对象存储并更新 Part 的链接（默认干跑；目标只能是 homelab；已发布的卷不能换，停掉 pnpm dev 后运行）
pnpm attach-study --slug <slug> [--file materials/<slug>/study.json] [--apply]   # 把听力的精听听写与重点词汇表（study.json）关联到听力卷并设置集合标签（默认干跑；目标只能是 homelab；已发布试卷可安全增量挂载）
pnpm sync-keys [--write] [--publish] [slug…]   # 把 test.json 里来自答案键的答案写进已导入的试卷（不重导）；--publish 发布没有阻塞项的试卷；停掉 pnpm dev 后运行
pnpm db:generate   # 修改 src/db/schema.ts 后生成迁移
pnpm db:migrate    # 对 DATABASE_URL 执行迁移（生产：部署前由运维从工作站执行，Pod 和镜像都不建表；带 advisory lock）
pnpm migrate-data  # 把本地快照的试卷数据和素材迁到 DATABASE_URL + S3（一次性，默认干跑，带核对；见 deploy/README.md §5）
pnpm s3:check      # 对 S3_ENDPOINT/S3_BUCKET 指向的存储做读写/分页/批量删除往返检查（只写 _s3check/ 前缀；--bulk 写 1001 个对象）；只能指向 homelab 集群里的 Garage，见下
```

（命令以 `package.json` 为准；新增脚本时同步更新此处。）

## 代理工作约定

- 改动前先阅读相关 schema 与判分代码；改动后运行 `pnpm typecheck`、`pnpm lint`、`pnpm test`，并如实报告结果。
- 涉及判分或 schema 的改动必须附带测试。
- 仓库带 git hooks（`.githooks/`，`pnpm install` 时由 `prepare` 启用）：pre-commit 检查暂存内容（拦截 PDF/音频、`.env*`、`scripts/tmp-*`、`materials/`（除 README.md）与 `.data/` 下的一切，并用 gitleaks 扫描暂存 diff 里的密钥，未安装 gitleaks 时拒绝提交；`src/db/schema.ts` 须带迁移、`src/grading|schema` 须带测试、依赖变更须带 lockfile）；pre-push 运行 `pnpm check`（含整个历史的 gitleaks 扫描）。发现密钥时从暂存区移除并视为已泄露、先轮换，误报用行尾 `# gitleaks:allow` 或 `.gitleaksignore`，不要放宽 `.gitleaks.toml`。被拦截时先修问题，不要用 `--no-verify` 绕过；迁移/测试/lockfile 三类规则确实不适用时用 `SKIP_CHECKS=migration,tests,lockfile`。
- **素材只放 homelab k3s 里的服务**：禁止用本机的 `aws` CLI、本地 MinIO/Garage 或任何云 S3 处理真实试卷数据（版权素材）。需要对真实数据操作 S3/数据库时，只用集群里的 Garage（namespace `garage`）和 `apps-pg`（`databases`），`kubectl` 一律显式带 `--context k3s-homelab`（kubeconfig 里还有真实的 AWS EKS context，绝不能指向它）。创建 bucket/key 等会改动集群共享状态的操作先问用户
- 保持改动小而聚焦；不要顺手重构无关代码。
- **仓库不含任何试卷数据**（2026-12-07 起，历史也已清理，仓库为 public；改写前的完整历史在私有存档仓库 `meirongdev/exam-website-archive`，**不要从它 fetch / merge / cherry-pick 任何东西进来**）：页面图、题干、答案键、数据库快照都是受版权保护的素材或可能含学生数据，真实数据只在 homelab 的 `apps-pg` 和 Garage 里。本地的 `.data/`、`materials/`（除 README.md）被 `.gitignore` 忽略，pre-commit 一律拦截；原始 PDF、音频、草稿、`.env*` 同样不提交。本地开发和测试用自制的合成数据（`pnpm demo`、`tests/e2e/seed.ts`）。**不要把真实试卷内容写进测试、文档或代码注释**。
- 构建产物不得包含 `.data/` 或 `materials/`，也不该带源码、文档、测试（`next.config.ts` 的 `outputFileTracingExcludes` 已排除，文件系统调用带 `turbopackIgnore`；Dockerfile 的构建期守卫会让构建失败）。例外：`src/instrumentation.ts` 的 trace 不受 `outputFileTracingExcludes` 管（会把整个项目扫进 standalone），所以 Dockerfile 在守卫之后按白名单只留 `.next`、`node_modules`、`package.json`、`server.js`、`drizzle`；改动存储相关代码或新增运行时读文件的代码后检查 `.next/standalone`，必要时跑 `scripts/smoke-image.sh <镜像>`。
- Next.js 16 启用了 Cache Components：读取 cookies/数据库的组件必须放在 `<Suspense>` 内；读当前时间前先 `await io()`。
- Next.js 16 会把最近访问的页面隐藏保留在 DOM 中：单选框 `name` 必须全局唯一（含作答 id 或用 `useId()`）；端到端测试的定位器要加 `:visible`。
- 代码中的标识符使用英文；面向用户的文案使用中文，集中管理便于以后国际化。
- 给用户看的日期时间一律经 `src/time.ts` 的 `formatDateTime`（默认 `Asia/Singapore`，`APP_TIME_ZONE` 可改）。容器是 UTC，不要在页面里直接 `new Intl.DateTimeFormat` 或 `toLocale*String` 而不带时区，否则会差 8 小时。
- 提交信息使用简洁的英文或中文，说明“为什么”而不只是“改了什么”。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
