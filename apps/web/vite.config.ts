import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

// Only VITE_-prefixed variables reach the bundle (Vite default); no secret may carry that prefix (D28).
export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
});
