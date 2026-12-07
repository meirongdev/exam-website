# 本地开发与演示

## 快速开始

仓库里**没有任何试卷数据**：Cambridge 的素材受版权保护，真实数据只放在 homelab 集群的数据库和对象存储里。本地开发和演示用自带的合成数据，不需要任何真实资料。

需要：git、Node.js 20.9 以上（已在 Node 26 上验证）、pnpm（版本见 `package.json` 的 `packageManager`，当前 12.26.0）。不需要数据库服务，也不需要模型。

```bash
git clone git@github.com:meirongdev/exam-website.git && cd exam-website
pnpm install
pnpm demo                                      # http://localhost:3000，打印账号；PORT=3100 pnpm demo 可改端口
```

`pnpm demo` 的详细说明见下面"方式一"。线上服务（真实试卷）在 `exam.meirong.dev`，部署见 [`deploy/README.md`](../deploy/README.md)。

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

2. `pnpm dev`，打开 http://localhost:3000/admin/login。数据库是嵌入式 PGlite，存放在 `.data/pglite`，图片和音频在 `.data/assets`；表结构首次访问时自动迁移，不需要手动执行 `pnpm db:migrate`（那是对生产 PostgreSQL 在部署前手动执行用的，见 `deploy/README.md`）。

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

## 本地数据放哪

`.data/`（PGlite 数据库、页面图、demo/e2e 数据）和 `materials/`（原始 PDF、音频、`test.json`、`key.json`）都被 git 忽略，pre-commit 一律拦截，**不要提交、推送，也不要打进镜像**。本地导入的试卷只是工作副本；要让线上用上，用 `pnpm migrate-data` 迁进 homelab 的数据库和 Garage（步骤和校验见 [`deploy/README.md`](../deploy/README.md) §5）。PGlite 的空目录问题由 `src/db/pglite-dirs.ts` 处理（有回归测试），不要手工处理。

**原始 PDF 和音频**需要带到别的机器（比如要重新识别、重新裁图）时，单独打包：

```bash
mkdir -p .data/bundles
tar -czf .data/bundles/exam-materials.tar.gz --exclude='materials/README.md' materials   # 原始 PDF、test.json、key.json 等（约 160 MB）
(cd .data/bundles && shasum -a 256 *.tar.gz > SHA256SUMS)                               # 拷贝后用 shasum -a 256 -c SHA256SUMS 校验
```

在目标机器的仓库根目录 `tar -xzf exam-materials.tar.gz` 即可。`.data/bundles/` 已被 git 忽略；包只能放在你自己的机器和存储上，**不要提交、推送，也不要打进镜像**。

## 常用命令

```bash
pnpm typecheck && pnpm lint && pnpm test   # 提交前的基本检查
pnpm test:e2e                              # 端到端；用 .data/e2e 和 3200 端口，会自己建库
```

## 常见问题

- **端口被占用**：`PORT=3100 pnpm demo`，或 `PORT=3100 pnpm dev`。
- **数据库被占用 / 打不开**：PGlite 是单进程的。`pnpm dev`、`pnpm ingest` 不能同时运行；`pnpm demo` 和 `pnpm test:e2e` 各用自己的目录（`.data/demo`、`.data/e2e`），不会和 `pnpm dev` 抢同一个库，但两个开发服务器要用不同端口。
- **想清空本地数据**：停掉服务后删除 `.data/pglite`（和 `.data/assets`）。本地导入的试卷需要重新 `pnpm ingest`；线上的数据不受影响。
- **学生登录提示"账号已暂时锁定"**：连续输错 5 次密码会锁 15 分钟。管理员在 `/admin/students` 点"解除锁定"或重置密码即可。
- **学生看不到试卷**：试卷必须在后台发布；发布前所有答案必须是已确认状态（见上）。
- **报 `AUTH_SECRET must be set`**：`.env.local` 里缺 `AUTH_SECRET`，或不足 32 个字符。
