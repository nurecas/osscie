// ESLint flat config: correctness rules plus a ban on HTML-string sinks and eval-like code.
const browser = Object.fromEntries(`window document navigator location history localStorage sessionStorage performance
requestAnimationFrame cancelAnimationFrame setTimeout clearTimeout setInterval clearInterval console URL URLSearchParams Blob File
FileReader TextEncoder TextDecoder crypto fetch Response Request Headers Worker self AudioContext AudioWorkletNode
AudioWorkletProcessor registerProcessor sampleRate currentTime MediaStream MediaRecorder VideoEncoder VideoFrame AudioEncoder
AudioData ClipboardItem CompressionStream DecompressionStream indexedDB IDBKeyRange createImageBitmap ResizeObserver Node
HTMLElement HTMLCanvasElement CanvasRenderingContext2D OffscreenCanvas Image confirm alert btoa atob structuredClone caches
clients globalThis Event CustomEvent EventTarget DataView matchMedia devicePixelRatio innerWidth innerHeight addEventListener
queueMicrotask getComputedStyle Intl ReadableStream WritableStream AbortController DOMException MessageChannel
IDBTransaction IDBDatabase WebGL2RenderingContext ImageData DataTransfer DragEvent`.split(/\s+/).map((g) => [g, 'readonly']));
const node = Object.fromEntries('process Buffer global'.split(' ').map((g) => [g, 'readonly']));

const rules = {
  'no-undef': 'error', 'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }], 'no-unreachable': 'error',
  'no-dupe-keys': 'error', 'no-redeclare': 'error', 'no-const-assign': 'error', 'no-self-assign': 'error',
  'no-cond-assign': ['error', 'except-parens'], 'no-unsafe-finally': 'error', 'no-fallthrough': 'error',
  'valid-typeof': 'error', 'use-isnan': 'error', 'no-dupe-args': 'error', 'no-dupe-else-if': 'error',
  'no-duplicate-case': 'error', 'no-func-assign': 'error', 'no-import-assign': 'error', 'no-loss-of-precision': 'error',
  'no-sparse-arrays': 'error', 'no-unsafe-negation': 'error', 'no-global-assign': 'error', 'no-shadow-restricted-names': 'error',
  'no-async-promise-executor': 'error', 'getter-return': 'error', 'no-setter-return': 'error', 'no-empty': ['error', { allowEmptyCatch: true }],
  'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error', 'no-script-url': 'error',
  'no-restricted-properties': ['error',
    { property: 'innerHTML', message: 'Use textContent or DOM APIs.' }, { property: 'outerHTML', message: 'Use DOM APIs.' },
    { property: 'insertAdjacentHTML', message: 'Use DOM APIs.' }, { object: 'document', property: 'write', message: 'Never.' },
    { property: 'srcdoc', message: 'No HTML strings.' }],
  'no-restricted-syntax': ['error', { selector: "CallExpression[callee.property.name='createContextualFragment']", message: 'No HTML strings.' }],
};

export default [
  { ignores: ['vendor/**', 'node_modules/**', 'src/ui/icons.js', 'tools/sw.template.js'] },
  { files: ['src/**/*.js', 'sw.js', 'tools/dev/**/*.js'], languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: browser }, rules },
  { files: ['tools/**/*.mjs', 'tests/**/*.mjs', 'eslint.config.js'], languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...browser, ...node } }, rules },
];
