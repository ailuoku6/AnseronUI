import {
  View,
  Text,
  Button,
  RichText,
  TextInput,
  ScrollView,
  Image,
  Video,
  NativeComponent,
  DateTimePicker,
  VirtualList,
  definePage,
  useEffect,
  useState,
  useRef,
} from '@anseronui/ui';
import type { VirtualListHandle, NodeHandle, UIElement, LayoutEvent } from '@anseronui/ui';
const rows = Array.from({ length: 120 }, (_, i) => i);
function Contracts(): UIElement {
  const [count, update] = useState(0);
  const [ready, setReady] = useState(false);
  const [image, setImage] = useState(false);
  const [scroll, setScroll] = useState(false);
  const [deep, setDeep] = useState(false);
  const [changed, setChanged] = useState(false);
  const list = useRef<VirtualListHandle | null>(null);
  const pane = useRef<NodeHandle | null>(null);
  const active = count === 1;
  useEffect(() => {
    if (active) {
      void pane.current?.scrollTo(0, 50, false);
      void list.current?.scrollToIndex(90);
    }
  }, [active]);
  return (
    <View style={{ flexDirection: 'column', padding: 8, gap: 2, flexGrow: 1 }}>
      <Button
        title="Exercise"
        testID="exercise"
        disabled={active}
        onClick={() => {
          update((n) => n + 1);
        }}
      />
      <Text testID="result">
        {active && ready && image && scroll && deep && !changed
          ? 'verified'
          : 'pending ' + count + ' ' + ready + ' ' + image + ' ' + scroll + ' ' + deep}
      </Text>
      <View
        testID="box"
        style={{ width: active ? 120 : 80, height: 24 }}
        onLayout={(e: LayoutEvent) => setReady(e.width === 120)}
      >
        <Text testID="updated">{active ? 'updated' : 'initial'}</Text>
      </View>
      <RichText testID="spans" spans={[{ text: 'A' }, { text: active ? 'B' : 'C' }]} />
      <TextInput
        testID="controlled"
        value={active ? 'accepted' : ''}
        onChangeText={() => {}}
        style={{ height: 34 }}
      />
      <ScrollView
        testID="scroll"
        ref={pane}
        onScroll={(y: number) => setScroll(y > 0)}
        style={{ height: 44 }}
      >
        <View style={{ height: 240, width: 100, flexShrink: 0 }} />
      </ScrollView>
      <View style={{ flexDirection: 'row', height: 48 }}>
        <Image
          testID="asset"
          src="asset://showcase.png"
          style={{ width: 40, height: 40 }}
          onLoad={() => setImage(true)}
        />
        <Video
          testID="media"
          src="asset://showcase.mp4"
          muted
          playControl={active ? 'pause' : 'stop'}
          style={{ width: 60, height: 40 }}
        />
        <NativeComponent
          testID="switch"
          name="DemoSwitch"
          nativeProps={{ value: active }}
          style={{ width: 60, height: 40 }}
        />
      </View>
      <DateTimePicker
        testID="date"
        value={active ? '2026-01-02 10:30' : '2026-01-01 10:30'}
        disabled={active}
        onChange={() => setChanged(true)}
        style={{ height: 184, width: 280 }}
      />
      {active ? (
        <>
          <Text testID="first">first</Text>
          <Text testID="second">second</Text>
        </>
      ) : null}
      <VirtualList<number>
        testID="rows"
        ref={list}
        data={rows}
        keyExtractor={(n: number) => n}
        estimatedItemHeight={32}
        onScroll={(y: number) => setDeep(y > 2000)}
        renderItem={(n: number) => (
          <Text testID={'item-' + n} style={{ height: 32 }}>
            {'item ' + n}
          </Text>
        )}
      />
    </View>
  );
}
export const contractsPage = definePage('contracts', Contracts);
