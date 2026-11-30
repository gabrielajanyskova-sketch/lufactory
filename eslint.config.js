import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'node_modules/', 'src/js/vendor/', 'worker/.wrangler/'] },
  js.configs.recommended,
  {
    files: ['src/js/**/*.js'],
    languageOptions: { globals: { ...globals.browser } }
  },
  {
    files: ['worker/**/*.js'],
    languageOptions: { globals: { ...globals.serviceworker } }
  },
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js', 'worker/vitest.config.js'],
    languageOptions: { globals: { ...globals.node } }
  },
  {
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }]
    }
  }
];
