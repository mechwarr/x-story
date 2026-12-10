import React, { useRef, useState, useCallback, useEffect } from 'react';
import { View, StyleSheet, Pressable, Modal, Dimensions } from 'react-native';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEventListener } from 'expo';
import Slider from '@react-native-community/slider';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import colors from '../../config/colors';
import apiclient  from '../../config/apiClient';
import mediaPlayer from '../../services/mediaPlayer';
import useResponsive from '../../hook/useResponsive';
import { useAlertsOverModal } from '../CustomAlert';

const screenWidth = Dimensions.get('window').width;
// 取得原片實際比例前的預設值（16:9），避免 aspectRatio 為 0 造成高度塌陷。
const DEFAULT_ASPECT_RATIO = 16 / 9;
// 對話影片縮圖基準寬（手機），平板以 ms() 統一放大；維持在聊天欄內的小尺寸。
const VIDEO_BASE_WIDTH = 256;
// 進度條更新頻率（秒）。expo-video 預設不送 timeUpdate，要設定間隔才會送。
const TIME_UPDATE_INTERVAL = 0.25;

// 從 expo-video 的影片軌取得寬高比；取不到回傳 null。
function aspectRatioOf(track) {
  const w = track?.size?.width;
  const h = track?.size?.height;
  return w && h ? w / h : null;
}

// 對話影片（LINE 式流程）：
//  1) 聊天欄內顯示「小縮圖（首幀）+ 白色三角播放鈕」，不播放。
//  2) 點縮圖 → 放大成全螢幕黑底(colors.dark)容器、影片以完整螢幕寬置中，自動開始播放；
//     底部有可拖曳的進度條（讀 currentTime/duration，單位秒，拖曳可 seek）。
//  3) 點全螢幕影片任一處 → 縮回小縮圖（暫停）。播畢亦自動縮回。
// 全螢幕影片走單一播放管理 mediaPlayer（同時只播一個對象）。
function ChatVideoArea({ videoMsg }) {
  const { ms } = useResponsive();
  const videoUrl = apiclient.currentBaseUrl() + 'images/update/' + videoMsg;
  const thumbWidth = ms(VIDEO_BASE_WIDTH);

  // 縮圖用的 player：只載入顯示首幀，不播放。
  const thumbPlayer = useVideoPlayer(videoUrl);
  const [aspectRatio, setAspectRatio] = useState(DEFAULT_ASPECT_RATIO);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // 全螢幕影片期間跳出的全域 Alert（如登入過期），iOS 上改用原生 Alert（見 CustomAlert useAlertsOverModal）
  useAlertsOverModal(isFullscreen);

  // 取得原片實際比例，讓縮圖高度貼合影片、降低上下黑邊。
  useEventListener(thumbPlayer, 'sourceLoad', ({ availableVideoTracks }) => {
    const ratio = aspectRatioOf(availableVideoTracks?.[0]);
    if (ratio) setAspectRatio(ratio);
  });
  useEventListener(thumbPlayer, 'videoTrackChange', ({ videoTrack }) => {
    const ratio = aspectRatioOf(videoTrack);
    if (ratio) setAspectRatio(ratio);
  });

  const openFullscreen = useCallback(() => {
    setIsFullscreen(true);    // 全螢幕 player 每次開啟重新建立 → 從頭播放
  }, []);

  const closeFullscreen = useCallback(() => {
    mediaPlayer.release();    // 停止並釋放目前播放對象（暫停全螢幕影片）
    setIsFullscreen(false);   // 卸載全螢幕 player，由 expo-video 自動釋放
  }, []);

  return (
    <>
      {/* 縮圖：小尺寸、近黑底、首幀 + 白色三角鈕；點擊放大到全螢幕 */}
      <Pressable onPress={openFullscreen}>
        <View style={[styles.thumb, { width: thumbWidth }]}>
          <VideoView
            player={thumbPlayer}
            style={[styles.thumbVideo, { width: thumbWidth, aspectRatio }]}
            contentFit="contain"
            nativeControls={false}
            // 聊天列表會捲動且縮圖有圓角，Android 用 TextureView 才能正確裁切
            surfaceType="textureView"
            pointerEvents="none"
          />
          <View style={styles.playOverlay} pointerEvents="none">
            {/* 白色播放鈕加黑色陰影/描邊：避免遇到同為白色背景的影片首幀時被吃色而看不見。 */}
            <MaterialCommunityIcons
              name="play"
              size={ms(48)}
              color={colors.white}
              style={styles.playIcon}
            />
          </View>
        </View>
      </Pressable>

      {/* 全螢幕黑底播放器 */}
      <Modal
        visible={isFullscreen}
        animationType="fade"
        onRequestClose={closeFullscreen}
        supportedOrientations={['portrait', 'landscape']}
      >
        {isFullscreen && <FullscreenVideo videoUrl={videoUrl} onClose={closeFullscreen} />}
      </Modal>
    </>
  );
}

// 全螢幕播放器：只在 Modal 開啟時掛載，player 隨之建立與釋放。
function FullscreenVideo({ videoUrl, onClose }) {
  const player = useVideoPlayer(videoUrl, (p) => {
    p.timeUpdateEventInterval = TIME_UPDATE_INTERVAL;
  });
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  // 拖曳中：暫停以 timeUpdate 回寫進度，避免拇指與播放位置互相拉扯跳動。
  const seekingRef = useRef(false);
  const startedRef = useRef(false);

  // 載入完成 → 自動播放（交由單一播放管理，先停其他對象）。
  const handleReady = useCallback(() => {
    if (player.duration > 0) setDuration(player.duration);
    if (startedRef.current) return;
    startedRef.current = true;
    mediaPlayer.playVideo(player);
  }, [player]);

  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'readyToPlay') handleReady();
  });
  // 掛上監聽前就已載入完成的保險。
  useEffect(() => {
    if (player.status === 'readyToPlay') handleReady();
  }, [player, handleReady]);
  useEventListener(player, 'sourceLoad', ({ duration: d }) => {
    if (d > 0) setDuration(d);
  });
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    if (!seekingRef.current) setPosition(currentTime);
  });
  // 播畢自動縮回小縮圖
  useEventListener(player, 'playToEnd', () => {
    onClose();
  });

  const onSlidingStart = useCallback(() => {
    seekingRef.current = true;
  }, []);
  const onValueChange = useCallback((v) => {
    setPosition(v); // 拖曳中即時更新拇指位置
  }, []);
  const onSlidingComplete = useCallback((v) => {
    try {
      player.currentTime = v;
    } catch (e) {}
    seekingRef.current = false;
  }, [player]);

  return (
    <View style={styles.fsContainer}>
      {/* 點影片任一處 → 縮回小縮圖（進度條為兄弟層，不受影響） */}
      <Pressable style={styles.fsPress} onPress={onClose}>
        <VideoView
          player={player}
          style={styles.fsVideo}
          contentFit="contain"
          nativeControls={false}
          pointerEvents="none"
        />
      </Pressable>

      {/* 底部可拖曳進度條（貼齊全螢幕黑底容器底部） */}
      <View style={styles.fsProgress} pointerEvents="box-none">
        <Slider
          style={styles.slider}
          minimumValue={0}
          maximumValue={duration > 0 ? duration : 1}
          value={position}
          onSlidingStart={onSlidingStart}
          onValueChange={onValueChange}
          onSlidingComplete={onSlidingComplete}
          minimumTrackTintColor={colors.white}
          maximumTrackTintColor="rgba(255,255,255,0.35)"
          thumbTintColor={colors.white}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  thumb: {
    alignSelf: 'flex-start',
    borderRadius: 15,
    overflow: 'hidden',
    backgroundColor: colors.dark,
  },
  thumbVideo: {
    borderRadius: 15,
  },
  playOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playIcon: {
    // 黑色陰影當描邊：白底影片上也能清楚看見白色播放鈕。
    textShadowColor: 'rgba(0,0,0,0.9)',
    textShadowOffset: { width: 0, height: 0 },
    textShadowRadius: 4,
  },
  fsContainer: {
    flex: 1,
    backgroundColor: colors.dark, // 全螢幕近黑底
    justifyContent: 'center',
  },
  fsPress: {
    flex: 1,
    width: '100%',
    justifyContent: 'center',
  },
  fsVideo: {
    width: screenWidth, // 完整螢幕寬，contain 置中（保留比例，上下留黑邊）
    height: '100%',
  },
  fsProgress: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 30, // 避開底部安全區
    paddingHorizontal: 12,
  },
  slider: {
    width: '100%',
    height: 28,
  },
});

export default React.memo(ChatVideoArea);
