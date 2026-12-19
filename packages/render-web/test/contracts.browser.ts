import { BrowserReferenceHost } from '../src/index.js';
import { contractsPage } from '../../../examples/components/contracts.js';
export async function verifyContracts() {
  const root = document.createElement('div');
  root.style.cssText = 'width:390px;height:800px';
  document.body.append(root);
  const host = new BrowserReferenceHost(root, contractsPage, undefined, {
    components: {
      DemoSwitch: ({ document }) => {
        const element = document.createElement('input');
        element.type = 'checkbox';
        return {
          element,
          setProps: (p) => {
            element.checked = !!p.value;
          },
          dispose: () => {},
        };
      },
    },
  });
  const get = (id: string) => root.querySelector<HTMLElement>('[data-testid="' + id + '"]');
  try {
    await host.mount('contracts', 390, 800);
    if (get('updated')?.textContent !== 'initial') throw Error('Missing initial state');
    await new Promise((r) => setTimeout(r, 100));
    await host.flush();
    get('exercise')!.click();
    for (let i = 0; i < 200 && get('result')?.textContent !== 'verified'; i++) {
      await new Promise((r) => setTimeout(r, 30));
      await host.flush();
    }
    if (get('result')?.textContent !== 'verified')
      throw Error(
        JSON.stringify(
          ['scroll', 'rows'].map((id) => {
            const e = get(id)!;
            return [e.scrollTop, e.scrollHeight, e.clientHeight];
          }),
        ) +
          root.textContent +
          ' ' +
          JSON.stringify(host.diagnostics),
      );
    for (const id of [
      'box',
      'spans',
      'controlled',
      'asset',
      'media',
      'switch',
      'date',
      'item-90',
      'first',
      'second',
    ])
      if (!get(id)) throw Error(id);
    if (
      get('updated')!.textContent !== 'updated' ||
      get('spans')!.textContent !== 'AB' ||
      !(get('switch') as HTMLInputElement).checked ||
      (get('controlled') as HTMLInputElement).value !== 'accepted'
    )
      throw Error('Invalid updated props');
    if (get('exercise')!.getAttribute('aria-disabled') !== 'true') throw Error('Not disabled');
    return {
      contracts: [
        'view.resize',
        'text.update',
        'rich.spans',
        'button.disabled',
        'input.controlled',
        'scroll.offset',
        'image.load',
        'video.mount',
        'native.switch',
        'date.controlled',
        'list.jump',
        'fragment.children',
      ].map((id) => 'AnseronUIContract:' + id),
    };
  } finally {
    await host.destroy();
    root.remove();
  }
}
