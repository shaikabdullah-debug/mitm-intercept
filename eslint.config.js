import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

export default tseslint.config(
  { ignores: ['dist', 'node_modules', '.extension-builder'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['src/**/*.ts'], languageOptions: { globals: { ...globals.browser, chrome: 'readonly' } } },
  { files: ['test-server/**/*.mjs', 'tests/**/*.mjs', '*.js', '*.ts'], languageOptions: { globals: globals.node } },
  { files: ['test-server/public/**/*.js'], languageOptions: { globals: globals.browser } },
  // page.evaluate callbacks in the e2e suite run in the browser.
  { files: ['tests/**/*.mjs'], languageOptions: { globals: { ...globals.node, ...globals.browser, chrome: 'readonly' } } },
);
