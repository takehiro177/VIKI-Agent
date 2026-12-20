/** Per-chat confirmation queue. A Send waits only for picks made in its own chat. */
export function createModePicks() {
  const pending = new Map<string, Promise<boolean>>();

  function start(id: string, run: () => Promise<boolean>): void {
    const previous = pending.get(id);
    const pick = (previous ? previous.then(run) : run()).catch(() => false);
    pending.set(id, pick);
    void pick.then(() => {
      if (pending.get(id) === pick) pending.delete(id);
    });
  }

  return { start, wait: (id: string) => pending.get(id) ?? null };
}
