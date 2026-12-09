# 听力（Listening）方案：从答案键 PDF 到学生手机上播放

> 状态（2026-12-09）：**离线流水线已对 18 套真实卷子跑完**：18 套的听力原文已提取、与答案键核对、合成、质检（0 红），音频、字幕、原文已归档到 Garage 的 `archive/listening/`（§5.13）。`ket-test-1` 没有答案键 PDF，做不了。**还没有人逐字校对过原文，没有人听过成品，音色还是第一版默认值**；应用侧（第 1 期）已实现，**2026-12-09 随第 5 版部署，18 套（90 个 Part）已链接到各自的听力卷，18 份听力卷已发布，学生可以做**（见 [`release-log.md`](release-log.md) 第 5 版）；真机验证没做，线上没有用学生账号点过播放，没有人听过成品。流水线本身：`pnpm listening`（§5、§7），含字幕（WebVTT 和 SRT）、批量（`--all`）、`status`、`archive`（§5.12）。上游：[`system-design.md`](system-design.md)（§1 范围、§4 学生端的听力要求、§6 题型）。
> 已定：音频用 M2 上的 **Ming-3.0-tts（英式音色）合成**，用户听过样本，认为完全可以接受。
> 2026-12-08 的决定：**音频先在站外全部做好，存进 S3（Garage），站点只更新链接**；站点不接收上传。多人同时考试共用同一份音频，要靠缓存做到高效和低成本（§6.3）。读完应该能回答：每一步的输入输出是什么、在哪台机器上跑、出了错怎么发现、要你做什么。

## 1. 目标和范围

**目标**：让 18 套试卷的 Listening 能发布，学生在手机上做听力：考试模式贴近真考，练习模式可以回放。

**为什么要合成**：本机 20 套素材里一个音频文件都没有；改写前的完整历史（存档）里也没有音频和 PDF（我查过 1957 个出现过的路径）。但每套的答案键 PDF（`key.pdf`）里有**听力原文**，可以据此合成。

**不做**：服务端强制播放次数；自动解析时长；字幕同步；在线录音；云端 TTS（原文受版权保护，**只能发给自托管的模型**）；让应用自己在运行时合成音频（合成是离线的、一次性的，应用只存、只播）。

## 2. 现状

读代码核对过，没有在真机和线上跑过。**这是第 1 期之前的状态：缺的第 1–3 项第 1 期已解决（§6），第 4 项（没有音频、没有原文）仍然是，等第 0 期。**

**已有**：听力 Part 1–5 的题型（听音选图、听音填表、三选一、匹配）能导入、渲染、判分；答案可以用 `pnpm apply-key` 从答案键填入。每个 Part 可以绑一个音频（`parts.audio_asset`）；学生只能读已发布试卷的 `tests/<slug>/audio/*`；发布要求每个 Part 都有音频。学生端有播放器：考试模式一个按钮、最多两次；练习模式用浏览器自带控件。

**缺**

1. **没有办法把音频放进 Part**：审核页不能传，导入脚本不处理，`savePart` 没有音频字段。
2. **`/api/assets/*` 不支持 `Range`**，永远整文件返回 200。iOS Safari 对媒体要求服务器对 `Range` 回 206（[WebKit 的 bug 记录](https://bugs.webkit.org/show_bug.cgi?id=277621)），否则可能播不出来；各版本表现不一，也有人报告 200 反而能播。**没有在真机验证**，学生以手机为主，这是最大的风险。
3. **播放次数不可靠**：计数是组件局部状态，切换 Part 或刷新就归零；并且“两次”的假设与音频内容无关。
4. **没有听力原文**，也没有音频。原文在每套的 `key.pdf` 里（扫描图，无文字层，manifest 里写着“答案键和听力原文”），但这些 PDF 不在本机、存档、数据库、Garage 里，只在原始来源（manifest 记的是微盘和另一台机器的桌面）。数据库和 Garage 里只有试卷页，没有答案键页。

## 3. 全貌

```
 工作站（本机，离线，一次性）                                        homelab 集群                  学生
 ─────────────────────────────────────────────────────────       ──────────────────────        ───────
  key.pdf ──①提取──▶ script.json ──②校对──▶ check.md
          (自托管 VLM)  (带说话人的原文)     (原文 vs 答案键)
                           │
                     ③编排（纯函数）
                           ▼
                  plan/part-N.json   旁白、说话人、停顿、重复
                           │
                     ④合成 ──▶ M2 上的 Ming（逐句，有缓存）
                           ▼
                     ⑤拼接 + 后期（ffmpeg：放慢、响度、编码）
                           ▼
                  audio/part-1…5.mp3 ──⑥质检──▶ qa.md ──人工试听
                                       (M2 上的 ASR 逐句回转写)
                           │
                           ▼
              ⑦ pnpm attach-audio ───────────────▶  Garage（mp3，key 带内容哈希）
                                                  + parts.audio_asset（只是一个链接）
                                                              │
                                        发布（现有的发布闸）   ▼
                          /api/assets（先鉴权；内存缓存；Range；immutable）──▶ 播放器
```

所有“离线”的步骤都在工作站上，**不进镜像、不进应用**；镜像不增加任何依赖（ffmpeg 只在工作站上用）。应用不接收上传，只做三件事：按库里的链接、先鉴权、从缓存里把字节播出去。

## 4. 决定总表

| 决定 | 选择 | 理由 |
|---|---|---|
| 音频来源 | 用答案键里的听力原文，在 M2 上用 **Ming-3.0-tts** 合成 | 没有真实音频；用户听过，认为完全可以接受 |
| 在哪里合成 | 工作站上的离线脚本，直连 M2（tailnet） | LiteLLM 只代理了 Qwen3-TTS/ASR，没有 Ming（homelab 记录里“未评估、未纳管”），也不代理音色列表；合成是一次性的批处理，不值得为它改 homelab |
| 数据边界 | 原文和音频只在 `materials/`（被 git 忽略）和 Garage；提取原文用自托管的多模态模型；合成和质检用 M2 | 版权素材不出自托管环境；`pre-commit` 已拦截 `materials/` 和音频 |
| 文件粒度 | **一个 Part 一个 mp3**，重复和停顿拼进文件 | 学生每次只下载当前 Part；`audio_plays` 默认 1，不用猜音频里含不含重复 |
| 阶段的接口 | 每一阶段读上一阶段的文件、写自己的文件，都是 JSON 或 mp3；中间产物能人工检查和修改 | 出错能定位到阶段，能只重跑一段 |
| 幂等 | 每句合成结果按 `sha1(模型, 音色, 文本, 参数)` 缓存；重复播放用同一个缓存，不重新合成 | 重跑几乎免费；重复和考试里“把同一段录音再放一遍”一致 |
| 质检 | 自动关卡（原文与答案键对得上、每句 ASR 回转写、时长/响度）+ 人工试听 | ASR 只证明机器听得懂，自然度和口音只能靠人 |
| 进站 | **不上传。** `pnpm attach-audio` 从工作站把 mp3 存进 Garage，再更新 `parts.audio_asset`（按文件名里的 `part-N` 对应 Part） | 用户决定（2026-12-08）：先全部转好、存 S3、站点只更新链接。省掉上传表单、请求体上限和内存问题；和 `migrate-data`、`sync-keys` 是同一类运维命令，有现成的安全护栏（只允许回环/集群内地址） |
| 缓存 | key 带字节哈希 → 永远不变 → 浏览器 `immutable`、服务端内存不设短过期；每个音频 ≤ 8 MB 保证整份放内存 | 一个班同时考：每个 Part 1 次存储读取、每台设备下载 1 次；成本主要是出口带宽，不能用边缘缓存（版权，见 deploy/README §2） |
| 取舍 | 应用不转码、不切片、不解析时长 | 合成时就产出规格统一的 mp3，应用只做校验 |

## 5. 离线 pipeline

### 5.1 目录和产物

都在 `materials/<slug>/listening/` 下（被 git 忽略，不入库、不入镜像）：

```
materials/<slug>/
  source/key.pdf                 输入：用户提供
  test.json                      输入：已有，提供 Part 的说明、题型、题号
  key.json                       输入：已有，答案
  listening/
    script.json                  ① 提取出的原文（人工校对后是后续阶段的唯一来源，音频就是从它做的）
    transcript.txt               ① 同一份原文的纯文本，给人对着扫描件读（extract 和 plan 时由 script.json 重新生成）
    check.md                     ② 校对报告
    plan/part-1.json … part-5.json   ③ 编排结果（可重新生成）
    cache/<sha1>.mp3             ④ 逐句合成的缓存
    audio/part-1.mp3 … part-5.mp3    ⑤ 成品
    subtitles/part-N.vtt、part-N.srt ⑤ 每个 Part 的字幕：每句话的起止时间、说话人、原文（build 时由时间线生成）
    audio.json                   ⑤ 清单：时长、sha256、每个 cue 的起止时间和原文、模型、音色、参数
    qa.md                        ⑥ 质检报告
    archive.json                 ⑦ 最近一次 `archive --apply` 的回执（存到了哪、哪些文件）
```

### 5.2 配置和命令

环境变量（地址、模型名一律来自环境，代码里不写死；AGENTS.md 的规矩）：

| 变量 | 用途 |
|---|---|
| `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY` | ①②：提取原文、校对（已有，同 `pnpm ingest`） |
| `TTS_BASE_URL`、`TTS_MODEL`、`TTS_API_KEY`（可选） | ④ 和 audition：OpenAI 兼容的 `/audio/speech`；无默认值，必须显式设。`TTS_MODEL` 还参与缓存键，所以 `build`、`qa` 也要它 |
| `TTS_MODEL_SECONDARY`（可选） | 只在 `voices.json` 里有角色用 `"model": "secondary"` 时需要（例如另一个引擎的音色） |
| `ASR_BASE_URL`（默认同 `TTS_BASE_URL`）、`ASR_MODEL` | ⑥：`/audio/transcriptions` |
| `SELF_HOSTED_HOSTS`（可选） | 所有模型地址（LLM、TTS、ASR）必须是自己的主机：回环、私网、tailnet（100.64/10、`*.ts.net`）、`*.svc`、`.local`；别的主机要在这里显式列出，否则拒绝（原文受版权保护） |

还需要本机装有 `ffmpeg`（`brew install ffmpeg`）。这些脚本读 shell 环境变量，不读 `.env.local`。

命令（`pnpm listening <命令> --slug <slug>`，每个命令只读上一阶段的文件、只写自己的）：

| 命令 | 做什么 |
|---|---|
| `audition` | 试音（不需要 `--slug`，默认写到 `.data/listening-audition/`，`--out` 可改）：每个**角色**（旁白、f1、f2、m1、m2）按 `voices.json` 的设置（音色、放慢、变调、增益）做一个 `role-*.mp3`，和 `build` 做出来的一样；每个音色（含 `candidates`）再做一个原样的 `voice-*.mp3`；还有一份 `index.md`。文字是编的（旁白、对话、带电话/价格/日期/拼写的一句），经过 `normalizeForSpeech` |
| `extract` | ①：`key.pdf` → `script.json`（已存在则拒绝，要 `--force`，因为那份可能已经人工改过）。`--part N` 只重读一个 Part，替换进现有的 `script.json`，别的 Part 不动。结果只要过了 Zod 就存下来（让你能直接改），再按 `test.json` 做结构检查：有错误时退出码非 0 |
| `check` | ②：原文 vs 答案键 → `check.md`；有错误退出码非 0。`--no-model` 只做确定性检查（不调用模型） |
| `plan` | ③：→ `plan/part-N.json` |
| `synth` | ④：按 plan 合成，写缓存；可中断重跑 |
| `build` | ⑤：拼接、后期、编码 → `audio/`、`audio.json` |
| `qa` | ⑥：→ `qa.md`；有红色退出码非 0。`--no-asr` 只检查成品文件（识别服务不可用时）；`--force` 重新识别（否则按“识别模型 × 句子”缓存在 `qa-cache/`） |
| `all` | 依次 plan → synth → build → qa（`extract`、`check` 之间要人工校对，所以不并进去） |
| `archive` | ⑦：把音频、字幕、原文归档到对象存储（§5.12）。默认干跑，`--apply` 才写；目标只能是 homelab |
| `status` | 只读，不需要环境变量：列出每套有听力的卷子做到哪一步（`key.pdf`、原文、校对、编排、音频几/几个 Part、质检、归档），并列出还缺哪些 `key.pdf`（manifest 记的原文件名、sha256 前 12 位、来源文件夹） |

通用选项：`--part 3` 只处理某个 Part；`--force` 忽略缓存；`--dry-run` 只打印将要做什么。**批量**：`--slug a,b,c` 或 `--all`（所有有听力的卷子）会逐套运行同一个命令：这一套还没准备好（`extract` 没有 `key.pdf`、别的命令没有 `script.json`）就跳过并写明原因，一套失败不影响别的，最后汇总“几套完成、几套跳过、几套失败”，有失败退出码非 0。

### 5.3 试音（`audition`，只在开头做一次）

Ming 只有 3 个英文名的音色（`UK_Charlotte` 女、`UK_George` 男、`US_Emma` 女），另外 33 个中文名，没试过读英文；Qwen3-TTS 另有 `ryan`、`aiden`、`serena`、`vivian` 等。KET 听力有“两个同性别的人对话”和“旁白”，音色不够用。试音产出一张表：每个候选音色读同样的三句（一句旁白、一句对话、一句带数字），你听完选：

- **旁白**用哪个音色（必须和对话的音色区别开）。
- **女声两个**、**男声两个**分别用哪两个。可选办法：① 第二个人用 Qwen3 的音色（口音和音质不同）；② 同一个音色，对第二个人做音高和语速的后期处理；③ 接受同一段对话里口音不一致。
- 结果写进 `scripts/listening/voices.json`（音色配置，不是密钥）。每个角色：`voice`、`model`（`primary` 或 `secondary`）、`tempo`（放慢，0.5–1.5）、`pitch`（半音，±6）、`gainDb`。**现在的内容是起手猜测**（旁白 `UK_Charlotte`；f1 `US_Emma`；f2 `UK_Charlotte` 升 1 个半音；m1 `UK_George`；m2 `UK_George` 降 2 个半音；`tempo` 0.85–0.88），要靠听 `audition` 的文件来定。变调用 `asetrate` 再用 `atempo` 把速度补回去，所以不改变长度。
- `voices.json` 里角色的设置哈希（`voicesHash`）写进 `audio.json`；改了设置，`build` 会提醒别的 Part 还是旧的声音。

### 5.4 ① 提取原文（`extract`）

- **输入**：`source/key.pdf`。**输出**：`script.json`。
- **怎么做**：沿用 `pnpm apply-key` 的做法：`renderPdf` 把 PDF 渲染成图，交给自托管的多模态模型，输出过 Zod 校验（提示词放在 `src/listening/prompts/extract-script.md`，不散落在业务代码里；**一次一个 Part**：一个 Part 的长度能忠实抄下来，失败了可以单独重来，一个 Part 的错不会带到另一个）。
- **模型要做的**：只取听力原文的页（答案键和阅读部分跳过）；按 Part、按题（Part 1 每个对话是一个块；Part 2–5 是一整段）切开；每个说话人标出名字和**性别**（决定用哪个音色）；把“(pause)”之类的舞台提示去掉，把示例对话标成 `example: true`。
- **格式**（示例文字是编的，不是真实素材）：

```json
{
  "testNumber": 1,
  "parts": [
    { "number": 1, "structure": "per-question",
      "blocks": [
        { "question": 1, "example": false,
          "turns": [ { "speaker": "Woman", "gender": "f", "text": "Excuse me, where is the library?" },
                     { "speaker": "Man",   "gender": "m", "text": "It's next to the bank." } ] } ] },
    { "number": 2, "structure": "continuous",
      "blocks": [ { "question": null, "example": false,
                    "turns": [ { "speaker": "Man", "gender": "m", "text": "The tour starts at ten fifteen." } ] } ] }
  ]
}
```

- **不信任模型输出**：必须过 Zod，才会存下来；存下来之后马上按 `test.json` 做结构检查（Part 对得上、Part 1 这类每题一段的每题都有一段、有没有模型自己标的 `[unclear]`、同一个人性别前后矛盾），有错误就退出码非 0。**文件仍然会存**：这是给你改的草稿，不存的话你没法直接改。存完之后**你要核对**（听力原文里错一个词，音频就是错的；音频和答案键对不上，学生就会被误判，这是本项目最不能出的错）。

### 5.5 ② 校对（`check`）

目的：在花时间合成之前，发现“原文和答案键对不上”的错误。

- **确定性检查**：`gap_text`（Part 2）的每个答案，规范化后必须出现在该 Part 的原文里；每个 Part 的题数、说话人性别都齐。
- **模型检查**：Part 3、4、5（文字选项和匹配），把原文和题目（题干、选项来自 `test.json`）交给自托管的文本模型，让它**只根据原文**作答，和 `key.json` 比；不一致的题列出来。Part 1 是看图选择，文本模型看不到图，**不自动检查**，列在报告里让你听的时候重点核对。
- **输出** `check.md`：通过的、不一致的（附原文那一段）、没法自动检查的。有任何“不一致”，`check` 退出码非 0，要么改 `script.json`，要么确认是 `key.json` 的问题。

### 5.6 ③ 编排（`plan`，纯函数，没有 IO）

把 `script.json` 加上 `test.json` 里每个 Part 的说明和 `context`，展开成一串**有顺序的 cue**：旁白、说话、停顿。

**旁白**用我们自己写的英文模板（不是复制考试录音）：

| cue | 模板 |
|---|---|
| Part 开场 | `Part {n}.` + 该 Part 的 `context`（数据库里已有，例如“You will hear a man giving information about …”）+ `You will hear each conversation twice.`（Part 1）或 `You will hear the recording twice.`（Part 2–5） |
| 看题时间 | `You now have {s} seconds to look at Part {n}.`，然后停顿 `s` 秒 |
| 题号（只在 Part 1） | `Question {one…five}.` |
| 重复 | `Now listen again.` |
| 结束 | `That is the end of Part {n}.` |

**结构和停顿的默认值**（我只凭对 Cambridge 录音的印象定的，**试点时对照真实卷面和你的判断校准**，不要当成已验证）：

| 项 | 默认 |
|---|---|
| Part 1（`per-question`） | 每个对话：题号 → 对话 → 停顿 3 秒 → `Now listen again.` → 同一段对话 → 停顿 3 秒 |
| Part 2–5（`continuous`） | 整段 → 停顿 → `Now listen again.` → 同一整段 → 停顿 |
| 看题时间 | Part 1 5 秒，Part 2–5 各 20 秒 |
| 对话里说话人之间 | 0.5 秒 |
| `example: true` 的块 | 只播一遍，不重复 |
| Part 末尾 | 5 秒答题余量，再 2 秒静音收尾 |

所有数字集中在 `src/listening/plan.ts` 一个常量里，调的时候只改这里。

**文本规范化**（`normalizeForSpeech`，纯函数，表驱动测试）：TTS 最容易读错的地方。规则：

| 原文里 | 送去合成的 |
|---|---|
| `H-A-W-K-I-N-S`、`H A W K` | `H, A, W, K, I, N, S`（逗号让它逐个字母、带停顿） |
| 电话 `0795 231 846` | `oh seven nine five, two three one, eight four six`（按分组加逗号，`0` 读 `oh`） |
| `10.15`、`4:30` | `ten fifteen`、`four thirty` |
| `£4.50`、`50p` | `four pounds fifty`、`fifty pence` |
| `22nd March`、`March 22nd` | `the twenty-second of March`（保留说话人的说法） |
| 年份、序数、普通数字 | 转成英文单词 |
| `Mr`、`Dr`、`OK` | `Mister`、`Doctor`、`okay`（`St` 有歧义，不自动转，由质检发现） |
| 舞台提示 `[pause]`、`(laughs)` | 从文字里去掉；`pause` 转成静音 cue |

没有匹配的原样保留，由 ⑥ 的 ASR 回转写兜底发现。

**音色分配**：按 `voices.json`：旁白用旁白音色；每个块里的说话人按性别从池子里依次取音色；同一个块里同性别的第二个人取池子里的下一个；池子用完时按试音选定的办法（换引擎 / 变调 / 接受混口音）处理。**同一个说话人在同一个块里始终是同一个音色。**

### 5.7 ④ 合成（`synth`）

- 逐个 cue 调 M2 的 `/audio/speech`（`model`、`input`、`voice`、`response_format: mp3`），**串行**一次一个：M2 还给 Open Notebook 用，OMLX 会换入换出模型，不并发。
- 缓存键 `sha1(模型, 音色, 规范化后的文本, 参数)`；命中就不再请求。**重复播放的内容天然命中同一个缓存**。
- 每句检查：HTTP 非 200、超时、返回的音频时长不在“词数 ÷ 语速”的合理范围（太短疑似截断，太长疑似重复）→ 重试最多 2 次（合成有随机性，重试结果不同），仍不行就写进失败清单并让命令以非 0 退出。**不静默跳过。**
- 实测速度：145 词一次请求 13.7 秒，约 0.3 倍实时；一套听力（约 2000 词）十来分钟；18 套是几个小时，可以无人值守地跑。

### 5.8 ⑤ 拼接和后期（`build`）

- **拼接**：先把每个 cue 的 mp3 解码成 24 kHz 单声道 PCM，在 Node 里按时间线拼起来，静音就是零。这样时间线是精确的、可测试的（每个 cue 的起止时间写进 `audio.json`），也避开了直接拼 mp3 时 Xing 信息帧带来的解码警告（实验里见过）。
- **后期**（ffmpeg，参数在 `voices.json`）：每个 cue 先按角色放慢（`atempo`，合成语速实测 159–191 词/分钟，对 A2 偏快，具体倍数试点时听着定）；各句响度差约 7 dB，按说话人先做增益对齐；整个 Part 再做一次响度归一（`loudnorm`）。
- **编码**：mp3、单声道、24 kHz、约 64 kbps。一个 Part 约 0.5 MB/分钟，10 分钟约 5 MB。**每个 Part 不得超过 8 MB**（`attach-audio` 会拒绝）：这是服务端内存缓存的单文件上限，超过就每次请求都要去存储读整份。8 MB 约 17 分钟；真有更长的 Part，降码率或拆开，不要放宽上限。
- 输出 `audio/part-N.mp3` 和 `audio.json`。

### 5.9 ⑥ 质检（`qa`）

自动关卡（任何一个不过就在 `qa.md` 里标红，命令非 0 退出）：

1. **逐句 ASR 回转写**：把**每个 cue 的缓存 mp3** 单独送 M2 的 Qwen3-ASR，和规范化后的文本比，算词错率（数字、数字词先统一再比）。逐句而不是整个 Part：整段长音频是 ASR 已知的薄弱点（homelab 的评估里，别的 ASR 在 10 分钟音频上静默截断），一句一句不会触发。词错率 ≤ 10% 通过，10–30% 标黄让你听，> 30% 标红（多半是截断或读错）。ASR 和 Qwen3-TTS 是同一系列，可能偏宽松，所以它只做筛查。
2. **成品检查**（`checkBuiltPart`）：文件和 `audio.json` 里的 sha256 一致（build 之后没被改过）；是 mp3、不超过 8 MB；能被 ffmpeg 解码，解码后的长度和时间线相差不超过 1 秒；整体响度在 −19 LUFS ±2、真峰值不高于 −0.5 dBTP；**有人在说话的每一段里不能有超过 3 秒的静音**（合成模型卡住会留下“洞”）。原先写的“整个文件没有超过 10 秒的静音”不能用：计划里的看题时间本来就有 20 秒的静音，所以改成只查有人说话的片段。
3. **总时长**：把五个 Part 的总长（再加每个 Part 之间学生点“播放”的余量）和这套卷子的 `durationMin` 比，写在报告里（见 §6.6）。

`qa.md` 里还有一张**题号 → 时间戳**的表，让你试听时能直接跳到某一题。

**人工试听**：前三套每个 Part 都听；之后每套至少听一个 Part，加上所有被标黄、标红的 cue。你只需要判断：对不对、清不清楚、速度合不合适。

### 5.10 ⑦ 链接和发布（衔接应用侧，见 §6）

- 成品放在 `materials/<slug>/listening/audio/part-N.mp3`，运行 `pnpm attach-audio --slug <slug>`：默认干跑，列出每个 Part 对应的文件、将用的 key、问题；`--apply` 才写（先传 Garage 并读回比对，再在一个事务里改链接）。线上要经 `kubectl port-forward` 到集群里的 Garage 和 apps-pg，步骤见 `deploy/README.md` §5 末尾。**对线上写，每次都要你点头。**
- 链接好之后，在后台审核页每个听力 Part 下面有「听力录音」播放器，逐个听一遍再发布。
- 发布仍然走现有的发布闸（每个 Part 都有音频、答案都已确认）。**发布是改线上状态，每一套都要你点头。**

### 5.11 幂等、断点续跑、可重复

- 每个命令只读上一阶段的文件、写自己的；所有阶段都可以只重跑某个 Part。
- 中断（M2 离线、网络断了）后重跑，已缓存的句子不会重新合成。
- `audio.json` 记录模型、音色、`voices.json` 的哈希、规范化规则版本：以后换模型或改参数，能知道哪些音频该重做。
- 改规范化规则或旁白模板要升版本号（和写作 AI 预批的 `PROMPT_VERSION` 同样的做法）。

### 5.12 归档：音频、字幕、原文存进 S3（`archive`）

目的：成品不只在这台工作站上。**把一套卷子的音频、字幕、做它用的原文和参数完整存进对象存储**，以后换了机器、换了模型、要重新链接，都从这里取，不用重做。这和 `attach-audio` 是两件事：`attach-audio` 做的是学生播放的那一份（`tests/<slug>/audio/listening-part<N>-<哈希>.mp3`，改数据库里的链接）；归档不碰数据库，也不被站点使用。

**位置**：`archive/listening/<slug>/<日期>-<哈希前 8 位>/`，里面：

```
script.json  transcript.txt  audio.json  voices.json          原文、纯文本、清单、当时的音色设置
audio/part-N.mp3  subtitles/part-N.vtt  subtitles/part-N.srt   音频和字幕
check.md  qa.md                                                 报告（最近一次）
```

- **学生读不到**：站点的资源路由只让学生读已发布试卷的 `tests/<slug>/crops|audio/*`，`archive/` 开头的 key 一律拒绝（有测试）。这很重要：原文里有答案，字幕和 `transcript.txt` 不能放在学生能读的前缀下，所以字幕**不放**在 `tests/<slug>/audio/` 里。管理员经 `/api/assets/archive/...` 能读。
- **目录名带哈希**：哈希是全部固定内容（音频、字幕、原文、清单、音色设置）的指纹，所以同一套内容永远是同一个目录（重复归档什么都不做），内容变了是一个新目录，**从不覆盖旧的**。只有两份报告（`check.md`、`qa.md`）可以在已有目录里被更新，因为 `qa` 可以重跑。目录已存在但内容不同（被人手改过）就拒绝，什么都不写。
- **先核对再存**：每个 Part 的音频必须和 `audio.json` 里的 sha256 一致（build 之后被改过就拒绝）；每个文件写完读回比对；音色设置只在和 build 时一致才存（否则提示）；缺 `qa.md`、`qa.md` 比 `audio.json` 旧、原文里有的 Part 还没有音频，都会提醒。
- **不存**：`key.pdf`（受版权保护的扫描件，且本来就有来源）、`cache/`、`plan/`（都可以重新生成）。
- **护栏**：和 `attach-audio` 同一套（`nonHomelabTarget`）：`DATABASE_URL`、`S3_ENDPOINT` 的主机不是回环地址或集群内域名就拒绝；设了 `S3_BUCKET` 没设 `S3_ENDPOINT` 拒绝；都不设就写本地磁盘（开发用）。对线上写要经 `kubectl port-forward` 到集群里的 Garage（步骤见 `deploy/README.md` §5），**每次都要你点头**。用现有的桶，不新建桶或密钥。
- **回执**：`--apply` 成功后写 `listening/archive.json`（目录名、时间、存储、文件清单），`status` 据此显示“已归档”。

### 5.13 第一次批量运行（2026-12-09）：做法、结果、教训

**范围**：18 套（`ket10-test-1…10`、`ket-tests-11…16`、两套 A2 样卷）。`ket-test-1` 缺答案键，没做。`key.pdf` 取自 manifest 记的来源（另一台机器的桌面），sha256 与 manifest 逐个核对过；两套 A2 样卷的 PDF 是把答案键页、听力答案页和原文页用 `pdfunite` 合成的（10 页）。

**怎么连模型**（工作站，全部走回环）：LLM 用 `studio/main`（Studio，降级到 DGX，都是自托管），经 `kubectl --context k3s-homelab -n litellm port-forward svc/litellm 14000:4000`，`LLM_BASE_URL=http://127.0.0.1:14000/v1`。**`llm.meirong.dev` 不在自托管名单里，守卫会拒绝，没有放宽名单**。网关的 key 也能调云端模型，所以 `LLM_MODEL` 必须显式写成 `studio/main`。TTS、ASR 用 M2（`TTS_BASE_URL`、`ASR_BASE_URL` 都是 `http://100.89.15.120:8000/v1`，`TTS_MODEL=mlx-community__Ming-3.0-tts-0.5B-8bit`、`ASR_MODEL=mlx-community__Qwen3-ASR-1.7B-8bit`）。

**数据**：每套约 5 个 Part、100 句不同的话（约 1300 个词）；提取约 3 分钟一套，合成约 2.5 分钟，拼接加质检再约 2 分钟。成品每套 **20.0–21.0 分钟**（含 Part 之间 30 秒），试卷允许 30 分钟（A2 样卷 35 分钟），**够用，不需要可调的 `durationMin`**。每个 Part 1.3–2.4 MB，全部低于 8 MB。归档：18 套 × 21 个文件，约 154 MB，目录 `archive/listening/<slug>/2026-12-08-<哈希>/`，读回逐个比对通过，重复干跑全部是“已存在”。

**原文的核对用什么**：`check`（答案键对原文，加只看原文的模型答题）。人工对照扫描件核对了 `check` 报出的每一条，结论都是原文没读错，是核对规则或模型的问题：`a2-key-2020-sample` 第 10 题（录音说的是答案的口语短形式，答案键只印了书面长形式，官方样卷自己不一致）、`ket-tests-12` 第 25 题（模型联想错，答案键对）、`ket10-test-3` 第 8 题（日期以范围的形式说出）、`ket10-test-8` 第 9 题（价格说成“N pounds NN”）、`ket10-test-9` 第 20 题（模型答错，答案键对）。**这不等于逐字校对**：`check` 抓得到和答案有关的词，抓不到别处的读错。

**这次发现并修掉的流水线问题**（都先写了失败的测试）：

- `extract`：A2 for Schools 的 Part 3 输出超过 16000 token 被截断，调到 `LLM_MAX_TOKENS=32000` 重跑；原文里的 `[Fade]`（淡出的舞台提示）被模型标成 `[unclear]`，手工改成正常的一句。
- `check` 的误报（都是原文没错、规则不认）：冠词 “a” 和后面的单字母词被当成拼写连起来；没有货币符号的价格对不上 “N pounds NN”；电话号码里的 “double 8” 对不上数字；“half past / quarter to” 的时间对不上 `7.30` 这类写法；日期以范围说出；答案只是录音用词的长形式时，只给警告不给错误。
- `qa` 的误报：`alright` / `all right`、`tooth ache` / `toothache`、缩写展开（“what's” = “what is”）、重音和英美拼写（café/cafe、centre/center）、网址里的 “dot”。**反过来加了一条硬规则：否定词（not、no、never…）数量不一致一律红**，因为缩写展开后 “isn't” 与 “is a” 在短句里只差一个词，会被“短句错一个词算 ok”放过。`ket10-test-10` 有一句带 “isn't” 的短句，两次合成 ASR 都把否定听丢了，改成了 “is not”（改在 `script.json`）。
- **拼写里的 `double R`**：`ket10-test-6` Part 2 里一个要学生照着抄的拼写含 “A-double R”，合成后 ASR 两次听成 “A W R”（听起来像 double-u R），是整批里唯一一处学生要抄写的拼写被听岔。同样的 “double F”、“double L”（`ket-tests-12`、`ket10-test-4`）没问题，但规则要通用：**规范化把拼写里的 `-double X` 展开成重复字母**（`NORMALIZE_VERSION` 升到 2）；网址说成 “w w w dot 名字 dot com”（原来被读成 “www.cam”）。只有 5 句话的说法变了，缓存键是（模型、音色、实际说出的文字），其余缓存不受影响。重做后质检 0 红。

**还没做、要靠人的事**：没有人逐字校对过 `script.json`；没有人听过成品（尤其听含拼写的三处：`ket10-test-6` Part 2、`ket10-test-4`、`ket-tests-12`，以及质检里的黄色条目，多是人名和英美拼写）；音色是 `voices.json` 的第一版默认值，没有按你的耳朵选过（`.data/listening-audition/` 有试音样本）；`ket-tests-12` 的 `check.md` 里还留着那条已核实的误报。

## 6. 应用侧（第一期，已实现）

### 6.1 数据

`parts.audio_plays smallint not null default 1`（迁移 `0006_part_audio_plays`，只增不改，向后兼容）；Part 的 schema 和学生视图（`view.ts`）带上它。合成出的音频把重复拼进了文件，所以默认 1；真人录音（只放一遍的）链接时加 `--plays 2`。

### 6.2 链接音频：`pnpm attach-audio`

`src/content/attach-audio.ts`（`planAttach` 只读、`applyAttach` 写）+ `scripts/attach-audio.ts`。

- **不写就先把问题找全**：文件名里要有且只有一个 Part 编号（`part-1.mp3`）；Part 必须存在；一个 Part 只能一个文件；非空；≤ 8 MB；文件头是 MP3（`looksLikeMp3`，认 ID3 或 MPEG Layer III 帧头，拒绝 WAV、AAC、PDF）；听力卷必须是草稿。任何一条不过，一个文件都不写。
- **key 带哈希**：`tests/<slug>/audio/listening-part<N>-<sha256 前 12 位>.mp3`。同样的字节永远是同一个 key（重复运行不重传），不同的字节不会共用一个 key；已存在同名对象但字节不同时拒绝覆盖。
- **顺序**：传文件并读回比对 sha256 → 一个事务里改全部链接（`setPartAudios`，已发布的卷在事务里再拒绝一次）→ 默认**不删**被替换下来的旧文件（可能有学生还开着旧链接；`--delete-replaced` 才删，用的是新增的 `AssetStore.remove`）。
- **护栏**：`DATABASE_URL`、`S3_ENDPOINT` 的主机不是回环地址或集群内域名就拒绝（同 `migrate-data`）；设了 `S3_BUCKET` 没设 `S3_ENDPOINT` 拒绝；不设就写本地磁盘和 PGlite（开发用）。
- 不需要换镜像、重启：站点读到的就是库里的链接；草稿卷不在学生缓存里。

### 6.3 缓存与 Range

目标：同一份听力、几十个学生同时考，存储读取和出口带宽都尽量少。

| 层 | 做法 | 效果 |
|---|---|---|
| 对象存储 | key 带内容哈希，内容永远不变 | 换音频 = 新 key + 新链接，不存在“缓存里是旧的” |
| 服务端内存（`ByteCache`） | 每个音频 ≤ 8 MB，整份放内存；并发未命中合并成一次读取；带哈希的 key 不设 10 分钟过期（6 小时，实际靠最近最少使用淘汰） | 30 人同时点开同一个 Part：1 次 Garage 读取，其余都从内存回答；`Range` 切片也是从内存切 |
| 浏览器 | `Cache-Control: private, max-age=31536000, immutable`（只对带哈希的音频；图片仍是 `private, max-age=3600` + ETag） | 一台设备只下载一次；重做、练习里反复回放都不再发请求，连 304 都不用 |
| `Range` | `/api/assets/*` 支持单区间 `bytes=`（206、`Content-Range`、416，`Accept-Ranges: bytes`；`If-Range` 只认强 ETag；多区间或看不懂的头一律按整份 200）；**先鉴权再处理**，未登录带 `Range` 仍是 401 | iOS Safari 播音频要它；切片不重复下载整份 |
| 边缘（Cloudflare） | **不缓存**。版权素材每个请求都要过登录检查，边缘命中不回源 = 绕过鉴权（deploy/README §2） | 所以带宽成本不能靠边缘省，只能靠下面两条 |
| 字节本身 | 64 kbps 单声道（约 0.5 MB/分钟），一套听力 5 个 Part 合计约 25 MB 以内（**待试点实测**） | 30 人 × 25 MB ≈ 750 MB，一次，不是每次播放 |

内存：`ASSET_CACHE_MB=48` 能放下一套听力多一点；同时有三四套被考时会淘汰重读（读的是集群内 Garage，便宜），那时再调到 96（Pod 上限 640 Mi 够）。**没有做**：启动预热、预取下一个 Part、签名 URL 直连 Garage（Garage 不对外，学生拿不到存储直链是现有的版权规则）。

### 6.4 学生端播放规格（已实现）

| | 考试模式 | 练习模式 |
|---|---|---|
| 控件 | 只有一个「播放录音」按钮，没有进度条，没有暂停 | 浏览器自带控件（拖动、回放、暂停） |
| 次数 | 按 `parts.audio_plays`（默认 1） | 不限 |
| 计数 | 一次播放**播完**才算用掉一次；被打断（来电、另一个 Part 的录音抢占、刷新）不算；`play()` 被拒绝或文件加载失败时不扣，并提示“录音没能加载，请检查网络后再点一次” | — |
| 记在哪 | 浏览器 localStorage，按作答和 Part 记（`audio-plays.ts`）；刷新、切 Part 都不归零；**服务端不强制** | — |
| 播放中切 Part | 每个 Part 的 `<audio>` 一直挂在页面上（`ListeningAudio.tsx`），只是隐藏；录音继续播。开始播另一个 Part 的录音会先暂停正在播的 | 同左 |
| 开始 | 必须学生点按钮（iOS 不允许自动播放） | 同左 |
| 预加载 | 当前 Part `preload="auto"`，其余 `none` | 同左 |

“服务端不强制”的原因：这是学生自己的练习，没有要防的对象；强制要一张新表，不值得。“播完才算一次”是为了手机上的容错：被打断不该让学生白丢一次。

### 6.5 审核页和手册

审核页每个听力 Part 标题下：已链接的显示“听力录音 · 考试模式可播 N 次 · <文件名>”和 `<audio controls>`（`preload="none"`，点了才下载）；没有的显示“未关联音频”。发布前的问题提示 `no audio uploaded` 改为 `no audio linked`。手册：审核页说明和新增的“听力卷怎么配音频”写明音频不在后台上传、怎么确认；`BLOCKERS` 对照表同步（`content.test.ts` 会拦文字漂移）。

### 6.6 计时

听力卷的 `durationMin` 导入时默认 30 分钟（`extract.ts`），审核页没有地方改。合成音频总长在 ⑥ 里算得出来：如果“总长 + 余量”超过 30 分钟，就不够。**这取决于数据，不先做**：试点出来之后，如果不够，再加一个小字段（审核页的「发布」旁，只对未发布的卷子、可调 `durationMin`）；够就不加。

## 7. 代码位置

| 位置 | 内容 | 是否进应用 |
|---|---|---|
| `src/listening/schema.ts` | `ListeningScript` 的 Zod schema | 否 |
| `src/listening/normalize.ts` | `normalizeForSpeech`（纯函数） | 否 |
| `src/listening/plan.ts` | 编排：cue、旁白模板、停顿常量、音色分配（纯函数） | 否 |
| `src/listening/timeline.ts` | PCM 时间线拼接和 cue 起止时间 | 否 |
| `src/listening/qa.ts` | 词错率、规范化比较、关卡判定 | 否 |
| `src/listening/check.ts` | 原文 vs 答案键的确定性检查 | 否 |
| `src/tts/client.ts` | OpenAI 兼容的 `/audio/speech`、`/audio/transcriptions` 客户端：超时、重试、显式地址 | 否 |
| `src/listening/extract.ts`、`src/listening/prompts/{extract-script,answer-from-script}.md` | ① 的调用（一次一个 Part）和 ②用的提示词 | 否 |
| `src/listening/voices.ts` | 音色配置的 schema、`voicesHash`、缓存键 `cueCacheKey`、角色的 ffmpeg 滤镜（放慢和变调） | 否 |
| `src/tts/hosts.ts` | 只许自托管主机的守卫（`assertSelfHosted`，`SELF_HOSTED_HOSTS`） | 否 |
| `scripts/listening.ts` | 命令行：参数、从环境变量构造工具（模型客户端、ffmpeg）、分发 | 否 |
| `scripts/listening/commands.ts` | 每个命令一个函数，工具从参数传入（测试里用假的） | 否 |
| `scripts/listening/stages.ts` | ④ 合成（串行、缓存、重试）、⑤ 拼接（`buildPart`）、⑥ 逐句识别和成品检查 | 否 |
| `scripts/listening/subtitles.ts` | `transcript.txt` 和每个 Part 的 WebVTT / SRT（纯函数） | 否 |
| `scripts/listening/archive.ts` | ⑦ 归档：收集一套的文件并核对、算目录名、写入并读回（§5.12） | 否 |
| `scripts/listening/status.ts` | `status` 和批量时“这一套该不该跳过” | 否 |
| `scripts/listening/{ffmpeg,codec,layout,manifest,report,testkit}.ts`、`voices.json` | ffmpeg 封装（两遍 loudnorm、管道进出）、`Codec` 接口、目录布局、`audio.json` 的 schema、`check.md` / `qa.md` 渲染、测试用的假实现、音色配置 | 否 |
| `src/content/audio.ts`（`looksLikeMp3`、`audioKey`、`partNumberFromFilename`、`MAX_AUDIO_BYTES`）、`src/content/attach-audio.ts`、`scripts/attach-audio.ts` | 链接音频的纯函数、读写逻辑和命令行 | 否（只被命令行和测试引用，不进镜像） |
| `src/storage/range.ts`、`src/storage/store.ts`（`isImmutableKey`、`MAX_SERVED_ENTRY_BYTES`）、`byte-cache.ts`（单条目 TTL）、`assets.ts`、`s3-store.ts` / `fs-store.ts`（`remove`）、`src/app/api/assets/[...path]/route.ts` | 缓存与 Range | **是** |
| `src/db/schema.ts` + `drizzle/0006_*`、`src/schema/content.ts`、`src/content/repository.ts`（`setPartAudios`）、`src/attempts/view.ts` | 数据 | **是** |
| `src/features/student/{ListeningAudio.tsx,audio-plays.ts,Player.tsx,copy.ts}`、审核页、手册 | 学生端播放器、审核页试听、手册 | **是** |

应用里不引用 `src/listening`、`src/tts`，也不引用 `attach-audio` 和 `scripts/`，所以构建产物不变大；Dockerfile 的白名单清理照常。

## 8. 测试

没有任何真实试卷内容进测试（AGENTS.md）：全部用自己编的合成原文。

- **单元（vitest）**：`normalizeForSpeech`（上表每一行加边界）；`plan`（Part 1 和 Part 2–5 的 cue 顺序、`example` 只播一次、重复复用同一个 cue、停顿常量）；`timeline`（偏移量和总长，不需要 ffmpeg）；音色分配（同性别、池子用完）；`ListeningScript` 的 schema（缺性别、题数对不上）；`check`（Part 2 答案不在原文里）；词错率和数字统一；`looksLikeMp3`（ID3、帧头、WAV/AAC/PDF 被拒）；`audioKey`（同字节同 key、带哈希即 immutable）；`isImmutableKey`；Range 的解析（开区间、后缀、越界、多区间/乱写按整份）和 `If-Range`；`ByteCache` 单条目 TTL；`AssetStore.remove`（磁盘和 S3 假实现）；`planAttach`（找全所有问题、不写）、`applyAttach`（写入读回、重复运行不变、旧文件默认保留、不覆盖不同字节、已发布拒绝）；`audio_plays` 进学生视图；播放计数（`audio-plays.test.ts`）。
- **流水线（已实现，`src/listening/*.test.ts`、`src/tts/*.test.ts`、`scripts/listening/*.test.ts`）**：
  - 纯函数层：规范化、数字读法、编排（cue 顺序、`example` 只播一次、重复、停顿、同性别第三个人拒绝）、时间线（偏移、增益、去静音）、词错率、原文检查、提取（每次一个 Part、Part 号对不上就报错）、音色配置和缓存键、角色滤镜。
  - **假的 TTS/ASR**：`src/tts/client.ts` 用假的 `fetch` 测超时、重试、状态码、返回过短的音频、主机守卫。
  - **阶段（`stages.test.ts`、`commands.test.ts`）**：假的语音服务、识别服务和 `Codec`，不需要 ffmpeg。合成串行且只做一次、缓存命中不再请求、重试、失败如实报告不写文件；拼接的时间线和各声音的响度；缺录音就说缺哪句；超 8 MB 拒绝；识别的缓存；成品检查（sha、长度、洞、响度、不能解码）；整条 plan → synth → build → qa 的链、只重建一个 Part、换音色后旧条目作废、`all` 在第一个失败处停；`check` 和 `extract` 的各条路径（含 `--part` 替换、`[unclear]`、不覆盖手改过的 `script.json`）；`audition` 的文件。
  - **真实 ffmpeg（`ffmpeg.test.ts`）**：用生成的音频测编码（mp3、64 kbps、目标响度）、解码回来的长度和静音、放慢倍数、变调不变长、安静和响亮的输入被调到同一响度、对非音频的报错；**没装 ffmpeg 就整体跳过**。
  - **字幕、归档、状态（`subtitles.test.ts`、`status.test.ts`、`commands.test.ts`）**：时间戳（进位、逗号和点）、VTT 转义、SRT 的说话人前缀、没有文字的旧 `audio.json` 会拒绝；`plan` 写纯文本原文、`build` 为每个 Part 写字幕且条数等于说话片段数；归档：干跑不写、写了之后目录和文件齐全且字节一致、第二次什么都不做、报告变了只更新报告、内容变了是新目录、音频被改过就拒绝、已存的文件被篡改就拒绝覆盖、提醒缺报告和缺 Part；`status` 区分缺失/正确/被换过的 `key.pdf`、没有任何原文来源的卷子；`src/attempts/service.test.ts` 断言学生读不了 `archive/...`；`nonHomelabTarget`。
  - **端到端演示**：用编造的 3 个 Part（`materials/demo-listening/`，不入库）对着真实的 M2 和 ffmpeg 跑完全程，见 §9；归档写进一个临时本地目录。
- **e2e（Playwright，已实现 4 条，`tests/e2e/listening-audio.spec.ts`）**：种子里手工拼出静音 mp3（417 字节的 MPEG 帧，不需要 ffmpeg），用 `applyAttach` 链接。管理员在审核页看到 5 个 Part 的录音和次数、发布；学生拿到 206 切片、416、`immutable` 头，**未登录带 `Range`/`If-None-Match` 一律 401**；考试模式点播放、播完才扣次数、刷新和切 Part 不归零、播另一个 Part 会停掉当前的且不扣；练习模式是浏览器控件。Chromium 真的解码并播完了这些 mp3。
- **手册**：`content.test.ts` 照常覆盖新写进去的按钮名。

## 9. 分期和验收

| 期 | 内容 | 需要你 | 验收 |
|---|---|---|---|
| **0 试点** | 只做一套，只在本机：`audition`、`extract`、`check`、`plan`、`synth`、`build`、`qa`，不碰线上 | 一套 `key.pdf`；听试音选音色；核对原文；听五个 Part | 你听完说“可以”；原文与答案键 `check` 无不一致；`qa` 无红色；音色、旁白、停顿、语速的默认值定下来。**代码已写完，并用编造的文字对着真实 M2 跑通**（audition 8 个文件；3 个 Part 共 29 句，synth 29 秒、qa 15 秒；成品 mp3 24 kHz 单声道 64 kbps，−19.5 LUFS，最大 0.66 MB；`ffmpeg` 解码无警告）。**还没做**：真实答案键的 extract/check（需要 `key.pdf`）、听音选音色、试听校准停顿和语速 |
| **1 应用侧** | §6：迁移、`attach-audio`、缓存、Range、播放器、审核页试听、手册、测试；发布新版本 | 部署时同意（先迁移，再换镜像） | **代码和本地验证已完成**（单测 652 含离线流水线、e2e 22、build 通过）；**2026-12-09 已部署（第 5 版）：先迁移 `0006`，再换镜像**，线上没有出过问题（未登录行为已验证；管理员页和 Range 在线上未验证） |
| **1.5 真机验证** | 用 `attach-audio` 把试点音频链接到一份**草稿**听力卷，在 iPhone 和安卓手机上实际播放；核对计时 | 两部手机；同意改线上状态 | 两部手机能播、能在练习模式拖动、考试模式只播一次 |
| **2 批量** | 其余 17 套：提供 `key.pdf` → 提取 → 校对 → 合成 → 质检 → 试听 → `attach-audio` → 发布 | 每套核对原文、试听、点头发布 | 每套 `check`、`qa` 通过。**2026-12-09：提取、核对、合成、质检、归档已做完（18 套，§5.13）；`attach-audio` 也做完了（18 套 90 个 Part 链接到草稿卷，Garage 与库逐个一致）；18 份听力卷已于 2026-12-09 发布（你的决定，发布时还没有人听过）；试听、逐字校对没做** |
| **3 可选** | 交卷后显示听力原文 | 看值不值得 | 不建议现在做：原文会泄露答案，**不能进学生共享缓存里的视图**，要走交卷后才读的路径 |

第 0 期和第 1 期互不依赖，可以交替做；**第 1.5 期要等两者都有**。

## 10. 风险

| 风险 | 对策 |
|---|---|
| 原文里错一个词，音频就是错的，学生被误判 | ② 的校对和“原文对答案键”的检查；人工核对 `script.json`；试听 |
| iOS 播不出来（Range） | §6.3；1.5 期真机验证；上线前不对学生发布任何听力卷 |
| 音色不够，同性别的对话口音混杂 | 5.3 试音，选办法；可以接受的话就接受 |
| 旁白和停顿凭印象定，和真实考试有差距 | 默认值集中在一个常量；试点校准；你说了算 |
| M2 离线、OMLX 换入换出变慢；M2 还给 Open Notebook 用 | 串行、可断点续跑、不选在别人用的时候；缓存让重跑几乎免费 |
| Ming 是新模型，“未评估、未纳管”，将来可能被换掉 | 成品 mp3 已在 Garage，不依赖模型；`audio.json` 记了模型和参数，换了才知道哪些要重做 |
| 合成语速对 A2 偏快 | 后期放慢，倍数在试点定 |
| 一个班同时考，出口带宽和内存 | §6.3：immutable + 内存缓存 + 每音频 ≤ 8 MB；音频码率 64 kbps；实际体积试点后核对，必要时调 `ASSET_CACHE_MB` |
| 被替换的旧音频留在 Garage，越积越多 | 有意（可能有人还开着旧链接）；确认后用 `--delete-replaced`，或以后做一个清理未被引用文件的命令 |
| 总时长超过 30 分钟 | §6.6，看数据再定 |
| 合成音频是版权原文的再现 | 和现有素材同一类：只放自托管环境，只对登录的、已发布试卷的学生开放，不对外 |

## 11. 待确认

1. ~~哪一套做试点？~~ 已过：2026-12-09 直接批量做了 18 套（§5.13），`ket-test-1` 没有答案键 PDF，还缺。另外：`a2-key-2020-sample` 第 10 题答案键只收书面长形式、录音说的是口语短形式，**已在 2026-12-09 把短形式加进线上草稿卷的可接受答案**（见 `release-log.md` 第 5 版「部署后的数据修正」）。
2. **旁白和停顿的默认值**（§5.6）：我是凭印象定的。你手上有没有真实考试录音的片段，或者能口述一下实际的结构（Part 1 每个对话是连着放两遍，还是整段放完再放一遍）？没有的话，先用默认，试听后再调。
3. **试点之后如果总时长超过 30 分钟，加“可调 `durationMin`”可以吗？** 现在不加。
4. **第 1.5 期需要你的两部手机**（一部 iPhone，一部安卓），以及改线上状态的同意。
