/**
 * 這是 React Native/Expo 專案的 Babel 設定檔。
 * 它必須放在專案的根目錄中 (與 package.json 同一層)。
 */
module.exports = {
  // 這是 Expo 專案的標準預設集 (Preset)
  // Reanimated 4 需要的 react-native-worklets/plugin 由 babel-preset-expo 自動加入
  // （偵測到已安裝 react-native-worklets 就會加），這裡不可再手動加，否則會重複轉譯。
  presets: ['babel-preset-expo'],

  plugins: [
    // 其他任何您可能需要的 Babel 插件放在這裡...

    // 在 Production 環境移除 console.log（提升效能並避免洩漏資訊）
    // 暫時註釋掉，如果需要在 production 環境移除 console，請先安裝插件：
    // npm install --save-dev babel-plugin-transform-remove-console
    // process.env.NODE_ENV === 'production' && [
    //   'transform-remove-console',
    //   {
    //     exclude: ['error', 'warn'], // 保留 console.error 和 console.warn
    //   },
    // ],
  ].filter(Boolean), // 過濾掉 false 值（開發環境時）
};
