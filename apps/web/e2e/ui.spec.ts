import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { contrastRatio, readTokens, resolve, toComputedRgb } from '../test-support/tokens';
import { CLASSIC_SCROLLBARS } from './ci-gap';

// The UI primitives on the /__ui showcase. That route only exists in the dedicated
// showcase build (UI_SHOWCASE=1, served on its own port by playwright.config.ts); it is NOT in the production build
// (build-output.spec.ts proves it). Run with UI_SHOT_DIR=<dir> to also write the screenshots we look at.
// `vite preview` serves a prerendered folder page only with the trailing slash (/__ui/ -> __ui/index.html).
const SHOTS = process.env['UI_SHOT_DIR'];
const tokens = readTokens();

async function restAfterSmoothScroll(page: Page) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const y = await page.evaluate(() => window.scrollY);
    if (y === last) return;
    last = y;
    await page.waitForTimeout(100);
  }
}

async function expectVisibleRing(el: Locator, ringRgb: string) {
  const info = await el.evaluate((node) => {
    const cs = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    const grow = parseFloat(cs.outlineOffset) + parseFloat(cs.outlineWidth);
    const ring = { left: box.left - grow, top: box.top - grow, right: box.right + grow, bottom: box.bottom + grow };
    // anything above it that clips (clip-path, or overflow that does not contain the ring) hides the ring
    const clippers: string[] = [];
    for (let a = node.parentElement; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.clipPath !== 'none') clippers.push(`${a.tagName} clip-path ${s.clipPath}`);
      if (s.maskImage !== 'none') clippers.push(`${a.tagName} mask`);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') {
        const r = a.getBoundingClientRect();
        const contains = ring.left >= r.left && ring.top >= r.top && ring.right <= r.right && ring.bottom <= r.bottom;
        if (!contains && a !== document.documentElement) clippers.push(`${a.tagName}.${a.className} overflow ${s.overflowX}/${s.overflowY}`);
      }
    }
    return {
      style: cs.outlineStyle,
      width: cs.outlineWidth,
      color: cs.outlineColor,
      offset: parseFloat(cs.outlineOffset),
      ownClip: cs.clipPath,
      ownMask: cs.maskImage,
      clippers,
      ring,
      vw: document.documentElement.clientWidth,
      vh: window.innerHeight,
    };
  });
  expect(info.style).toBe('solid');
  expect(info.width).toBe('3px');
  expect(info.color).toBe(ringRgb);
  expect(info.offset).toBeGreaterThanOrEqual(2);
  expect(info.ownClip).toBe('none'); // never clip-path on the focusable element
  expect(info.ownMask).toBe('none');
  expect(info.clippers).toEqual([]);
  expect(info.ring.left).toBeGreaterThanOrEqual(0);
  expect(info.ring.top).toBeGreaterThanOrEqual(0);
  expect(info.ring.right).toBeLessThanOrEqual(info.vw);
  expect(info.ring.bottom).toBeLessThanOrEqual(info.vh);
}

for (const colorScheme of ['light', 'dark'] as const) {
  const t = tokens[colorScheme];
  const ringRgb = toComputedRgb(resolve(t, '--fg-strong'));

  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test.beforeEach(async ({ page }) => {
      await page.goto('/__ui/');
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme);
      // hydrated: the counter reacts
      await page.getByRole('button', { name: 'Primary', exact: true }).click();
      await expect(page.locator('#presses')).toHaveText('presses: 1');
    });

    test('axe: no violations (wcag2a, 2aa, 21aa, 22aa)', async ({ page }) => {
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    });

    // axe cannot see the fill of a control whose background is drawn by a pseudo-element (it files those as "needs
    // review"), so the contrast of the rendered states is measured here: text against the ::before fill, border
    // against the surface the control sits on.
    test('computed contrast of each button and chip state: text 4.5:1, border 3:1 (rendered, not just the tokens)', async ({ page }) => {
      const read = (loc: Locator) =>
        loc.evaluate((el) => {
          const cs = getComputedStyle(el);
          const surface = getComputedStyle(el.closest('#on-bg2') ?? document.body).backgroundColor;
          return {
            text: cs.color,
            fill: getComputedStyle(el, '::before').backgroundColor,
            border: getComputedStyle(el, '::after').backgroundColor,
            surface,
          };
        });
      const ratio = (a: string, b: string) => {
        const lum = (c: string) => {
          const [r, g, bl] = (c.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map((v) => {
            const x = Number(v) / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          }) as [number, number, number];
          return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
        };
        const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
        return (hi + 0.05) / (lo + 0.05);
      };
      const states: [string, Locator, boolean][] = [
        ['primary', page.getByRole('button', { name: 'Primary', exact: true }), false],
        ['default', page.getByRole('button', { name: 'Default', exact: true }), false],
        ['chip', page.getByRole('button', { name: 'What has Alex built?' }), false],
        ['primary disabled', page.getByRole('button', { name: 'Primary disabled' }), false],
        ['default disabled', page.getByRole('button', { name: 'Default disabled' }), false],
        ['chip disabled', page.getByRole('button', { name: 'Chip disabled' }), false],
        ['default on --bg2', page.getByRole('button', { name: 'On panel', exact: true }), false],
        ['disabled on --bg2', page.getByRole('button', { name: 'Disabled on panel' }), false],
        ['chip on --bg2', page.getByRole('button', { name: 'Panel chip' }), false],
        ['primary hovered', page.getByRole('button', { name: 'Primary', exact: true }), true],
        ['default hovered', page.getByRole('button', { name: 'Default', exact: true }), true],
        ['chip hovered', page.getByRole('button', { name: 'Which stack does Alex use?' }), true],
      ];
      for (const [name, loc, hover] of states) {
        if (hover) await loc.hover();
        else await page.mouse.move(0, 0);
        const v = await read(loc);
        expect(ratio(v.text, v.fill), `${name}: text ${v.text} on ${v.fill}`).toBeGreaterThanOrEqual(4.5);
        if (!hover) expect(ratio(v.border, v.surface), `${name}: border ${v.border} on ${v.surface}`).toBeGreaterThanOrEqual(3);
      }
    });

    test('axe: no violations with each sheet open', async ({ page }) => {
      for (const name of ['Open side panel', 'Open full screen', 'Open centred box']) {
        await page.getByRole('button', { name }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
        expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), name).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
    });

    test('disabled controls are really disabled (not just faded): skipped by Tab, announced, not clickable', async ({ page }) => {
      for (const name of ['Primary disabled', 'Default disabled', 'Chip disabled']) {
        const el = page.getByRole('button', { name, exact: true });
        await expect(el).toBeDisabled();
      }
      const before = await page.locator('#presses').innerText();
      await page.getByRole('button', { name: 'Primary disabled', exact: true }).click({ force: true });
      await expect(page.locator('#presses')).toHaveText(before);
    });

    // Focus ring (WCAG 1.4.11, 2.4.7): solid 3px --fg-strong, outside the control, never clipped.
    const FOCUS_TARGETS: [string, (page: Page) => Locator][] = [
      ['primary button', (p) => p.getByRole('button', { name: 'Primary', exact: true })],
      ['default button', (p) => p.getByRole('button', { name: 'Default', exact: true })],
      ['icon button', (p) => p.getByRole('button', { name: 'Icon button' })],
      ['link button', (p) => p.getByRole('link', { name: 'Link button' })],
      ['chip', (p) => p.getByRole('button', { name: 'What has Alex built?' })],
      ['input', (p) => p.getByRole('textbox', { name: 'Message', exact: true })],
      ['textarea', (p) => p.getByRole('textbox', { name: 'Long message' })],
      ['button on a --bg2 panel', (p) => p.getByRole('button', { name: 'On panel', exact: true })],
      ['chip on a --bg2 panel', (p) => p.getByRole('button', { name: 'Panel chip' })],
      ['input on a --bg2 panel', (p) => p.getByRole('textbox', { name: 'Panel message' })],
    ];

    for (const [name, locate] of FOCUS_TARGETS) {
      test(`focus ring of the ${name} is solid, 3px, --fg-strong, and fully visible`, async ({ page }) => {
        const el = locate(page);
        // keyboard modality (Tab from the top), so :focus-visible matches exactly like for a keyboard user
        await page.locator('h1').click();
        for (let i = 0; i < 40 && !(await el.evaluate((n) => n === document.activeElement)); i++) await page.keyboard.press('Tab');
        await expect(el).toBeFocused();
        await restAfterSmoothScroll(page); // the focus scroll is smooth (7.2): measure when it has stopped
        await expectVisibleRing(el, ringRgb);
      });
    }

    test('focus ring of the Close button inside an open sheet is visible and not clipped by the panel', async ({ page }) => {
      for (const trigger of ['Open side panel', 'Open full screen']) {
        const opener = page.getByRole('button', { name: trigger });
        await opener.focus();
        await restAfterSmoothScroll(page);
        await page.keyboard.press('Enter'); // keyboard modality: :focus-visible matches
        const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true });
        await expect(close).toBeVisible();
        await page.waitForTimeout(400); // the stepped slide-in
        await close.focus();
        await expectVisibleRing(close, ringRgb);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
    });

    test('ring colour is at least 3:1 against the page and the --bg2 panel (computed from the tokens)', () => {
      expect(contrastRatio(resolve(t, '--fg-strong'), resolve(t, '--bg'))).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(resolve(t, '--fg-strong'), resolve(t, '--bg2'))).toBeGreaterThanOrEqual(3);
    });

    test('pixel corners are drawn by pseudo-elements: stepped clip on ::before/::after, none on the control', async ({ page }) => {
      for (const name of ['Primary', 'Default']) {
        const clip = await page.getByRole('button', { name, exact: true }).evaluate((el) => ({
          self: getComputedStyle(el).clipPath,
          fill: getComputedStyle(el, '::before').clipPath,
          back: getComputedStyle(el, '::after').clipPath,
          shadow: getComputedStyle(el, '::after').inset,
        }));
        expect(clip.self, name).toBe('none');
        expect(clip.fill, name).toContain('polygon');
        expect(clip.back, name).toContain('polygon');
      }
      // chips have corners but no hard shadow; skill tags on the page stay square (7.2: not touched)
      const chip = await page.getByRole('button', { name: 'What has Alex built?' }).evaluate((el) => getComputedStyle(el, '::after').right);
      expect(chip).toBe('0px');
      const btn = await page.getByRole('button', { name: 'Primary', exact: true }).evaluate((el) => getComputedStyle(el, '::after').right);
      expect(btn).toBe('-3px'); // the hard shadow is one --px (3px) offset
    });

    test('keyboard: Tab order follows the page and skips disabled controls', async ({ page }) => {
      await page.locator('h1').click(); // the next Tab starts after the heading
      const names: string[] = [];
      for (let i = 0; i < 15; i++) {
        await page.keyboard.press('Tab');
        names.push(
          await page.evaluate(() => {
            const el = document.activeElement as HTMLElement;
            return el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName;
          }),
        );
      }
      expect(names[0]).toMatch(/^Switch to (light|dark) theme$/); // the showcase header's toggle
      expect(names.slice(1, 13)).toEqual([
        'Primary',
        'Default',
        'Icon button',
        'Link button',
        'What has Alex built?',
        'Which stack does Alex use?',
        'Where has Alex worked?',
        'Message',
        'Long message',
        'On panel',
        'Panel chip',
        'Panel message',
      ]);
    });

    test('Enter and Space activate buttons and chips', async ({ page }) => {
      const primary = page.getByRole('button', { name: 'Primary', exact: true });
      await primary.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#presses')).toHaveText('presses: 2');
      await page.keyboard.press('Space');
      await expect(page.locator('#presses')).toHaveText('presses: 3');
      const chip = page.getByRole('button', { name: 'Which stack does Alex use?' });
      await chip.focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('#asked')).toHaveText('asked: Which stack does Alex use?');
      await page.getByRole('button', { name: 'Where has Alex worked?' }).focus();
      await page.keyboard.press('Space');
      await expect(page.locator('#asked')).toHaveText('asked: Where has Alex worked?');
    });

    test('input: iOS-safe size, no autocomplete, send key, maxlength, counter described, label by name', async ({ page }) => {
      const input = page.getByRole('textbox', { name: 'Message', exact: true });
      const info = await input.evaluate((el: HTMLInputElement) => ({
        size: parseFloat(getComputedStyle(el).fontSize),
        ac: el.autocomplete,
        hint: el.enterKeyHint,
        max: el.maxLength,
        described: el.getAttribute('aria-describedby'),
      }));
      expect(info.size).toBeGreaterThanOrEqual(16);
      expect(info.ac).toBe('off');
      expect(info.hint).toBe('send');
      expect(info.max).toBe(1000);
      await input.fill('hello');
      await expect(page.locator(`#${info.described}`)).toHaveText('5/1000');
      await input.fill('x'.repeat(1100));
      await expect(input).toHaveValue('x'.repeat(1000));
      const area = page.getByRole('textbox', { name: 'Long message' });
      expect(await area.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      expect(await area.evaluate((el: HTMLTextAreaElement) => el.tagName)).toBe('TEXTAREA');
    });

    test('a button with an icon behaves like one without: the icon follows the label colour at rest, on hover and disabled', async ({ page }) => {
      const read = (loc: Locator) =>
        loc.evaluate((el) => ({ color: getComputedStyle(el).color, fill: getComputedStyle(el.querySelector('svg')!).fill, fillLayer: getComputedStyle(el, '::before').backgroundColor }));
      const plain = page.getByRole('button', { name: 'Default', exact: true });
      const withIcon = page.getByRole('button', { name: 'Icon default', exact: true });
      await expect(withIcon.locator('svg')).toHaveAttribute('aria-hidden', 'true');
      await page.mouse.move(0, 0);
      const rest = await read(withIcon);
      expect(rest.fill).toBe(rest.color);
      await withIcon.hover();
      const hovered = await read(withIcon);
      expect(hovered.fill).toBe(hovered.color);
      expect(hovered.color).not.toBe(rest.color);
      await plain.hover();
      expect(hovered.color).toBe((await plain.evaluate((el) => getComputedStyle(el).color)));
      const disabled = page.getByRole('button', { name: 'Icon disabled' });
      const d = await read(disabled);
      expect(d.fill).toBe(d.color);
      expect(d.color).toBe(await page.getByRole('button', { name: 'Default disabled' }).evaluate((el) => getComputedStyle(el).color));
      expect((await withIcon.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      const linkButton = page.getByRole('link', { name: 'Icon link' });
      await expect(linkButton.locator('svg')).toHaveCount(1);
    });

    test('hit areas are at least 24x24 (WCAG 2.5.8) and the chip and buttons are 40px tall', async ({ page }) => {
      for (const loc of [
        page.getByRole('button', { name: 'Primary', exact: true }),
        page.getByRole('button', { name: 'Icon button' }),
        page.getByRole('button', { name: 'What has Alex built?' }),
        page.getByRole('textbox', { name: 'Message', exact: true }),
      ]) {
        const box = (await loc.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(24);
        expect(box.height).toBeGreaterThanOrEqual(40);
      }
    });

    test('screenshots: each primitive', async ({ page }) => {
      test.skip(!SHOTS, 'set UI_SHOT_DIR to write them');
      mkdirSync(SHOTS!, { recursive: true });
      await page.locator('h1').click();
      await page.mouse.move(0, 0);
      for (const id of ['buttons', 'chips', 'fields', 'on-bg2']) {
        await page.locator(`#${id}`).screenshot({ path: join(SHOTS!, `ui-${id}-${colorScheme}.png`) });
      }
      // keyboard focus on the primary button, a chip and an input
      const focused: [string, string, Locator][] = [
        ['buttons', 'focus-button', page.getByRole('button', { name: 'Primary', exact: true })],
        ['chips', 'focus-chip', page.getByRole('button', { name: 'What has Alex built?' })],
        ['fields', 'focus-input', page.getByRole('textbox', { name: 'Message', exact: true })],
      ];
      for (const [section, file, loc] of focused) {
        for (let i = 0; i < 40 && !(await loc.evaluate((n) => n === document.activeElement)); i++) await page.keyboard.press('Tab');
        await page.locator(`#${section}`).screenshot({ path: join(SHOTS!, `ui-${file}-${colorScheme}.png`) });
      }
      await page.getByRole('button', { name: 'Open side panel' }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(SHOTS!, `ui-sheet-right-${colorScheme}.png`) });
    });
  });
}

// Windows High Contrast (forced colors) erases every background, and the pixel border/fill are backgrounds on
// pseudo-elements: the controls need a real border there (WCAG 1.4.11).
for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`forced colors, ${colorScheme} scheme`, () => {
    test.use({ colorScheme });

    test('every button, chip and field has a real, visible border; disabled differs; sheet edge survives', async ({ page }) => {
      await page.emulateMedia({ forcedColors: 'active' });
      await page.goto('/__ui/');
      await page.getByRole('button', { name: 'Primary', exact: true }).click();
      await page.mouse.move(0, 0);
      const info = await page.evaluate(() => {
        const surface = (el: Element) => {
          for (let n: Element | null = el.parentElement; n; n = n.parentElement) {
            const bg = getComputedStyle(n).backgroundColor;
            if (!bg.endsWith(', 0)') && bg !== 'transparent') return bg; // not fully transparent
          }
          return getComputedStyle(document.documentElement).backgroundColor;
        };
        const read = (el: Element) => {
          const cs = getComputedStyle(el);
          return {
            what: `${el.tagName.toLowerCase()}.${el.className}`.slice(0, 60),
            width: parseFloat(cs.borderTopWidth),
            style: cs.borderTopStyle,
            border: cs.borderTopColor,
            surface: surface(el),
            text: cs.color,
            pseudo: [getComputedStyle(el, '::before').display, getComputedStyle(el, '::after').display],
          };
        };
        const controls = [...document.querySelectorAll('.px-btn, .px-chip, .px-field')].map(read);
        const byName = (name: string) => read([...document.querySelectorAll('button')].find((b) => b.textContent === name)!);
        return { controls, primary: byName('Primary'), def: byName('Default'), disabled: byName('Default disabled'), chipDisabled: byName('Chip disabled'), chip: byName('Which stack does Alex use?') };
      });
      expect(info.controls.length).toBeGreaterThan(12);
      for (const c of info.controls) {
        expect(c.width, c.what).toBeGreaterThanOrEqual(2);
        expect(c.style, c.what).toBe('solid');
        expect(c.border, `${c.what}: border colour is not the surface`).not.toBe(c.surface);
        expect(c.pseudo, c.what).toEqual(['none', 'none']); // the pseudo layers are off: nothing double-draws
      }
      // an icon follows its label colour here too, so it stays visible
      for (const name of ['Icon primary', 'Icon default', 'Icon disabled']) {
        const [color, fill] = await page.getByRole('button', { name }).evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.querySelector('svg')!).fill]);
        expect(fill, name).toBe(color);
      }
      // disabled is told apart by more than opacity: a different (GrayText) border and text colour
      expect(info.disabled.border).not.toBe(info.def.border);
      expect(info.disabled.text).not.toBe(info.def.text);
      expect(info.chipDisabled.border).not.toBe(info.chip.border);
      // primary stays distinguishable from default (heavier border)
      expect(info.primary.width).toBeGreaterThan(info.def.width);

      await page.getByRole('button', { name: 'Open side panel' }).click();
      const panel = page.getByRole('dialog', { name: 'Side panel' });
      await expect(panel).toBeVisible();
      expect(await panel.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe('3px');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);

      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        await page.locator('#buttons').screenshot({ path: join(SHOTS, `ui-forced-buttons-${colorScheme}.png`) });
        await page.locator('#chips').screenshot({ path: join(SHOTS, `ui-forced-chips-${colorScheme}.png`) });
        await page.locator('#fields').screenshot({ path: join(SHOTS, `ui-forced-fields-${colorScheme}.png`) });
      }
    });
  });
}

test.describe('Sheet: a true modal dialog', () => {
  const MODES = [
    { trigger: 'Open side panel', title: 'Side panel' },
    { trigger: 'Open full screen', title: 'Full screen' },
    { trigger: 'Open centred box', title: 'Centred box' },
  ];

  for (const { trigger, title } of MODES) {
    test.describe(title, () => {
      test.beforeEach(async ({ page }) => {
        await page.goto('/__ui/');
        await page.getByRole('button', { name: 'Primary', exact: true }).click(); // wait for hydration
        await expect(page.locator('#presses')).toHaveText('presses: 1');
      });

      test('opens from its trigger as a named, aria-modal dialog; background is hidden from AT; scroll is locked', async ({ page }) => {
        const opener = page.getByRole('button', { name: trigger });
        await opener.focus();
        await restAfterSmoothScroll(page); // focus() scrolls smoothly (7.2); measure the lock from a resting page
        await page.keyboard.press('Enter'); // keyboard opens it too
        const dialog = page.getByRole('dialog', { name: title });
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute('aria-modal', 'true');
        await expect(dialog).toHaveAccessibleName(title);
        await expect(dialog).toHaveAccessibleDescription(/./);
        // focus moved inside
        expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
        // the page behind is removed from the accessibility tree
        await expect(page.locator('main#showcase')).toHaveAttribute('aria-hidden', 'true');
        await expect(page.getByRole('button', { name: 'Primary', exact: true })).toHaveCount(0); // hidden from AT queries
        // scroll lock: the body cannot scroll and the wheel does not move the page
        expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe('hidden');
        const y = await page.evaluate(() => window.scrollY);
        await page.mouse.move(5, 300);
        await page.mouse.wheel(0, 400);
        await page.waitForTimeout(100);
        expect(await page.evaluate(() => window.scrollY)).toBe(y);
      });

      test('traps focus: Tab and Shift+Tab cycle inside the dialog', async ({ page }) => {
        await page.getByRole('button', { name: trigger }).click();
        const dialog = page.getByRole('dialog', { name: title });
        await expect(dialog).toBeVisible();
        const inside = () => dialog.evaluate((el) => el.contains(document.activeElement));
        const seen = new Set<string>();
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Tab');
          expect(await inside(), `Tab ${i}`).toBe(true);
          seen.add(await page.evaluate(() => (document.activeElement as HTMLElement).getAttribute('aria-label') ?? document.activeElement!.textContent ?? ''));
        }
        expect(seen.size).toBeGreaterThanOrEqual(3); // close, input, send: it cycles through them
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Shift+Tab');
          expect(await inside(), `Shift+Tab ${i}`).toBe(true);
        }
      });

      test('Esc closes it and returns focus to the trigger; the page is back in the accessibility tree', async ({ page }) => {
        const opener = page.getByRole('button', { name: trigger });
        await opener.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog', { name: title })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(opener).toBeFocused();
        await expect(page.locator('main#showcase')).not.toHaveAttribute('aria-hidden', 'true');
        expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).not.toBe('hidden');
      });

      test('the Close button is named "Close", closes it and returns focus to the trigger', async ({ page }) => {
        const opener = page.getByRole('button', { name: trigger });
        await opener.click();
        const dialog = page.getByRole('dialog', { name: title });
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(opener).toBeFocused();
      });

      test('slides in with the stepped move token (240ms, steps(6)); nothing animates under reduced motion', async ({ page }) => {
        await page.evaluate(() => {
          (window as unknown as { __anims: string[] }).__anims = [];
          document.addEventListener('animationstart', (e) => (window as unknown as { __anims: string[] }).__anims.push(e.animationName), true);
        });
        await page.getByRole('button', { name: trigger }).click();
        const dialog = page.getByRole('dialog', { name: title });
        await expect(dialog).toBeVisible();
        const css = await dialog.evaluate((el) => {
          const cs = getComputedStyle(el);
          return { duration: cs.animationDuration, timing: cs.animationTimingFunction, name: cs.animationName, transition: cs.transitionDuration };
        });
        expect(css.duration).toBe('0.24s');
        expect(css.timing).toBe('steps(6)');
        expect(css.name).not.toBe('none');
        expect(css.transition).toBe('0s');
        // the slide really runs (the event arrives with the first frame)
        await expect.poll(() => page.evaluate(() => (window as unknown as { __anims: string[] }).__anims.length)).toBeGreaterThan(0);

        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);

        // reduced motion: instant
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.evaluate(() => ((window as unknown as { __anims: string[] }).__anims = []));
        await page.getByRole('button', { name: trigger }).click();
        await expect(dialog).toBeVisible();
        const reduced = await dialog.evaluate((el) => {
          const overlay = document.querySelector('[data-slot="sheet-overlay"]')!;
          return [el, overlay].map((n) => {
            const cs = getComputedStyle(n);
            return { name: cs.animationName, duration: cs.animationDuration, transition: cs.transitionDuration, running: n.getAnimations().length };
          });
        });
        for (const r of reduced) expect(r).toEqual({ name: 'none', duration: '0s', transition: '0s', running: 0 });
        expect(await page.evaluate(() => (window as unknown as { __anims: string[] }).__anims)).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0); // closes at once too (no exit animation to wait for)
      });
    });
  }

  test('desktop: the centred box never fades: its text is at full contrast from the first frame', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/__ui/');
    await page.getByRole('button', { name: 'Primary', exact: true }).click(); // wait for hydration
    await page.getByRole('button', { name: 'Open centred box' }).click();
    const box = page.getByRole('dialog', { name: 'Centred box' });
    await expect(box).toBeVisible();
    const opacity = await box.evaluate((el) => {
      for (const a of el.getAnimations()) {
        a.pause();
        a.currentTime = 0;
      }
      return getComputedStyle(el).opacity;
    });
    expect(opacity).toBe('1');
  });

  test('desktop: the side panel hugs the right edge at full height; the full-screen sheet covers the viewport', async ({ page }) => {
    test.skip(!!CLASSIC_SCROLLBARS, CLASSIC_SCROLLBARS);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/__ui/');
    await page.getByRole('button', { name: 'Open side panel' }).click();
    const panel = page.getByRole('dialog', { name: 'Side panel' });
    await expect(panel).toBeVisible();
    await page.waitForTimeout(400);
    const b = (await panel.boundingBox())!;
    expect(b.y).toBe(0);
    expect(b.height).toBe(800);
    expect(b.x + b.width).toBe(1280);
    expect(b.width).toBeGreaterThanOrEqual(320);
    expect(b.width).toBeLessThanOrEqual(520);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open full screen' }).click();
    const full = page.getByRole('dialog', { name: 'Full screen' });
    await expect(full).toBeVisible();
    await page.waitForTimeout(400);
    expect(await full.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Open centred box' }).click();
    const box = page.getByRole('dialog', { name: 'Centred box' });
    await expect(box).toBeVisible();
    await page.waitForTimeout(400);
    const c = (await box.boundingBox())!;
    expect(Math.abs(c.x + c.width / 2 - 640)).toBeLessThanOrEqual(1);
    expect(Math.abs(c.y + c.height / 2 - 400)).toBeLessThanOrEqual(1);
    expect(c.width).toBeLessThanOrEqual(44 * 16);
    expect(c.y).toBeGreaterThanOrEqual(32);
  });

  test.describe('mobile 390x844', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    for (const { trigger, title } of MODES) {
      test(`${title} fills the screen and fits without horizontal scroll`, async ({ page }) => {
        test.skip(!!CLASSIC_SCROLLBARS, CLASSIC_SCROLLBARS);
        await page.goto('/__ui/');
        await page.getByRole('button', { name: trigger }).click();
        const dialog = page.getByRole('dialog', { name: title });
        await expect(dialog).toBeVisible();
        await page.waitForTimeout(400); // the stepped slide-in
        const b = (await dialog.boundingBox())!;
        expect(b.x).toBe(0);
        expect(b.y).toBe(0);
        expect(b.width).toBe(390);
        expect(b.height).toBe(844);
        const overflow = await page.evaluate(() => ({
          doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          dialog: (document.querySelector('[role="dialog"]') as HTMLElement).scrollWidth - (document.querySelector('[role="dialog"]') as HTMLElement).clientWidth,
        }));
        expect(overflow).toEqual({ doc: 0, dialog: 0 });
        // the close button and the field are reachable on screen
        const close = (await dialog.getByRole('button', { name: 'Close', exact: true }).boundingBox())!;
        expect(close.x + close.width).toBeLessThanOrEqual(390);
        expect(close.width).toBeGreaterThanOrEqual(40);
        if (SHOTS && title === 'Full screen') {
          mkdirSync(SHOTS, { recursive: true });
          await page.screenshot({ path: join(SHOTS, 'ui-sheet-full-mobile.png') });
        }
      });
    }

    test('the page itself has no horizontal scroll at 390px', async ({ page }) => {
      test.skip(!!CLASSIC_SCROLLBARS, CLASSIC_SCROLLBARS);
      await page.goto('/__ui/');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    });
  });
});

test.describe('page chrome', () => {
  test('the document reserves the scrollbar gutter, so locking the scroll cannot shift the layout', async ({ page }) => {
    await page.goto('/__ui/');
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).scrollbarGutter)).toBe('stable');
    await page.getByRole('button', { name: 'Primary', exact: true }).click();
    const x = (await page.getByRole('heading', { level: 1 }).boundingBox())!.x;
    await page.getByRole('button', { name: 'Open side panel' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect((await page.locator('h1').boundingBox())!.x).toBe(x);
  });
});

test.describe('the showcase is a test route', () => {
  test('is not indexable and says so', async ({ page }) => {
    await page.goto('/__ui/');
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
  });

  test('the home page of the showcase build does not load the dialog library or the showcase code', async ({ page }) => {
    const scripts: string[] = [];
    page.on('response', (r) => r.url().endsWith('.js') && scripts.push(r.url()));
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const bodies = await Promise.all(scripts.map(async (u) => (await (await page.request.get(u)).text())));
    expect(scripts.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).not.toContain('data-scroll-locked'); // react-remove-scroll (the dialog's scroll lock)
      expect(body).not.toContain('showcase-marker');
    }
  });
});
