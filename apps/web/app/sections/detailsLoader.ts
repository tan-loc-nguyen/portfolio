// The details pop-up is its own chunk (it brings the dialog library): the page starts the download on the first sign of
// intent, and React.lazy uses the same promise when it opens.

let loading: Promise<typeof import('./ExperienceDetails')> | null = null;

/** Starts (or joins) the download. A failed download is forgotten, so the next open tries again. */
export function loadDetails(): Promise<typeof import('./ExperienceDetails')> {
  loading ??= import('./ExperienceDetails').catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

function prefetch(): void {
  loadDetails().catch(() => undefined);
}

/** Spread on each entry's button: hover, keyboard focus and touch all start the download once. */
export const prefetchDetailsProps = {
  onPointerEnter: prefetch,
  onFocus: prefetch,
  onTouchStart: prefetch,
} as const;
