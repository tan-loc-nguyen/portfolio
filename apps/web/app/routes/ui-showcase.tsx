import { useState } from 'react';
import { PixelIcon } from '../theme/PixelIcon';
import { ThemeToggle } from '../theme/ThemeToggle';
import { Button } from '../ui/button';
import { Chip } from '../ui/chip';
import { Input, Textarea } from '../ui/input';
import { Sheet, SheetContent, SheetTrigger } from '../ui/sheet';

// Test-only route: every primitive in every state, for e2e (e2e/ui.spec.ts) and for looking at.
// Only exists when UI_SHOWCASE=1 (see app/routes.ts). `showcase-marker` is what the build test greps for.
export function meta() {
  return [{ title: 'UI showcase' }, { name: 'robots', content: 'noindex' }];
}

const QUESTIONS = ['What has Alex built?', 'Which stack does Alex use?', 'Where has Alex worked?'];

export default function UiShowcase() {
  const [presses, setPresses] = useState(0);
  const [asked, setAsked] = useState('');
  const [message, setMessage] = useState('');

  return (
    <main id="showcase" data-ui-showcase="showcase-marker" className="mx-auto max-w-3xl space-y-12 px-4 py-8 sm:px-8">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-5xl">UI primitives</h1>
        <ThemeToggle />
      </header>

      <section id="buttons" aria-labelledby="buttons-title" className="space-y-5 p-3">
        <h2 id="buttons-title" className="text-3xl">
          Button
        </h2>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-5">
          <Button variant="primary" onClick={() => setPresses((n) => n + 1)}>
            Primary
          </Button>
          <Button variant="default">Default</Button>
          <Button variant="primary" disabled>
            Primary disabled
          </Button>
          <Button variant="default" disabled>
            Default disabled
          </Button>
          <Button size="icon" aria-label="Icon button">
            <PixelIcon name="sun" />
          </Button>
          <Button href="#showcase" variant="primary">
            Link button
          </Button>
        </div>
        <output id="presses" className="block">
          presses: {presses}
        </output>
      </section>

      <section id="chips" aria-labelledby="chips-title" className="space-y-5 p-3">
        <h2 id="chips-title" className="text-3xl">
          Chip
        </h2>
        <div className="flex flex-wrap gap-3">
          {QUESTIONS.map((q) => (
            <Chip key={q} onClick={() => setAsked(q)}>
              {q}
            </Chip>
          ))}
          <Chip disabled>Chip disabled</Chip>
        </div>
        <output id="asked" className="block">
          asked: {asked}
        </output>
      </section>

      <section id="fields" aria-labelledby="fields-title" className="space-y-5 p-3">
        <h2 id="fields-title" className="text-3xl">
          Input
        </h2>
        <Input aria-label="Message" maxLength={1000} counter={`${message.length}/1000`} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="ask anything" />
        <Textarea aria-label="Long message" rows={3} maxLength={1000} placeholder="a longer question" counter="0/1000" />
        <Input aria-label="Disabled message" disabled value="answering..." readOnly />
      </section>

      {/* The ask section and the sheet sit on --bg2: text there uses --fg-on-bg2 (guard test), borders are --fg based. */}
      <section id="on-bg2" aria-labelledby="bg2-title" className="space-y-5 bg-bg2 p-6 text-fg-on-bg2">
        <h2 id="bg2-title" className="text-3xl">
          On a panel
        </h2>
        <p className="m-0">Controls on a --bg2 panel keep their contrast.</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-5">
          <Button>On panel</Button>
          <Button variant="primary" disabled>
            Disabled on panel
          </Button>
          <Chip>Panel chip</Chip>
        </div>
        <Input aria-label="Panel message" placeholder="ask anything" />
      </section>

      <section id="icon-buttons" aria-labelledby="icon-buttons-title" className="space-y-5 p-3">
        <h2 id="icon-buttons-title" className="text-3xl">
          Button with icon
        </h2>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-5">
          <Button variant="primary" icon="mail">
            Icon primary
          </Button>
          <Button variant="default" icon="github">
            Icon default
          </Button>
          <Button variant="default" icon="github" disabled>
            Icon disabled
          </Button>
          <Button href="#showcase" variant="default" icon="file-text">
            Icon link
          </Button>
        </div>
      </section>

      <section id="sheets" aria-labelledby="sheets-title" className="space-y-5 p-3">
        <h2 id="sheets-title" className="text-3xl">
          Sheet
        </h2>
        <div className="flex flex-wrap gap-x-6 gap-y-5">
          <Sheet>
            <SheetTrigger asChild>
              <Button>Open side panel</Button>
            </SheetTrigger>
            <SheetContent side="right" title="Side panel" description="A panel that slides in from the right.">
              <SheetBody />
            </SheetContent>
          </Sheet>
          <Sheet>
            <SheetTrigger asChild>
              <Button>Open full screen</Button>
            </SheetTrigger>
            <SheetContent side="fullscreen" title="Full screen" description="A sheet that covers the viewport.">
              <SheetBody />
            </SheetContent>
          </Sheet>
          <Sheet>
            <SheetTrigger asChild>
              <Button>Open centred box</Button>
            </SheetTrigger>
            <SheetContent side="center" title="Centred box" description="A box in the middle from 1024px, full screen below.">
              <SheetBody />
            </SheetContent>
          </Sheet>
        </div>
        <p className="m-0 max-w-[60ch]">
          The rest of this page is filler, so the page scrolls and the sheet has something to lock.
        </p>
        {Array.from({ length: 12 }, (_, i) => (
          <p key={i} className="m-0 max-w-[60ch]">
            Filler paragraph {i + 1}. Short lines of text, enough of them that the document is taller than the window.
          </p>
        ))}
      </section>
    </main>
  );
}

function SheetBody() {
  return (
    <div className="space-y-5 pt-2">
      <Input aria-label="Sheet message" maxLength={1000} placeholder="ask anything" />
      <div className="flex gap-x-6">
        <Button variant="primary">Send</Button>
        <Chip>A sheet chip</Chip>
      </div>
    </div>
  );
}
