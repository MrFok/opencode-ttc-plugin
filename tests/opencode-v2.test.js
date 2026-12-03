import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import server from "../opencode-plugins/server.js";
import { getSidebarStatePath } from "../opencode-plugins/ttc-message-transform-core.js";
import { getTtcSettingsConfigPath, registerV2TtcSettingsCommands } from "../tui/settings.js";

test("v2 context sends only verified user prompt text to the default Bear model", async (t) => {
  const state = await mkdtemp(join(tmpdir(), "ttc-v2-"));
  const originalEnv = process.env;
  process.env = {
    XDG_CONFIG_HOME: state,
    XDG_DATA_HOME: state,
    XDG_STATE_HOME: state,
    TTC_API_KEY: "ttc_test_key",
    TTC_MIN_CHARS: "1",
    TTC_COMPRESS_SYSTEM: "true",
    TTC_USE_GZIP: "false"
  };
  t.after(async () => {
    process.env = originalEnv;
    await rm(state, { recursive: true, force: true });
  });

  const text = "A synthetic test of prompt compression for an OpenCode request.";
  const stored = [
    { id: "prior", type: "user", text: "Prior conversation" },
    { id: "user", type: "user", text, skills: [{ text: "Private skill content" }] },
    { id: "synthetic", type: "synthetic", text: "Internal context" }
  ];
  let hook;
  const readContext = t.mock.fn(async () => stored);
  await server.setup({ session: {
    context: readContext,
    async hook(name, callback) {
      assert.equal(name, "context");
      hook = callback;
    }
  } });
  const fetch = t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    json: async () => ({ output: "Test OpenCode prompt compression.", original_input_tokens: 14, output_tokens: 6 })
  }));
  const part = (value) => ({ type: "text", text: value });
  const event = {
    sessionID: "session",
    system: [part("Internal instructions")],
    messages: stored.map((message) => ({
      id: message.id,
      role: "user",
      content: [...(message.skills ?? []).map((skill) => part(skill.text)), part(message.text)]
    }))
  };
  event.messages[1].content.push(part("Private attachment content"));

  await hook(event);

  assert.deepEqual(readContext.mock.calls[0].arguments, [{ sessionID: "session" }]);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, request] = fetch.mock.calls[0].arguments;
  assert.equal(url, "https://api.thetokencompany.com/v1/compress");
  assert.equal(request.redirect, "error");
  assert.deepEqual(JSON.parse(request.body), { model: "bear-2.5", input: text, compression_settings: { aggressiveness: 0.1 } });
  assert.equal(stored[1].text, text);
  assert.deepEqual(event.messages.map((message) => message.content.map((entry) => entry.text)), [
    ["Prior conversation"],
    ["Private skill content", "Test OpenCode prompt compression.", "Private attachment content"],
    ["Internal context"]
  ]);
  assert.deepEqual(event.system, [part("Internal instructions")]);
  const readMetrics = async () => JSON.parse(await readFile(getSidebarStatePath(event.sessionID), "utf8"));
  assert.equal((await readMetrics()).session.exactTokensSaved, 8);

  stored.push({ id: "file-only", type: "user", text: "" });
  event.messages.push({ id: "file-only", role: "user", content: [part("Another private attachment")] });
  await hook(event);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal((await readMetrics()).status, "waiting");
});

test("v2 registers the existing slash commands and lets native dialogs dismiss", async () => {
  let commands;
  let alert;
  const select = test.mock.fn();
  registerV2TtcSettingsCommands({
    ui: { dialog: {
      async alert(input) { alert = input; },
      async confirm() { return undefined; },
      select
    } },
    keymap: { layer: (build) => { commands = build().commands; } }
  });

  assert.deepEqual(commands.map(({ slash }) => slash), [
    { name: "token-compression", aliases: ["ttc"] }, { name: "ttc-login" }, { name: "ttc-logout" }
  ]);
  await commands[1].run();
  await commands[2].run();
  assert.equal(select.mock.callCount(), 0);
  assert.match(alert.message, /opencode-ttc-plugin login/);
});

test("v2 reports rejected settings writes in the TUI", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ttc-v2-settings-"));
  const originalEnv = process.env;
  process.env = { ...originalEnv, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home };
  t.after(async () => {
    process.env = originalEnv;
    await rm(home, { recursive: true, force: true });
  });
  await writeFile(join(home, "opencode"), "A file where the settings directory would be");

  const toast = t.mock.fn();
  let settings;
  registerV2TtcSettingsCommands({
    ui: { dialog: { select: async () => "set-min-chars", prompt: async () => "60" }, toast: { show: toast } },
    keymap: { layer: (build) => { settings = build().commands.find((command) => command.id === "ttc.settings"); } }
  });

  await settings.run();
  assert.deepEqual(toast.mock.calls.map(({ arguments: args }) => args[0].variant), ["error"]);
});

test("v2 sends no TTC request after a TUI disable or after its settings file becomes invalid", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "ttc-v2-disable-"));
  const originalEnv = process.env;
  process.env = {
    XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_STATE_HOME: home,
    TTC_API_KEY: "ttc_test_key", TTC_ENABLED: "true", TTC_MIN_CHARS: "1"
  };
  t.after(async () => {
    process.env = originalEnv;
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(join(home, "opencode"));
  const text = "The original user prompt must reach the model unchanged.";
  let hook;
  const context = t.mock.fn(async () => [{ id: "user", type: "user", text }]);
  await server.setup({ session: { context, hook: async (_name, run) => { hook = run; } } });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response('{"output":"Shortened prompt"}'));

  let settings;
  let selection = "toggle-enabled";
  const select = async () => {
    const selected = selection;
    selection = undefined;
    return selected;
  };
  registerV2TtcSettingsCommands({
    ui: { dialog: { select }, toast: { show() {} } },
    keymap: { layer: (build) => { settings = build().commands.find((command) => command.id === "ttc.settings"); } }
  });
  await settings.run();
  const configPath = getTtcSettingsConfigPath();
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).enabled, false);

  const checkDisabled = async () => {
    const part = { type: "text", text };
    await hook({ sessionID: "session", system: [], messages: [{ id: "user", role: "user", content: [part] }] });
    assert.equal(part.text, text);
    assert.equal(context.mock.callCount(), 0);
    assert.equal(fetch.mock.callCount(), 0);
    return JSON.parse(await readFile(getSidebarStatePath("session"), "utf8"));
  };
  assert.equal((await checkDisabled()).status, "disabled");
  for (const malformed of ['{"enabled":false,', '[]', '{"enabled":"unknown"}']) {
    await writeFile(configPath, malformed);
    assert.equal((await checkDisabled()).config.settingsInvalid, true);
  }
  process.env.TTC_ENABLED = "false";
  await writeFile(configPath, '{"enabled":true}');
  assert.equal((await checkDisabled()).status, "disabled");
});
