import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    // OpenSheetMusicDisplay is a self-contained ~1.5 MB engraving engine
    chunkSizeWarningLimit: 1800,
    rollupOptions: {
      output: {
        manualChunks: {
          osmd: ['opensheetmusicdisplay'],
          sqlite: ['sql.js'],
        },
      },
    },
  },
});
