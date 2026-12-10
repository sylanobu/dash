jest.mock('react-native-reanimated', () => {
  const React = require('react');
  const { View, Text, ScrollView } = require('react-native');
  const Animated = {
    View, Text, ScrollView,
    createAnimatedComponent: (c) => c,
  };
  const sv = (v) => ({ value: v });
  return {
    __esModule: true,
    default: Animated,
    useSharedValue: sv,
    useAnimatedStyle: () => ({}),
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => {},
    useFrameCallback: () => {},
    useDerivedValue: (fn) => ({ value: fn() }),
    withSpring: (v) => v,
    withTiming: (v) => v,
    withDelay: (d, v) => v,
    withSequence: (...a) => a[a.length - 1],
    withRepeat: (v) => v,
    cancelAnimation: () => {},
    interpolate: (v, input, output) => output[0],
    runOnJS: (fn) => fn,
    Easing: { bezier: () => (t) => t, out: (f) => f, quad: (t) => t, cubic: (t) => t, linear: (t) => t, inOut: (f) => f, ease: (t) => t },
    Extrapolation: { CLAMP: 'clamp', EXTEND: 'extend', IDENTITY: 'identity' },
    FadeIn: { duration: () => ({}) }, FadeOut: { duration: () => ({}) },
    Layout: {},
  };
});
jest.mock('react-native-gesture-handler', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    GestureHandlerRootView: (props) => React.createElement(View, props, props.children),
    ScrollView: (props) => React.createElement(View, props, props.children),
    FlatList: (props) => React.createElement(View, props, props.children),
    GestureDetector: (props) => React.createElement(View, props, props.children),
    Gesture: { Pan: () => ({ onUpdate: () => ({ onEnd: () => ({}) }) }) },
  };
});
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async () => 'test-token'),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock('expo-router', () => {
  const React = require('react');
  const { View } = require('react-native');
  const Stack = (props) => React.createElement(View, null, props.children);
  Stack.Screen = () => null;
  return {
    Stack,
    Tabs: Stack,
    useRouter: () => ({ replace: jest.fn(), navigate: jest.fn(), push: jest.fn(), back: jest.fn() }),
    useSegments: () => ['(tabs)'],
    useFocusEffect: (cb) => { React.useEffect(() => { const r = cb(); return typeof r === 'function' ? r : undefined; }, [cb]); },
    useLocalSearchParams: () => ({}),
    Link: (props) => React.createElement(View, null, props.children),
  };
});
jest.mock('@bacons/apple-targets', () => ({
  ExtensionStorage: class { set() {} static reloadWidget() {} },
}));
jest.mock('expo-updates', () => ({
  isEnabled: true,
  checkForUpdateAsync: jest.fn(async () => ({ isAvailable: false })),
  fetchUpdateAsync: jest.fn(async () => ({ isNew: false })),
  reloadAsync: jest.fn(async () => {}),
}));
jest.mock('react-native-view-shot', () => ({ captureRef: jest.fn(async () => '') }));
