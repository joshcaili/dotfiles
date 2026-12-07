// The bundled single-thread IDBFS backend normally lists local paths before
// asynchronously reading IndexedDB. A Ladybug checkpoint during that wait can
// remove a listed WAL/shadow file before reconcile() reads it. Fetch the remote
// set first, then list and read local files in the same synchronous turn.
function checkpointSafeIdbfsBackend(idbfs) {
  const backend = Object.create(idbfs);
  backend.syncfs = (mount, populate, callback) => {
    if (populate) return idbfs.syncfs(mount, populate, callback);
    idbfs.getRemoteSet(mount, (error, remote) => {
      if (error) return callback(error);
      idbfs.getLocalSet(mount, (error, local) => {
        if (error) return callback(error);
        idbfs.reconcile(local, remote, callback);
      });
    });
  };
  return backend;
}

module.exports = { checkpointSafeIdbfsBackend };
