// app/i18n/iapProductNames.ts
/**
 * 六個金幣包的固定多語系名稱（依 App 語系顯示）。
 *
 * 商店（App Store／Google Play）回傳的名稱語系跟裝置／商店帳號走，不跟 App 語系，
 * 切成英文時仍會看到中文名稱。因此這六個既有商品改由 App 內這張表決定名稱，
 * 商城卡片、交易紀錄、金幣紀錄（儲值／BONUS／退款）一律優先取這裡。
 *
 * 只收這六筆：表外的商品（後台之後新增的品項）照舊依序取 商店名稱 → 後端名稱 → 商品代碼，
 * 新品項仍可免改 code 上架。要改這六筆的名稱或新增語系，直接改下面的表。
 */
import { getCurrentLang, normalizeLang } from './i18n';
import { appStoreSkuToBackendProductId } from '../utils/iosIapSkuMapping';

type LangCode = 'zh-TW' | 'zh-CN' | 'en';

// key：Google Play／後端的 productId（item_001…）。
// App Store 的 item_01… 經 appStoreSkuToBackendProductId 換成同一個 key，兩個平台共用同一組名稱。
const FIXED_PRODUCT_NAMES: Record<string, Record<LangCode, string>> = {
  item_001: { 'zh-TW': '基本入門包', 'zh-CN': '基本入门包', en: 'Starter Pack' },
  item_002: { 'zh-TW': '熱門推薦包', 'zh-CN': '热门推荐包', en: 'Popular Pack' },
  item_003: { 'zh-TW': '高效閱讀包', 'zh-CN': '高效阅读包', en: 'Power Reader Pack' },
  item_004: { 'zh-TW': '文青超值包', 'zh-CN': '文青超值包', en: 'Literary Value Pack' },
  item_005: { 'zh-TW': 'VIP獨享包', 'zh-CN': 'VIP独享包', en: 'VIP Exclusive Pack' },
  item_006: { 'zh-TW': '尊爵贊助包', 'zh-CN': '尊爵赞助包', en: 'Premium Support Pack' },
};

/**
 * 依目前 App 語系取這六個金幣包的固定名稱；不在表內回傳空字串（呼叫端再走商店／後端名稱）。
 * @param productId - 商店 SKU 或後端 productId（item_001 或 item_01 皆可）
 * @param lang - 指定語系；省略時用目前 App 語系
 */
export function getFixedProductName(productId: string, lang?: string): string {
  const id = String(productId ?? '').trim();
  if (!id) return '';
  const names = FIXED_PRODUCT_NAMES[id] ?? FIXED_PRODUCT_NAMES[appStoreSkuToBackendProductId(id)];
  if (!names) return '';
  const code = normalizeLang(lang ?? getCurrentLang()) as LangCode;
  return names[code] ?? names.en;
}
