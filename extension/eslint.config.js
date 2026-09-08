// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: ['.wxt/**', '.output/**', 'node_modules/**']
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.webextensions
      }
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
      'react-hooks/exhaustive-deps': 'warn',
      // This codebase's existing convention for an intentionally-unused
      // parameter (kept for a stable function signature) is a leading
      // underscore, e.g. `odinPillBatchFailed(_error?: string)`. Match it
      // instead of flagging every one of those call sites.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }
      ],
      // `@eslint/js` v10's recommended config newly includes this rule.
      // Retrofitting `{ cause: exc }` onto every pre-existing re-thrown
      // error across background/content scripts is a real, worthwhile
      // improvement but not a mechanical one -- each site needs a human
      // decision about what the new Error's message should say. Deferred
      // to a follow-up rather than guessed at here.
      'preserve-caught-error': 'off'
    }
  }
);
