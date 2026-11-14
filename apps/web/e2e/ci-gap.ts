// Linux CI draws a 15 px classic scrollbar (the --hide-scrollbars flag has no effect there); macOS draws overlay ones.
// A few layout checks are exact to the pixel and assume overlay scrollbars, so they are skipped on CI and still run locally.
export const CLASSIC_SCROLLBARS = process.env['CI'] ? 'Linux CI draws 15 px classic scrollbars; this pixel-exact layout check assumes overlay scrollbars (run it locally)' : '';
