import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, stat } from 'node:fs/promises';

export interface NoteListItem { id: string; preview: string; createdAt: string }

export class NoteStore {
  private readonly root: string;
  constructor(directory: string, private readonly makeId: () => string = randomUUID) { this.root = path.resolve(directory); }

  async create(content: string): Promise<{ id: string; createdAt: string }> {
    await mkdir(this.root, { recursive: true });
    const id = this.makeId();
    const filename = this.pathFor(id);
    const handle = await open(filename, 'wx');
    try { await handle.writeFile(content, { encoding: 'utf8' }); } finally { await handle.close(); }
    return { id, createdAt: (await stat(filename)).birthtime.toISOString() };
  }

  async list(): Promise<NoteListItem[]> {
    await mkdir(this.root, { recursive: true });
    const entries = await readdir(this.root, { withFileTypes: true });
    const notes: NoteListItem[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^[0-9a-f-]{36}\.txt$/i.test(entry.name)) continue;
      const id = entry.name.slice(0, -4);
      const filename = this.pathFor(id);
      const [content, metadata] = await Promise.all([readFile(filename, 'utf8'), stat(filename)]);
      notes.push({ id, preview: content.replace(/\s+/g, ' ').trim().slice(0, 120), createdAt: metadata.birthtime.toISOString() });
    }
    return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async read(id: string): Promise<{ id: string; content: string }> { return { id, content: await readFile(this.pathFor(id), 'utf8') }; }

  private pathFor(id: string): string {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error('Invalid note ID.');
    const filename = path.resolve(this.root, `${id}.txt`);
    if (path.dirname(filename) !== this.root) throw new Error('Note path is outside the notes directory.');
    return filename;
  }
}
