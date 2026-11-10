// 标准学习环境的底座（W23，src/page-runtime/）：打成一个 IIFE 文件 dist/page-runtime/runtime.js，核心送页面的 index.html
// 时插在最前面（/page-lib/runtime.js）。React、Markdown、KaTeX 都打进去；KaTeX 的样式与字体另从 /page-lib/katex/ 取。
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // 库模式不替换这个；React 按它挑生产版本
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/page-runtime',
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    minify: true,
    lib: {
      entry: 'src/page-runtime/runtime.tsx',
      formats: ['iife'],
      name: 'StudiumPageRuntime',
      fileName: () => 'runtime.js',
    },
  },
});
