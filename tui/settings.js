import {
  AUTH_PROVIDER_ID,
  LEGACY_AUTH_PROVIDER_IDS,
  getAuthStorePath,
  hasAuthEntry,
  writeAuthEntry,
  removeAuthEntry
} from "../lib/auth-store.js";
import { KNOWN_MODELS } from "../lib/models.js";
import { parseAggressiveness, parseNonNegativeInteger as parseMinChars, resetSettingsFile, updateSettingsFile } from "../lib/settings-store.js";
import {
  COMPRESSION_LEVELS,
  getPluginConfigPath as getTtcSettingsConfigPath,
  normalizeCompressionLevel,
  parseModel,
  readPluginSettings,
  resolveBehaviorConfig,
  resolveCompressionConfig
} from "../opencode-plugins/ttc-message-transform-core.js";

export const TTC_SETTINGS_COMMAND_VALUE = "ttc.settings";
export const TTC_SETTINGS_COMMAND_TITLE = "Token Compression: Settings";
export const TTC_LOGIN_COMMAND_VALUE = "ttc.login";
export const TTC_LOGIN_COMMAND_TITLE = "Token Compression: Login";
export const TTC_LOGOUT_COMMAND_VALUE = "ttc.logout";
export const TTC_LOGOUT_COMMAND_TITLE = "Token Compression: Logout";

export {
  AUTH_PROVIDER_ID, LEGACY_AUTH_PROVIDER_IDS, KNOWN_MODELS, COMPRESSION_LEVELS,
  getTtcSettingsConfigPath, getAuthStorePath, hasAuthEntry as hasTtcAuthKey, writeAuthEntry, removeAuthEntry,
  normalizeCompressionLevel, parseAggressiveness, parseMinChars, parseModel
};

export async function readTtcSettings({ configPath, readFileImpl } = {}) {
  return (await readPluginSettings({ settingsFilePath: configPath, readFileImpl })).settings;
}

export async function writeTtcSettings(settings, options = {}) {
  const result = await updateSettingsFile(() => ({ ok: true, settings }), options);
  if (!result.ok) throw new Error(result.message);
  return options.configPath ?? getTtcSettingsConfigPath();
}

export const resetTtcSettings = resetSettingsFile;

export function buildSettingsView(settings = {}, env = {}) {
  const { values } = resolveBehaviorConfig({ settings, env });
  const { level, aggressiveness } = resolveCompressionConfig({ settings, env });
  return {
    enabled: values.enabled,
    compressionLevel: level || "custom",
    aggressiveness,
    minChars: values.minChars,
    model: values.model
  };
}

function applySetting(settings, action, value) {
  if (action === "toggle-enabled") {
    settings.enabled = typeof value === "boolean" ? value : !buildSettingsView(settings).enabled;
    return { ok: true, settings, message: settings.enabled ? "Compression enabled in settings." : "Token compression disabled." };
  }

  if (action === "set-level") {
    const level = normalizeCompressionLevel(value);
    if (!level) return { ok: false, message: "Invalid compression level. Use low, balanced, high, or max." };
    delete settings.aggressiveness;
    settings.compressionLevel = level;
    return { ok: true, settings, message: `Compression level set to ${level}.` };
  }

  if (action === "set-aggressiveness") {
    const aggressiveness = parseAggressiveness(value);
    if (aggressiveness === null) return { ok: false, message: "Invalid aggressiveness. Use a number from 0 to 1." };
    delete settings.compressionLevel;
    settings.aggressiveness = aggressiveness;
    return { ok: true, settings, message: `Aggressiveness set to ${aggressiveness}.` };
  }

  if (action === "set-min-chars") {
    const minChars = parseMinChars(value);
    if (minChars === null) return { ok: false, message: "Invalid min chars. Use a non-negative integer." };
    settings.minChars = minChars;
    return { ok: true, settings, message: `Min chars set to ${minChars}.` };
  }

  if (action === "set-model") {
    const model = parseModel(value);
    if (model === null) return { ok: false, message: "Invalid model. Use a model id with letters, numbers, dots, dashes, slashes, colons, or underscores." };
    settings.model = model;
    return { ok: true, settings, message: `Model set to ${model}.` };
  }

  return { ok: false, message: "Unknown settings action." };
}

export function updateTtcSetting(action, value, options) {
  return updateSettingsFile((settings) => applySetting(settings, action, value), options);
}

function toast(api, input) {
  api.ui?.toast?.(input);
}

function renderAlert(api, dialog, title, message) {
  return dialog.replace(() => api.ui.DialogAlert({
    title,
    message,
    onConfirm: () => openTtcSettingsMenu(api, dialog)
  }));
}

async function saveAndReturn(api, dialog, action, value) {
  const result = await updateTtcSetting(action, value);
  toast(api, {
    variant: result.ok ? "success" : "error",
    message: result.message,
    duration: 4500
  });
  if (result.ok) {
    await openTtcSettingsMenu(api, dialog);
    return;
  }
  return renderAlert(api, dialog, "Invalid Setting", result.message);
}

function promptValue(api, dialog, { title, placeholder, value, action }) {
  return dialog.replace(() => api.ui.DialogPrompt({
    title,
    placeholder,
    value,
    onConfirm: (nextValue) => saveAndReturn(api, dialog, action, nextValue),
    onCancel: () => openTtcSettingsMenu(api, dialog)
  }));
}

function selectLevel(api, dialog, current) {
  return dialog.replace(() => api.ui.DialogSelect({
    title: "Compression Level",
    current,
    options: Object.entries(COMPRESSION_LEVELS).map(([level, aggressiveness]) => ({
      title: level,
      value: level,
      description: `Aggressiveness ${aggressiveness}`
    })),
    onSelect: (option) => saveAndReturn(api, dialog, "set-level", option.value)
  }));
}

function selectModel(api, dialog, currentValue) {
  const options = KNOWN_MODELS.map((model) => ({
    title: model.label,
    value: model.id,
    description: model.description
  }));
  const isCustom = currentValue && !KNOWN_MODELS.some((model) => model.id === currentValue);
  if (isCustom) {
    options.push({
      title: `Custom: ${currentValue}`,
      value: currentValue,
      description: "Currently set to a non-standard model id"
    });
  }
  options.push({
    title: "Enter custom model id",
    value: "",
    description: "Specify a model id (e.g. an enterprise fine-tune)"
  });

  return dialog.replace(() => api.ui.DialogSelect({
    title: "Compression Model",
    current: currentValue,
    options,
    onSelect: (option) => {
      if (option.value === "") {
        return promptValue(api, dialog, {
          title: "Custom Model",
          placeholder: "custom-model-id",
          value: currentValue,
          action: "set-model"
        });
      }
      return saveAndReturn(api, dialog, "set-model", option.value);
    }
  }));
}

function promptLogin(api, dialog) {
  return dialog.replace(() => api.ui.DialogAlert({
    title: "Add TTC API Key",
    message: api.loginMessage ?? "Use `opencode auth login` and choose opencode-ttc-plugin, or run `opencode-ttc-plugin login` in a terminal. The TUI does not accept API keys because plain dialogs can display secrets.",
    onConfirm: () => openTtcSettingsMenu(api, dialog)
  }));
}

const LOGOUT_FAILURE_MESSAGES = {
  auth_store_corrupt: "opencode auth store is corrupt — refusing to overwrite. Back up and remove the file manually.",
  auth_store_not_regular_file: "opencode auth store path is not a regular file.",
  auth_store_read_failed: "Could not read the opencode auth store.",
  auth_store_write_failed: "Could not write the opencode auth store."
};
function confirmLogout(api, dialog) {
  return dialog.replace(() => api.ui.DialogConfirm({
    title: "Remove Saved TTC API Key",
    message: "Remove the TTC entry from auth.json? A TTC_API_KEY override still applies until it is cleared.",
    onConfirm: async () => {
      const result = await removeAuthEntry();
      if (!result.ok) {
        const message = LOGOUT_FAILURE_MESSAGES[result.reason] ?? `Logout failed: ${result.reason}.`;
        toast(api, { variant: "error", message, duration: 5000 });
        return renderAlert(api, dialog, "Logout Failed", message);
      }
      toast(api, {
        variant: result.removedAny ? "success" : "info",
        message: result.removedAny
          ? "Saved TTC API key removed from auth.json."
          : "No TTC auth entry was present.",
        duration: 4500
      });
      await openTtcSettingsMenu(api, dialog);
    },
    onCancel: () => openTtcSettingsMenu(api, dialog)
  }));
}

function confirmReset(api, dialog) {
  return dialog.replace(() => api.ui.DialogConfirm({
    title: "Reset Token Compression Settings",
    message: "Reset the plugin settings? Compression is enabled by default.",
    onConfirm: async () => {
      const configPath = await resetTtcSettings();
      toast(api, {
        variant: "success",
        message: `Reset token compression settings at ${configPath}.`,
        duration: 4500
      });
      await openTtcSettingsMenu(api, dialog);
    },
    onCancel: () => openTtcSettingsMenu(api, dialog)
  }));
}

export async function openTtcSettingsMenu(api, dialog = api.ui?.dialog) {
  if (!api?.ui || !dialog?.replace) return;

  const { settings, invalid } = await readPluginSettings();
  const storeAuth = await hasAuthEntry({ env: {} });
  const view = buildSettingsView(settings, process.env);
  const { sources } = resolveBehaviorConfig({ settings, invalid });
  const envDisabled = /^(?:false|0)$/i.test(process.env.TTC_ENABLED?.trim() ?? "");
  const offReason = invalid ? "Repair the settings file or reset config" : envDisabled ? "Disabled by TTC_ENABLED" : "";
  const aggressivenessOverride = resolveCompressionConfig({ settings }).source === "env";
  const authOption = storeAuth.hasKey
    ? {
        title: "Remove API key",
        value: "ttc-logout",
        description: "Delete the saved key from auth.json"
      }
    : {
        title: "Add API key",
        value: "ttc-login",
        description: "Required for compression"
      };
  const options = [
    {
      title: offReason ? "Compression disabled" : `${view.enabled ? "Disable" : "Enable"} compression`,
      value: "toggle-enabled",
      description: offReason || `Currently ${view.enabled ? "enabled" : "disabled"}`,
      disabled: Boolean(offReason)
    },
    {
      title: "Compression level",
      value: "set-level",
      description: aggressivenessOverride ? "Overridden by TTC_AGGRESSIVENESS"
        : view.compressionLevel === "custom" ? "Custom aggressiveness" : view.compressionLevel
    },
    {
      title: "Custom aggressiveness",
      value: "set-aggressiveness",
      description: aggressivenessOverride ? `${view.aggressiveness} (TTC_AGGRESSIVENESS)` : String(view.aggressiveness)
    },
    {
      title: "Min chars",
      value: "set-min-chars",
      description: sources.minChars === "env" ? `${view.minChars} (TTC_MIN_CHARS)` : String(view.minChars)
    },
    {
      title: "Model",
      value: "set-model",
      description: sources.model === "env" ? `${view.model} (TTC_MODEL)` : view.model
    },
    authOption,
    {
      title: "Reset config",
      value: "reset-config",
      description: "Remove plugin config file"
    }
  ];

  dialog.setSize?.("medium");
  return dialog.replace(() => api.ui.DialogSelect({
    title: "Token Compression Settings",
    options,
    onSelect: (option) => {
      if (option.value === "toggle-enabled") {
        if (!offReason) return saveAndReturn(api, dialog, "toggle-enabled", !view.enabled);
        return;
      }
      if (option.value === "set-level") {
        return selectLevel(api, dialog, normalizeCompressionLevel(settings.compressionLevel));
      }
      if (option.value === "set-aggressiveness") {
        return promptValue(api, dialog, {
          title: "Custom Aggressiveness",
          placeholder: "0.1",
          value: String(view.aggressiveness),
          action: "set-aggressiveness"
        });
      }
      if (option.value === "set-min-chars") {
        return promptValue(api, dialog, {
          title: "Min Chars",
          placeholder: "400",
          value: String(view.minChars),
          action: "set-min-chars"
        });
      }
      if (option.value === "set-model") {
        return selectModel(api, dialog, view.model);
      }
      if (option.value === "ttc-login") {
        return promptLogin(api, dialog);
      }
      if (option.value === "ttc-logout") {
        return confirmLogout(api, dialog);
      }
      if (option.value === "reset-config") {
        return confirmReset(api, dialog);
      }
    }
  }));
}

function settingsCommands(api) {
  return [
    {
      title: TTC_SETTINGS_COMMAND_TITLE,
      value: TTC_SETTINGS_COMMAND_VALUE,
      description: "Configure token compression",
      category: "Token Compression",
      slash: {
        name: "token-compression",
        aliases: ["ttc"]
      },
      onSelect: (dialog) => openTtcSettingsMenu(api, dialog ?? api.ui?.dialog)
    },
    {
      title: TTC_LOGIN_COMMAND_TITLE,
      value: TTC_LOGIN_COMMAND_VALUE,
      description: "Set your TTC API key in the opencode auth store",
      category: "Token Compression",
      slash: {
        name: "ttc-login"
      },
      onSelect: (dialog) => promptLogin(api, dialog ?? api.ui?.dialog)
    },
    {
      title: TTC_LOGOUT_COMMAND_TITLE,
      value: TTC_LOGOUT_COMMAND_VALUE,
      description: "Remove the saved TTC API key from auth.json",
      category: "Token Compression",
      slash: {
        name: "ttc-logout"
      },
      onSelect: (dialog) => confirmLogout(api, dialog ?? api.ui?.dialog)
    }
  ];
}

export function registerTtcSettingsCommand(api) {
  if (!api.command?.register) return () => {};
  return api.command.register(() => settingsCommands(api));
}

export function registerV2TtcSettingsCommands(context) {
  const nativeDialog = context.ui.dialog;
  const dialog = { replace: (render) => render() };
  const api = {
    loginMessage: "Run `node scripts/cli.mjs login` from the plugin checkout or `opencode-ttc-plugin login` if installed. You can also set TTC_API_KEY in the OpenCode server environment.",
    ui: {
      dialog,
      toast: (input) => context.ui.toast.show(input),
      DialogAlert({ title, message }) {
        return nativeDialog.alert({ title, message });
      },
      async DialogConfirm({ onConfirm, onCancel, ...input }) {
        const confirmed = await nativeDialog.confirm(input);
        if (confirmed === true) return onConfirm?.();
        if (confirmed === false) return onCancel?.();
      },
      async DialogPrompt({ title, placeholder, value, onConfirm }) {
        const answer = await nativeDialog.prompt({ title, placeholder, value });
        if (answer !== undefined) return onConfirm?.(answer);
      },
      async DialogSelect({ onSelect, ...input }) {
        const value = await nativeDialog.select(input);
        const selected = input.options.find((option) => option.value === value);
        if (selected) return onSelect(selected);
      }
    }
  };
  context.keymap.layer(() => ({
    mode: "global",
    commands: settingsCommands(api).map(({ value, title, description, category, slash, onSelect }) => ({
      id: value,
      title,
      description,
      group: category,
      slash,
      palette: true,
      async run() {
        try {
          await onSelect(dialog);
        } catch {
          api.ui.toast({ variant: "error", message: "Could not open or update TTC settings." });
        }
      }
    }))
  }));
}
