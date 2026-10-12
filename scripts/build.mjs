import { mkdirSync, copyFileSync } from 'node:fs';
import { build } from 'esbuild';
mkdirSync('dist-demo', { recursive: true });
await build({ entryPoints: ['src/handler.ts'], bundle: true, platform: 'node', target: 'node22', outfile: 'dist/handler.js' });
await build({ entryPoints: ['src/demo-handler.ts'], bundle: true, platform: 'node', target: 'node22', outfile: 'dist-demo/handler.js' });
await build({ entryPoints: ['frontend/app.ts'], bundle: true, platform: 'browser', target: 'es2022', minify: true, outfile: 'dist-demo/app.js' });
for (const file of ['index.html', 'style.css']) copyFileSync(`frontend/${file}`, `dist-demo/${file}`);
