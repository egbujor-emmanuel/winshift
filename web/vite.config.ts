import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/** The whole board as one html file in `src/view/dist`, which the CLI serves and embeds a night into. */
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: { outDir: '../src/view/dist', emptyOutDir: true, target: 'es2022' },
  // the page imports the plain JS that node:test covers: src/view/state.js, timeline.js, spans.js and format.js
  server: { fs: { allow: ['..'] } },
});
