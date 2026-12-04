/** Unit tests (no database). */
module.exports = {
  rootDir: '.',
  testEnvironment: 'node',
  moduleNameMapper: { '^@qtech-ems/contracts$': '<rootDir>/../../packages/contracts/src/index.ts' },
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/*.spec.ts'],
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
};
