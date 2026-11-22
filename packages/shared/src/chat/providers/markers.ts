// Citation markers for providers without native citations (spec 7.7): `[[<slug>]]`, split across chunks anywhere. Runtime-neutral.
// The visible text never holds `[[`.

export function createMarkerParser(slugs: readonly string[]): { push(chunk: string): { text: string; cited: string[] }; end(): { text: string } } {
  const known = new Set(slugs);
  // the longest whole marker; nothing longer is held back
  const cap = Math.max(0, ...slugs.map((slug) => slug.length)) + 4;
  let held = ''; // '', '[' or an open '[[…'
  // after an over-long run is released, its closing ']]' (on the same line) is removed too
  let dropClose = false;
  let halfClose = ''; // the first ']' of that pair

  let text = '';
  let cited: string[] = [];
  let lastShown = '';

  // brackets around removed markers must not meet and spell a marker: a run of '[' is shown as one, across pushes too
  const show = (shown: string): void => {
    for (const c of shown) {
      if (c === '[' && lastShown === '[') continue;
      text += c;
      lastShown = c;
    }
  };

  const plain = (c: string): void => {
    if (dropClose && c === ']') {
      if (halfClose === '') {
        halfClose = c;
      } else {
        halfClose = '';
        dropClose = false;
      }
      return;
    }
    show(halfClose + c);
    halfClose = '';
    if (c === '\n') dropClose = false;
  };

  const feed = (c: string): void => {
    if (held === '') {
      if (c !== '[') return plain(c);
      show(halfClose);
      halfClose = '';
      held = c;
    } else if (held === '[') {
      if (c !== '[') {
        held = '';
        plain('[');
        return feed(c);
      }
      held = '[[';
      dropClose = false;
    } else if (c === '[' && held === '[[') {
      show('['); // '[[[': the last two open the marker
    } else if (c === '[' && held.endsWith('[')) {
      show(held.slice(2, -1)); // a new opener: the earlier run was no marker
      held = '[[';
    } else {
      held += c;
      if (held.length >= 4 && held.endsWith(']]')) {
        const slug = held.slice(2, -2);
        if (known.has(slug)) cited.push(slug);
        held = '';
      } else if (held.length >= cap) {
        // too long to be a marker: show it without its brackets (a trailing bracket may still pair with the next one)
        const last = held.endsWith('[') || held.endsWith(']') ? held.slice(-1) : '';
        show(held.slice(2, held.length - last.length));
        held = last === '[' ? last : '';
        halfClose = last === ']' ? last : '';
        dropClose = true;
      }
    }
  };

  return {
    push(chunk) {
      text = '';
      cited = [];
      for (const c of chunk) feed(c);
      return { text, cited };
    },
    end() {
      // an unclosed '[[…' tail is dropped; a lone bracket is ordinary text
      text = '';
      if (!held.startsWith('[[')) show(halfClose + held);
      held = '';
      halfClose = '';
      dropClose = false;
      lastShown = '';
      return { text };
    },
  };
}
