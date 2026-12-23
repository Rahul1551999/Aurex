import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import type { Conversation, ConversationDetail, Message, MessageRole, RegisteredApp, Settings, ToolActivity, ToolActivityStatus } from '../../shared/contracts';

interface ConversationRow { id: string; title: string; created_at: string; updated_at: string; preview: string | null }
interface MessageRow { id: string; conversation_id: string; role: MessageRole; content: string; created_at: string }

interface RegisteredAppRow { id: string; name: string; executable_path: string; display_path: string; created_at: string }
interface ToolActivityRow { id: string; request_id: string; conversation_id: string; tool_call_id: string; tool_name: string; status: ToolActivityStatus; summary: string; sanitized_result: string | null; duration_ms: number | null; created_at: string; updated_at: string }

const DEFAULT_SETTINGS: Settings = {
  endpoint: 'http://127.0.0.1:11434', model: '', approvedDomains: [],
  autoApproveTools: ['get_system_info', 'get_battery_status', 'list_notes', 'read_note'],
};

export class JarvisDatabase {
  private readonly db: Database.Database;
  constructor(filename: string) {
    this.db = new Database(filename);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user','assistant','system')), content TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS messages_conversation_created ON messages(conversation_id, created_at);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS registered_apps (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, executable_path TEXT NOT NULL, display_path TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS tool_activities (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        tool_call_id TEXT NOT NULL, tool_name TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL,
        sanitized_result TEXT, duration_ms INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS tool_activity_conversation ON tool_activities(conversation_id, created_at);
    `);
  }

  listConversations(): Conversation[] {
    const rows = this.db.prepare(`
      SELECT c.*, (SELECT content FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) preview
      FROM conversations c ORDER BY c.updated_at DESC
    `).all() as ConversationRow[];
    return rows.map(this.mapConversation);
  }

  createConversation(): ConversationDetail {
    const now = new Date().toISOString();
    const row: ConversationRow = { id: randomUUID(), title: 'New conversation', created_at: now, updated_at: now, preview: null };
    this.db.prepare('INSERT INTO conversations (id,title,created_at,updated_at) VALUES (?,?,?,?)').run(row.id, row.title, now, now);
    return { ...this.mapConversation(row), messages: [] };
  }

  getConversation(id: string): ConversationDetail {
    const row = this.db.prepare(`SELECT c.*, (SELECT content FROM messages m WHERE m.conversation_id=c.id ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1) preview FROM conversations c WHERE id=?`).get(id) as ConversationRow | undefined;
    if (!row) throw new Error('Conversation not found');
    const messages = (this.db.prepare('SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at, rowid').all(id) as MessageRow[]).map(this.mapMessage);
    return { ...this.mapConversation(row), messages };
  }

  renameConversation(id: string, title: string): Conversation {
    const now = new Date().toISOString();
    const result = this.db.prepare('UPDATE conversations SET title=?, updated_at=? WHERE id=?').run(title, now, id);
    if (!result.changes) throw new Error('Conversation not found');
    return this.getConversation(id);
  }

  deleteConversation(id: string): void { this.db.prepare('DELETE FROM conversations WHERE id=?').run(id); }

  addMessage(conversationId: string, role: MessageRole, content: string, id = randomUUID()): Message {
    const createdAt = new Date().toISOString();
    const transaction = this.db.transaction(() => {
      this.db.prepare('INSERT INTO messages (id,conversation_id,role,content,created_at) VALUES (?,?,?,?,?)').run(id, conversationId, role, content, createdAt);
      const conversation = this.db.prepare('SELECT title FROM conversations WHERE id=?').get(conversationId) as { title: string } | undefined;
      if (!conversation) throw new Error('Conversation not found');
      const title = role === 'user' && conversation.title === 'New conversation' ? content.replace(/\s+/g, ' ').slice(0, 60) : conversation.title;
      this.db.prepare('UPDATE conversations SET title=?, updated_at=? WHERE id=?').run(title, createdAt, conversationId);
    });
    transaction();
    return { id, conversationId, role, content, createdAt };
  }

  getSettings(): Settings {
    const rows = this.db.prepare('SELECT key,value FROM settings').all() as Array<{ key: string; value: string }>;
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    return {
      endpoint: values.endpoint ?? DEFAULT_SETTINGS.endpoint,
      model: values.model ?? DEFAULT_SETTINGS.model,
      approvedDomains: this.parseArray(values.approvedDomains, DEFAULT_SETTINGS.approvedDomains),
      autoApproveTools: this.parseArray(values.autoApproveTools, DEFAULT_SETTINGS.autoApproveTools),
    };
  }

  saveSettings(settings: Settings): Settings {
    const statement = this.db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    this.db.transaction(() => {
      statement.run('endpoint', settings.endpoint.replace(/\/$/, ''));
      statement.run('model', settings.model);
      statement.run('approvedDomains', JSON.stringify([...new Set(settings.approvedDomains.map((domain) => domain.toLowerCase()))]));
      statement.run('autoApproveTools', JSON.stringify([...new Set(settings.autoApproveTools)]));
    })();
    return this.getSettings();
  }

  listRegisteredApps(): RegisteredApp[] {
    return (this.db.prepare('SELECT * FROM registered_apps ORDER BY name COLLATE NOCASE').all() as RegisteredAppRow[]).map(this.mapRegisteredApp);
  }

  addRegisteredApp(name: string, executablePath: string, displayPath: string): RegisteredApp {
    const base = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'app';
    const id = `${base}-${randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    this.db.prepare('INSERT INTO registered_apps (id,name,executable_path,display_path,created_at) VALUES (?,?,?,?,?)').run(id, name, executablePath, displayPath, createdAt);
    return { id, name, displayPath, createdAt };
  }

  removeRegisteredApp(id: string): void { this.db.prepare('DELETE FROM registered_apps WHERE id=?').run(id); }

  getRegisteredApp(id: string): (RegisteredApp & { executablePath: string }) | undefined {
    const row = this.db.prepare('SELECT * FROM registered_apps WHERE id=?').get(id) as RegisteredAppRow | undefined;
    return row ? { ...this.mapRegisteredApp(row), executablePath: row.executable_path } : undefined;
  }

  createToolActivity(input: Omit<ToolActivity, 'id' | 'createdAt' | 'updatedAt'>): ToolActivity {
    const now = new Date().toISOString();
    const activity: ToolActivity = { ...input, id: randomUUID(), createdAt: now, updatedAt: now };
    this.db.prepare(`INSERT INTO tool_activities
      (id,request_id,conversation_id,tool_call_id,tool_name,status,summary,sanitized_result,duration_ms,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(activity.id, activity.requestId, activity.conversationId, activity.toolCallId, activity.toolName, activity.status, activity.summary, activity.sanitizedResult ?? null, activity.durationMs ?? null, now, now);
    return activity;
  }

  updateToolActivity(id: string, status: ToolActivityStatus, values: { sanitizedResult?: string; durationMs?: number } = {}): ToolActivity {
    const now = new Date().toISOString();
    this.db.prepare(`UPDATE tool_activities SET status=?, sanitized_result=COALESCE(?,sanitized_result), duration_ms=COALESCE(?,duration_ms), updated_at=? WHERE id=?`)
      .run(status, values.sanitizedResult ?? null, values.durationMs ?? null, now, id);
    const row = this.db.prepare('SELECT * FROM tool_activities WHERE id=?').get(id) as ToolActivityRow | undefined;
    if (!row) throw new Error('Tool activity not found');
    return this.mapToolActivity(row);
  }

  listToolActivities(conversationId: string): ToolActivity[] {
    return (this.db.prepare('SELECT * FROM tool_activities WHERE conversation_id=? ORDER BY created_at, rowid').all(conversationId) as ToolActivityRow[]).map(this.mapToolActivity);
  }

  close(): void { this.db.close(); }

  private mapConversation(row: ConversationRow): Conversation {
    return { id: row.id, title: row.title, preview: row.preview ?? '', createdAt: row.created_at, updatedAt: row.updated_at };
  }
  private mapMessage(row: MessageRow): Message {
    return { id: row.id, conversationId: row.conversation_id, role: row.role, content: row.content, createdAt: row.created_at };
  }
  private mapRegisteredApp(row: RegisteredAppRow): RegisteredApp {
    return { id: row.id, name: row.name, displayPath: row.display_path, createdAt: row.created_at };
  }
  private mapToolActivity(row: ToolActivityRow): ToolActivity {
    return {
      id: row.id, requestId: row.request_id, conversationId: row.conversation_id, toolCallId: row.tool_call_id,
      toolName: row.tool_name, status: row.status, summary: row.summary,
      sanitizedResult: row.sanitized_result ?? undefined, durationMs: row.duration_ms ?? undefined,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  private parseArray<T>(value: string | undefined, fallback: T[]): T[] {
    if (!value) return [...fallback];
    try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed as T[] : [...fallback]; }
    catch { return [...fallback]; }
  }
}
