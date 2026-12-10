// app/store/coinContext.tsx
import React, { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import tokenStorage from '../auth/Storage';
import { getUserCoinBalance } from '../config/userApiClient';

/** 同一時段內重複呼叫 refresh 的最小間隔（ms），避免轉場/連鎖造成重複打 API */
const MIN_REFRESH_INTERVAL_MS = 30_000;

interface CoinContextType {
  coins: number;
  setCoins: (coins: number) => Promise<void>;
  /**
   * 從 API 刷新餘額；force 為 true 時略過短時間防抖（例如 IAP/購買成功後應傳 true）。
   * 回傳刷新後的餘額：被防抖略過時回傳目前持有的值；API 失敗時回傳 null（呼叫端自行退回畫面上的 coins）。
   */
  refreshCoins: (force?: boolean) => Promise<number | null>;
}

const CoinContext = createContext<CoinContextType | undefined>(undefined);

/** 供登出時重置金幣狀態，避免換帳號後仍顯示上一用戶餘額 */
export type CoinResetRef = React.MutableRefObject<(() => void) | null>;

/** 供 Provider 外部（如 token 刷新完成後）觸發刷新金幣用；預設強制刷新（略過防抖） */
export type CoinRefreshRef = React.MutableRefObject<((force?: boolean) => void) | null>;

interface CoinProviderProps {
  children: ReactNode;
  /** 可選：登出時呼叫 ref.current() 可將金幣狀態重置為 0 */
  resetRef?: CoinResetRef;
  /** 可選：token 刷新成功後呼叫 ref.current() 以新 token 立即重抓餘額 */
  refreshRef?: CoinRefreshRef;
}

export function CoinProvider({ children, resetRef, refreshRef }: CoinProviderProps) {
  const [coins, setCoinsState] = useState<number>(0);
  const lastRefreshAt = useRef<number>(0);
  /** 進行中的 API 請求：並發呼叫共用同一個，後到者也等到這次的結果，不會拿到舊值 */
  const inflightRef = useRef<Promise<number | null> | null>(null);
  /** coins 的同步副本：refreshCoins 被防抖略過時要回傳目前的值 */
  const coinsRef = useRef<number>(0);
  useEffect(() => {
    coinsRef.current = coins;
  }, [coins]);

  // 暴露重置函數給外部（登出時呼叫）
  useEffect(() => {
    if (!resetRef) return;
    resetRef.current = () => {
      setCoinsState(0);
      lastRefreshAt.current = 0;
      console.log('[coinContext] 已重置金幣狀態（登出）');
    };
    return () => {
      resetRef.current = null;
    };
  }, [resetRef]);

  // 從 Storage 載入金幣（初始化時使用）
  const loadCoinsFromStorage = useCallback(async () => {
    try {
      const storedCoins = await tokenStorage.getUserCoin();
      setCoinsState(storedCoins ?? 0);
    } catch (error) {
      console.error('載入金幣失敗:', error);
      setCoinsState(0);
    }
  }, []);

  // 從 API 獲取最新的金幣餘額（內部實作）。成功回傳餘額，失敗回傳 null。
  // 並發呼叫共用同一個請求並拿到同一個結果（例如頁面聚焦刷新進行中時按下解鎖）。
  const loadCoinsFromAPI = useCallback((): Promise<number | null> => {
    if (inflightRef.current) return inflightRef.current;
    const request = (async (): Promise<number | null> => {
      try {
        const balance = await getUserCoinBalance();
        // 失敗時 getUserCoinBalance 回傳 null（逾時／401／格式錯誤）。
        // 此時「不更新畫面成 0、也不更新 lastRefreshAt」——讓 30 秒防抖僅在成功後生效，
        // 下一次聚焦／導頁能立即重試（修法 4），避免失敗後被防抖鎖住而卡著舊值。
        if (balance === null) {
          console.warn('[coinContext] 取金幣餘額失敗，保留現有餘額，稍後可立即重試');
          await loadCoinsFromStorage();
          return null;
        }
        setCoinsState(balance);
        coinsRef.current = balance;
        await tokenStorage.setUserCoin(balance);
        lastRefreshAt.current = Date.now();
        console.log('[coinContext] ✓ 從 API 刷新金幣餘額:', balance);
        return balance;
      } catch (error) {
        // 非預期例外同樣不更新 lastRefreshAt，退回本地快取
        console.error('[coinContext] 從 API 獲取金幣餘額失敗:', error);
        await loadCoinsFromStorage();
        return null;
      } finally {
        inflightRef.current = null;
      }
    })();
    inflightRef.current = request;
    return request;
  }, [loadCoinsFromStorage]);

  // 初始化時只從 Storage 載入金幣（快速顯示）
  useEffect(() => {
    loadCoinsFromStorage();
  }, [loadCoinsFromStorage]);

  // 設定金幣（同時更新 Storage）
  const setCoins = useCallback(async (newCoins: number) => {
    try {
      setCoinsState(newCoins);
      await tokenStorage.setUserCoin(newCoins);
    } catch (error) {
      console.error('設定金幣失敗:', error);
    }
  }, []);

  /**
   * 刷新金幣（從 API 重新獲取最新餘額）。
   * 短時間內重複呼叫會略過 API；傳入 force === true 時強制打 API（例如 IAP/購買成功後、解鎖前檢查餘額）。
   */
  const refreshCoins = useCallback(async (force?: boolean): Promise<number | null> => {
    const now = Date.now();
    if (!force && now - lastRefreshAt.current < MIN_REFRESH_INTERVAL_MS) {
      return coinsRef.current;
    }
    return loadCoinsFromAPI();
  }, [loadCoinsFromAPI]);

  // 暴露刷新函數給外部（token 刷新成功後呼叫，用新 token 立即重抓餘額）。
  // 預設 force=true：token 剛換新，應略過 30 秒防抖直接刷新。
  useEffect(() => {
    if (!refreshRef) return;
    refreshRef.current = (force?: boolean) => {
      refreshCoins(force ?? true);
    };
    return () => {
      refreshRef.current = null;
    };
  }, [refreshRef, refreshCoins]);

  return (
    <CoinContext.Provider value={{ coins, setCoins, refreshCoins }}>
      {children}
    </CoinContext.Provider>
  );
}

export function useCoins(): CoinContextType {
  const context = useContext(CoinContext);
  if (context === undefined) {
    throw new Error('useCoins must be used within a CoinProvider');
  }
  return context;
}

