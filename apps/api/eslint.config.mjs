import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node, ...globals.jest } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // Services and controllers never touch the driver; only db services and repositories may.
    files: ['src/**/*.ts'],
    ignores: ['src/db/**', 'src/app-db/**', 'src/**/*.repository.ts', 'src/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'pg',
              message: 'Use a repository; only db services and repositories import pg.',
            },
          ],
        },
      ],
    },
  },
  {
    // The alarm engine core is pure: no Nest, DB, driver, filesystem or network, and no imports from
    // sibling folders (it only sees `./x` and `@qtech-ems/contracts`).
    files: ['src/alarms/engine/**/*.ts'],
    ignores: ['src/alarms/engine/**/*.spec.ts', 'src/alarms/engine/testkit.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['pg', 'mssql', 'fs', 'http', 'https', 'net', 'child_process', 'rxjs'].map(
            (name) => ({
              name,
              message: 'The alarm engine core is pure: no I/O imports.',
            }),
          ),
          patterns: [
            {
              group: ['@nestjs/*', 'node:*', 'fs/*'],
              message: 'The alarm engine core is pure: no Nest or Node I/O imports.',
            },
            {
              group: ['../*'],
              message: 'The alarm engine core imports only ./files and @qtech-ems/contracts.',
            },
          ],
        },
      ],
    },
  },
  { files: ['**/*.js', '**/*.mjs'], rules: { '@typescript-eslint/no-require-imports': 'off' } },
);
