export const Text = 'Text';
export const View = 'View';
export const Pressable = 'Pressable';
export const TextInput = 'TextInput';
export const ScrollView = 'ScrollView';
export const KeyboardAvoidingView = 'KeyboardAvoidingView';
export const ActivityIndicator = 'ActivityIndicator';
export const Switch = 'Switch';
export const SafeAreaView = 'SafeAreaView';
export const SafeAreaProvider = 'SafeAreaProvider';
export const Platform = { OS: 'ios', isPad: false };
export const Linking = { openURL: async () => {}, canOpenURL: async () => false };
export const nativeModules: Record<string, unknown> = {};
export const requireOptionalNativeModule = (name: string) => nativeModules[name] ?? null;
export const dimensions = { width: 390, height: 844, scale: 1, fontScale: 1 };
export const screen = { ...dimensions };
export const Dimensions = { get: () => screen };
export const useWindowDimensions = () => dimensions;
export const StyleSheet = { create: (styles: unknown) => styles, hairlineWidth: 1 };
export const AppState = { addEventListener: () => ({ remove() {} }) };
export const isAvailableAsync = async () => false;
export const getItemAsync = async () => null;
export const setItemAsync = async () => { throw new Error('Use injected test storage'); };
export const deleteItemAsync = async () => {};
export const setStringAsync = async () => { throw new Error('Use injected test clipboard'); };

let nativeResponse: Response | undefined;
export const nativeFetchCalls: { input: string | URL | Request; init?: RequestInit }[] = [];
export function setNativeFetchResponse(response: Response) { nativeResponse = response; nativeFetchCalls.length = 0; }
export const fetch: typeof globalThis.fetch = async (input, init) => {
  nativeFetchCalls.push({ input, init });
  if (!nativeResponse) throw new Error('Configure the native transport response');
  return nativeResponse;
};
