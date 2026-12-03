/** End-to-end tests: need DATABASE_URL pointing at a server where a throwaway DB may be created. */
module.exports = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleNameMapper: { '^@qtech-ems/contracts$': '<rootDir>/../../packages/contracts/src/index.ts' },
  testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
  // path-to-regexp (via @fastify/middie) is ESM-only; Jest on Node 22 cannot require() it, so transpile it.
  transform: { '^.+\\.[tj]s$': ['ts-jest', { tsconfig: 'tsconfig.e2e.json' }] },
  transformIgnorePatterns: ['node_modules/(?!\\.pnpm/path-to-regexp|path-to-regexp)'],
  testTimeout: 120000,
};
