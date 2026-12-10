import React, { useMemo, useRef, useEffect, useCallback } from 'react';
import { View, StyleSheet, Dimensions } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEventListener } from 'expo';
import colors from '../../config/colors';
import apiclient  from '../../config/apiClient';
import mediaPlayer from '../../services/mediaPlayer';

const screenWidth = Dimensions.get('window').width;

function NarratorVideo({ videoMsg, videoDirection, autoPlay = true }) {
  const videoUrl = apiclient.currentBaseUrl() + 'images/update/' + videoMsg;
  // 不在建立時自動播放：一律經由單一播放管理（mediaPlayer）。
  const player = useVideoPlayer(videoUrl);

  const videoStyle = useMemo(
    () =>
      videoDirection === '橫'
        ? { width: screenWidth, height: screenWidth * (9 / 16) }
        : { width: screenWidth, height: screenWidth * (16 / 9) },
    [videoDirection]
  );

  // 旁白影片：逐段推進新增時於載入完成（第一次 readyToPlay）自動播放，且一律經由單一播放管理，
  // 同時只允許一個對象在播，避免多個影片/音效同時出聲。
  // 「繼續閱讀還原」的歷史段落（autoPlay=false）不主動播，僅載入顯示首幀。
  const loadedRef = useRef(false);
  const handleLoaded = useCallback(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    if (autoPlay) mediaPlayer.playVideo(player);
  }, [autoPlay, player]);

  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'readyToPlay') handleLoaded();
  });
  // 掛上監聽前就已載入完成的保險。
  useEffect(() => {
    if (player.status === 'readyToPlay') handleLoaded();
  }, [player, handleLoaded]);

  return (
    <View style={styles.container}>
      <VideoView
        player={player}
        style={videoStyle}
        contentFit="contain"
        nativeControls={false}
        // 劇情列表會捲動，Android 用 TextureView 才能正確裁切、不蓋到其他畫面
        surfaceType="textureView"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.dark,
  },
});

export default React.memo(NarratorVideo);
