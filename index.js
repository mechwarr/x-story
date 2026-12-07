// App 入口。
// Expo SDK 56 起 expo-router 不再建立在 React Navigation 之上，而這個 App 的導覽全部直接使用
// @react-navigation/*（沒有用到檔案式路由），所以改由 registerRootComponent 直接註冊根元件，
// 不再經過 expo-router/entry。註冊名稱固定為 "main"，與原生端 AppDelegate／MainActivity 一致。
import { registerRootComponent } from 'expo';

import App from './App';

registerRootComponent(App);
