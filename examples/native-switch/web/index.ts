import type { PlatformExtensions } from 'anseronui/render-web';

export function createExtensions(): PlatformExtensions {
  return { components: {
    'Example.Switch': ({ document, emit }) => {
      const element = document.createElement('input');
      element.type = 'checkbox';
      element.setAttribute('role', 'switch');
      const changed = () => emit('change', element.checked);
      element.addEventListener('change', changed);
      return {
        element,
        setProps(props) { element.checked = props.value === true; },
        invoke(method) {
          if (method !== 'getValue') throw new Error('UNSUPPORTED_METHOD: ' + method);
          return element.checked;
        },
        dispose() { element.removeEventListener('change', changed); }
      };
    }
  } };
}
