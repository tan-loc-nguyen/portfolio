import type { Config } from '@react-router/dev/config';

// D22: static, prerendered page. `ssr: false` = no runtime server; `prerender: ['/']` renders the single page to
// build/client/index.html at build time (build-time loaders, Task 7.2, run during this step).
export default {
  ssr: false,
  prerender: ['/'],
} satisfies Config;
