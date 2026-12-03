# Opencode The Token Company Plugin

OpenCode message-transform plugin + sidebar widget for [The Token Company](https://thetokencompany.com/) (YC W26).

TTC compresses LLM prompts by removing low-signal tokens based on context and semantic intent. This plugin wires that into OpenCode so bloated context (long file dumps, verbose tool output, repeated boilerplate) gets shrunk before it hits your LLM provider. You keep the same models, just fewer tokens and faster turns.

The sidebar reads redacted per-session metrics from local state. It never stores prompt text, compressed output, request bodies, or API keys.

[![npm version](https://img.shields.io/npm/v/@drfok/opencode-ttc-plugin.svg)](https://www.npmjs.com/package/@drfok/opencode-ttc-plugin)
[![npm downloads](https://img.shields.io/npm/dy/@drfok/opencode-ttc-plugin)](https://www.npmjs.com/package/@drfok/opencode-ttc-plugin)
[![License: ISC](https://img.shields.io/badge/License-ISC-blue.svg)](./LICENSE)
[![X (Twitter)](https://img.shields.io/badge/X-%40drf0k-111111.svg)](https://x.com/drf0k)

## Requirements

- OpenCode 2.4.3 for the v2 server and TUI plugin. OpenCode v1 also has a legacy server entrypoint.
- Node.js 20 or newer
- A TTC API key from <https://thetokencompany.com/>

## 1) Setup

### OpenCode v2 from this checkout

Published `0.1.5` targets OpenCode v1. For v2, append this checkout's absolute path to `plugins` in `opencode.json`.

```json
{
  "plugins": ["/absolute/path/to/opencode-ttc-plugin"]
}
```

From the checkout, set up or verify your credential.

```bash
node scripts/cli.mjs login
node scripts/cli.mjs doctor --verbose
```

The server reads TTC entries already saved in `auth.json`. You can also set `TTC_API_KEY` in the server's environment. The TUI and server need access to the same config, data, and state directories for settings and the sidebar to work together. A key supplied only to the server appears in the sidebar as a last-run status after OpenCode processes a request.

### Published package for OpenCode v1

```bash
opencode plugin @drfok/opencode-ttc-plugin@0.1.5 --global
npm install -g @drfok/opencode-ttc-plugin@0.1.5
opencode-ttc-plugin login
opencode-ttc-plugin doctor --verbose
```

On v1, you can also use `opencode auth login` and select `opencode-ttc-plugin`. If your v1 build requires a standalone server file, run `opencode-ttc-plugin install` after installing the CLI helper.

For non-interactive login, pipe the key into the appropriate `login --stdin` command. Use the masked TTY login or stdin to keep the key out of shell history and process arguments.

## 2) Sidebar

The `Token Compression` row in the opencode sidebar shows live per-session state.

**Status dot colors**

| Color | Meaning |
| --- | --- |
| green | active, skipped, fallback, or no reduction — all normal operating states |
| red | `missing auth` or `disabled` |

**Status line examples**

| Status line | What it means |
| --- | --- |
| `active` | Last message compressed successfully |
| `authenticated — send a message to start compressing` | Key present, no message has triggered compression yet (overrides stale `missing_auth` from a previous state file) |
| `skipped: code fence, below threshold` | Last message had parts that were intentionally not compressed, with reason counts |
| `fallback: request failed open` | TTC API errored; original text was passed through unchanged |
| `no reduction` | TTC returned output that wasn't smaller than the input; original used |
| `missing TTC auth` | No API key found. Follow the credential steps in [Setup](#1-setup). |
| `disabled` | Compression is off through the settings file or `TTC_ENABLED` |
| `disabled: invalid settings file` | The config could not be read or parsed. Repair it or explicitly reset it to resume compression. |
| `waiting for metrics` | State file not written yet (e.g. brand-new session, no messages) |

The sidebar shows the configured `model` next to the title. The model shown is exactly what gets sent to the TTC API — it cannot change on its own. If it ever looks wrong, see [Troubleshooting](#8-troubleshooting).

## 3) Slash commands

| Command | Action |
| --- | --- |
| `/ttc` | Open the Token Compression settings menu (enable/disable, level, aggressiveness, min chars, model, reset) |
| `/ttc-login` | Show safe API-key login instructions |
| `/ttc-logout` | Remove the saved TTC entry from `auth.json` after confirmation |

The `/ttc` menu shows `Add API key` or `Remove API key` based on the saved entry in `auth.json`. `Add API key` opens the same safe instructions as `/ttc-login`. Removing the saved entry leaves any `TTC_API_KEY` override or OpenCode-managed credential in place.

The model picker lists verified TTC compression models and accepts custom IDs for enterprise fine-tunes. See [Models](#6-models).

## 4) CLI reference

```bash
opencode-ttc-plugin install                         # install the legacy v1 standalone server file
opencode-ttc-plugin uninstall                       # remove the legacy v1 standalone server file
opencode-ttc-plugin doctor                          # setup/auth checks
opencode-ttc-plugin doctor --verbose                # show effective config sources + known models + sidebar state path
opencode-ttc-plugin login                           # interactive TTY prompt (echo off), writes key with mode 0o600
opencode-ttc-plugin login --stdin                   # read key from stdin — use for CI: printf '%s' "$KEY" | opencode-ttc-plugin login --stdin
opencode-ttc-plugin logout                          # remove TTC auth entries (current and legacy IDs)
opencode-ttc-plugin config get                      # print plugin config + effective aggressiveness
opencode-ttc-plugin config set level <level>        # low | balanced | high | max
opencode-ttc-plugin config set aggressiveness <n>   # 0..1 numeric
opencode-ttc-plugin config set <setting> <value>    # any behavior setting from the table below
opencode-ttc-plugin config reset                    # remove plugin config file
```

## 5) Configuration

All config is optional. Defaults work for most users.

`enabled: false` in the settings file or `TTC_ENABLED=false` in the server environment stops compression on subsequent requests. Either setting can turn it off. An unreadable or invalid settings file also stops compression while OpenCode continues with the original prompt. CLI and TUI edits preserve an invalid file so you can repair it or explicitly reset it. Resetting restores the enabled default.

The settings menu labels environment overrides visible to the TUI. If the TUI and server have different environments, the server's environment controls requests.

### Aggressiveness

The main knob. Higher = more tokens removed.

```bash
opencode-ttc-plugin config set level balanced   # recommended
opencode-ttc-plugin config set aggressiveness 0.15   # exact numeric override
```

| Level | Aggressiveness | Typical use |
| --- | --- | --- |
| `low` | `0.05` | Minimal changes — financial, legal, medical |
| `balanced` | `0.10` | **Default.** Good savings with stable quality |
| `high` | `0.20` | Stronger compression |
| `max` | `0.30` | Most aggressive preset |

Per TTC's docs (`https://thetokencompany.com/docs/compression`):
- `0.05–0.15` Light — financial reports, legal contracts, medical records
- `0.15–0.4` Moderate — meeting transcripts, call recordings, scraped page content
- `0.4–0.9` Aggressive — chat history summarization, replacing compact

**Resolution order:** `TTC_AGGRESSIVENESS` env → `~/.config/opencode/ttc-plugin.json` → built-in default (`balanced` = `0.1`).

### Behavior settings

CLI config is the normal path; env vars are advanced overrides.

| Setting | Default | What it does | CLI |
| --- | --- | --- | --- |
| `enabled` | `true` | Master on/off switch for the transform hook | `config set enabled true` |
| `model` | `bear-2.5` | TTC model sent to `/v1/compress` (see [Models](#6-models)) | `config set model bear-1.2` |
| `minChars` | `400` | Skip compression for text shorter than this | `config set min-chars 400` |
| `timeoutMs` | `2000` | Per-request timeout | `config set timeout-ms 2000` |
| `maxRetries` | `1` | Retry count for retryable TTC failures (429, 5xx) | `config set max-retries 1` |
| `retryBackoffMs` | `100` | Backoff base between retries (linear) | `config set retry-backoff-ms 100` |
| `useGzip` | `true` | gzip the request body to TTC | `config set use-gzip true` |
| `compressSystem` | `false` | OpenCode v1 only. Also compress eligible `system` messages | `config set compress-system false` |
| `compressHistory` | `false` | Also compress older `user` turns, not just the latest | `config set compress-history false` |
| `debug` | `false` | Emit extra plugin debug logs | `config set debug false` |
| `cacheMaxEntries` | `1000` | Max in-memory dedupe cache entries | `config set cache-max-entries 1000` |
| `toastOnActive` | `false` | OpenCode v1 activation toast | `config set toast-on-active true` |
| `toastOnIdleSummary` | `false` | OpenCode v1 idle summary toast | `config set toast-on-idle-summary true` |

The TTC request body contains the eligible text as `input`, the selected `model`, and `compression_settings.aggressiveness`.

**Env overrides (optional):** `TTC_ENABLED`, `TTC_MODEL`, `TTC_MIN_CHARS`, `TTC_TIMEOUT_MS`, `TTC_MAX_RETRIES`, `TTC_RETRY_BACKOFF_MS`, `TTC_USE_GZIP`, `TTC_COMPRESS_SYSTEM`, `TTC_COMPRESS_HISTORY`, `TTC_DEBUG`, `TTC_CACHE_MAX_ENTRIES`, `TTC_TOAST_ON_ACTIVE`, `TTC_TOAST_ON_IDLE_SUMMARY`, `TTC_AGGRESSIVENESS`.

## 6) Models

| Model | Use |
| --- | --- |
| `bear-2.5` | Default general-purpose compression model |
| `bear-2-meeting-2` | Meeting transcripts |
| `bear-2` | General-purpose model recommended in [TTC's compression docs](https://thetokencompany.com/docs/compression) |
| `bear-1.2` | Lower-latency compression |

Select a model in `/ttc` → **Model**, or run `opencode-ttc-plugin config set model bear-2.5`. `/v1/compress` takes the base ID and a separate aggressiveness setting. Use the plugin's compression level or custom aggressiveness to adjust how much the model removes.

## 7) What gets compressed

**Selection:**
- By default, only the latest `user` turn is compressed (avoids re-compressing unchanged history every turn).
- On v2, the `context` hook compresses the user's own prompt text for the primary model request. Persisted prompts, attachments, synthetic turns, assembled system instructions, and separate requests such as compaction and title generation keep their original content.
- On v1, `compressSystem: true` adds eligible `system` messages.
- `compressHistory: true` adds older `user` turns.
- `assistant` messages are never compressed.

**Skip patterns** (a part that matches is passed through unchanged):

| Reason | What triggers it |
| --- | --- |
| `below threshold` | Text shorter than `minChars` |
| `code fence` | Contains a `` ``` `` fence |
| `diff` | Looks like a `diff --git` blob, `+++`/`---`/`@@` hunks |
| `stack trace` | Python-style traceback or `Exception:` line |
| `JSON` | Whole message is a JSON object or array |
| `schema` | JSON Schema markers (`$schema`, `tool_calls`, `properties`, etc.) |
| `synthetic` | Opencode-internal synthetic parts |
| `empty` / `non-text` | Empty string or non-text part |

These protect content where compression could mangle semantics. They are hardcoded; there is no per-pattern toggle today.

## 8) Troubleshooting

**`missing TTC auth` after I logged in**
The sidebar polls the opencode auth store every 2s, so it should clear on its own. If it doesn't, run `opencode-ttc-plugin doctor` and confirm the key is detected under either `opencode-ttc-plugin` (new) or `the-token-company-plugin` (legacy) — both are read.

**Sidebar shows a model I didn't configure (e.g. `bear-2.0`)**
The sidebar shows exactly what the plugin is configured to send. `bear-2.0` is **not** a real model id. Common causes:
- A `model` key left in `~/.config/opencode/ttc-plugin.json` from a previous `/ttc` selection
- `TTC_MODEL` exported in your shell
- A typo from the old free-text prompt

Run `opencode-ttc-plugin doctor --verbose` to see the effective `model` and its source. Reset with `opencode-ttc-plugin config reset`, then re-pick from the curated list via `/ttc`.

**OpenCode v1 `opencode auth login` keeps asking for two keys**
That's expected — one is your LLM provider key (OpenAI/Anthropic/etc), the other is the TTC key. They're separate flows. Use `opencode-ttc-plugin login` (CLI) or `opencode auth login` → pick provider `opencode-ttc-plugin`. There is no separate custom prompt in the TUI.

**Compression isn't firing**
Check the sidebar status line. If it says `skipped: ...`, the message matched a [skip pattern](#7-what-gets-compressed) or was below `minChars`. Lower `minChars` (`config set min-chars 100`) or check that your message isn't mostly code/JSON.

**Sidebar metrics reset after switching sessions or restarting OpenCode**
Metrics are keyed by OpenCode session id and persisted under the hashed state path shown by `opencode-ttc-plugin doctor --verbose`. Switching sessions may show `new session` or `waiting for first compression` for sessions TTC has not processed yet, but returning to a processed session should restore its sidebar totals. After restarting OpenCode, the next compression in that session hydrates from the persisted state before writing new totals, so cumulative metrics should not reset.

**Doctor says `auth store ... set under 'the-token-company-plugin'`**
That's the legacy provider id from before v0.1.5. It still works — the plugin reads both. Your next `login` writes under the new `opencode-ttc-plugin` id and also clears the legacy entry; you can `logout` once to clear the legacy entry if you want a clean store.

**A non-TTC provider key disappeared from `auth.json`**
The auth store is written with atomic temp+rename (no partial files) but is not serialized across concurrent writers. If you ran `opencode-ttc-plugin login` at the exact moment `opencode auth login` was rotating another provider's key, the slower writer wins and the other's update can be dropped. Rare in practice (both are user-initiated, single-shot). Recovery: re-enter the dropped key via `opencode auth login`.

## 9) Security and network policy

- **Egress pinned** to `https://api.thetokencompany.com/v1/compress`. Custom/invalid `TTC_BASE_URL` is ignored.
- **Redirects rejected.** Fetch follows no redirects.
- **Auth store writes are atomic.** The CLI writes a temporary file with mode `0o600` and renames it into place. The directory uses mode `0o700`. The CLI refuses corrupt stores and symlinks at the store path.
- **No key in argv.** `login` never accepts `--key <value>` (would leak via `ps aux` and shell history). Use the TTY prompt (echo off) or `--stdin`.
- **XDG fallback.** A relative or non-absolute `XDG_DATA_HOME` is ignored and falls back to `$HOME/.local/share` to prevent the key being written to the working directory.
- **Sidebar state is metadata only.** Written under `${XDG_STATE_HOME:-~/.local/state}/opencode/ttc-plugin` with hashed session filenames. Contains aggregate counts and token/character savings only — no prompts, compressed output, request bodies, or API keys.
- **First compression request may trip a firewall prompt.** That's expected outbound traffic to `api.thetokencompany.com`.

## License

ISC — see [LICENSE](./LICENSE).
