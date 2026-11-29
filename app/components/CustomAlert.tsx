// 全域自訂 Alert：以自繪 Modal 取代原生 Alert.alert，雙平台外觀一致。
// 用法與 Alert.alert 相同：showAlert(title, message?, buttons?, options?)
// 需在 App 根部掛一次 <CustomAlertHost />（見 _layout.tsx）。
import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  Pressable,
  StyleSheet,
  Platform,
  Alert as RNAlert,
  type TextStyle,
} from 'react-native';
import colors from '../config/colors';
import useResponsive from '../hook/useResponsive';

export type AlertButtonStyle = 'default' | 'cancel' | 'destructive';

export type AlertButton = {
  text?: string;
  onPress?: () => void;
  style?: AlertButtonStyle;
  // 選用：覆寫此按鈕文字的字級／字重／顏色（供「防呆視窗」參數表套用樣式）。
  textStyle?: TextStyle;
};

export type AlertOptions = {
  cancelable?: boolean;
  onDismiss?: () => void;
};

// 選用：覆寫標題／內文字樣式（供各「防呆視窗」參數表依語系套用字級／字重／顏色）。
// 不傳則維持預設外觀，現有呼叫端完全不受影響。
export type AlertTextStyles = {
  titleStyle?: TextStyle;
  messageStyle?: TextStyle;
};

type AlertConfig = {
  title?: string;
  message?: string;
  buttons: AlertButton[];
  options?: AlertOptions;
  textStyles?: AlertTextStyles;
};

// host 掛載後填入；未掛載前以原生 Alert 兜底，避免提示遺失。
let enqueue: ((config: AlertConfig) => void) | null = null;

// ── iOS：自訂 Alert 疊不上其他 RN Modal ─────────────────────────────
// CustomAlertHost 是掛在根層的 Modal。iOS 上另一個 RN Modal（解鎖列、刪除帳號、忘記密碼、
// 載入中遮罩、全螢幕影片…）開著時，它 present 不上去：畫面看不到，但 host 已把它當成「顯示中」，
// 之後所有 Alert 都排在它後面，整個畫面像卡死（只能重開 App）。Android 的 Modal 是 Dialog、可以疊。
// 兩層防護：
//  1. useAlertsOverModal(visible)：自己的 Modal 開著時登記一下，這段期間 iOS 的 showAlert 直接用
//     原生 Alert（從最上層的畫面 present，疊得上去），立即顯示。
//  2. 保險：iOS 上自訂 Alert 送出後 ALERT_SHOW_TIMEOUT_MS 內沒收到 onShow（沒顯示成功），
//     改用原生 Alert 補顯示、並讓佇列繼續——涵蓋沒登記的 Modal 與「遮罩剛收、Alert 就跳」的時間差。
// 原生 Alert 沒有防呆視窗參數表的字樣，只用在上述情況。
let visibleModalCount = 0;
const ALERT_SHOW_TIMEOUT_MS = 1200;

/** 自己的 RN Modal 可見期間呼叫：讓這段期間的 showAlert 在 iOS 上改用原生 Alert（見上方說明）。 */
export function useAlertsOverModal(visible: boolean): void {
  useEffect(() => {
    if (!visible) return undefined;
    visibleModalCount += 1;
    return () => {
      visibleModalCount -= 1;
    };
  }, [visible]);
}

/** 以原生 Alert 顯示；任一按鈕（或 Android 點外部關閉）結束後呼叫 onClosed。 */
function presentNativeAlert(config: AlertConfig, onClosed?: () => void): void {
  RNAlert.alert(
    config.title ?? '',
    config.message,
    config.buttons.map((btn) => ({
      text: btn.text ?? 'OK',
      style: btn.style,
      onPress: () => {
        btn.onPress?.();
        onClosed?.();
      },
    })),
    {
      cancelable: config.options?.cancelable !== false,
      // Android 點外部關閉：與自訂 Alert 的 handleBackdrop 相同，視同按取消
      onDismiss: () => {
        config.buttons.find((b) => b.style === 'cancel')?.onPress?.();
        config.options?.onDismiss?.();
        onClosed?.();
      },
    }
  );
}

/**
 * 與 React Native Alert.alert 相同簽名的替代品，改用自訂 Modal 呈現。
 */
export function showAlert(
  title?: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions,
  textStyles?: AlertTextStyles
): void {
  const config: AlertConfig = {
    title,
    message,
    buttons: buttons && buttons.length > 0 ? buttons : [{ text: 'OK' }],
    options,
    textStyles,
  };
  if (Platform.OS === 'ios' && visibleModalCount > 0) {
    // 有 Modal 開著：自訂 Alert 疊不上去，直接用原生 Alert（見 useAlertsOverModal）
    presentNativeAlert(config);
    return;
  }
  if (enqueue) {
    enqueue(config);
  } else {
    // host 尚未掛載（極早期）：退回原生 Alert，確保訊息不會消失。
    RNAlert.alert(title ?? '', message, buttons as any, options as any);
  }
}

export function CustomAlertHost(): React.ReactElement | null {
  const [current, setCurrent] = useState<AlertConfig | null>(null);
  const queueRef = useRef<AlertConfig[]>([]);
  // 目前這則自訂 Alert 是否已真的顯示（Modal onShow）；保險機制據此判斷要不要改用原生 Alert
  const shownRef = useRef(false);
  // 改用原生 Alert 顯示中：新的 Alert 先排隊，等它關掉再接著顯示
  const nativeActiveRef = useRef(false);
  const { ms } = useResponsive();

  useEffect(() => {
    // 用 functional update 取最新狀態，避免閉包讀到舊的 current。
    enqueue = (config: AlertConfig) => {
      setCurrent((cur) => {
        if (cur || nativeActiveRef.current) {
          queueRef.current.push(config);
          return cur;
        }
        return config;
      });
    };
    return () => {
      enqueue = null;
    };
  }, []);

  const showNext = () => {
    const next = queueRef.current.shift() ?? null;
    setCurrent(next);
  };

  // 保險（iOS）：送出後一段時間仍沒 onShow → 多半被其他 Modal 擋住，改用原生 Alert 顯示同一則
  useEffect(() => {
    if (!current || Platform.OS !== 'ios') return undefined;
    shownRef.current = false;
    const config = current;
    const timer = setTimeout(() => {
      if (shownRef.current) return;
      console.warn('[CustomAlert] 自訂 Alert 未能顯示（多半被其他 Modal 擋住），改用原生 Alert：', config.title);
      nativeActiveRef.current = true;
      setCurrent(null);
      presentNativeAlert(config, () => {
        nativeActiveRef.current = false;
        setTimeout(showNext, 180);
      });
    }, ALERT_SHOW_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [current]);

  const handleButton = (btn: AlertButton) => {
    setCurrent(null);
    btn.onPress?.();
    // 給淡出動畫一點時間，再顯示佇列中的下一則。
    setTimeout(showNext, 180);
  };

  const handleBackdrop = () => {
    if (!current) return;
    // 預設可關閉（與 iOS 預設一致）；cancelable: false 則不可點外部關閉。
    if (current.options?.cancelable === false) return;
    const cancelBtn = current.buttons.find((b) => b.style === 'cancel');
    setCurrent(null);
    cancelBtn?.onPress?.();
    current.options?.onDismiss?.();
    setTimeout(showNext, 180);
  };

  if (!current) return null;

  const buttons = current.buttons;
  // 1~2 顆橫排（如原生 iOS）；3 顆以上直排，避免擠壓。
  const stacked = buttons.length > 2;

  const renderButton = (btn: AlertButton, index: number) => {
    const isDestructive = btn.style === 'destructive';
    return (
      <Pressable
        key={index}
        style={({ pressed }) => [
          styles.button,
          stacked && styles.buttonStacked,
          pressed && styles.buttonPressed,
        ]}
        onPress={() => handleButton(btn)}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.buttonText,
            { fontSize: ms(16) },
            isDestructive ? styles.buttonDestructiveText : styles.buttonPrimaryText,
            // 防呆視窗參數表的按鈕字樣（若有）最後套用以覆寫預設。
            btn.textStyle,
          ]}
        >
          {btn.text ?? 'OK'}
        </Text>
      </Pressable>
    );
  };

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={handleBackdrop}
      onShow={() => {
        shownRef.current = true;
      }}
    >
      <Pressable style={styles.overlay} onPress={handleBackdrop}>
        <Pressable style={[styles.card, { maxWidth: ms(340) }]} onPress={(e) => e.stopPropagation()}>
          {!!current.title && (
            <Text style={[styles.title, { fontSize: ms(18) }, current.textStyles?.titleStyle]}>
              {current.title}
            </Text>
          )}
          {!!current.message && (
            <Text
              style={[
                styles.message,
                { fontSize: ms(15), lineHeight: ms(22) },
                current.textStyles?.messageStyle,
              ]}
            >
              {current.message}
            </Text>
          )}
          <View style={[styles.buttonRow, stacked && styles.buttonColumn]}>
            {buttons.map(renderButton)}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 30,
  },
  card: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#fff',
    borderRadius: 14,
    paddingTop: 22,
    paddingBottom: 16,
    paddingHorizontal: 20,
  },
  title: {
    fontSize: 18,
    fontWeight: Platform.OS === 'ios' ? '600' : 'bold',
    color: '#222',
    textAlign: 'left',
    marginBottom: 8,
  },
  message: {
    fontSize: 15,
    lineHeight: 22,
    color: '#444',
    textAlign: 'left',
    marginBottom: 20,
  },
  // 純文字按鈕靠右橫排（Android Material AlertDialog 慣例）；3 顆以上改直排並靠右。
  buttonRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 8,
  },
  buttonColumn: {
    flexDirection: 'column',
    alignItems: 'flex-end',
  },
  button: {
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonStacked: {
    marginBottom: 4,
  },
  buttonPressed: {
    opacity: 0.6,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '600',
  },
  // 主要動作：原生 Android colorAccent 綠色純文字
  buttonPrimaryText: {
    color: '#009688',
  },
  // 刪除類動作維持紅色警示語意
  buttonDestructiveText: {
    color: colors.danger,
  },
});

export default CustomAlertHost;
