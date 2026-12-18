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

/**
 * Chat is the primary signed-in screen. Preload its lazy chunk (and static
 * dependency closure) directly from the HTML head so it downloads in parallel
 * with the entry bundle instead of waiting for Firebase auth to resolve first.
 */
function chatRoutePreload(): Plugin {
  let outDir = 'dist';
  return {
    name: 'chat-route-preload',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const assetsDir = path.join(outDir, 'assets');
      const indexPath = path.join(outDir, 'index.html');
      if (!fs.existsSync(assetsDir) || !fs.existsSync(indexPath)) return;
      const chatEntry = fs.readdirSync(assetsDir).find((name) => /^ChatScreen-.*\.js$/.test(name));
      if (!chatEntry) return;

      const files = new Set<string>();
      const queue = [chatEntry];
      while (queue.length) {
        const file = queue.shift()!;
        if (files.has(file)) continue;
        files.add(file);
        const source = fs.readFileSync(path.join(assetsDir, file), 'utf8');
        const importPattern = /(?:from|import)\s*["']\.\/([^"']+\.js)["']/g;
        let match: RegExpExecArray | null;
        while ((match = importPattern.exec(source))) {
          if (!files.has(match[1])) queue.push(match[1]);
        }
      }

      let html = fs.readFileSync(indexPath, 'utf8');
      const alreadyLoaded = new Set(
        [...html.matchAll(/(?:href|src)="\/assets\/([^"]+)"/g)].map((match) => match[1])
      );
      const preloads = [...files]
        .filter((file) => !alreadyLoaded.has(file))
        .sort()
        .map((file) => `/assets/${file}`);
      if (!preloads.length) return;

      const script = `<script>(function(){var p=location.pathname;if(p!=="/"&&p.indexOf("/chat")!==0)return;var u=${JSON.stringify(preloads)};for(var i=0;i<u.length;i++){var l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=u[i];document.head.appendChild(l);}})();</script>`;
      html = html.replace('</head>', `  ${script}\n</head>`);
      fs.writeFileSync(indexPath, html);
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
    plugins: [react(), tailwindcss(), serviceWorkerPrecache(), chatRoutePreload()],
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
