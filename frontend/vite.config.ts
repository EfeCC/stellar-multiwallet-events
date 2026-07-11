import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  define: {
    // StellarWalletsKit bundles the HOT wallet module, which reaches Node-only libraries
    // (`randombytes` by way of `@near-js/crypto`) that expect a `global`. Without this the
    // kit throws `global is not defined` at import time and takes the whole app down with it.
    global: 'globalThis',
  },
  server: { port: 5173 },
});
