import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],

  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: false,

    /* Allow the Arena preview host (and localhost) through Vite's host check. */
    allowedHosts: true,

    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },

  preview: {
    host: '0.0.0.0',
    port: 4173,
    strictPort: false,

    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },

  optimizeDeps: {
    exclude: ['@webcontainer/api'],
  },

  build: {
    target: 'es2020',
    sourcemap: false,
  },
});