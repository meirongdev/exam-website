# exam-website

KET（A2 Key）练习题网站：老师把纸质试卷扫描识别成结构化题目，审核后发布；学生在网页上做题，提交后自动判分并查看解析。

- **怎么在本地直接跑起来**：[`docs/local-dev.md`](docs/local-dev.md)（clone 之后 `pnpm install && pnpm dev` 就能跑，试卷数据已随仓库提交）
- 系统设计、题型和数据模型：[`docs/system-design.md`](docs/system-design.md)
- 部署到 homelab k3s（镜像、ArgoCD 清单、Garage S3、缓存、数据迁移步骤）：[`deploy/README.md`](deploy/README.md)；线上域名 `exam.meirong.dev`
- 在这个仓库里工作的约定（含给 AI 代理的说明）：[`AGENTS.md`](AGENTS.md)

试卷是 Cambridge 的受版权保护资料。运行所需的数据（数据库快照、页面图、每套卷的 json）是**有意提交**的，所以这个仓库必须保持私有；原始 PDF 和音频不提交，任何数据都不要打进镜像（pre-commit hook 会拦截 PDF、音频，并且只有 `COMMIT_DATA=1` 才会提交数据库快照）。
