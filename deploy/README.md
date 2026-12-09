# 部署到 homelab k3s

应用以多架构镜像（amd64 + arm64）部署在 homelab 集群，依赖集群里已有的三样东西，**不自带任何基础设施**：

| 依赖 | 在哪 | 用途 |
|---|---|---|
| PostgreSQL | `databases/apps-pg`，租户 `exam`，Vault 动态凭据 | 题目、学生、作答记录 |
| Garage（S3） | `garage/garage:3900`，bucket `exam-assets`，只有 ClusterIP | 页面图、裁剪图、听力音频、原始 PDF |
| GitOps | homelab 仓库 `k8s/helm/manifests/` + ArgoCD | 清单的真相源在那里，本仓库的 `deploy/k8s/` 只是参照 |

```
Cloudflare Tunnel → Cilium Gateway → exam-website (1 副本) ──▶ apps-pg   (动态凭据，48h 轮换，Reloader 重启)
   exam.meirong.dev                   │  （不建表：库在部署前初始化，见 §5） ──▶ Garage（鉴权后由应用转发，学生拿不到直链）
                                      └─ 进程内缓存：试卷视图 / 资源字节 / 已发布集合
```

> ☠️ **不要用本机的 `aws` CLI，也不要在本机起 S3 来处理素材。** 素材受版权保护，只能放在 homelab 集群里的服务上。
> 对集群的操作一律显式写 `--context k3s-homelab`：本机 kubeconfig 里还有真实的 AWS EKS 上下文。

## 1. 验证状态

| 项 | 状态 | 怎么验证的 |
|---|---|---|
| 单元测试（199 个）、类型检查、lint | ✅ | `pnpm test` / `pnpm typecheck` / `pnpm lint` |
| 端到端（11 个，真实浏览器） | ✅ | `pnpm test:e2e`，含学生作答全流程、发布/取消发布、资源缓存头与 304 |
| 镜像构建（arm64，原生） | ✅ | `docker build .`；构建期守卫保证镜像里没有试卷数据和源码 |
| 镜像冒烟（对已建好表的库启动、非 root + 只读根文件系统、探针、登录门禁、数据库中断后自动恢复） | ✅ arm64 | `scripts/smoke-image.sh <镜像>`，用的是一次性、无真实数据的 PostgreSQL 容器 |
| S3 后端对真实 Garage v2.6.0（读写、404、分页、超过 1000 个对象的批量删除） | ✅ | 在本机一次性 Garage 上跑过（**早于"只用集群服务"的要求**，已清理） |
| 集群里的 Garage：728 个素材读写（含读回校验） | ✅ 2026-12-07 | `pnpm migrate-data` 经 port-forward 写入 bucket `exam-assets` 并逐个读回比对 sha256；`garage bucket info` 显示 728 个对象、102.9 MiB |
| 集群里的 apps-pg：`exam` 库的表结构与数据 | ✅ 2026-12-07 | `pnpm db:migrate` + `pnpm migrate-data`：5 张内容表逐表行数与摘要和本地快照一致，学生表为空，已发布试卷 16 份 |
| 迁移工具（`pnpm migrate-data`） | ✅ | 17 个单元测试；干跑、`--apply`、`--verify-only` 都在真实数据上跑过 |
| 镜像构建（amd64） | ✅ 模拟构建 | OrbStack 里用 `--platform linux/amd64` 模拟构建通过（镜像架构 amd64，构建期守卫通过）；**冒烟只在 arm64 跑过**，原生 amd64 由 CI 构建 |
| GitHub Actions（`ci.yml`、`image.yml`） | ✅ 2026-12-07 | 原生 amd64 + arm64 构建并合并成多架构 index，ghcr 包是 public，匿名可按 digest 拉取 |
| 集群内：Vault 动态凭据、ExternalSecret、HTTPRoute、ArgoCD 同步 | ✅ 2026-12-07 | `personal-services` 与 `gateway` 都是 Synced + Healthy；`exam-website-env` 同步成功；HTTPRoute `Accepted` 与 `ResolvedRefs` 为 True；Pod 1/1 Running；`https://exam.meirong.dev/api/health` 返回 200；未登录访问 `/` 与 `/admin` 跳登录页，`/api/assets/*` 返回 401 |
| homelab 仓库侧：apps-pg initdb、`database.tf`、备份脚本里的 `exam`、homepage、Uptime Kuma | ✅ 2026-12-07 | homelab 仓库提交 `a9d16488`；活实例上 `backup_reader` 对 `exam` 库有 CONNECT（只读查询确认）。**还没有看到过一次真正的夜备产物**，见 §4 第 8 步后的说明 |
| 管理员登录后看到 18 套试卷、16 份已发布、图片正常 | ⏳ 未做 | 需要管理员口令，由人来做 |

## 2. 缓存策略（多个学生做同一份卷子）

核心判断：**同一份卷子，所有学生看到的内容完全一样，而且已发布的卷子不能编辑**（编辑器拒绝，要先取消发布）。所以内容缓存的失效点很少：发布、取消发布、管理员编辑。

| 层 | 缓存什么 | 失效 |
|---|---|---|
| 服务端进程内 | 已发布试卷的学生视图（`src/attempts/view.ts` 生成，**不含答案**，深度冻结） | 发布/取消发布/编辑时立即清空；另有 5 分钟 TTL 兜底。草稿永不缓存 |
| 服务端进程内 | "有已发布试卷的 test slug 集合"（资源授权用，替代每张图一次查库） | 同上；30 秒 TTL |
| 服务端进程内 | 裁剪图、音频的字节（`ASSET_CACHE_MB`，默认 64，0 关闭；10 分钟 TTL，超过 8MB 的文件不缓存）。**音频文件名带内容哈希、永远不变，所以不设 10 分钟过期（6 小时，实际由最近最少使用淘汰）**；每个音频 ≤ 8MB（`pnpm attach-audio` 强制），因此每次请求（含 `Range` 切片）都从内存回答 | 本进程写入/删除时失效 |
| 服务端 | 并发请求合并：一个班同时打开同一份卷子 = 1 次查库、每张图 1 次存储读取 | — |
| 浏览器（私有缓存） | `/api/assets/*`：`Cache-Control: private, max-age=3600` + `ETag`，过期后条件请求返回 304、不传内容。**听力音频（名字带哈希）用 `private, max-age=31536000, immutable`**：一台设备只下载一次，重做、练习里反复回放都不再发请求。支持 `Range`（206），iOS Safari 播音频要 | — |
| 边缘（Cloudflare） | 只有 `/_next/static/*`（带哈希的 JS/CSS，`public, immutable`，Cloudflare 按扩展名默认就缓存） | 文件名带哈希，无需失效 |

**多人同时考听力**：一个班 30 人同时开始，同一个 Part 的音频在服务端是 1 次存储读取（并发的未命中合并成一次）、之后都从内存回答；每个学生设备只下载一次。真正的成本是出口带宽（经 Cloudflare Tunnel 回家宽带，不能用边缘缓存，原因见下），所以音频按 64 kbps 单声道编码（约 0.5 MB/分钟）。内存：一套听力卷的五个音频合计约 25 MB 以内，`ASSET_CACHE_MB=48` 能放下一套多一点；同时有三四套听力卷在被考时会被淘汰重读（读的是集群内的 Garage，便宜），那时再把它调到 96，Pod 内存上限 640Mi 够用。

效果：学生首页原来每份已发布试卷都把整套题连答案从数据库读一遍（16 份卷子约 80 条查询），现在只剩 2 条；做题页每次打开/刷新不再重读整套题；每张图不再每次查库和读存储。

**刻意不缓存的**：判分、开始作答、交卷、查看成绩（永远读库里最新的答案键，改了答案键立刻对下一次判分生效）；学生登录态检查（停用账号要立即生效）。

**刻意没有做边缘缓存的：试卷图片和音频。** 这些是受版权保护的素材，每个请求都要先过登录检查。边缘缓存命中时不会回源，等于任何知道 URL 的人都能取走；Cloudflare 还按 `.png`/`.mp3` 扩展名缓存，只有源站返回 `private` 才不会缓存。所以响应头固定为 `private`，并且有端到端测试断言"未登录者带着有效 ETag 也只会得到 401"。**别给 `/api/assets/*` 加 Cloudflare 缓存规则。** 如果以后流量真的需要边缘缓存素材，正确做法是签名 URL + Cloudflare WAF 校验 HMAC，那是单独的设计，现在没做。

**单副本是有意的**：缓存在进程内，管理员的发布/编辑只在处理它的那个进程里立即生效。扩到 2 个副本时，另一个副本最多晚 30 秒（资源授权）/ 5 分钟（试卷内容）才看到变化。

## 3. 部署入口：只有 ArgoCD

部署由 homelab 的 ArgoCD 控制（GitOps）：**把清单提交到 homelab 仓库并 push，ArgoCD 每 3 分钟轮询同步**。不要 `kubectl apply / edit / set image`，`selfHeal` 会把它拉回 git 里的样子。

| 对象 | 由哪个 Application 管 | 说明 |
|---|---|---|
| Deployment、Service、ServiceAccount、VaultDynamicSecret、ExternalSecret | `personal-services`（目录 `k8s/helm/manifests/personal-services/`） | 目录即清单，放进去就纳管，**不需要新建 Application**；destination 已是 homelab 的 API server |
| HTTPRoute | `gateway`（目录 `k8s/helm/manifests/gateway/`） | homelab 的约定：路由单独放这里 |

- ArgoCD 的控制面在 **oracle-k3s** 上，看同步状态用：`kubectl --context oracle-k3s -n argocd get applications personal-services gateway`（期望 `Synced` + `Healthy`），或 `https://argocd.meirong.dev`。
- **发新版本** = 改 homelab 仓库里清单的镜像 pin（`sha-<commit>@sha256:<digest>`，只有主容器一处）→ push → 等同步。Image Updater 已退役，镜像出了新版不会自动上线。**每个版本的变更、迁移、这一版特有的步骤和回滚记在 [`docs/release-log.md`](../docs/release-log.md)**：发布前读"待发布"，发布并验证后把它移到"已发布"。
- **回滚** = `git revert` 那次提交并 push。数据库迁移只增不减，回滚镜像前先确认新版没有带不兼容的迁移（表结构不会随镜像回滚，见 §5）。
- **为什么不是一个指向本仓库的 Application**：`AppProject.sourceRepos` 是白名单且不受 GitOps 管，指向应用仓库每次都要带外手工 apply；本仓库虽然是 public 的，白名单仍要带外手工维护。所以本仓库的 `deploy/k8s/` 只是参照，真相源在 homelab 仓库。
- **顺序陷阱**：ArgoCD 同步前 Vault 里必须已有 `secret/homelab/exam-website`（ExternalSecret 取不到值就一直 NotReady，Pod 卡在 `CreateContainerConfigError`，Application 常驻 Degraded）。所以下面先做集群准备（第 2–4 步），最后才提交清单。`personal-services` 和 `gateway` 是两个 Application，路由可能先于 Service 落地，首次部署后要检查 `ResolvedRefs`（第 6 步）。

## 4. 部署步骤

标 **[集群]** 的会改共享状态。`homelab/` 指 `~/projects/homelab`。**顺序：先初始化数据库和其他资源（第 2–5 步），最后才部署（第 6 步）。** 应用的 Pod 不建表、不导数据：清单里没有 initContainer，镜像里也没有迁移程序。

1. **镜像**：合入 `main` 后 `image` workflow 构建并推到 `ghcr.io/meirongdev/exam-website`（也可以在 Actions 里手动触发 `image`）。包挂在本仓库名下并继承仓库的可见性，仓库是 public，所以包是 public，集群不需要 `imagePullSecret`（已验证：匿名按 digest 拉取 index 返回 200，包含 linux/amd64 与 linux/arm64）。job summary 会打印要钉的整行 `…:sha-<commit>@sha256:<index digest>`；也可以用 `gh api user/packages/container/exam-website/versions` 查带 `sha-<commit>` 标签的那个版本的 digest。
2. **[集群] Garage bucket 与 key**：✅ 已存在（bucket `exam-assets`，key `exam-website`，按 `homelab/docs/runbooks/garage-s3.md` 第 3 步建的，只有这个桶的读写权限）。第 3 步要用它的 secret，取回方式（只进环境变量，不进 argv，不打印）：
   ```bash
   INFO=$(kubectl --context k3s-homelab -n garage exec deploy/garage -- /garage key info exam-website --show-secret 2>/dev/null)
   export S3_ACCESS_KEY_ID=$(printf '%s\n' "$INFO" | awk -F': *' '/^Key ID/{print $2}')
   export S3_SECRET_ACCESS_KEY=$(printf '%s\n' "$INFO" | awk -F': *' '/^Secret key/{print $2}'); unset INFO
   ```
3. **[集群] Vault**：口令走 stdin/heredoc，不进命令行参数（Tetragon 会把 argv 送进 Loki）。
   ```bash
   export VAULT_ADDR=https://vault.meirong.dev     # 先 `just vault login`
   vault kv put secret/homelab/exam-website - <<EOF
   {"auth_secret":"$(openssl rand -base64 48)","admin_password":"<管理员密码>","s3_access_key_id":"$S3_ACCESS_KEY_ID","s3_secret_access_key":"$S3_SECRET_ACCESS_KEY"}
   EOF
   ```
4. **[集群] 数据库租户 `exam`**（`homelab/docs/decisions/shared-postgres-platform.md`「加租户」与 `vault-dynamic-db-credentials.md`）：
   - **活实例：✅ 2026-12-07 已建**（`kubectl --context k3s-homelab -n databases exec -i deploy/apps-pg -- psql -U postgres`，SQL 走 stdin）：
     ```sql
     CREATE ROLE exam NOLOGIN;                       -- 属主组：动态用户登录即 SET ROLE exam
     CREATE DATABASE exam OWNER exam;
     REVOKE CONNECT ON DATABASE exam FROM PUBLIC;
     GRANT exam TO vault WITH ADMIN TRUE, INHERIT FALSE, SET FALSE;
     ```
   - **homelab 仓库侧：✅ 2026-12-07 已做**（homelab 提交 `a9d16488`）：initdb 补了同样的 SQL（`exam` 加进 `GRANT … TO vault` 与 `backup_reader` 的 CONNECT 列表）；`vault/terraform/database.tf` 有 `exam` 的 role 与消费方 `db-exam`；备份脚本加了 `pg_dump exam`；活实例上 `GRANT CONNECT ON DATABASE exam TO backup_reader` 已手工执行。漏了最后一项是静默不备份，CI 查不出来。
5. **[集群] 初始化表结构和数据**：见 §5。**✅ 2026-12-07 已完成并核对**。以后改了 schema，也要先做这一步（`pnpm db:migrate`）再升级镜像。
6. **清单（提交给 ArgoCD）**：✅ 2026-12-07 已部署（homelab 提交 `a9d16488`，镜像钉 `sha-7445d49`）。做法：把 `deploy/k8s/exam-website.yaml` 复制为 `homelab/k8s/helm/manifests/personal-services/exam-website.yaml`，`deploy/k8s/route-exam-website.yaml` 复制为 `homelab/k8s/helm/manifests/gateway/route-exam-website.yaml`；把镜像占位符换成第 1 步的 pin（域名已定为 `exam.meirong.dev`，不用改）。kubeconform 会跳过 CRD，所以提交前建议再做一次服务端 dry-run（不会创建任何东西）：`kubectl --context k3s-homelab apply --server-side --dry-run=server -f <文件>`。然后 `just check`，通过后提交（homelab 的约定：Conventional Commits，不加 `Co-Authored-By`，没被要求不 push）。push 之后 ArgoCD 在 3 分钟内同步。
7. **验收**（全部显式写 `--context`；以下只读，不改集群）：
   ```bash
   kubectl --context oracle-k3s -n argocd get applications personal-services gateway    # Synced + Healthy
   C="kubectl --context k3s-homelab -n personal-services"
   $C rollout status deploy/exam-website
   $C get httproute exam-website -o jsonpath='{.status.parents[0].conditions}'          # Accepted 与 ResolvedRefs 都要 True（路由先于 Service 落地时 ResolvedRefs 会是 False，按 add-service runbook 碰一下路由）
   curl -sS -o /dev/null -w '%{http_code}\n' https://exam.meirong.dev/api/health         # 200
   ```
   再用管理员账号登录后台，确认能看到 18 套试卷、16 份已发布，打开一份已发布的卷子，图片正常（图片来自 Garage）。
8. homepage 卡片与 Uptime Kuma 监控各加一条（`homelab/docs/runbooks/add-service.md` 步骤 5、6）：✅ 已加（同一次 homelab 提交）。

   **夜备**：`exam` 库没有自己的 PVC，`pg_dump exam` 是它唯一的备份。第一次夜备跑完后，去看 Job 日志里有没有 `exam.dump = … bytes`（出现 `[warn] pg_dump exam failed` 就是 CONNECT 没授上）。看到之前，不要删本地的 `exam-website-before-purge-2026-12-07.bundle`。

## 5. 数据库初始化与数据迁移（部署之前做，不属于部署）

Pod 不建表也不导数据，所以第一次部署之前、以及以后**每次改了 schema 要升级镜像之前**，都要先对库做这一步。两个命令都从工作站运行，经 `kubectl port-forward` 连集群里的 apps-pg 和 Garage（**不要用本机的 `aws`，也不要在本机起 S3**）：

| 命令 | 做什么 |
|---|---|
| `pnpm db:migrate` | 建表 / 升级表结构（drizzle，已执行的跳过；带 advisory lock，两个人同时跑不会互相抢） |
| `pnpm migrate-data` | **一次性**把本地快照里的试卷内容和素材迁进去：数据库 5 张内容表（`tests/papers/parts/items/assets`，id 原样保留，序列推到 `max(id)`，一个事务）和 `.data/assets` 下的全部文件（S3 key 就是相对路径，原样上传） |

```bash
kubectl --context k3s-homelab -n databases port-forward svc/apps-pg 15432:5432 &
kubectl --context k3s-homelab -n garage port-forward svc/garage 13900:3900 &
export DATABASE_URL=...                 # 一个能 SET ROLE exam 的登录（见下），口令只放环境变量
export S3_ENDPOINT=http://127.0.0.1:13900 S3_BUCKET=exam-assets S3_REGION=garage   # 凭据见 §4 第 2 步
pnpm db:migrate
pnpm migrate-data                       # 干跑：只读，列出源、目标和将要做的事
pnpm migrate-data --apply               # 先传素材并读回校验，再复制数据库并逐表校验
pnpm migrate-data --verify-only         # 之后随时复核，不写任何东西
```

- **拒绝做的事**：源库里有学生数据（`students/attempts/responses` 非空）就拒绝；目标库已有内容或表结构不是最新就拒绝（`--verify-only` 除外）；`DATABASE_URL` / `S3_ENDPOINT` 的主机不是回环地址或集群内域名（`*.svc`）就拒绝，防止把版权素材写到别处；没设 `S3_BUCKET` 不会退回写本地磁盘。
- **顺序**：先素材后数据库，这样不会出现“卷子已发布但图片还没到”。素材重传是安全的（同样的字节覆盖）；数据库是单个事务，失败不留半截。
- **校验**：素材逐个读回比 sha256；数据库逐表比行数和全部行的摘要（任何一个值不同都会暴露）。`--only assets|db` 可以只做一边。源快照是复制到临时目录后再打开的，不会改动原目录。
- **登录哪个库用户**：正式做法是 Vault 动态凭据（`database/creds/exam`，登录即 `SET ROLE exam`，建出来的表归 `exam`），要先完成 §4 第 4 步的 `database.tf`。2026-12-07 那次是 Terraform 还没就绪，临时建了一个 `exam_migrate` 登录角色（成员于 `exam`，`ALTER ROLE … SET role = exam`，口令只走 stdin），迁完已 `DROP ROLE`。
- **迁移执行到哪了**：以 [`docs/release-log.md`](../docs/release-log.md) 为准。线上现在是 `0006_part_audio_plays`（`parts` 加一列 `audio_plays`，默认 1；2026-12-09 随第 5 版先于换镜像执行）。上一个 `0005_writing_ai_drafts`（新表 `writing_ai_drafts`，写作 AI 草稿的队列）是 2026-12-08 随第 4 版执行的。两次都用 Vault 动态凭据 `database/creds/exam` 登录，迁完按 `lease_id` 吊销自己的租约（**不要用 `vault lease revoke -prefix`**：那会把线上 Pod 正在用的凭据一起吊销）。
- **写作 AI 预批线上已开启**（2026-12-08，第 4 版）。应用本身默认关：Pod 没设 `LLM_BASE_URL` / `LLM_MODEL` 就不入队、不显示 AI 控件。homelab 清单里设了 `LLM_BASE_URL`（集群内 LiteLLM）、`LLM_MODEL=studio/main`，并经 ExternalSecret 注入 `LLM_API_KEY`（Vault `secret/homelab/exam-website` 的 `llm_api_key`）。key 是 LiteLLM 专用虚拟 key `key_alias=exam-website`：带 `aliases`，Studio 首选、DGX 兜底，`max_parallel_requests: 1`，白名单只有自托管别名。要关就去掉清单里的 `LLM_*`。没改 NetworkPolicy（`personal-services` 只拒私网段，集群内的 LiteLLM 本来就连得上）。详见 `docs/writing-grading-plan.md` §8.3、§10。
- **以后改了 schema**：先对库跑 `pnpm db:migrate`（新增列、新增表这类向后兼容的改动，旧镜像在迁移后仍能跑），再升级镜像。⚠️ readiness 只检查连通（`select 1`），查不出表结构过期，所以顺序要靠这条约定。

**2026-12-07 的执行记录**：干跑 → `--apply` → 另一次 `--verify-only`，均通过。素材 728 个文件（102.9 MB）全部读回一致，Garage 里恰好 728 个对象；数据库 `tests 18 / papers 36 / parts 216 / items 1026 / assets 296` 逐表摘要一致，`students`、`attempts` 为 0，已发布试卷 16 份。

### 听力音频：存进对象存储并写好链接（`pnpm attach-audio`）

站点没有音频上传入口：音频在站外做好（方案 [`docs/listening-plan.md`](../docs/listening-plan.md)），这个命令把每个 Part 的 mp3 存进 Garage，再更新 `parts.audio_asset`。和 `migrate-data` 一样从工作站经 `kubectl port-forward` 运行，环境变量一样；**目标不是回环地址或集群内域名就拒绝**。

```bash
pnpm attach-audio --slug <slug>                    # 干跑：读库、检查文件、列出每个 Part 的 key，什么都不写
pnpm attach-audio --slug <slug> --apply            # 先传文件并读回比对，再在一个事务里改链接
pnpm attach-audio --slug <slug> --apply --plays 2  # 真人录音（只放一遍）：考试模式可播 2 次；合成音频保持默认 1
```

- 文件名里要有 Part 编号：`part-1.mp3` … `part-5.mp3`，默认读 `materials/<slug>/listening/audio/`，`--dir` 可改。每个文件不超过 8 MB，必须是 MP3。有任何问题就一个都不写，把所有问题列出来。
- 只能改**草稿**卷：已发布的先在后台「取消发布」。链接好之后在审核页每个 Part 下面点播放器逐个听，再发布。
- 重复运行是安全的（同样的字节 = 同样的 key，不重传）。被替换的旧文件默认留在 Garage（可能还有人开着旧链接），确认没人用了再加 `--delete-replaced`。
- 不需要换镜像、不需要重启：站点读到的就是库里的链接；草稿卷不在学生缓存里，发布时缓存自动失效。
- 需要先跑过 `pnpm db:migrate` 到 `0006_part_audio_plays`（新增列 `parts.audio_plays`）。
- **2026-12-09 已对线上执行**：18 套（90 个 Part）全部链接到各自的草稿卷，Garage 里恰好 90 个音频对象且和库里的 key 一一对应；18 份听力卷随后已发布（2026-12-09）。登录库用 Vault 动态凭据、写 Garage 用 `exam-website` 的密钥（都只放环境变量），port-forward 同上。

### 听力音频、字幕和原文的归档（`pnpm listening archive`）

做好的一套（音频 + 每个 Part 的字幕 + 原文 + 清单）存进同一个桶的 `archive/listening/<slug>/<日期>-<哈希>/`，用来保存和以后重新链接，**不被站点使用，学生读不到**（`/api/assets` 对 `archive/` 开头的 key 只放行管理员）。环境变量和 port-forward 同上一节（只要 `S3_*`，不需要 `DATABASE_URL`）；目标不是回环地址或集群内域名就拒绝。

```bash
pnpm listening archive --slug <slug>            # 干跑：读存储，列出会写哪些文件、哪些已经在
pnpm listening archive --slug <slug> --apply    # 写入并逐个读回比对，成功后写 materials/<slug>/listening/archive.json
pnpm listening archive --all --apply            # 所有有成品的卷子，逐套；没做好的跳过并写明原因
```

- 目录名带内容哈希：同一套重复归档什么都不做；内容变了是新目录，旧的不动。已存在但内容不同就拒绝。
- 用现有的桶，不新建桶或密钥。对线上写，每次先问用户。

## 6. 仓库清理与公开（2026-12-07 已完成）

素材和数据在 homelab 里核对一致之后（§5），仓库里不再保留任何试卷数据：

- **不再跟踪**：数据库快照 `.data/pglite`、页面图和裁图 `.data/assets`、`materials/*/{test,key,manifest}.json` 从索引中移除；本地副本留在磁盘上，由 `.gitignore` 忽略。pre-commit 把 `.data/` 和 `materials/`（除 README.md）一律拦截，不再有 `COMMIT_DATA` 例外；`db-counts` 只服务于快照提交，已删除。本地开发和演示改用合成数据（`pnpm demo`）。
- **改写历史**：用 `git filter-repo --invert-paths --path .data --path-glob 'materials/*/*.json'` 在本地把这些路径从全部提交里去掉。验证（推送前）：任何提交里都没有 `.data/`、`materials/*.json`、PDF、音频；从原试卷 json 里抽出的 400 条较长文本在全部提交里命中 0 个文件（对旧历史做过对照，能命中 19 个文件，所以扫描本身有效）；最大的 blob 是 `pnpm-lock.yaml`；gitleaks 扫描全部历史无发现；仓库体积 103 MiB → 0.8 MiB。
- **为什么是新仓库，而不是 force-push 原仓库**：force-push 之后 GitHub 仍会按 SHA 提供被覆盖的旧提交，仓库 Activity 还会记录前后的 SHA；仓库一旦 public，这些 SHA 就公开可见，旧提交里的试卷可以被直接下载。所以把改写后的历史推到一个**新建**的仓库（它从没有过旧对象），原仓库改名为私有存档 `exam-website-archive`（含改写前的完整历史）。**不要从存档仓库 fetch / merge / cherry-pick 任何东西到这个仓库**，否则会把素材带回来。
- **公开前后的检查**：新仓库先以 private 创建并推送，从远端重新克隆后再做一遍路径、文本和密钥扫描，检查 Activity 里没有旧 SHA，通过后才改成 public。
- **改写前的完整历史**除了存档仓库，还有维护者本机的备份包（含版权素材，只在本机）。线上数据稳定、也有了 `exam` 库的夜备之后，这些副本是否保留由维护者决定。
- **ghcr 包**：包 `ghcr.io/meirongdev/exam-website` 最早是旧仓库的 workflow 推的，挂在旧仓库名下，新仓库推同名包会被拒绝（`denied: permission_denied: read_package`）。处理：删掉旧包（里面只有代码）后在新仓库重新构建，新包挂在新仓库名下，继承 public。
- **提交作者**：历史里保留原作者的姓名和邮箱（包括一个 gmail 地址），改写没有动它们。
