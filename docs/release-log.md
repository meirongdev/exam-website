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

状态：代码已提交，**没有部署**；AI 预批要用的 LiteLLM key 已建好并放进 Vault（2026-12-08，见第 5 步）。下一版是第 4 版。

### 变更

- **写作题 AI 预批**（默认关闭）：学生交卷后，有内容的写作题进队列，一个串行 worker 经 LiteLLM 调自托管模型出草稿（建议分、评语、覆盖的内容要点、主要语言错误）。草稿只有管理员看得到，批改页上方的"AI 草稿"区块里点"套用到表单"只会填进表单，老师改完保存的才是最终结果，学生只看最终结果。草稿不计入任何总分，老师批改后留作对照。没配置 `LLM_BASE_URL` 和 `LLM_MODEL` 时不入队、页面没有任何 AI 控件。方案和实测见 [`writing-grading-plan.md`](writing-grading-plan.md) §8.3、§10。
- 管理员首页在"n 份写作待批改"后补"（m 份已有 AI 草稿）"；批改页在草稿排队或生成时每 4 秒自动刷新。
- 识别管线和 AI 预批共用的 LLM 客户端从 `src/ingest/llm.ts` 挪到 `src/llm/client.ts`（多了 `reasoningEffort`、单次超时和输出上限）；JSON 输出指令从读文件改成代码常量，因为镜像里没有 `src/`。
- 学生写作页和 AI 共用一个数字数的函数，学生看到的字数不变。
- 新增 `src/instrumentation.ts`：服务启动时按配置启动 worker。
- **Dockerfile**：构建后改成按白名单只留 `.next`、`node_modules`、`package.json`、`server.js`、`drizzle`。原因：`instrumentation.ts` 的 trace 不受 `outputFileTracingExcludes` 管，会把整个项目扫进 standalone，原来的"有源码就让构建失败"守卫会让 CI 挂掉（详见 [`writing-grading-plan.md`](writing-grading-plan.md) §10 第 6 条）。

### 数据库迁移

`0005_writing_ai_drafts`：新表 `writing_ai_drafts`（AI 草稿和队列）。只增不改，**旧镜像在迁移后仍能跑**（它不认识这张表）。必须在换镜像之前执行：新镜像在入队、读草稿时会读写这张表，库里没有会报错，而 readiness 只检查连通、照样是绿的。

### 部署步骤（按顺序）

标 **[集群]** 的会改共享状态，要先得到同意。

1. 提交并推送 `main`，等 GitHub Actions 的 `ci` 和 `image` 通过。**第一次构建要看一眼 Docker 的 `build` 阶段**：本机没有在 Docker 里构建过这版（OrbStack 没开），清理步骤只在 standalone 的拷贝上验证过。构建 job summary 里有要钉的整行镜像。
2. **[集群]** 对线上 `exam` 库执行 `pnpm db:migrate`（做法见 `deploy/README.md` §5：port-forward 到 apps-pg，用能 `SET ROLE exam` 的登录）。然后核对：`writing_ai_drafts` 表存在，迁移记录有 6 条，表属主是 `exam`。
3. **[集群]** 在 homelab 仓库把 `exam-website.yaml` 的镜像 pin 换成第 1 步的整行（多架构 index digest，不是单架构的），`just check`，提交（Conventional Commits，不加 `Co-Authored-By`），push。ArgoCD 3 分钟内同步。注意在镜像行旁边那条"带迁移的版本先迁移再换镜像"的注释保持不动。
4. 验收（只读，显式写 `--context`）：
   ```bash
   kubectl --context oracle-k3s -n argocd get applications personal-services gateway   # Synced + Healthy
   kubectl --context k3s-homelab -n personal-services rollout status deploy/exam-website
   kubectl --context k3s-homelab -n personal-services logs deploy/exam-website | grep ai-marking   # 此时应当没有输出：AI 预批是关的
   curl -sS -o /dev/null -w '%{http_code}\n' https://exam.meirong.dev/api/health            # 200
   ```
   再用管理员账号打开一份有学生作答的写作批改页，确认能正常批改，页面上**没有**"AI 草稿"区块。
5. **（可选）开启 AI 预批**，这是单独的一步，可以晚几天做。每一项都是 **[集群]**：
   1. ✅ **2026-12-08 已做**：LiteLLM 专用虚拟 key `key_alias=exam-website`。按用户的决定 **Studio 首选、DGX 兜底**：带 key 级 `aliases`（`studio/main`、`studio/qwen3.8-27b`、`qwen3.8-flash-next-tp2` 都改道到 `homelab/studio-first`，和 homelab 其他内部 key 同一个形状），白名单只有 `studio/main` 和 `homelab/studio-first`（不含 `openrouter/*` 等云端模型），`max_parallel_requests: 1`、`rpm_limit: 60`、不过期。key 存在 LiteLLM 的 Postgres 里，git 管不到。回读：库里 `has_aliases`、`has_group` 都是 t；用这把 key 请求 `studio/main`（`reasoning_effort: none`、`max_tokens: 800`）200，`x-litellm-model-api-base` 是 Studio，推理 token 0，约 0.7 秒；spend log 的 `model_group` 是 `homelab/studio-first`；指名 `dgx/main` 403。
   2. ✅ **2026-12-08 已做**：key 放进 Vault `secret/homelab/exam-website` 的 `llm_api_key` 字段（经 stdin 写入，没进 argv）。
   3. 在 `exam-website.yaml` 的 ExternalSecret 加 `LLM_API_KEY`（取 `llm_api_key`），Deployment 加 `LLM_BASE_URL=http://litellm.litellm.svc.cluster.local:4000/v1` 和 `LLM_MODEL=studio/main`。**不用改 NetworkPolicy**（原计划以为要）：exam-website 没有出站白名单，`personal-services` 的 `guard-private-egress` 只拒私网段、Pod CIDR 是例外，集群内的 LiteLLM 本来就连得上（xiaogpt 也是这么连的）。
   4. 提交 homelab、push、等同步。验证：`kubectl … logs deploy/exam-website | grep ai-marking` 出现 `worker started`；用一个专用的测试学生交一份有写作的卷子，几秒后管理员页出现"AI 草稿"，学生的成绩页没有。
   5. 开启后抽 20–30 份对照老师的批改（草稿表的 `score` 对 `responses.score`），再决定要不要继续显示建议分。

### 验证

单元测试 282 个、e2e 15 个、`pnpm check` 通过；对 Studio 的 Qwen4-35B-A3B 做过两次一次性的真实检查（14 篇合成作文 14/14 在期望范围内，平均 1.4 秒；e2e 服务器上学生交卷约 5 秒后出草稿，学生页没有）。**线上未验证**，Docker 构建未验证（见步骤 1）。

### 回滚

- 只回滚镜像：`git revert` homelab 的那次提交。迁移不用回滚：0005 只加了一张表，旧镜像不碰它。
- 开启 AI 预批之后出问题：去掉 `LLM_BASE_URL` / `LLM_MODEL`（或 revert 那次 homelab 提交）即可关掉，已排队的行留在表里不起作用，不影响批改和学生。

### 已知遗留

- 打分还没有和老师的批改对照过；提示词措辞对分数敏感。
- 第 7 部分（看图）的图不会发给模型，要靠管理员在评分要点里写图的内容。
- Studio 不可用时网关会把请求降到 DGX（另一个模型），但草稿的 `model` 列记的仍是配置的 `studio/main`，对照分数时从草稿表分不出是谁出的；要分就按时间对 LiteLLM spend log 的 `api_base`（`key_alias=exam-website`）。
- 学生首页的"最高分 / 最近一次"在待批改期间只含客观题（第 3 版起就有）。

---

## 已发布

### 第 3 版 · `sha-dd37f70` · 2026-12-08

- 镜像：`ghcr.io/meirongdev/exam-website:sha-dd37f708f00b6bb8230598b21f25d702dc2b20e2@sha256:fd12fb547fef467f2a7fbb9939afb8e493a54d940bafb23f1a0777a61f3d80a6`
- homelab 提交：`87a761fb`（2026-12-08 14:39 +0800）　应用提交：`66bcd0c..dd37f70`
- **现在线上跑的就是这一版**（2026-12-08 核对：Pod 1/1 Running，ArgoCD `personal-services`、`gateway` 都是 Synced + Healthy，`/api/health` 200，未登录访问 `/` 307 到 `/login`，未登录访问 `/api/assets/*` 401）。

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
