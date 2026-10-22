export {};
// Resolves when the URL answers (any status). Used by playwright.config.ts to start the showcase build after the
// production build, never beside it.
const url = process.argv[2];
if (!url) throw new Error('usage: wait-for.ts <url>');
for (let i = 0; i < 600; i++) {
  try {
    await fetch(url);
    process.exit(0);
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}
console.error(`timed out waiting for ${url}`);
process.exit(1);
