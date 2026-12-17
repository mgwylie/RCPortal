import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

/**
 * "@cd/..." is CrawfishDimple's client source at the commit pinned in shared/crawfishdimple.json (npm run shared:fetch):
 * its API helper, UI kit, styles, data explorer, PHMSA data administration, PHMSA filings and help pages are used as they
 * are – one codebase. React and the router are de-duplicated so those components share RCPortal's instances.
 */
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@cd': path.resolve(__dirname, '../shared/crawfishdimple/client/src') },
    dedupe: ['react', 'react-dom', 'react-router-dom'],
  },
  server: { port: 5174, proxy: { '/api': 'http://localhost:8080', '/auth': 'http://localhost:8080' }, fs: { allow: ['..'] } },
  build: {
    outDir: 'dist', chunkSizeWarningLimit: 1500,
    rollupOptions: { input: { main: path.resolve(__dirname, 'index.html'), addin: path.resolve(__dirname, 'addin/taskpane.html') } },
  },
});
