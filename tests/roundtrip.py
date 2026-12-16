"""Launch each native Place and the browser in independent bounded environments."""
from contextlib import contextmanager, ExitStack
import argparse
import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


@contextmanager
def process(command, env):
    with subprocess.Popen(command, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          env=env) as fixture:
        try:
            yield fixture
        finally:
            fixture.stdin.close()
            for line in fixture.stdout:
                print(line.rstrip(), flush=True)
        if fixture.wait():
            raise SystemExit(f"{command[4]} failed")


def expect(proc, event):
    for line in proc.stdout:
        print(line.rstrip(), flush=True)
        if line.rstrip() == event:
            return
    raise SystemExit(f"Stopped before {event}")


def main():
    options = argparse.ArgumentParser(description=__doc__)
    options.add_argument("work", type=Path)
    options.add_argument("release", type=Path)
    options.add_argument("--consumer", type=Path, required=True, help="bounded test wrapper")
    options.add_argument("--browser-runner", type=Path, required=True, help="isolated browser wrapper")
    options.add_argument("--resume", action="store_true", help="continue against this work directory's seeded Place")
    options.add_argument("--desktop", type=Path, required=True, help="start a native desktop from this private fixture")
    options.add_argument("--desktop-cache", type=Path, help="cache with the verified assets library")
    args = options.parse_args()
    os.umask(0o077)
    prefix = [args.consumer, "--", sys.executable, "-B"]
    native = prefix + [ROOT / "tests/places.py", args.work, "--browser"]
    if args.resume:
        native.append("--resume")
    output = args.work / f"browser-{os.getpid()}"
    chrome = [args.browser_runner, ROOT / "tests/browser.mjs", args.work / "profile.json", output]
    with ExitStack() as stack:
        repo = stack.enter_context(process(native, os.environ))
        command = prefix + [ROOT / "tests/desktop.py", args.desktop, args.release, "--port", "31217", "--hold"]
        if args.desktop.exists():
            command.append("--resume")
        env = os.environ.copy()
        if args.desktop_cache:
            env["HIRSEL_CACHE_DIR"] = str(args.desktop_cache)
        desk = stack.enter_context(process(command, env))
        expect(desk, "Desktop ready http://127.0.0.1:31217")
        expect(repo, "Browser ready")
        print("Screenshots in", output, flush=True)
        subprocess.run(chrome, check=True)
        print("verified", file=repo.stdin, flush=True)
        print("verified", file=desk.stdin, flush=True)


if __name__ == "__main__":
    main()
