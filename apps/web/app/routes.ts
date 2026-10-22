import { index, route, type RouteConfig } from '@react-router/dev/routes';

// /__ui is the UI primitives showcase (Task 7.3): a test route, defined only when UI_SHOWCASE=1 (`UI_SHOWCASE=1 pnpm dev`
// and the dedicated e2e build, see react-router.config.ts). In a normal build the route does not exist: its module is
// never bundled and no page is prerendered.
export default [
  index('routes/home.tsx'),
  ...(process.env['UI_SHOWCASE'] === '1' ? [route('__ui', 'routes/ui-showcase.tsx')] : []),
] satisfies RouteConfig;
