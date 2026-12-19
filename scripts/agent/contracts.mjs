// Each contract has an observable transition checked by the platform adapters.
export const contracts = {
  View: { id: 'view.resize', example: '<View style={{width:40}} />', expected: 'layout width changes from 80 to 120' },
  Text: { id: 'text.update', example: '<Text>Hello</Text>', expected: 'updated' },
  RichText: { id: 'rich.spans', example: '<RichText spans={[{text:"hello"}]} />', expected: 'AB' },
  Button: {
    id: 'button.disabled',
    example: '<Button title="Go" onClick={submit} />',
    expected: 'clicked once, then disabled',
  },
  TextInput: {
    id: 'input.controlled',
    example: '<TextInput value={value} onChangeText={setValue} />',
    expected: 'accepted',
  },
  ScrollView: {
    id: 'scroll.offset',
    example: '<ScrollView><Text>Hi</Text></ScrollView>',
    expected: 'positive scroll offset',
  },
  Image: { id: 'image.load', example: '<Image src="asset://showcase.png" />', expected: 'loaded' },
  Video: { id: 'video.mount', example: '<Video src="asset://showcase.mp4" />', expected: 'mounted' },
  NativeComponent: {
    id: 'native.switch',
    example: '<NativeComponent name="DemoSwitch" nativeProps={{value:true}} />',
    expected: 'mounted',
  },
  Canvas: {
    id: 'canvas.frame',
    example: '<Canvas style={{width:100,height:60}} onDraw={paint} />',
    expected: 'two display frames delivered and the second picture accepted',
  },
  DateTimePicker: {
    id: 'date.controlled',
    example: '<DateTimePicker value={value} onChange={setValue} />',
    expected: 'mounted, no onChange after programmatic update',
  },
  VirtualList: {
    id: 'list.jump',
    example: '<VirtualList data={data} keyExtractor={key} renderItem={row} estimatedItemHeight={50} />',
    expected: 'offset above 2000 and row 90 mounted',
  },
  Fragment: { id: 'fragment.children', example: '<><Text>A</Text><Text>B</Text></>', expected: 'first and second both mounted' },
};
