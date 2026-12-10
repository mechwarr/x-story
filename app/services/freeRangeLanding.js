// 未持有付費書時的「免費範圍落點」：繼續觀看／再次回味的守門（Book.canContinueOwned）與
// 故事頁「閱讀中被收回、停在付費範圍」共用。
//
// 規則（2026-12-10 確認）：未持有時不再擋下回首頁，而是導到免費範圍：
//  1. 本書「最後的免費範圍位置」（FREE_SPOT_STORE 紀錄）依後端現況仍免費 → 回到那一句。
//  2. 沒有該紀錄，或它已不在免費範圍 → 免費範圍最前面：
//     分章節書＝依章節順序（本書語系）第一個有試閱的章節第 01 場第一句；不分章節書＝本書第 01 場第一句。
//  3. 本書完全沒有免費範圍 → 'none'（呼叫端提示「尚未設置免費範圍場次位置」後回首頁）。
// 試閱設定一律即時查後端現況（存檔裡的是存檔當下的快照）；查不到 → 'error'。
// 主紀錄（continueStory）一律不動：故事頁的 paidProgressRef 會保護停在付費範圍的那筆，
// 取回權限後照舊從那裡接回。
import axios from 'axios';
import apiclient, { bookDataBaseUrl } from '../config/apiClient';
import storage from '../storage/storage';
import { matchesBookLang } from '../i18n/i18n';
import { sortChaptersByOrder } from '../utils/chapterOrder';

// 最後的免費範圍位置：每本書一筆 { storyId, chapterId, read_range_end, free_open, cachedIndex }，
// 與 continueStory 同樣依帳號命名空間、登出保留（見 storage READING_KEY_PREFIXES）。
// 由故事頁在「讀到免費範圍內的一句」時寫入；讀到付費範圍不動，保留最後一次免費位置。
export const FREE_SPOT_STORE = 'freeSpotStory';

const TRIAL_FETCH_TIMEOUT_MS = 10000;

// 一列試閱設定（chapter 表的 free_open，或 nochapter 表的 read_free）。
const freeOpenOf = (row) => row?.read_free ?? row?.free_open;

const rangeEndOf = (row) => {
  const n = Number(row?.read_range_end);
  return Number.isFinite(n) ? n : 0;
};

// 這一列有沒有免費範圍：開放試閱且有設試閱長度。
export const rowHasFreeRange = (row) => freeOpenOf(row) === '開放' && rangeEndOf(row) > 0;

// 這一列的第 screen 場（0 起算）是否免費：read_range_end = 4 代表可讀 screen 0~3。
export const isRowFreeAt = (row, screen) => {
  const s = Number(screen);
  return Number.isFinite(s) && rowHasFreeRange(row) && s < rangeEndOf(row);
};

// 取本書的試閱設定列（後端現況）：分章節書回 chapter 表整份，不分章節書回 nochapter 表本書那一列。
const fetchChapterRows = async (storyId) => {
  const res = await axios.get(`${apiclient.currentBaseUrl()}api/v1/admin/chapter/${storyId}`, {
    timeout: TRIAL_FETCH_TIMEOUT_MS,
  });
  return Array.isArray(res?.data) ? res.data : [];
};

const fetchNochapterRow = async (storyId) => {
  // 本表僅有 All 端點可用（/nochapter/{storyid} 目前回 404），故抓全表再比對 storyid。
  const res = await axios.get(bookDataBaseUrl + 'api/v1/admin/nochapter', {
    timeout: TRIAL_FETCH_TIMEOUT_MS,
  });
  return (Array.isArray(res?.data) ? res.data : []).find(
    (e) => Number(e?.storyid) === Number(storyId)
  );
};

// 某位置（章節 id＋場次索引）現在是否在免費範圍。
// 回傳 true／false（不在，或試閱已關閉、章節已不存在）／null（試閱設定查不到，狀態未知）。
export const isSpotFreeNow = async ({ storyId, isChapterBook, chapterId, screen }) => {
  if (!Number.isFinite(Number(screen))) return false;
  if (isChapterBook && chapterId == null) return false;
  try {
    const row = isChapterBook
      ? (await fetchChapterRows(storyId)).find((c) => Number(c?.id) === Number(chapterId))
      : await fetchNochapterRow(storyId);
    if (!row) return false;
    const free = isRowFreeAt(row, screen);
    console.log('[freeRange] 試閱範圍比對 →', {
      storyId, chapterId, screen, free_open: freeOpenOf(row), read_range_end: row.read_range_end, free,
    });
    return free;
  } catch (e) {
    console.warn('[freeRange] 試閱設定現況取不到:', e?.message ?? e);
    return null;
  }
};

// 解析免費範圍落點。回傳：
//  { status: 'spot', source: 'lastFree' | 'start', params } → params 為 STORY 的 route params
//  { status: 'none' }  → 本書沒有任何免費範圍
//  { status: 'error' } → 試閱設定查不到
export const resolveFreeRangeLanding = async ({ storyId, storyData, nochapter, name, author }) => {
  const isChapterBook = storyData?.chapter_type === '章節';
  const base = { storyId, name, author, storyData, nochapter };
  const toParams = (row, extra) => ({
    ...base,
    chapterId: row?.id,
    read_range_end: row?.read_range_end,
    free_open: freeOpenOf(row),
    ...extra,
  });

  let rows;
  try {
    rows = isChapterBook ? await fetchChapterRows(storyId) : [await fetchNochapterRow(storyId)];
  } catch (e) {
    console.warn('[freeRange] 試閱設定現況取不到，無法決定免費落點:', e?.message ?? e);
    return { status: 'error' };
  }
  rows = rows.filter(Boolean);

  // 1) 最後的免費範圍位置
  const spots = (await storage.getStorys(FREE_SPOT_STORE)) ?? [];
  const spot = spots.find((r) => Number(r?.storyId) === Number(storyId));
  if (spot?.cachedIndex) {
    const row = isChapterBook
      ? rows.find((c) => Number(c?.id) === Number(spot.chapterId))
      : rows[0];
    if (row && isRowFreeAt(row, spot.cachedIndex.screen)) {
      console.log('[freeRange] 導向最後的免費範圍位置 →', { chapterId: row.id, ...spot.cachedIndex });
      return {
        status: 'spot',
        source: 'lastFree',
        params: toParams(row, { cachedIndex: spot.cachedIndex }),
      };
    }
    console.log('[freeRange] 最後的免費範圍位置已不在免費範圍，改從免費範圍最前面開始：', spot.cachedIndex);
  }

  // 2) 免費範圍最前面：章節依本書語系過濾並依章節順序（與章節列表相同）
  const ordered = isChapterBook
    ? sortChaptersByOrder(rows.filter((c) => matchesBookLang(c?.lang, storyData?.lang)))
    : rows;
  const first = ordered.find(rowHasFreeRange);
  if (first) {
    console.log('[freeRange] 導向免費範圍最前面 → 章節', first.id, '第 01 場');
    // 不帶 cachedIndex：與「從頭開始」相同，從該章第一場第一句起讀
    return { status: 'spot', source: 'start', params: toParams(first) };
  }

  // 3) 沒有任何免費範圍
  console.log('[freeRange] 本書沒有設置免費範圍：', storyId);
  return { status: 'none' };
};
