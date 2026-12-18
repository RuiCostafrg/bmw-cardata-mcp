"""Run a private terminal login, then immediately test the live MCP connection."""
import signal
import subprocess
import sys


def main():
    # Keep the terminal attached to stdin and stderr for BMW's private prompts.
    with subprocess.Popen(["dotnet", "bin/local/bmw-mcp.dll", "connect"],
                          stdout=subprocess.PIPE, text=True) as broker:
        try:
            if broker.stdout.readline().strip() != "ready":
                return 1
            check = subprocess.run([sys.executable, "-I", "tests/smoke.py", "--live"])
            if check.returncode:
                print("Verification incomplete. Session remains available.", file=sys.stderr)
            else:
                print("MCP verification passed. Leave this terminal open.", flush=True)
            return broker.wait() or check.returncode
        except KeyboardInterrupt:
            return 130
        finally:
            if broker.poll() is None:
                broker.send_signal(signal.SIGINT)
                try:
                    broker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    broker.kill()


if __name__ == "__main__":
    sys.exit(main())
