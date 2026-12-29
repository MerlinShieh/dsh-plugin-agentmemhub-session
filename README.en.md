# dsh-plugin-agentmemhub-session

English | [中文](README.md)

A DSH plugin (Host + Web client) for **AgentMemHub**: it makes direct memory writes reliably carry the **real ID of the writing DSH session** instead of relying on the server's "scan the most recently active session" inference, and adds an **AgentMemHub memory** entry in the left navigation for searching memories, writing new ones and checking the engine status.

> ⚠️ **Strongly depends on the AgentMemHub main project and cannot run standalone.** This plugin is a DSH integration component for [AgentMemHub](https://github.com/MerlinShieh/AgentMemHub). It contains no memory storage, retrieval or scoring implementation of its own. Without the AgentMemHub main project installed and configured (with a working `python -m agentmemhub mcp`), the plugin may load, but memory save/search/status cannot work.

Supported DSH: `>=0.4.0-rc.1 <0.5.0-0` (declared in `engines.dsh`). Node: `>=20`. The plugin package itself has no npm runtime dependencies and adds no long-running service or port; at runtime it depends on AgentMemHub's MCP stdio service.

![Icon](icon.svg)

## Dependency (hard-bound to the AgentMemHub main project)

- **Main project**: [MerlinShieh/AgentMemHub](https://github.com/MerlinShieh/AgentMemHub) (implemented and verified against the current `feat/slim-4.0` code). This plugin is only its session-identity adapter and front-end entry on the DSH side, not a standalone product.
- **Runtime prerequisite**: the AgentMemHub main project is installed and its Python environment can run `python -m agentmemhub mcp`; the plugin config `mcpCommand` / `mcpArgs` / `mcpCwd` points to that main project. The `cordis.patch.yml` in this repository contains the author's local paths; change them for your machine.
- **Native fallback tool**: the DSH `agentmemhub` MCP server still needs to be configured according to AgentMemHub's documentation (this plugin does not start or manage it). The wrapper tool and the panel use the plugin's own stdio MCP connection, which also depends on the main project.
- **No fallback storage**: when the main project is unavailable, the plugin will not switch to local files, a separate database or another memory engine; it fails with an explicit error.
- **Is the 8086 web service required?** No. The panel and tools call the main project over stdio MCP and work while the 8086 web service is stopped; the main project and its `agentmemhub` module must still be installed and runnable.

## What it does

| Mode | Behaviour |
|---|---|
| **A: system prompt injection** | On every system-prompt assembly, dynamically renders an `agentmemhub:session-context` section (`order: 3150`, `interpolate: false`) from the `session.id` passed to **that** assembly. The prompt gives `dsh:<Session.id>`, so the model can pass `source_session_id` explicitly when calling the native `mcp__agentmemhub__memory_save` without running a shell to look up the ID. |
| **C: wrapper tool (C2 independent MCP channel)** | Registers `agentmemhub_memory_save`, whose schema does not contain `source_session_id`. At execution it reads only `exec.agent.session.id`, builds `source_session_id = dsh:<id>`, and calls `memory_save` through the plugin's own AgentMemHub stdio MCP channel. Each call starts one MCP subprocess (line-delimited JSON-RPC: `initialize` → `notifications/initialized` → `tools/call`) and reaps it afterwards; cancellation and timeout propagate. |

Default `mode: both` (A+C): the Skill prefers the wrapper tool; if the model still calls the native tool, A instructs it to pass the current session ID as a fallback.

## Front-end entry (Web panel)

After enabling the plugin, the DSH left navigation gains a global entry **AgentMemHub memory** (`sidebar.panellist`, id `agentmemhub`). Clicking it opens the central main panel (`main`, key `agentmemhub`):

- **Status**: entering the panel calls `memory_stats` to check the AgentMemHub engine; use Refresh to check again. The header shows connected/unavailable and a status summary.
- **Search**: enter a topic or question, choose the number of results (5/8/15/30) and scope (all/native/external feed) and call `memory_search` for semantic retrieval. Results are shown as returned by AgentMemHub in a scrollable, copyable area.
- **Write**: fill in content, importance, type, TTL days, topic, project root, tags and an audit note and call `memory_save`. Duplicate content returns AgentMemHub's idempotent error and is not stored twice.

The panel uses a same-origin Host API: `POST /dsh-plugin-agentmemhub-session/api` with body `{"action":"status"|"search"|"save", ...}`. The Host checks the method and same-origin policy (rejects `sec-fetch-site: cross-site` and mismatched Origin/Host), limits the request body to 1 MiB, and aborts the MCP subprocess when the client disconnects via `AbortController`.

The panel and Agent tools share the plugin's own AgentMemHub stdio MCP channel, so the panel does not depend on whether the 8086 web service is running (it works with the web service stopped as long as `mcpCommand` is configured correctly).

> Panel writes are initiated directly by the user, are not bound to an Agent session, and do not send `source_session_id`; AgentMemHub resolves the source by its own rules. Agent writes through the `agentmemhub_memory_save` tool still bind the current DSH session automatically.

To extend search/write/lifecycle features later, add tabs to the `main` panel and actions to the Host's `runAgentMemHubUiAction`; if Agent tools and the UI should share one operation, put the logic in a Host method and call it from both.

### Why C2 uses its own stdio channel instead of nested `ctx.tools.execute()` (C1)

The design first tried C1: the wrapper tool calls the registered `mcp__agentmemhub__memory_save` again through `ctx.tools.execute()`. On DSH `0.4.0-rc.1` with the **Auto permission preset**, that path failed in practice: `dsh-experimental-auto-review` requires every native call to have a matching entry in the session's `tool/call` log. An inner call without `log` fails with `auto-review: the pending root call is missing or ambiguous in the session log` and its body never runs. Passing `log` to the inner call would append an extra `tool/result` without a matching assistant tool-call to the session surface, which may break later model requests.

Following the fallback in §4.6 of the design, C2 gives the wrapper tool its own independent channel to the AgentMemHub MCP server. The outer `agentmemhub_memory_save` is still a DSH native tool and passes through DSH permission and automatic review in full; it no longer nests another DSH tool call, so there is no second root tool-call log or review conflict. The native `mcp__agentmemhub__memory_save` remains available (not hidden) as the A fallback.

### Guarantees and boundaries

- **Deterministic source**: the wrapper tool trusts only the calling Agent object. If the model passes `source_session_id` or unknown fields, they are dropped and replaced with the current session ID.
- **No auto-filled `source_project`**: `session.header.cwd` is a workspace root, not a specific project root; `source_project` is only forwarded from an explicit value.
- **Native tool is not hidden**: the plugin does not call `tools.restrict()`; native `memory_save` remains usable. The plugin does not aim to make bypassing the wrapper impossible.
- **Errors and cancellation**: MCP `isError` fails as-is; subprocess startup failure/early exit/timeout produce clear diagnostics; outer cancellation immediately aborts and reaps the subprocess; no Agent or no valid session ID rejects the write.
- **Whoever writes records their own ID**: subagents, forks, sides and rewinds each use their own `Session.id`; a resumed session keeps the same ID.
- **Not done**: no backfilled session IDs for historical memories, no changes to Wiki L1 buckets, no changes to AgentMemHub data tables.

## Installation

> **Prerequisite**: install and configure the AgentMemHub main project first (see its README), confirm `python -m agentmemhub mcp` works, and configure the `agentmemhub` MCP server in DSH. Then install this plugin and point `mcpCommand` / `mcpCwd` in its configuration to your AgentMemHub installation.

> ⚠️ **Enable after installing**: installing adds the package to the profile but may not enable it; open **Settings → Plugins** and turn on `dsh-plugin-agentmemhub-session` (the official plugin manager / `plugin_manager` does it for you).

### Option 1: GitHub (recommended)

```bash
dsh plugin --profile <profile> add "github:MerlinShieh/dsh-plugin-agentmemhub-session"
```

### Option 2: Release tarball (offline/intranet)

```bash
dsh plugin --profile <profile> add https://github.com/MerlinShieh/dsh-plugin-agentmemhub-session/releases/download/v0.2.0/dsh-plugin-agentmemhub-session-0.2.0.tgz
```

### Option 3: Official desktop app (Settings page)

The official desktop app exclusively owns the `desktop` profile: use **Settings → Plugins → Add plugin** and provide one of the install sources above (or a local directory), then enable the plugin. The plugin manager's `install_bundle` also works.

### Option 4: Local path (development)

In DSH open **Plugins → Add plugin** and select this directory, or install the local directory through the plugin manager's `install_bundle`. After changing source code, disable and re-enable the plugin on the Plugins page to reload (Host code changes may require an app restart).

The package exports `./client`, `./locale/*.json` and `./icon` in `package.json`, so Plugin Manager can read the title, description and icon.

## Configuration

Default configuration in `cordis.patch.yml`:

```yaml
- insert:
    - id: agentmemhub-session
      name: 'dsh-plugin-agentmemhub-session'
      config:
        mode: both
        memoryToolName: mcp__agentmemhub__memory_save
        wrapperToolName: agentmemhub_memory_save
        sectionOrder: 3150
        mcpCommand: 'D:\data\vibeCoding\Agent_Memory\AgentMemHub\.venv\Scripts\python.exe'
        mcpArgs: [-m, agentmemhub, mcp]
        mcpCwd: 'D:\data\vibeCoding\Agent_Memory\AgentMemHub'
        mcpEnv:
          PYTHONIOENCODING: utf-8
          PYTHONUTF8: '1'
        mcpRawToolName: memory_save
        mcpCallTimeoutMs: 120000
```

| Key | Default | Description |
|---|---|---|
| `mode` | `both` | `prompt` (A only), `wrapper` (C only), or `both` (A+C). |
| `memoryToolName` | `mcp__agentmemhub__memory_save` | Native tool name given in prompt A (native fallback); change it together with the MCP `serverName`. |
| `wrapperToolName` | `agentmemhub_memory_save` | Wrapper tool name; must differ from `memoryToolName`. |
| `sectionOrder` | `3150` | Prompt section order, after `MCP_SERVERS` (3100). |
| `mcpCommand` | `''` | **Required**: Python executable of the AgentMemHub main project. Both the wrapper and the panel depend on it (the patch in this repo contains the author's local path; change it for other machines). |
| `mcpArgs` | `['-m','agentmemhub','mcp']` | Arguments for the stdio MCP subprocess. |
| `mcpCwd` | `''` | Subprocess working directory; recommended to be the AgentMemHub project root so config/data paths resolve. |
| `mcpEnv` | `{}` | Extra environment variables; the plugin always also sets `PYTHONIOENCODING=utf-8` and `PYTHONUTF8=1`. |
| `mcpRawToolName` | `memory_save` | Raw MCP tool name (not the DSH `mcp__...` namespaced name). |
| `mcpCallTimeoutMs` | `120000` | Timeout per MCP call (1–600000 ms). |

Invalid config (unknown mode, invalid tool names, identical tool names, non-numeric order, invalid MCP config) fails at plugin activation. With an empty `mcpCommand`, A still injects the prompt, but the wrapper/panel clearly report "MCP channel is not configured". Again: `mcpCommand` must point to the Python environment of the **AgentMemHub main project**.

## Working with the `save-memory` Skill

Skill repository: [MerlinShieh/Agent-skill-save-memory](https://github.com/MerlinShieh/Agent-skill-save-memory).

- **Plugin installed (A+C)**: prefer `agentmemhub_memory_save` and do not pass `source_session_id`; only when the wrapper is unavailable fall back to the native `mcp__agentmemhub__memory_save`, and in that case set `source_session_id` to the `dsh:<id>` given in the system prompt.
- **Native tool only / plugin not installed**: do not run a shell just to obtain an ID and do not guess or use the "most recently active session"; omitting the parameter lets the server fall back.
- `source_project` should preferably be passed explicitly as the absolute project path; the session ID is only for provenance and does not decide the project bucket.

## Verification

### Unit tests

```powershell
cd dsh-plugin-agentmemhub-session
npm test
npm run check
```

Coverage: A multi-session/missing/invalid IDs, `interpolate: false`, section name/order, unload cleanup, concurrency; C schema without `source_session_id`, forged field override, `source_project` pass-through and no auto-fill from `header.cwd`, missing Agent rejection, MCP business errors, unknown tool/startup failure/early exit diagnostics, timeout/cancel cleanup, concurrent session isolation, custom tool names; front-end sidebar/main slot registration, client locale dictionaries, Host API status/search/save, form pass-through, same-origin/method/JSON validation. `test/fake-mcp-server.mjs` is a minimal line-delimited JSON-RPC stdio MCP server started by the tests.

### Real DSH session

1. After installing and enabling, **start a new session** and confirm the system prompt contains the current `session-...`, equal to `$env:DSH_SESSION_ID`.
2. Confirm the session tool list contains `agentmemhub_memory_save` while native `mcp__agentmemhub__memory_save` still exists.
3. Use the wrapper tool to save a test memory clearly marked in `note`, then confirm in `logs/memory.log` under the AgentMemHub root:
   - `source_session_origin: "param"`;
   - `source_session_id: "dsh:<that session ID>"`.
4. Save from two concurrent DSH sessions and confirm each record's `source_session_id` is its own session ID.
5. Click **AgentMemHub memory** in the DSH left navigation, confirm the central panel opens, status shows connected, a known topic searches with results, and a test content can be written (confirm acceptance of a production database write first).

> Confirm production database test writes are acceptable, or use an AgentMemHub test database/sandbox. The automated tests in this repository do not write the production database.

## Disable / rollback

- Disable or remove the plugin on the **Plugins** page, or change `mode`; prompt section, wrapper tool, left entry and main panel are released by Cordis when the plugin unloads, and new sessions no longer show the old ID.
- Native `memory_save` remains available and the Skill documents the native fallback; disabling the plugin restores the old "server inference or explicit environment variable" behaviour.
- Manage config changes through the DSH plugin manager/config layer rather than hand-editing the profile's `package.json` or `cordis.patch.yml`.

## Development

```
dsh-plugin-agentmemhub-session/
├─ index.js                 # A + C2, Host API (zero npm runtime dependencies)
├─ client.js                # Left entry + main panel (React from DSH browser module table)
├─ cordis.patch.yml
├─ package.json
├─ locale/{zh,en}.json
├─ icon.svg
├─ README.md
├─ README.en.md
└─ test/
   ├─ session-context.test.mjs
   ├─ wrapper.test.mjs
   ├─ ui-api.test.mjs
   ├─ client.test.mjs
   └─ fake-mcp-server.mjs
```

Implementation follows DSH `0.4.0-rc.1`: `dsh-system-prompt` (`PromptSection.text` dynamic evaluation, `section()`), `dsh-tools` (`ToolDefinition` / `ToolRunContext`), `dsh-mcp-client` (MCP result shapes), `dsh-experimental-auto-review` (Auto preset review constraints), DSH client slots (`sidebar.panellist` / `main`) and AgentMemHub `agentmemhub/mcp_server.py`'s line-delimited JSON-RPC stdio protocol. The plugin imports no DSH package and registers plain `ToolDefinition` objects; the client uses the `window.__ModuleLoader__.load` lazy factory and theme tokens, with no dependency resolution or build step.
