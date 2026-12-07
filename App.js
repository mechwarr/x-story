// 根元件。
// 原本由 expo-router 的外殼提供 SafeAreaProvider、依系統深淺色切換的狀態列，以及最外層的
// NavigationContainer；移除 expo-router 後改由這裡自己提供，App 內各 navigator 維持不變。
import React from 'react';
import { StatusBar, useColorScheme } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import RootLayout from './app/_layout';

// 與 expo-router 預設行為相同：淺色模式用深色字、深色模式用淺色字。
// 個別畫面（Screen、ImageBackScreen）仍可用自己的 <StatusBar> 覆寫。
function AutoStatusBar() {
  const scheme = useColorScheme();
  return <StatusBar barStyle={scheme === 'light' ? 'dark-content' : 'light-content'} />;
}

export default function App() {
  return (
    <NavigationContainer>
      <SafeAreaProvider>
        <AutoStatusBar />
        <RootLayout />
      </SafeAreaProvider>
    </NavigationContainer>
  );
}
