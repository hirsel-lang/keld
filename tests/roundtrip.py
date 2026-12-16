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
    options.add_argument("release", type=Path, nargs="?", help="local desktop release when starting a fixture")
    options.add_argument("--consumer", type=Path, required=True, help="bounded test wrapper")
    options.add_argument("--browser-runner", type=Path, required=True, help="isolated browser wrapper")
    options.add_argument("--resume", action="store_true", help="continue against this work directory's seeded Place")
    options.add_argument("--desktop", type=Path, help="start a native desktop from this private fixture")
    options.add_argument("--source", type=Path, help="exercise the self-hosted edits on this clean source export")
    options.add_argument("--action", choices=["edit", "resume", "verify", "reopen", "review", "contested", "sessions"], default="edit")
    options.add_argument("--installed", type=Path, help="use installed Dev services for the self-hosted edits")
    options.add_argument("--desktop-cache", type=Path, help="cache with the verified assets library")
    args = options.parse_args()
    os.umask(0o077)
    prefix = [args.consumer, "--", sys.executable, "-B"]
    native = prefix + [ROOT / "tests/places.py", args.work, "--browser"]
    if args.resume:
        native.append("--resume")
    output = args.work / f"browser-{os.getpid()}"
    chrome = [args.browser_runner, ROOT / "tests/browser.mjs", args.work / "profile.json", output]
    if args.action not in ("edit", "sessions") and not args.source:
        options.error("This action requires a source snapshot")
    if args.source:
        native = prefix + [ROOT / "tests/selfhost.py", args.work, args.source, "--action", args.action]
        chrome = [args.browser_runner, ROOT / "tests/selfhost.mjs", args.work / "profile.json", output, args.action]
    if args.action == "sessions":
        if not args.installed or args.source:
            options.error("The delegated session test needs --installed and no --source")
        native = prefix + [ROOT / "tests/agent.py", "--browser", args.work, "--installed", args.installed]
        chrome = [args.browser_runner, ROOT / "tests/selfhost.mjs", args.work / "profile.json", output, args.action]
    elif args.installed:
        if not args.source:
            options.error("An installed run requires a clean source snapshot")
        native += ["--installed", args.installed]
    elif not args.desktop or not args.release:
        options.error("Supply a release and --desktop for a local desktop fixture")
    if args.action == "reopen" and not args.installed:
        from places import workbench, bundle
        source = args.work / "landed/dev/desktop"
        target = args.desktop / "desktop"
        if not target.exists():
            import shutil
            args.desktop.mkdir(mode=0o700, parents=True, exist_ok=True)
            workbench.stage(source, target, {})
            shutil.copytree(args.release, target / "web")
        if bundle.capture(source, ".") != bundle.capture(target, "."):
            raise ValueError("The rebuilt desktop source differs from the accepted export")
    with ExitStack() as stack:
        repo = stack.enter_context(process(native, os.environ))
        if not args.installed:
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
        if not args.installed:
            print("verified", file=desk.stdin, flush=True)


if __name__ == "__main__":
    main()
