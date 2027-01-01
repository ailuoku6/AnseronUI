import { Button, Text, View, useRouter, useState } from 'anseronui/ui';
import type { UIElement } from 'anseronui/ui';
import { useDevice } from './device.js';

export function DeviceCard(): UIElement {
  const device = useDevice();
  const [summary, setSummary] = useState('尚未读取设备信息');
  return <View style={{ flexDirection: 'column', gap: 12, padding: 16, backgroundColor: '#eaf2ff' }}>
    <Text testID="device-summary">{summary}</Text>
    <Button title="读取设备" onClick={() => {
      void device.info().then(
        info => setSummary(info.platform + ' · ' + info.version),
        () => setSummary('读取失败，请重试')
      );
    }} />
  </View>;
}

/** The app owns the route name and explicitly registers this screen. */
export function DeviceScreen(): UIElement {
  const router = useRouter();
  return <View style={{ flexGrow: 1, flexDirection: 'column', padding: 24, gap: 16 }}>
    <Text style={{ fontSize: 22, fontWeight: 'bold' }}>设备详情</Text>
    <DeviceCard />
    <Button title="返回" onClick={() => { void router.back(); }} />
  </View>;
}
