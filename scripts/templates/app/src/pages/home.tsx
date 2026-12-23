import { Button, Text, View, definePage, useRouter, useState } from "@anseronui/ui";
import type { UIElement } from "@anseronui/ui";

/**
 * @requires value >= 0 && value <= 1000000
 * @prove result => result > value && result === value + 1
 */
function increment(value: number): number {
  return value + 1;
}

export function Home(): UIElement {
  const router = useRouter();
  const [count, setCount] = useState(0);
  return <View style={{ flexDirection: "column", padding: 24, gap: 16, flexGrow: 1, backgroundColor: "#f5f7fb" }}>
    <Text style={{ fontSize: 24, fontWeight: "bold" }}>__APP_NAME__</Text>
    <Text>欢迎使用你的全新跨平台 App。共享 TSX 页面运行于 iOS、Android 和 Web。</Text>
    <Text testID="count">计数: {count}（返回后保留）</Text>
    <Button testID="increment" title="+1" onClick={() => setCount(value => increment(value))} />
    <Button testID="open-details" title="打开详情页" onClick={() => { void router.push("details", { source: "home", count }); }} />
  </View>;
}

export const homePage = definePage("home", Home);
