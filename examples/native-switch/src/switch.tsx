import { createNativeComponent, useImperativeHandle, useRef } from 'anseronui/ui';
import type { NativeComponentEvent, NodeHandle, RefTarget, UIElement } from 'anseronui/ui';

const PlatformSwitch = createNativeComponent<{ value: boolean }>('Example.Switch');

export interface SwitchHandle {
  getValue(): Promise<boolean>;
}

export interface NativeSwitchProps {
  value: boolean;
  onValueChange: (value: boolean) => void;
  ref?: RefTarget<SwitchHandle>;
  testID?: string;
  accessibilityLabel?: string;
}

export function NativeSwitch(props: NativeSwitchProps): UIElement {
  const node = useRef<NodeHandle | null>(null);
  useImperativeHandle(props.ref, () => ({
    getValue: async () => {
      const current = node.current;
      if (!current) throw new Error('Switch is unmounted');
      return current.invoke<boolean>('getValue');
    }
  }), []);
  return <PlatformSwitch
    ref={node}
    testID={props.testID}
    accessibilityLabel={props.accessibilityLabel}
    style={{ width: 64, height: 44 }}
    nativeProps={{ value: props.value }}
    onNativeEvent={(event: NativeComponentEvent) => {
      if (event.name === 'change' && typeof event.data === 'boolean') props.onValueChange(event.data);
    }}
  />;
}
