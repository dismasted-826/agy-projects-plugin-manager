import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

async function build() {
  fs.mkdirSync(DIST, { recursive: true });

  // 1. Bundle MCP server into a single self-contained ESM file
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'server', 'index.mjs')],
    outfile: path.join(DIST, 'server.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    minify: false,
    banner: {
      js: `import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);`,
    },
  });

  // 2. Bundle standalone zero-dependency uninstaller into dist/uninstall.mjs
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'scripts', 'uninstall-local.mjs')],
    outfile: path.join(DIST, 'uninstall.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    minify: false,
  });

  // 3. Bundle UI script into memory and inline into single self-contained HTML
  const uiBundle = await esbuild.build({
    entryPoints: [path.join(ROOT, 'src', 'ui', 'app.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    write: false,
  });

  const bundledJs = uiBundle.outputFiles[0].text;
  const css = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'styles.css'), 'utf8');
  const template = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'template.html'), 'utf8');

  const safeJs = bundledJs.replace(/<\/script>/gi, '<\\/script>');
  const html = template
    .replace('/*__INLINE_CSS__*/', () => css)
    .replace('/*__INLINE_JS__*/', () => safeJs);

  fs.writeFileSync(path.join(DIST, 'app.html'), html, 'utf8');

  const serverSize = (fs.statSync(path.join(DIST, 'server.mjs')).size / 1024).toFixed(1);
  const htmlSize = (fs.statSync(path.join(DIST, 'app.html')).size / 1024).toFixed(1);
  console.log(`Built dist/server.mjs (${serverSize} KB) and dist/app.html (${htmlSize} KB)`);
}

build().catch((err) => {
  console.error('Build failed:', err);
  process.exit(1);
});
