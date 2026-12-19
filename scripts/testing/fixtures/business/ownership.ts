import { useEffect, usePageEffect, useRef, useTimers } from '@anseronui/ui';
import { watch, openChannel } from './resources-api.js';

/** @resource close */
function create() {
  return openChannel();
}

/** @consumes close */
function dispose(channel: { close(): void }) {
  channel.close();
}

export function transfer() {
  const service = { channel: create() };
  dispose(service.channel);
}

export function useOne() {
  const current = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      current.current?.();
      current.current = null;
    },
    [],
  );
  return () => {
    current.current?.();
    current.current = watch();
  };
}

export function useMany() {
  const live = useRef(true);
  const handles = useRef<Array<() => void>>([]);
  useEffect(
    () => () => {
      live.current = false;
      for (const stop of handles.current) stop();
      handles.current = [];
    },
    [],
  );
  return async (p: Promise<void>) => {
    await p;
    if (!live.current) return;
    handles.current.push(watch());
  };
}

export function useSet() {
  const channels = useRef(new Set<{ close(): void }>());
  useEffect(
    () => () => {
      for (const ch of channels.current) ch.close();
      channels.current.clear();
    },
    [],
  );
  return () => {
    channels.current.add(openChannel());
  };
}

export function useMap() {
  const subscriptions = useRef(new Map<string, () => void>());
  useEffect(
    () => () => {
      for (const stop of subscriptions.current.values()) stop();
      subscriptions.current.clear();
    },
    [],
  );
  return (key: string) => {
    if (subscriptions.current.has(key)) return;
    subscriptions.current.set(key, watch());
  };
}

export function usePolling() {
  const timers = useTimers();
  usePageEffect(() => {
    let id = 0;
    const next = () => {
      id = timers.setTimeout(next, 100);
    };
    id = timers.setTimeout(next, 100);
    return () => timers.clearTimeout(id);
  }, []);
}

const singleton: { listen: (() => string) | null } = { listen: null };
export function useListener(page: { title: string }) {
  useEffect(() => {
    singleton.listen = () => page.title;
    return () => {
      singleton.listen = null;
    };
  }, [page]);
}

/** @capacity 64 */
const cache = new Map<string, string>();
export function remember(key: string, value: string) {
  if (cache.size >= 64) return;
  cache.set(key, value);
}
