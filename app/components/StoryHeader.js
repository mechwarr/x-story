import React from 'react';
import { View, StyleSheet, Pressable } from 'react-native';
import AppText from './AppText';

import colors from '../config/colors';
import { toColor, toFontWeight } from '../config/normalizeStyle';
import { translate } from '../i18n/i18n';

// onPressTitle：有傳（閱讀頁）時，左上角書名前加「‹」並可點擊——iOS 沒有實體返回鍵，
// 點了由呼叫端跳離開確認。章節頁不傳，維持純文字。
function StoryHeader({ storyName, author, config, isAutoPlay, onToggleAutoPlay, onPressTitle }) {
  const {
    author_color,
    author_size,
    author_weight,
    stroy_name_color,
    stroy_name_size,
    stroy_name_weight,
  } = config ?? {};

  const titleText = author_size ? (
    <AppText
      numberOfLines={2}
      style={[
        styles.text,
        onPressTitle && styles.titleShrink,
        {
          fontSize: stroy_name_size ?? 20,
          color: toColor(stroy_name_color),
          fontWeight: toFontWeight(stroy_name_weight),
        },
      ]}
    >
      {storyName}
    </AppText>
  ) : null;

  return (
    <View style={styles.container}>
      {/* 書名（config 未載入前不顯示）。
          字級完全採用 CMS 的 stroy_name_size，不自動縮小（否則長書名的語系會比其他語系小）；
          最多兩行，超出以省略號截斷。
          閱讀頁：「‹ 書名」整塊可點（離開確認）；「‹」不等 config，載入中也能離開。 */}
      {onPressTitle ? (
        <Pressable
          onPress={onPressTitle}
          hitSlop={{ top: 10, bottom: 10, left: 15, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel={translate('leaveReadingTitle')}
          style={({ pressed }) => [styles.titleGroup, styles.titleButton, pressed && styles.pressed]}
        >
          <AppText
            style={[
              styles.backChevron,
              { color: stroy_name_color ? toColor(stroy_name_color) : '#fff' },
            ]}
          >
            ‹
          </AppText>
          {titleText}
        </Pressable>
      ) : (
        <View style={styles.titleGroup}>{titleText}</View>
      )}

      {/* 自動播放開關：綠底圓角鈕，置中於書名與作者之間，僅劇情內（有傳 onToggleAutoPlay）時顯示 */}
      {onToggleAutoPlay ? (
        <View style={styles.centerGroup} pointerEvents="box-none">
          {/* 關閉時為灰底（預設）；自動播放啟動中 → 底色轉綠，暗示「自動中」；文字顏色不變 */}
          <Pressable
            onPress={onToggleAutoPlay}
            hitSlop={8}
            style={[styles.autoBtn, isAutoPlay && styles.autoBtnActive]}
          >
            <AppText style={styles.autoBtnText}>Auto</AppText>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.rightGroup}>
        {author_size ? (
          <AppText
            style={[
              styles.text,
              {
                fontSize: author_size ?? 20,
                color: toColor(author_color),
                fontWeight: toFontWeight(author_weight),
              },
            ]}
          >
            {author}
          </AppText>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    minHeight: 30,
    paddingHorizontal: 15,
    marginBottom: 20,
    marginTop: 10,
    paddingBottom: 2,
    backgroundColor: colors.transparent,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  titleGroup: {
    flexShrink: 1,
    // 侷限在左側（避免長書名折兩行時往右壓到置中的 Auto 鈕）。
    maxWidth: '40%',
  },
  titleButton: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  titleShrink: {
    flexShrink: 1,
  },
  backChevron: {
    fontSize: 30,
    lineHeight: 32,
    fontWeight: 'bold',
    marginRight: 6,
  },
  pressed: {
    opacity: 0.5,
  },
  rightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  centerGroup: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoBtn: {
    height: 30,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: colors.autoPlayGray,
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoBtnActive: {
    backgroundColor: 'rgba(19, 158, 155, 0.7)',
  },
  autoBtnText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: 'bold',
  },
  text: {
    fontWeight: 'bold',
    fontSize: 20,
  },
});

export default StoryHeader;
