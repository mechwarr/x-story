import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  StyleSheet,
  FlatList,
  Pressable,
  ImageBackground,
  Platform,
  SafeAreaView,
  Modal,
  View,
  Text,
  Image,
  AppState,
} from 'react-native';
import { showAlert, useAlertsOverModal } from "../components/CustomAlert";
import axios from 'axios';
import colors from '../config/colors';
import routes from '../navigations/routes';
import navigateHome from '../navigations/navigateHome';
import Narrator from '../components/narrator/Narrator';
import StoryHeader from '../components/StoryHeader';
import ScreeningSwitcher from '../components/ScreeningSwitcher';
import Chat from '../components/chat/Chat';
import storage from '../storage/storage';
import { recordCoinOrderBook } from '../storage/coinOrderBooks';
import Storage, { DEFAULT_AUTO_PLAY_SECONDS } from '../auth/Storage';
import { useRoute, useNavigation, useIsFocused } from '@react-navigation/native';
import _ from 'lodash';
import apiclient, { bookDataBaseUrl } from '../config/apiClient';
import { useGuardedNavigate } from '../../hooks/useGuardedNavigate';
import { purchaseStoryWithCoins, recordBookRead, getEffectiveRoleLevel } from '../config/userApiClient';
import { canSwitchScreening, canPreviewAll } from '../config/roles';
import { getOrCreateIdempotencyKey, clearIdempotencyKey } from '../config/idempotencyKeyCache';
import { useCoins } from '../store/coinContext';
import { translate, matchesBookLang, getCurrentLang, pickConfigByLang, coinCountLabel } from '../i18n/i18n';
import {
  syncPurchasedStoryIds,
  resolveBookOwnership,
  canAccessChapter,
  isRefundedOwnedBook,
} from '../services/bookAccessService';
import mediaPlayer from '../services/mediaPlayer';
import useResponsive from '../hook/useResponsive';
import useCloseModalThen from '../hook/useCloseModalThen';
import { sortChaptersByOrder, sortScreeningsByOrder } from '../utils/chapterOrder';
import { resolveStartReadingParams } from '../services/startReadingService';
import {
  FREE_SPOT_STORE,
  isRowFreeAt,
  resolveFreeRangeLanding,
} from '../services/freeRangeLanding';

const domain = apiclient.currentBaseUrl() + 'images/update/';
const initStoryIdx = null;
// 穩定的空陣列預設：供 router.params 未帶 nochapter 時當預設值。
// 若在此直接寫 `nochapter = []`，未帶參數時每次 render 都會產生新陣列，
// 連帶讓依賴它的 finishToHome（useCallback）每次 render 都變新身分，
// 進而使抓內容的 effect（依賴含 finishToHome）反覆重跑、setStory([]) 清空又重建，
// 造成「一進入最頂部對話不斷閃爍」。用模組級常數即可保持引用穩定。
const EMPTY_NOCHAPTER = [];

// 進場查詢試閱設定現況的逾時：場次載入要等它，不能讓一支卡住的請求把畫面一直擋在空白。
const TRIAL_FETCH_TIMEOUT_MS = 10000;

// 某章（chapter 表列）的第 screen 場（0 起算）在現況試閱設定下是否免費可讀。
// 與繼續觀看守門 Book.isSavedSpotStillFree 同一規則：開放試閱、有設試閱長度、且落在範圍內。
const isScreenInFreeTrial = (chapterRow, screen) => {
  if (chapterRow?.free_open !== '開放') return false;
  const rangeEnd = Number(chapterRow?.read_range_end);
  return Number.isFinite(rangeEnd) && rangeEnd > 0 && screen < rangeEnd;
};

// 選項跳轉目標（choiceNext）各段皆為資料表的「順序欄位 order」（字串），需以 order 比對；
// 相容前導零別名（'32'==='032'、'001'==='1'），與 CMS orderAliasKeys 行為一致。
const ordersEqual = (a, b) => {
  const x = String(a ?? '').trim();
  const y = String(b ?? '').trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (/^\d+$/.test(x) && /^\d+$/.test(y)) return +x === +y;
  return false;
};

// 整本劇情結束哨符：內容段的 order === '999999'（長度 6 的六個 9），或 order 空白，
// 即代表整個故事到此結束，須導回首頁（HomeScreen），且一律回首頁、不回章節選單。
// 此判斷刻意與 contentPresent 無關（無論是否為「結尾」皆適用）——「結尾」只是該場次的
// 最後一段，換場次與否由 contentPresent 決定，是否整本結束則單看此哨符。
// 註：呼叫端需先確認 item 存在（undefined 會被 String(undefined??'') 視為空白而誤判結束）。
const STORY_END_ORDER = '999999';
const isStoryEnd = (item) => {
  const o = String(item?.order ?? '').trim();
  return o === '' || o === STORY_END_ORDER;
};

// 對話 order 的比對鍵：純數字去掉前導零（'015' 與 '15' 同一鍵），與 ordersEqual 同一套別名規則。
// 造訪路徑（path）裡可能混有選項跳轉帶來的 order（choiceNext 的寫法不一定補零），還原時要對得上內容。
const orderKey = (order) => {
  const o = String(order ?? '').trim();
  return /^\d+$/.test(o) ? String(Number(o)) : o;
};

// 內容段的 order 必為「純數字序號」或「空白」（空白＝結束哨符，交由 isStoryEnd 處理）。
// 出現非空白又非純數字者（如殘留的 '001:001:015' 冒號格式、或任何雜訊）即視為無法解析，
// 呼叫端須跳出錯誤提示並返回首頁。
const isParseableOrder = (order) => {
  const o = String(order ?? '').trim();
  return o === '' || /^\d+$/.test(o);
};

// 試閱閘門：未持有且非預覽者（gated）可讀的場次。載入時（fetchData）與閱讀中被收回時共用同一套規則：
//   free_open === '開放'      → 截到 read_range_end（試閱場次範圍尾）
//   free_open 明確為「不開放」→ 整段都是非試閱內容 → 0 場次，全部鎖住
//     （分章節書僅在伺服器確認未持有時套用，與解鎖列的條件一致，見 notOwnedConfirmed；
//       free_open 尚未解析出來時視為未知、不誤鎖；免費書無從購買，鎖了會變死路 → 不鎖）
const limitToReadableScreenings = (
  list,
  { gated, freeOpen, readRangeEnd, isChapterBook, notOwnedConfirmed, priceCoins }
) => {
  if (!gated) return list;
  if (freeOpen === '開放' && readRangeEnd) return list.slice(0, +readRangeEnd);
  const previewClosed = !!freeOpen && freeOpen !== '開放';
  if (previewClosed && (!isChapterBook || notOwnedConfirmed) && Number(priceCoins) > 0) return [];
  return list;
};

function StoryScreen({ route }) {
  const navigation = useGuardedNavigate();
  // 自動續章用：useGuardedNavigate 只提供 navigate，章節接續需要 replace（原地重掛
  // StoryScreen、不堆疊返回鍵），因此另取原生 navigation 物件。
  const rawNavigation = useNavigation();
  // 側邊選單切到別頁時本畫面不會卸載（仍在 HOME stack 裡）：回前景的持有確認照樣會跑，
  // 持有權變化的跳窗要等使用者回到本畫面才處理，不可疊在別頁上。
  const isFocused = useIsFocused();
  const router = useRoute();
  const { ms } = useResponsive();
  const {
    storyId = 1,
    chapterId,
    author = '',
    name = '',
    storyData,
    nochapter = EMPTY_NOCHAPTER,
    cachedIndex = null,
    // 試閱設定：入口帶入的值只當備援（可能是存檔快照），實際以下方 liveTrial 抓到的現況為準。
    read_range_end: readRangeEndParam,
    free_open: freeOpenParam,
    // 跨場次／跨章節跳轉的落點：由 onPressOption 透過 replace 帶入，
    // 待新章節/場次內容載入後，於 fetchData / 內容 effect 中定位。
    targetScreeningId = null,
    targetDialogId = null,
    // 自動接續下一章（replace 重掛）時帶入的自動播放狀態：讓自動播放跨章節維持不中斷。
    autoPlay: initialAutoPlay = false,
    // 由「跨章節跳轉」重掛時為 true：落點場次確定後補寫一次「落點起點」存檔，
    // 補上「剛重掛、還沒推進第一段就離開／關掉自動播放」這段空窗的閱讀紀錄。
    persistLanding = false,
  } = router.params ?? {};

  // ── 試閱設定（free_open / read_range_end）一律以後端現況為準 ───────────────────
  // 所有入口共用的單一收斂點：進場時抓本章（chapter 表）或本書（nochapter 表）現在的試閱設定，
  // 取到就整列採用，不採信 route params。params 可能是閱讀紀錄存檔當下的快照（繼續觀看、
  // 購買後開始閱讀都帶存檔裡的值），後台之後縮短試閱，未持有者就能照舊值讀進已改收費的場次；
  // 反過來後台改成免費開放，舊值又會把人鎖在外面。繼續觀看的守門（Book.isSavedSpotStillFree）
  // 也是用現況判斷，兩邊才會一致。取不到（網路失敗、查無此列）時才退回 params。
  // 載入完成前 trialChecked 為 false：場次載入與各試閱閘門 effect 都要等它，避免先用舊值截斷／上鎖。
  // nochapter 表的欄位名是 read_free（分章節的 chapter 表才叫 free_open），兩個都收。
  const isChapterBook = storyData?.chapter_type === '章節';
  const [liveTrial, setLiveTrial] = useState(null);
  const [trialChecked, setTrialChecked] = useState(false);
  const toTrial = (row) =>
    row
      ? {
          free_open: row.read_free ?? row.free_open,
          read_range_end: row.read_range_end,
        }
      : null;
  // 入口帶來的 nochapter 清單（可能是存檔快照）：只在即時查詢失敗時當備援。
  const listTrial = useMemo(
    () =>
      !isChapterBook && Array.isArray(nochapter)
        ? toTrial(nochapter.find((e) => Number(e?.storyid) === Number(storyId)))
        : null,
    [isChapterBook, nochapter, storyId]
  );
  // 不分章節書：查 nochapter 表（分章節書的現況由下方章節清單 effect 一併取得）。
  useEffect(() => {
    if (isChapterBook) return;
    let mounted = true;
    (async () => {
      try {
        // 註：本表僅有 All 端點可用（/nochapter/{storyid} 目前回 404），故抓全表再比對 storyid。
        const res = await axios.get(bookDataBaseUrl + 'api/v1/admin/nochapter', { timeout: TRIAL_FETCH_TIMEOUT_MS });
        const row = (Array.isArray(res?.data) ? res.data : []).find(
          (e) => Number(e?.storyid) === Number(storyId)
        );
        if (mounted) setLiveTrial(toTrial(row));
      } catch (error) {
        console.error('無章節試閱設定載入失敗（退回入口帶入的設定）：', error);
      } finally {
        if (mounted) setTrialChecked(true);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [isChapterBook, storyId]);

  // 以下全部沿用 free_open / read_range_end 這兩個名字。
  const trialSource = liveTrial ?? {
    free_open: freeOpenParam ?? listTrial?.free_open,
    read_range_end: readRangeEndParam ?? listTrial?.read_range_end,
  };
  const free_open = trialSource.free_open;
  const read_range_end = trialSource.read_range_end;

  // 如果 cachedIndex.story 是 null，初始改成0，避免 FlatList 空白
  const initialStoryIndex = cachedIndex?.story === null ? 0 : cachedIndex?.story ?? initStoryIdx;

  // 【診斷】進入畫面時收到的 cachedIndex（確認 path / scrollOffset 是否被帶進來）
  console.log('[紀錄診斷] 進入 cachedIndex =', cachedIndex == null ? null : {
    story: cachedIndex.story,
    screen: cachedIndex.screen,
    scrollOffset: cachedIndex.scrollOffset,
    pathLen: Array.isArray(cachedIndex.path) ? cachedIndex.path.length : '(無 path 欄位)',
  });

  const [index, setIndex] = useState({
    story: initialStoryIndex,
    screen: cachedIndex?.screen ?? 0,
  });
  // 入口簽章：Drawer 未設 unmountOnBlur，切到別的選單頁時 STORY 會一直留在 HOME 這個 Stack。
  // 此時再從「繼續觀看／首頁」navigate(HOME, { screen: STORY }) 進來，React Navigation 會回到
  // 這個既有實例、只更新 route.params——但 storyId / cachedIndex 只在掛載當下被讀進 state 與 ref
  //（initialStoryIndex、restoreRef、scrollOffsetRef 皆是初始值），於是畫面停在舊書、舊位置，
  // 看起來就像「閱讀紀錄沒存到」。閱讀完畢不受影響：finishToHome 會 navigate(MAIN) 把 STORY
  // 移出 stack，下次是全新掛載。
  // 對策：偵測到「換了一次新的入口參數」就原地 replace 重掛，讓新的還原點真正生效。
  // 內部流程（換章／跨場次跳轉／購買後重掛）本來就是 replace ＝ 新實例，簽章於掛載時初始化，
  // 不會再被此處判定為變更，故不會連鎖重掛。
  const entrySignature = [
    storyId,
    chapterId,
    cachedIndex?.screen ?? '-',
    cachedIndex?.story ?? '-',
    Array.isArray(cachedIndex?.path) ? cachedIndex.path.length : '-',
    cachedIndex?.scrollOffset ?? '-',
    targetScreeningId ?? '-',
    targetDialogId ?? '-',
  ].join('|');
  const mountedEntryRef = useRef(entrySignature);
  // 已送出原地重掛：舊實例即將卸載，持有權變化的處理（跳窗、回首頁、重掛）一律交給新實例。
  const replacingRef = useRef(false);
  useEffect(() => {
    if (mountedEntryRef.current === entrySignature) return;
    mountedEntryRef.current = entrySignature;
    console.log('[StoryScreen] 收到新的入口參數（舊實例仍在 stack）→ 原地重掛套用新還原點:', entrySignature);
    replacingRef.current = true;
    // replace 會先觸發舊實例的 beforeRemove（保底存檔寫回「離開時」的進度）再重新掛載。
    rawNavigation.replace(routes.STORY, router.params);
  }, [entrySignature, rawNavigation, router.params]);


  const [story, setStory] = useState([]);
  const [queryInfo, setQueryInfo] = useState({
    config: [],
    screenings: null, // null = 尚未載入；[] = 載入後確實沒有場次（兩者需區分，避免誤判為「已播完」而彈回章節）
    content: null,
    role: {},
    imageUrl: '',
  });

  const flatlistRef = useRef(null);
  const choseRef = useRef(false);
  // 換場次／換章後「待定位」的對話 order：因新內容尚未載入，無法立即換算成陣列 index，
  // 暫存於此，待 queryInfo.content 載入完成後於內容 effect 中消化。
  const pendingDialogRef = useRef(null);
  // 因目標章節/場次未解鎖而被擋下、待「購買成功」後才執行的跳轉目標
  // （{ chapterId, screeningId, dialogId }）。
  const pendingJumpRef = useRef(null);
  const hasRecordedReadRef = useRef(false);
  const prevStoryLength = useRef(0);
  // 試閱播畢鎖：跳出購買覆蓋層後，即使關掉灰色區域仍維持「可滑動回看已讀內容、
  // 但不可再推進剩餘劇情」。一旦試閱耗盡即設 true，封鎖所有 onPressOption 推進；
  // 購買成功會 replace/navigate 重掛畫面，此 ref 自然重置。
  const storyLockedRef = useRef(false);
  // 閱讀中被收回且停在付費範圍：已跳「無法繼續閱讀」、確定後回首頁。
  // 其他閘門（整本上鎖的解鎖列、試閱範圍未設定的警告）不再插手，避免同時疊出第二個視窗。
  const leavingForRevokeRef = useRef(false);
  const [showPurchaseOverlay, setShowPurchaseOverlay] = useState(false);
  const showPurchaseOverlayRef = useRef(false);
  showPurchaseOverlayRef.current = showPurchaseOverlay;
  // 按「解鎖」先收起解鎖列再跳確認視窗（iOS 兩個 Modal 疊不上去，見 useCloseModalThen）。
  // 收起時不清「待購買後跳轉」目標（買成後要用），沒買成由 handlePurchaseStory 自己清。
  const { closeThen: closePurchaseOverlayThen, onDismiss: onPurchaseOverlayDismiss } =
    useCloseModalThen(setShowPurchaseOverlay);
  // 解鎖列開著時若有其他 Alert（如全域登入過期），iOS 上改用原生 Alert（見 CustomAlert useAlertsOverModal）
  useAlertsOverModal(showPurchaseOverlay);
  const [isBookPurchased, setIsBookPurchased] = useState(false);
  // 伺服器確認「未持有」（權威清單查得到、且再確認仍不含此書）。與 isBookPurchased=false 不同：
  // 後者也涵蓋「狀態未知、本機快取又沒有這本」（例如離線且書是在別台裝置買的）。
  // 分章節書的未開放章節只在這個確定狀態下上鎖，狀態未知時照舊放行，不讓一次網路失敗擋住持有者。
  const [notOwnedConfirmed, setNotOwnedConfirmed] = useState(false);
  const [purchaseChecked, setPurchaseChecked] = useState(false);
  // 初值取自 route params：自動接續下一章（replace 重掛）會帶入上一章的自動播放狀態，
  // 讓「章節→下一章」時自動播放維持不中斷（同章換場次留在同元件、狀態本就保留）。
  const [isAutoPlay, setIsAutoPlay] = useState(initialAutoPlay === true);
  // isAutoPlay 的鏡像 ref：供「自動接續下一章 / 選項跨章」的 replace 讀取最新值。
  // 這些 replace 位於 deps 不含 isAutoPlay 的 effect / useCallback 內，直接讀 state 會有
  // 過時閉包風險；用 ref 取最新值，且不必把 isAutoPlay 列入 deps（避免切換開關就重抓內容）。
  const isAutoPlayRef = useRef(isAutoPlay);
  isAutoPlayRef.current = isAutoPlay;
  // 自動播放每段間隔秒數，可於「設定」頁調整（最低 1 秒），進入劇情時載入
  const [autoPlaySeconds, setAutoPlaySeconds] = useState(DEFAULT_AUTO_PLAY_SECONDS);
  useEffect(() => {
    let mounted = true;
    Storage.getAutoPlaySeconds().then((s) => { if (mounted) setAutoPlaySeconds(s); });
    return () => { mounted = false; };
  }, []);
  // 自動播放看門狗：記錄「已成功載入內容的場次 index」。轉場後 index.screen 前進、但新場次內容
  // 尚未載入完成時，loadedScreenRef 會落後於 index.screen——即「正在等待內容」的空窗狀態。
  const loadedScreenRef = useRef(null);
  // 上一次載入內容時的場次清單／場次／重試次數：三者都沒變就不重抓（見 fetchStories）。
  const fetchedContentKeyRef = useRef(null);
  // 撞看門狗時遞增，作為 fetchStories effect 的額外依賴 → 強制重抓當前場次內容（重試轉場抓取）。
  const [autoRetryTick, setAutoRetryTick] = useState(0);
  const { coins, refreshCoins } = useCoins();
  const priceCoins = storyData?.priceCoins ?? 0;

  // 場次快速切換器：取得使用者權限級別（role > 1 才顯示，見 roles.ts SCREENING_SWITCH_MIN_LEVEL）。
  // roleChecked：角色是否已解析完成。roleLevel 初值 0 與「一般用戶」同值、無法區分
  // 「尚未載入」與「確為非 Admin」，故另立此旗標；供試閱安全網等待角色確認後再判斷，
  // 避免 Admin 在角色載入前被誤判為一般用戶而遭安全網彈回。
  const [roleLevel, setRoleLevel] = useState(0);
  const [roleChecked, setRoleChecked] = useState(false);
  useEffect(() => {
    let mounted = true;
    getEffectiveRoleLevel()
      .then((lv) => { if (mounted) setRoleLevel(lv); })
      .finally(() => { if (mounted) setRoleChecked(true); });
    return () => { mounted = false; };
  }, []);
  // role >= 5（小編／管理員）：可完整預覽、不需購買、不受試閱設定限制（需求 5/6）。
  // 用於各閱讀閘門的繞過判斷。
  const canPreview = canPreviewAll(roleLevel);

  const screeningList = Array.isArray(queryInfo.screenings) ? queryInfo.screenings : [];

  // 章節清單（與章節選單同一來源、同樣以本書語系過濾並維持相同排序），
  // 供「本章播畢自動接續下一章」判斷下一章 id 與其試閱設定使用。
  // 用 ref 保存最新清單：避免把它列入「播畢判斷 effect」的依賴，否則清單於閱讀途中
  // 載入完成會觸發 effect 重跑、重抓當前場次並清空畫面（setStory([])）造成閃動。
  // 分章節書另用同一份回應取本章的試閱設定現況（liveTrial，見上方「試閱設定」）。
  // 清單也供「收費範圍的既有進度」判斷其他章的落點是否收費（rememberPaidProgress）。
  const chapterListRef = useRef([]);
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await axios.get(
          apiclient.currentBaseUrl() + `api/v1/admin/chapter/${storyId}`,
          { timeout: TRIAL_FETCH_TIMEOUT_MS }
        );
        const rows = Array.isArray(res?.data) ? res.data : [];
        // 與章節頁同一套順序（依 order），getNextChapter 的「下一章」才會與畫面一致。
        const list = sortChaptersByOrder(
          rows.filter((c) => matchesBookLang(c?.lang, storyData?.lang))
        );
        if (mounted) {
          chapterListRef.current = list;
          if (isChapterBook) {
            const row = rows.find((c) => String(c?.id) === String(chapterId));
            setLiveTrial(toTrial(row));
          }
        }
      } catch (error) {
        console.error('章節清單載入失敗：', error);
      } finally {
        if (mounted && isChapterBook) setTrialChecked(true);
      }
    })();
    return () => { mounted = false; };
  }, [storyId, storyData?.lang, isChapterBook, chapterId]);

  // 依目前 chapterId 在（語系過濾後的）章節清單中找出下一章；沒有則回傳 null（代表整本已讀完）。
  const getNextChapter = useCallback(() => {
    const list = chapterListRef.current;
    if (!list.length) return null;
    const idx = list.findIndex((c) => String(c?.id) === String(chapterId));
    if (idx < 0 || idx + 1 >= list.length) return null;
    return list[idx + 1];
  }, [chapterId]);

  // 「場次起點」存檔的基本欄位：以 ref 持有最新值，讓定義在前面的 useCallback 也讀得到
  // 補抓後的試閱旗標（free_open / read_range_end），不必把它們列入 deps。
  const screenStartBaseRef = useRef(null);
  const landingPersistedRef = useRef(false); // persistLanding 的落點存檔只寫一次
  screenStartBaseRef.current = { storyId, chapterId, storyData, read_range_end, free_open, nochapter };

  // 寫入「指定場次起點」的繼續觀看存檔（story:0、空造訪路徑 → 回來時線性還原到該場第一段）。
  // 換場次/換章後 index.story 為 null，翻頁即存與保底存檔都不會寫，須在轉場當下先補這一筆，
  // 否則還沒推進第一段就離開會遺失（或退回上一場的）進度。overrides 用於跨章時改寫章節欄位。
  // dialogOrder：選項跳到該場的某一句時帶入，造訪路徑記成只有那一句——內容載入、定位後畫面上
  // 也正是只有那一句。不帶的話，載入期間離開會回到該場第一句（還會看到沒走過的前段）。
  const storeScreenStart = (screen, overrides, dialogOrder = null) => {
    if (skipPersistRef.current) return;
    const hasDialog = dialogOrder != null && String(dialogOrder).trim() !== '';
    storage.storeStory(
      {
        ...screenStartBaseRef.current,
        ...overrides,
        cachedIndex: { story: 0, screen, scrollOffset: 0, path: hasDialog ? [dialogOrder] : [] },
      },
      'continueStory'
    );
  };

  // 跳到指定場次（複用既有「story:null → 重抓內容」機制）
  const goToScreening = useCallback(
    (targetScreen) => {
      if (targetScreen < 0 || targetScreen >= screeningList.length) return;
      if (targetScreen === index.screen) return;
      choseRef.current = false;
      // 主動換場次（場次切換器）→ 解除試閱播畢鎖。試閱用戶（role 2~4 無 canPreviewAll）
      // 的可選清單已被截到試閱範圍內（進入時由 fetchData；閱讀中被收回時由「失去閱讀權限」effect），
      // 故解鎖僅允許「重播試閱內容」，播到底仍會重新觸發購買提示，不會外洩付費場次。
      storyLockedRef.current = false;
      hasRecordedReadRef.current = false; // 換場次重新計一次閱讀
      scrollOffsetRef.current = 0; // 換場次重置捲動基準，避免沿用上一場次的 offset
      storeScreenStart(targetScreen); // 先記新場次起點，避免未推進就離開時退回上一場
      setStory([]);
      setIndex({ story: initStoryIdx, screen: targetScreen });
    },
    [index.screen, screeningList.length]
  );

  // 以 replace 重掛 StoryScreen 跳到指定章節/場次/對話：帶入目標場次(.id)/對話(order)，
  // 由新一輪 fetchData / 內容 effect 的「落點定位」機制接手定位。
  // 跨章節與「購買解鎖後接續」皆共用此入口；目標章節若等於本章亦可（用於同章換場次後續）。
  const jumpTo = useCallback(
    ({ chapterId: targetChapterId, screeningId, dialogId }) => {
      const targetCh = chapterListRef.current.find(
        (c) => String(c?.id) === String(targetChapterId)
      );
      // 換章/換場次前「繼續觀看」維持現有紀錄（停在選項那一句），不先改寫成目標章節：
      // 目標場次在新章場次清單中的位置要等新畫面抓到清單才換算得出，此刻只能記「第 0 場」，
      // 在這段載入期間離開，回來會落在目標章第一場第一句——既不是跳過去的那句，也可能是別場。
      // 留著選項那一句，回來至少是最後真正讀到的地方；落點確定後由新畫面的 persistLanding
      // 改寫成目標場次與那一句。也不可先刪除：刪掉後到新畫面寫入前完全沒有紀錄。
      // 存檔落點被夾回（skipPersistRef 已為 true）時維持原本的清除行為；
      // 保護中的收費範圍進度（paidProgressRef）不刪不改，留給解鎖後接回。
      if (paidProgressRef.current) {
        console.log('[StoryScreen] 換章：保留收費範圍的既有進度，不改寫繼續觀看');
      } else if (skipPersistRef.current) {
        storage.deleteStory({ storyId }, 'continueStory');
      }
      skipPersistRef.current = true; // 抑制本畫面離開時的保底存檔，避免把舊章進度寫回
      rawNavigation.replace(routes.STORY, {
        storyId,
        chapterId: targetChapterId,
        name,
        author,
        storyData,
        nochapter,
        // 解鎖後重掛時，isBookPurchased 已為 true，fetchData 會取得未截斷的完整場次。
        read_range_end: targetCh?.read_range_end ?? read_range_end,
        free_open: targetCh?.free_open ?? free_open,
        targetScreeningId: screeningId,
        targetDialogId: dialogId,
        // 以選項跨章時亦帶入自動播放狀態，維持與自動接續一致的行為。
        autoPlay: isAutoPlayRef.current,
        persistLanding: true,
      });
    },
    [storyId, name, author, storyData, nochapter, read_range_end, free_open, rawNavigation]
  );

  // 整本結束一律回首頁（HomeScreen），不分書籍型態、不回章節選單。清掉「繼續觀看」進度、
  // 寫入完成旗標。走原生 navigation（非 guarded），避免 useGuardedNavigate 的前置延遲。
  // 三處共用：①內容段命中結束哨符（order 999999／空白）②場次全部播畢的收尾 ③order 無法解析的錯誤退場。
  // 例外：未持有者讀完的是免費章，紀錄還停在收費範圍（paidProgressRef）→ 本書其實沒讀完，
  // 不刪紀錄、不標完成，留給解鎖後接回。
  const finishToHome = useCallback(() => {
    skipPersistRef.current = true; // 抑制離開保底存檔，避免把剛刪掉的進度又寫回
    if (paidProgressRef.current) {
      console.log('[StoryScreen] 讀到結尾但收費範圍仍有既有進度 → 保留繼續觀看、不標完成');
    } else {
      storage.deleteStory({ storyId }, 'continueStory');
      storage.storeStory({ storyId, storyData, nochapter }, 'finishStory');
      // 讀完整本：最後的免費範圍位置一併清掉（再次回味若未持有，從免費範圍最前面開始）
      freeSpotFrozenRef.current = true;
      storage.deleteStory({ storyId }, FREE_SPOT_STORE);
    }
    // React Navigation 7 的 navigate 預設一律推入新畫面：須帶 pop 才會退回既有 MAIN、
    // 把 STORY（及途中的 CHAPTER）移出 stack，否則讀完的故事頁會留在首頁底下。
    rawNavigation.navigate(routes.MAIN, undefined, { pop: true });
  }, [storyId, storyData, nochapter, rawNavigation]);

  const cacheData = useMemo(
    () => ({
      storyId,
      chapterId,
      storyData,
      read_range_end,
      // 連同試閱旗標一起存檔：從「繼續觀看」回來時才能還原當時的試閱／購買閘門
      // （否則 free_open 遺失，章節型書籍恢復時會誤判試閱範圍）。
      free_open,
      nochapter,
      cachedIndex: {
        story: index.story,
        screen: index.screen,
      },
    }),
    [queryInfo.screenings, index, router.params]
  );

  // 目前的捲動位置（contentOffset.y）：由 FlatList onScroll 即時寫入 ref，
  // 避免高頻捲動觸發 re-render；存檔時一併寫入，回來可還原到當下捲動處。
  const scrollOffsetRef = useRef(cachedIndex?.scrollOffset ?? 0);
  // 本章已結束 / 已換章（這些流程會 deleteStory('continueStory')）→ 設為 true，
  // 避免「離開畫面 / 進背景」的保底存檔把剛刪掉的進度又寫回去。
  const skipPersistRef = useRef(false);
  // 收費範圍的既有進度：未持有者（試閱）進來時，本書的繼續觀看紀錄落在他現在讀不到的地方
  //（多半是曾持有後被收回：新版退款會收回擁有權，進度停在付費場次）。這次的試閱閱讀一律不覆寫它
  //（skipPersistRef），換章、讀到結尾也不刪不改；解鎖後「開始閱讀」直接接回這筆，不改落第一個付費場次開頭。
  //  - 同章：本章被試閱截斷，紀錄場次落在可讀場次之外。
  //  - 分章節書的其他章：依章節清單的現況試閱設定，紀錄場次不在免費範圍內。例如紀錄停在付費章、
  //    使用者回頭從章節列表讀免費章——不擋的話第一次翻頁就把付費章的進度蓋成免費章。
  // 由 rememberPaidProgress 判定（進入時的 fetchData、閱讀中被收回時），存放該筆紀錄。
  const paidProgressRef = useRef(null);
  // readableCount：本章現在可讀的場次數；truncated：本章是否被試閱截斷。
  const rememberPaidProgress = useCallback(
    async ({ readableCount, truncated }) => {
      const saved = ((await storage.getStorys('continueStory')) ?? []).find(
        (r) => Number(r?.storyId) === Number(storyId)
      );
      const savedAt = Number(saved?.cachedIndex?.screen);
      if (!saved || !Number.isFinite(savedAt)) return;
      let paid;
      if (String(saved.chapterId) === String(chapterId)) {
        paid = truncated && savedAt >= readableCount;
      } else {
        // 免費書沒有收費範圍；查不到那一章（章節清單取不到、章節已刪）判斷不了 → 照常覆寫。
        const savedChapter =
          isChapterBook && Number(priceCoins) > 0
            ? chapterListRef.current.find((c) => String(c?.id) === String(saved.chapterId))
            : null;
        paid = !!savedChapter && !isScreenInFreeTrial(savedChapter, savedAt);
      }
      if (!paid) return;
      paidProgressRef.current = saved;
      skipPersistRef.current = true;
      console.log('[StoryScreen] 既有進度在收費範圍（章節', saved.chapterId, '場次', savedAt,
        '；本章', chapterId, '可讀場次數', readableCount, '）→ 試閱期間不覆寫，解鎖後開始閱讀接回');
    },
    [storyId, chapterId, isChapterBook, priceCoins]
  );
  // story 的鏡像 ref：讓存檔（含保底存檔）能讀到最新「造訪路徑」而不受 setState 非同步影響。
  const storyRef = useRef([]);

  // 進入畫面時的「待還原」資料：依存檔的造訪路徑（path＝使用者實際看過的對話 order 序列，
  // 含分歧選擇）＋捲動位置，於落點場次內容載入後一次性還原。只消費一次。
  const restoreRef = useRef(
    cachedIndex
      ? {
          path: Array.isArray(cachedIndex.path) ? cachedIndex.path : null,
          scrollOffset: cachedIndex.scrollOffset ?? 0,
        }
      : null
  );
  // 繼續閱讀還原後的「黏底」狀態（見下方「捲動控制」）：state 觸發首次貼底與解除，
  // ref 供 FlatList 事件處理即時讀取（不受閉包舊值影響）。
  const [restorePinActive, setRestorePinActive] = useState(false);
  const restorePinRef = useRef(false);
  // 還原重建出的那一份 story 陣列：黏底期間 story 不再是它＝劇情已推進（點擊、Auto）或已換場次。
  // 用參考比對而非長度：換場次時 story 先清空再從 1 段累加，長度判斷會誤以為「還沒推進」。
  const restoredStoryRef = useRef(null);
  // 還原重建出的段落數：作為 FlatList 首批渲染數，讓重建段落一次量到實際高度。
  const restoredCountRef = useRef(0);

  // 組出存檔 payload：一律帶上最新的 story / screen / scrollOffset，並把目前已造訪的
  // 對話 order 序列存成 path（含分歧選擇），回來才能重建使用者實際看過的劇情。
  const buildPayload = useCallback(
    () => ({
      ...cacheData,
      cachedIndex: {
        story: index.story,
        screen: index.screen,
        scrollOffset: scrollOffsetRef.current,
        path: storyRef.current.map((it) => it?.order).filter((o) => o != null),
      },
    }),
    [cacheData, index.story, index.screen]
  );

  // 最後的免費範圍位置（見 services/freeRangeLanding）：讀到的這一句在免費範圍內（依進場時抓的
  // 試閱設定現況）就記下來；讀到付費範圍不動，保留最後一次免費位置。不分持有與否都記——持有者被收回後
  // 也要能回到這裡。讀完整本（finishToHome）後凍結並刪除，再次回味改從免費範圍最前面開始。
  const freeSpotFrozenRef = useRef(false);
  const lastFreeSpotKeyRef = useRef(null);
  const noteFreeSpot = (cached) => {
    if (freeSpotFrozenRef.current || !trialChecked) return;
    if (!isRowFreeAt({ free_open, read_range_end }, cached?.screen)) return;
    const path = Array.isArray(cached.path) ? cached.path : [];
    const key = [chapterId, cached.screen, cached.story, path.length, path[path.length - 1]].join('|');
    if (lastFreeSpotKeyRef.current === key) return;
    lastFreeSpotKeyRef.current = key;
    storage.storeStory(
      { storyId, chapterId, read_range_end, free_open, cachedIndex: cached },
      FREE_SPOT_STORE
    );
  };

  // 統一的「繼續觀看」進度存檔。story 為 null（尚未讀任一段）時不存。
  const persistProgress = useCallback(() => {
    if (skipPersistRef.current) return;
    if (index.story === null) return;
    // 還原尚未完成就離開（restoreRef 未消費、或造訪路徑還沒重建出來）→ 不存。
    // 此時 storyRef 仍是空的，寫下去會把存檔裡的 path（含分歧選擇）洗成空陣列，
    // 下次回來只剩線性還原。本來就沒有新進度可存，跳過即可。
    if (restoreRef.current || storyRef.current.length === 0) return;
    storage.storeStory(buildPayload(), 'continueStory');
  }, [buildPayload, index.story]);

  // 讓 AppState / 離開畫面的監聽器持有穩定參考，又能讀到最新的 persistProgress。
  const persistProgressRef = useRef(persistProgress);
  persistProgressRef.current = persistProgress;

  // 畫面當下的閱讀位置鏡像：購買彈窗的 onPress 閉包建立得早，直接讀 state 可能是舊值。
  const readingSpotRef = useRef(null);
  readingSpotRef.current = {
    index,
    readableCount: Array.isArray(queryInfo.screenings) ? queryInfo.screenings.length : 0,
    screeningsTotal: queryInfo.screeningsTotal,
  };

  // 解鎖成功後「開始閱讀」的落點：直接取畫面當下的位置，不讀先前的存檔（1104 審稿 C1）。
  // 存檔可能漏寫或停在較早的位置（還原貼底期間、舊版 Auto 在背景推進），以存檔推算會倒退重看。
  // 回傳 cachedIndex；無法由畫面判定時回 null，由呼叫端退回 startReadingService。
  // 只讀 ref，故 deps 為空、參考穩定。
  const resolveCurrentReadingSpot = useCallback(() => {
    const { index: idx, readableCount, screeningsTotal } = readingSpotRef.current;
    // 試閱場次播畢：清單被試閱截斷（可讀場次數 < 原始場次數），且已推進到截斷尾端之後。
    // 此時 idx.screen 正好是完整清單中第一個付費場次 → 從該場開頭接續。
    if (
      readableCount > 0 &&
      typeof screeningsTotal === 'number' &&
      readableCount < screeningsTotal &&
      idx.screen >= readableCount
    ) {
      return { story: 0, screen: idx.screen, scrollOffset: 0, path: [] };
    }
    // 場次中途（內容已載入、還原已完成）：原地接續目前讀到的那一句。
    if (
      idx.story != null &&
      idx.screen < readableCount &&
      !restoreRef.current &&
      storyRef.current.length > 0
    ) {
      return {
        story: idx.story,
        screen: idx.screen,
        scrollOffset: scrollOffsetRef.current,
        path: storyRef.current.map((it) => it?.order).filter((o) => o != null),
      };
    }
    // 其餘（尚未載入任何內容、本章讀完需接下一章）交給 startReadingService
    return null;
  }, []);

  // 保底存檔：「翻頁即存」無法涵蓋「只捲動沒翻頁」「剛跨場次就離開」「被系統殺掉」等情形，
  // 故於 App 進背景與離開本畫面（返回鍵 / 卸載）時，各補一次以最新位置（含捲動）寫入。
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background' || next === 'inactive') {
        persistProgressRef.current();
        mediaPlayer.release(); // 進背景：釋放目前播放對象，避免背景殘留出聲／占用記憶體
      }
    });
    const unsubBeforeRemove = rawNavigation.addListener('beforeRemove', () => {
      persistProgressRef.current();
    });
    // 從側邊選單切到別的 Drawer 畫面（繼續觀看／我的書籍…）時，本畫面「不會卸載、也不會
    // beforeRemove、App 仍是 active」——三個保底時機一個都不會發生，只捲動沒翻頁、或剛跨場次
    // 就切走的進度會整段遺失。blur 是這條路唯一的訊號，故一併補存。
    // 失焦時一併關掉自動播放、停掉影音：本畫面失焦後仍掛載著（Drawer 切頁、或上面再疊一頁），
    // 自動播放的計時器若繼續跑，會在背景一路推進、每段覆寫存檔——回來時落點跑到沒看過的地方，
    // 播到章末還會自行換章，播到全書結束更會刪掉繼續觀看紀錄。關閉（而非暫停）＝回來時按鈕狀態
    // 與實際一致，要續播再按一次 Auto。跨章／跳轉的 replace 在送出前就讀好 isAutoPlayRef，不受影響。
    const unsubBlur = rawNavigation.addListener('blur', () => {
      persistProgressRef.current();
      setIsAutoPlay(false);
      mediaPlayer.release();
    });
    return () => {
      sub.remove();
      unsubBeforeRemove();
      unsubBlur();
      persistProgressRef.current();
      mediaPlayer.release(); // 離開劇情頁：釋放目前播放對象與記憶體
    };
  }, [rawNavigation]);

  // 在「目前已載入的內容」中，把對話 order 換算成陣列 index 並定位、鎖定選項。
  const goToDialog = (dialogId) => {
    if (!queryInfo.content?.length) return;
    let id = -1;
    queryInfo.content.some((e, i) => {
      if (+e.order === +dialogId) {
        id = i;
        return true; // 找到即停（取代舊版 find 當 forEach 用、不中斷的寫法）
      }
      return false;
    });
    // 【轉場診斷】對話定位：對話 order=dialogId → 內容陣列索引（在目前場次的 content 內）。
    console.log('[轉場診斷] 對話定位 →', {
      lang: getCurrentLang(),
      dialogId,
      resolvedContentIndex: id,
      contentLen: queryInfo.content?.length,
      contentOrders: queryInfo.content?.map((e) => e.order),
    });
    if (id < 0) {
      console.warn('[onPressOption] 找不到對話 order：', dialogId);
      if (__DEV__) showAlert('提示', `找不到對話 order：${dialogId}`);
      return;
    }
    setIndex((prev) => ({ ...prev, story: id }));
    choseRef.current = true;
  };

  // 選項跳轉目標的「場次」段，CMS 是以場次的「順序欄位 order」儲存（字串，如 '32'），
  // 不是資料表主鍵 id（轉學生那本 order=32 的場次其 id 其實是 364）。因此跳轉前必須先做
  // order → 實際場次 的轉換（對齊 CMS 的 screeningIdByOrder 對照表），否則拿 order 去比 id
  // 永遠對不到、跳轉失敗。此處回傳 screeningList 的「索引」（App 以 index.screen 定位場次）。
  // 相容前導零別名（'001' 與 '1'、'02' 與 '2'），與 CMS orderAliasKeys 行為一致。回傳 -1 表找不到。
  const resolveScreeningIndexByOrder = (screeningOrder) => {
    const key = String(screeningOrder ?? '').trim();
    if (!key) return -1;
    return screeningList.findIndex((s) => ordersEqual(s?.order, key));
  };

  // idx 可能是：
  //   "對話"            → 同章同場次，僅切換對話
  //   "場次:對話"        → 同章換場次，再定位對話（場次為 order，需經 resolveScreeningIndexByOrder 轉換）
  //   "章節:場次:對話"   → 跨章節（replace 重掛），再定位場次/對話
  // 不帶 idx（null/空字串）→ 點畫面任意處推進到下一段
  const onPressOption = (idx) => {
    // 試閱播畢鎖：覆蓋層跳出後，封鎖所有推進（點畫面 / 選項），只保留 FlatList 可滑動回看。
    // 被鎖狀態下的點擊改為重新召回解鎖列（而非靜默吞掉），讓關閉後仍有再購買的入口。
    if (storyLockedRef.current) {
      setShowPurchaseOverlay(true);
      return;
    }
    if (idx === null || idx === undefined || idx === '') {
      // 點畫面推進：若目前是「選項段」卻未點任何選項就點畫面 → 預設選第一個選項。
      const current = index.story != null ? queryInfo.content?.[index.story] : null;
      const firstNext = current?.choice1Content ? current?.choice1Next : null;
      if (firstNext != null && firstNext !== '') {
        onPressOption(firstNext); // 當作選擇第一個選項，走下方選項跳轉邏輯
        return;
      }
      setIndex((prev) => ({
        ...prev,
        story: prev.story === null ? 0 : prev.story + 1,
      }));
      return;
    }

    if (choseRef.current) return;

    const parts = String(idx).split(':').map((s) => s.trim());
    let chapterPart = null;
    let screeningPart = null;
    let dialogPart = null;
    if (parts.length >= 3) {
      [chapterPart, screeningPart, dialogPart] = parts;
    } else if (parts.length === 2) {
      [screeningPart, dialogPart] = parts;
    } else {
      [dialogPart] = parts;
    }

    // 【轉場診斷】記錄「選項按下的瞬間」全部輸入：目前語系、原始 idx、拆解後三段 order，
    // 以及目前所在章節 / 場次。把繁中與英文各跑一次的這段輸出並排對照，即可看出哪一段 order
    // 在兩個語系解析到不同結果。
    console.log('[轉場診斷] 選項按下 →', {
      lang: getCurrentLang(),
      rawIdx: String(idx),
      parts,
      chapterPart, screeningPart, dialogPart,
      curChapterId: String(chapterId),
      curScreenIndex: index.screen,
      curScreenOrder: screeningList[index.screen]?.order,
    });
    // 語系過濾後的章節清單（order ↔ id ↔ lang）：跨章節跳轉就是在這份清單上用 order 找 id，
    // 兩語系若採番不一致，這裡就會看到不同的 order→id 對應。
    console.log('[轉場診斷] 章節清單(語系過濾後) =',
      chapterListRef.current.map((c) => ({ order: c?.order, id: c?.id, lang: c?.lang })));
    // 目前場次清單（order ↔ id）：同章換場次以 order 比對，於此對照兩語系的場次採番。
    console.log('[轉場診斷] 場次清單 =',
      screeningList.map((s, i) => ({ i, order: s?.order, id: s?.id })));

    // 1) 跨章節：chapterPart 是章節的「順序 order」（非主鍵 id）。先以目前章節的 order 判斷是否
    //    真的跨章，若是再用 order 找出目標章節、取其 id 以 replace 重掛 StoryScreen。
    //    （非跨章＝chapterPart 即本章 order → 不在此處理，落到下方案例2 用 screeningPart 換場次。）
    if (chapterPart != null) {
      const curChapter = chapterListRef.current.find(
        (c) => String(c?.id) === String(chapterId)
      );
      const isCrossChapter = !ordersEqual(chapterPart, curChapter?.order);
      // 【轉場診斷】跨章判斷：印出「本章 order」與「目標 chapterPart」的比對結果。
      // 若同一個 chapterPart 在繁中判定為跨章、英文卻判定為同章（或反之），代表本章 order
      // 在兩語系不一致（curChapter.order 因語系而異）。
      console.log('[轉場診斷] 跨章判斷 →', {
        lang: getCurrentLang(),
        chapterPart,
        curChapterOrder: curChapter?.order,
        curChapterId: curChapter?.id,
        isCrossChapter,
      });
      if (isCrossChapter) {
        const target = chapterListRef.current.find((c) =>
          ordersEqual(c?.order, chapterPart)
        );
        // 【轉場診斷】跨章目標解析：order=chapterPart → 實際章節 id（語系專屬）。
        console.log('[轉場診斷] 跨章目標解析 →', {
          lang: getCurrentLang(),
          chapterPart,
          targetId: target?.id ?? '(找不到)',
          targetOrder: target?.order,
          targetLang: target?.lang,
        });
        if (!target) {
          console.warn('[onPressOption] 找不到章節 order：', chapterPart);
          if (__DEV__) showAlert('提示', `找不到章節 order：${chapterPart}`);
          return;
        }
        // 目標章節不可閱讀（試閱外且未購買，且非預覽者）→ 暫存跳轉目標、跳購買提示；購買成功後再續。
        if (!canAccessChapter({ freeOpen: target.free_open, isBookPurchased, canPreview })) {
          pendingJumpRef.current = {
            chapterId: target.id,
            screeningId: screeningPart,
            dialogId: dialogPart,
          };
          setShowPurchaseOverlay(true);
          return;
        }
        choseRef.current = true;
        jumpTo({ chapterId: target.id, screeningId: screeningPart, dialogId: dialogPart });
        return;
      }
    }

    // 2) 同章換場次（含「章節:場次:對話」但章節為本章的情形）。
    //    screeningPart 是場次的「順序 order」，需經 resolveScreeningIndexByOrder 轉成實際場次索引。
    if (screeningPart != null) {
      const targetScreen = resolveScreeningIndexByOrder(screeningPart);
      // 【轉場診斷】同章換場次：場次 order=screeningPart → 場次清單索引。
      // 兩語系若採番不一致，同一 screeningPart 會解析到不同 index（或一方 -1 找不到）。
      console.log('[轉場診斷] 換場次解析 →', {
        lang: getCurrentLang(),
        screeningPart,
        dialogPart,
        resolvedScreenIndex: targetScreen,
        resolvedScreenId: screeningList[targetScreen]?.id ?? '(找不到)',
        curScreenIndex: index.screen,
        willStaySameScreen: targetScreen === index.screen,
      });
      if (targetScreen < 0) {
        // 試閱未購買時，找不到多半是該場次被 read_range_end 截斷在試閱範圍外
        // → 暫存跳轉目標、跳購買提示；購買成功後重掛取得完整場次再續。
        // 預覽者（role>=5）內容未截斷、不走此購買分支。
        if (free_open === '開放' && !isBookPurchased && !canPreview) {
          pendingJumpRef.current = {
            chapterId,
            screeningId: screeningPart,
            dialogId: dialogPart,
          };
          setShowPurchaseOverlay(true);
          return;
        }
        console.warn('[onPressOption] 找不到場次 order：', screeningPart);
        if (__DEV__) showAlert('提示', `找不到場次 order：${screeningPart}`);
        return;
      }
      if (targetScreen === index.screen) {
        // 已在目標場次 → 僅切換對話，毋須重抓內容。
        goToDialog(dialogPart);
        return;
      }
      pendingDialogRef.current = dialogPart; // 待新場次內容載入後定位
      choseRef.current = true;
      hasRecordedReadRef.current = false;    // 換場次重新計一次閱讀
      scrollOffsetRef.current = 0;            // 換場次重置捲動基準，避免沿用上一場次的 offset
      // 先記目標場次與那一句，避免內容載入期間就離開時退回上一場、或落在該場第一句
      storeScreenStart(targetScreen, undefined, dialogPart);
      setStory([]);
      setIndex({ story: initStoryIdx, screen: targetScreen });
      return;
    }

    // 3) 同章同場次：僅切換對話。
    goToDialog(dialogPart);
  };

  useEffect(() => {
    // 取得篩選內容
    const fetchStories = async () => {
      try {
        const screenings = Array.isArray(queryInfo.screenings) ? queryInfo.screenings : [];
        const _id = screenings[index.screen]?.id;
        if (_id) {
          // 本場次內容已載入、場次清單也沒換，只是持有／預覽狀態變了（閱讀中被收回書單、場次中途解鎖）
          // → 不重抓。重抓會 setStory([])，把已讀的劇情清到只剩當下這句，存檔的造訪路徑跟著變短，
          // 解鎖後「開始閱讀」接回時上面的劇情就不見了。看門狗重試（autoRetryTick 變動）照常重抓。
          const prevKey = fetchedContentKeyRef.current;
          if (
            prevKey &&
            prevKey.screenings === screenings &&
            prevKey.screen === index.screen &&
            prevKey.tick === autoRetryTick
          ) {
            return;
          }
          const content = await axios.get(apiclient.currentBaseUrl() + `api/v1/admin/content/${storyId}/${chapterId}/${_id}`
          );
          if (content?.data?.length) {
            // 內容載入即驗證 order：全部須為純數字序號或空白。出現無法解析者（如殘留冒號格式
            // 或雜訊）→ 跳錯誤提示並返回首頁；否則交給 a.order - b.order 排序會產生 NaN、
            // 排序與定位全亂。空白不算錯誤（＝結束哨符，由 isStoryEnd 導回首頁）。
            const badItem = content.data.find((it) => !isParseableOrder(it?.order));
            if (badItem) {
              console.error('[StoryScreen] 無法解析的 order：', badItem?.order, badItem);
              showAlert(
                translate('genericErrorTitle'),
                translate('storyOrderParseErrorMessage'),
                [{ text: translate('ok'), onPress: () => finishToHome() }]
              );
              return;
            }
            const storyContent = content.data.slice().sort((a, b) => a.order - b.order);
            setQueryInfo((prev) => ({
              ...prev,
              content: storyContent,
              imageUrl: domain + screenings[index.screen]?.bg_view,
            }));
            loadedScreenRef.current = index.screen; // 標記本場次內容已就緒（供自動播放看門狗判斷）
            fetchedContentKeyRef.current = { screenings, screen: index.screen, tick: autoRetryTick };
            setStory([]); // 先清空舊資料
          }
        } else if (screenings.length > 0 && index.screen >= screenings.length) {
          // 場次清單已載入且確實播完（screen 超過尾端）才返回；
          // 空清單（length === 0，可能是設定問題）不在此彈回，避免一進章節就被踢出

          // 本章播畢後先判斷「是否真的還有被鎖住（需購買）的內容」，避免在全書真正的結尾、
          // 或「下一章本身也開放試閱／可讀」時誤跳購買：
          //   - previewTruncated：本章試閱被 read_range_end 截斷（截斷後場次數 < 原始場次數）
          //     → 本章還有剩餘劇情被鎖住（需購買）。
          //   - nextChapter 存在但「不可讀」（非開放、未購買、非預覽者）→ 下一章被鎖住（需購買）。
          // 若下一章本身可讀（開放全試閱／已購／預覽者），不算被鎖 → 不跳購買，交由分支 2 直接接續。
          const nextChapter =
            storyData?.chapter_type === '章節' ? getNextChapter() : null;
          const nextAccessible = nextChapter
            ? canAccessChapter({
                freeOpen: nextChapter.free_open,
                isBookPurchased,
                canPreview,
              })
            : false;
          const previewTruncated =
            typeof queryInfo.screeningsTotal === 'number' &&
            screenings.length < queryInfo.screeningsTotal;

          // 已持有但清單仍是購買前的試閱截斷版（購買後刻意不重抓場次，見 fetchData 註解）：
          // 這是「試閱場次用完」，不是「本章播畢」。此時不可往下走，否則會在解鎖成功彈窗背後
          // 誤接下一章，或誤判整本讀完而回首頁並刪掉閱讀紀錄。交給「開始閱讀」重掛取得完整場次。
          if (previewTruncated && (isBookPurchased || canPreview)) return;

          // 「後面還有被鎖（需購買）的內容」＝本章被截斷，或下一章存在但不可讀。
          const hasLockedAhead =
            previewTruncated || (nextChapter != null && !nextAccessible);

          // 1) 試閱播畢：未持有本書、為試閱（開放）章節，且後面確實還有被鎖（需購買）內容 →
          //    代表已到「試閱的最後內容」，跳出購買提示（優先於自動續章）。
          //    下一章本身可讀時 hasLockedAhead 為 false → 不在此攔截，落到分支 2 接續。
          if (free_open === '開放' && !isBookPurchased && !canPreview && hasLockedAhead) {
            storyLockedRef.current = true; // 鎖住推進：之後只能滑動回看，不能再播剩餘劇情
            setShowPurchaseOverlay(true);
            return;
          }

          // 2) 章節型書籍：本章播畢後若仍有「可閱讀」的下一章，原地接續到下一章第一場次。
          if (nextChapter) {
            if (nextAccessible) {
              // 換章前把「繼續觀看」改寫成下一章第一場次起點（取代舊章節尾端）。不再先刪除：
              // 刪掉後到新章推進第一段之前完全沒有紀錄，此時關掉自動播放或離開，進度就整筆消失。
              // 保護中的收費範圍進度（paidProgressRef）不刪不改：新章重掛後 fetchData 會再判定一次。
              if (paidProgressRef.current) {
                console.log('[StoryScreen] 接續下一章：保留收費範圍的既有進度，不改寫繼續觀看');
              } else if (skipPersistRef.current) {
                storage.deleteStory({ storyId }, 'continueStory');
              } else {
                storeScreenStart(0, {
                  chapterId: nextChapter.id,
                  read_range_end: nextChapter.read_range_end,
                  free_open: nextChapter.free_open,
                });
              }
              skipPersistRef.current = true; // 抑制本畫面離開時的保底存檔，避免把舊章進度寫回
              // replace：原地重掛 StoryScreen（不帶 cachedIndex → 從新章第一場次開始），
              // 並帶入下一章自己的試閱設定（free_open / read_range_end）。
              rawNavigation.replace(routes.STORY, {
                storyId,
                chapterId: nextChapter.id,
                name,
                author,
                storyData,
                nochapter,
                read_range_end: nextChapter.read_range_end,
                free_open: nextChapter.free_open,
                // 帶入目前自動播放狀態：重掛新章後由 useState 初值接手，維持自動播放不中斷。
                autoPlay: isAutoPlayRef.current,
              });
              return;
            }
          }

          // 3) 整本書已讀完（非章節型書籍，或章節型已無下一章）→ 標記完成、清掉繼續觀看進度，
          //    一律回首頁（不分書籍型態、不回章節選單，與結束哨符 999999 的收尾一致）。
          finishToHome();
        }
      } catch (error) {
        console.error('API 請求失敗：', error);
      }
    };

    if (Array.isArray(queryInfo.screenings)) fetchStories();
  }, [index.screen, queryInfo.screenings, free_open, isBookPurchased, canPreview, finishToHome, autoRetryTick]);

  // 以伺服器 entitlements 為權威判斷持有：被移除書單（撤銷授權）的付費書會回到未購買狀態、
  // 觸發試閱截斷與購買閘門（需求 10）。線上失敗時退回本地快取，避免誤擋合法持有者。
  // wasOwnedRef：前一次的持有結果（狀態未知時沿用已知的「已持有」）。
  const wasOwnedRef = useRef(false);
  // 上一次「權威確認」的持有結果（略過狀態未知）：'owned'／'notOwned'／null（還沒確認過）。
  // 用來認出「停在本頁時權限被恢復」（後台重新給書）：notOwned → owned。
  const lastConfirmedOwnershipRef = useRef(null);
  // CMS 舊型退款（擁有權還在、標註已退款）：提示文字要與繼續觀看守門一致（見 Book.canContinueOwned）。
  const refundedRef = useRef(false);
  // 停在本頁時權限被恢復的處理（定義在下方，需要用到購買後的重掛流程）；以 ref 呼叫，
  // 不把它列入 verifyOwnership 的 deps——否則 verifyOwnership 參考一變，進場確認就會重跑。
  const handleAccessRestoredRef = useRef(() => {});
  // verifyOwnership 是非同步的：回來時本畫面可能已被 replace 掉，此時不可再跳窗或重掛。
  const unmountedRef = useRef(false);
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);
  const verifyOwnership = useCallback(async () => {
    // 權威結果為「未持有」時 resolveBookOwnership 會再確認一次，避免單次誤判就把已購者鎖住。
    const { ids, authoritative, owned: ownedByList, refunded } = await resolveBookOwnership(storyId);
    if (unmountedRef.current) return;
    // 持有狀態「未知」（entitlements 取不到：離線／逾時／非 2xx）時不把已知的「已持有」
    // 降級成未持有——否則一次網路失敗就會把已購買者當成試閱者：場次被 read_range_end 截斷、
    // 存檔落點被夾回試閱範圍尾，並跳出購買覆蓋層。
    const owned = ownedByList || (!authoritative && wasOwnedRef.current);
    // 診斷用：確認「重新取得持有權」是否生效、以及為何未攔截。
    // canPreview=true（role>=5）代表預覽者、刻意繞過持有判斷；owned=true 代表後端 entitlements 仍回傳此書。
    console.log('[StoryScreen] 持有權確認 →', {
      storyId: Number(storyId), owned, authoritative, canPreview, roleLevel, priceCoins: Number(priceCoins), ownedIds: ids,
    });
    const restored = authoritative && ownedByList && lastConfirmedOwnershipRef.current === 'notOwned';
    // 不在畫面上（側邊選單切到別頁）時先不處理恢復，也不記成已確認：回到本畫面（focus）再確認一次才處理。
    const deferRestore = restored && !rawNavigation.isFocused();
    if (authoritative && !deferRestore) lastConfirmedOwnershipRef.current = ownedByList ? 'owned' : 'notOwned';
    refundedRef.current = !!refunded;
    setIsBookPurchased(owned);
    setNotOwnedConfirmed(authoritative && !owned);
    setPurchaseChecked(true);
    wasOwnedRef.current = owned;
    // 閱讀途中被移除書單：不在這裡一律上鎖——依當下位置處理（免費範圍照常讀、付費範圍導到免費範圍），
    // 見下方「閱讀中被收回書單」effect。
    // 停在本頁時權限被恢復：場次清單、推進鎖、解鎖列都還是未持有時的樣子，要重掛才讀得到完整內容。
    if (restored && !deferRestore && !canPreview && Number(priceCoins) > 0) handleAccessRestoredRef.current();
  }, [storyId, canPreview, priceCoins, rawNavigation]);

  // 進入本書時先確認一次持有（wasOwnedRef 初值 false，不會主動跳提示）。
  useEffect(() => {
    let mounted = true;
    (async () => { if (mounted) await verifyOwnership(); })();
    return () => { mounted = false; };
  }, [verifyOwnership]);

  // 重新聚焦本畫面、或 App 由背景回前景時，重新確認持有；期間被移除書單 → 跳購買提示（需求 10 / 外部回來聚焦刷新）。
  useEffect(() => {
    const unsubFocus = rawNavigation.addListener('focus', () => { verifyOwnership(); });
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') verifyOwnership();
    });
    return () => {
      unsubFocus();
      sub.remove();
    };
  }, [rawNavigation, verifyOwnership]);

  // 離開閱讀頁（左上角「‹ 書名」）：iOS 沒有實體返回鍵，左滑返回又不好發現，改由這裡先確認再離開。
  //  - 確認窗開著時暫停自動播放，避免劇情在背後繼續推進；取消（含點外部關閉）恢復原本狀態。
  //  - 離開＝回上一頁，與左滑返回一致（章節列表、首頁…）；沒有上一頁時回首頁。
  //  - 進度不必另外存：離開會觸發 beforeRemove 的保底存檔（保護中的收費範圍進度照樣不覆寫）。
  // 左滑返回與 Android 實體返回鍵維持直接離開、不跳確認（手勢做完才跳窗很突兀）。
  const confirmLeave = useCallback(() => {
    const wasAutoPlay = isAutoPlayRef.current;
    if (wasAutoPlay) setIsAutoPlay(false);
    showAlert(translate('leaveReadingTitle'), translate('leaveReadingMessage'), [
      {
        text: translate('cancel'),
        style: 'cancel',
        onPress: () => {
          if (wasAutoPlay) setIsAutoPlay(true);
        },
      },
      {
        text: translate('leaveReadingConfirm'),
        onPress: () => {
          if (rawNavigation.canGoBack()) rawNavigation.goBack();
          else navigateHome(rawNavigation);
        },
      },
    ]);
  }, [rawNavigation]);

  // 閱讀中被收回且停在付費範圍 → 導到免費範圍（2026-12-10：取代原本「無法繼續閱讀」→ 回首頁）：
  //  - 有落點（最後的免費範圍位置，或免費範圍最前面）：原地 replace 重掛到該處。新實例依未持有截斷場次，
  //    停在付費範圍的主紀錄由 paidProgressRef 保護、不被試閱閱讀覆寫。
  //  - 本書沒有免費範圍：提示「尚未設置免費範圍場次位置」，確定後回首頁。
  //  - 試閱設定查不到：決定不了落點，維持原本的「無法繼續閱讀」，確定後回首頁。
  const redirectToFreeRange = useCallback(async () => {
    const landing = await resolveFreeRangeLanding({ storyId, storyData, nochapter, name, author });
    if (unmountedRef.current) return;
    if (landing.status === 'spot') {
      console.log('[StoryScreen] 閱讀中失去權限且停在付費範圍 → 導向免費範圍（', landing.source, '）');
      replacingRef.current = true;
      rawNavigation.replace(routes.STORY, landing.params);
      return;
    }
    showAlert(
      translate('cannotContinueReadingTitle'),
      landing.status === 'none'
        ? translate('freeRangeNotSet')
        : translate(refundedRef.current ? 'bookRefundedRepurchaseBlocked' : 'bookNeedsUnlock'),
      [{ text: translate('ok'), onPress: () => navigateHome(rawNavigation) }],
      { cancelable: false }
    );
  }, [storyId, storyData, nochapter, name, author, rawNavigation]);

  // 閱讀中被收回書單（失去閱讀權限）：fetchData 刻意不因持有狀態改變重跑（避免購買後把閱讀位置重設），
  // 場次清單仍是持有時的完整版。只靠 storyLockedRef 鎖住推進不夠——場次切換器換場會解鎖，
  // 試閱內的選項跳轉、場次結尾換場也都以這份清單判斷，會一路讀進付費場次。
  // 依當下位置處理（與繼續觀看守門 Book.canContinueOwned 同一套規則）：
  //  - 停在付費範圍：直接導到免費範圍（redirectToFreeRange，規則見 services/freeRangeLanding）。
  //    進度不覆寫、不刪，恢復權限後從繼續觀看接回。
  //  - 停在免費範圍：照常閱讀，只把清單截回與進入時相同的可讀範圍（limitToReadableScreenings），
  //    讀到試閱尾端時照試閱流程跳解鎖列。
  // 一開始就未持有時 fetchData 已截好 → 長度相同、不動。
  useEffect(() => {
    if (!purchaseChecked || !roleChecked || !trialChecked) return;
    if (leavingForRevokeRef.current || replacingRef.current) return;
    // 不在畫面上時先不處理（isFocused 列入 deps，回到本畫面時再判斷）
    if (!isFocused) return;
    const list = queryInfo.screenings;
    if (!Array.isArray(list)) return;
    const readable = limitToReadableScreenings(list, {
      gated: !isBookPurchased && !canPreview,
      freeOpen: free_open,
      readRangeEnd: read_range_end,
      isChapterBook,
      notOwnedConfirmed,
      priceCoins,
    });
    if (readable.length >= list.length) return;
    console.log('[StoryScreen] 閱讀中失去閱讀權限 → 場次清單截回可讀範圍：', list.length, '→', readable.length,
      '（目前場次', index.screen, '）');
    if (index.screen >= readable.length) {
      // 停在付費範圍。先同步停存檔與推進（紀錄要非同步讀出來才能記進 paidProgressRef），
      // 避免查落點這段空檔被覆寫；自動播放也關掉，不在背後繼續推進。
      skipPersistRef.current = true;
      storyLockedRef.current = true;
      leavingForRevokeRef.current = true;
      setIsAutoPlay(false);
      rememberPaidProgress({ readableCount: readable.length, truncated: true });
      // 清單不截：要離開了，截了反而會觸發「本章播畢」流程（跳解鎖列／接下一章）。
      redirectToFreeRange();
      return;
    }
    rememberPaidProgress({ readableCount: readable.length, truncated: true });
    // 截斷不改變前段場次（slice），目前場次若仍在可讀範圍內，內容不必重抓：
    // 同步內容鍵的清單參考，否則 fetchStories 會重抓同一場次並 setStory([])，劇情只剩一句。
    if (fetchedContentKeyRef.current?.screenings === list) {
      fetchedContentKeyRef.current = { ...fetchedContentKeyRef.current, screenings: readable };
    }
    setQueryInfo((prev) => ({ ...prev, screenings: readable }));
  }, [
    purchaseChecked,
    roleChecked,
    trialChecked,
    queryInfo.screenings,
    isBookPurchased,
    canPreview,
    free_open,
    read_range_end,
    isChapterBook,
    notOwnedConfirmed,
    priceCoins,
    index.screen,
    rememberPaidProgress,
    redirectToFreeRange,
    isFocused,
  ]);

  // 安全網：非章節選單入口（如「繼續觀看」）進入試閱章節時，
  // 若後端「試閱場次範圍(尾)」(read_range_end) 為 0／非正數，代表沒有設定試閱長度 → 警告並返回。
  // 章節選單入口已在 ChapterItem 先攔截，購買後則為完整內容、不受此限。
  useEffect(() => {
    if (!purchaseChecked || !roleChecked || !trialChecked) return;
    if (leavingForRevokeRef.current) return;
    if (free_open !== '開放' || isBookPurchased) return;
    // role >= 5（小編／管理員）：試閱未設範圍時仍可直接觀看完整內容（read_range_end ≤ 0 時
    // 截斷條件本就為 false、不截斷），故不受此安全網攔截。
    if (canPreview) return;
    const n = Number(read_range_end);
    if (!Number.isFinite(n) || n > 0) return;
    showAlert(translate('genericErrorTitle'), translate('trialRangeNotSet'), [
      {
        text: translate('ok'),
        onPress: () => {
          if (storyData?.chapter_type === '章節') {
            navigation.navigate(routes.CHAPTER, { name, author, storyId, storyData });
          } else {
            navigateHome(navigation);
          }
        },
      },
    ]);
  }, [purchaseChecked, roleChecked, trialChecked, roleLevel, isBookPurchased, free_open, read_range_end]);

  // 「未開放試閱 × 未購買 × 非預覽者」：整段都是非試閱內容 →
  // 一進來就上鎖並跳出解鎖列（場次已在 fetchData 截成 0，畫面不會外洩內容）。
  // 分章節書平常在章節選單（ChapterItem）就被鎖頭擋下，但「繼續觀看」、自動接下一章、
  // 跨章選項都不經章節選單（例如閱讀中被收回後接到下一章），故伺服器確認未持有時這裡也要鎖；
  // 狀態未知時不鎖（理由見 notOwnedConfirmed）。
  // 免費書（priceCoins <= 0）無從購買，鎖了會變死路 → 不鎖。
  useEffect(() => {
    if (!purchaseChecked || !roleChecked || !trialChecked) return;
    if (leavingForRevokeRef.current) return;
    // 不在畫面上時先不跳：閱讀中被收回要先經上方 effect 依位置判斷（它在回到本畫面時才處理）
    if (!isFocused) return;
    if (isBookPurchased || canPreview) return;
    if (isChapterBook && !notOwnedConfirmed) return;
    if (!free_open || free_open === '開放') return; // 旗標未解析出來時不誤鎖
    if (!(Number(priceCoins) > 0)) return;
    storyLockedRef.current = true; // 封鎖推進：關掉覆蓋層也不能再往下播
    setShowPurchaseOverlay(true);
  }, [
    purchaseChecked,
    roleChecked,
    trialChecked,
    isChapterBook,
    isBookPurchased,
    notOwnedConfirmed,
    canPreview,
    free_open,
    priceCoins,
    isFocused,
  ]);

  // 關閉購買覆蓋層：一併清掉「待購買後跳轉」目標，避免之後（如試閱播畢）再次購買時誤跳。
  const dismissPurchaseOverlay = useCallback(() => {
    pendingJumpRef.current = null;
    setShowPurchaseOverlay(false);
  }, []);

  // 取得閱讀權限後（購買成功的「開始閱讀」、停在本頁時後台恢復權限）重掛本頁，換成完整場次。
  // 落點優先序：
  //  1. 收費範圍有既有進度（見 paidProgressRef）→ 接回那筆，優先於畫面當下位置與選項跳轉：
  //     這次只是為了解鎖重讀試閱，真正讀到的地方是那筆紀錄。紀錄本身未被覆寫，直接重掛即可。
  //  2. 選項跳轉被擋下（pendingJumpRef）→ 接續到原本要去的章節/場次/對話。
  //  3. 畫面當下的位置（試閱播畢＝第一個付費場次開頭；場次中途＝目前那一句）。
  //  4. 畫面判定不了 → 依閱讀紀錄進「下一個該讀的場次」（見 startReadingService）。
  const resumeAfterUnlock = useCallback(async () => {
    const paidProgress = paidProgressRef.current;
    if (paidProgress) {
      pendingJumpRef.current = null;
      skipPersistRef.current = true;
      console.log('[startReading] 接回收費範圍的既有進度 →', paidProgress.cachedIndex);
      rawNavigation.replace(routes.STORY, {
        ...paidProgress,
        storyData: storyData ?? paidProgress.storyData,
        name,
        author,
      });
      return;
    }
    if (pendingJumpRef.current) {
      const jump = pendingJumpRef.current;
      pendingJumpRef.current = null;
      jumpTo(jump);
      return;
    }
    // 抑制離開保底存檔，避免重掛前又寫回舊位置。
    skipPersistRef.current = true;
    // 先寫進繼續觀看再重掛：重掛後立刻離開也不會遺失進度。
    const spot = resolveCurrentReadingSpot();
    if (spot) {
      const record = { ...screenStartBaseRef.current, cachedIndex: spot };
      console.log('[startReading] 依畫面當下位置接續 →', spot);
      await storage.storeStory(record, 'continueStory');
      rawNavigation.replace(routes.STORY, { ...record, name, author });
      return;
    }
    const params = await resolveStartReadingParams({
      storyId,
      storyData,
      nochapter,
      name,
      author,
      fallback: { chapterId, read_range_end, free_open },
    });
    if (!params) {
      navigation.navigate(routes.CHAPTER, { name, author, storyId, storyData });
      return;
    }
    rawNavigation.replace(routes.STORY, params);
  }, [rawNavigation, storyData, name, author, jumpTo, resolveCurrentReadingSpot, storyId, nochapter, chapterId, read_range_end, free_open, navigation]);

  // 停在本頁時權限被恢復（後台重新給書；App 內購買走 handlePurchaseStory，不經這裡）：
  // 場次清單仍是試閱截斷版（fetchData 刻意不因持有改變重抓）、推進鎖與解鎖列也還在，
  // 讀到試閱尾端會卡住。告知後比照購買成功重掛（resumeAfterUnlock）：
  // 收費範圍有既有進度就回到那個場次與對話，否則接畫面當下那一句。
  // 本來就沒被擋住（本章沒被截斷、沒上鎖、沒有保護中的進度或待跳轉）時不打擾——持有狀態已更新，
  // 之後換章等判斷會直接放行。
  handleAccessRestoredRef.current = () => {
    // 正要因收回離開（已跳「無法繼續閱讀」）或正在原地重掛：不再插手，回到本書時由繼續觀看接回。
    if (leavingForRevokeRef.current || replacingRef.current) return;
    const { readableCount, screeningsTotal } = readingSpotRef.current;
    const truncated = typeof screeningsTotal === 'number' && readableCount < screeningsTotal;
    if (!truncated && !storyLockedRef.current && !paidProgressRef.current && !pendingJumpRef.current) return;
    console.log('[StoryScreen] 停在本頁時恢復閱讀權限 → 告知後重掛', {
      truncated, locked: storyLockedRef.current, paidProgress: paidProgressRef.current?.cachedIndex ?? null,
    });
    setIsAutoPlay(false);
    const notify = () =>
      showAlert(
        translate('accessRestoredTitle'),
        translate('accessRestoredMessage'),
        [{ text: translate('ok'), onPress: resumeAfterUnlock }],
        // 重掛是取得完整場次的唯一途徑：點外部關閉會留在截斷版場次。
        { cancelable: false }
      );
    // 解鎖列開著時先收起再跳窗（iOS 兩個 Modal 疊不上去，見 useCloseModalThen）。
    // 收起不清待跳轉目標：resumeAfterUnlock 要用。
    if (showPurchaseOverlayRef.current) closePurchaseOverlayThen(notify);
    else notify();
  };

  const handlePurchaseStory = useCallback(async () => {
    // 購買相關視窗（確認購買／解鎖成功）一律顯示「主選單標題」main_menu_title，與金幣紀錄同源；
    // 用 || 而非 ??，連空字串也擋掉（CMS 該語系列缺值時依序退回 main_menu_name、導覽帶入的 name）。
    const bookTitle = storyData?.main_menu_title || storyData?.main_menu_name || name;
    // 解鎖列已先收起（見 closePurchaseOverlayThen），這次沒有買成就清掉「待購買後跳轉」目標，
    // 與按「關閉」收起解鎖列（dismissPurchaseOverlay）同一用意：之後再次購買時不誤跳。
    const abandonPurchase = () => {
      pendingJumpRef.current = null;
    };
    if (!storyId) {
      abandonPurchase();
      showAlert(translate('genericErrorTitle'), translate('storyIdNotFound'));
      return;
    }
    if (!priceCoins || priceCoins <= 0) {
      abandonPurchase();
      showAlert(translate('noticeTitle'), translate('storyNotPurchasable'));
      return;
    }
    // 已退款但擁有權仍在的書：重買不會扣款也不會解鎖（見 isRefundedOwnedBook）。
    // 要在金幣檢查與確認視窗「之前」擋下：金幣不足者否則會被引導去商城儲值，儲值完才發現仍無法解鎖；
    // 金幣足夠者也不該先看到「使用 N 金幣解鎖嗎？」才被告知不能買。
    if (await isRefundedOwnedBook(storyId).catch(() => false)) {
      abandonPurchase();
      showAlert(translate('cannotPurchaseTitle'), translate('bookRefundedRepurchaseBlocked'));
      return;
    }
    // 先向後端取最新餘額再判斷：畫面上的 coins 可能是舊值（停在 App 內時後台退款／加值不會推過來），
    // 用舊值會把其實夠的人誤擋成「金幣不足」。取不到就沿用畫面上的值（扣款時後端仍會再檢查）。
    const balance = (await refreshCoins(true)) ?? coins;
    if (balance < priceCoins) {
      showAlert(
        translate('coinsInsufficientTitle'),
        translate('coinsInsufficientMessage', {
          priceLabel: coinCountLabel(priceCoins),
          coinsLabel: coinCountLabel(balance),
        }),
        [
          { text: translate('cancel'), style: 'cancel', onPress: abandonPurchase },
          {
            text: translate('goToShop'),
            onPress: () => {
              abandonPurchase();
              navigation.navigate(routes.PURCHASE);
            },
          },
        ]
      );
      return;
    }
    showAlert(
      translate('confirmPurchase'),
      translate('confirmPurchaseMessage', { price: priceCoins, name: bookTitle }),
      [
        { text: translate('cancel'), style: 'cancel', onPress: abandonPurchase },
        {
          text: translate('confirmUnlockButton'),
          onPress: async () => {
            try {
              const idempotencyKey = await getOrCreateIdempotencyKey(storyId);
              const result = await purchaseStoryWithCoins({
                storyListId: storyId,
                idempotencyKey,
              });
              if (result) {
                await clearIdempotencyKey(storyId);
                await refreshCoins?.();
                await storage.addLocalPurchasedStoryId(storyId);
                // 記下訂單↔書籍對照：金幣紀錄只拿得到 ORDER 編號，只有此刻知道它對應哪本書
                await recordCoinOrderBook(result.orderId, result.storyListId ?? storyId);
                await syncPurchasedStoryIds();
                // 先記成已持有：之後回前景的持有確認才不會把這次購買誤認成「後台恢復權限」而再跳一次窗。
                wasOwnedRef.current = true;
                lastConfirmedOwnershipRef.current = 'owned';
                setIsBookPurchased(true);
                setShowPurchaseOverlay(false);
                showAlert(
                  translate('unlockSuccessTitle'),
                  // 用 ?? 而非 ||：後端明確回 coinsSpent: 0（沒扣款）時照實顯示 0，不可退回書價
                  translate('purchaseSuccessMessage', { name: bookTitle, coins: result.coinsSpent ?? priceCoins }),
                  [{ text: translate('startReading'), onPress: resumeAfterUnlock }],
                  // 開始閱讀是購買後唯一的重掛入口：點外部關閉會留在截斷版場次、無法繼續閱讀。
                  { cancelable: false }
                );
              } else {
                showAlert(translate('purchaseFailedTitle'), translate('purchaseFailedRetry'));
              }
            } catch (error) {
              console.error('[StoryScreen] 購買失敗:', error);
              showAlert(translate('purchaseFailedTitle'), error?.message || translate('purchaseErrorGeneric'));
            }
          },
        },
      ]
    );
  }, [storyId, priceCoins, coins, name, navigation, refreshCoins, storyData, resumeAfterUnlock]);

  // 進入場次、對話內容首次載入時寫入一次閱讀紀錄
  useEffect(() => {
    if (hasRecordedReadRef.current) return;
    if (!queryInfo.content?.length || !storyId) return;
    hasRecordedReadRef.current = true;
    recordBookRead(Number(storyId));
  }, [queryInfo.content, storyId]);

  // 內容或索引改變時，設定 story
  useEffect(() => {
    if (!queryInfo.content) return;

    // 換場次／換章後內容載入完成 → 消化「待定位」對話：把 order 換算成陣列 index。
    if (pendingDialogRef.current != null) {
      const dialogId = pendingDialogRef.current;
      pendingDialogRef.current = null;
      let id = -1;
      queryInfo.content.some((e, i) => {
        if (+e.order === +dialogId) {
          id = i;
          return true;
        }
        return false;
      });
      if (id >= 0) {
        choseRef.current = true;
        setIndex((prev) => ({ ...prev, story: id })); // 觸發本 effect 再跑一次走 append
      } else {
        console.warn('[onPressOption] 換場次後找不到對話 order：', dialogId);
        if (__DEV__) showAlert('提示', `換場次後找不到對話 order：${dialogId}`);
      }
      return;
    }

    if (index.story === null) {
      if (restoreRef.current) {
        console.log('[紀錄診斷] 還原被擋：index.story 為 null（cachedIndex.story 無效），無法重建劇情');
      }
      return;
    }

    // 整本劇情結束哨符（order === '999999' 或空白，與 contentPresent 無關）：命中即結束整本、
    // 導回首頁。必須擺在「結尾 → 換場次」之前判斷——多重結局的各結局是彼此相鄰的場次，
    // 若先被結尾邏輯 screen+1 就會誤接續播放到下一個結局而回不了首頁。
    // 一律回首頁（不分書籍型態、不回章節選單）。此哨符段不進入 story 陣列（不顯示）。
    const activeItem = queryInfo.content[index.story];
    if (activeItem && isStoryEnd(activeItem)) {
      finishToHome();
      return;
    }

    if (queryInfo.content[index.story]?.contentPresent === '結尾') {
      const screeningsArr = Array.isArray(queryInfo.screenings) ? queryInfo.screenings : [];
      const hasNextScreening = index.screen + 1 < screeningsArr.length;
      // 跨場次：補存「下一場起點」，避免剛推進到新場次、還沒點下一句就離開時退回上一場。
      // （此處 setIndex 會把 story 重設為 null，之後的「翻頁即存」要等使用者在新場次點一下才會觸發。）
      // 僅在「本章仍有下一場次」時補存；最後一場的結尾不補存——否則會把「即將結束的書」又寫回繼續觀看，
      // 與下方 fetchStories「整本讀完」分支的 deleteStory 形成 AsyncStorage 競態，導致書籍殘留在繼續觀看
      // 而被重複／接續播放。最後一場的收尾交給 fetchStories：有下一章→接續下一章；無→入完成並跳回首頁。
      if (!skipPersistRef.current && hasNextScreening) {
        storage.storeStory(
          {
            ...cacheData,
            cachedIndex: {
              story: 0,
              screen: index.screen + 1,
              scrollOffset: 0,
              path: [], // 新場次尚未造訪任何對話，回來時退回線性還原至第一段
            },
          },
          'continueStory'
        );
      }
      scrollOffsetRef.current = 0; // 進入新場次從頂端起算，避免沿用上一場次的 offset
      setIndex((prev) => ({
        story: initStoryIdx,
        screen: prev.screen + 1,
      }));
      return;
    }

    // 還原：落點場次內容載入後，依存檔的造訪路徑（path）重建使用者實際看過的劇情（含分歧選擇），
    // 並標記待還原的捲動位置。restoreRef 只消費一次，避免重覆重建。
    if (restoreRef.current) {
      const r = restoreRef.current;
      restoreRef.current = null;

      let rebuilt;
      if (Array.isArray(r.path) && r.path.length) {
        const byOrder = new Map(queryInfo.content.map((c) => [orderKey(c.order), c]));
        rebuilt = r.path.map((o) => byOrder.get(orderKey(o))).filter(Boolean);
      }
      // 無造訪路徑（舊版存檔）→ 退回線性還原到 index.story
      if (!rebuilt || !rebuilt.length) {
        rebuilt = queryInfo.content.slice(0, (index.story ?? 0) + 1);
      }

      // 繼續閱讀還原：這批是「動態重建的歷史紀錄」，其影片/音效不可主動播放（autoPlay:false）。
      // 旁白音效仍保留喇叭按鈕，使用者可手動點擊重播。
      rebuilt = rebuilt.map((it) => ({ ...it, autoPlay: false }));

      console.log('[紀錄診斷] 還原觸發 → 存檔pathLen=', Array.isArray(r.path) ? r.path.length : '(無)',
        'content.len=', queryInfo.content.length, '重建後story.len=', rebuilt.length,
        'index.story=', index.story, 'scrollOffset=', r.scrollOffset);

      // 先記段數再 setStory：重建後的那次 render 才會以它作為 FlatList 首批渲染數
      restoredCountRef.current = rebuilt.length;
      restoredStoryRef.current = rebuilt;
      setStory(rebuilt);
      storyRef.current = rebuilt;
      // 對齊 index.story 至最後造訪段落，後續點擊／選擇才能正確續看（若已相同則不更新，避免本 effect 重跑）
      const last = rebuilt[rebuilt.length - 1];
      const lastIdx = queryInfo.content.findIndex((c) => String(c.order) === String(last?.order));
      if (lastIdx >= 0 && lastIdx !== index.story) {
        setIndex((prev) => ({ ...prev, story: lastIdx }));
      }
      // 開始黏底：最後一行貼齊畫面底部，直到使用者拖曳、劇情推進或達保險上限
      restorePinRef.current = true;
      setRestorePinActive(true);
      return;
    }

    // 轉場已落地：新段落（index.story）已確定成為作用中段落，代表上一次「選擇/換場次/換章」
    // 的轉場流程結束。此處把 choseRef 解鎖，讓這個新段落若帶選項時可以再次被選——
    // 否則 choseRef 會一直卡在 true（原本只有管理者手動切換場次才會重設），造成「帶選項的段落
    // （即使只有一個選項）點了沒反應、也沒有任何 log」（onPressOption 會在 `if (choseRef.current)
    // return` 早退）。此重設安全：舊的選項段已非最後一段、其 NarratorOption 不再渲染。
    if (choseRef.current) {
      console.log('[轉場診斷] 段落落地 → 解鎖 choseRef（false）', {
        lang: getCurrentLang(),
        storyIndex: index.story,
        order: queryInfo.content[index.story]?.order,
        hasChoice: !!queryInfo.content[index.story]?.choice1Content,
      });
      choseRef.current = false;
    }

    // 用戶點擊逐段加入（存檔交由下方「story 變更」effect 處理，以讀到最新造訪路徑）
    // 自動閱讀／手動點擊推進新增的這一段：影片/音效可主動播放（autoPlay:true）。
    setStory((prev) => {
      const newItem = { ...queryInfo.content[index.story], autoPlay: true };
      if (prev.length && prev[prev.length - 1]?.id === newItem?.id) return prev;
      return [...prev, newItem];
    });
  }, [index.story, queryInfo.content, finishToHome]);

  // 劇情序列（story）變更後存檔：在此存才讀得到最新的造訪路徑（含分歧選擇）。
  // 只有「劇情尚未重建」（restoreRef 未消費）時不存，避免把存檔的 path 洗成空的。
  // 還原後的黏底期間照常存（1104 審稿 C1）：重建完成後 story 就是完整造訪路徑；
  // 舊版在捲動還原中一律略過，effect 又只依賴 [story]，貼底結束後不會補存——
  // 從繼續觀看進來馬上用 Auto 時，前幾段推進都沒存到，之後「開始閱讀」會倒退重看。
  useEffect(() => {
    storyRef.current = story; // 同步鏡像，供保底存檔讀取最新路徑
    if (restoreRef.current) {
      console.log('[紀錄診斷] 存檔略過：還原尚未完成 (restoreRef 仍在)，story.len=', story.length);
      return;
    }
    // 剛重建、尚未推進：內容與載入的存檔相同，沒有新進度（此時 index.story 也可能還沒對齊）
    if (restorePinRef.current && story === restoredStoryRef.current) return;
    if (index.story === null || !story.length) return;
    const payload = buildPayload();
    // 最後的免費範圍位置：主紀錄被保護（試閱重讀、收費範圍進度）時照樣更新，所以排在 skipPersistRef 之前
    noteFreeSpot(payload.cachedIndex);
    if (skipPersistRef.current) return;
    console.log('[紀錄診斷] 存檔 → screen=', index.screen, 'story=', index.story,
      'pathLen=', payload.cachedIndex.path.length, 'scrollOffset=', payload.cachedIndex.scrollOffset);
    storage.storeStory(payload, 'continueStory');
  }, [story]);

  // 捲動控制：
  //  - 還原階段（restorePinActive）：「黏底」——最後一段（上次閱讀的最後一行）貼齊視窗底，
  //    以實際內容總高減可視高度捲到底（見 pinToBottomIfRestoring）。scrollToIndex／scrollToEnd
  //    都靠格子量測推算，還原當下多半還沒量到，會停在上方。
  //    黏底期間每次內容尺寸變化（項目掛載、圖片／影片載入撐高）與清單版面變化都重新貼底，
  //    直到下列任一情形才解除：
  //      1. 使用者開始拖曳（onScrollBeginDrag）——捲動交還手勢；
  //      2. 劇情推進出新段落（點擊或 Auto）或換場次——交給下方「一般新增段落」的自動捲動；
  //      3. 保險上限 RESTORE_PIN_MAX_MS。
  //    舊版以「500ms 內高度不再變化」判定結束：圖片先以 4:3、影片先以 16:9 佔位，載入較慢時
  //    撐高發生在貼底結束之後，最後一行被推出畫面、看起來像捲到上面去（1104 審稿 C2）。
  //  - 一般新增段落：自動捲到最新一段
  const RESTORE_PIN_MAX_MS = 10000;
  const releaseRestorePin = useCallback(() => {
    if (!restorePinRef.current) return;
    restorePinRef.current = false;
    setRestorePinActive(false);
  }, []);
  // 清單實際量到的高度：onContentSizeChange 給的內容總高、onLayout 給的可視高度。
  const listContentHeightRef = useRef(0);
  const listViewportHeightRef = useRef(0);
  // 黏底中才貼底（供 FlatList 事件呼叫）。
  // 不用 FlatList.scrollToEnd：它的落點是由「各段格子的量測」推算（最後一格 offset＋length），
  // 還原時整批段落剛掛上、格子的 onLayout 常晚於內容尺寸事件處理，此時尚無任何量測、
  // 平均段高為 0，算出的落點就是 0——畫面停在場次第一句，看起來像沒接回上次那句
  //（12/07 實機錄影：繼續觀看回來停在場次開頭，最後讀的兩段都在畫面外）。
  // 改用事件直接給的內容總高與可視高度計算，與格子量測時序無關。
  const pinToBottomIfRestoring = useCallback(() => {
    if (!restorePinRef.current) return;
    const offset = Math.max(0, listContentHeightRef.current - listViewportHeightRef.current);
    flatlistRef.current?.scrollToOffset({ offset, animated: false });
  }, []);
  // 保險上限：使用者既不拖曳也不推進時，黏底最多維持這麼久，之後才載入的媒體不再拉動畫面
  useEffect(() => {
    if (!restorePinActive) return undefined;
    const t = setTimeout(() => {
      console.log('還原捲動位置 → 黏底達保險上限，解除，story.len=', storyRef.current.length);
      releaseRestorePin();
    }, RESTORE_PIN_MAX_MS);
    return () => clearTimeout(t);
  }, [restorePinActive, releaseRestorePin]);
  useEffect(() => {
    if (restorePinActive) {
      if (story !== restoredStoryRef.current) {
        // 劇情已推進或已換場次 → 解除黏底後直接返回：state 變更會讓本 effect 重跑，由下方一般新增段落
        // 捲到新的一段（prevStoryLength 仍是還原段數）。若在這裡就排捲動計時器，重跑時的 cleanup 會把它清掉。
        releaseRestorePin();
        return undefined;
      }
      prevStoryLength.current = story.length; // 先對齊，避免還原後誤判為「新增段落」又捲一次
      // 此刻重建段落還沒排版，量到的仍是舊高度；真正貼底由隨後的 onContentSizeChange 完成。
      pinToBottomIfRestoring();
      return undefined;
    }

    if (story.length > prevStoryLength.current) {
      const t = setTimeout(() => {
        if (flatlistRef.current) {
          flatlistRef.current.scrollToIndex({
            index: story.length - 1,
            animated: true,
            viewPosition: 0.5,
          });
        }
      }, 200);
      prevStoryLength.current = story.length;
      return () => clearTimeout(t);
    }
    prevStoryLength.current = story.length;
    return undefined;
  }, [story, restorePinActive, releaseRestorePin, pinToBottomIfRestoring]);

  // 自動播放：開啟後每 autoPlaySeconds 秒推進一段（等同點一下畫面）。
  //  - 尚未開始或剛換到新場次（story 為 null）→ 自動推進到本場次第一段，毋須手動先點一下。
  //  - 目前段落帶「多個選項」（choice2Content 亦有值）→ 停下等使用者選；選完 index.story 變動、
  //    本 effect 重跑即自動續播（故此處只 return、不關閉開關）。
  //  - 目前段落僅「單一選項」（只有 choice1Content）→ 無實際選擇，視同一般段落自動推進。
  //  - 下一段為「結尾」→ 代表推進後會換場次：仍自動推進，換場次後由上方 null 分支接續播放。
  //  - 場次已全部播畢（screen 超出場次數）→ 交由 fetchStories 收尾，不在此推進。
  //  - 顯示購買提示（試閱播畢／跳轉被擋）→ 關閉自動播放。
  useEffect(() => {
    if (!isAutoPlay) return;
    if (showPurchaseOverlay) {
      setIsAutoPlay(false);
      return;
    }
    if (!queryInfo.content?.length) return;

    const screeningsArr = Array.isArray(queryInfo.screenings) ? queryInfo.screenings : [];

    // 尚未開始或剛換到新場次（story 為 null）：自動推進到本場次第一段。
    // 但若場次已全部播畢（screen 超出場次數）→ 交給 fetchStories 收尾，不在此推進。
    if (index.story === null) {
      if (index.screen >= screeningsArr.length) return;
      // 新場次內容尚未載入完成（loadedScreenRef 未追上）→ 先不推進，交由看門狗重抓，
      // 避免把 story 推到 0 卻落在舊/空內容上。內容載入後本 effect 會因 content 變動重跑續播。
      if (loadedScreenRef.current !== index.screen) return;
      const timer = setTimeout(() => onPressOption(null), autoPlaySeconds * 1000);
      return () => clearTimeout(timer);
    }

    const current = queryInfo.content[index.story];
    if (!current) return;
    // 目前段落即整本結束哨符（order 999999／空白）→ 內容 effect 會導回首頁，這裡不再排推進計時器。
    if (isStoryEnd(current)) return;
    // 目前段落即「結尾」→ 換場次進行中，交給內容 effect 轉場，維持自動播放不關閉。
    if (current.contentPresent === '結尾') return;
    // 選項判斷：
    //  - 多個選項（choice2Content 亦有值）→ 暫停等使用者選。
    //  - 僅單一選項（只有 choice1Content）→ 無實際選擇，直接排計時器、交由 onPressOption(null)
    //    走「預設選第一個」邏輯跳往 choice1Next（可能跨場次/章節）。此處先 return，不落入下方
    //    以 index.story+1 判斷 next 的分支：單選項多為跳轉、未必有相鄰下一段，否則會被誤判為
    //    無下一段而關閉自動播放。
    if (current.choice1Content) {
      if (current.choice2Content) return; // 多選項 → 暫停等待使用者
      const timer = setTimeout(() => onPressOption(null), autoPlaySeconds * 1000);
      return () => clearTimeout(timer);
    }
    const next = queryInfo.content[index.story + 1];
    if (!next) {
      setIsAutoPlay(false); // 本場次已無下一段且無「結尾」標記（異常）→ 停下
      return;
    }
    // next 為「結尾」時不停下：推進到該段會觸發換場次，換場次後由上方 null 分支接續播放。
    const timer = setTimeout(() => onPressOption(null), autoPlaySeconds * 1000);
    return () => clearTimeout(timer);
  }, [isAutoPlay, index.story, index.screen, queryInfo.content, queryInfo.screenings, showPurchaseOverlay, autoPlaySeconds]);

  // 自動播放看門狗：轉場後正在等待「當前場次」內容載入時（loadedScreenRef 尚未追上 index.screen），
  // 若逾時仍未載入，多半是換場次抓取失敗（fetchStories 的 catch 只記錄、不重試）導致自動播放永久
  // 卡在場次邊界 → 遞增 autoRetryTick 強制重抓一次。內容一旦載入，loadedScreenRef 追上、queryInfo.content
  // 變動使上方推進 effect 重跑續播；本效果僅在「等待內容」空窗佈署，暫停等選項／結束哨符等狀態不會觸發。
  useEffect(() => {
    if (!isAutoPlay || showPurchaseOverlay) return;
    const screeningsArr = Array.isArray(queryInfo.screenings) ? queryInfo.screenings : [];
    const waitingForScreenContent =
      index.screen < screeningsArr.length && loadedScreenRef.current !== index.screen;
    if (!waitingForScreenContent) return;
    // 看門秒數取「間隔秒數 + 緩衝」，確保比正常轉場久，避免與合法轉場搶跑造成無謂重抓。
    const watchdogMs = (Math.max(autoPlaySeconds, 5) + 3) * 1000;
    const timer = setTimeout(() => {
      console.log('[自動播放看門狗] 等待場次內容逾時 → 重抓', {
        screen: index.screen,
        loaded: loadedScreenRef.current,
      });
      setAutoRetryTick((t) => t + 1);
    }, watchdogMs);
    return () => clearTimeout(timer);
  }, [isAutoPlay, showPurchaseOverlay, index.screen, queryInfo.content, queryInfo.screenings, autoPlaySeconds, autoRetryTick]);

  useEffect(() => {
    // 等購買狀態確認(purchaseChecked)後再抓場次：否則會先以「未購買」截斷試閱長度，
    // 待購買狀態回來再重抓並重設索引，造成已購買者畫面閃動／被截斷。
    // 等購買狀態與角色皆確認後再抓：角色未定時（roleLevel 初值 0 與一般用戶同值）先抓會依
    // 「非 Admin」截斷試閱長度，待角色回來（Admin）再重抓並重設索引，造成 Admin 畫面閃動／被截斷。
    if (!purchaseChecked || !roleChecked || !trialChecked) return;

    const fetchData = async () => {
      try {
        const URL = apiclient.currentBaseUrl();
        const config = await axios.get(URL + `api/v1/admin/setup-story-list`);
        const screenings = await axios.get(URL + `api/v1/admin/screenings/${storyId}/${chapterId}`);
        const role = await axios.get(URL + `api/v1/admin/role`);
        const roleConf = await axios.get(URL + `api/v1/admin/setup-story-role`);
        // 故事角色-防呆視窗參數表：用於替點角色頭像跳出的角色簡介彈窗套字樣。
        const roleFoolproofConf = await axios.get(URL + `api/v1/admin/setup-story-role-foolproof`);

        // 依後端 order（"01"、"02"…）由小到大；API 原序是 id 遞增、與 order 無關。
        // 須在此處（截斷試閱範圍、夾住存檔落點之前）就排好：後續一律以排序後的陣列位置當場次索引。
        const rawScreenings = sortScreeningsByOrder(screenings?.data);
        // 僅「試閱中且未購買」才依 read_range_end（試閱場次範圍尾）截斷；
        // 已購買或非試閱書應看到完整場次。先確保是陣列再 slice，避免 undefined.slice() 例外。
        // role >= 9（Admin）亦視為完整內容、不截斷（供預覽／校對，看到全部場次）。
        // 註：isBookPurchased/free_open/roleLevel 刻意改由 closure 讀取、不列入 deps，避免使用者於覆蓋層
        //     購買後 isBookPurchased 變動觸發本 effect 重抓、把閱讀索引重設回開頭。
        // 未購買且非預覽者才受試閱閘門限制，規則見 limitToReadableScreenings。
        const gated = !isBookPurchased && !canPreview;
        const screeningsList = limitToReadableScreenings(rawScreenings, {
          gated,
          freeOpen: free_open,
          readRangeEnd: read_range_end,
          isChapterBook,
          notOwnedConfirmed,
          priceCoins,
        });
        // 夾住還原的場次索引，避免快取 screen 超過（伺服器更新或試閱截斷後）現有場次數而立即彈回
        let landingScreen = screeningsList.length
          ? Math.min(Math.max(cachedIndex?.screen ?? 0, 0), screeningsList.length - 1)
          : 0;
        // 存檔落點被「往回夾」（存檔場次超過目前可讀的場次數，多半是授權被撤銷後場次被試閱截斷、
        // 或整本上鎖成 0 場次）→ 本次不寫入 continueStory。否則使用者在被夾回的淺位置點一下推進，
        // 翻頁即存就會把較深的真實進度覆寫掉；日後重新購買也回不去了。
        const savedScreen = Number(cachedIndex?.screen);
        if (Number.isFinite(savedScreen) && savedScreen > Math.max(screeningsList.length - 1, 0)) {
          skipPersistRef.current = true;
          console.warn(
            '[StoryScreen] 存檔落點超出目前可讀場次（存檔 screen=', savedScreen,
            '、可讀場次數=', screeningsList.length, '）→ 本次不覆寫繼續觀看進度'
          );
        }
        // 收費範圍的既有進度（見 paidProgressRef）：讀「已存的紀錄」而非 cachedIndex——
        // 未持有者要解鎖，只能從章節列表或從頭讀試閱（繼續觀看被 canContinueOwned 擋下），此時沒有
        // cachedIndex，若照常翻頁即存，點第一下就把付費場次的進度蓋成試閱場次，解鎖後也接不回去。
        // 本章沒被截斷也要查：紀錄可能停在別章的付費場次（分章節書）。
        if (gated) {
          await rememberPaidProgress({
            readableCount: screeningsList.length,
            truncated: screeningsList.length < rawScreenings.length,
          });
        }
        // 跨章節／試閱解鎖後跳轉落點：targetScreeningId 來自 choiceNext 的「場次順序 order」
        // （非主鍵 id），需以 order 比對才能對到實際場次（對齊 resolveScreeningIndexByOrder /
        // CMS screeningIdByOrder）。此處 screeningsList 為本地剛組好的清單，故就地比對 order。
        // 並把 targetDialogId（對話 order）交給「待定位」機制於內容載入後消化。
        // 落點是否就是選項指定的場次（找不到時落點退回夾住的場次，那句對話不在這一場）
        let landedOnTargetScreen = targetScreeningId == null;
        if (targetScreeningId != null) {
          const ti = screeningsList.findIndex((s) =>
            ordersEqual(s?.order, targetScreeningId)
          );
          // 【轉場診斷】跨章重掛後的場次落點：在「新章節（語系專屬 chapterId）」的場次清單上，
          // 用 targetScreeningId(order) 找落點 index。兩語系的新章場次採番若不同，落點會不同。
          console.log('[轉場診斷] 重掛落點(場次) →', {
            lang: getCurrentLang(),
            chapterId: String(chapterId),
            targetScreeningId,
            targetDialogId,
            landingScreenIndex: ti >= 0 ? ti : landingScreen,
            screeningOrders: screeningsList.map((s) => s?.order),
          });
          if (ti >= 0) {
            landingScreen = ti;
            landedOnTargetScreen = true;
          }
        }
        if (targetDialogId != null) {
          pendingDialogRef.current = targetDialogId;
        }
        // 跨章節跳轉重掛（persistLanding）：落點場次至此才確定 → 補寫一次落點存檔，
        // 覆寫跳轉前留著的「選項那一句」（見 jumpTo）。只寫一次：之後的進度交給翻頁即存。
        if (persistLanding && !landingPersistedRef.current && screeningsList.length) {
          landingPersistedRef.current = true;
          // 連同跳過去的那一句一起記：內容載入、定位前就離開，回來也落在那一句
          storeScreenStart(landingScreen, undefined, landedOnTargetScreen ? targetDialogId : null);
        }
        const screenData = screeningsList[landingScreen];

        // admin/role 為「全站」角色清單（跨所有故事與語系），若直接交給 Chat 以 role_name 比對，
        // 同名角色（如「警察」在多本故事都有）會誤抓到別本故事的那一隻（頭像／性別／簡介全錯）。
        // 故此處先過濾成「本故事(storyid) + 本書語系(lang)」，再交下游比對。
        // 依書的語系而非 App 語系：從書櫃開啟其他語言的已購書時，App 語系會把角色全部濾掉。
        const roleList = (Array.isArray(role?.data) ? role.data : []).filter(
          (r) => Number(r?.storyid) === Number(storyId) && matchesBookLang(r?.lang, storyData?.lang)
        );

        // 挑出相符語系的 setup-story-list / setup-story-role 參數列（取代固定 data[0]）。
        // 書名／作者／角色名是書內樣式，依「書本身的語系」挑（storyData.lang），不是 App 語系：
        // 繁中 App 從書櫃開英文書時，應套英文那一列設定的字級（1104 審稿）。書沒有 lang 時退回 App 語系。
        // 角色簡介彈窗（roleFoolproofConf）含介面字樣，維持依 App 語系。
        setQueryInfo({
          config: pickConfigByLang(config?.data, storyData?.lang) ?? {},
          screenings: screeningsList,
          // 未截斷前的原始場次數：供「本章播畢」判斷試閱是否真的被 read_range_end 截斷
          // （screenings.length < screeningsTotal 代表後面還有被鎖的本章劇情），
          // 以區分「試閱中途截斷（該賣書）」與「全書真正的結尾（不該賣書）」。
          screeningsTotal: rawScreenings.length,
          role: roleList,
          imageUrl: domain + screenData?.bg_view,
          roleConf: pickConfigByLang(roleConf?.data, storyData?.lang) ?? {},
          roleFoolproofConf: pickConfigByLang(roleFoolproofConf?.data) ?? {},
        });

        setIndex({
          story: initialStoryIndex,
          screen: landingScreen,
        });
      } catch (error) {
        console.error('API 請求失敗：', error);
      }
    };

    fetchData();
    // free_open 列入依賴：不分章節書的試閱旗標是補抓來的（noChapterGate），
    // 解析完成後必須重抓一次才會套用截斷；它不會因購買而變動，不影響原本「購買後不重抓」的用意。
  }, [read_range_end, free_open, purchaseChecked, roleChecked, trialChecked]);

  return (
    <ImageBackground
      fadeDuration={2000}
      style={[styles.container]}
      resizeMode="cover"
      source={
        queryInfo?.imageUrl
          ? {
              uri: queryInfo.imageUrl,
            }
          : null
      }
    >
      <SafeAreaView style={{ flex: 1, position: 'relative' }}>
        <StoryHeader
          // 故事內的故事名稱：優先用 story-list 的 stroy_name（CMS「故事內的故事名稱」欄位），
          // 舊資料無此欄時退回主選單故事名稱 main_menu_name，再退回導覽帶入的 name。
          storyName={storyData?.stroy_name ?? storyData?.main_menu_name ?? name}
          author={author}
          config={queryInfo.config}
          isAutoPlay={isAutoPlay}
          onToggleAutoPlay={() => setIsAutoPlay((v) => !v)}
          onPressTitle={confirmLeave}
        />
        <Pressable
          onPress={_.debounce(() => onPressOption(null), 200)}
          style={{ flex: 1 }}
        >
          <FlatList
            data={story}
            ref={flatlistRef}
            keyExtractor={(item, index) => index.toString()}
            scrollEnabled
            showsVerticalScrollIndicator={false}
            scrollEventThrottle={16}
            onScroll={(e) => {
              // 即時記錄目前捲動位置，供翻頁即存與離開保底存檔寫入（不還原到舊位置覆蓋當下）
              scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
            }}
            // 還原時一次渲染完重建的段落（一場最多幾十段）：內容總高才是實際高度，
            // 不是預設首批 10 段＋其餘段落的估算高度——估得比實際矮時，貼底落點會偏上。
            initialNumToRender={Math.max(10, restoredCountRef.current)}
            // 一律記下實際高度；黏底中：內容尺寸變化（項目掛載、圖片／影片載入撐高）與清單版面變化都重新貼底
            onContentSizeChange={(_w, h) => {
              listContentHeightRef.current = h;
              pinToBottomIfRestoring();
            }}
            onLayout={(e) => {
              listViewportHeightRef.current = e.nativeEvent.layout.height;
              pinToBottomIfRestoring();
            }}
            onScrollBeginDrag={() => {
              // 使用者開始拖曳 → 立即解除黏底，把捲動主導權還給手勢。
              if (restorePinRef.current) releaseRestorePin();
            }}
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              // 夾住到目前資料範圍內，避免用越界索引一再重試而卡死
              const safeIndex = Math.min(Math.max(index, 0), story.length - 1);
              if (safeIndex < 0) return;
              // 失敗代表目標 index 尚未掛載/量測（虛擬化）：先用平均高度估算 offset 推近目標，
              // 讓 FlatList 把遠端項目掛載進來，再重試 scrollToIndex（RN 官方建議作法）。
              flatlistRef.current?.scrollToOffset({
                offset: Math.max(0, (averageItemLength || 0) * safeIndex),
                animated: false,
              });
              setTimeout(() => {
                flatlistRef.current?.scrollToIndex({
                  index: safeIndex,
                  animated: true,
                  viewPosition: 0.5,
                });
              }, 100);
            }}
            renderItem={({ item, index }) =>
              item?.contentPresent === '對話' ? (
                <Chat
                  {...item}
                  textMsg={item.textContent}
                  imgMsg={item.graphy}
                  soundMsg={item.voice}
                  videoMsg={item.video}
                  roleList={queryInfo.role}
                  onPressOption={onPressOption}
                  index={index}
                  roleConf={queryInfo.roleConf}
                  roleFoolproofConf={queryInfo.roleFoolproofConf}
                />
              ) : (
                <Narrator
                  {...item}
                  textMsg={item.textContent}
                  imgMsg={item.graphy}
                  soundMsg={item.voice}
                  videoMsg={item.video}
                  videoDirection={item.videoFormat}
                  index={index}
                  onPressOption={onPressOption}
                  choseRef={choseRef}
                  // 僅「逐段推進新增」的段落可主動播放；「繼續閱讀還原」的歷史段落 autoPlay:false。
                  autoPlay={item.autoPlay === true}
                  // 選項只在目前作用中的最後一段顯示；選完後對應段落 append、此段不再是最後一段
                  // → 選項自動消失。
                  isActive={index === story.length - 1}
                />
              )
            }
          />
        </Pressable>

        {/* 場次切換器（把手樣式）：渲染順序排在 FlatList 之後，確保 Android/iOS 都疊在內容最上層、
            可見且可點。預設 top:0，握把貼齊最頂端、位於 Auto 鈕上方。 */}
        {canSwitchScreening(roleLevel) && screeningList.length > 0 && (
          <ScreeningSwitcher
            sessions={screeningList}
            currentIndex={index.screen}
            onSelect={goToScreening}
          />
        )}

        <Modal
          visible={showPurchaseOverlay}
          transparent
          animationType="fade"
          onRequestClose={dismissPurchaseOverlay}
          onDismiss={onPurchaseOverlayDismiss}
        >
          <Pressable
            style={styles.overlay}
            onPress={dismissPurchaseOverlay}
          >
            <Pressable style={styles.overlayContent} onPress={(e) => e.stopPropagation()}>
              <View style={styles.purchaseButtonWrap}>
                <Pressable
                  style={styles.purchaseButton}
                  onPress={() => closePurchaseOverlayThen(handlePurchaseStory)}
                >
                  <View style={styles.purchaseButtonRow}>
                    <Text style={[styles.purchaseButtonText, { fontSize: ms(24) }]}>
                      {translate('unlock')}
                    </Text>
                    <Image
                      style={[styles.purchaseButtonCoin, { width: ms(27), height: ms(27) }]}
                      source={require('../../assets/coin.png')}
                    />
                    <Text style={[styles.purchaseButtonText, { fontSize: ms(24) }]}>{priceCoins}</Text>
                  </View>
                </Pressable>
              </View>
              <Pressable
                style={styles.closeOverlayButton}
                onPress={dismissPurchaseOverlay}
              >
                <Text style={[styles.closeOverlayButtonText, { fontSize: ms(16) }]}>{translate('close')}</Text>
              </Pressable>
            </Pressable>
          </Pressable>
        </Modal>
      </SafeAreaView>
    </ImageBackground>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingTop: Platform.OS === 'android' ? 10 : 20,
    paddingBottom: 20,
    backgroundColor: colors.dark,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  overlayContent: {
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  purchaseButtonWrap: {
    paddingVertical: 12,
    paddingHorizontal: 24,
  },
  purchaseButton: {
    paddingVertical: 15,
    paddingHorizontal: 24,
    backgroundColor: colors.primary,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  purchaseButtonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  purchaseButtonText: {
    fontSize: 24,
    fontWeight: '600',
    color: '#fff',
  },
  purchaseButtonCoin: {
    width: 27,
    height: 27,
  },
  closeOverlayButton: {
    marginTop: 16,
    paddingVertical: 10,
    paddingHorizontal: 24,
  },
  closeOverlayButtonText: {
    fontSize: 16,
    color: '#fff',
  },
});

export default StoryScreen;
