import json
import runpy
import tempfile
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

verify = runpy.run_path(str(Path(__file__).with_name("openharmony-pixels.py")))["verify"]


class CounterPixels(unittest.TestCase):
    def test_only_visible_counter_changes_pass(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            tree = {"children": [{"attributes": {"id": "smoke-count", "bounds": "[40,40][80,80]"}}]}
            for name in ("initial", "increment"):
                (folder / (name + ".json")).write_text(json.dumps(tree))
            frame = Image.new("RGB", (120, 120), "white")
            draw = ImageDraw.Draw(frame)
            draw.rectangle((45, 45, 50, 70), fill="black")
            frame.save(folder / "initial.jpeg")
            draw.rectangle((0, 0, 10, 10), fill="black")
            frame.save(folder / "increment.jpeg")
            with self.assertRaisesRegex(ValueError, "did not visibly change"):
                verify(folder)
            draw.rectangle((55, 45, 60, 70), fill="black")
            frame.save(folder / "increment.jpeg")
            self.assertGreater(verify(folder)["counterPixelsChanged"], 5)
            Image.new("RGB", frame.size, "white").save(folder / "increment.jpeg")
            with self.assertRaisesRegex(ValueError, "contrast"):
                verify(folder)


if __name__ == "__main__":
    unittest.main()
