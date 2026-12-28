# Monk × Pi Harness (`monk-pi`)

> **开箱即用 · 零配置 · 极速高性价比终端 Coding Agent**  
> 将 [Monk](https://monk.party/) 的 OpenAI Chat Completions 融合模型（支付宝 ¥30 / 30 天，或 Stripe $5 / 30 天，教育邮箱 9 折 · 1M 上下文 · Agent 原生适配）与 [Pi](https://github.com/earendil-works/pi) 的极速灵活终端 Agent 架构深度结合。

---

## 💡 为什么需要 Monk-Pi？

- **极低门槛**：官方旗舰模型价格高昂且易受网络限制。Monk 融合顶尖 Flash 模型，提供 100 万 Token 上下文与 Agent 原生工具调用能力。付费 Key（`sk-monk-*`）可调用月卡融合模型 `monk`、`monk-fast`、`monk-coding`，以及 Monk Pro 按量旗舰池 `monk-opus`（Claude Opus 5.5）、`monk-astra`（ChatGPT Astra）、`monk-neon`（Google Gemini Neon）。
- **零配置接入**：彻底告别繁琐的手写 `models.json` 和 `compat` 参数配置。首次启动自动完成密钥检验、动态同步 `/me/api/pro/public` 实时模型与计价并注入环境。协议锁定 OpenAI Chat Completions，不会走 Anthropic 预设。
- **专为编码调优**：预置代码主力模型（`monk-coding`）、极速推理模型（`monk-fast`）、质量优先默认模型（`monk`）以及 Monk Pro 三款旗舰按量模型（`monk-opus`、`monk-astra`、`monk-neon`；原 `monk-free` 已于 2026-12-27 下线），并自动应用最佳 `max_tokens` 与角色兼容补丁。
- **完全兼容原生 Pi**：保留 Pi 原生的所有命令行参数、会话管理、TUI 快捷键和插件生态。

---

## 🚀 快速开始

### 1. 快速安装与运行

#### 方式 A：纯免安装直接运行 (推荐)
无需全局安装任何环境，直接通过 `npx` 启动：
```bash
npx monk-pi
```

#### 方式 B：使用 Homebrew 安装 (macOS / Linux 首选)
Homebrew 会**自动帮你处理并安装 Node.js 依赖**（完全无需担心电脑缺少环境）：
```bash
brew install yaoleifly/tap/monk-pi
```

#### 方式 C：通过 npm / pnpm / bun 全局安装
```bash
npm install -g monk-pi
# 或者使用 bun (最快)
bun add -g monk-pi
```

需要 **Node.js 22.19+**（随 Pi 1.12 运行时）。Homebrew 安装会自动处理 Node 依赖。

安装完成后，在任意项目目录下直接输入（已支持超短别名 `mp`）：
```bash
mp
# 或者
monk-pi
```

首次运行会自动弹出智能向导：
- **已有 Key**：直接粘贴即可瞬间完成校验并保存。
- **尚未订阅**：支持**一键回车自动唤起浏览器**打开 [monk.party](https://monk.party) 订阅月卡，网页生成 Key 后直接无缝切回终端粘贴！
- 随后即刻进入极速编码交互终端。

---

## 🛠️ 常用使用场景

### 1. 日常交互式编程

```bash
# 直接进入交互式编码 Agent (推荐使用超短别名 mp)
mp
# 或者标准命令
monk-pi

# 带着初始任务进入
mp "重构当前目录下的鉴权模块，补充单元测试"

# 恢复上一轮历史会话
mp continue (或 mp -c)

# 可视化浏览并挑选以往历史任务恢复
mp -r (或 mp resume)
```

### 2. 命令行单次执行 (Print Mode)

```bash
# 检查依赖并直接输出结果后退出
monk-pi -p "解释当前 package.json 的依赖版本"

# 审查 Git 改动
monk-pi -p "检查 git diff，给出简洁的 commit message"
```

### 3. 指定临时模型

```bash
# 使用极速模型进行轻量提问
monk-pi --model monk-fast "这行正则是什么意思？"

# 使用综合质量优先模型
monk-pi --model monk "帮我设计一套分布式系统的架构方案"

# 使用 Monk Pro 旗舰模型（需先在用户中心给 Monk Pro 钱包充值）
monk-pi --model monk-opus "攻坚这个分布式一致性问题"
monk-pi --model monk-astra "完成复杂架构推演"
monk-pi --model monk-neon "分析这份超长日志"
```

---

## 🧰 专属管理命令

### 终端 CLI 指令
| 命令 | 说明 |
| :--- | :--- |
| `mp update` (或 `upgrade`) | **一键检查并升级**：自动识别 Homebrew / npm / bun / pnpm 并自动升级至最新版本 |
| `monk-pi run <命令>` (或 `mp run`) | **监控运行命令**，报错时自动捕获日志并提示一键呼叫 AI 代码自愈 (Auto-Fix) |
| `monk-pi resume` (或 `mp -r`) | 可视化交互式浏览历史会话列表，带相对时间和摘要快速恢复 (断点续写) |
| `monk-pi login` (或 `auth`) | 交互式配置或更新 Monk API Key，并自动同步至 Pi |
| `monk-pi status` (或 `check`) | 通过 `GET /v1/me` 与 `/me/api/pro/public` 检测延迟、月卡剩余天数、Monk Pro 钱包与实时报价、15m 模型健康度 |
| `monk-pi model [name]` | 按需求切换默认主力模型（含 `monk-opus` / `monk-astra` / `monk-neon`；选 Pro 模型时自动检查钱包余额） |
| `monk-pi doctor` | 一键诊断 Node、Pi 运行时、配置文件（自动同步实时 Pro 模型与计价）、网络、月卡与 Pro 钱包状态 |
| `monk-pi skill [ls\|search\|info\|add\|rm\|sync]` | 管理 [Monk Skill](https://monk.party/skill/)：默认装入 `~/.pi/agent/skills`（`-p` 装入 `.pi/skills`），全局 lock 记录在 `~/.monk-pi/skills-lock.json`；付费与自建 Skill 自动走 `sk-monk-*` 鉴权 |

### TUI 内部 Slash 指令
在交互式编码过程中，随时输入对应指令即可呼出 Monk 专属能力：
- **/undo** (或 **/回退**)：一键撤销上一次 AI 对文件的所有修改，恢复修改文件并自动删除新建文件（安全感拉满！）
- **/commit** [说明]：自动检查 Git 暂存与改动，按 Conventional Commits 规范生成地道中文 Commit 并自动提交
- **/review** [路径]：对当前 Git 改动或指定源代码文件进行四维度（缺陷/性能/架构/重构片段）专业中文代码审查
- **/tips**：查看 Monk-Pi 精选实用极客技巧清单，随时查阅进阶用法
- **/monk**：呼出图形化快捷控制菜单（包含撤销改动、切模型、测速、用量查询等）
- **/monk model**：在当前会话中秒级免重启切换主力模型 (`monk-coding` / `monk-fast` / `monk` / `monk-opus` / `monk-astra` / `monk-neon`)
- **/monk cn** (或 `/monk prompt`)：一键开启/关闭中文工程精炼系统提示词（零客套·行动优先）
- **/monk ping**：实时测试当前 Monk API 连接与端到端延迟
- **/monk account**：通过 `/v1/me` 查询月卡剩余天数、Monk Pro 钱包余额（低余额提醒）与充值入口
- **/skills**（或 **/monk skill**）：浏览、搜索并安装 Monk 商店 Skill（不占用 Pi 原生 `/skill:<name>`），装好后 `/reload` 生效

---

## 🛠️ 命令报错一键自愈 (Auto-Fix on Error)

日常开发中最繁琐的痛点就是“编译挂了 / 跑测试挂了，得复制报错去问 AI”。Monk-Pi 提供了零摩擦的包装运行命令：

```bash
# 监控任何本地命令运行
monk-pi run "npm run build"
monk-pi run "npm test"
monk-pi run "cargo check"
monk-pi run "go test ./..."
```

- **命令成功 (exit 0)**：正常透传输出并退出，零额外打扰。
- **命令报错 (exit != 0)**：自动捕获 stderr 与异常堆栈，在终端无缝弹出自愈向导：
  ```text
  ✖ 命令执行失败 (退出码: 1 · 耗时 2.4s)

  ? 检测到命令报错，请选择 Monk 介入处理方式:
  ❯ 1. 呼叫 Monk 分析报错并自动修复代码 (一键自愈 Auto-Fix · 推荐)
    2. 进入交互式终端协助排查 (带入报错日志)
    3. 忽略并直接退出终端
  ```
- **选第 1 项**：AI 自动读取报错涉及的源码文件、分析根因、自动精准编辑修复，并**重新在后台跑一遍命令验证**，整个过程无需复制粘贴一个字符！

---

告别面对空白输入框与闪烁光标“不知道该问什么”的迷茫感：
- **项目画像智能感知**：首次启动或新会话打开时，自动识别当前技术栈（如 `Vue 3 技术栈`、`Next.js 全栈`、`Go 后端应用` 等）及 Git 状态。
- **推荐指令导流**：自动在输入框上方挂载轻量导航气泡，提醒最相关的指令建议（如 `@diff`、`/commit`、`/undo`）。
- **极客小技巧轮播**：每次启动轮播展示一条高价值技巧，帮助开发者自然掌握进阶工作流。
- **优雅自退**：用户一旦开始输入或发出第一条指令，首屏导航气泡便会**优雅自动退场**，还你 100% 纯净的对话空间！

---

---

## 🔮 上下文魔术引用 (@diff, @recent, @git, @staged)

为了彻底消灭繁琐的“切屏敲命令、复制代码、再切回粘贴”操作，Monk-Pi 提供了原生自动补全与即时展开的**上下文魔术宏**：

| 上下文宏 | 自动提取内容 | 推荐场景 |
| :--- | :--- | :--- |
| **`@diff`** | 自动提取当前 Git 工作区与暂存区的所有未提交改动 | `"帮我检查 @diff 看看有没有潜在 bug"` |
| **`@staged`** | 自动提取当前 Git 暂存区改动 (`git diff --staged`) | `"针对 @staged 写一份规范的提交说明"` |
| **`@recent`** | 自动提取最近修改过的项目源文件列表 | `"基于 @recent 里的模块梳理更新日志"` |
| **`@git`** | 自动提取当前 Git 分支、变动状态与最近 3 条提交记录 | `"根据 @git 看看接下来该合哪个分支"` |

> 💡 **自动补全支持**：在输入框中只要敲 `@`，就会自动弹出浮动建议，支持方向键选择或继续输入过滤。提交给 AI 时会自动原地无缝展开并投喂给 Monk 模型！

---

## 🛡️ 智能文件快照与 /undo 一键回退 (Safety First)

AI 改代码最怕“改崩了”、“改乱了却记不得改了哪几个文件”。Monk-Pi 引入了**轮次级文件快照守护机制**：
- **无感快照**：每当 AI 准备调用 `edit` 或 `write` 修改或新建文件时，自动在内存栈留存该文件在当轮改动前的原始状态（即使项目未初始化 Git 仓库也能完美运行）。
- **改动后情境式提示**：AI 只要在当轮实质修改或新建了文件，轮次结束时会自动在屏幕弹出贴心提示：
  `ℹ 已修改 src/auth.ts · 如需撤销可随时输入 /undo 一键还原`
  让新手用户第一次使用就拥有满满的安全感！
- **一键回退**：输入 `/undo` 时，AI 自动展示本轮受影响的文件列表，确认后**秒级恢复修改文件、清理新建垃圾文件**。
- **状态可视化**：底部状态栏会动态呈现 `[可撤销: n]` 徽章，让开发者拥有 100% 的掌控感与安全感。

---

---

## 🇨🇳 中文工程交互规范与提示词强化

为了彻底消除海外 AI 工具常见的“中英混杂”、“翻译腔”以及冗长的客套废话，Monk-Pi 默认注入了专为中国程序员研发的**中文工程人设规范**：
- **零客套废话**：严禁“好的”、“没问题”、“收到”、“接下来我将为您……”等填充词，直奔主题。
- **行动优先 (Action First)**：遇到需要查阅、修改或测试的任务，直接调起 `read/edit/write/bash` 工具，不在调用前长篇大论。
- **术语规范**：变量、函数、参数、Git 命令与标准名词保留英文，逻辑分析与注释采用干练自然中文。
- **随时可控**：会话中随时输入 `/monk cn` 即可一键开启或还原。

---

## 🎨 原生 TUI 状态栏与上下文溢出自动恢复

Monk-Pi 自动为 Pi 部署原生扩展 (`~/.pi/agent/extensions/monk.ts`)：
1. **底部状态栏 (Footer Status)**：实时显示当前激活的 Monk 模型、1M 上下文标识以及 Turn 轮次状态。
2. **上下文溢出自动恢复 (Compaction Recovery)**：在超长代码重构会话中，智能拦截 Monk 上游的 Token/Context 溢出异常，自动标准化为 Pi 识别的溢出信号，**无感触发智能压缩与自动重试**，杜绝会话意外中断。

---

## ⚙️ 自动注入的 Pi 最佳配置

`monk-pi` 会在 `~/.pi/agent/models.json` 中安全注入以下经深度调优的配置，不会覆盖您原有的其他自定义 Provider：

```json
{
  "providers": {
    "monk": {
      "name": "Monk",
      "baseUrl": "https://monk.party/v1",
      "api": "openai-completions",
      "apiKey": "$MONK_API_KEY",
      "compat": {
        "supportsDeveloperRole": false,
        "maxTokensField": "max_tokens",
        "requiresToolResultName": true
      },
      "models": [
        {
          "id": "monk-coding",
          "name": "Monk Coding (代码主力 - 推荐)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 64000
        },
        {
          "id": "monk-fast",
          "name": "Monk Fast (极速推理)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 64000
        },
        {
          "id": "monk",
          "name": "Monk (质量优先)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 64000
        },
        {
          "id": "monk-opus",
          "name": "Monk Opus (Claude Opus 5.5 · Pro 按量)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 64000
        },
        {
          "id": "monk-astra",
          "name": "Monk Astra (ChatGPT Astra · Pro 按量)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 64000
        },
        {
          "id": "monk-neon",
          "name": "Monk Neon (Google Gemini Neon · Pro 按量)",
          "reasoning": true,
          "contextWindow": 1000000,
          "maxTokens": 64000
        }
      ]
    }
  }
}
```

六个模型都声明了文本与图像输入（OpenAI `image_url`）。Monk Pro 模型（`monk-opus` / `monk-astra` / `monk-neon`）需先在[用户中心 Pro 钱包](https://monk.party/me/#pro)充值，否则返回 402；客户端会在 `login`、`status`、`doctor`、`model` 时从 `https://monk.party/me/api/pro/public` 自动同步实时模型开关与 USD/1M 计价（`monk-opus` 默认 `$1.20 / $6.00 / cacheRead $0.10 / cacheWrite $1.50`）。原 `monk-free` 已于 2026-12-27 下线。Base URL 必须是 `https://monk.party/v1`，`api` 必须是 `openai-completions`。不要改成 Anthropic / DeepSeek 预设，也不要探测 `/anthropic/v1/messages`。

用量、剩余天数与限额在 [查询页](https://monk.party/account/) 用下单邮箱查看。页面不展示完整 API Key，请从购买邮件找回。

---

## 🗺️ 后续迭代规划 (Roadmap)

- [x] **Phase 1: 轻量脚手架与启动器**
  - [x] 交互式 Key 引导与实时有效性校验
  - [x] Pi 运行时环境检测与自动注入
  - [x] `status` / `doctor` / `model` 诊断指令
  - [x] 完整参数透传与 TTY 会话继承
- [x] **Phase 2: Monk 原生 Pi Extension**
  - [x] TUI 底部状态栏展示 Monk 状态与活跃模型
  - [x] 针对 Monk 代理的上游报错拦截与自动 Context Compaction 重试机制
  - [x] `/monk` 专属 Slash 快捷指令（秒切模型、测速与用量查询）
- [x] **Phase 3: 生态共建**
  - [x] 收录至 monk.party 首页推荐客户端（`npx monk-pi` / Homebrew）

---

## 🩺 连不上时先看这里

- 未带 Key 访问 `https://monk.party/v1` 返回 401，这是预期行为。付费 Key 只能调用 `monk`、`monk-fast`、`monk-coding` 及 Monk Pro 池 `monk-opus`、`monk-astra`、`monk-neon`（Pro 需钱包余额；原 `monk-free` 已下线）；填写 `gpt-4o` / `claude-*` / `deepseek-chat` 会 404。
- `both_paths_failed`（OpenAI 200、Anthropic 404）是客户端同时探测了两套协议。Monk 没有 `/anthropic/v1/messages`，把协议锁定为 OpenAI 即可。
- 429 请遵守响应里的 `Retry-After` 再重试，这是共享池限流，不是服务宕机。
- 超长工具历史或过大的 `max_tokens` 偶发上游 400 时，缩短上下文或去掉过大的 `max_tokens`。这类 400 不一定会自动换上游。
- 仍有问题？去 [monk.party/try/](https://monk.party/try/) 在线自检并一键提交带诊断信息的反馈；或发邮件至 support@monk.party（自动诊断并回邮）；TG 用户可直接找 [@monk_feedback_bot](https://t.me/monk_feedback_bot)。

## 🔗 MONK 宇宙 · 相关项目

- [monk.party](https://monk.party/) — OpenAI 兼容融合 API 总站：[月卡 ¥30/30 天](https://monk.party/) · [Monk Pro](https://monk.party/pro/)（Claude Opus 5.5 / ChatGPT Astra / Gemini Neon 按量）· [在线试用](https://monk.party/try/) · [用户中心](https://monk.party/me/#pro)
- [monk-bar](https://github.com/yaoleifly/monk-bar) — macOS 菜单栏：邮箱验证码登录看全部订阅与 Pro 钱包
- [monk-harness](https://github.com/yaoleifly/monk-harness) — DeepSeek Harness 发行版，浏览器 Agent 默认走 Monk
- [homebrew-tap](https://github.com/yaoleifly/homebrew-tap) — `brew install yaoleifly/tap/monk-pi`
- [帮助中心](https://monk.party/help/) · [接码](https://monk.party/sms/) · [Gemini 激活](https://monk.party/gemini/) · [账号商店](https://monk.party/store/) · [3D 办公室](https://monk.party/office/3d/)

## 📄 开源许可

MIT License
