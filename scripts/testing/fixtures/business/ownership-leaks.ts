import { useEffect, useRef, useTimers } from '@anseronui/ui';
import { watch } from './resources-api.js';

export function useLost() {
  const handle = useRef<(() => void) | null>(null);
  useEffect(() => () => handle.current?.(), []);
  return () => {
    handle.current = watch();
  };
}
export function usePartial() {
  const handles = useRef<Array<() => void>>([]);
  useEffect(
    () => () => {
      for (const stop of handles.current) stop();
    },
    [],
  );
  return () => {
    handles.current.push(watch());
  };
}
export function useLate() {
  const handles = useRef(new Set<() => void>());
  useEffect(
    () => () => {
      for (const stop of handles.current) stop();
      handles.current.clear();
    },
    [],
  );
  return async (p: Promise<void>) => {
    await p;
    handles.current.add(watch());
  };
}
export function useOverwritten() {
  const table = useRef(new Map<string, () => void>());
  useEffect(
    () => () => {
      for (const stop of table.current.values()) stop();
      table.current.clear();
    },
    [],
  );
  return (key: string) => {
    table.current.set(key, watch());
  };
}
export function usePolling() {
  const timers = useTimers();
  useEffect(() => {
    let id = 0;
    const next = () => {
      id = timers.setTimeout(next, 100);
    };
    id = timers.setTimeout(next, 100);
  }, []);
}
/** @capacity 8 */
const messages: string[] = [];
export function remember(m: string) {
  messages.push(m);
}
const singleton: { fn?: () => string } = {};
export function hold(page: { title: string }) {
  const read = () => page.title;
  singleton.fn = () => read();
}
/** @consumes */
function dispose(stop: () => void) {
  stop();
}
export function duplicate() {
  const stop = watch();
  dispose(stop);
  stop();
}
