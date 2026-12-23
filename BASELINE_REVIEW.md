# Aurex Baseline Review

Date: 23 December 2026

## Baseline outcome

Aurex has a verified Windows desktop baseline. The existing renderer, preload bridge, Electron main process, assistant utility process, Ollama provider, bounded tool loop, permissions, SQLite storage, and voice lifecycle were reviewed without adding new product capabilities or changing the dashboard design.

The baseline passes type-checking, all automated tests, and an unpacked Windows packaging build.

## Capabilities verified from code

### Process and trust boundaries

- The React renderer is sandboxed and has no Node.js integration.
- The preload exposes a fixed `JarvisApi`; renderer commands are validated with Zod before reaching the assistant utility process.
- The main process verifies the sending WebContents for every IPC handler.
- The assistant core runs in an Electron utility process and owns Ollama calls, tool orchestration, permissions, and SQLite persistence.
- External navigation and new Electron windows are denied.
- Electron fuses disable Run-as-Node, `NODE_OPTIONS`, and CLI inspection, and require ASAR integrity.

### Ollama and streaming

- Model discovery uses the configured Ollama `/api/tags` endpoint.
- Chat uses streaming `/api/chat` responses and emits incremental renderer events.
- Missing models, unavailable Ollama, malformed streams, unsupported tool calling, cancellation, and tool-call limits map to explicit provider errors.
- A selected model is required before generation starts.

### Tools, validation, and permissions

- Seven tools are registered: `open_app`, `open_website`, `get_system_info`, `get_battery_status`, `create_note`, `list_notes`, and `read_note`.
- Tool inputs are runtime-validated before permission checks or execution.
- App launching accepts only a registered app ID and launches the picker-selected `.exe` directly without shell use or arguments.
- Website opening accepts only normalized HTTP/HTTPS URLs without embedded credentials.
- Note operations are confined to UUID-named files in the Aurex notes directory.
- Exact one-time approval data is generated from validated arguments.
- Tool execution has timeouts, cancellation signals, a six-call request limit, persistent activity state, and sanitized results.
- Repeated identical tool calls within one generation reuse the first execution result instead of repeating the action.
- The UI reports tool success from execution activity, not from model narration. App readiness is explicitly not claimed.

### Cancellation and approvals

- Cancelling a generation aborts the provider and rejects pending approvals.
- Partial streamed assistant text is persisted on user cancellation.
- A cancelled approval cannot later be resolved or execute its tool.
- Tool activities transition to cancelled when approval is denied or the request is cancelled.

### Persistence

- Conversations, visible messages, settings, registered apps, and sanitized tool activities persist in SQLite.
- Foreign keys and WAL mode are enabled.
- Conversation deletion cascades to messages and tool activities.
- Hidden model reasoning is not stored.
- Runtime databases, notes, conversations, logs, dependencies, builds, environment files, and common credential formats are excluded by `.gitignore`.

### Voice and shutdown

- Wake-word and dictation recognition use separate Windows System.Speech processes.
- Starting dictation stops the wake-word listener.
- Speech output completes before wake-word listening is rearmed, reducing self-triggering risk.
- Voice requests that require tools follow the same model, validation, permission, and approval path as typed requests.
- UI-only voice commands are limited to showing/hiding chat, opening settings, and creating a conversation.
- Application shutdown stops wake-word recognition, stops active dictation, aborts active generations, rejects pending approvals, terminates the utility process, and closes SQLite.

## Confirmed issues and fixes

1. **Overlapping dictation processes**
   - Issue: repeated direct `jarvis.listen()` calls could create more than one Windows speech-recognition PowerShell process.
   - Fix: the main process now tracks the active dictation child, rejects concurrent listening, prevents wake-word startup during dictation, clears the reference exactly once, and kills it during application shutdown.

2. **Stuck UI after utility-process failure**
   - Issue: an unexpected assistant utility-process exit rejected pending IPC calls but did not clear renderer generation or approval state.
   - Fix: the main process now emits an `assistant-unavailable` event. The renderer cancels speech output, clears generation and approvals, marks the core disconnected, and displays a restart message.

3. **Approval cancellation was not observable immediately**
   - Issue: `cancelRequest` resolved pending approvals internally but did not emit `approval-resolved`, leaving cleanup dependent on a later generation event.
   - Fix: cancellation now emits a denied resolution event. A regression test verifies that a stale approval cannot subsequently be approved.

4. **Unsafe active-generation shutdown sequence**
   - Issue: shutdown aborted active generations and immediately closed SQLite; the asynchronous cancellation handler could then attempt to persist partial text to the closed database.
   - Fix: the assistant core now enters an idempotent shutdown state before aborting work and suppresses post-shutdown persistence/events. A regression test covers shutdown during an active generation.

5. **Unverified startup success wording**
   - Issue: the spoken greeting claimed Aurex was online before Ollama availability had been established.
   - Fix: the greeting now states only that the interface is ready. Ollama/core availability remains a separate verified UI state.

## Remaining issues by severity

### High

None confirmed in the reviewed scope.

### Medium

- **Local data is not encrypted at rest.** Conversation content, settings, registered executable paths, and tool activity are plain SQLite data under the Windows user profile. Windows account/filesystem protection is currently the only at-rest boundary.
- **OS actions cannot be recalled after acceptance.** Cancellation prevents pending approvals and stops waiting for native responses, but it cannot undo a browser URL or application launch after Windows has accepted it.
- **No automatic utility-process recovery.** Failure is now reported accurately and safely, but recovery still requires restarting Aurex.

### Low

- Wake-word startup failures that occur after the PowerShell process is spawned are written as a generic diagnostic and are not asynchronously reflected in the voice status.
- Windows System.Speech behavior, installed recognizer selection, microphone permissions, and acoustic self-trigger resistance depend on the host machine and require manual verification.
- Packaging is unsigned, so Windows reputation warnings are expected for distributed builds.
- The configured Ollama endpoint may be any user-supplied HTTP(S) URL. Conversation content is therefore sent to that endpoint by design; the settings screen must be treated as a trusted-user control.

## Automated checks run

| Check | Command | Result |
| --- | --- | --- |
| TypeScript | `npm run typecheck` (through `npm run check`) | Passed |
| Automated tests | `npm test` (through `npm run check`) | 8 test files, 19 tests passed |
| Combined verification | `npm run check` | Passed |
| Production bundle and unpacked Windows package | `npm run package` | Passed for win32 x64; no installer generated |
| Commit candidate secret scan | `rg` over non-ignored text files | No credential values found; only the `.gitignore` credential path matched |
| Ignore verification | `git check-ignore` | Runtime SQLite, smoke logs/profiles, builds, and verification screenshots are ignored |

The packaging command emitted Node's experimental `glob` warning after successful packaging; it did not fail the build.

## Checks requiring manual Windows verification

- Real microphone capture with the installed Windows English recognizer.
- Wake-word accuracy and confirmation that Aurex does not hear its own greeting or spoken reply.
- Rapid/repeated microphone activation and confirmation that only one dictation process exists.
- Closing Aurex while wake-word recognition, dictation, generation, and an approval are active; confirm no PowerShell or Electron utility child remains.
- Real Ollama streaming with the selected installed model.
- Tool calling with a model that supports functions and error handling with a model that does not.
- Native app launch and default-browser opening, including denial and cancellation timing.
- Packaged application launch, SQLite reopen, history restoration, and native module loading.
- Forced utility-process termination and confirmation that the dashboard clears processing/approval state and reports that restart is required.

## Short manual test checklist

1. Launch the packaged app and verify the dashboard loads with no developer console errors.
2. With Ollama stopped, verify the UI reports offline and does not claim the AI core is ready.
3. Start Ollama, select a tool-capable model, send a message, and confirm streamed text completes and persists after restart.
4. Trigger the microphone repeatedly; verify only one recognizer listens and wake-word recognition is paused during dictation and speech output.
5. Request an unapproved website or note creation, cancel while approval is visible, and verify the action does not run and the approval disappears.
6. Approve a registered app launch and verify activity says launch requested, not app ready.
7. Cancel a streaming answer and verify partial text is preserved without duplicate tool execution.
8. Force-stop the assistant utility process and verify generation/approval state clears with an explicit restart message.
9. Exit during listening and during generation; confirm no child PowerShell or Aurex utility process remains.
10. Restart Aurex and verify conversations, settings, registered apps, and tool activity are restored.
