import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NoteStore } from '../src/assistant/tools/notes';

const directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe('note directory security', () => {
  it('uses generated note IDs and rejects traversal-shaped IDs', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-notes-')); directories.push(directory);
    const notes = new NoteStore(directory);
    const created = await notes.create('Safe note');
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(notes.read('../outside')).rejects.toThrow('Invalid note ID');
    await expect(notes.read('C:\\Windows\\win.ini')).rejects.toThrow('Invalid note ID');
    expect((await notes.read(created.id)).content).toBe('Safe note');
  });

  it('will not overwrite an existing note even if an ID collides', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'jarvis-notes-')); directories.push(directory);
    const fixedId = '12345678-1234-4234-8234-123456789abc';
    const notes = new NoteStore(directory, () => fixedId);
    await notes.create('Original');
    await expect(notes.create('Replacement')).rejects.toMatchObject({ code: 'EEXIST' });
    expect((await notes.read(fixedId)).content).toBe('Original');
  });
});
