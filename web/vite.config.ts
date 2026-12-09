import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = process.env.KP_API_URL ?? 'http://127.0.0.1:2087';

// Several dev servers (one per developer or agent port) can run from this folder at once. Each port gets its own
// dependency pre-bundling cache, so they do not keep invalidating each other's optimized deps.
const portFlag = process.argv.findIndex((a) => a === '--port' || a.startsWith('--port='));
const devPort = portFlag < 0 ? undefined : process.argv[portFlag].includes('=') ? process.argv[portFlag].split('=')[1] : process.argv[portFlag + 1];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  cacheDir: devPort && devPort !== '5173' ? `node_modules/.vite-${devPort}` : 'node_modules/.vite',
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: API, changeOrigin: true, ws: true },
    },
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
    rolldownOptions: {
      output: {
        // CodeMirror, xterm and recharts are imported ONLY from the lazy wrappers in
        // src/components/ui/lazy/*-impl.tsx, so the bundler already puts each of them in its own
        // lazy chunk (renamed below). Do NOT add manual groups for them: a group pulls shared deps
        // (react-dom, jsx-runtime) into the heavy chunk and the entry would then have to preload it.
        // Only React itself gets a stable vendor chunk for long-term caching.
        codeSplitting: {
          groups: [{ name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/, priority: 20 }],
        },
        chunkFileNames: (chunk) => {
          const n = chunk.name;
          if (n === 'code-editor-impl') return 'assets/codemirror-[hash].js';
          if (n === 'terminal-impl') return 'assets/xterm-[hash].js';
          if (n === 'charts-impl') return 'assets/charts-[hash].js';
          // The shared app chunk (radix, lucide, cmdk, sonner…) is otherwise named after its first module.
          if (n === 'charts') return 'assets/shared-[hash].js';
          return 'assets/[name]-[hash].js';
        },
      },
    },
  },
});
