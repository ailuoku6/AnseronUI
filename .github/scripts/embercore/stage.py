"""Install our Intel probe into a disposable Embercore desktop."""
from pathlib import Path
import plistlib
import shutil
import struct
import sys


def check_app(app):
    # Little-endian MH_MAGIC_64, CPU_TYPE_X86_64 and MH_EXECUTE.
    with (app / "Contents/MacOS/Probe").open("rb") as binary:
        magic, cpu, _, kind = struct.unpack("<IIII", binary.read(16))
    if (magic, cpu, kind) != (0xfeedfacf, 0x01000007, 2):
        raise ValueError(f"Expected an Intel Mach-O executable, got {magic:#x} {cpu:#x} {kind}")


def stage(root, app):
    root = root.resolve()
    if root.name != "root-intel" or root.parent.name != "work":
        raise ValueError("Expected Embercore work/root-intel")
    cache = root / "System/Library/xpc/launchd.plist"
    agents = root / "System/Library/LaunchAgents"
    applications = root / "Applications"
    for path in (cache, agents, applications):
        if not path.resolve().is_relative_to(root):
            raise ValueError(f"Guest path escapes root: {path}")
    data = plistlib.loads(cache.read_bytes())
    shutil.copytree(app, applications / "Probe.app")
    label = "org.anseronui.renderprobe"
    # Wait for the Aqua desktop to finish ordering its first Finder window.
    job = dict(Label=label, LimitLoadToSessionType="Aqua", RunAtLoad=True,
               ProgramArguments=["/bin/sh", "-c", "sleep 25 && exec /Applications/Probe.app/Contents/MacOS/Probe"],
               EnvironmentVariables=dict(PROBE_OUTPUT="/private/tmp/AnseronRenderProbe.png",
                                         PROBE_STAY_OPEN="1"),
               StandardErrorPath="/private/tmp/AnseronRenderProbe.err")
    path = agents / (label + ".plist")
    data["LaunchDaemons"]["/" + str(path.relative_to(root))] = job
    with path.open("xb") as fp:
        plistlib.dump(job, fp)
    tmp = cache.with_suffix(".tmp")
    with tmp.open("xb") as fp:
        plistlib.dump(data, fp, fmt=plistlib.FMT_BINARY, sort_keys=False)
    tmp.replace(cache)


if __name__ == "__main__":
    app = Path(".verification/idroid/macos/Probe.app")
    check_app(app)
    if sys.argv[1:] != ["--check"]:
        stage(Path(".embercore/work/root-intel"), app)
