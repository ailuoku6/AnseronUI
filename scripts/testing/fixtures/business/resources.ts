import {
  clearTimeout,
  setTimeout as schedule,
  useEffect as effect,
  usePageEffect,
  useServices,
  useTimers,
} from '@anseronui/ui';
import { openChannel, watch } from './resources-api.js';

export function useUpdates(enabled: boolean) {
  const timers = useTimers();
  const services = useServices();
  effect(() => {
    if (!enabled) return;
    const id = timers.setTimeout(() => {}, 500);
    const alias = id;
    return () => timers.clearTimeout(alias);
  }, [enabled]);
  usePageEffect(() => services.page.subscribe(() => {}), []);
  effect(() => {
    const unsubscribe = services.subscribe('news', () => {});
    return unsubscribe;
  }, []);
  effect(() => watch(), []);
}

export async function request(input: Promise<void>) {
  const stop = watch();
  try {
    await input;
  } finally {
    stop();
  }
}

export function send(failed: boolean) {
  const channel = openChannel();
  try {
    const id = schedule(() => {}, 500);
    try {
      if (failed) throw new Error('failed');
      return;
    } finally {
      clearTimeout(id);
    }
  } finally {
    channel.close();
  }
}
