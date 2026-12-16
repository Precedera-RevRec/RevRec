// Layer boundaries. Dependencies point one way:
// Electron host (auth/, history/, ipc/) -> knowledge/, providers/ -> engine/.
// ui/ reaches the host only through the typed client in ui/api.ts.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const NODE_BUILTINS = [
  'node:*', 'fs', 'fs/*', 'path', 'os', 'crypto', 'http', 'https', 'net', 'child_process',
  'worker_threads', 'stream', 'url', 'util', 'buffer', 'zlib', 'events',
];

const restrict = (patterns, message) => ({
  'no-restricted-imports': ['error', { patterns: [{ group: patterns, message }] }],
});

export default tseslint.config(
  { ignores: ['node_modules/**', 'out/**', 'dist/**', 'build/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Node build configuration.
    files: ['**/*.cjs'],
    languageOptions: {
      globals: { require: 'readonly', module: 'writable', __dirname: 'readonly', process: 'readonly', console: 'readonly', setTimeout: 'readonly', clearTimeout: 'readonly' },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['engine/**/*.ts'],
    rules: restrict(
      ['electron', 'electron/*', ...NODE_BUILTINS, '**/ui/**', '**/providers/**', '**/knowledge/**', '**/auth/**', '**/history/**', '**/ipc/**'],
      'engine/ must stay free of Electron, Node-only APIs and outer layers: bytes and text in, JSON and buffers out.',
    ),
  },
  {
    files: ['ui/**/*.{ts,tsx}'],
    rules: restrict(
      ['electron', 'electron/*', ...NODE_BUILTINS, '**/providers/**', '**/knowledge/**', '**/auth/**', '**/history/**', '**/ipc/main', '**/ipc/handlers', '**/ipc/preload'],
      'ui/ is React only and reaches the host through ui/api.ts.',
    ),
  },
  {
    files: ['providers/**/*.ts'],
    rules: restrict(
      ['electron', 'electron/*', '**/ui/**', '**/knowledge/**', '**/auth/**', '**/history/**', '**/ipc/**'],
      'providers/ depends only on engine/; secrets are passed in by the host.',
    ),
  },
  {
    files: ['knowledge/**/*.ts'],
    rules: restrict(
      ['electron', 'electron/*', '**/ui/**', '**/providers/**', '**/auth/**', '**/history/**', '**/ipc/**'],
      'knowledge/ depends only on engine/ and the MCP SDK; tokens are passed in by the host.',
    ),
  },
);
