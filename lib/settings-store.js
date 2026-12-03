import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout } from "node:timers/promises";
import { getPluginConfigPath, readPluginSettings } from "../opencode-plugins/ttc-message-transform-core.js";

export function parseAggressiveness(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  const parsed = Number(text);
  return text && Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : null;
}

export function parseNonNegativeInteger(value) {
  const text = typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
  const parsed = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(parsed) ? parsed : null;
}

async function withSettingsLock(configPath, operation) {
  await mkdir(dirname(configPath), { recursive: true });
  const lock = `${configPath}.lock`;
  const deadline = Date.now() + 1000;
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (Date.now() >= deadline) throw new Error("TTC settings are locked by another edit.");
      await setTimeout(20);
    }
  }
  try {
    return await operation();
  } finally {
    await rmdir(lock);
  }
}

export function updateSettingsFile(update, {
  configPath = getPluginConfigPath(), readFileImpl, writeFileImpl = writeFile
} = {}) {
  return withSettingsLock(configPath, async () => {
    const { settings, invalid } = await readPluginSettings({ settingsFilePath: configPath, readFileImpl });
    if (invalid) return { ok: false, message: "TTC settings are invalid. Repair the file or use Reset config." };
    const result = update(settings);
    if (!result.ok) return result;
    const tempPath = `${configPath}.${randomUUID()}.tmp`;
    try {
      await writeFileImpl(tempPath, `${JSON.stringify(result.settings, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await rename(tempPath, configPath);
    } finally {
      await rm(tempPath, { force: true });
    }
    return result;
  });
}

export async function resetSettingsFile({ configPath = getPluginConfigPath(), rmImpl = rm } = {}) {
  await withSettingsLock(configPath, () => rmImpl(configPath, { force: true }));
  return configPath;
}
