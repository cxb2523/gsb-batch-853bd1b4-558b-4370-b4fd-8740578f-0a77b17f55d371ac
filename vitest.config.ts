import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@vue-player/core': resolve(__dirname, 'packages/core/src/index.ts'),
    },
  },
  test: {
    // Node env stays the default for framework-agnostic unit tests;
    // DOM-based composable/component tests opt in via the `// @vitest-environment happy-dom` header.
    environment: 'node',
    setupFiles: ['packages/vue/tests/setup.happy-dom.ts'],
  },
})
