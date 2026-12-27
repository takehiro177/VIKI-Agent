/** The browser's lock every window of the app shares. */
const LOCK_NAME = "viki.hands-free";

/**
 * Claims the app's one voice conversation: its release, or null while another window holds it (two
 * open loops would answer each other's voice). A browser without locks, or one that refuses them,
 * always grants it.
 */
export function claimHandsFree(): Promise<(() => void) | null> {
  const locks = navigator.locks as LockManager | undefined;
  const granted = () => {};
  if (!locks) return Promise.resolve(granted);
  return new Promise((resolve) => {
    locks
      .request(LOCK_NAME, { ifAvailable: true }, (lock) => {
        if (lock === null) {
          resolve(null);
          return undefined;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(granted));
  });
}
