import legacyPlugin from "./ttc-message-transform.js";
import { resolveRuntimeConfig, transformMessagesWithTtc } from "./ttc-message-transform-core.js";

async function transformContext(context, event, config, options) {
  const { sessionID } = event;
  const selected = [];

  if (config.enabled && config.apiKey) {
    // The request projects synthetic, shell, and skill messages as user turns too.
    const storedMessages = await context.session.context({ sessionID });
    const usersByID = new Map(storedMessages
      .filter((message) => message.type === "user")
      .map((message) => [message.id, message]));
    for (const message of event.messages.toReversed()) {
      if (message.role !== "user" || !message.id) continue;
      const stored = usersByID.get(message.id);
      if (!stored) continue;

      const index = (stored.skills ?? []).filter((skill) => skill.text !== undefined).length;
      const part = message.content[index];
      const draft = stored.text && part?.type === "text" && !part.synthetic && part.text === stored.text
        ? { id: index, type: "text", text: part.text }
        : null;
      selected.push({ messageID: message.id, part, draft });
      if (!config.compressHistory) break;
    }
    selected.reverse();
  }

  await transformMessagesWithTtc({
    input: { sessionID },
    output: {
      messages: selected.map(({ messageID, draft }) => ({
        info: { id: messageID, sessionID, role: "user" },
        parts: draft ? [draft] : []
      }))
    },
    config,
    ...options
  });

  for (const { part, draft } of selected) {
    if (draft && part.text !== draft.text) part.text = draft.text;
  }
}

export default {
  id: "opencode-ttc-plugin",
  // OpenCode v1 calls server(). OpenCode v2 calls setup().
  server: legacyPlugin,
  async setup(context) {
    const cache = new Map();
    const sessionStats = new Map();
    await context.session.hook("context", async (event) => {
      let runtime;
      try {
        runtime = await resolveRuntimeConfig();
        await transformContext(context, event, runtime.config, {
          cache,
          sessionStats,
          authSource: runtime.apiKeyResolution.source
        });
      } catch {
        if (runtime?.config.debug) console.warn("TTC context compression failed open.");
      }
    });
  }
};
