// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: globals.browser
    },
    plugins: {
      'react-hooks': reactHooks
    },
    rules: {
      // Only the two classic hooks-correctness rules -- eslint-plugin-react-hooks
      // v7's `recommended` preset bundles the much larger, stricter React
      // Compiler rule set (purity, immutability, set-state-in-render, ...),
      // which this codebase was never written against and would turn a
      // tooling PR into a large behavior-adjacent rewrite.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn'
    }
  }
);
