import fs from "node:fs";
import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  InputEvent,
  ToolCallEvent,
} from "@earendil-works/pi-coding-agent";

const MONK_MODELS = [
  { id: "monk-coding", label: "monk-coding (代码主力 - 推荐 · 深度工具调用)", billing: "monthly" as const },
  { id: "monk-fast", label: "monk-fast (极速推理 · 快速问答与轻量任务)", billing: "monthly" as const },
  { id: "monk", label: "monk (质量优先 · 默认融合模型)", billing: "monthly" as const },
  { id: "monk-opus", label: "monk-opus (Claude Opus 5.5 · Monk Pro 按量)", billing: "pro" as const },
  { id: "monk-astra", label: "monk-astra (ChatGPT Astra · Monk Pro 按量)", billing: "pro" as const },
  { id: "monk-neon", label: "monk-neon (Google Gemini Neon · Monk Pro 按量)", billing: "pro" as const },
];

export const PRO_TIPS = [
  "在输入框输入 @diff 即可秒级把当前未提交改动带入分析",
  "输入 /commit 可按 Conventional Commits 规范自动生成中文提交",
  "AI 改乱了代码不用慌，随时输入 /undo 或 /回退 瞬间一键复原",
  "输入 /review 可从缺陷、性能、架构四个维度对代码进行深度审查",
  "输入 /monk 可呼出图形化控制台，秒级免重启切换主力模型",
  "输入 @recent 快速提取最近变动的项目核心源文件列表",
  "输入 /monk cn 随时切换中文工程精炼模式（零客套·行动优先）",
  "终端输入 monk-pi -r 可视化恢复以往任意历史任务断点续写",
];

export const OVERFLOW_PATTERNS = [
  /context[_ ]length[_ ]exceeded/i,
  /context window exceeds limit/i,
  /exceeds the context window/i,
  /exceeds (?:the )?(?:model'?s )?maximum context length/i,
  /exceed.*context/i,
  /prompt (?:is )?too long/i,
  /prompt exceeds max length/i,
  /request_too_large/i,
  /request.*too large/i,
  /input token count.*exceeds the maximum/i,
  /maximum context length is \d+ tokens/i,
  /range of input length should be/i,
  /too large for model with \d+ maximum context length/i,
  /the input \(\d+ tokens\) is longer than the model'?s context length/i,
  /model_context_window_exceeded/i,
];

/** 429 / 限流不是上下文溢出，不能改写成 compaction 信号。 */
export const NON_OVERFLOW_PATTERNS = [
  /rate limit/i,
  /too many requests/i,
  /\b429\b/,
  /retry-after/i,
  /throttl/i,
];

export function isMonkContextOverflow(errorMessage: string): boolean {
  if (!errorMessage || errorMessage.includes("context_length_exceeded")) return false;
  if (NON_OVERFLOW_PATTERNS.some((pattern) => pattern.test(errorMessage))) return false;
  return OVERFLOW_PATTERNS.some((pattern) => pattern.test(errorMessage));
}

export const CHINESE_ENGINEERING_PROMPT = `
# 中文工程交互规范 (Monk Chinese Engineering Persona)
1. 语言表达准则：
   - 全程使用干练、专业、自然的中文进行沟通与技术分析。
   - 严禁任何形式的客套与铺垫废话（严禁输出诸如“好的”、“没问题”、“收到”、“接下来我将……”、“这是一个很好的问题”等无意义填充词）。
   - 代码中的标识符、类名、函数名、库名、Git 命令、参数选项及业界通用技术名词（如 JWT、Promise、Hook、WebSocket、Props 等）保持英文原貌，切勿生硬翻译。
2. 任务执行准则 (Action First)：
   - 行动先于解释。凡是需要阅读文件、修改代码或执行系统命令的场景，直接调用相应工具 (read / edit / write / bash)，禁止在调用工具前陈述冗余的操作计划。
   - 工具调用后，用最简练的一至两句话总结改动要点（明确指出修改了哪个模块、解决了什么问题），必要时提供验证命令（如测试或启动命令）。
3. 代码质量准则：
   - 严守既有代码库的代码风格与架构规范。
   - 修改代码必须精准微调，避免不必要的格式洗牌或整文件盲目重写。
   - 复杂算法或关键业务逻辑处增加简洁明了的中文行内注释。
`;

interface FileBackup {
  path: string;
  relativePath: string;
  existed: boolean;
  content?: string;
}

interface TurnCheckpoint {
  turnIndex: number;
  timestamp: number;
  files: Map<string, FileBackup>;
}

export default function monkExtension(pi: ExtensionAPI) {
  let turnCount = 0;
  let chinesePromptEnabled = true;

  // Undo Checkpoint Storage
  const undoStack: TurnCheckpoint[] = [];
  let currentTurnBackups = new Map<string, FileBackup>();

  function updateStatus(ctx: ExtensionContext) {
    if (!ctx.ui) return;
    const model = ctx.model;
    const isMonk = model?.provider === "monk";

    if (!isMonk) {
      ctx.ui.setStatus("monk", undefined);
      return;
    }

    const theme = ctx.ui.theme;
    const indicator = theme.fg("success", "●");
    const label = theme.fg("accent", `Monk: ${model.id}`);
    const cnBadge = chinesePromptEnabled ? theme.fg("dim", " [中]") : "";
    const undoBadge =
      undoStack.length > 0 ? theme.fg("warning", ` [可撤销:${undoStack.length}]`) : "";
    const meta = theme.fg("dim", " (1M ctx)");
    ctx.ui.setStatus("monk", `${indicator} ${label}${cnBadge}${undoBadge}${meta}`);
  }

  // 1. Lifecycle Events
  pi.on("session_start", async (_event, ctx) => {
    updateStatus(ctx);

    // Register Magic Context Macro Autocomplete (@diff, @recent, @git, @staged)
    try {
      if (ctx.ui && typeof ctx.ui.addAutocompleteProvider === "function") {
        ctx.ui.addAutocompleteProvider((current: any) => ({
          triggerCharacters: ["@"],
          async getSuggestions(lines: string[], cursorLine: number, cursorCol: number, options: any) {
            const line = lines[cursorLine] ?? "";
            const beforeCursor = line.slice(0, cursorCol);
            const match = beforeCursor.match(/(?:^|[ \t])@([a-zA-Z]*)$/);

            const macros = [
              { value: "@diff", label: "@diff", description: "当前未提交的 Git 改动代码 (Working Tree Diff)" },
              { value: "@staged", label: "@staged", description: "当前 Git 暂存区改动 (git diff --staged)" },
              { value: "@recent", label: "@recent", description: "最近修改过的相关项目文件列表" },
              { value: "@git", label: "@git", description: "当前 Git 分支状态与最新提交记录" },
            ];

            if (!match) {
              return current.getSuggestions(lines, cursorLine, cursorCol, options);
            }

            const query = match[1]?.toLowerCase() || "";
            const filtered = macros.filter((m) => m.value.slice(1).startsWith(query));

            const baseResult = await current.getSuggestions(lines, cursorLine, cursorCol, options);
            const baseItems = baseResult?.items || [];

            if (filtered.length > 0) {
              return {
                items: [...filtered, ...baseItems],
                prefix: `@${query}`,
              };
            }

            return baseResult;
          },
          applyCompletion(lines: string[], cursorLine: number, cursorCol: number, item: any, prefix: string) {
            return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
          },
          shouldTriggerFileCompletion(lines: string[], cursorLine: number, cursorCol: number) {
            return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
          },
        }));
      }
    } catch {
      // Ignore if autocomplete provider stacking is not supported
    }

    // Display Startup Smart Navigator Widget (Auto-dismisses on first prompt)
    if (ctx.ui && typeof ctx.ui.setWidget === "function") {
      try {
        const { stack, gitInfo } = await getProjectContext(pi);
        const randomTip = PRO_TIPS[Math.floor(Math.random() * PRO_TIPS.length)];
        const theme = ctx.ui.theme;

        const widgetLines = [
          theme.fg("accent", `⚡ Monk 极客导航 · ${stack} (${gitInfo})`),
          theme.fg("dim", "  推荐指令: @diff (改动) · /commit (自动提交) · /undo (一键撤销) · /tips"),
          theme.fg("warning", `  💡 技巧: ${randomTip}`),
        ];

        ctx.ui.setWidget("monk-starter", widgetLines, { placement: "aboveEditor" });
      } catch {
        // Ignore widget errors
      }
    }
  });

  pi.on("model_select", async (_event, ctx) => {
    updateStatus(ctx);
  });

  pi.on("turn_start", async (event, ctx) => {
    turnCount = event.turnIndex || turnCount + 1;
    currentTurnBackups = new Map<string, FileBackup>();

    // Clear starter widget once conversation starts to keep interface clean
    if (ctx.ui && typeof ctx.ui.setWidget === "function") {
      try {
        ctx.ui.setWidget("monk-starter", undefined);
      } catch {}
    }

    if (!ctx.ui) return;
    const model = ctx.model;
    if (model?.provider === "monk") {
      const theme = ctx.ui.theme;
      const spinner = theme.fg("warning", "▲");
      const label = theme.fg("accent", `Monk: ${model.id}`);
      const text = theme.fg("dim", ` [Turn ${turnCount}]`);
      ctx.ui.setStatus("monk", `${spinner} ${label}${text}`);
    }
  });

  pi.on("turn_end", async (_event, ctx) => {
    // If files were modified during this turn, save to undoStack
    if (currentTurnBackups.size > 0) {
      undoStack.push({
        turnIndex: turnCount,
        timestamp: Date.now(),
        files: new Map(currentTurnBackups),
      });

      if (undoStack.length > 10) {
        undoStack.shift();
      }

      // Contextual safety nudge: remind user /undo is available
      if (ctx.ui) {
        const count = currentTurnBackups.size;
        if (count === 1) {
          const [firstFile] = currentTurnBackups.values();
          ctx.ui.notify(
            `已修改 ${firstFile.relativePath} · 如需撤销可随时输入 /undo 一键还原`,
            "info"
          );
        } else {
          ctx.ui.notify(
            `已修改 ${count} 个文件 · 如需撤销可随时输入 /undo 一键还原`,
            "info"
          );
        }
      }
    }
    currentTurnBackups = new Map<string, FileBackup>();
    updateStatus(ctx);
  });

  // 2. Magic Context Macro Expansion (@diff, @recent, @git, @staged)
  pi.on("input", async (event: InputEvent, ctx: ExtensionContext) => {
    if (event.source === "extension") return { action: "continue" };

    let text = event.text || "";
    let modified = false;

    if (
      text.includes("@diff") ||
      text.includes("@staged") ||
      text.includes("@git") ||
      text.includes("@recent")
    ) {
      if (text.includes("@diff")) {
        const diffBlock = await getGitDiff(pi);
        text = text.replaceAll("@diff", diffBlock);
        modified = true;
      }

      if (text.includes("@staged")) {
        const stagedBlock = await getGitStagedDiff(pi);
        text = text.replaceAll("@staged", stagedBlock);
        modified = true;
      }

      if (text.includes("@git")) {
        const gitBlock = await getGitSummary(pi);
        text = text.replaceAll("@git", gitBlock);
        modified = true;
      }

      if (text.includes("@recent")) {
        const recentBlock = await getRecentFiles(pi);
        text = text.replaceAll("@recent", recentBlock);
        modified = true;
      }

      if (modified) {
        ctx.ui?.notify("已成功解析并展开上下文宏 (@diff / @recent / @git)", "info");
        return { action: "transform", text };
      }
    }
  });

  // 3. Intercept Tool Calls: File Pre-Snapshot for Undo
  pi.on("tool_call", async (event: ToolCallEvent) => {
    if (event.toolName === "edit" || event.toolName === "write") {
      const rawPath = (event.input as { path?: string })?.path;
      if (typeof rawPath === "string" && rawPath.trim()) {
        const absPath = path.resolve(process.cwd(), rawPath.trim());

        // Only backup the FIRST time a file is touched in the current turn
        if (!currentTurnBackups.has(absPath)) {
          const relPath = path.relative(process.cwd(), absPath);
          try {
            if (fs.existsSync(absPath)) {
              const content = fs.readFileSync(absPath, "utf-8");
              currentTurnBackups.set(absPath, {
                path: absPath,
                relativePath: relPath,
                existed: true,
                content,
              });
            } else {
              currentTurnBackups.set(absPath, {
                path: absPath,
                relativePath: relPath,
                existed: false,
              });
            }
          } catch {
            // Ignore read errors
          }
        }
      }
    }
  });

  // 4. Chinese Engineering System Prompt Injection
  pi.on("before_agent_start", async (event, ctx) => {
    if (!chinesePromptEnabled) return;
    const model = ctx.model;
    const isMonk = model && model.provider === "monk";
    if (!isMonk) return;

    const currentPrompt = event.systemPrompt || "";
    if (!currentPrompt.includes("中文工程交互规范")) {
      return {
        systemPrompt: `${currentPrompt}\n\n${CHINESE_ENGINEERING_PROMPT.trim()}`,
      };
    }
  });

  // 5. Intelligent Context Overflow & Compaction Recovery
  pi.on("message_end", async (event, ctx) => {
    const message = event.message;
    if (!message || message.role !== "assistant") return;
    if (message.stopReason !== "error") return;

    const isMonk = message.provider === "monk" || ctx.model?.provider === "monk";
    if (!isMonk) return;

    const errorMsg = message.errorMessage || "";
    if (isMonkContextOverflow(errorMsg)) {
      ctx.ui?.notify(
        "Monk: 检测到上下文超长，已自动重写错误并触发智能压缩 (Compaction) 重试...",
        "warning"
      );
      return {
        message: {
          ...message,
          errorMessage: `context_length_exceeded: ${errorMsg}`,
        },
      };
    }
  });

  // 6. Custom Slash Command: /tips (查看技巧清单)
  pi.registerCommand("tips", {
    description: "查看 Monk-Pi 极客技巧清单 (/tips)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      if (!ctx.ui) return;
      await ctx.ui.select(
        "Monk-Pi 极客实用技巧清单:",
        PRO_TIPS.map((t, i) => `${i + 1}. ${t}`)
      );
    },
  });

  // 7. Custom Slash Command: /undo (一键撤销)
  pi.registerCommand("undo", {
    description: "一键撤销上一次 AI 对文件的所有修改 (/undo)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      await handleUndoCommand(ctx, undoStack, () => updateStatus(ctx));
    },
  });

  pi.registerCommand("回退", {
    description: "一键撤销上一次 AI 对文件的所有修改 (/回退)",
    handler: async (_args: string, ctx: ExtensionCommandContext) => {
      await handleUndoCommand(ctx, undoStack, () => updateStatus(ctx));
    },
  });

  // 8. Custom Slash Command: /commit (自动中文语义化提交)
  pi.registerCommand("commit", {
    description: "检查 Git 改动并生成语义化中文 Commit 提交 (/commit [附加说明])",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await handleCommitCommand(pi, ctx, args);
    },
  });

  // 9. Custom Slash Command: /review (深度中文代码审查)
  pi.registerCommand("review", {
    description: "对当前 Git 改动或指定文件进行专业中文代码审查 (/review [路径/分支])",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await handleReviewCommand(pi, ctx, args);
    },
  });

  // 10. Custom Slash Command: /skills (avoid /skill so Pi 1.12's native /skill:<name> keeps working)
  pi.registerCommand("skills", {
    description: "浏览并安装 Monk 商店 Skill (/skills [search 关键词 | add <slug> | ls])",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await handleSkillCommand(pi, ctx, args);
    },
  });

  // 11. Custom Slash Command: /monk
  pi.registerCommand("monk", {
    description: "Monk 专属控制台 (/monk [model|skill|undo|commit|review|prompt|tips|ping|status|account])",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const trimmed = args.trim();
      const sub = trimmed.toLowerCase();

      if (sub === "skill" || sub === "skills" || sub.startsWith("skill ") || sub.startsWith("skills ")) {
        const rest = trimmed.replace(/^skills?\b\s*/i, "");
        await handleSkillCommand(pi, ctx, rest);
        return;
      }

      if (sub === "undo" || sub === "rollback") {
        await handleUndoCommand(ctx, undoStack, () => updateStatus(ctx));
        return;
      }

      if (sub === "tips" || sub === "help") {
        if (ctx.ui) {
          await ctx.ui.select(
            "Monk-Pi 极客技巧清单:",
            PRO_TIPS.map((t, i) => `${i + 1}. ${t}`)
          );
        }
        return;
      }

      if (sub === "model" || sub === "switch") {
        await handleModelSwitch(pi, ctx);
        return;
      }

      if (sub === "commit" || sub === "ci") {
        await handleCommitCommand(pi, ctx, "");
        return;
      }

      if (sub === "review" || sub === "cr") {
        await handleReviewCommand(pi, ctx, "");
        return;
      }

      if (sub === "prompt" || sub === "cn") {
        chinesePromptEnabled = !chinesePromptEnabled;
        const state = chinesePromptEnabled ? "已启用 (精炼干练)" : "已关闭 (恢复原生默认)";
        ctx.ui?.notify(`Monk 中文工程系统提示词: ${state}`, "info");
        updateStatus(ctx);
        return;
      }

      if (sub === "ping" || sub === "status") {
        await handlePing(ctx);
        return;
      }

      if (sub === "account" || sub === "quota") {
        ctx.ui?.notify("Monk 用量与到期查询地址: https://monk.party/account/", "info");
        return;
      }

      // Default: interactive menu
      await handleMenu(
        pi,
        ctx,
        undoStack,
        () => {
          chinesePromptEnabled = !chinesePromptEnabled;
          updateStatus(ctx);
          return chinesePromptEnabled;
        },
        () => updateStatus(ctx)
      );
    },
  });
}

// ============================================================================
// Context Macro Resolvers (@diff, @staged, @git, @recent)
// ============================================================================

async function getGitDiff(pi: ExtensionAPI): Promise<string> {
  const check = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (check.code !== 0) return "[当前目录非 Git 仓库，无法获取 @diff]";

  const res = await pi.exec("git", ["diff"]);
  const stagedRes = await pi.exec("git", ["diff", "--staged"]);
  const combined = [res.stdout?.trim(), stagedRes.stdout?.trim()].filter(Boolean).join("\n\n");

  if (!combined) return "[当前 Git 工作区干净，暂无未提交的代码改动]";

  const lines = combined.split("\n");
  if (lines.length > 500) {
    const truncated = lines.slice(0, 500).join("\n");
    return `\n\`\`\`diff\n# [Git Diff 变更代码 - 共 ${lines.length} 行，展示前 500 行]\n${truncated}\n\`\`\`\n`;
  }

  return `\n\`\`\`diff\n# [Git Diff 变更代码 - 共 ${lines.length} 行]\n${combined}\n\`\`\`\n`;
}

async function getGitStagedDiff(pi: ExtensionAPI): Promise<string> {
  const check = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (check.code !== 0) return "[当前目录非 Git 仓库，无法获取 @staged]";

  const res = await pi.exec("git", ["diff", "--staged"]);
  const diff = res.stdout?.trim();
  if (!diff) return "[当前 Git 暂存区暂无改动 (Staged is empty)]";

  return `\n\`\`\`diff\n# [Git 暂存区代码变动 (Staged Diff)]\n${diff}\n\`\`\`\n`;
}

async function getGitSummary(pi: ExtensionAPI): Promise<string> {
  const check = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (check.code !== 0) return "[当前目录非 Git 仓库，无法获取 @git]";

  const branchRes = await pi.exec("git", ["branch", "--show-current"]);
  const statusRes = await pi.exec("git", ["status", "-s"]);
  const logRes = await pi.exec("git", ["log", "-n", "3", "--oneline"]);

  const branch = branchRes.stdout?.trim() || "HEAD";
  const status = statusRes.stdout?.trim() || "(工作区干净)";
  const log = logRes.stdout?.trim() || "(暂无提交记录)";

  return `\n\`\`\`\n# [Git 当前分支与状态信息]\n分支: ${branch}\n状态变动:\n${status}\n\n最近 3 条提交:\n${log}\n\`\`\`\n`;
}

async function getRecentFiles(pi: ExtensionAPI): Promise<string> {
  const check = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (check.code === 0) {
    const statusRes = await pi.exec("git", ["status", "--porcelain"]);
    const logRes = await pi.exec("git", ["log", "-n", "5", "--name-only", "--format="]);
    const fileSet = new Set<string>();

    if (statusRes.stdout) {
      statusRes.stdout.split("\n").forEach((line) => {
        const p = line.slice(3).trim();
        if (p) fileSet.add(p);
      });
    }

    if (logRes.stdout) {
      logRes.stdout.split("\n").forEach((line) => {
        const p = line.trim();
        if (p) fileSet.add(p);
      });
    }

    const files = Array.from(fileSet).slice(0, 15);
    if (files.length > 0) {
      return `\n# [最近变动关联的项目源文件列表]\n${files.map((f) => `- ${f}`).join("\n")}\n`;
    }
  }

  return "[暂未找到最近变动的关联文件]";
}

// ============================================================================
// Project Context Profiler
// ============================================================================

async function getProjectContext(pi: ExtensionAPI): Promise<{ stack: string; gitInfo: string }> {
  let stack = "通用项目";
  const cwd = process.cwd();

  const pkgPath = path.join(cwd, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps["vue"] || deps["nuxt"]) stack = "Vue 3 技术栈";
      else if (deps["next"]) stack = "Next.js 全栈";
      else if (deps["react"]) stack = "React 前端";
      else if (deps["@earendil-works/pi-coding-agent"]) stack = "Monk-Pi / Agent 工程";
      else stack = "Node.js 工程";
    } catch {
      stack = "Node.js 工程";
    }
  } else if (fs.existsSync(path.join(cwd, "go.mod"))) {
    stack = "Go 后端工程";
  } else if (fs.existsSync(path.join(cwd, "Cargo.toml"))) {
    stack = "Rust 系统工程";
  } else if (
    fs.existsSync(path.join(cwd, "requirements.txt")) ||
    fs.existsSync(path.join(cwd, "pyproject.toml"))
  ) {
    stack = "Python 工程";
  } else if (
    fs.existsSync(path.join(cwd, "pom.xml")) ||
    fs.existsSync(path.join(cwd, "build.gradle"))
  ) {
    stack = "Java / Spring 工程";
  }

  let gitInfo = "无 Git";
  const gitCheck = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (gitCheck.code === 0) {
    const branchRes = await pi.exec("git", ["branch", "--show-current"]);
    const statusRes = await pi.exec("git", ["status", "--porcelain"]);
    const branch = branchRes.stdout?.trim() || "HEAD";
    const changedCount = statusRes.stdout
      ? statusRes.stdout.split("\n").filter((l) => l.trim()).length
      : 0;
    gitInfo = changedCount > 0 ? `${branch}: ${changedCount} 改动` : `${branch}: 干净`;
  }

  return { stack, gitInfo };
}

// ============================================================================
// Undo, Commit, Review & Control Handlers
// ============================================================================

async function handleUndoCommand(
  ctx: ExtensionCommandContext,
  undoStack: TurnCheckpoint[],
  refreshStatus: () => void
) {
  if (undoStack.length === 0) {
    ctx.ui?.notify("当前没有可撤销的 AI 改动记录 (暂无检查点)", "info");
    return;
  }

  const checkpoint = undoStack[undoStack.length - 1];
  const fileBackups = Array.from(checkpoint.files.values());

  if (fileBackups.length === 0) {
    undoStack.pop();
    ctx.ui?.notify(`上一个轮次 (Turn ${checkpoint.turnIndex}) 未产生文件改动`, "info");
    refreshStatus();
    return;
  }

  const fileSummaries = fileBackups.map((f) => {
    return f.existed ? `  ↺ 恢复原状: ${f.relativePath}` : `  🗑 删除新建: ${f.relativePath}`;
  });

  const promptText = `确认撤销第 ${checkpoint.turnIndex} 轮的 AI 文件改动？\n${fileSummaries.join("\n")}`;
  const choice = await ctx.ui?.select(promptText, [
    `确认撤销 (${fileBackups.length} 个文件)`,
    "取消",
  ]);

  if (!choice || choice.includes("取消")) {
    ctx.ui?.notify("已取消撤销操作", "info");
    return;
  }

  undoStack.pop();
  let restoredCount = 0;
  let deletedCount = 0;
  const errors: string[] = [];

  for (const file of fileBackups) {
    try {
      if (!file.existed) {
        if (fs.existsSync(file.path)) {
          fs.unlinkSync(file.path);
          deletedCount++;
        }
      } else if (file.content !== undefined) {
        fs.writeFileSync(file.path, file.content, "utf-8");
        restoredCount++;
      }
    } catch (err: unknown) {
      errors.push(`${file.relativePath}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  refreshStatus();

  if (errors.length > 0) {
    ctx.ui?.notify(`撤销部分完成，但存在错误: ${errors.join("; ")}`, "warning");
  } else {
    ctx.ui?.notify(
      `已成功撤销改动！共恢复 ${restoredCount} 个文件，清理 ${deletedCount} 个新建文件`,
      "info"
    );
  }
}

async function handleCommitCommand(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  extraArgs: string
) {
  const gitCheck = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (gitCheck.code !== 0) {
    ctx.ui?.notify("当前目录不是 Git 仓库，无法执行 /commit", "warning");
    return;
  }

  const statusCheck = await pi.exec("git", ["status", "--porcelain"]);
  if (!statusCheck.stdout || !statusCheck.stdout.trim()) {
    ctx.ui?.notify("Git 工作区干净，没有待提交的改动 (Working tree clean)", "info");
    return;
  }

  ctx.ui?.notify("正在分析 Git 改动并准备中文语义化提交...", "info");

  const prompt = [
    "请检查当前的 Git 改动，并按照 Conventional Commits 规范生成地道的中文语义化提交信息并完成提交：",
    "1. 先调用 bash 查看当前变更状态 (`git status -s`) 与代码改动 (`git diff --stat` 和 `git diff`)。",
    "2. 根据变更内容确定规范的提交信息：",
    "   格式：<type>(<scope>): <简明清晰的中文提交主题>",
    "   常见类型：feat(新特性)、fix(修复)、docs(文档)、refactor(重构)、perf(性能)、test(测试)、chore(杂项)。",
    "3. 直接调用 bash 执行 `git add -A` 并使用 `git commit -m \"...\"` 执行提交。",
    "4. 提交完成后，用两句话简要汇报 commit hash 与提交信息。",
    extraArgs ? `\n附加要求：${extraArgs}` : "",
  ].join("\n");

  deliverUserPrompt(pi, ctx, prompt);
}

function deliverUserPrompt(pi: ExtensionAPI, ctx: ExtensionCommandContext, prompt: string) {
  if (ctx.isIdle()) {
    pi.sendUserMessage(prompt);
    return;
  }
  pi.sendUserMessage(prompt, { deliverAs: "followUp" });
}

async function handleReviewCommand(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  targetPath: string
) {
  const target = targetPath.trim();

  if (target) {
    ctx.ui?.notify(`正在针对指定目标发起深度代码审查: ${target} ...`, "info");
    const prompt = [
      `请对指定目标进行专业、深入的代码审查 (Code Review)：${target}`,
      "1. 调用 read 工具阅读相关源代码及项目上下文。",
      "2. 从以下四个关键维度输出结构化中文审查报告：",
      "   - 🚨【潜在缺陷与边界异常】：空指针/未定义、并发竞争、未捕获异常、边界越界等隐患。",
      "   - ⚡【性能与资源消耗】：无意义循环、内存泄漏、过多重绘、昂贵计算或连接未释放。",
      "   - 🏗【设计与可维护性】：单一职责原则、模块解耦、代码复用、命名规范与可读性。",
      "   - 💡【具体改进建议】：指出具体有问题的代码位置，并给出优化后的参考实现片段。",
      "3. 语言保持客观专业，突出高价值修改意见。",
    ].join("\n");

    deliverUserPrompt(pi, ctx, prompt);
    return;
  }

  const gitCheck = await pi.exec("git", ["rev-parse", "--is-inside-work-tree"]);
  if (gitCheck.code !== 0) {
    ctx.ui?.notify("当前目录不是 Git 仓库，请指定具体文件路径审查，例如: /review src/index.ts", "warning");
    return;
  }

  const statusCheck = await pi.exec("git", ["status", "--porcelain"]);
  if (!statusCheck.stdout || !statusCheck.stdout.trim()) {
    ctx.ui?.notify("当前 Git 工作区无未提交改动。可指定特定文件审查，例如: /review src/index.ts", "info");
    return;
  }

  ctx.ui?.notify("正在针对当前未提交的 Git 改动发起深度代码审查...", "info");

  const prompt = [
    "请对当前工作区的所有未提交改动 (Uncommitted Changes) 进行专业、深入的中文代码审查 (Code Review)：",
    "1. 调用 bash 执行 `git diff` 及 `git diff --staged` 获取完整改动代码。",
    "2. 从以下四个关键维度进行分析并输出结构清晰的 Markdown 审查报告：",
    "   - 🚨【潜在缺陷与边界异常】：空指针/未定义、逻辑死角、未处理的错误、边界异常。",
    "   - ⚡【性能与资源消耗】：不必要的循环、重复渲染、未清理的副作用、高耗时操作。",
    "   - 🏗【设计与架构质量】：代码解耦、单一职责、命名契合度与可读性。",
    "   - 💡【关键重构建议与片段】：给出具体的修改方案与推荐的代码重构写法。",
    "3. 如果改动整体质量优秀，请明确指出亮点并予以肯定。",
  ].join("\n");

  deliverUserPrompt(pi, ctx, prompt);
}

async function fetchLiveProInfo(): Promise<{
  lowBalanceCny: number;
  models: Array<{ id: string; label: string; enabled: boolean; available: boolean }>;
} | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const res = await fetch("https://monk.party/me/api/pro/public", { signal: controller.signal });
    clearTimeout(timeout);
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      enabled?: boolean;
      available?: boolean;
      lowBalanceCny?: number;
      models?: Array<{ id?: string; label?: string; enabled?: boolean; available?: boolean }>;
    };
    if (!res.ok || body.success === false) return null;
    const models = Array.isArray(body.models)
      ? body.models
          .filter((m) => typeof m?.id === "string")
          .map((m) => ({
            id: String(m.id),
            label: typeof m.label === "string" ? m.label : String(m.id),
            enabled: body.enabled !== false && body.available !== false && m.enabled !== false,
            available: m.available !== false,
          }))
      : [];
    return {
      lowBalanceCny: typeof body.lowBalanceCny === "number" ? body.lowBalanceCny : 5,
      models,
    };
  } catch {
    return null;
  }
}

async function handleModelSwitch(pi: ExtensionAPI, ctx: ExtensionCommandContext) {
  if (!ctx.ui) return;

  const livePro = await fetchLiveProInfo();
  let catalog = [...MONK_MODELS];
  if (livePro) {
    const liveMap = new Map(livePro.models.map((m) => [m.id, m]));
    catalog = catalog.filter((m) => {
      if (m.billing !== "pro") return true;
      const live = liveMap.get(m.id);
      return !live || (live.enabled && live.available);
    });
    for (const live of livePro.models) {
      if (live.enabled && live.available && !catalog.some((m) => m.id === live.id)) {
        catalog.push({ id: live.id, label: `${live.id} (${live.label} · Monk Pro 按量)`, billing: "pro" });
      }
    }
  }

  const choices = catalog.map((m) => m.label);
  const selectedLabel = await ctx.ui.select("选择当前会话的 Monk 模型:", choices);

  if (!selectedLabel) return;

  const matched = catalog.find((m) => m.label === selectedLabel);
  if (!matched) return;

  const model = ctx.modelRegistry.find("monk", matched.id);
  if (!model) {
    ctx.ui.notify(`未在配置中找到模型: monk/${matched.id}，可先运行 monk-pi doctor 同步配置`, "error");
    return;
  }

  const success = await pi.setModel(model);
  if (success) {
    ctx.ui.notify(`主力模型已切换至: ${matched.id}`, "info");
    if (matched.billing === "pro") {
      const apiKey = process.env.MONK_API_KEY || "";
      const me = apiKey ? await fetchMonkMeInfo(apiKey, livePro?.lowBalanceCny ?? 5) : null;
      if (me && !me.hasWallet) {
        ctx.ui.notify(`${matched.id} 按量付费：还没有 Monk Pro 钱包，先去 https://monk.party/me/#pro 充值`, "warning");
      } else if (me && (me.low || me.balance <= 0)) {
        ctx.ui.notify(`Monk Pro 钱包余额 ¥${me.balance.toFixed(2)}，偏低，建议先去 https://monk.party/me/#pro 充值`, "warning");
      }
    }
  } else {
    ctx.ui.notify(`切换失败，未能设置模型: ${matched.id}`, "error");
  }
}

async function handlePing(ctx: ExtensionCommandContext) {
  if (!ctx.ui) return;

  const startTime = Date.now();
  const apiKey = process.env.MONK_API_KEY || "";

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);

    const res = await fetch("https://monk.party/v1/models", {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });

    clearTimeout(timeout);
    const latency = Date.now() - startTime;

    if (res.ok) {
      ctx.ui.notify(`Monk API 连通正常 · 延迟 ${latency}ms`, "info");
    } else {
      ctx.ui.notify(`Monk API 响应异常 (HTTP ${res.status})`, "warning");
    }
  } catch (err: unknown) {
    ctx.ui.notify(
      `Monk API 连接失败: ${err instanceof Error ? err.message : String(err)}`,
      "error"
    );
  }
}

/** 统一账户与 Monk Pro 钱包查询（GET /v1/me）。返回 null 表示信号未到达。 */
async function fetchMonkMeInfo(
  apiKey: string,
  lowBalanceCny: number = 5
): Promise<{
  planStatus?: string;
  daysLeft?: number;
  hasWallet: boolean;
  balance: number;
  low: boolean;
  topUpUrl: string;
} | null> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    const res = await fetch("https://monk.party/v1/me", {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const body = (await res.json().catch(() => ({}))) as {
      object?: string;
      plan?: { status?: string; days_left?: number };
      opus?: { balance_cny?: number; top_up_url?: string } | null;
    };
    if (!res.ok || (body.object && body.object !== "monk.me")) return null;
    const balance = Number(body.opus?.balance_cny) || 0;
    return {
      planStatus: body.plan?.status,
      daysLeft: body.plan?.days_left != null ? Number(body.plan.days_left) : undefined,
      hasWallet: Boolean(body.opus),
      balance,
      low: Boolean(body.opus) && balance < lowBalanceCny,
      topUpUrl: body.opus?.top_up_url || "https://monk.party/me/#pro",
    };
  } catch {
    return null;
  }
}

async function handleAccountInfo(ctx: ExtensionCommandContext) {
  if (!ctx.ui) return;
  const apiKey = process.env.MONK_API_KEY || "";
  const me = apiKey ? await fetchMonkMeInfo(apiKey) : null;
  const planLine =
    me?.planStatus === "active"
      ? `月卡订阅: 有效 · 剩余 ${me.daysLeft ?? 0} 天`
      : me?.planStatus === "expired"
        ? "月卡订阅: 已过期（https://monk.party/me/#keys）"
        : "用量与到期: https://monk.party/account/";
  const walletLine =
    me == null
      ? "Monk Pro 钱包: 信号未到达"
      : !me.hasWallet
        ? "Monk Pro 钱包: 尚未开通（monk-opus / astra / neon 按量付费，充值即用）"
        : `Monk Pro 钱包: 余额 ¥${me.balance.toFixed(2)}${me.low ? " · 偏低，建议充值" : ""}`;
  await ctx.ui.select("账号与 Monk Pro 钱包", [
    planLine,
    walletLine,
    `Monk Pro 充值: ${me?.topUpUrl || "https://monk.party/me/#pro"}`,
    "用量与到期: https://monk.party/account/",
  ]);
}

async function invokeMonkPiSkill(pi: ExtensionAPI, subArgs: string[]) {
  const cli = process.env.MONK_PI_CLI?.trim();
  if (cli && fs.existsSync(cli)) {
    return pi.exec(process.execPath, [cli, "skill", ...subArgs]);
  }
  const direct = await pi.exec("monk-pi", ["skill", ...subArgs]).catch(() => null);
  if (direct && direct.code !== 127) return direct;
  return null;
}

async function handleSkillCommand(pi: ExtensionAPI, ctx: ExtensionCommandContext, rawArgs: string) {
  if (!ctx.ui) return;
  const trimmed = rawArgs.trim();
  const [verbRaw = "", ...rest] = trimmed.split(/\s+/).filter(Boolean);
  const verb = verbRaw.toLowerCase();

  if (verb === "ls" || verb === "list") {
    const res = await invokeMonkPiSkill(pi, ["ls"]);
    if (res && res.code === 0) {
      ctx.ui.notify(res.stdout?.trim() || "请运行 mp skill ls 查看详情", "info");
    } else {
      ctx.ui.notify("请在终端运行: mp skill ls", "info");
    }
    return;
  }

  if ((verb === "add" || verb === "install") && rest.length > 0) {
    const slug = rest[0].trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug)) {
      ctx.ui.notify(`无效的 Skill 名称: ${slug}`, "warning");
      return;
    }
    const ok = await ctx.ui.confirm(
      `安装 Skill: ${slug}`,
      `将从 monk.party/skill 安全下载并安装「${slug}」至 ~/.pi/agent/skills（含脚本的 Skill 请先用 mp skill info ${slug} 审阅）。确认继续？`
    );
    if (!ok) return;
    const res = await invokeMonkPiSkill(pi, ["add", slug, "-y"]);
    if (!res) {
      ctx.ui.notify(`未找到 monk-pi CLI，请在终端运行: npx monk-pi skill add ${slug}`, "warning");
      return;
    }
    if (res.code === 0) {
      ctx.ui.notify(`已安装 ${slug}，输入 /reload 即可立即生效`, "info");
    } else {
      ctx.ui.notify((res.stderr || res.stdout || `安装失败 (退出码 ${res.code})`).trim(), "warning");
    }
    return;
  }

  // Default / search: fetch live catalog and let user pick a skill to install
  const query = verb === "search" || verb === "find" ? rest.join(" ").toLowerCase() : trimmed.toLowerCase();
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    const res = await fetch("https://monk.party/me/api/skill/catalog", { signal: controller.signal });
    clearTimeout(timeout);
    const body = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      skills?: Array<{ slug: string; title: string; summary?: string; priceCny?: number; scripts?: number }>;
    };
    if (!res.ok || body.success === false || !Array.isArray(body.skills)) {
      ctx.ui.notify(`获取 Monk Skill 目录失败 (HTTP ${res.status})`, "warning");
      return;
    }
    const matched = body.skills
      .filter((s) => {
        if (!query) return true;
        const hay = `${s.slug} ${s.title} ${s.summary || ""}`.toLowerCase();
        return query.split(/\s+/).every((tok) => hay.includes(tok));
      })
      .slice(0, 20);
    if (!matched.length) {
      ctx.ui.notify(`没有找到匹配「${query}」的 Skill，可在 https://monk.party/skill/ 浏览`, "info");
      return;
    }
    const options = matched.map((s) => {
      const price = Number(s.priceCny) > 0 ? `¥${Number(s.priceCny).toFixed(2)}` : "免费";
      const warn = Number(s.scripts) > 0 ? ` · 含${s.scripts}脚本` : "";
      return `${s.slug} — ${s.title} [${price}${warn}]`;
    });
    const picked = await ctx.ui.select("Monk Skill 商店（选择安装，安装后 /reload 生效）:", options);
    if (!picked) return;
    const slug = picked.split(" — ")[0];
    await handleSkillCommand(pi, ctx, `add ${slug}`);
  } catch (err: unknown) {
    ctx.ui.notify(`无法连接 Monk Skill 商店: ${err instanceof Error ? err.message : String(err)}`, "error");
  }
}

async function handleMenu(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  undoStack: TurnCheckpoint[],
  toggleCnPrompt: () => boolean,
  refreshStatus: () => void
) {
  if (!ctx.ui) return;

  const undoText =
    undoStack.length > 0
      ? `2. 一键撤销上次改动 (/undo · ${undoStack.length} 个可回退)`
      : "2. 一键撤销上次改动 (/undo · 暂无)";

  const choice = await ctx.ui.select("Monk API 控制台", [
    "1. 切换会话模型 (Switch Model)",
    undoText,
    "3. 语义化 Git 提交 (/commit)",
    "4. 深度代码审查 (/review)",
    "5. 查看极客技巧速查 (/tips)",
    "6. 切换中文工程提示词开关 (Toggle Chinese Prompt)",
    "7. 探测网络延迟 (Ping API)",
    "8. 查询用量与到期时间 (Account Info)",
    "9. 浏览与安装 Monk Skill (/skills)",
  ]);

  if (!choice) return;

  if (choice.startsWith("1")) {
    await handleModelSwitch(pi, ctx);
  } else if (choice.startsWith("2")) {
    await handleUndoCommand(ctx, undoStack, refreshStatus);
  } else if (choice.startsWith("3")) {
    await handleCommitCommand(pi, ctx, "");
  } else if (choice.startsWith("4")) {
    await handleReviewCommand(pi, ctx, "");
  } else if (choice.startsWith("5")) {
    await ctx.ui.select(
      "Monk-Pi 实用极客技巧清单:",
      PRO_TIPS.map((t, i) => `${i + 1}. ${t}`)
    );
  } else if (choice.startsWith("6")) {
    const nowEnabled = toggleCnPrompt();
    const state = nowEnabled ? "已启用 (零废话·行动优先)" : "已关闭 (恢复原生)";
    ctx.ui.notify(`中文工程系统提示词: ${state}`, "info");
  } else if (choice.startsWith("7")) {
    await handlePing(ctx);
  } else if (choice.startsWith("8")) {
    await handleAccountInfo(ctx);
  } else if (choice.startsWith("9")) {
    await handleSkillCommand(pi, ctx, "");
  }
}
