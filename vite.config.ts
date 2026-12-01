import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// Relative asset URLs: the same build works at / (dev, preview) and at /openosc-panel/ on GitHub Pages.
// `--mode single`: dist/single/openosc-panel.html with JS, CSS and fonts inlined, runs from file:// (no PWA files).
const single = viteSingleFile({ outputFileName: 'openosc-panel.html' });

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), tailwindcss(), mode === 'single' && single],
  build: mode === 'single' ? { outDir: 'dist/single', copyPublicDir: false } : {},
}));
