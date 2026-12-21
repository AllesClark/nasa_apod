import { defineConfig } from 'vite';

// Relative base so the built site can live under any path (e.g. https://example.com/astro/).
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    cssCodeSplit: false,
  },
});
