#!/usr/bin/env node

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  constants
} from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";
import { Writable } from "node:stream";
import {
  AUTH_PROVIDER_ID,
  getAuthStorePath,
  hasAuthEntry,
  writeAuthEntry,
  removeAuthEntry
} from "../lib/auth-store.js";
import { KNOWN_MODELS } from "../lib/models.js";
import { parseAggressiveness, parseNonNegativeInteger, resetSettingsFile, updateSettingsFile } from "../lib/settings-store.js";
import {
  getPluginConfigPath,
  getSidebarStateDir,
  normalizeCompressionLevel,
  parseModel,
  readPluginSettings,
  resolveBehaviorConfig,
  resolveCompressionConfig
} from "../opencode-plugins/ttc-message-transform-core.js";

const PLUGIN_FILENAME = "ttc-message-transform.js";
const currentFile = fileURLToPath(import.meta.url);
const repoRoot = resolve(dirname(currentFile), "..");
const sourcePluginPath = resolve(repoRoot, "opencode-plugins", PLUGIN_FILENAME);
const packageJsonPath = resolve(repoRoot, "package.json");
const tuiEntrypointPath = resolve(repoRoot, "tui", "index.tsx");
const pluginsDir = resolve(homedir(), ".config", "opencode", "plugins");
const installedPluginPath = resolve(pluginsDir, PLUGIN_FILENAME);

function readPackageJson() {
  try {
    return JSON.parse(readFileSync(packageJsonPath, "utf8"));
  } catch {
    return {};
  }
}

function hasPluginTarget(packageJson, target) {
  return Array.isArray(packageJson?.["oc-plugin"]) && packageJson["oc-plugin"].some((entry) => {
    if (entry === target) return true;
    return Array.isArray(entry) && entry[0] === target;
  });
}

async function checkStateDirWritable() {
  const path = getSidebarStateDir();
  for (let current = resolve(path); ; current = dirname(current)) {
    try {
      if (!(await stat(current)).isDirectory()) break;
      await access(current, constants.W_OK | constants.X_OK);
      return { ok: true, path };
    } catch (error) {
      if (error?.code !== "ENOENT" || current === dirname(current)) break;
    }
  }
  return { ok: false, path: `${path} (blocked or unwritable)` };
}

function parseBoolean(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return null;
}

function formatSource(source) {
  return source.replaceAll("_", "-");
}

function printUsage() {
  console.log("Usage: opencode-ttc-plugin <install|doctor|uninstall|config|login|logout>");
  console.log("       opencode-ttc-plugin doctor [--verbose]");
  console.log("       opencode-ttc-plugin config get");
  console.log("       opencode-ttc-plugin config set level <low|balanced|high|max>");
  console.log("       opencode-ttc-plugin config set aggressiveness <0..1>");
  console.log("       opencode-ttc-plugin config set <setting> <value>");
  console.log("       opencode-ttc-plugin config reset");
  console.log("       opencode-ttc-plugin login [--stdin]    (key from stdin, no echo)");
  console.log("       opencode-ttc-plugin logout");
}

function promptSecret(query) {
  return new Promise((onResolve) => {
    const input = process.stdin;
    const realOutput = process.stdout;
    if (!input.isTTY) {
      onResolve("");
      return;
    }
    realOutput.write(query);
    const mutedOutput = new Writable({
      write(_chunk, _encoding, callback) {
        callback();
      }
    });
    const rl = readline.createInterface({
      input,
      output: mutedOutput,
      terminal: true,
      prompt: ""
    });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { rl.close(); } catch { /* ignore */ }
      realOutput.write("\n");
      onResolve(value);
    };
    rl.question("", (answer) => {
      finish(String(answer ?? "").replace(/\r?\n$/, ""));
    });
    rl.on("SIGINT", () => finish(""));
    rl.on("close", () => finish(""));
  });
}

async function readStdinSecret() {
  let data = "";
  for await (const chunk of process.stdin) {
    data += String(chunk);
  }
  return data.replace(/\r?\n$/, "").trim();
}

async function persistKey(apiKey) {
  if (!apiKey) {
    console.error("Login cancelled: no key entered.");
    process.exitCode = 1;
    return;
  }
  const result = await writeAuthEntry({ apiKey });
  if (!result.ok) {
    console.error(`Login failed: ${result.reason}${result.error ? ` (${result.error.message})` : ""}`);
    if (result.reason === "auth_store_corrupt") {
      console.error(`Refusing to overwrite corrupt auth store at ${result.authFilePath}. Back it up and remove it manually.`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`Saved TTC API key under '${result.providerID}' at ${result.authFilePath}`);
  if (result.removedLegacyIDs?.length) {
    console.log(`Removed stale legacy entries: ${result.removedLegacyIDs.join(", ")}`);
  }
  console.log("Restart opencode for sessions to pick up the new key.");
}

async function loginCommand(args) {
  const useStdin = args.includes("--stdin");
  if (useStdin) {
    if (process.stdin.isTTY) {
      console.error('Login --stdin requires the key to be piped (e.g. printf %s "$KEY" | opencode-ttc-plugin login --stdin).');
      process.exitCode = 1;
      return;
    }
    const apiKey = await readStdinSecret();
    await persistKey(apiKey);
    return;
  }

  if (process.stdin.isTTY) {
    const apiKey = await promptSecret("Enter TTC API key (from thetokencompany.com): ");
    await persistKey(apiKey);
    return;
  }

  console.error('Login requires --stdin when stdin is not a TTY (e.g. printf %s "$KEY" | opencode-ttc-plugin login --stdin).');
  process.exitCode = 1;
}

async function logoutCommand() {
  const result = await removeAuthEntry();
  if (!result.ok) {
    console.error(`Logout failed: ${result.reason}${result.error ? ` (${result.error.message})` : ""}`);
    process.exitCode = 1;
    return;
  }
  if (!result.removedAny) {
    console.log(`No TTC auth entry found at ${result.authFilePath}`);
    return;
  }
  console.log(`Removed TTC auth entries at ${result.authFilePath}`);
}

function commandAlias(scriptName) {
  if (scriptName.endsWith("-install")) return "install";
  if (scriptName.endsWith("-doctor")) return "doctor";
  if (scriptName.endsWith("-uninstall")) return "uninstall";
  return "";
}

function install() {
  if (!existsSync(sourcePluginPath)) {
    throw new Error(`Missing source plugin at ${sourcePluginPath}`);
  }

  mkdirSync(pluginsDir, { recursive: true });
  copyFileSync(sourcePluginPath, installedPluginPath);
  chmodSync(installedPluginPath, 0o644);

  console.log(`Installed ${PLUGIN_FILENAME} to ${installedPluginPath}`);
}

async function doctor(options = { verbose: false }) {
  const authFilePath = getAuthStorePath();
  const authStore = await hasAuthEntry({ authFilePath, env: {} });
  const configPath = getPluginConfigPath();
  const { settings, invalid } = await readPluginSettings();
  const packageJson = readPackageJson();
  const stateDir = await checkStateDirWritable();
  const compression = resolveCompressionConfig({ settings });
  const behavior = resolveBehaviorConfig({ settings, invalid });
  const envHasKey = Boolean(process.env.TTC_API_KEY?.trim());
  const authSource = envHasKey ? "env" : authStore.hasKey ? "auth-store" : "missing";
  const hasUsableAuth = authSource !== "missing";
  const checks = [
    { label: "source plugin", ok: existsSync(sourcePluginPath), value: sourcePluginPath },
    {
      label: "package server entrypoint",
      ok: typeof packageJson.exports?.["./server"] === "string" && existsSync(resolve(repoRoot, packageJson.exports["./server"])),
      value: packageJson.exports?.["./server"] ?? "missing"
    },
    { label: "TUI entrypoint", ok: existsSync(tuiEntrypointPath), value: tuiEntrypointPath },
    {
      label: "OpenCode plugin targets",
      ok: hasPluginTarget(packageJson, "server") && hasPluginTarget(packageJson, "tui"),
      value: JSON.stringify(packageJson["oc-plugin"] ?? [])
    },
    {
      label: "legacy standalone plugin (optional)",
      ok: true,
      value: existsSync(installedPluginPath) ? installedPluginPath : "absent"
    },
    { label: "sidebar state dir", ok: stateDir.ok, value: stateDir.path },
    { label: "settings", ok: !invalid, value: invalid ? `${configPath} (invalid, compression disabled)` : configPath },
    { label: "TTC_API_KEY env (optional override)", ok: true, value: envHasKey ? "set" : "missing" },
    {
      label: `auth store (${AUTH_PROVIDER_ID})`,
      ok: true,
      value: authStore.hasKey
        ? `set under '${authStore.providerID}' (${authFilePath})`
        : `missing (${authFilePath})`
    },
    {
      label: "known TTC models",
      ok: true,
      value: KNOWN_MODELS.map((model) => model.id).join(", ")
    },
    { label: "effective auth source", ok: hasUsableAuth, value: authSource },
    {
      label: "effective aggressiveness",
      ok: true,
      value: `${compression.aggressiveness} (${formatSource(compression.source)}${compression.level ? `:${compression.level}` : ""})`
    },
    {
      label: "effective min chars",
      ok: true,
      value: `${behavior.values.minChars} (${formatSource(behavior.sources.minChars)})`
    },
    {
      label: "effective timeout ms",
      ok: true,
      value: `${behavior.values.timeoutMs} (${formatSource(behavior.sources.timeoutMs)})`
    }
  ];

  let hasFailure = false;
  for (const check of checks) {
    const status = check.ok ? "OK" : "MISSING";
    console.log(`[${status}] ${check.label}: ${check.value}`);
    if (!check.ok) hasFailure = true;
  }

  if (hasFailure) {
    process.exitCode = 1;
  }

  if (options.verbose) {
    console.log(`[INFO] plugin config path: ${configPath}`);
    console.log(`[INFO] plugin config keys: ${Object.keys(settings).sort().join(",") || "none"}`);
    console.log("[INFO] compression is disabled if either config or TTC_ENABLED disables it");
    for (const [key, value] of Object.entries(behavior.values)) {
      console.log(`[INFO] effective ${key}: ${value} (${formatSource(behavior.sources[key])})`);
    }
  }
}

async function configGet() {
  const configPath = getPluginConfigPath();
  const { settings, invalid } = await readPluginSettings();
  const compression = resolveCompressionConfig({ settings });
  const behavior = resolveBehaviorConfig({ settings, invalid });
  console.log(`Config path: ${configPath}`);
  if (invalid) {
    console.error("TTC settings are invalid. Compression is disabled until the file is repaired or reset.");
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(settings, null, 2));
  }
  console.log(`Effective aggressiveness: ${compression.aggressiveness} (${formatSource(compression.source)}${compression.level ? `:${compression.level}` : ""})`);
  for (const [key, value] of Object.entries(behavior.values)) {
    console.log(`Effective ${key}: ${value} (${formatSource(behavior.sources[key])})`);
  }
}

const CONFIG_SETTERS = {
  enabled: { settingKey: "enabled", parse: parseBoolean, usage: "true|false" },
  level: { settingKey: "compressionLevel", parse: (value) => normalizeCompressionLevel(value) || null, usage: "low|balanced|high|max" },
  aggressiveness: { settingKey: "aggressiveness", parse: parseAggressiveness, usage: "0..1" },
  model: { settingKey: "model", parse: parseModel, usage: "<model-id>" },
  "min-chars": { settingKey: "minChars", parse: parseNonNegativeInteger, usage: "<int>" },
  "timeout-ms": { settingKey: "timeoutMs", parse: parseNonNegativeInteger, usage: "<int>" },
  "max-retries": { settingKey: "maxRetries", parse: parseNonNegativeInteger, usage: "<int>" },
  "retry-backoff-ms": { settingKey: "retryBackoffMs", parse: parseNonNegativeInteger, usage: "<int>" },
  "use-gzip": { settingKey: "useGzip", parse: parseBoolean, usage: "true|false" },
  "compress-system": { settingKey: "compressSystem", parse: parseBoolean, usage: "true|false" },
  "compress-history": { settingKey: "compressHistory", parse: parseBoolean, usage: "true|false" },
  debug: { settingKey: "debug", parse: parseBoolean, usage: "true|false" },
  "cache-max-entries": { settingKey: "cacheMaxEntries", parse: parseNonNegativeInteger, usage: "<int>" },
  "toast-on-active": { settingKey: "toastOnActive", parse: parseBoolean, usage: "true|false" },
  "toast-on-idle-summary": { settingKey: "toastOnIdleSummary", parse: parseBoolean, usage: "true|false" }
};

async function configSet(key, value) {
  if (!Object.hasOwn(CONFIG_SETTERS, key)) {
    console.error(`Invalid config set usage. Supported settings: ${Object.keys(CONFIG_SETTERS).join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const { settingKey, parse, usage } = CONFIG_SETTERS[key];
  const parsed = parse(value);
  if (parsed === null) {
    console.error(`Invalid value for ${key}. Expected ${usage}`);
    process.exitCode = 1;
    return;
  }

  const configPath = getPluginConfigPath();
  const result = await updateSettingsFile((settings) => {
    if (key === "level") delete settings.aggressiveness;
    if (key === "aggressiveness") delete settings.compressionLevel;
    settings[settingKey] = parsed;
    return { ok: true, settings };
  }, { configPath });
  if (!result.ok) {
    console.error(result.message);
    process.exitCode = 1;
    return;
  }
  console.log(`Saved ${settingKey}=${parsed} at ${configPath}`);
}

async function configReset() {
  const configPath = getPluginConfigPath();
  if (!existsSync(configPath)) {
    console.log(`Nothing to reset at ${configPath}`);
    return;
  }
  await resetSettingsFile({ configPath });
  console.log(`Removed ${configPath}`);
}

async function configCommand(args) {
  const subcommand = args[0];
  if (subcommand === "get") return configGet();
  if (subcommand === "set") return configSet(args[1] ?? "", args[2] ?? "");
  if (subcommand === "reset") return configReset();
  console.error("Invalid config command. Use: get, set, or reset");
  process.exitCode = 1;
}

function uninstall() {
  if (!existsSync(installedPluginPath)) {
    console.log(`Nothing to uninstall at ${installedPluginPath}`);
    return;
  }

  rmSync(installedPluginPath);
  console.log(`Removed ${installedPluginPath}`);
}

async function main() {
  const scriptName = basename(process.argv[1] ?? "");
  const alias = commandAlias(scriptName);
  const command = alias || process.argv[2];
  const args = process.argv.slice(alias && process.argv[2] !== alias ? 2 : 3);

  if (command === "install") {
    install();
    return;
  }

  if (command === "doctor") {
    await doctor({ verbose: process.argv.includes("--verbose") });
    return;
  }

  if (command === "uninstall") {
    uninstall();
    return;
  }

  if (command === "config") {
    await configCommand(args);
    return;
  }

  if (command === "login") {
    await loginCommand(args);
    return;
  }

  if (command === "logout") {
    await logoutCommand();
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
