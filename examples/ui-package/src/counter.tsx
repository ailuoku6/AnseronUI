import { Button, Text, View, useRouter, useState } from 'anseronui/ui';
import type { UIElement } from 'anseronui/ui';

export function Counter(): UIElement {
  const [value, setValue] = useState(0);
  return <View style={{ flexDirection: 'column', gap: 8 }}>
    <Text>当前数量 {value}</Text>
    <Button title="增加数量" onClick={() => setValue(old => old + 1)} />
  </View>;
}

export function CounterScreen(): UIElement {
  const router = useRouter();
  return <View style={{ flexDirection: 'column', padding: 24, gap: 16, flexGrow: 1 }}>
    <Text style={{ fontWeight: 'bold', fontSize: 22 }}>数量设置</Text>
    <Counter />
    <Button title="返回" onClick={() => { void router.back(); }} />
  </View>;
}
