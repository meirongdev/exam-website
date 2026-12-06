# exam-website

KET（A2 Key）练习题网站：老师把纸质试卷扫描识别成结构化题目，审核后发布；学生在网页上做题，提交后自动判分并查看解析。

- **怎么在本地直接跑起来**：[`docs/local-dev.md`](docs/local-dev.md)（代码来自本仓库，试卷数据用单独的数据包，不在 git 里）
- 系统设计、题型和数据模型：[`docs/system-design.md`](docs/system-design.md)
- 在这个仓库里工作的约定（含给 AI 代理的说明）：[`AGENTS.md`](AGENTS.md)

试卷是 Cambridge 的受版权保护资料：`materials/`、`.data/`、PDF 和音频永远不要提交、推送或打进镜像（pre-commit hook 会拦截）。
