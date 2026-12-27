/// <reference types="vitest/config" />
// The admin app: built into dist/ and served by the API at /bills and /jobs, its files at /app/assets/. A second
// entry, the desk's passkey module, keeps one name (assets/passkey.js) for web/admin.html to import; the server
// sends it uncached.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  cacheDir: '../../node_modules/.vite/apps/admin-app',
  base: '/app/',
  plugins: [react()],
  resolve: { conditions: ['@org/source'] },
  build: {
    outDir: './dist',
    emptyOutDir: true,
    reportCompressedSize: false,
    assetsInlineLimit: 0, // every file from /app/assets (the CSP allows no data: scripts or fonts)
    rolldownOptions: {
      input: { index: 'index.html', passkey: 'src/signin/desk-passkey.ts' },
      preserveEntrySignatures: 'exports-only', // the desk calls the module's exports
      output: { entryFileNames: (c) => (c.name === 'passkey' ? 'assets/passkey.js' : 'assets/[name]-[hash].js') },
    },
  },
  test: {
    name: 'admin-app',
    watch: false,
    globals: false,
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
    reporters: ['default'],
  },
});
