# 部署到 homelab k3s

应用以多架构镜像（amd64 + arm64）部署在 homelab 集群，依赖集群里已有的三样东西，**不自带任何基础设施**：

| 依赖 | 在哪 | 用途 |
|---|---|---|
| PostgreSQL | `databases/apps-pg`，租户 `exam`，Vault 动态凭据 | 题目、学生、作答记录 |
| Garage（S3） | `garage/garage:3900`，bucket `exam-assets`，只有 ClusterIP | 页面图、裁剪图、听力音频、原始 PDF |
| GitOps | homelab 仓库 `k8s/helm/manifests/` + ArgoCD | 清单的真相源在那里，本仓库的 `deploy/k8s/` 只是参照 |

```
Cloudflare Tunnel → Cilium Gateway → exam-website (1 副本) ──▶ apps-pg   (动态凭据，48h 轮换，Reloader 重启)
   exam.meirong.dev                   │  initContainer: node migrate.mjs ──▶ Garage（鉴权后由应用转发，学生拿不到直链）
                                      └─ 进程内缓存：试卷视图 / 资源字节 / 已发布集合
```

> ☠️ **不要用本机的 `aws` CLI，也不要在本机起 S3 来处理素材。** 素材受版权保护，只能放在 homelab 集群里的服务上。
> 对集群的操作一律显式写 `--context k3s-homelab`：本机 kubeconfig 里还有真实的 AWS EKS 上下文。

## 1. 验证状态

| 项 | 状态 | 怎么验证的 |
|---|---|---|
| 单元测试（183 个）、类型检查、lint | ✅ | `pnpm test` / `pnpm typecheck` / `pnpm lint` |
| 端到端（11 个，真实浏览器） | ✅ | `pnpm test:e2e`，含学生作答全流程、发布/取消发布、资源缓存头与 304 |
| 镜像构建（arm64，原生） | ✅ | `docker build .`；构建期守卫保证镜像里没有试卷数据和源码 |
| 镜像冒烟（迁移两次、非 root + 只读根文件系统、探针、登录门禁、数据库中断后自动恢复） | ✅ arm64 | `scripts/smoke-image.sh <镜像>`，用的是一次性、无真实数据的 PostgreSQL 容器 |
| S3 后端对真实 Garage v2.6.0（读写、404、分页、超过 1000 个对象的批量删除） | ✅ | 在本机一次性 Garage 上跑过（**早于"只用集群服务"的要求**，已清理）；集群里的 Garage 还没验证，见 §4 第 6 步 |
| 镜像构建（amd64） | ✅ 模拟构建 | OrbStack 里用 `--platform linux/amd64` 模拟构建通过（镜像架构 amd64，构建期守卫通过）；**冒烟只在 arm64 跑过**，原生 amd64 由 CI 构建 |
| GitHub Actions（`ci.yml`、`image.yml`） | ⚠️ 只做了静态检查 | actionlint 通过；**还没有真正跑过**，首次 push 才会知道 arm64 runner、ghcr 权限是否可用 |
| 集群内：Vault 动态凭据、ExternalSecret、HTTPRoute、Garage 凭据 | ❌ 未验证 | 需要先做 §4 的集群侧准备 |

## 2. 缓存策略（多个学生做同一份卷子）

核心判断：**同一份卷子，所有学生看到的内容完全一样，而且已发布的卷子不能编辑**（编辑器拒绝，要先取消发布）。所以内容缓存的失效点很少：发布、取消发布、管理员编辑。

| 层 | 缓存什么 | 失效 |
|---|---|---|
| 服务端进程内 | 已发布试卷的学生视图（`src/attempts/view.ts` 生成，**不含答案**，深度冻结） | 发布/取消发布/编辑时立即清空；另有 5 分钟 TTL 兜底。草稿永不缓存 |
| 服务端进程内 | "有已发布试卷的 test slug 集合"（资源授权用，替代每张图一次查库） | 同上；30 秒 TTL |
| 服务端进程内 | 裁剪图、音频的字节（`ASSET_CACHE_MB`，默认 64，0 关闭；10 分钟 TTL，超过 8MB 的文件不缓存） | 本进程写入/删除时失效 |
| 服务端 | 并发请求合并：一个班同时打开同一份卷子 = 1 次查库、每张图 1 次存储读取 | — |
| 浏览器（私有缓存） | `/api/assets/*`：`Cache-Control: private, max-age=3600` + `ETag`，过期后条件请求返回 304、不传内容 | — |
| 边缘（Cloudflare） | 只有 `/_next/static/*`（带哈希的 JS/CSS，`public, immutable`，Cloudflare 按扩展名默认就缓存） | 文件名带哈希，无需失效 |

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
- **发新版本** = 改 homelab 仓库里清单的镜像 pin（`sha-<commit>@sha256:<digest>`，两处：initContainer 和主容器）→ push → 等同步。Image Updater 已退役，镜像出了新版不会自动上线。
- **回滚** = `git revert` 那次提交并 push。数据库迁移只增不减，回滚镜像前先确认新版没有带不兼容的迁移。
- **为什么不是一个指向本仓库的 Application**：`AppProject.sourceRepos` 是白名单且不受 GitOps 管，指向应用仓库每次都要带外手工 apply；本仓库还是私有的。所以本仓库的 `deploy/k8s/` 只是参照，真相源在 homelab 仓库。
- **顺序陷阱**：ArgoCD 同步前 Vault 里必须已有 `secret/homelab/exam-website`（ExternalSecret 取不到值就一直 NotReady，Pod 卡在 `CreateContainerConfigError`，Application 常驻 Degraded）。所以下面先做集群准备（第 2–4 步），最后才提交清单。`personal-services` 和 `gateway` 是两个 Application，路由可能先于 Service 落地，首次部署后要检查 `ResolvedRefs`（第 6 步）。

## 4. 部署步骤

下面标 **[集群]** 的会改共享状态，由你执行或明确让我执行。`homelab/` 指 `~/projects/homelab`。

1. **镜像**：合入后 `image` workflow 构建并推到 `ghcr.io/meirongdev/exam-website`。首次推送后到 Package settings 把包设为 Public（和其他 meirongdev 镜像一致；镜像里只有代码，没有试卷数据），或者给集群配 `imagePullSecret`。job summary 会打印要钉的整行 `…:sha-<commit>@sha256:<index digest>`。
2. **[集群] Garage bucket 与 key**（先确认 layout 已就绪：`garage status`、`garage layout show`；homelab 里引用的 `docs/runbooks/garage-s3.md` 目前还不存在）：
   ```bash
   G="kubectl --context k3s-homelab -n garage exec deploy/garage -- /garage"
   $G bucket create exam-assets
   $G key create exam-app          # 输出里有 Key ID 和 Secret key，只显示这一次
   $G bucket allow --read --write --owner exam-assets --key exam-app
   ```
3. **[集群] Vault**：口令走 stdin/heredoc，不进命令行参数（Tetragon 会把 argv 送进 Loki）。
   ```bash
   export VAULT_ADDR=https://vault.meirong.dev     # 先 `just vault login`
   vault kv put secret/homelab/exam-website - <<EOF
   {"auth_secret":"$(openssl rand -base64 48)","admin_password":"<管理员密码>","s3_access_key_id":"<上一步的 Key ID>","s3_secret_access_key":"<上一步的 Secret key>"}
   EOF
   ```
4. **[集群] 数据库租户 `exam`**：按 `homelab/docs/decisions/shared-postgres-platform.md`「加租户」四步和 `vault-dynamic-db-credentials.md` 做：
   - `k8s/helm/manifests/databases/apps-pg.yaml` 的 initdb 里加 `create_tenant exam`（属主组 `exam`，NOLOGIN）+ 在活实例上手工建同样的角色/库 + `REVOKE CONNECT ON DATABASE exam FROM PUBLIC` + `GRANT exam TO vault WITH ADMIN TRUE, INHERIT FALSE, SET FALSE`；
   - `vault/terraform/database.tf`：`homelab_pg_roles` 加 `"exam" = "exam"`，`homelab_db_consumers` 加 `"exam" = { namespace = "personal-services", db_role = "exam" }`，然后 `just vault plan` → `just vault apply`；
   - `backup/overlays/homelab/backup-script.yaml` 加 `pg_dump exam` 一段，并给 `backup_reader` 授 `CONNECT`。**漏了这步是静默不备份**，CI 查不出来。
5. **清单（提交给 ArgoCD）**：把 `deploy/k8s/exam-website.yaml` 复制为 `homelab/k8s/helm/manifests/personal-services/exam-website.yaml`，`deploy/k8s/route-exam-website.yaml` 复制为 `homelab/k8s/helm/manifests/gateway/route-exam-website.yaml`；把两处镜像占位符换成第 1 步的 pin（域名已定为 `exam.meirong.dev`，不用改）。kubeconform 会跳过 CRD，所以提交前建议再做一次服务端 dry-run（不会创建任何东西）：`kubectl --context k3s-homelab apply --server-side --dry-run=server -f <文件>`。然后 `just check`，通过后提交（homelab 的约定：Conventional Commits，不加 `Co-Authored-By`，没被要求不 push）。push 之后 ArgoCD 在 3 分钟内同步。
6. **验收**（全部显式写 `--context`；以下只读，不改集群）：
   ```bash
   kubectl --context oracle-k3s -n argocd get applications personal-services gateway    # Synced + Healthy
   C="kubectl --context k3s-homelab -n personal-services"
   $C rollout status deploy/exam-website
   $C get httproute exam-website -o jsonpath='{.status.parents[0].conditions}'          # Accepted 与 ResolvedRefs 都要 True（路由先于 Service 落地时 ResolvedRefs 会是 False，按 add-service runbook 碰一下路由）
   curl -sS -o /dev/null -w '%{http_code}\n' https://exam.meirong.dev/api/health         # 200
   # S3 读写检查（只写 _s3check/ 下的临时对象并清掉）：
   kubectl --context k3s-homelab -n garage port-forward svc/garage 3900:3900 &
   S3_ENDPOINT=http://127.0.0.1:3900 S3_BUCKET=exam-assets S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… pnpm s3:check
   ```
7. homepage 卡片与 Uptime Kuma 监控各加一条（`homelab/docs/runbooks/add-service.md` 步骤 5、6）。

## 5. 数据迁移（你另外做，这里只记约束）

- **只能写 homelab 的 Garage 和 `apps-pg`**，不要用本机 `aws`。
- **素材**：S3 key 就是 `.data/assets` 下的相对路径（`tests/<slug>/pages/p1.png`、`tests/<slug>/crops/…`），原样上传即可，库里的路径不用改。当前是 728 个文件，上传后数对象数。原始 PDF/音频建议放 `originals/<slug>/…`：学生路由只放行 `tests/<slug>/(crops|audio)/…`，`originals/` 永远不会被学生读到。
- **数据库**：先让 `migrate` initContainer 建好表结构（部署一次即可），再只灌数据：外键顺序 `tests → assets/papers → parts → items`；灌完把各表的 serial 序列 `setval` 到 `max(id)`，否则下一次插入会撞主键。库里现在没有学生和作答记录（迁移前先 `pnpm db:counts` 确认 `students/attempts/responses` 都是 0）。临时凭据登录即 `SET ROLE exam`，灌进去的数据属主就是 `exam`。
- **核对**：各表行数和本地一致；`pnpm s3:check` 通过；管理员后台能看到全部试卷，随便打开一份已发布的卷子，图片正常。

## 6. 迁移完成后的仓库清理

**现在不要删。** 仓库里提交的 `.data/` 和 `materials/` 在迁移核对完成之前是唯一的完整副本。等你说"部署、S3、数据迁移都完成了"之后，我先逐项核对下面的放行条件，再列出将要删除的文件让你确认，然后才动手。

放行条件（全部满足）：

1. 线上能用：`https://exam.meirong.dev/api/health` 返回 200，学生能登录，打开已发布的卷子图片正常（图片来自 Garage）。
2. 素材一致：Garage 里 `tests/` 下的对象数与本地 `.data/assets` 文件数相同（728），`pnpm s3:check` 通过。
3. 数据库一致：线上 `tests/papers/parts/items/assets` 各表行数与本地快照一致。
4. 原始 PDF/音频（它们**不在 git 里**，只在本机和微盘）已上传到 Garage。
5. Garage 卷已纳入 restic 夜备，且至少成功跑过一次；`apps-pg` 的 `exam` 库在备份脚本里。

候选删除清单（届时逐项确认，不是现在的决定）：

| 内容 | 说明 |
|---|---|
| `.data/pglite/`、`.data/assets/` | 约 160MB 的数据库快照和页面图，已在线上 |
| `materials/*/{test,key,manifest}.json` | 结构化题目和答案键的本地副本。库才是真相源，留着只会过期。注意：删了就没有 `pnpm ingest --document` / `sync-keys` 的离线重导入路径，需要你决定是否保留 |
| `.gitignore` 里"有意入库"的放行规则、pre-commit 里 `COMMIT_DATA` 与 `.data` 的守卫、`scripts/db-counts.ts` | 数据不再入库后就没有用了 |
| `docs/local-dev.md` 的"clone 后直接跑"、`README.md` 与 `AGENTS.md` 里"数据随仓库提交"的段落、`materials/README.md` | 要同步改成"用 `pnpm demo` 的合成数据本地开发" |

**删文件不会把它们从 git 历史里删掉**：已提交的版权素材仍在历史和 GitHub 上。要真正清除需要 `git filter-repo` 加 force-push，并让所有克隆重新拉取，这是对外可见且不可逆的操作，必须单独征得同意，不会顺带做。
