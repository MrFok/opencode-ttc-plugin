/** @jsxImportSource @opentui/solid */
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import type { TuiPlugin } from "@opencode-ai/plugin/tui";
import type { Context } from "@opencode/plugin/tui/context";
import {
  emptySidebarStateText,
  formatMetricValue,
  formatPartLine,
  getStatusDotColor,
  loadAuthStatus,
  loadSidebarState,
  shouldRenderSidebarState,
  statusText
} from "./sidebar-state.js";
import { registerTtcSettingsCommand, registerV2TtcSettingsCommands } from "./settings.js";

type SidebarState = Awaited<ReturnType<typeof loadSidebarState>>;
type AuthStatus = Awaited<ReturnType<typeof loadAuthStatus>>;

function SidebarContent(props: {
  sessionID: string;
  colors: () => Parameters<typeof getStatusDotColor>[1] & {
    text: Context["theme"]["text"]["base"];
    textMuted: Context["theme"]["text"]["muted"];
  };
  messageCount: () => number;
  subscribe: (refresh: () => void) => () => void;
  separateServer?: boolean;
}) {
  const [state, setState] = createSignal<SidebarState>(null);
  const [loadedSessionID, setLoadedSessionID] = createSignal("");
  const [loadingSessionID, setLoadingSessionID] = createSignal("");
  const [authStatus, setAuthStatus] = createSignal<AuthStatus>({ hasKey: false, providerID: null, authPath: "" });
  const [refreshCount, setRefreshCount] = createSignal(0);
  const theme = props.colors;

  const refresh = async (sessionID = props.sessionID) => {
    setLoadingSessionID(sessionID);
    const [nextState, nextAuthStatus] = await Promise.all([
      loadSidebarState(sessionID),
      loadAuthStatus()
    ]);

    if (props.sessionID !== sessionID) return;
    setState(nextState);
    setLoadedSessionID(sessionID);
    setAuthStatus(nextAuthStatus);
    setLoadingSessionID("");
  };

  createEffect(() => {
    const sessionID = props.sessionID;
    refreshCount();
    void refresh(sessionID);
  });

  const unsubscribe = props.subscribe(() => setRefreshCount((count) => count + 1));
  const poll = setInterval(() => setRefreshCount((count) => count + 1), 2000);

  onCleanup(() => {
    clearInterval(poll);
    unsubscribe();
  });

  const sessionState = createMemo(() =>
    shouldRenderSidebarState(state(), loadedSessionID(), props.sessionID) ? state() : null
  );

  const usesCachedServerStatus = createMemo(() => {
    const config = sessionState()?.config;
    return !authStatus().hasKey && Boolean(props.separateServer && config?.authSource === "env" && config.hasApiKey);
  });

  const hasAuth = createMemo(() => authStatus().hasKey || usesCachedServerStatus());
  const visibleState = createMemo(() => hasAuth() ? sessionState() : null);

  const isLoadingCurrentSession = createMemo(() => loadingSessionID() === props.sessionID && !visibleState());

  const effectiveStatus = createMemo(() => {
    if (sessionState()?.config?.settingsInvalid) return "disabled";
    if (!hasAuth()) {
      return "missing_auth";
    }
    const current = visibleState();
    if (!props.separateServer && current?.status === "missing_auth") {
      return "waiting";
    }
    return current?.status;
  });

  const dotColor = createMemo(() => {
    if (usesCachedServerStatus()) return theme().textMuted;
    return getStatusDotColor(effectiveStatus(), theme());
  });

  const statusLine = createMemo(() => {
    if (sessionState()?.config?.settingsInvalid) return "disabled: invalid settings file";
    const current = visibleState();
    if (!current) {
      if (!hasAuth()) {
        return "missing TTC auth";
      }
      return emptySidebarStateText({
        loading: isLoadingCurrentSession(),
        messageCount: props.messageCount()
      });
    }
    if (usesCachedServerStatus() || (props.separateServer && current.status === "missing_auth")) {
      return `Last run: ${statusText(current)}`;
    }
    if (effectiveStatus() === "waiting") {
      return "authenticated — send a message to start compressing";
    }
    return statusText(current);
  });

  return (
    <box gap={0} paddingRight={1}>
      <box flexDirection="row" gap={0}>
        <text fg={dotColor()}>● </text>
        <text fg={theme().text}>Token Compression </text>
        <text fg={theme().textMuted}>{visibleState()?.config?.model ?? ""}</text>
      </box>
      <text fg={theme().textMuted}>{statusLine()}</text>
      <Show when={visibleState()} fallback={<text fg={theme().textMuted}>No metrics for this session yet</text>}>
        {(current) => (
          <box gap={0}>
            <box flexDirection="row" gap={0}>
              <text fg={theme().textMuted}>Last prompt: </text>
              <text fg={theme().textMuted}>
                {formatMetricValue(current().lastMessage.charsAfter, current().lastMessage.charsBefore)}
              </text>
            </box>
            <box flexDirection="row" gap={0}>
              <text fg={theme().textMuted}>Session: </text>
              <text fg={theme().textMuted}>
                {formatMetricValue(current().session.charsAfter, current().session.charsBefore)}
              </text>
            </box>
            <text fg={theme().textMuted}>{formatPartLine(current().session)}</text>
          </box>
        )}
      </Show>
    </box>
  );
}

const tui: TuiPlugin = async (api) => {
  registerTtcSettingsCommand(api);

  api.slots.register({
    order: 350,
    slots: {
      sidebar_content: (_ctx, props) => (
        <SidebarContent
          sessionID={props.session_id}
          colors={() => api.theme.current}
          messageCount={() => api.state.session.messages(props.session_id)?.length ?? 0}
          subscribe={(refresh) => {
            const onEvent = (event: { properties?: Record<string, unknown> }) => {
              const sessionID = event.properties?.sessionID;
              if (typeof sessionID !== "string" || sessionID === props.session_id) refresh();
            };
            const offMessage = api.event.on("message.updated", onEvent);
            const offStatus = api.event.on("session.status", onEvent);
            return () => { offMessage(); offStatus(); };
          }}
        />
      )
    }
  });
};

export default {
  id: "opencode-ttc-plugin",
  tui,
  setup(context: Context) {
    registerV2TtcSettingsCommands(context);
    context.ui.slot({
      append: "sidebar.content",
      render: (props) => (
        <SidebarContent
          sessionID={props.sessionID}
          separateServer
          colors={() => ({
            text: context.theme.text.base,
            textMuted: context.theme.text.muted,
            success: context.theme.text.feedback.success.base,
            error: context.theme.text.feedback.error.base
          })}
          messageCount={() => context.data.session.message.list(props.sessionID).length}
          subscribe={(refresh) => context.data.on("session.status", (event) => {
            if (event.data.sessionID === props.sessionID) refresh();
          })}
        />
      )
    });
  }
};
