import path from 'node:path';
import { defineConfig } from 'vite';
export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'src/main/main.ts'),
        'utility-entry': path.resolve(__dirname, 'src/assistant/utility-entry.ts'),
      },
      external: ['electron', 'better-sqlite3'],
      output: { entryFileNames: '[name].cjs' },
    },
  },
});
