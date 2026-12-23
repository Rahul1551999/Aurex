import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { JarvisDatabase } from '../src/assistant/storage/database';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe('local persistence', () => {
  it('restores conversations, messages, and settings after reopening the database', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-test-'));
    directories.push(directory);
    const filename = path.join(directory, 'history.sqlite3');
    const first = new JarvisDatabase(filename);
    const conversation = first.createConversation();
    first.addMessage(conversation.id, 'user', 'Remember this locally');
    first.addMessage(conversation.id, 'assistant', 'Stored.');
    first.saveSettings({ endpoint: 'http://localhost:11434', model: 'llama3.2:latest', approvedDomains: [], autoApproveTools: [] });
    first.close();

    const reopened = new JarvisDatabase(filename);
    const restored = reopened.getConversation(conversation.id);
    expect(restored.title).toBe('Remember this locally');
    expect(restored.messages.map((message) => message.content)).toEqual(['Remember this locally', 'Stored.']);
    expect(reopened.getSettings()).toEqual({ endpoint: 'http://localhost:11434', model: 'llama3.2:latest', approvedDomains: [], autoApproveTools: [] });
    reopened.close();
  });
});
