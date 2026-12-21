import js from '@eslint/js'
import eslintConfigPrettier from 'eslint-config-prettier'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import vueParser from 'vue-eslint-parser'

const promoteWarningsToErrors = configs =>
  configs.map(config => {
    if (!config.rules) return config
    const rules = {}
    for (const [name, setting] of Object.entries(config.rules)) {
      if (setting === 'warn' || setting === 1) {
        rules[name] = 'error'
      } else if (
        Array.isArray(setting) &&
        (setting[0] === 'warn' || setting[0] === 1)
      ) {
        rules[name] = ['error', ...setting.slice(1)]
      } else {
        rules[name] = setting
      }
    }
    return { ...config, rules }
  })

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/local_modules/**',
      '**/target/**',
      '**/.quasar/**',
      '**/coverage/**',
      '**/artifacts/**',
      '**/.vitepress/cache/**',
      '**/.vitepress/dist/**',
      '.agents/**',
      '.claude/**',
      '.worktrees/**',
      '.regtest-cache/**',
      '.wallets/**',
      '.private/**',
      '.serena/**',
      'audit/**',
      'backend/**',
      'deploy/**',
      'docker/**',
      'docs/**',
      'experiments/**',
      'fixtures/**',
      'marketing/**',
      'reviews/**',
      'scratchpad/**',
      'third_party/**',
      'packages/bitcore-lib-xpi/**',
      'packages/bn.js/**',
      'packages/contracts/deployments/**',
      'packages/docs/**',
      'packages/wallet/solana-crypto-backend/generated/**',
      'app/src-bex/www/**',
      'app/src-capacitor/**',
      'app/src-cordova/**',
      'app/src/types/bitcore-lib-xpi/**',
      'app/src/types/vuex-shim.d.ts',
      'app/test/jest/utils/**',
      '**/*_pb.js',
      '**/*_pb.d.ts',
    ],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'error',
    },
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,ts,mts,cts,vue}'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.es2022,
        ...globals.node,
      },
    },
    rules: {
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-debugger': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/explicit-module-boundary-types': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },
  {
    files: ['app/**/*.{js,mjs,cjs,ts}'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2022,
        ...globals.node,
        ga: 'readonly',
        cordova: 'readonly',
        __statics: 'readonly',
        __APP_MODE__: 'readonly',
        process: 'readonly',
        chrome: 'readonly',
      },
    },
  },
  {
    files: ['app/**/*.vue'],
    extends: promoteWarningsToErrors(
      pluginVue.configs['flat/strongly-recommended'],
    ),
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        ecmaVersion: 2022,
        sourceType: 'module',
        extraFileExtensions: ['.vue'],
      },
      globals: {
        ...globals.browser,
        ...globals.es2022,
        ga: 'readonly',
        cordova: 'readonly',
        __statics: 'readonly',
        __APP_MODE__: 'readonly',
        process: 'readonly',
        chrome: 'readonly',
      },
    },
    rules: {
      'vue/multi-word-component-names': 'off',
      'vue/v-on-event-hyphenation': 'off',
    },
  },
  {
    files: [
      '**/*.jest.test.{ts,js}',
      '**/*.test.{ts,js,mjs,cjs}',
      '**/test/**/*.{ts,js,mjs,cjs}',
      '**/tests/**/*.{ts,js,mjs,cjs}',
    ],
    languageOptions: {
      globals: {
        ...globals.jest,
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    files: [
      '**/*.cjs',
      '**/*.config.js',
      '**/jest.setup*.js',
      'app/src-electron/*.js',
      'packages/frank-codec/browsercheck/*.js',
    ],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
        ...globals.commonjs,
        ...globals.jest,
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    files: [
      'packages/crypto-box/src/**/*.ts',
      'packages/frank-codec/src/**/*.ts',
    ],
    languageOptions: {
      globals: {
        ...globals.es2020,
      },
    },
    rules: {
      'no-restricted-globals': [
        'error',
        'process',
        'Buffer',
        'require',
        'module',
        '__dirname',
        'window',
        'document',
        'TextEncoder',
        'TextDecoder',
      ],
    },
  },
  eslintConfigPrettier,
)
