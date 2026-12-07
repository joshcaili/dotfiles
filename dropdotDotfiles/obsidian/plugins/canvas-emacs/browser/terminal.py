"""Run terminal Emacs without an OS window and drain its terminal output.

UI updates and input use the private Unix socket, not terminal escape sequences.
"""
import os
import pty
import signal
import sys

pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])

def stop(_signal, _frame):
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)
    sys.exit(0)

signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
try:
    while True:
        data = os.read(terminal, 65536)
        if not data:
            break
        # Startup diagnostics only; never send buffer contents to the bridge log.
        if not os.path.exists(os.environ['CANVAS_BROWSER_SOCKET']):
            sys.stderr.buffer.write(data[-4000:])
            sys.stderr.buffer.flush()
except OSError:
    pass
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
