// Bundle update.html + its modules into one file that works when opened
// directly (Chrome won't load ES modules from file:// URLs).
//   node site/build-standalone.mjs [out.html]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const strip = (src) => src
  .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];\s*$/gm, '')
  .replace(/^export\s+(?=(async\s+)?(function|class|const|let))/gm, '');
const js = ['lib/uf2.js', 'lib/picoboot.js', 'update.js']
  .map((f) => `// ---- ${f}\n${strip(readFileSync(join(here, f), 'utf8'))}`).join('\n');
const html = readFileSync(join(here, 'update.html'), 'utf8')
  .replace('<script type="module" src="./update.js"></script>', () => `<script type="module">\n${js}\n</script>`);
const out = process.argv[2] || join(here, 'dist', 'microbiome-update-test.html');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, html);
console.log(`wrote ${out} (${html.length} bytes)`);
