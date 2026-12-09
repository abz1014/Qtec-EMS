/** End-to-end tests: need DATABASE_URL pointing at a server where a throwaway DB may be created. */
module.exports = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleNameMapper: { '^@qtech-ems/contracts$': '<rootDir>/../../packages/contracts/src/index.ts' },
  testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
  // path-to-regexp (via @fastify/middie) and content-disposition (via @fastify/static) are ESM-only; Jest on Node 22 cannot require() it, so transpile it.
  transform: { '^.+\\.[tj]s$': ['ts-jest', { tsconfig: 'tsconfig.e2e.json' }] },
  transformIgnorePatterns: [
    'node_modules/(?!\\.pnpm/(path-to-regexp|content-disposition)|path-to-regexp|content-disposition)',
  ],
  // RETENTION_JOB=off: the 02:00 PKT purge timer never starts inside an e2e run (B2.6c).
  setupFiles: ['<rootDir>/test/e2e-env.ts'],
  testTimeout: 120000,
};
