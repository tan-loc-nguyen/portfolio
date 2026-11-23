# Test helper: runs argv[2:] on a pseudo-terminal, types argv[1] at the first [y/N] prompt, prints the screen, exits like the child.
import os, pty, select, signal, sys, time

keys = sys.argv[1].encode()
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])

screen, typed, deadline = b'', False, time.time() + 20
while time.time() < deadline:
    if not select.select([terminal], [], [], 0.1)[0]:
        continue
    try:
        chunk = os.read(terminal, 1024)
    except OSError:  # Linux reports a closed terminal as an error
        break
    if not chunk:
        break
    screen += chunk
    if not typed and b'[y/N] ' in screen:
        os.write(terminal, keys)
        typed = True
else:
    os.kill(pid, signal.SIGKILL)

sys.stdout.buffer.write(screen)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
