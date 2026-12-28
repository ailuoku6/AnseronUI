"""Check the native counter region in both frames, excluding clocks and other UI."""
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageChops


def counter(tree):
    attrs = tree.get("attributes", {})
    if attrs.get("id") == "smoke-count":
        return attrs["bounds"]
    for child in tree.get("children", []):
        found = counter(child)
        if found:
            return found


def verify(directory):
    frames = []
    for name in ("initial", "increment"):
        bounds = counter(json.loads((directory / (name + ".json")).read_text()))
        box = tuple(map(int, re.findall(r"-?\d+", bounds)))
        with Image.open(directory / (name + ".jpeg")) as image:
            x, y, right, bottom = box
            if not (0 <= x < right <= image.width and 0 <= y < bottom <= image.height):
                raise ValueError(f"Counter outside {name} screenshot: {box}")
            crop = image.crop(box).convert("L")
            if crop.getextrema()[1] - crop.getextrema()[0] < 50:
                raise ValueError(f"No visible text contrast in {name} counter")
            frames.append(crop)
    before, after = frames
    diff = ImageChops.difference(before, after.resize(before.size))
    changed = sum(diff.histogram()[50:])
    if changed < 5:
        raise ValueError("Rendered counter did not visibly change after native click")
    return {"counterPixelsChanged": changed, "threshold": 50}


if __name__ == "__main__":
    path = Path(sys.argv[1])
    report = verify(path)
    (path / "pixels.json").write_text(json.dumps(report) + "\n")
    print("::notice::OpenHarmony counter pixels passed", report)
