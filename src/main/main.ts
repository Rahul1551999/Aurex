import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { app, BrowserWindow, dialog, ipcMain, session, shell, utilityProcess, type UtilityProcess } from 'electron';
import { NativeActionSchema, RegisterAppSchema, validateRendererCommand, type AssistantEvent, type NativeAction, type NativeActionResult, type UtilityCommand } from '../shared/contracts';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;

let mainWindow: BrowserWindow | null = null;
let assistantProcess: UtilityProcess | null = null;
let wakeProcess: ReturnType<typeof spawn> | null = null;
let dictationProcess: ReturnType<typeof spawn> | null = null;
const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
const executableSelections = new Map<string, { executablePath: string; displayPath: string; expiresAt: number }>();

function utilityEntry(): string { return path.join(__dirname, 'utility-entry.cjs'); }

function sendAssistantEvent(event: AssistantEvent): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  mainWindow.webContents.send('jarvis:event', event);
}

function startAssistant(): void {
  assistantProcess = utilityProcess.fork(utilityEntry(), [], {
    serviceName: 'Aurex Assistant Core',
    stdio: 'pipe',
    env: { ...process.env, JARVIS_DATA_DIR: app.getPath('userData') },
  });
  assistantProcess.on('message', (message: { type: string; id?: string; result?: unknown; error?: string; event?: AssistantEvent; action?: unknown }) => {
    if (message.type === 'event' && message.event) sendAssistantEvent(message.event);
    if (message.type === 'native-request' && message.id) {
      void handleNativeAction(message.action).then((result) => assistantProcess?.postMessage({ type: 'native-response', id: message.id, result }));
    }
    if (message.type === 'response' && message.id) {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.result);
    }
  });
  assistantProcess.on('exit', () => {
    assistantProcess = null;
    for (const request of pending.values()) request.reject(new Error('The assistant core stopped unexpectedly. Restart Aurex.'));
    pending.clear();
    sendAssistantEvent({ type: 'assistant-unavailable', message: 'The assistant core stopped unexpectedly. Restart Aurex.' });
  });
  assistantProcess.stderr?.on('data', (data) => console.error(`[assistant] ${String(data).trim()}`));
}

async function handleNativeAction(input: unknown): Promise<NativeActionResult> {
  const parsed = NativeActionSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'The native action failed validation.' };
  const action: NativeAction = parsed.data;
  if (action.kind === 'open-url') {
    const destination = new URL(action.url);
    if (!['http:', 'https:'].includes(destination.protocol) || destination.username || destination.password) return { ok: false, error: 'Unsafe website destination rejected.' };
    try { await shell.openExternal(destination.toString()); return { ok: true, data: { openRequested: true } }; }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Could not open the default browser.' }; }
  }
  const executablePath = path.win32.normalize(action.executablePath);
  if (!path.win32.isAbsolute(executablePath) || path.win32.extname(executablePath).toLowerCase() !== '.exe' || !existsSync(executablePath)) {
    return { ok: false, error: 'The registered executable no longer exists or is invalid.' };
  }
  return new Promise((resolve) => {
    const child = spawn(executablePath, [], { detached: true, stdio: 'ignore', shell: false, windowsHide: false });
    child.once('error', (error) => resolve({ ok: false, error: error.message }));
    child.once('spawn', () => { child.unref(); resolve({ ok: true, data: { launchRequested: true, readinessVerified: false, processId: child.pid } }); });
  });
}

function callAssistant(command: UtilityCommand, payload: unknown): Promise<unknown> {
  if (!assistantProcess) return Promise.reject(new Error('The assistant core is unavailable.'));
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try { assistantProcess!.postMessage({ id, command, payload }); }
    catch (error) {
      pending.delete(id);
      reject(error instanceof Error ? error : new Error('The assistant core is unavailable.'));
    }
  });
}

function listenWithWindowsSpeech(): Promise<string> {
  if (dictationProcess) return Promise.reject(new Error('Speech recognition is already listening.'));
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$available = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()',
    "$selected = $available | Where-Object { $_.Culture.Name -eq 'en-IN' } | Select-Object -First 1",
    "if ($null -eq $selected) { $selected = $available | Where-Object { $_.Culture.Name -eq 'en-GB' } | Select-Object -First 1 }",
    "if ($null -eq $selected) { $selected = $available | Where-Object { $_.Culture.Name -eq 'en-US' } | Select-Object -First 1 }",
    "if ($null -eq $selected) { throw 'No English Windows speech recognizer is installed.' }",
    '$recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($selected.Id)',
    '$recognizer.SetInputToDefaultAudioDevice()',
    '$recognizer.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))',
    '$result = $recognizer.Recognize([TimeSpan]::FromSeconds(15))',
    'if ($null -ne $result) { [Console]::Out.Write($result.Text) }',
    '$recognizer.Dispose()',
  ].join('; ');
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, shell: false });
    dictationProcess = child;
    let output = ''; let error = '';
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (dictationProcess === child) dictationProcess = null;
      callback();
    };
    child.stdout?.on('data', (chunk) => { output += String(chunk); });
    child.stderr?.on('data', (chunk) => { error += String(chunk); });
    child.once('error', (cause) => finish(() => reject(new Error(`Could not start Windows speech recognition: ${cause.message}`))));
    child.once('close', (code) => {
      finish(() => {
        if (code !== 0) reject(new Error(error.trim() || 'Windows speech recognition failed. Check your microphone and installed speech language.'));
        else resolve(output.trim());
      });
    });
  });
}

function stopDictationListener(): void {
  if (!dictationProcess) return;
  dictationProcess.kill(); dictationProcess = null;
}

function stopWakeWordListener(): void {
  if (!wakeProcess) return;
  wakeProcess.kill(); wakeProcess = null;
}

function startWakeWordListener(): void {
  if (wakeProcess || dictationProcess) return;
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$available = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()',
    "$selected = $available | Where-Object { $_.Culture.Name -eq 'en-IN' } | Select-Object -First 1",
    "if ($null -eq $selected) { $selected = $available | Where-Object { $_.Culture.Name -eq 'en-GB' } | Select-Object -First 1 }",
    "if ($null -eq $selected) { $selected = $available | Where-Object { $_.Culture.Name -eq 'en-US' } | Select-Object -First 1 }",
    "if ($null -eq $selected) { throw 'No English Windows speech recognizer is installed.' }",
    '$recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($selected.Id)',
    '$choices = [System.Speech.Recognition.Choices]::new()',
    "$choices.Add([string[]]@('Aurex','Oryx','Orex','Aurics'))",
    '$builder = [System.Speech.Recognition.GrammarBuilder]::new($choices)',
    '$builder.Culture = $selected.Culture',
    '$recognizer.LoadGrammar([System.Speech.Recognition.Grammar]::new($builder))',
    '$recognizer.SetInputToDefaultAudioDevice()',
    '$result = $recognizer.Recognize()',
    "if ($null -ne $result -and $result.Confidence -ge 0.28) { [Console]::Out.WriteLine('WAKE'); [Console]::Out.Flush() }",
    '$recognizer.Dispose()',
  ].join('; ');
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, shell: false });
  wakeProcess = child;
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += String(chunk);
    if (!output.includes('WAKE')) return;
    output = ''; stopWakeWordListener();
    mainWindow?.webContents.send('jarvis:wake-word');
  });
  child.once('error', (cause) => {
    if (wakeProcess === child) wakeProcess = null;
    console.error(`[wake-word] ${cause.message}`);
  });
  child.once('close', () => { if (wakeProcess === child) wakeProcess = null; });
}

function registerIpc(): void {
  ipcMain.handle('jarvis:set-interface-mode', (event, input: unknown) => {
    if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Unauthorized IPC sender');
    if (!input || typeof input !== 'object' || !['orb', 'chat', 'settings'].includes((input as { mode?: string }).mode ?? '')) throw new Error('Invalid interface mode');
    // Dashboard modes now change content in place; the workstation window remains stable.
  });
  ipcMain.handle('jarvis:start-wake-word', (event) => {
    if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Unauthorized IPC sender');
    startWakeWordListener();
  });
  ipcMain.handle('jarvis:listen', (event) => {
    if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Unauthorized IPC sender');
    stopWakeWordListener();
    return listenWithWindowsSpeech();
  });
  ipcMain.handle('jarvis:invoke', (event, input: unknown) => {
    if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Unauthorized IPC sender');
    if (!input || typeof input !== 'object') throw new Error('Invalid IPC request');
    const { command, payload } = input as { command?: unknown; payload?: unknown };
    if (typeof command !== 'string') throw new Error('Invalid IPC command');
    const validated = validateRendererCommand(command, payload);
    return callAssistant(validated.command, validated.payload);
  });
  ipcMain.handle('jarvis:pick-executable', async (event) => {
    if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Unauthorized IPC sender');
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Register an application with Aurex', buttonLabel: 'Register executable',
      filters: [{ name: 'Windows applications', extensions: ['exe'] }], properties: ['openFile', 'dontAddToRecent'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const executablePath = path.win32.normalize(result.filePaths[0]);
    if (!path.win32.isAbsolute(executablePath) || path.win32.extname(executablePath).toLowerCase() !== '.exe') throw new Error('Select a Windows .exe file.');
    const selectionToken = randomUUID();
    executableSelections.set(selectionToken, { executablePath, displayPath: executablePath, expiresAt: Date.now() + 10 * 60_000 });
    return { selectionToken, fileName: path.win32.basename(executablePath), displayPath: executablePath };
  });
  ipcMain.handle('jarvis:register-app', (event, input: unknown) => {
    if (!mainWindow || event.sender.id !== mainWindow.webContents.id) throw new Error('Unauthorized IPC sender');
    const validated = RegisterAppSchema.parse(input);
    const selection = executableSelections.get(validated.selectionToken);
    executableSelections.delete(validated.selectionToken);
    if (!selection || selection.expiresAt < Date.now()) throw new Error('The executable selection expired. Choose the file again.');
    return callAssistant('addRegisteredApp', { name: validated.name, executablePath: selection.executablePath, displayPath: selection.displayPath });
  });
}

function createWindow(): void {
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === 'media');
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => callback(permission === 'media'));
  mainWindow = new BrowserWindow({
    width: 1480, height: 900, minWidth: 960, minHeight: 640,
    backgroundColor: '#020706', show: false, frame: true, transparent: false,
    autoHideMenuBar: true, resizable: true, alwaysOnTop: false, hasShadow: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow.once('ready-to-show', () => { mainWindow?.maximize(); mainWindow?.show(); });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, target) => {
    const current = mainWindow?.webContents.getURL();
    if (current && new URL(target).origin !== new URL(current).origin) event.preventDefault();
  });
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) void mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  else void mainWindow.loadFile(path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`));
}

app.whenReady().then(() => { startAssistant(); registerIpc(); createWindow(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
app.on('before-quit', () => { stopWakeWordListener(); stopDictationListener(); assistantProcess?.kill(); });
