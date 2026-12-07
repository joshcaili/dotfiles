// Dropping an image into the icons folder creates a House folder for it, and
// that work is asynchronous. Obsidian's watcher, however, reports a batch of
// copied files as a burst of "create" events, so several of them arrive while
// an earlier icon is still being synchronized. Handling them concurrently is
// not safe - House folder names must stay globally unique, and each sync reads
// the database to decide whether a name is free - so the events are funnelled
// through this queue and handled strictly one at a time instead of being
// dropped while another one is in flight.
function createHouseIconCreateQueue({ handle, onError } = {}) {
  const pending = new Set();
  let running = null;

  const drain = async () => {
    while (pending.size) {
      const [iconPath] = pending;
      pending.delete(iconPath);
      try {
        await handle(iconPath);
      } catch (error) {
        if (typeof onError === "function") onError(error, iconPath);
      }
    }
  };

  return {
    enqueue(iconPath) {
      const path = String(iconPath || "");
      if (!path) return false;
      pending.add(path);
      if (!running) {
        running = Promise.resolve().then(drain).finally(() => { running = null; });
      }
      return true;
    },
    // Resolves once every icon queued so far has been handled, including the
    // ones enqueued while draining.
    async settled() {
      while (running) await running;
    },
    get size() {
      return pending.size;
    },
    clear() {
      pending.clear();
    }
  };
}

module.exports = { createHouseIconCreateQueue };
