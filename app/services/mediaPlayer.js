import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';

// 單一播放管理（全域）：同一時間只允許一個對象在播放——音樂 / 音效 / 影片擇一。
// 任何新的播放都會先停止「目前對象（currentPlayer）」，再接手成為新的目前對象；
// 離開劇情頁時呼叫 release() 立即停止並釋放，避免背景殘留播放與記憶體洩漏。
//
// 設計重點：
//  - 對外（元件的點擊 / 載入事件）一律是同步呼叫，不用 async/await，呼叫後立即返回。
//  - currentPlayer 是唯一的「目前對象狀態」，只持有一個 { stop } 物件。
//  - Expo SDK 55 起 expo-av 已移除：音效改用 expo-audio，影片改用 expo-video。
//    expo-audio 的 createAudioPlayer 不會隨元件自動釋放，播畢或被取代時要自己 remove()。

// 目前對象：{ stop: () => void }。null = 沒有任何東西在播。
let current = null;

// 停止並清掉「目前對象」。音效會 pause+remove 釋放記憶體；影片會 pause。
function stopCurrent() {
  const c = current;
  current = null;
  if (c && typeof c.stop === 'function') {
    try {
      c.stop();
    } catch (e) {
      // 停止失敗不應影響後續播放
    }
  }
}

// 播放音效：先停掉前一個對象，再建立並播放。元件端維持同步呼叫。
function playSound(url) {
  stopCurrent();

  let player;
  try {
    setAudioModeAsync({ playsInSilentMode: true }).catch(() => {});
    player = createAudioPlayer({ uri: url });
  } catch (e) {
    console.warn('[mediaPlayer] playSound 失敗:', e?.message || e);
    return;
  }

  let subscription = null;
  let released = false;
  // 釋放這顆音效：移除監聽、停止並 remove()。重複呼叫無害。
  const releasePlayer = () => {
    if (released) return;
    released = true;
    try {
      subscription?.remove();
    } catch (e) {}
    try {
      player.pause();
    } catch (e) {}
    try {
      player.remove();
    } catch (e) {}
  };

  const entry = { stop: releasePlayer };
  current = entry;

  // 播畢自動釋放，並清掉目前對象狀態。remove() 延到下一輪，避免在原生事件回呼中途釋放自己。
  subscription = player.addListener('playbackStatusUpdate', (st) => {
    if (st && st.didJustFinish) {
      if (current === entry) current = null;
      setTimeout(releasePlayer, 0);
    }
  });

  try {
    player.play();
  } catch (e) {
    if (current === entry) current = null;
    releasePlayer();
    console.warn('[mediaPlayer] playSound 失敗:', e?.message || e);
  }
}

// 播放影片：傳入元件以 expo-video useVideoPlayer 建立的 player。先停掉前一個對象再播；stop = 暫停。
// player 隨元件卸載自動釋放；之後若仍被當成目前對象停止，pause() 的例外會被 stopCurrent 吞掉。
function playVideo(player) {
  if (!player) return;
  stopCurrent();
  const entry = {
    stop: () => {
      player.pause();
    },
  };
  current = entry;
  try {
    player.play();
  } catch (e) {
    if (current === entry) current = null;
  }
}

// 釋放：停止目前對象並清空狀態（離開劇情頁 / 進背景時呼叫）。
function release() {
  stopCurrent();
}

export default { playSound, playVideo, release };
