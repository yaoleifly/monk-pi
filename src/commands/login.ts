import pc from "picocolors";
import {
  resolveApiKey,
  resolveMonkModels,
  saveMonkConfig,
  saveProPublicCache,
  syncPiExtension,
  syncPiModelsJson,
} from "../config";
import { MONK_PRO_TOPUP_URL } from "../constants";
import { fetchProPublic, validateApiKey } from "../monk-api";
import { logError, logInfo, logSuccess, logWarn, printBanner, promptForApiKey } from "../ui";

export async function loginCommand(): Promise<boolean> {
  printBanner();
  const current = resolveApiKey();

  const apiKey = await promptForApiKey(current.key || undefined);
  if (!apiKey) {
    logWarn("未输入 API Key，操作已取消。");
    return false;
  }

  logInfo("正在连接 Monk API 验证密钥...");
  const [result, livePro] = await Promise.all([validateApiKey(apiKey), fetchProPublic()]);

  if (!result.valid) {
    logError(`验证失败: ${result.error || "未知错误"}`);
    logWarn("请核对后重新运行 `monk-pi login`。");
    return false;
  }

  if (livePro.available) {
    saveProPublicCache(livePro);
  }

  logSuccess(`验证通过！网络延迟: ${pc.green(`${result.latencyMs}ms`)}`);
  if (result.models.length > 0) {
    logInfo(`可用模型: ${pc.yellow(result.models.join(", "))}`);
  }

  // Save to ~/.monk-pi/config.json
  saveMonkConfig({
    apiKey,
    lastVerified: new Date().toISOString(),
  });
  logSuccess(`凭证已保存至本地配置`);

  // Sync to ~/.pi/agent/models.json & extensions (uses live Pro catalog & pricing when reachable)
  const syncResult = syncPiModelsJson(apiKey, livePro.available ? livePro : undefined);
  const extResult = syncPiExtension();
  if (syncResult.success) {
    logSuccess(`已成功同步并优化 Pi 配置文件: ${pc.dim(syncResult.path)}`);
  } else {
    logWarn(`同步 Pi 配置文件失败: ${syncResult.error}`);
  }
  if (extResult.success) {
    logSuccess(`已安装 Monk 原生 TUI 扩展: ${pc.dim(extResult.path)}`);
  }

  const proIds = resolveMonkModels(livePro.available ? livePro : undefined)
    .filter((m) => m.billing === "pro")
    .map((m) => m.id);
  console.log();
  logSuccess(`飞船准备就绪！输入 ${pc.bold(pc.yellow("monk-pi"))} 即可出发。`);
  if (proIds.length > 0) {
    logInfo(
      `小贴士: 同一把 Key 也可调用 Monk Pro（${proIds.join(" / ")} · 按量付费），充值见 ${pc.dim(MONK_PRO_TOPUP_URL)}`
    );
  }
  console.log();
  return true;
}
