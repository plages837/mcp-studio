import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverDir = path.resolve(__dirname, '..');
const outDir = path.resolve(serverDir, '../desktop/src-tauri/embedded');
const appOutDir = path.join(outDir, 'app');
const appSrcDir = path.join(serverDir, 'public', 'app');

fs.mkdirSync(appOutDir, { recursive: true });

await build({
  entryPoints: [path.join(serverDir, 'src', 'server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  minify: true,
  outfile: path.join(outDir, 'server.cjs'),
  logLevel: 'info',
});

const pwaFiles = [
  'index.html',
  'app.js',
  'styles.css',
  'motion.js',
  'icon.svg',
  'manifest.webmanifest',
  'sw.js',
];

for (const name of pwaFiles) {
  const src = path.join(appSrcDir, name);
  const dst = path.join(appOutDir, name);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing PWA asset: ${src}`);
  }
  fs.copyFileSync(src, dst);
}

const bundleSize = fs.statSync(path.join(outDir, 'server.cjs')).size;
console.log(`BUNDLE_DESKTOP_OK server.cjs=${bundleSize} pwaFiles=${pwaFiles.length}`);
