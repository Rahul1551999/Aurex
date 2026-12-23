# Aurex — Voice-first local AI assistant

Aurex is a local-first Windows desktop AI assistant with a full-screen neural command dashboard, microphone input, spoken replies, and a small set of explicit, validated laptop-control tools through Ollama tool calling.

Aurex does not provide arbitrary shell access, code execution, general file management, browser automation, screen control, or smart-home integration. Model output is never treated as a command.

## Included

- Electron desktop shell with React, TypeScript, and Vite
- Streaming Ollama chat with persistent SQLite conversations and settings
- Voice input through the Web Speech API with a Windows-native speech-recognition fallback, plus optional spoken replies
- Tool-call/result conversation loop so Ollama can incorporate real results into its final response
- Runtime-validated tool inputs, per-tool timeouts, cancellation, duplicate-action prevention, and a six-tool-call limit per user request
- Exact user approvals and persistent activity records sourced from execution state rather than model narration
- Native-picker application allowlist and approved website domains
- Dedicated, traversal-safe Aurex notes directory
- Clear handling for unavailable Ollama, missing models, models that reject tool calling, permission denial, and failed tools

## Architecture and security

```text
Sandboxed React renderer
        | fixed, typed preload API
        v
Electron main process
  - validates renderer IPC
  - native executable picker
  - direct app launch (no shell, no arguments)
  - default-browser open
        | validated messages
        v
Electron utility process
  - assistant/tool loop
  - tool registry and permission broker
  - Ollama provider
  - SQLite and note storage
```

The renderer has context isolation and sandboxing enabled, no Node integration, and only the methods exposed by `JarvisApi`. Main-process IPC verifies its sender and validates payloads. External navigation and new windows are denied. Electron fuses disable Run-as-Node, `NODE_OPTIONS`, and CLI inspect arguments.

The model receives JSON schemas and can request only registered tools. Every request is validated again before execution. It cannot provide executable paths, application arguments, note paths, shell strings, or code. Internal tool-call messages are used only for the active Ollama request; hidden reasoning is not stored. The database records only visible chat messages and sanitized tool activity.

## Stage 2 tools

| Tool | Behavior and boundary |
| --- | --- |
| `open_app` | Accepts only a registered app ID. The main process launches its picker-selected `.exe` directly with no arguments and `shell: false`. Success means the OS accepted the launch request; readiness is not verified. |
| `open_website` | Accepts normalized HTTP/HTTPS URLs only. Embedded credentials and other schemes are rejected. Exact approved hostnames open directly; other destinations require a one-time exact approval. |
| `get_system_info` | Returns Windows version/release, CPU model/logical cores, total/free RAM, and uptime. Hostname, user, serial, UUID, and network identifiers are excluded. |
| `get_battery_status` | Uses the fixed Windows battery query executable when available. Returns level and charging state, or a graceful unavailable/desktop result. No model input reaches the query. |
| `create_note` | Creates a new UUID-named UTF-8 text file in the Jarvis notes directory using exclusive creation. The model cannot select a path or overwrite a note. |
| `list_notes` | Lists only UUID note files in the Jarvis notes directory. |
| `read_note` | Reads a note by validated UUID only. Arbitrary paths are rejected. |

Local data is normally stored at:

- Database: `%APPDATA%\Aurex\jarvis.sqlite3`
- Notes: `%APPDATA%\Aurex\notes`

## Prerequisites

- Windows 10 or 11, x64
- Node.js 22 LTS and npm 10+
- [Ollama](https://ollama.com/download/windows) installed and running
- An Ollama model with tool-calling support

For example:

```powershell
ollama pull qwen3
```

Tool support depends on the selected model. If Ollama explicitly rejects tools, Jarvis asks you to choose a tool-capable model. Models that ignore tool schemas can still answer ordinary chat but will not reliably control tools.

## Development launch

```powershell
cd D:\AI
npm install
npm start
```

Open **Settings** and:

1. Refresh and select a tool-capable Ollama model.
2. Use **Choose .exe** to register applications with friendly names.
3. Add exact website hostnames that may open without prompting.
4. Select routine tools that may run directly. Unselected tools request one-time approval.

Approvals are bound to one validated tool call and display the exact arguments. Cancelling generation rejects pending approvals and propagates cancellation to active tools.

## Permissions

- Basic system, battery, list-note, and read-note tools are authorized by default and can be disabled in Settings.
- Opening registered apps and creating notes require approval by default; either can be marked routine in Settings.
- Approved website hostnames open directly. Unapproved hostnames always require approval regardless of other routine settings.
- Removing an app immediately removes it from future model tool schemas and execution lookup.
- Permission decisions are one-time unless explicitly represented by a Settings authorization.

## Checks and packaging

```powershell
npm run check
npm run package
npm run package:win
```

| Command | Purpose |
| --- | --- |
| `npm start` / `npm run dev` | Start Forge/Vite development mode |
| `npm run typecheck` | Type-check all processes and tests |
| `npm test` | Run focused Vitest tests once |
| `npm run test:watch` | Run tests in watch mode |
| `npm run check` | Run type-checking and all tests |
| `npm run package` | Build an unpacked Windows app |
| `npm run make` | Build configured Windows distributables |
| `npm run package:win` | Build Windows x64 installer and ZIP |

Outputs are written under `out`. The unpacked executable is `out\Aurex-win32-x64\Aurex.exe`; installer and ZIP artifacts are beneath `out\make`.

## Manual Stage 2 verification

1. Start Jarvis, select a tool-capable model, and confirm ordinary streaming chat still works.
2. Register Calculator or Notepad through the native picker. Ask Jarvis to open it, approve if prompted, and confirm activity moves through requested, awaiting approval, running, and completed. The result should say launch requested, not app ready.
3. Ask to open an unapproved HTTPS URL. Confirm the exact URL is shown, deny once, then retry and approve. Add its hostname in Settings and confirm it can then open directly.
4. Ask for system and battery status. Confirm no identifying data is returned and a desktop/unavailable battery is handled cleanly.
5. Ask Jarvis to create a note, then list and read it. Confirm files appear only in `%APPDATA%\Jarvis\notes` with UUID filenames.
6. Start an approval and press stop. Confirm the approval disappears and activity becomes cancelled.
7. Close and reopen Jarvis. Confirm chat history, settings, app registrations, domains, and activity remain.
8. Select a model without tool support and request an action. Confirm Jarvis displays the tool-support error without executing anything.

## Current limitations

- Tool selection and final wording depend on the Ollama model. Jarvis treats only execution events as authoritative.
- Application readiness is not detected; only successful process spawn is reported.
- Approved domains are exact hostnames, not wildcard rules.
- Battery percentage depends on Windows exposing `Win32_Battery` through the fixed WMIC executable; newer Windows installations without WMIC return unavailable.
- Notes are plain text without edit, delete, arbitrary import, or arbitrary destination support.
- Installers are unsigned unless code signing is configured separately.

## Source layout

- `src/renderer` - React UI, approvals, activity, and settings
- `src/preload` - narrow context bridge
- `src/main` - window lifecycle, native picker/actions, and validated IPC
- `src/assistant/core.ts` - bounded tool-call loop and cancellation
- `src/assistant/providers` - provider interface and Ollama implementation
- `src/assistant/storage` - SQLite persistence
- `src/assistant/tools` - schemas, registry, permission broker, executor, and built-in tools
- `src/shared` - runtime-validated contracts shared across boundaries
- `tests` - Stage 1 and Stage 2 focused tests
