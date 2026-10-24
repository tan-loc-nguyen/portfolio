/**
 * `useChat` cancels the request in flight when its component unmounts. React StrictMode (dev; React Router's default
 * entry) mounts, runs every cleanup and mounts again at once: an immediate cancel() would abort a request started in the
 * first pass. So the cleanup cancels on the next macrotask, and only if the component has not mounted again by then.
 * This is the ONE place that decides it.
 */
export function createCancelOnUnmount(cancel: () => void) {
  let mounted = false;
  let generation = 0; // a cleanup that was followed by another mount is stale, even after a later cleanup
  return {
    /** The effect body: `useEffect(() => tracker.mount(), [tracker])`. */
    mount(): () => void {
      mounted = true;
      const mine = ++generation;
      return () => {
        mounted = false;
        setTimeout(() => {
          if (!mounted && mine === generation) cancel();
        }, 0);
      };
    },
  };
}
