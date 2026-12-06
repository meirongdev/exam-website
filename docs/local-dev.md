# 本地开发与演示

## 快速开始：直接跑起当前服务

"当前服务" = 本仓库的代码 + 一份数据包。数据包里是已经识别入库的试卷（Cambridge 版权素材，所以**不在 git 里**，要单独拿到）：目前 16 套阅读写作卷已发布，学生可以做；听力卷因为还没有音频，保持草稿。

需要：git、Node.js 20.9 以上（已在 Node 26 上验证）、pnpm（版本见 `package.json` 的 `packageManager`，当前 12.26.0）。不需要数据库服务，也不需要模型。

```bash
git clone git@github.com:meirongdev/exam-website.git && cd exam-website
pnpm install
tar -xzf /path/to/exam-runtime-data.tar.gz     # 在仓库根目录解压，得到 .data/pglite 和 .data/assets
printf 'ADMIN_PASSWORD=自己设一个\nAUTH_SECRET=%s\n' "$(openssl rand -base64 48)" > .env.local
pnpm dev                                       # http://localhost:3000，首次打开页面要编译几秒
```

然后：

1. 打开 http://localhost:3000/admin/login，用 `ADMIN_PASSWORD` 登录，能看到所有已入库的试卷。
2. 数据包里**没有学生账号**：在 `/admin/students` 创建一个（用户名、姓名、初始密码至少 6 位）。
3. 学生在 http://localhost:3000/login 登录，就能看到已发布的试卷，可以考试、练习、交卷看成绩。

几点说明：

- 换端口：`PORT=3100 pnpm dev`。
- 数据库是内嵌的 PGlite（目录 `.data/pglite`），**同一时间只能有一个进程使用**：要导入试卷或套用答案键，先停掉 `pnpm dev`。
- 数据包里没有密码和密钥，`.env.local` 每台机器自己建（已被 git 忽略）。
- 没有数据包、只想看看效果：用 `pnpm demo`（见下面"方式一"），它自带合成数据，不需要任何真实资料。
- 数据包怎么打、怎么更新：见下面"制作和更新数据包"。生产部署见 [`system-design.md`](system-design.md) §6.1。

## 准备（开发者）

- Node.js 20.9 以上（Next.js 16 的要求）、pnpm（版本见 `package.json` 的 `packageManager`）。
- `pnpm install`（会通过 `prepare` 启用 `.githooks/` 里的 git hooks）
- `brew install gitleaks`：pre-commit 用它扫描暂存内容里的密钥，没装的话 hook 会拒绝提交。

## 方式一：演示（不需要任何真实资料）

```bash
pnpm demo              # 默认 3000 端口；PORT=3100 pnpm demo 可改端口
```

用合成数据建一个临时库（`.data/demo/`，**每次启动都会重建**，不影响 `.data/pglite` 里的真实数据），然后启动开发服务器。启动时会打印地址和账号：

| 角色 | 地址 | 账号 |
|---|---|---|
| 学生 | `/login` | `e2e-student` / `student-pass` |
| 管理员 | `/admin/login` | `demo-admin` |

里面有两份试卷：**E2E Student Test**（已发布，学生能做）和 **E2E Sample Test**（草稿，管理员可以审核、确认答案、发布、取消发布）。题目是自制的，不含任何受版权保护的内容；标题里的 "E2E" 是因为和端到端测试共用同一份种子（`tests/e2e/seed.ts`）。

可以试的流程：

- 学生：考试模式（整卷倒计时，示例卷 30 分钟）、练习模式（选 Part，逐 Part 检查答案）、刷新后答案仍在、交卷看成绩、"只重做错题"。
- 管理员：`/admin` 审核题目；`/admin/students` 创建学生、重置密码、停用、解除锁定。

## 方式二：用真实资料

1. 创建 `.env.local`（已被 git 忽略），参考 `.env.example`：

   ```bash
   ADMIN_PASSWORD=自己设一个
   AUTH_SECRET=$(openssl rand -base64 48)   # 至少 32 个字符
   ```

2. `pnpm dev`，打开 http://localhost:3000/admin/login。数据库是嵌入式 PGlite，存放在 `.data/pglite`，图片和音频在 `.data/assets`；表结构首次访问时自动迁移，不需要手动执行 `pnpm db:migrate`（那是生产环境 initContainer 用的）。

3. 导入试卷（先停掉 `pnpm dev`，PGlite 同一时间只允许一个进程使用）。PDF 放在 `materials/<slug>/source/` 下，细节见 [`materials/README.md`](../materials/README.md)。

   识别需要一个 OpenAI 兼容的多模态模型端点（例如自托管的 Qwen-VL）。这些变量从 **shell 环境**读取，脚本不会读 `.env.local`：

   ```bash
   export LLM_BASE_URL=http://<host>:<port>/v1
   export LLM_MODEL=<支持图片的模型名>
   export LLM_API_KEY=<可选>
   ```

   已经有 `test.json` 时加 `--document` 即可，不需要模型。

   ```bash
   pnpm ingest --pdf materials/<slug>/source/test.pdf --slug <slug> --title "<标题>"
   ```

4. 套用答案键（每套卷子带 `key.pdf` 时）：先用模型读出印刷答案键并写进 `test.json`，再把答案同步进已导入的试卷（**不会重导**，管理员已确认过的题不动）。同样先停掉 `pnpm dev`：

   ```bash
   pnpm apply-key --document materials/<slug>/test.json --key materials/<slug>/source/key.pdf
   pnpm sync-keys                      # 只预览会改什么
   pnpm sync-keys --write --publish    # 写入，并发布没有阻塞项的试卷
   ```

   答案键与 AI 建议不一致的题会被标记待复核，该试卷保持草稿，直到管理员在后台确认。没有答案键的题，AI 给出的只是"建议答案"，**必须逐题确认后才能发布**；听力没有音频时无法发布。

5. 重新 `pnpm dev`，在管理后台审核标记过的题。

6. 在 `/admin/students` 创建学生账号，学生用 `/login` 登录，只能看到已发布的试卷。

## 制作和更新数据包

试卷内容是 Cambridge 的受版权保护资料，**不进 git**，换机器时用单独的压缩包带过去（解压和运行见上面的"快速开始"）。

在有数据的机器上打包。先停掉 `pnpm dev`（PGlite 是单进程的），数据有变化后重新打一次：

```bash
mkdir -p .data/bundles
tar -czf .data/bundles/exam-runtime-data.tar.gz .data/pglite .data/assets          # 数据库 + 页面图/裁图/音频：解压即可运行（约 100 MB）
tar -czf .data/bundles/exam-materials.tar.gz --exclude='materials/README.md' materials   # 可选：原始 PDF、test.json、key.json，用于重新导入（约 160 MB）
(cd .data/bundles && shasum -a 256 *.tar.gz > SHA256SUMS)                           # 拷贝后用 shasum -a 256 -c SHA256SUMS 校验
```

注意：

- 包里没有密码、密钥和学生账号（当前真实库本来也没有学生）。
- 数据库是 PGlite 的目录格式，依赖 `pnpm-lock.yaml` 里锁定的 `@electric-sql/pglite` 版本，所以目标机器要用仓库里的 lockfile 安装（`pnpm install` 默认就是）。
- 包只能放在你自己的机器和存储上，**不要提交、推送，也不要打进镜像**。`.data/bundles/` 已被 git 忽略；pre-commit 还会拦截 `.data/`、`materials/` 和 PDF。

## 常用命令

```bash
pnpm typecheck && pnpm lint && pnpm test   # 提交前的基本检查
pnpm test:e2e                              # 端到端；用 .data/e2e 和 3200 端口，会自己建库
```

## 常见问题

- **端口被占用**：`PORT=3100 pnpm demo`，或 `PORT=3100 pnpm dev`。
- **数据库被占用 / 打不开**：PGlite 是单进程的。`pnpm dev`、`pnpm ingest` 不能同时运行；`pnpm demo` 和 `pnpm test:e2e` 各用自己的目录（`.data/demo`、`.data/e2e`），不会和 `pnpm dev` 抢同一个库，但两个开发服务器要用不同端口。
- **想清空本地数据**：停掉服务后删除 `.data/pglite`（和 `.data/assets`）。导入的试卷需要重新 `pnpm ingest`。
- **学生登录提示"账号已暂时锁定"**：连续输错 5 次密码会锁 15 分钟。管理员在 `/admin/students` 点"解除锁定"或重置密码即可。
- **学生看不到试卷**：试卷必须在后台发布；发布前所有答案必须是已确认状态（见上）。
- **报 `AUTH_SECRET must be set`**：`.env.local` 里缺 `AUTH_SECRET`，或不足 32 个字符。
