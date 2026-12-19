import type { NativeViewFactory } from "./extensions.js";

function color(value: number): string {
  return "#" + value.toString(16).padStart(8, "0");
}

export const canvasFactory: NativeViewFactory = ({ document }) => {
  const element = document.createElement("canvas");
  const ctx = element.getContext("2d");
  if (!ctx) throw new Error("CANVAS_UNAVAILABLE");
  const win = document.defaultView!;
  let commands: number[] = [];
  function paint() {
    const scale = win.devicePixelRatio || 1;
    const width = Math.round(element.clientWidth * scale);
    const height = Math.round(element.clientHeight * scale);
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    if (!width || !height) return;
    const c = ctx!;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.clearRect(0, 0, width / scale, height / scale);
    c.beginPath();
    const a = commands;
    for (let i = 0; i < a.length;) {
      switch (a[i++]) {
        case 0: c.beginPath(); break;
        case 1: c.moveTo(a[i++], a[i++]); break;
        case 2: c.lineTo(a[i++], a[i++]); break;
        case 3: c.closePath(); break;
        case 4: c.fillStyle = color(a[i++]); c.fill(); break;
        case 5: c.strokeStyle = color(a[i++]); c.lineWidth = a[i++]; c.stroke(); break;
        case 6: c.bezierCurveTo(a[i++], a[i++], a[i++], a[i++], a[i++], a[i++]); break;
        case 7: c.clearRect(a[i++], a[i++], a[i++], a[i++]); break;
        case 8: c.fillStyle = color(a[i+4]); c.fillRect(a[i], a[i+1], a[i+2], a[i+3]); i += 5; break;
        case 9: c.strokeStyle = color(a[i+4]); c.lineWidth = a[i+5]; c.strokeRect(a[i], a[i+1], a[i+2], a[i+3]); i += 6; break;
      }
    }
  }
  function update(props: Record<string, unknown>) {
    const a = props.commands;
    if (!Array.isArray(a) || !a.every(Number.isFinite)) throw new Error("INVALID_CANVAS");
    const sizes = [1, 3, 3, 1, 2, 3, 7, 5, 6, 7];
    for (let i = 0; i < a.length;) {
      const size = sizes[a[i]];
      if (!size || i + size > a.length) throw new Error("INVALID_CANVAS");
      i += size;
    }
    commands = a;
    paint();
  }
  const observer = new ResizeObserver(paint);
  observer.observe(element);
  win.addEventListener("resize", paint);
  return {
    element, setProps: update,
    invoke(method, args) {
      if (method !== "draw") throw new Error("UNSUPPORTED_VIEW_METHOD");
      update(args as Record<string, unknown>);
      return null;
    },
    dispose() { observer.disconnect(); win.removeEventListener("resize", paint); commands = []; }
  };
};
