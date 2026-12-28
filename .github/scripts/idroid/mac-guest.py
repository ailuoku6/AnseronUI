"""Add the test app to the disposable iDroid guest's graphical session."""
from pathlib import Path
import plistlib
import shutil
import sys


def stage(root):
    # Do not modify the host. Match fwprep's cached and on-disk job format.
    if root.resolve() != Path("/tmp/idroid-work/root") or sys.platform != "linux":
        raise ValueError("Expected the isolated Linux iDroid work directory")
    exe = "/Applications/Probe.app/Contents/MacOS/Probe"
    if not (root / exe[1:]).is_file():
        raise FileNotFoundError(exe)
    label = "org.anseronui.renderprobe"
    job = dict(Label=label, ProgramArguments=[exe], RunAtLoad=True,
               EnvironmentVariables=dict(PROBE_OUTPUT="/private/tmp/AnseronRenderProbe.png",
                                         PROBE_STAY_OPEN="1"),
               LimitLoadToSessionType=["LoginWindow", "Aqua"])
    key = f"/System/Library/LaunchAgents/{label}.plist"
    cache = root / "System/Library/xpc/launchd.plist"
    data = plistlib.loads(cache.read_bytes())
    data["LaunchDaemons"][key] = job
    (root / key[1:]).write_bytes(plistlib.dumps(job))
    tmp = cache.with_suffix(".tmp")
    tmp.write_bytes(plistlib.dumps(data, fmt=plistlib.FMT_BINARY, sort_keys=False))
    tmp.replace(cache)


if __name__ == "__main__":
    # The pinned Action stages macOS apps but starts the app helper only on
    # mobile platforms. Insert one hook between guest staging and guest boot.
    src = Path(".idroid-action/src")
    path = src / "runtime_testing.py"
    code = path.read_text()
    anchor = "    panel_port = _allocate_free_port()"
    if code.count(anchor) != 1:
        raise RuntimeError("Recheck iDroid boot hook against upstream")
    # tiann/iDroid@1a7bdada kernel/identity.cpp accepts --device-model
    # only for mobile guests. Let ikernel read the Mac identity from the image.
    mobile_override = '        "--device-model",\n        model,\n        "--panel-port",'
    if code.count(mobile_override) != 1:
        raise RuntimeError("Recheck iDroid model override against upstream")
    code = code.replace(mobile_override, '        "--panel", "1440x900@144",\n        "--panel-port",')
    shutil.copyfile(__file__, src / "mac_guest.py")
    path.write_text(code.replace(anchor, "    from src.mac_guest import stage\n    stage(env.root_dir)\n" + anchor))
