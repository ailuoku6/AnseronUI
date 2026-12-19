/** Build-time provenance only. Never included in the application runtime. */
export interface MappedSource {
  source: string;
  original: string;
  file: string;
  offsets: number[];
}
export function originalSource(source: string, file: string): MappedSource {
  return { source, original: source, file: file.replaceAll("\\", "/"), offsets: Array.from({ length: source.length }, (_, i) => i) };
}
function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    if (c === 10 || c === 13 || c === 0x2028 || c === 0x2029) starts.push(i + 1);
  }
  return starts;
}

/** Generated punctuation has no origin. Copied ranges retain exact UTF-16 positions. */
export type Fragment = string | { start: number; end: number } | Fragment[];
export function emitMapped(input: MappedSource, fragment: Fragment): MappedSource {
  const offsets: number[] = [], chunks: string[] = [];
  function emit(part: Fragment): void {
    if (Array.isArray(part)) part.forEach(emit);
    else if (typeof part === 'string') {
      chunks.push(part);
      for (let i = 0; i < part.length; i++) offsets.push(-1);
    } else {
      chunks.push(input.source.slice(part.start, part.end));
      for (let i = part.start; i < part.end; i++) offsets.push(input.offsets[i]);
    }
  }
  emit(fragment);
  return { ...input, source: chunks.join(''), offsets };
}

/** Apply explicit edits, retaining unchanged provenance and marking inserted code as generated. */
export function replaceMapped(input: MappedSource, search: string | RegExp, replacement: string, all = false): MappedSource {
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const collect = (...args: unknown[]): string => {
    const match = args[0] as string;
    const start = args[args.length - 2] as number;
    const text = replacement.replace(/\$(\d+|\$|&)/g, (_, key: string) => key === "$" ? "$" : key === "&" ? match : String(args[Number(key)] ?? ""));
    edits.push({ start, end: start + match.length, text });
    return text;
  };
  const source = all ? input.source.replaceAll(search, collect) : input.source.replace(search, collect);
  const offsets: number[] = [];
  let cursor = 0;
  for (const edit of edits) {
    for (let i = cursor; i < edit.start; i++) offsets.push(input.offsets[i]);
    // A rewrite has the source position of the replaced token; wholly inserted code has none.
    const old = input.source.slice(edit.start, edit.end);
    let prefix = 0, suffix = 0;
    while (prefix < old.length && prefix < edit.text.length && old[prefix] === edit.text[prefix]) prefix++;
    while (suffix < old.length - prefix && suffix < edit.text.length - prefix && old[old.length - suffix - 1] === edit.text[edit.text.length - suffix - 1]) suffix++;
    for (let i = 0; i < edit.text.length; i++) offsets.push(i < prefix ? input.offsets[edit.start + i] : i >= edit.text.length - suffix ? input.offsets[edit.end - (edit.text.length - i)] : edit.start === edit.end || prefix + suffix === old.length ? -1 : input.offsets[edit.start + prefix]);
    cursor = edit.end;
  }
  for (let i = cursor; i < input.source.length; i++) offsets.push(input.offsets[i]);
  return { ...input, source, offsets };
}

/** Compact compiler input: generated UTF-16 offset -> original file, 1-based line/column. */
export function sourceMapComment(input: MappedSource): string {
  const starts = lineStarts(input.original);
  const points: number[][] = [];
  for (let i = 0; i < input.offsets.length;) {
    const offset = input.offsets[i];
    if (offset < 0) {
      points.push([i, 0, 0, 0]);
      do { i++; } while (i < input.offsets.length && input.offsets[i] < 0);
      continue;
    }
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >>> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    const step = input.offsets[i + 1] === offset + 1 ? 1 : 0;
    points.push([i, lo + 1, offset - starts[lo] + 1, step]);
    const first = i++;
    while (i < input.offsets.length && input.offsets[i] === offset + (i - first) * step && input.offsets[i] < (starts[lo + 1] ?? input.original.length)) i++;
  }
  return "\n//# anseronuiSourceMap=" + JSON.stringify({ version: 1, file: input.file, points }) + "\n";
}
