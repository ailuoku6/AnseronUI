import { Button, Text, View, definePage, useState } from "@anseronui/ui";
import type { UIElement } from "@anseronui/ui";

function SmokePage(): UIElement {
  const [count, setCount] = useState(0);
  return <View style={{ width: 320, padding: 24 }}>
    <Text>GTK smoke count: {count}</Text>
    <Button title="Increment" onClick={() => setCount(value => value + 1)} />
  </View>;
}

export const smokePage = definePage("smoke", SmokePage);
