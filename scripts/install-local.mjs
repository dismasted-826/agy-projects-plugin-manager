import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const geminiDir = process.env.AGY_GEMINI_DIR || path.join(os.homedir(), '.gemini');
const pluginsDir = process.env.AGY_PLUGINS_DIR || path.join(geminiDir, 'config', 'plugins');
const targetDir = path.join(pluginsDir, 'agy-projects-plugin-manager');

const requiredFiles = [
  'plugin.json',
  'mcp_config.json',
  path.join('dist', 'server.mjs'),
  path.join('dist', 'app.html'),
];

for (const rel of requiredFiles) {
  if (!fs.existsSync(path.join(ROOT, rel))) {
    console.error(`Missing required file: ${rel}. Run "npm run build" first.`);
    process.exit(1);
  }
}

function sameRealPath(a, b) {
  try {
    if (!fs.existsSync(a) || !fs.existsSync(b)) return false;
    const ra = fs.realpathSync(a);
    const rb = fs.realpathSync(b);
    return process.platform === 'win32'
      ? ra.toLowerCase() === rb.toLowerCase()
      : ra === rb;
  } catch {
    return false;
  }
}

if (sameRealPath(ROOT, targetDir)) {
  console.log(`Source repository and install directory resolve to the same path (${targetDir}); already installed in place.`);
  process.exit(0);
}

fs.mkdirSync(targetDir, { recursive: true });

const copyTargets = ['plugin.json', 'mcp_config.json', 'README.md', 'LICENSE', 'assets', 'dist'];
for (const item of copyTargets) {
  const src = path.join(ROOT, item);
  const dst = path.join(targetDir, item);
  if (!fs.existsSync(src)) continue;
  if (sameRealPath(src, dst)) continue;
  if (fs.existsSync(dst)) {
    fs.rmSync(dst, { recursive: true, force: true });
  }
  fs.cpSync(src, dst, { recursive: true, force: true });
}

console.log(`Installed agy-projects-plugin-manager to: ${targetDir}`);
