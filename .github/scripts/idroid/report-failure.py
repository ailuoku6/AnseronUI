"""Expose the failing iDroid stage in the job summary, even before guest boot."""
import sys
import traceback


def report(kind, error, tb):
    sys.__excepthook__(kind, error, tb)
    stages = [frame.name for frame in traceback.extract_tb(tb) if frame.filename.endswith(
        ("runtime_testing.py", "stage_rootfs.py", "range_zip64.py", "mac_guest.py", "package_ipa.py"))]
    detail = str(error).splitlines()[0][:350] if str(error) else ""
    for frame, _ in traceback.walk_tb(tb):
        if frame.f_code.co_name != "run_boot_and_test":
            continue
        proc = frame.f_locals.get("boot_proc")
        if proc is not None:
            detail += f" guest exit={proc.poll()} after cleanup"
        lines = frame.f_locals.get("os_log_lines", [])
        for marker in ("launchd", "WindowServer", "loginwindow", "Probe.app", "SIGKILL", "SIGSEGV"):
            detail += f" {marker}={sum(marker in line for line in lines)}"
    print(f"::error::iDroid {' > '.join(stages)} {kind.__name__}: {detail.replace('%','%25')}", flush=True)


sys.excepthook = report
