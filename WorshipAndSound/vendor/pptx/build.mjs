// Builds pptx-viewer.js: pptx-vanilla-viewer cut down to showing slides (editor, AI, export, 3D panels left out).
//   npm i pptx-vanilla-viewer@4.25.0 esbuild && node build.mjs
import { build } from 'esbuild';
import fs from 'node:fs';
const KEEP = new RegExp(process.env.KEEP || '^(jszip|emf-converter|opentype\\.js|utif|ooxml-core/pptx/smartart-layouts|\\./(PptxHandler|adopt|bake-picture-bytes|chart-engine-entry|on-demand|match-conformance|merge-format|progressive-|small-caps-dom|symbol-fallback-css|document-parser|inspect)-?.*)$');
const once = (src, from, to) => { if (src.split(from).length !== 2) throw new Error('patch target not found once: ' + from); return src.replace(from, to); };
const r = await build({
  entryPoints: ['entry.js'], outfile: 'pptx-viewer.js', bundle: true, format: 'esm', minify: true, platform: 'browser', target: 'es2022', legalComments: 'none', metafile: true, logLevel: 'error',
  loader: { '.wasm': 'empty', '.woff2': 'empty', '.woff': 'empty', '.ttf': 'empty' },
  plugins: [{ name: 'slides-only', setup(b) {
    // code the viewer loads on demand is only needed for editing; what a slide itself needs is kept
    b.onResolve({ filter: /.*/ }, (a) => a.kind === 'dynamic-import' && !KEEP.test(a.path) ? { path: a.path, namespace: 'left-out' } : undefined);
    b.onLoad({ filter: /.*/, namespace: 'left-out' }, (a) => ({ contents: `(globalThis.__pptxLeftOut ||= []).push(${JSON.stringify(a.path)}); throw new Error("left out: " + ${JSON.stringify(a.path)});` }));
    // which click-group is showing: needed to keep the viewers' screens on the same step
    b.onLoad({ filter: /pptx-vanilla-viewer[\\/]dist[\\/]index\.js$/ }, (a) => ({ contents: once(once(fs.readFileSync(a.path, 'utf8'), 'isComplete(){return !r||!r.hasMoreSteps()}', 'isComplete(){return !r||!r.hasMoreSteps()},position(){const e=r&&r.engine;return e?{at:e.currentGroup+1,of:e.totalGroups}:{at:0,of:0}}'),
      // it stays inside the page: full screen is the projection screen's own button
      'r=typeof e.requestFullscreen=="function"', 'r=false'), loader: 'js' }));
  } }],
});
const out = Object.values(r.metafile.outputs)[0];
console.log('MB', (out.bytes / 1e6).toFixed(2));
if (process.env.TOP) console.log(Object.entries(out.inputs).sort((a, b) => b[1].bytesInOutput - a[1].bytesInOutput).slice(0, 25).map(([k, v]) => (v.bytesInOutput / 1e3 | 0) + 'k ' + k.slice(-90)).join('\n'));
