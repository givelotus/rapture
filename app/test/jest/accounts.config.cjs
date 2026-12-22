const base = require('../../jest.config.js')
module.exports = {
  ...base,
  rootDir: '../..',
  modulePathIgnorePatterns: ['<rootDir>/dist'],
  moduleNameMapper: {
    '^@frank/account-recovery$':
      '<rootDir>/../packages/account-recovery/src/index.ts',
    '^@frank/account-vault$':
      '<rootDir>/../packages/account-vault/src/index.ts',
    '^@frank/domain-roots/identity-slots$':
      '<rootDir>/../packages/domain-roots/src/identity-slots.ts',
    '^@frank/domain-roots$': '<rootDir>/../packages/domain-roots/src/index.ts',
    '^@frank/codex32$': '<rootDir>/../packages/codex32/src/index.ts',
    ...base.moduleNameMapper,
  },
}
