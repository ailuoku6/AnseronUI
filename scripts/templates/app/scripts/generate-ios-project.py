"""Delegate Xcode project generation to the configured SDK."""
import json
from pathlib import Path
import runpy

root = Path(__file__).resolve().parent.parent
config = json.loads((root/'anseronui.config.json').read_text())
framework = (root/config['app']['framework']).resolve()
runpy.run_path(str(framework/'scripts/hosts/ios/generate-project.py'), init_globals={'root': root})
