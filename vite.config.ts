import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api/openclaw': {
        target: 'http://127.0.0.1:18790',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/openclaw/, ''),
      },
      '/api/hub': {
        target: 'http://127.0.0.1:18791',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/hub/, ''),
      },
    },
  },
  preview: {
    port: 4173,
    proxy: {
      '/api/openclaw': {
        target: 'http://127.0.0.1:18790',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/openclaw/, ''),
      },
      '/api/hub': {
        target: 'http://127.0.0.1:18791',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/hub/, ''),
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
  },
});
