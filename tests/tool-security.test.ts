import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JarvisDatabase } from '../src/assistant/storage/database';
import { OpenWebsiteInputSchema, createBuiltInTools } from '../src/assistant/tools/builtin';
import { NoteStore } from '../src/assistant/tools/notes';
import { DefaultToolRegistry } from '../src/assistant/tools/registry';
import { ToolExecutor } from '../src/assistant/tools/executor';
import type { NativeActionClient, PermissionSystem } from '../src/assistant/tools/contracts';
import type { ApprovalRequest, NativeAction, Settings, ToolActivity } from '../src/shared/contracts';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const settings = (tools: Settings['autoApproveTools'] = []): Settings => ({ endpoint: 'http://localhost:11434', model: 'test', approvedDomains: [], autoApproveTools: tools });

class FixedPermissions implements PermissionSystem {
  requests: Array<Omit<ApprovalRequest, 'approvalId'>> = [];
  constructor(private readonly decision: boolean) {}
  async authorize(request: Omit<ApprovalRequest, 'approvalId'>): Promise<boolean> { this.requests.push(request); return this.decision; }
  resolve(): boolean { return false; }
  cancelRequest(): void {}
}

describe('tool security boundaries', () => {
  it('rejects unsafe website schemes and embedded credentials', () => {
    for (const url of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'ftp://example.com/file', 'https://user:pass@example.com/']) {
      expect(OpenWebsiteInputSchema.safeParse({ url }).success).toBe(false);
    }
    expect(OpenWebsiteInputSchema.parse({ url: 'https://example.com/docs#fragment' }).url).toBe('https://example.com/docs');
  });

  it('requires approval for an unapproved domain and allows an exact approved hostname', () => {
    const database = new JarvisDatabase(':memory:');
    const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-tools-')); directories.push(directory);
    const website = createBuiltInTools(database, new NoteStore(directory), { execute: async () => ({ ok: true }) }).find((tool) => tool.id === 'open_website')!;
    const input = website.inputSchema.parse({ url: 'https://example.com/private' }) as any;
    expect(website.permission(input, { ...settings(), approvedDomains: [] })).toBe('approval');
    expect(website.permission(input, { ...settings(), approvedDomains: ['example.com'] })).toBe('none');
    expect(website.permission(input, { ...settings(), approvedDomains: ['www.example.com'] })).toBe('approval');
    database.close();
  });

  it('enforces approval before execution and binds it to validated arguments', async () => {
    const database = new JarvisDatabase(':memory:');
    const conversation = database.createConversation();
    const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-tools-')); directories.push(directory);
    let nativeCalls = 0;
    const native: NativeActionClient = { execute: async (_action: NativeAction) => { nativeCalls += 1; return { ok: true }; } };
    const app = database.addRegisteredApp('Calculator', 'C:\\Windows\\System32\\calc.exe', 'C:\\Windows\\System32\\calc.exe');
    const registry = new DefaultToolRegistry();
    for (const tool of createBuiltInTools(database, new NoteStore(directory), native)) registry.register(tool);
    const permissions = new FixedPermissions(false);
    const activities: ToolActivity[] = [];
    const executor = new ToolExecutor(registry, permissions, {
      create: (input) => database.createToolActivity(input), update: (id, status, values) => database.updateToolActivity(id, status, values),
    }, (activity) => activities.push(activity));
    const result = await executor.execute({ id: crypto.randomUUID(), name: 'open_app', arguments: { app_id: app.id } }, {
      requestId: crypto.randomUUID(), conversationId: conversation.id, settings: settings(), signal: new AbortController().signal,
    });
    expect(result.status).toBe('cancelled');
    expect(nativeCalls).toBe(0);
    expect(permissions.requests[0]?.exactArguments).toEqual({ app_id: app.id, app_name: 'Calculator' });
    expect(activities.map((item) => item.status)).toEqual(['requested', 'awaiting_approval', 'cancelled']);
    database.close();
  });

  it('never sends an unregistered app ID to the native launcher', async () => {
    const database = new JarvisDatabase(':memory:');
    const conversation = database.createConversation();
    const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-tools-')); directories.push(directory);
    let nativeCalls = 0;
    const registry = new DefaultToolRegistry();
    for (const tool of createBuiltInTools(database, new NoteStore(directory), { execute: async () => { nativeCalls += 1; return { ok: true }; } })) registry.register(tool);
    const executor = new ToolExecutor(registry, new FixedPermissions(true), {
      create: (input) => database.createToolActivity(input), update: (id, status, values) => database.updateToolActivity(id, status, values),
    }, () => undefined);
    const result = await executor.execute({ id: crypto.randomUUID(), name: 'open_app', arguments: { app_id: 'not-registered' } }, {
      requestId: crypto.randomUUID(), conversationId: conversation.id, settings: settings(['open_app']), signal: new AbortController().signal,
    });
    expect(result.status).toBe('failed');
    expect(result.error).toMatch(/allowlist/i);
    expect(nativeCalls).toBe(0);
    database.close();
  });
});
