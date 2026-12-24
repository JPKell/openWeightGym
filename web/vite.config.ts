import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Weight Room serves the build: index.html for each migrated route, the rest under /web/assets/
// (weightroom/web_console.py). Dev: run Weight Room on :8440 and open Vite; it forwards everything else.
const console = 'http://127.0.0.1:8440';

export default defineConfig({
  base: '/web/',
  plugins: [react(), tailwindcss()],
  server: { proxy: { '^/(?!web/|@|src/|node_modules/).*': console } },
  build: { sourcemap: false, assetsDir: 'assets' },
  test: { environment: 'jsdom', include: ['src/**/*.test.{ts,tsx}'] },
});
