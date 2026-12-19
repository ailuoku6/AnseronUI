import { clearTimeout, setTimeout, useEffect, useServices } from '@anseronui/ui';
import { watch, openChannel } from './resources-api.js';

const retained: (() => void)[] = [];

export function useLeaks(enabled: boolean, foreign: number) {
  const services = useServices();
  useEffect(() => {
    const stop = services.page.subscribe(() => {});
    return () => {
      if (enabled) stop();
    };
  }, [enabled]);
  useEffect(() => {
    const id = setTimeout(() => {}, 10);
    return () => clearTimeout(foreign);
  }, [foreign]);
  useEffect(() => {
    const stop = watch();
    retained.push(() => stop());
    return stop;
  }, []);
}

export function duplicate() {
  const channel = openChannel();
  const alias = channel;
  channel.close();
  alias.close();
}

export function stale() {
  const stop = watch();
  stop();
  const alias = stop;
}

export function acquisitionFailure() {
  const first = watch();
  const second = watch();
  second();
  first();
}

export function overridden() {
  const stop = watch();
  try {
    throw new Error('exit');
  } finally {
    return;
  }
}

export async function pending(input: Promise<void>) {
  const stop = watch();
  await input;
  stop();
}

export function unsupported(count: number) {
  for (let i = 0; i < count; i++) {
    const stop = watch();
    stop();
  }
}
