// Copies Tesseract (OCR) worker, WASM core and English language data into /public
// so card-name OCR works 100% offline (no CDN fetches at runtime).
import { mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const out = resolve('public/ocr');
mkdirSync(out, { recursive: true });
const files = [
  ['node_modules/tesseract.js/dist/worker.min.js', 'worker.min.js'],
  ['node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js', 'tesseract-core-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js'],
  ['node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz', 'eng.traineddata.gz'],
];
for (const [src, dst] of files) {
  if (!existsSync(src)) { console.error('missing', src); process.exit(1); }
  copyFileSync(src, resolve(out, dst));
}
console.log('OCR assets copied to public/ocr');
