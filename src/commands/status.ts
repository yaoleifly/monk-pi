import pc from "picocolors";
import {
  getDefaultModel,
  resolveApiKey,
  saveProPublicCache,
  syncPiModelsJson,
} from "../config";
import {
  MONK_ACCOUNT_URL,
  MONK_BASE_URL,
  MONK_PRO_TOPUP_URL,
  MONK_PRO_URL,
  MONK_WEBSITE,
  getMonkConfigFile,
  getPiModelsFile,
} from "../constants";
import { fetchMonkMe, fetchProPublic, testChatCompletion, validateApiKey } from "../monk-api";
import { detectPi } from "../pi-runner";
import { logError, logInfo, logSuccess, logWarn, maskKey, printBanner } from "../ui";

export async function statusCommand(): Promise<void> {
  printBanner();
  console.log(`  ${pc.bold("【服务与环境状态检测】")}`);
  console.log();

  // 1. Pi CLI Status
  const piDetect = detectPi();
  if (piDetect.installed) {
    logSuccess(
      `Pi 运行环境: ${pc.bold("已就绪")} (v${piDetect.version}) · ${pc.dim(`[来源: ${piDetect.description}]`)}`
    );
  } else {
    logWarn(`Pi 运行环境: ${pc.red("未检测到可用运行时")}`);
    console.log(`    ${pc.dim("请运行 npm install -g @earendil-works/pi-coding-agent")}`);
  }

  // 2. API Key Status
  const { key, source } = resolveApiKey();
  if (!key) {
    logError(`Monk API Key: ${pc.red("未配置")}`);
    console.log(`    ${pc.dim("请运行 `monk-pi login` 输入您的 Key")}`);
    return;
  }

  const sourceLabels = {
    env: "环境变量 ($MONK_API_KEY)",
    local: `本地配置 (${getMonkConfigFile()})`,
    pi: `Pi 配置文件 (${getPiModelsFile()})`,
    none: "无",
  };

  logSuccess(`Monk API Key: ${pc.bold(maskKey(key))} ${pc.dim(`[来源: ${sourceLabels[source]}]`)}`);
  logInfo(`Monk 基础地址: ${pc.dim(MONK_BASE_URL)}`);

  // 3. Network & Auth Check (+ live Pro pricing catalog)
  process.stdout.write(`  ${pc.dim("⏳ 正在测试 Monk API 连接与认证...")} `);
  const [valResult, livePro] = await Promise.all([validateApiKey(key), fetchProPublic()]);
  if (livePro.available) {
    saveProPublicCache(livePro);
    syncPiModelsJson(key, livePro);
  }
  const defaultModel = getDefaultModel(livePro.available ? livePro : undefined);
  logInfo(`当前默认主力模型: ${pc.yellow(defaultModel)}`);

  if (valResult.valid) {
    process.stdout.write("\r" + " ".repeat(50) + "\r");
    logSuccess(
      `Monk API 连接正常 ${pc.dim("·")} 认证有效 ${pc.dim("·")} 延迟: ${pc.green(`${valResult.latencyMs}ms`)}`
    );
    if (valResult.models.length > 0) {
      logInfo(`支持的模型端点: ${pc.dim(valResult.models.join(" · "))}`);
    }
  } else {
    process.stdout.write("\r" + " ".repeat(50) + "\r");
    logError(`Monk API 验证异常: ${valResult.error}`);
    return;
  }

  // 4. Unified Account, Plan & Monk Pro Wallet (/v1/me)
  process.stdout.write(`  ${pc.dim("⏳ 正在读取 /v1/me 账户与 Monk Pro 钱包...")} `);
  const me = await fetchMonkMe(key, undefined, livePro.lowBalanceCny);
  process.stdout.write("\r" + " ".repeat(50) + "\r");
  if (!me.available) {
    logInfo(`账户与 Pro 钱包: ${pc.dim("暂未获取到 /v1/me（不影响模型调用）")}`);
  } else {
    if (me.plan) {
      const planLabel =
        me.plan.status === "active"
          ? pc.green(`有效 · 剩余 ${me.plan.daysLeft} 天`)
          : pc.yellow("已过期");
      const costPart =
        me.limits?.dailyCostLimit != null
          ? ` · 今日用量 ¥${(me.limits.dailyCostUsed ?? 0).toFixed(2)} / ¥${me.limits.dailyCostLimit}`
          : "";
      logInfo(`月卡订阅: ${planLabel}${costPart}`);
    }

    if (!me.pro) {
      logInfo(
        `Monk Pro 钱包: ${pc.dim("尚未开通")} · 按量调用旗舰模型，充值即用 ${pc.cyan(MONK_PRO_TOPUP_URL)}`
      );
    } else if (me.pro.low || me.pro.balance <= 0) {
      logWarn(
        `Monk Pro 钱包: ${pc.yellow(`余额 ¥${me.pro.balance.toFixed(2)}`)} · 偏低，建议充值 ${pc.cyan(me.pro.topUpUrl || MONK_PRO_TOPUP_URL)}`
      );
    } else {
      logSuccess(
        `Monk Pro 钱包: 余额 ${pc.green(`¥${me.pro.balance.toFixed(2)}`)} · 今日已扣 ¥${me.pro.todayCharged.toFixed(4)} · 日限 ¥${me.pro.dailyLimit}`
      );
    }

    if (me.models.length > 0) {
      const healthText = me.models
        .map((m) => `${m.id}:${m.status === "ok" ? pc.green("ok") : pc.yellow(m.status)}`)
        .join(" · ");
      logInfo(`模型健康 (15m): ${healthText}`);
    }
  }

  // 5. Live Pro Prices Snapshot
  if (livePro.available && livePro.models.length > 0) {
    const proSummary = livePro.models
      .filter((m) => m.enabled && m.available)
      .map((m) => `${m.id} ($${m.usd.input}/$${m.usd.output})`)
      .join(" · ");
    if (proSummary) {
      logInfo(`Pro 实时报价 (USD/1M in/out): ${pc.dim(proSummary)}`);
    }
  }

  // 6. Live Chat Completion Test
  process.stdout.write(`  ${pc.dim(`⏳ 正在对 ${defaultModel} 发起极简握手推演...`)} `);
  const testRes = await testChatCompletion(key, defaultModel);

  if (testRes.success) {
    process.stdout.write("\r" + " ".repeat(50) + "\r");
    logSuccess(
      `推理通道握手成功 ${pc.dim("·")} 响应延迟: ${pc.green(`${testRes.latencyMs}ms`)}`
    );
  } else {
    process.stdout.write("\r" + " ".repeat(50) + "\r");
    logWarn(`推理通道握手轻微告警: ${testRes.error || "未返回常规内容"}`);
  }

  console.log();
  console.log(pc.dim("  ──────────────────────────────────────────────────────"));
  console.log(`  ${pc.dim("官方网站:")} ${pc.cyan(MONK_WEBSITE)}`);
  console.log(`  ${pc.dim("Monk Pro 介绍:")} ${pc.cyan(MONK_PRO_URL)} · ${pc.dim("充值:")} ${pc.cyan(MONK_PRO_TOPUP_URL)}`);
  console.log(`  ${pc.dim("用量与到期查询:")} ${pc.cyan(MONK_ACCOUNT_URL)}`);
  console.log();
}
