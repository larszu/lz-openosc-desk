import { defineConfig } from 'vite';

// The standalone MCP server (src/mcp/stdio.ts) as one Node file, dist-mcp/stdio.mjs: the app's link,
// io and store code bundled in, the MCP SDK and serialport (native) loaded from node_modules.
export default defineConfig({
  build: {
    ssr: 'src/mcp/stdio.ts',
    target: 'node22',
    outDir: 'dist-mcp',
    copyPublicDir: false,
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      external: [/^@modelcontextprotocol\/sdk(\/|$)/, /^serialport$/, /^@serialport\//, /^node:/],
      output: { format: 'es', entryFileNames: 'stdio.mjs', banner: '#!/usr/bin/env node' },
    },
  },
  // Everything else (zustand and what it pulls in) goes into the bundle, so a clone needs no extra install.
  ssr: { noExternal: true, target: 'node' },
});
