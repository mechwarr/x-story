import { useCallback, useRef } from 'react';
import { Platform } from 'react-native';

// 關掉自己的 Modal 後再執行下一步（通常是 showAlert）。
// iOS：CustomAlert 是掛在根層的 Modal，另一個 RN Modal（例如解鎖列）還開著時疊不上去——
// 確認視窗看不到，而 CustomAlertHost 已把它當成「顯示中」，之後所有 Alert 都排在它後面，
// 畫面像卡死一樣點不動。所以要先收起自己的 Modal，等它真的關掉（onDismiss）才往下走。
// Android 的 Modal 是 Dialog、可以疊，直接執行即可。
//
// 用法：
//   const { closeThen, onDismiss } = useCloseModalThen(setVisible);
//   <Modal visible={visible} onDismiss={onDismiss} ...>
//     <Pressable onPress={() => closeThen(handlePurchase)} />
export default function useCloseModalThen(setVisible) {
  const pendingRef = useRef(null);

  const flush = useCallback(() => {
    const fn = pendingRef.current;
    pendingRef.current = null;
    fn?.();
  }, []);

  const closeThen = useCallback(
    (fn) => {
      setVisible(false);
      if (Platform.OS !== 'ios') {
        fn();
        return;
      }
      pendingRef.current = fn;
      // 保險：onDismiss 沒觸發（或 Modal 本來就沒開）時，淡出動畫結束後照樣執行；flush 只會執行一次
      setTimeout(flush, 500);
    },
    [setVisible, flush]
  );

  return { closeThen, onDismiss: flush };
}
