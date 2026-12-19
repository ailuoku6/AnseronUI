// One flat display list per picture. Colours are unsigned 0xRRGGBBAA.
// 0 begin, 1 move, 2 line, 3 close, 4 fill, 5 stroke, 6 cubic,
// 7 clearRect, 8 fillRect, 9 strokeRect. Rectangles preserve the current path.
function rgba(value: string): number {
  if (!/^#([a-fA-F0-9]{3}|[a-fA-F0-9]{6}|[a-fA-F0-9]{8})$/.test(value)) throw new Error("INVALID_CANVAS_COLOR");
  if (value.length === 4) return parseInt(value[1]+value[1]+value[2]+value[2]+value[3]+value[3]+"ff", 16);
  return parseInt(value.slice(1) + (value.length === 7 ? "ff" : ""), 16);
}

export class CanvasContext2D {
  fillStyle = "#000";
  strokeStyle = "#000";
  lineWidth = 1;
  private commands: number[] = [];
  private hasPoint = false;

  beginPath(): void { this.commands.push(0); this.hasPoint = false; }
  moveTo(x: number, y: number): void { this.commands.push(1, x, y); this.hasPoint = true; }
  lineTo(x: number, y: number): void { this.commands.push(this.hasPoint ? 2 : 1, x, y); this.hasPoint = true; }
  closePath(): void { if (this.hasPoint) this.commands.push(3); }
  bezierCurveTo(x1: number, y1: number, x2: number, y2: number, x: number, y: number): void {
    if (!this.hasPoint) this.moveTo(x1, y1);
    this.commands.push(6, x1, y1, x2, y2, x, y);
  }
  arc(x: number, y: number, radius: number, start: number, end: number, counterclockwise = false): void {
    if (radius < 0 || !Number.isFinite(end - start)) throw new Error("INVALID_CANVAS_ARC");
    const circle = 2 * Math.PI;
    const direction = counterclockwise ? -1 : 1;
    let sweep = (end - start) * direction;
    if (sweep < 0) sweep = ((sweep % circle) + circle) % circle;
    const count = Math.ceil(Math.min(circle, sweep) / (Math.PI / 2));
    this.lineTo(x + radius * Math.cos(start), y + radius * Math.sin(start));
    if (count === 0 || radius === 0) return;
    // Quarter-circle cubics keep the direction and path joins identical across hosts.
    const step = direction * Math.min(circle, sweep) / count;
    const k = 4 / 3 * Math.tan(step / 4);
    for (let i = 0; i < count; i++) {
      const a = start + i * step, b = a + step;
      const ax = radius * Math.cos(a), ay = radius * Math.sin(a);
      const bx = radius * Math.cos(b), by = radius * Math.sin(b);
      this.bezierCurveTo(x+ax-k*ay, y+ay+k*ax, x+bx+k*by, y+by-k*bx, x+bx, y+by);
    }
  }
  private width(): number {
    if (!(this.lineWidth > 0)) throw new Error("INVALID_CANVAS_LINE_WIDTH");
    return this.lineWidth;
  }
  fill(): void { this.commands.push(4, rgba(this.fillStyle)); }
  stroke(): void { this.commands.push(5, rgba(this.strokeStyle), this.width()); }
  private rect(op: number, x: number, y: number, w: number, h: number): void {
    this.commands.push(op, Math.min(x, x+w), Math.min(y, y+h), Math.abs(w), Math.abs(h));
  }
  clearRect(x: number, y: number, w: number, h: number): void { this.rect(7, x, y, w, h); }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.rect(8, x, y, w, h);
    this.commands.push(rgba(this.fillStyle));
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.rect(9, x, y, w, h);
    this.commands.push(rgba(this.strokeStyle), this.width());
  }
  /** @internal */
  finish(): number[] {
    for (const value of this.commands) {
      if (!Number.isFinite(value) || Math.abs(value) > 4294967295) throw new Error("INVALID_CANVAS_NUMBER");
    }
    return this.commands;
  }
}

export type CanvasDraw = (context: CanvasContext2D) => void;
export function recordCanvas(draw?: CanvasDraw): { commands: number[] } {
  const context = new CanvasContext2D();
  if (draw) draw(context);
  return { commands: context.finish() };
}
