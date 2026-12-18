import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * After `vite build`, inject the complete list of built files (hashed JS/CSS,
 * lazy chunks, images and public assets) into dist/sw.js and version the cache
 * from their contents so every deploy gets a fresh service worker cache.
 */
function serviceWorkerPrecache(): Plugin {
  let outDir = 'dist';
  return {
    name: 'service-worker-precache',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const files: string[] = [];
      const walk = (dir: string, prefix = '') => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
          const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
          if (entry.isDirectory()) {
            walk(path.join(dir, entry.name), rel);
          } else if (rel !== 'sw.js' && rel !== 'index.html' && !rel.endsWith('.map')) {
            files.push(`/${rel}`);
          }
        }
      };
      walk(outDir);
      files.sort();

      // '/' resolves to the same app shell as /index.html on static hosts.
      const precache = ['/', ...files];

      const hash = crypto.createHash('sha256');
      for (const file of files) {
        hash.update(file);
        hash.update(fs.readFileSync(path.join(outDir, file)));
      }
      const version = hash.digest('hex').slice(0, 10);

      let source = fs.readFileSync(swPath, 'utf8');
      const precachePattern = /const PRECACHE_URLS = \/\* @precache \*\/ .*;/;
      const versionPattern = /const CACHE_NAME = \/\* @version \*\/ .*;/;
      if (!precachePattern.test(source) || !versionPattern.test(source)) {
        throw new Error('public/sw.js is missing @precache or @version markers');
      }
      source = source
        .replace(precachePattern, `const PRECACHE_URLS = ${JSON.stringify(precache)};`)
        .replace(versionPattern, `const CACHE_NAME = "rizzbot-${version}";`);
      fs.writeFileSync(swPath, source);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8788',
          changeOrigin: true,
        }
      }
    },
    plugins: [react(), tailwindcss(), serviceWorkerPrecache()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      }
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            react: ['react', 'react-dom'],
            router: ['react-router'],
            firebase: ['firebase/app', 'firebase/auth', 'firebase/analytics'],
            markdown: ['react-markdown', 'remark-gfm'],
            motion: ['motion'],
            lucide: ['lucide-react'],
          },
        },
      },
    }
  };
});
