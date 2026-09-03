import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts', 'src/adapter-test.ts'],
  format: {
    esm: {},
    cjs: {
      define: {
        'import.meta': '{}',
      },
    },
  },
  target: 'chrome75',
  dts: true,
  sourcemap: true,
  fixedExtension: false,
  outputOptions: {
    exports: 'named',
  },
  css: {
    fileName: 'index.css',
  },
  deps: {
    neverBundle: ['react', 'react-dom'],
  },
});
