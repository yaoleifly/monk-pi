import pc from "picocolors";
import {
  getDefaultModel,
  loadProPublicCache,
  resolveApiKey,
  resolveMonkModels,
  saveMonkConfig,
  saveProPublicCache,
  syncPiModelsJson,
} from "../config";
import { MONK_PRO_TOPUP_URL, isProModel, matchMonkModel } from "../constants";
import { fetchMonkMe, fetchProPublic } from "../monk-api";
import { logInfo, logSuccess, logWarn, printBanner, promptSelectModel } from "../ui";

/** Selecting any metered Monk Pro model only makes sense with a funded Pro wallet. */
async function checkProWallet(modelId: string, lowBalanceCny: number, minTopupCny: number): Promise<void> {
  const { key } = resolveApiKey();
  if (!key) return;
  const me = await fetchMonkMe(key, undefined, lowBalanceCny);
  if (!me.available) return;
  if (!me.pro) {
    console.log();
    logWarn(`还没有 Monk Pro 钱包——${modelId} 是按量付费模型，需要先充值。`);
    logInfo(`去用户中心充值: ${pc.cyan(MONK_PRO_TOPUP_URL)} ${pc.dim(`(¥${minTopupCny} 起充)`)}`);
  } else if (me.pro.low || me.pro.balance <= 0) {
    console.log();
    logWarn(`Monk Pro 钱包余额不足 (¥${me.pro.balance.toFixed(2)})，调用 ${modelId} 会被拒。`);
    logInfo(`去充值: ${pc.cyan(me.pro.topUpUrl || MONK_PRO_TOPUP_URL)}`);
  } else {
    logInfo(`Monk Pro 钱包余额 ${pc.green(`¥${me.pro.balance.toFixed(2)}`)}，可以开始攻坚了。`);
  }
}

export async function modelCommand(targetModel?: string): Promise<void> {
  printBanner();
  const livePro = await fetchProPublic(undefined, 3500);
  if (livePro.available) {
    saveProPublicCache(livePro);
  }
  const activePro = livePro.available ? livePro : loadProPublicCache();
  const catalog = resolveMonkModels(activePro);
  const currentModel = getDefaultModel(activePro);
  const lowBalanceCny = activePro?.lowBalanceCny ?? 5;
  const minTopupCny = activePro?.minTopupCny ?? 50;

  const syncIfKeyPresent = () => {
    const { key } = resolveApiKey();
    if (key && livePro.available) syncPiModelsJson(key, livePro);
  };

  if (targetModel) {
    const matched = matchMonkModel(targetModel, catalog);
    if (!matched) {
      logWarn(`未知模型: "${targetModel}"`);
      logInfo(`支持的模型列表: ${catalog.map((m) => m.id).join(", ")}`);
      return;
    }
    saveMonkConfig({ defaultModel: matched.id });
    syncIfKeyPresent();
    logSuccess(`默认主力模型已切换为: ${pc.bold(pc.yellow(matched.name))}`);
    if (isProModel(matched.id, catalog)) {
      await checkProWallet(matched.id, lowBalanceCny, minTopupCny);
    }
    return;
  }

  const selected = await promptSelectModel(currentModel, catalog);
  saveMonkConfig({ defaultModel: selected });
  syncIfKeyPresent();
  const matched = catalog.find((m) => m.id === selected);
  console.log();
  logSuccess(`默认主力模型已成功设定为: ${pc.bold(pc.yellow(matched?.name || selected))}`);
  if (isProModel(selected, catalog)) {
    await checkProWallet(selected, lowBalanceCny, minTopupCny);
  }
  console.log();
}
