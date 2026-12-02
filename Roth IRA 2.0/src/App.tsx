/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Info, X, CheckCircle2 } from 'lucide-react';
import { cn, localIsoDate, parseDay } from './lib/utils';
import {
  PortfolioData,
  StockHolding,
  WatchlistItem,
  StockAnalysis,
  MarketSuggestion,
  NewsItem,
  UserSettings,
  Transaction
} from './types';
import {
  analyzePortfolio,
  getMarketSuggestions,
  analyzeWatchlistStock,
  getStockNews,
  getStockPriceHistory,
  getQuote,
  getTechnicals,
  getAiStatus,
  getLiveQuotes
} from './services/openaiService';
import { TechnicalSnapshot } from './lib/indicators';
import { auditRisk, DEFAULT_RISK_THRESHOLD } from './lib/portfolioMath';
import { isFund } from './lib/funds';
import { normalizeAnalysis } from './lib/aiResponses';
import { LIVE_REFRESH_MS, LiveQuote, MarketSession, isMarketOpen, newestTime } from './lib/liveQuotes';
import type { PriceFreshness } from './components/ui/PriceStatus';
import { applyTransaction, isValidTransaction, reconcile, replayTransactions, sharesHeld, transactionLabel } from './lib/transactions';
import { contributionBasis, contributionYears, summarizeContributions } from './lib/contributions';
import { AppHeader, type Tab } from './components/layout/AppHeader';
import { HomeScreen } from './components/home/HomeScreen';
import { StockScreen, type StockChartMode } from './components/stock/StockScreen';
import { PortfolioScreen } from './components/portfolio/PortfolioScreen';
import { WatchlistScreen } from './components/watchlist/WatchlistScreen';
import { ActivityScreen } from './components/activity/ActivityScreen';
import { DiscoverScreen } from './components/discover/DiscoverScreen';
import { NEWS_SOURCES, SettingsScreen } from './components/settings/SettingsScreen';
import { PracticeScreen } from './components/practice/PracticeScreen';
import { ChartsScreen } from './components/charts/ChartsScreen';
import { OnboardingScreen } from './components/onboarding/OnboardingScreen';
import { levelLabel } from './lib/level';

/** 'BOTH' (line over candles) was an option on the old stock page; it now shows as candles. */
type ChartMode = 'LINE' | 'CANDLES' | 'BOTH';

/**
 * Reserved cache key for the market-wide news feed. The watchlist and the
 * dashboard both pull news, and without a distinct key the general feed would
 * be cached under a ticker and then served back as that ticker's news.
 */
const GENERAL_NEWS_KEY = '__MARKET__';

const MARKET_INDICES = [
  { key: 'S&P 500', symbol: 'SPY' },
  { key: 'Nasdaq', symbol: 'QQQ' },
  { key: 'Dow', symbol: 'DIA' },
];

const defaultSettings: UserSettings = {
  accountType: 'BROKERAGE',
  currency: 'USD',
  dateFormat: 'MM/DD/YYYY',
  investmentHorizon: 'LONG_TERM',
  preferredNewsSources: [],
  themeMode: 'DARK',
  catchUpEligible: false,
  contributionLimitOverrides: {},
};

/** The currencies Settings offers. */
const CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD'];

const normalizeSettings = (raw: unknown): UserSettings => {
  if (!raw || typeof raw !== 'object') return defaultSettings;

  const candidate = raw as Partial<UserSettings>;
  return {
    ...defaultSettings,
    ...candidate,
    // An unknown currency code makes every price on every screen throw.
    currency: CURRENCIES.includes(candidate.currency as string) ? candidate.currency! : defaultSettings.currency,
    dateFormat: (['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'] as const).includes(candidate.dateFormat as never)
      ? candidate.dateFormat!
      : defaultSettings.dateFormat,
    investmentHorizon: (['LONG_TERM', 'SHORT_TERM', 'BOTH'] as const).includes(candidate.investmentHorizon as never)
      ? candidate.investmentHorizon!
      : defaultSettings.investmentHorizon,
    // Settings saved before account types existed came from the Roth-only
    // version of the app, so those accounts are Roth IRAs.
    accountType: candidate.accountType === 'BROKERAGE' ? 'BROKERAGE' : 'ROTH_IRA',
    // Anything but a known level stays unset, so onboarding asks the question.
    experienceLevel: (['BEGINNER', 'INTERMEDIATE', 'ADVANCED'] as const).includes(candidate.experienceLevel as never)
      ? candidate.experienceLevel
      : undefined,
    // Only sources Settings still offers, so none is hidden where it can't be turned off.
    preferredNewsSources: Array.isArray(candidate.preferredNewsSources)
      ? candidate.preferredNewsSources.filter(source => NEWS_SOURCES.includes(source))
      : [],
    themeMode: candidate.themeMode === 'LIGHT' ? 'LIGHT' : 'DARK',
    catchUpEligible: candidate.catchUpEligible === true,
    // Settings saved before contribution tracking existed have no overrides.
    contributionLimitOverrides:
      candidate.contributionLimitOverrides && typeof candidate.contributionLimitOverrides === 'object'
        ? candidate.contributionLimitOverrides
        : {},
  };
};

/**
 * Read a saved value, falling back when it is missing, unreadable or the wrong
 * shape. A corrupt entry would otherwise throw during the first render and
 * leave a blank page.
 */
const readStored = <T,>(key: string, fallback: T, isValid: (value: any) => boolean): T => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return isValid(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
};

/** Saved AI research older than this is dropped rather than shown as current. */
const ANALYSIS_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** Stable id for a new transaction. */
const createTransactionId = () =>
  `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export default function App() {

  const [portfolio, setPortfolio] = useState<PortfolioData>(() => {
    const saved = readStored<PortfolioData>('roth_ira_portfolio', { cashBalance: 0, holdings: [] },
      value => value && Array.isArray(value.holdings));
    return {
      cashBalance: Number.isFinite(saved.cashBalance) ? saved.cashBalance : 0,
      holdings: saved.holdings
        .filter(h => h && typeof h.symbol === 'string' && Number.isFinite(h.shares))
        .map(h => ({
          ...h,
          symbol: h.symbol.trim().toUpperCase(),
          averagePrice: Number.isFinite(h.averagePrice) ? h.averagePrice : 0,
        })),
    };
  });

  const [watchlist, setWatchlist] = useState<WatchlistItem[]>(() =>
    readStored<WatchlistItem[]>('roth_ira_watchlist', [], Array.isArray)
      .filter(item => item && typeof item.symbol === 'string')
      .map(item => ({ ...item, symbol: item.symbol.trim().toUpperCase() })));

  const [transactions, setTransactions] = useState<Transaction[]>(() =>
    readStored<Transaction[]>('roth_ira_transactions', [], Array.isArray).filter(isValidTransaction));

  const [selectedTaxYear, setSelectedTaxYear] = useState(() => new Date().getFullYear());

  // Each analysis is a paid AI call, so results are kept for a week instead of
  // being requested again on every visit.
  const [analyses, setAnalyses] = useState<Record<string, StockAnalysis>>(() => {
    try {
      const saved: Record<string, unknown> = JSON.parse(localStorage.getItem('roth_ira_analyses') || '{}');
      const cutoff = Date.now() - ANALYSIS_MAX_AGE_MS;
      const kept: Record<string, StockAnalysis> = {};
      Object.entries(saved).forEach(([symbol, value]) => {
        const analysis = normalizeAnalysis(value, symbol);
        if (analysis?.analyzedAt && Date.parse(analysis.analyzedAt) > cutoff) kept[symbol] = analysis;
      });
      return kept;
    } catch {
      return {};
    }
  });
  const [suggestions, setSuggestions] = useState<MarketSuggestion[]>([]);
  const [chartMode, setChartMode] = useState<Record<string, ChartMode>>(() =>
    readStored('roth_ira_chart_mode', {}, value => value && typeof value === 'object' && !Array.isArray(value)));
  const [settings, setSettings] = useState<UserSettings>(() =>
    normalizeSettings(readStored('roth_ira_settings', null, () => true)));
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  /** Symbol whose AI research the stock page is waiting on. */
  const [analyzingSymbol, setAnalyzingSymbol] = useState<string | null>(null);
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [generalNews, setGeneralNews] = useState<NewsItem[]>([]);
  const [loadingGeneralNews, setLoadingGeneralNews] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>('home');

  // Alert states
  const [notifications, setNotifications] = useState<{id: string, message: string, type: 'success'|'info'}[]>([]);
  const [isCheckingAlerts, setIsCheckingAlerts] = useState(false);
  const [currentPrices, setCurrentPrices] = useState<Record<string, number>>({});
  /** Prior session's close per symbol, for "today" changes. */
  const [previousCloses, setPreviousCloses] = useState<Record<string, number>>({});
  /** Latest prices from the fast refresh, with when each is from. */
  const [liveQuotes, setLiveQuotes] = useState<Record<string, LiveQuote>>({});
  const [marketSession, setMarketSession] = useState<MarketSession | null>(null);
  const [marketOpen, setMarketOpen] = useState(false);
  /** Fast refreshes in a row that got nothing back. */
  const [liveFailures, setLiveFailures] = useState(0);
  /** What each quote said the symbol is, where it said: true for a fund. */
  const [quotedAsFund, setQuotedAsFund] = useState<Record<string, boolean>>({});
  const [isUpdatingPrices, setIsUpdatingPrices] = useState(false);

  // Form states
  const [marketSnapshot, setMarketSnapshot] = useState<Record<string, { value: number; change: number; changePercent: number }>>({});

  // Measured technical indicators, computed locally from OHLCV bars.
  const [technicals, setTechnicals] = useState<Record<string, TechnicalSnapshot>>({});
  const [loadingTechnicals, setLoadingTechnicals] = useState<Record<string, boolean>>({});

  // Position sizing calculator inputs (Holdings tab).
  const [sizerSymbol, setSizerSymbol] = useState('');
  const [sizerConfidence, setSizerConfidence] = useState(0.65);

  // Memoized so it is referentially stable — this feeds effect dependency
  // arrays, and a fresh array every render would re-run them on every render.
  const trackedSymbols = useMemo(
    () => Array.from(
      new Set([
        ...portfolio.holdings.map(h => h.symbol.trim().toUpperCase()),
        ...watchlist.map(w => w.symbol.trim().toUpperCase()),
      ].filter(Boolean)),
    ),
    [portfolio.holdings, watchlist],
  );

  const [detailedSymbol, setDetailedSymbol] = useState<string>(() => {
    return portfolio.holdings[0]?.symbol?.trim().toUpperCase()
      || watchlist[0]?.symbol?.trim().toUpperCase()
      || 'AAPL';
  });
  /** The Charts tab's symbol; it starts on whatever stock was last opened. */
  const [chartSymbol, setChartSymbol] = useState(detailedSymbol);
  const priceRefreshKey = trackedSymbols.join('|');

  // Same guard for indicator fetches: a symbol with too little history never
  // lands in `technicals`, so without this it would be re-fetched every render.
  const attemptedTechnicals = useRef<Set<string>>(new Set());

  useEffect(() => {
    localStorage.setItem('roth_ira_portfolio', JSON.stringify(portfolio));
  }, [portfolio]);

  useEffect(() => {
    localStorage.setItem('roth_ira_watchlist', JSON.stringify(watchlist));
  }, [watchlist]);

  useEffect(() => {
    localStorage.setItem('roth_ira_transactions', JSON.stringify(transactions));
  }, [transactions]);

  useEffect(() => {
    localStorage.setItem('roth_ira_settings', JSON.stringify(settings));
  }, [settings]);

  useEffect(() => {
    const root = document.documentElement;
    // data-theme selects the token set in index.css.
    root.dataset.theme = settings.themeMode === 'DARK' ? 'dark' : 'light';
  }, [settings.themeMode]);

  useEffect(() => {
    localStorage.setItem('roth_ira_chart_mode', JSON.stringify(chartMode));
  }, [chartMode]);

  useEffect(() => {
    let cancelled = false;

    const loadMarketSnapshot = async () => {
      try {
        const results = await Promise.all(MARKET_INDICES.map(async ({ key, symbol }) => {
          const history = await getStockPriceHistory(symbol, '5D');
          const latest = history[history.length - 1]?.close ?? history[history.length - 1]?.price ?? 0;
          const previous = history.length > 1 ? (history[history.length - 2].close ?? history[history.length - 2].price) : latest;
          const change = latest - previous;
          const changePercent = previous > 0 ? (change / previous) * 100 : 0;
          return [key, { value: latest, change, changePercent }] as const;
        }));

        if (!cancelled) {
          setMarketSnapshot(Object.fromEntries(results));
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to load market snapshot', error);
        }
      }
    };

    loadMarketSnapshot();

    return () => {
      cancelled = true;
    };
  }, []);

  const fetchGeneralNews = async () => {
    setLoadingGeneralNews(true);
    try {
      const data = await getStockNews(GENERAL_NEWS_KEY, settings, true);
      setGeneralNews(data);
    } catch (error) {
      console.error("Failed to fetch general news", error);
      addNotification('Couldn’t load market news. Check your connection and try refreshing.', 'info');
    } finally {
      setLoadingGeneralNews(false);
    }
  };

  useEffect(() => {
    fetchGeneralNews();
  }, [settings.preferredNewsSources]);

  useEffect(() => {
    try {
      localStorage.setItem('roth_ira_analyses', JSON.stringify(analyses));
    } catch {
      // Storage full or blocked: research still shows, it just isn't kept.
    }
  }, [analyses]);

  // Measured indicators for every tracked symbol. Independent of the AI path —
  // these work with no API key at all.
  useEffect(() => {
    if (trackedSymbols.length === 0) return;

    const missing = trackedSymbols.filter(
      symbol => !technicals[symbol] && !attemptedTechnicals.current.has(symbol),
    );
    if (missing.length === 0) return;

    missing.forEach(symbol => attemptedTechnicals.current.add(symbol));

    // No cancellation: results are per symbol and stay valid after a re-run.
    // Discarding them stranded those symbols, because `attemptedTechnicals`
    // stops the next run from fetching them again — which happened on every
    // mount under StrictMode, leaving the indicators "computing" forever.
    setLoadingTechnicals(prev => {
      const next = { ...prev };
      missing.forEach(symbol => { next[symbol] = true; });
      return next;
    });

    (async () => {
      const results = await Promise.all(
        missing.map(async (symbol) => {
          try {
            return { symbol, snapshot: await getTechnicals(symbol) };
          } catch (error) {
            console.error(`Failed to compute indicators for ${symbol}`, error);
            return { symbol, snapshot: null };
          }
        }),
      );

      setTechnicals(prev => {
        const next = { ...prev };
        results.forEach(({ symbol, snapshot }) => {
          if (snapshot) next[symbol] = snapshot;
        });
        return next;
      });
      setLoadingTechnicals(prev => {
        const next = { ...prev };
        results.forEach(({ symbol }) => { delete next[symbol]; });
        return next;
      });
    })();
  }, [trackedSymbols, technicals]);

  const addNotification = (message: string, type: 'success'|'info' = 'info') => {
    const id = Math.random().toString(36).substring(2, 9);
    setNotifications(prev => [...prev, { id, message, type }]);
    setTimeout(() => {
      setNotifications(prev => prev.filter(n => n.id !== id));
    }, 5000);
  };

  const getErrorMessage = (error: unknown, fallback: string) => {
    if (error instanceof Error && error.message) return error.message;
    if (typeof error === 'string' && error.trim()) return error;
    return fallback;
  };

  // AI buttons appear only once the server confirms it has a key, so a site
  // without one never offers a button that can only fail.
  const [isAiConfigured, setIsAiConfigured] = useState(false);
  useEffect(() => {
    getAiStatus().then(setIsAiConfigured);
  }, []);

  /**
   * Fire notifications for any alert whose target the given prices have crossed.
   * Returns how many fired so callers can report "nothing triggered".
   *
   * A symbol only alerts once per crossing: `lastAlertedAt` is stamped when it
   * fires and cleared when price moves back to the other side of the target.
   * Without that, a five-minute refresh would re-notify forever.
   */
  const targetCrossed = (item: WatchlistItem, price: number) =>
    item.alertDirection === 'BELOW' ? price <= item.targetPrice! : price >= item.targetPrice!;

  // Refreshes overlap now that they're frequent, and one that started before an
  // alert fired would otherwise act on the watchlist from before it fired.
  const watchlistRef = useRef(watchlist);
  watchlistRef.current = watchlist;

  const evaluateAlerts = (prices: Record<string, number>): number => {
    const fired = new Set<string>();
    const rearmed = new Set<string>();

    watchlistRef.current.forEach(item => {
      if (!item.targetPrice) return;
      const price = prices[item.symbol];
      if (!Number.isFinite(price) || price <= 0) return;

      const crossed = targetCrossed(item, price);

      if (crossed && !item.lastAlertedAt) {
        addNotification(
          item.alertDirection === 'BELOW'
            ? `${item.symbol} dropped to ${formatCurrency(price)}, below your ${formatCurrency(item.targetPrice)} target.`
            : `${item.symbol} reached ${formatCurrency(price)}, above your ${formatCurrency(item.targetPrice)} target.`,
          'success',
        );
        fired.add(item.symbol);
      } else if (!crossed && item.lastAlertedAt) {
        // Back on the other side — re-arm so the next crossing notifies again.
        rearmed.add(item.symbol);
      }
    });

    if (fired.size > 0 || rearmed.size > 0) {
      const firedAt = new Date().toISOString();
      const mark = (items: WatchlistItem[]) => items.map(item =>
        fired.has(item.symbol) ? { ...item, lastAlertedAt: firedAt }
          : rearmed.has(item.symbol) ? { ...item, lastAlertedAt: undefined }
            : item);
      watchlistRef.current = mark(watchlistRef.current);
      setWatchlist(mark);
    }

    return fired.size;
  };

  const checkWatchlistAlerts = async () => {
    const itemsWithAlerts = watchlist.filter(item => item.targetPrice);
    if (itemsWithAlerts.length === 0) {
      addNotification('No active alerts to check.', 'info');
      return;
    }

    setIsCheckingAlerts(true);
    try {
      const { prices, previous } = await fetchQuotes(itemsWithAlerts.map(item => item.symbol));
      setCurrentPrices(prev => ({ ...prev, ...prices }));
      setPreviousCloses(prev => ({ ...prev, ...previous }));

      if (evaluateAlerts(prices) === 0) {
        // One already past its target has fired before and won't again until the
        // price comes back, but "not reached" would be untrue.
        const alreadyPast = itemsWithAlerts.filter(item => item.lastAlertedAt && prices[item.symbol] > 0 && targetCrossed(item, prices[item.symbol]));
        addNotification(
          alreadyPast.length > 0
            ? `Past target: ${alreadyPast.map(item => item.symbol).join(', ')}. You were already notified; it re-arms when the price comes back.`
            : `Checked ${itemsWithAlerts.length} ${itemsWithAlerts.length === 1 ? 'alert' : 'alerts'}. No targets reached yet.`,
          'info',
        );
      }
    } finally {
      setIsCheckingAlerts(false);
    }
  };

  /** Fetch quotes for a list of symbols, skipping any that fail. */
  const fetchQuotes = async (symbols: string[]) => {
    const unique = Array.from(new Set(symbols.map(s => s.trim().toUpperCase()).filter(Boolean)));
    const prices: Record<string, number> = {};
    const previous: Record<string, number> = {};
    const funds: Record<string, boolean> = {};

    await Promise.all(unique.map(async (symbol) => {
      const quote = await getQuote(symbol);
      if (!quote) {
        console.error(`Failed to fetch a quote for ${symbol}`);
        return;
      }
      prices[symbol] = quote.price;
      if (quote.previousClose) previous[symbol] = quote.previousClose;
      if (quote.isFund !== undefined) funds[symbol] = quote.isFund;
    }));

    setQuotedAsFund(prev => ({ ...prev, ...funds }));
    return { prices, previous };
  };

  const updateAllPrices = async (showNotification = true) => {
    const indexSymbols = MARKET_INDICES.map(index => index.symbol);
    if (trackedSymbols.length === 0) {
      // Nothing tracked: the timed refresh still keeps the indexes (Home's strip,
      // Charts' market list) current. A button press has nothing to report.
      if (showNotification) return;
      const { prices, previous } = await fetchQuotes(indexSymbols);
      setCurrentPrices(prev => ({ ...prev, ...prices }));
      setPreviousCloses(prev => ({ ...prev, ...previous }));
      return;
    }

    setIsUpdatingPrices(true);
    try {
      const { prices: fetched, previous } = await fetchQuotes([...trackedSymbols, ...indexSymbols]);
      // The indexes ride along for display; the count and alerts are about your stocks.
      const prices = Object.fromEntries(Object.entries(fetched).filter(([symbol]) => trackedSymbols.includes(symbol)));
      setCurrentPrices(prev => ({ ...prev, ...fetched }));
      setPreviousCloses(prev => ({ ...prev, ...previous }));

      // Every refresh is also an alert check — otherwise a target could be hit
      // and cleared between two manual presses of "Check Alerts".
      evaluateAlerts(prices);

      const updatedCount = Object.keys(prices).length;
      if (showNotification) {
        addNotification(
          updatedCount > 0
            ? `Updated prices for ${updatedCount} ${updatedCount === 1 ? 'asset' : 'assets'}.`
            : 'Could not update any prices at this time.',
          updatedCount > 0 ? 'success' : 'info',
        );
      }
    } catch (error) {
      console.error("Failed to update prices", error);
      if (showNotification) {
        addNotification('Failed to update prices.', 'info');
      }
    } finally {
      setIsUpdatingPrices(false);
    }
  };

  /**
   * One fast refresh. Prices flow into everything already derived from them
   * (values, weights, gains, alerts), so each screen just shows the new numbers.
   */
  const refreshLivePrices = async () => {
    const symbols = Array.from(new Set([
      ...trackedSymbols,
      ...MARKET_INDICES.map(index => index.symbol),
      ...(activeTab === 'detailed' ? [detailedSymbol] : []),
      ...(activeTab === 'charts' ? [chartSymbol] : []),
    ]));
    const live = await getLiveQuotes(symbols);
    const received = Object.keys(live);
    setLiveFailures(count => (received.length > 0 ? 0 : count + 1));
    if (received.length === 0) return;

    const prices: Record<string, number> = {};
    const previous: Record<string, number> = {};
    received.forEach(symbol => {
      prices[symbol] = live[symbol].price;
      if (live[symbol].previousClose) previous[symbol] = live[symbol].previousClose!;
    });
    setLiveQuotes(prev => ({ ...prev, ...live }));
    setCurrentPrices(prev => ({ ...prev, ...prices }));
    setPreviousCloses(prev => ({ ...prev, ...previous }));
    setMarketSnapshot(prev => {
      const next = { ...prev };
      MARKET_INDICES.forEach(({ key, symbol }) => {
        const quote = live[symbol];
        if (!quote?.previousClose) return;
        const change = quote.price - quote.previousClose;
        next[key] = { value: quote.price, change, changePercent: (change / quote.previousClose) * 100 };
      });
      return next;
    });
    evaluateAlerts(prices);
  };

  const refreshLivePricesRef = useRef(refreshLivePrices);
  refreshLivePricesRef.current = refreshLivePrices;
  const marketSessionRef = useRef(marketSession);
  marketSessionRef.current = marketSession;

  // Today's trading hours, rechecked so an app left open picks up the next session.
  useEffect(() => {
    const load = () => getQuote('SPY').then(quote => { if (quote?.session) setMarketSession(quote.session); });
    load();
    const interval = setInterval(load, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  // The fast refresh: only while the market is open and someone can see the page.
  // Outside those times prices aren't moving, or nobody is looking at them.
  useEffect(() => {
    let inFlight = false;
    const tick = async () => {
      const open = isMarketOpen(marketSessionRef.current, Date.now());
      setMarketOpen(open);
      if (!open) setLiveFailures(0);
      if (!open || document.hidden || inFlight) return;
      inFlight = true;
      try {
        await refreshLivePricesRef.current();
      } finally {
        inFlight = false;
      }
    };
    tick();
    const interval = setInterval(tick, LIVE_REFRESH_MS);
    // Coming back to the tab shouldn't mean waiting up to 15 seconds for new prices.
    const onVisible = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [marketSession]);

  const priceStatus: PriceFreshness = {
    marketOpen,
    asOf: marketOpen ? newestTime(liveQuotes) : null,
    stale: marketOpen && liveFailures >= 2,
  };

  // The timer below outlives renders, so it calls through a ref. Calling the
  // function it captured would check alerts against the watchlist as it was
  // when the timer started: alerts set later never fired, and one that fired
  // kept firing every five minutes because it never saw `lastAlertedAt`.
  const updateAllPricesRef = useRef(updateAllPrices);
  updateAllPricesRef.current = updateAllPrices;

  // Auto-fetch prices periodically and on mount
  useEffect(() => {
    updateAllPricesRef.current(false);
    const interval = setInterval(() => {
      updateAllPricesRef.current(false);
    }, 5 * 60 * 1000); // Every 5 minutes
    return () => clearInterval(interval);
  }, [priceRefreshKey]);

  const handleSaveAlert = (symbol: string, price: number, direction: 'ABOVE' | 'BELOW') => {
    setWatchlist(prev => prev.map(item =>
      item.symbol === symbol
        // Clearing lastAlertedAt re-arms the alert against the new target.
        ? { ...item, targetPrice: price, alertDirection: direction, lastAlertedAt: undefined }
        : item
    ));
    addNotification(`Alert set for ${symbol} at ${formatCurrency(price)}`, 'success');
  };

  const handleRemoveAlert = (symbol: string) => {
    setWatchlist(prev => prev.map(item => {
      if (item.symbol === symbol) {
        const { targetPrice, alertDirection, lastAlertedAt, ...rest } = item;
        return rest;
      }
      return item;
    }));
    addNotification(`Alert removed for ${symbol}`, 'info');
  };

  const formatCurrency = (amount: number) => {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: settings.currency,
    }).format(amount);
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return 'N/A';
    // A bare 'YYYY-MM-DD' is a calendar day, not an instant: parsing it with
    // `new Date` reads UTC midnight, which displays as the previous day in US
    // time zones. Timestamps (news, watchlist adds) stay local-time instants.
    const date = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? parseDay(dateStr) : new Date(dateStr);
    if (Number.isNaN(date.getTime())) return 'N/A';
    if (settings.dateFormat === 'MM/DD/YYYY') return `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;
    if (settings.dateFormat === 'DD/MM/YYYY') return `${date.getDate()}/${date.getMonth() + 1}/${date.getFullYear()}`;
    return localIsoDate(date);
  };

  const handleAddHolding = (holding: StockHolding) => {
    setPortfolio(prev => ({ ...prev, holdings: [...prev.holdings, holding] }));
    addNotification(`Added ${holding.shares} ${holding.symbol} to your holdings.`, 'success');
  };

  const handleRemoveHolding = (index: number) => {
    const holding = portfolio.holdings[index];
    if (holding && !window.confirm(`Remove ${holding.shares} ${holding.symbol} from your holdings? This can’t be undone.`)) return;
    setPortfolio(prev => ({
      ...prev,
      holdings: prev.holdings.filter((_, i) => i !== index)
    }));
  };

  const handleAddWatchlist = (rawSymbol: string) => {
    // AI suggestions arrive as the model wrote them; " aapl" and "AAPL" are one stock.
    const symbol = rawSymbol.trim().toUpperCase();
    if (!symbol) return;
    if (watchlist.some(item => item.symbol === symbol)) {
      addNotification(`${symbol} is already on your watchlist.`, 'info');
      return;
    }

    setWatchlist(prev => [...prev, { symbol, addedAt: new Date().toISOString() }]);
    addNotification(`Added ${symbol} to your watchlist.`, 'success');
  };

  const handleRemoveWatchlist = (symbol: string) => {
    setWatchlist(prev => prev.filter(item => item.symbol !== symbol));
    attemptedTechnicals.current.delete(symbol);
  };

  const handleToggleWatchlist = (symbol: string) => {
    if (watchlist.some(item => item.symbol === symbol)) {
      handleRemoveWatchlist(symbol);
      addNotification(`Removed ${symbol} from your watchlist.`, 'info');
    } else {
      handleAddWatchlist(symbol);
    }
  };

  /** AI research for one symbol, only ever on request (stock page or watchlist). */
  const requestStockAnalysis = async (symbol: string) => {
    setAnalyzingSymbol(symbol);
    try {
      const analysis = await analyzeWatchlistStock(symbol, settings);
      setAnalyses(prev => ({ ...prev, [symbol]: { ...analysis, analyzedAt: new Date().toISOString() } }));
    } catch (error) {
      console.error(`Failed to analyze ${symbol}`, error);
      addNotification(getErrorMessage(error, `AI research for ${symbol} failed.`), 'info');
    } finally {
      setAnalyzingSymbol(prev => (prev === symbol ? null : prev));
    }
  };

  const runPortfolioAnalysis = async () => {
    if (portfolio.holdings.length === 0) return;
    setIsAnalyzing(true);
    try {
      const results = await analyzePortfolio(portfolio.holdings, settings);
      const analyzedAt = new Date().toISOString();
      const analysisMap: Record<string, StockAnalysis> = {};
      results.forEach(res => {
        analysisMap[res.symbol] = { ...res, analyzedAt };
      });
      setAnalyses(prev => ({ ...prev, ...analysisMap }));
    } catch (error) {
      console.error("Analysis failed", error);
      addNotification(getErrorMessage(error, 'Portfolio analysis failed.'), 'info');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const fetchSuggestions = async () => {
    setIsSuggesting(true);
    try {
      const data = await getMarketSuggestions(settings);
      setSuggestions(data);
    } catch (error) {
      console.error("Failed to get suggestions", error);
      addNotification(getErrorMessage(error, 'Failed to get market suggestions.'), 'info');
    } finally {
      setIsSuggesting(false);
    }
  };

  // Single source of truth for portfolio valuation and concentration. Merges
  // repeated lots of the same symbol, so holding AAPL twice is one position.
  const isFundSymbol = (symbol: string) => isFund(symbol, quotedAsFund);
  const riskAudit = useMemo(
    () => auditRisk(portfolio.holdings, currentPrices, portfolio.cashBalance, DEFAULT_RISK_THRESHOLD, symbol => isFund(symbol, quotedAsFund)),
    [portfolio.holdings, portfolio.cashBalance, currentPrices, quotedAsFund],
  );

  // Transaction log replayed into positions, cash and realized gains.
  const replay = useMemo(() => replayTransactions(transactions), [transactions]);

  const reconciliation = useMemo(
    () => reconcile(portfolio, replay.positions),
    [portfolio, replay.positions],
  );

  const contributionSummary = useMemo(
    () => summarizeContributions(transactions, selectedTaxYear, settings),
    [transactions, selectedTaxYear, settings],
  );

  const basis = useMemo(() => contributionBasis(transactions), [transactions]);

  // Includes the selected year, which can lose its last entry to a deletion.
  const availableTaxYears = useMemo(
    () => Array.from(new Set([selectedTaxYear, ...contributionYears(transactions, new Date().getFullYear())])).sort((a, b) => b - a),
    [transactions, selectedTaxYear],
  );

  const handleRecordTransaction = (draft: Omit<Transaction, 'id'>): string | null => {
    // Selling more than you hold would credit the full proceeds to cash while
    // the shares stop at zero, leaving cash wrong. Checked against holdings,
    // which include positions entered by hand before the log began.
    if (draft.type === 'SELL') {
      const held = sharesHeld(portfolio, draft.symbol);
      if ((draft.shares ?? 0) > held + 1e-9) {
        return held > 0
          ? `You hold ${+held.toFixed(4)} shares of ${draft.symbol}. Add the rest under Portfolio first if you own more.`
          : `You don’t hold any ${draft.symbol}. Add it under Portfolio first if you own it.`;
      }
    }

    const transaction: Transaction = { ...draft, id: createTransactionId() };

    setTransactions(prev => [...prev, transaction]);
    // Keep holdings and cash in step with the log, so recording activity is a
    // single action rather than an edit in two places.
    setPortfolio(prev => applyTransaction(prev, transaction));

    const cashAfter = applyTransaction(portfolio, transaction).cashBalance;
    if (cashAfter < 0 && cashAfter < portfolio.cashBalance) {
      addNotification(
        `Your cash is now −${formatCurrency(-cashAfter)}, which lowers your total. If the money came from a deposit, record that too.`,
        'info',
      );
    }

    if (transaction.taxYear) setSelectedTaxYear(transaction.taxYear);

    addNotification(
      `Recorded ${transactionLabel(transaction.type, settings.accountType).toLowerCase()} of ${formatCurrency(transaction.amount)}.`,
      'success',
    );
    return null;
  };

  const handleDeleteTransaction = (id: string) => {
    if (!window.confirm('Delete this log entry? This can’t be undone.')) return;
    const transaction = transactions.find(item => item.id === id);
    setTransactions(prev => prev.filter(item => item.id !== id));

    // Deleting only removes the log entry. Reversing its effect on holdings
    // would be wrong when positions were also edited by hand, so the
    // reconciliation panel reports the difference instead.
    if (transaction) {
      addNotification(
        `Removed log entry. Holdings and cash were left unchanged — check the reconciliation panel.`,
        'info',
      );
    }
  };

  const handleSetContributionLimit = (year: number, amount: number) => {
    setSettings(prev => ({
      ...prev,
      contributionLimitOverrides: { ...prev.contributionLimitOverrides, [year]: amount },
    }));
    addNotification(`Set the ${year} contribution limit to ${formatCurrency(amount)}.`, 'success');
  };

  /** Total unrealized gain/loss, only across positions with a live quote and a known cost. */
  const unrealized = useMemo(() => {
    let costBasis = 0;
    let marketValue = 0;

    portfolio.holdings.forEach(holding => {
      const symbol = holding.symbol.trim().toUpperCase();
      const livePrice = currentPrices[symbol];
      if (!Number.isFinite(livePrice) || livePrice <= 0) return;
      // Entered without an average cost: its gain is unknown, not its whole value.
      if (!(holding.averagePrice > 0)) return;
      costBasis += holding.shares * holding.averagePrice;
      marketValue += holding.shares * livePrice;
    });

    if (costBasis <= 0) return null;
    const gain = marketValue - costBasis;
    return { gain, percent: (gain / costBasis) * 100, costBasis };
  }, [portfolio.holdings, currentPrices]);

  const openStock = (symbol: string) => {
    setDetailedSymbol(symbol.trim().toUpperCase());
    setActiveTab('detailed');
  };

  const openChart = (symbol: string) => {
    setChartSymbol(symbol.trim().toUpperCase());
    setActiveTab('charts');
  };

  // First launch, or settings saved before levels existed: ask before anything else.
  if (!settings.experienceLevel) {
    return <OnboardingScreen onChoose={level => setSettings(prev => ({ ...prev, experienceLevel: level }))} />;
  }
  const level = settings.experienceLevel;

  return (
    <div className="min-h-screen">
      {/* Notifications */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex flex-col gap-2" aria-live="polite">
        <AnimatePresence>
          {notifications.map(note => (
            <motion.div
              key={note.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="pointer-events-auto flex max-w-sm items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-ink shadow-lg"
            >
              {note.type === 'success'
                ? <CheckCircle2 className="h-5 w-5 shrink-0 text-up" />
                : <Info className="h-5 w-5 shrink-0 text-accent" />}
              <p className="text-sm leading-tight">{note.message}</p>
              <button
                onClick={() => setNotifications(prev => prev.filter(n => n.id !== note.id))}
                aria-label="Dismiss"
                className="ml-auto shrink-0 text-muted hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      <AppHeader
        activeTab={activeTab}
        onNavigate={setActiveTab}
        onSearch={openStock}
        theme={settings.themeMode}
        onToggleTheme={() => setSettings(prev => ({ ...prev, themeMode: prev.themeMode === 'DARK' ? 'LIGHT' : 'DARK' }))}
        levelLabel={levelLabel(level)}
      />

      {/* Charts uses the full width, like a trading platform's chart workspace. */}
      <main className={cn('mx-auto px-4 pb-16 sm:px-6', activeTab === 'charts' ? 'max-w-[1800px] pt-5' : 'max-w-7xl pt-8')}>
        {activeTab === 'home' ? (
          <HomeScreen
            level={level}
            priceStatus={priceStatus}
            holdings={portfolio.holdings}
            audit={riskAudit}
            unrealized={unrealized}
            prices={currentPrices}
            previousCloses={previousCloses}
            watchlist={watchlist}
            indices={MARKET_INDICES.map(index => ({ ...index, snapshot: marketSnapshot[index.key] }))}
            news={generalNews}
            loadingNews={loadingGeneralNews}
            isUpdatingPrices={isUpdatingPrices}
            onRefreshNews={fetchGeneralNews}
            onRefreshPrices={() => updateAllPrices(true)}
            onOpenStock={openStock}
            onNavigate={setActiveTab}
            onSetCash={amount => setPortfolio(prev => ({ ...prev, cashBalance: amount }))}
            formatCurrency={formatCurrency}
            formatDate={formatDate}
          />
        ) : activeTab === 'detailed' ? (
          <StockScreen
            key={detailedSymbol}
            level={level}
            live={liveQuotes[detailedSymbol]}
            priceStatus={priceStatus}
            symbol={detailedSymbol}
            holdings={portfolio.holdings}
            inWatchlist={watchlist.some(item => item.symbol === detailedSymbol)}
            onToggleWatchlist={handleToggleWatchlist}
            technicals={technicals[detailedSymbol]}
            technicalsLoading={loadingTechnicals[detailedSymbol]}
            analysis={analyses[detailedSymbol]}
            analyzing={analyzingSymbol === detailedSymbol}
            onRequestAnalysis={isAiConfigured ? requestStockAnalysis : undefined}
            chartMode={(chartMode[detailedSymbol] ?? 'LINE') === 'LINE' ? 'LINE' : 'CANDLES'}
            onChartModeChange={(mode: StockChartMode) => setChartMode(prev => ({ ...prev, [detailedSymbol]: mode }))}
            settings={settings}
            onNavigate={setActiveTab}
            onOpenStock={openStock}
            onOpenChart={openChart}
            formatCurrency={formatCurrency}
            formatDate={formatDate}
          />
        ) : activeTab === 'holdings' ? (
          <PortfolioScreen
            priceStatus={priceStatus}
            holdings={portfolio.holdings}
            audit={riskAudit}
            unrealized={unrealized}
            prices={currentPrices}
            analyses={analyses}
            isUpdatingPrices={isUpdatingPrices}
            onRefreshPrices={() => updateAllPrices(true)}
            onAnalyze={isAiConfigured ? runPortfolioAnalysis : undefined}
            isAnalyzing={isAnalyzing}
            onAddHolding={handleAddHolding}
            onRemoveHolding={handleRemoveHolding}
            onOpenStock={openStock}
            onNavigate={setActiveTab}
            sizer={{
              symbols: trackedSymbols,
              symbol: sizerSymbol || trackedSymbols[0] || '',
              onSymbolChange: setSizerSymbol,
              confidence: sizerConfidence,
              onConfidenceChange: setSizerConfidence,
              isFund: isFundSymbol,
            }}
            formatCurrency={formatCurrency}
          />
        ) : activeTab === 'watchlist' ? (
          <WatchlistScreen
            priceStatus={priceStatus}
            watchlist={watchlist}
            prices={currentPrices}
            previousCloses={previousCloses}
            analyses={analyses}
            analyzingSymbol={analyzingSymbol}
            onRequestAnalysis={isAiConfigured ? requestStockAnalysis : undefined}
            onAdd={handleAddWatchlist}
            onRemove={handleRemoveWatchlist}
            onSaveAlert={handleSaveAlert}
            onRemoveAlert={handleRemoveAlert}
            onCheckAlerts={checkWatchlistAlerts}
            isCheckingAlerts={isCheckingAlerts}
            onOpenStock={openStock}
            formatCurrency={formatCurrency}
            formatDate={formatDate}
          />
        ) : activeTab === 'activity' ? (
          <ActivityScreen
            accountType={settings.accountType}
            onAccountTypeChange={accountType => setSettings(prev => ({ ...prev, accountType }))}
            transactions={transactions}
            replay={replay}
            reconciliation={reconciliation}
            symbols={trackedSymbols}
            onRecord={handleRecordTransaction}
            onDelete={handleDeleteTransaction}
            contributions={{
              summary: contributionSummary,
              basis,
              years: availableTaxYears,
              selectedYear: selectedTaxYear,
              onYearChange: setSelectedTaxYear,
              onSetLimit: handleSetContributionLimit,
            }}
            formatCurrency={formatCurrency}
            formatDate={formatDate}
          />
        ) : activeTab === 'charts' ? (
          <ChartsScreen
            symbol={chartSymbol}
            onSymbolChange={setChartSymbol}
            symbols={trackedSymbols}
            prices={currentPrices}
            previousCloses={previousCloses}
            live={liveQuotes[chartSymbol]}
            priceStatus={priceStatus}
            onOpenStock={openStock}
            formatCurrency={formatCurrency}
            formatDate={formatDate}
            accountSize={riskAudit.totalValue}
            level={level}
          />
        ) : activeTab === 'practice' ? (
          <PracticeScreen formatCurrency={formatCurrency} level={level} />
        ) : activeTab === 'suggestions' ? (
          <DiscoverScreen
            suggestions={suggestions}
            isLoading={isSuggesting}
            onGenerate={isAiConfigured ? fetchSuggestions : undefined}
            watchlistSymbols={watchlist.map(item => item.symbol)}
            onAddToWatchlist={handleAddWatchlist}
            onOpenStock={openStock}
            accountType={settings.accountType}
          />
        ) : (
          <SettingsScreen
            settings={settings}
            onUpdate={patch => setSettings(prev => ({ ...prev, ...patch }))}
            aiEnabled={isAiConfigured}
            formatCurrency={formatCurrency}
          />
        )}
      </main>
    </div>
  );
}
