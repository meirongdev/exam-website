# exam-website

KET（A2 Key）练习题网站：老师把纸质试卷扫描识别成结构化题目，审核后发布；学生在网页上做题，提交后自动判分并查看解析。

- **怎么在本地跑起来**：[`docs/local-dev.md`](docs/local-dev.md)（`pnpm install && pnpm demo`，用自带的合成数据，不需要任何真实资料）
- **系统架构、模块设计、数据模型与 ADR**：[`docs/architecture.md`](docs/architecture.md)（当前实现的权威架构文档；早期立项草案与 KET 题型对照见 [`docs/system-design.md`](docs/system-design.md)）
- 每个部署版本的变更和部署步骤：[`docs/release-log.md`](docs/release-log.md)
- 部署到 homelab k3s（镜像、ArgoCD 清单、Garage S3、缓存、数据迁移步骤）：[`deploy/README.md`](deploy/README.md)；线上域名 `exam.meirong.dev`
- 在这个仓库里工作的约定（含给 AI 代理的说明）：[`AGENTS.md`](AGENTS.md)

试卷是 Cambridge 的受版权保护资料，**仓库里没有任何试卷数据**：真实数据只放在 homelab 集群的数据库和对象存储里，本地演示和测试用自制的合成数据。pre-commit hook 会拦截 `.data/`、`materials/`（除 README）、PDF、音频和 `.env*`，任何数据都不要打进镜像。
