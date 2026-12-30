import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const indexHtmlPath = path.join(rootDir, 'index.html');
const outputDir = path.join(rootDir, 'dist');
const outputHtmlPath = path.join(outputDir, '中式八球-单文件离线版.html');

async function buildStandaloneHtml() {
  const buildResult = await build({
    root: rootDir,
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: 'esbuild',
      cssMinify: true,
      cssCodeSplit: false,
      assetsInlineLimit: 100_000_000,
      rollupOptions: {
        input: path.join(rootDir, 'src/main.ts'),
        output: {
          format: 'iife',
          name: 'ChineseEightBallApp',
          inlineDynamicImports: true,
        },
      },
    },
  });

  const outputs = Array.isArray(buildResult)
    ? buildResult.flatMap((item) => item.output)
    : 'output' in buildResult
      ? buildResult.output
      : [];

  const jsChunk = outputs.find((item) => item.type === 'chunk');
  if (!jsChunk || jsChunk.type !== 'chunk') {
    throw new Error('Failed to generate standalone JS bundle.');
  }

  const cssAssets = outputs.filter(
    (item) => item.type === 'asset' && item.fileName.endsWith('.css'),
  );
  const cssCode = cssAssets
    .map((asset) => (typeof asset.source === 'string' ? asset.source : Buffer.from(asset.source).toString('utf8')))
    .join('\n');

  const safeCss = cssCode.replace(/<\/style/gi, '<\\/style');
  const safeJs = jsChunk.code.replace(/<\/script/gi, '<\\/script');

  let html = await fs.readFile(indexHtmlPath, 'utf8');

  const entryScriptPattern = /<script\s+type="module"\s+src="\/src\/main\.ts"><\/script>/;
  if (!entryScriptPattern.test(html)) {
    throw new Error('Could not find Vite entry script tag in index.html.');
  }

  html = html.replace('</head>', () => `    <style>\n${safeCss}\n    </style>\n  </head>`);
  html = html.replace(entryScriptPattern, () => `<script>\n${safeJs}\n    </script>`);

  await fs.mkdir(outputDir, { recursive: true });
  await fs.writeFile(outputHtmlPath, html, 'utf8');

  const stat = await fs.stat(outputHtmlPath);
  const sizeKb = (stat.size / 1024).toFixed(1);
  console.log(`Standalone HTML built: ${outputHtmlPath} (${sizeKb} KB)`);
}

buildStandaloneHtml().catch((err) => {
  console.error(err);
  process.exit(1);
});
