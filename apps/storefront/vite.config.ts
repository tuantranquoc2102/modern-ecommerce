import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Forward the storefront's API calls to the local gateway-api (dev-server.ts).
//   npx vite-node services/gateway-api/src/dev-server.ts   # backend on :3000
//   npm run dev --workspace @ecom/storefront                # this app on :5173
const GATEWAY = process.env.GATEWAY_URL ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/payments': { target: GATEWAY, changeOrigin: true },
      '/assets': { target: GATEWAY, changeOrigin: true },
      '/admin': { target: GATEWAY, changeOrigin: true },
    },
  },
});

