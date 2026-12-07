class DeferredDbCheckpoint {
  constructor({ getConnection, checkpoint, onError, frameWindow = typeof window === "undefined" ? null : window }) {
    this.getConnection = getConnection;
    this.checkpoint = checkpoint;
    this.onError = onError;
    this.frameWindow = frameWindow;
    this.connection = null;
    this.revision = 0;
    this.completedRevision = 0;
    this.frame = null;
    this.task = null;
    this.fallback = null;
    this.error = null;
  }

  get dirty() { return this.revision > this.completedRevision; }

  cancel() {
    if (this.frame !== null) this.frameWindow?.cancelAnimationFrame(this.frame);
    if (this.task !== null) clearTimeout(this.task);
    if (this.fallback !== null) clearTimeout(this.fallback);
    this.frame = this.task = this.fallback = null;
  }

  request() {
    const connection = this.getConnection();
    if (!connection) return;
    if (this.dirty && this.connection !== connection) throw new Error("Flush graph saves before replacing the database connection.");
    this.connection = connection;
    this.revision++;
    if (this.frame !== null || this.task !== null || this.fallback !== null) return;
    const run = () => {
      this.cancel();
      if (this.getConnection() !== connection) return;
      try { this.flush(); } catch (error) { this.onError?.(error); }
    };
    this.fallback = setTimeout(run, 250);
    this.fallback?.unref?.();
    if (this.frameWindow?.requestAnimationFrame) {
      this.frame = this.frameWindow.requestAnimationFrame(() => {
        this.frame = null;
        this.task = setTimeout(run, 0);
      });
    }
  }

  flush() {
    this.cancel();
    if (!this.dirty) return;
    if (this.getConnection() !== this.connection) throw new Error("A pending graph save belongs to a replaced database connection.");
    const targetRevision = this.revision;
    try {
      this.checkpoint(this.connection);
      this.completedRevision = targetRevision;
      this.error = null;
    } catch (error) {
      this.error = error;
      throw error;
    }
  }
}

module.exports = { DeferredDbCheckpoint };
