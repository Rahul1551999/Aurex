import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { JarvisDatabase } from '../storage/database';
import type { NativeActionClient, ToolDefinition } from './contracts';
import type { NoteStore } from './notes';

const execFileAsync = promisify(execFile);
const EmptyInputSchema = z.object({}).strict();
const OpenAppInputSchema = z.object({ app_id: z.string().min(1).max(80).regex(/^[a-z0-9-]+$/) }).strict();
export const OpenWebsiteInputSchema = z.object({
  url: z.string().trim().max(8_192).transform((value, context) => {
    try {
      const parsed = new URL(value);
      if (!['http:', 'https:'].includes(parsed.protocol)) { context.addIssue({ code: 'custom', message: 'Only HTTP and HTTPS URLs are allowed.' }); return z.NEVER; }
      if (parsed.username || parsed.password) { context.addIssue({ code: 'custom', message: 'URLs with embedded credentials are not allowed.' }); return z.NEVER; }
      if (!parsed.hostname) { context.addIssue({ code: 'custom', message: 'The URL must include a hostname.' }); return z.NEVER; }
      parsed.hash = '';
      return parsed.toString();
    } catch { context.addIssue({ code: 'custom', message: 'Enter a valid absolute URL.' }); return z.NEVER; }
  }),
}).strict();
const CreateNoteInputSchema = z.object({ title: z.string().trim().min(1).max(100), content: z.string().trim().min(1).max(100_000) }).strict();
const ReadNoteInputSchema = z.object({ note_id: z.string().uuid() }).strict();

function permissionFor(tool: ToolDefinition['id'], settings: { autoApproveTools: string[] }): 'none' | 'approval' {
  return settings.autoApproveTools.includes(tool) ? 'none' : 'approval';
}

function objectParameters(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: 'object', additionalProperties: false, properties, required };
}

async function probeBattery(signal: AbortSignal): Promise<{ available: boolean; levelPercent?: number; charging?: boolean; status: string }> {
  if (process.platform !== 'win32') return { available: false, status: 'Battery status is only implemented for Windows in Stage 2.' };
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const executable = path.join(systemRoot, 'System32', 'wbem', 'WMIC.exe');
  try {
    const { stdout } = await execFileAsync(executable, ['Path', 'Win32_Battery', 'Get', 'EstimatedChargeRemaining,BatteryStatus', '/Format:List'], {
      windowsHide: true, timeout: 5_000, signal, encoding: 'utf8', maxBuffer: 64 * 1024,
    });
    const level = /EstimatedChargeRemaining=(\d+)/i.exec(stdout)?.[1];
    const statusCode = Number(/BatteryStatus=(\d+)/i.exec(stdout)?.[1]);
    if (level === undefined) return { available: false, status: 'No battery was reported. This may be a desktop or battery data may be unavailable.' };
    const charging = [6, 7, 8, 9, 11].includes(statusCode);
    return { available: true, levelPercent: Number(level), charging, status: charging ? 'charging' : 'not charging' };
  } catch {
    return { available: false, status: 'Battery information is unavailable on this computer.' };
  }
}

export function createBuiltInTools(storage: JarvisDatabase, notes: NoteStore, native: NativeActionClient): ToolDefinition[] {
  const openApp: ToolDefinition<z.infer<typeof OpenAppInputSchema>, Record<string, unknown>> = {
    id: 'open_app', description: 'Open an application registered by the user. The app_id must be one of the supplied IDs.', risk: 'external-action',
    inputSchema: OpenAppInputSchema,
    modelParameters: () => {
      const apps = storage.listRegisteredApps();
      return objectParameters({ app_id: { type: 'string', enum: apps.map((app) => app.id), description: apps.map((app) => `${app.id}: ${app.name}`).join('; ') || 'No applications are registered.' } }, ['app_id']);
    },
    permission: (_input, settings) => permissionFor('open_app', settings),
    approvalSummary: (input) => `Open registered application “${storage.getRegisteredApp(input.app_id)?.name ?? input.app_id}”`,
    exactArguments: (input) => ({ app_id: input.app_id, app_name: storage.getRegisteredApp(input.app_id)?.name ?? 'Unknown app' }),
    execute: async (input, context) => {
      const app = storage.getRegisteredApp(input.app_id);
      if (!app) throw new Error('The requested application is not in the user-managed allowlist.');
      const result = await native.execute({ kind: 'launch-app', executablePath: app.executablePath }, context.signal);
      if (!result.ok) throw new Error(result.error ?? 'Application launch failed.');
      return { appId: app.id, appName: app.name, launchRequested: true, readinessVerified: false, ...result.data };
    },
    sanitizeResult: (output) => `Launch requested for ${String(output.appName)}. App readiness was not verified.`, timeoutMs: 10_000,
  };

  const openWebsite: ToolDefinition<z.infer<typeof OpenWebsiteInputSchema>, Record<string, unknown>> = {
    id: 'open_website', description: 'Open an HTTP or HTTPS URL in the default browser. Unapproved domains require user confirmation.', risk: 'external-action',
    inputSchema: OpenWebsiteInputSchema,
    modelParameters: () => objectParameters({ url: { type: 'string', description: 'An absolute HTTP or HTTPS URL without embedded credentials.' } }, ['url']),
    permission: (input, settings) => settings.approvedDomains.includes(new URL(input.url).hostname.toLowerCase()) ? 'none' : 'approval',
    approvalSummary: (input) => `Open ${input.url} in the default browser`, exactArguments: (input) => ({ destination: input.url }),
    execute: async (input, context) => {
      const result = await native.execute({ kind: 'open-url', url: input.url }, context.signal);
      if (!result.ok) throw new Error(result.error ?? 'Could not open the website.');
      return { destination: input.url, openRequested: true };
    },
    sanitizeResult: (output) => `Browser open requested for ${String(output.destination)}.`, timeoutMs: 10_000,
  };

  const systemInfo: ToolDefinition<Record<string, never>, Record<string, unknown>> = {
    id: 'get_system_info', description: 'Get non-identifying Windows version, CPU, memory, and uptime information.', risk: 'read', inputSchema: EmptyInputSchema,
    modelParameters: () => objectParameters({}), permission: (_input, settings) => permissionFor('get_system_info', settings),
    approvalSummary: () => 'Read basic non-identifying system information', exactArguments: () => ({}),
    execute: async () => ({
      windows: { version: os.version(), release: os.release() },
      cpu: { model: os.cpus()[0]?.model ?? 'Unknown', logicalCores: os.cpus().length },
      memory: { totalBytes: os.totalmem(), freeBytes: os.freemem() }, uptimeSeconds: Math.round(os.uptime()),
    }),
    sanitizeResult: () => 'Returned Windows version, CPU, total/free RAM, and uptime.', timeoutMs: 5_000,
  };

  const battery: ToolDefinition<Record<string, never>, Awaited<ReturnType<typeof probeBattery>>> = {
    id: 'get_battery_status', description: 'Get battery charge level and charging status when Windows exposes it.', risk: 'read', inputSchema: EmptyInputSchema,
    modelParameters: () => objectParameters({}), permission: (_input, settings) => permissionFor('get_battery_status', settings),
    approvalSummary: () => 'Read battery level and charging status', exactArguments: () => ({}),
    execute: async (_input, context) => probeBattery(context.signal),
    sanitizeResult: (output) => output.available ? `Battery ${output.levelPercent}%, ${output.status}.` : output.status, timeoutMs: 7_000,
  };

  const createNote: ToolDefinition<z.infer<typeof CreateNoteInputSchema>, { id: string; title: string; createdAt: string }> = {
    id: 'create_note', description: 'Create a plain-text note in the dedicated Aurex notes directory.', risk: 'write', inputSchema: CreateNoteInputSchema,
    modelParameters: () => objectParameters({ title: { type: 'string', maxLength: 100 }, content: { type: 'string', maxLength: 100000 } }, ['title', 'content']),
    permission: (_input, settings) => permissionFor('create_note', settings), approvalSummary: (input) => `Create note “${input.title}”`,
    exactArguments: (input) => ({ title: input.title, content: input.content }),
    execute: async (input) => ({ ...(await notes.create(`${input.title}\n\n${input.content}`)), title: input.title }),
    sanitizeResult: (output) => `Created note “${output.title}” with ID ${output.id}.`, timeoutMs: 5_000,
  };

  const listNotes: ToolDefinition<Record<string, never>, Awaited<ReturnType<NoteStore['list']>>> = {
    id: 'list_notes', description: 'List notes in the dedicated Aurex notes directory using safe note IDs.', risk: 'read', inputSchema: EmptyInputSchema,
    modelParameters: () => objectParameters({}), permission: (_input, settings) => permissionFor('list_notes', settings),
    approvalSummary: () => 'List Aurex notes', exactArguments: () => ({}), execute: async () => notes.list(),
    sanitizeResult: (output) => `Listed ${output.length} note${output.length === 1 ? '' : 's'}.`, timeoutMs: 5_000,
  };

  const readNote: ToolDefinition<z.infer<typeof ReadNoteInputSchema>, { id: string; content: string }> = {
    id: 'read_note', description: 'Read one Aurex note by its note_id. Arbitrary paths are not accepted.', risk: 'read', inputSchema: ReadNoteInputSchema,
    modelParameters: () => objectParameters({ note_id: { type: 'string', format: 'uuid' } }, ['note_id']),
    permission: (_input, settings) => permissionFor('read_note', settings), approvalSummary: (input) => `Read Aurex note ${input.note_id}`,
    exactArguments: (input) => ({ note_id: input.note_id }), execute: async (input) => notes.read(input.note_id),
    sanitizeResult: (output) => `Read note ${output.id} (${output.content.length} characters).`, timeoutMs: 5_000,
  };

  return [openApp, openWebsite, systemInfo, battery, createNote, listNotes, readNote];
}
