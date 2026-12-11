(() => {
  'use strict';

  if (window.__mulaHelperLoaded) return;
  window.__mulaHelperLoaded = true;

  const STORAGE_FAV_KEY = 'mula_bento_helper_favorites_v2';
  const STORAGE_BL_KEY = 'mula_bento_helper_blacklist_v1';
  const META_ROW_H = 28;
  const META_ROW_GAP = 6;

  const CATEGORIES = [
    { key: 'rice', label: '🍚 飯類', bg: '#fdecec', color: '#b42318' },
    { key: 'noodle', label: '🍜 麵類', bg: '#fff3e0', color: '#b45309' },
    { key: 'dumpling', label: '🥟 餃子', bg: '#fef7d6', color: '#92700c' },
    { key: 'hotpot', label: '🍲 鍋物', bg: '#fde7f1', color: '#be185d' },
    { key: 'curry', label: '🍛 咖哩', bg: '#f3e5d3', color: '#7c4a1e' },
    { key: 'sushi', label: '🍣 壽司', bg: '#e0f5f1', color: '#0f766e' },
    { key: 'salad', label: '🥗 沙拉', bg: '#e6f6e8', color: '#2f7d32' },
    { key: 'soup', label: '🥣 湯品', bg: '#e6efff', color: '#1d4ed8' },
    { key: 'dessert', label: '🍮 甜品', bg: '#fbe9fb', color: '#a21caf' },
    { key: 'drink', label: '🥤 飲品', bg: '#e0f2fe', color: '#0369a1' },
    { key: 'other', label: '❓ 其它 (包含無法辨識)', bg: '#eceff3', color: '#475569' }
  ];

  const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map(c => [c.key, c]));

  // 主分類優先序（同時屬於多個分類時，排在最前面的是主分類）
  const PRIMARY_ORDER = ['sushi', 'salad', 'hotpot', 'rice', 'noodle', 'soup', 'dumpling', 'curry', 'dessert', 'drink', 'other'];

  const state = {
    viewMode: 'all',
    scopeMode: 'store',
    sortField: 'default',
    sortOrder: 'asc',
    minPrice: '',
    maxPrice: '',
    hideSoldOut: false,
    category: null,
    collapsed: true,
    favorites: loadFavorites(),
    blacklist: loadBlacklist(),
    hideBlacklist: false
  };

  let allCards = [];
  let storeSections = [];
  let globalSection = null;
  let barEl = null;
  let modalEl = null;
  let observer = null;
  let scanning = false;
  let lastPickedCard = null;
  let pendingConfirm = null;
  let scrollFixTimer = null;
  const itemByEl = new WeakMap();
  const classifyCache = new Map();

  function loadFavorites() {
    try {
      const raw = localStorage.getItem(STORAGE_FAV_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch (e) {
      return new Set();
    }
  }

  function saveFavorites() {
    try {
      localStorage.setItem(STORAGE_FAV_KEY, JSON.stringify([...state.favorites]));
    } catch (e) {
      // ignore storage errors
    }
  }

  function loadBlacklist() {
    try {
      const raw = localStorage.getItem(STORAGE_BL_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr : []);
    } catch (e) {
      return new Set();
    }
  }

  function saveBlacklist() {
    try {
      localStorage.setItem(STORAGE_BL_KEY, JSON.stringify([...state.blacklist]));
    } catch (e) {
      // ignore storage errors
    }
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function cleanMealNameForClassify(rawMealName, rawStoreName) {
    let name = (rawMealName || '').trim();
    const store = (rawStoreName || '').trim();

    name = name.replace(/[\(（][^\)）]*[\)）]/g, '');

    if (store) {
      const storeCore = store.replace(/[\(（][^\)）]*[\)）]/g, '').trim();
      const candidates = [store, storeCore]
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);

      for (const s of candidates) {
        const escaped = escapeRegExp(s);
        name = name.replace(new RegExp(escaped + '[-－—:：\\s]*', 'gi'), '');
      }
    }

    name = name
      .replace(/^[@#＊*・\-－—:：\s]+/, '')
      .replace(/\s+/g, '')
      .trim();

    return name;
  }

  // 咖哩判定用文字：去掉括號；店名前綴只有「後面接分隔符號」才去掉（避免「好噢咖哩飯」被去成「飯」）
  function curryTextOf(rawMealName, rawStoreName) {
    let text = (rawMealName || '').replace(/[\(（][^\)）]*[\)）]/g, '').trim();
    const store = (rawStoreName || '').trim();
    if (store) {
      const storeCore = store.replace(/[\(（][^\)）]*[\)）]/g, '').trim();
      [store, storeCore].filter(Boolean).forEach(s => {
        text = text.replace(new RegExp('^\\s*' + escapeRegExp(s) + '\\s*[-－—:：]\\s*'), '');
      });
    }
    return text;
  }

  /*
   * 多分類判定：每個分類各自獨立比對，再套用互斥／壓制規則。
   * 回傳分類 key 陣列，第一個是主分類。
   */
  function classifyMealMulti(rawMealName, rawStoreName, rawDesc) {
    const raw = (rawMealName || '').trim();
    const descRice = /白飯/.test(rawDesc || '');
    const storeName = (rawStoreName || '').trim();
    const core = cleanMealNameForClassify(raw, storeName);
    const isDrinkShop = /(茶湯會|五桐號|茶海|滿溢本舖)/.test(storeName);
    const curry = /(咖哩|咖喱)/.test(curryTextOf(raw, storeName));

    // 括號內文字：只用來判斷「飯／麵擇一」，其餘（如 乾/湯）一律忽略
    const parenText = Array.from(raw.matchAll(/[\(（]([^\)）]*)[\)）]/g))
      .map(m => m[1])
      .join(' ');
    const hasChoiceWord = /(擇一|任選|可選|或|\/|／|、)/.test(parenText);
    const parenRice = hasChoiceWord && /飯/.test(parenText);
    const parenNoodle = hasChoiceWord && /(麵|冬粉|米粉|河粉|粿條)/.test(parenText);

    // 1. 強規則：「飲」結尾或「凍飲」一律飲品（例：嫩仙草凍飲）
    if (/(凍飲|飲$)/.test(core)) {
      return ['drink'];
    }

    // 2. 互斥分類（鍋物僅允許與咖哩並存）
    // 「丼」（如鮪魚刺身丼）歸飯類，不走壽司
    if (/(壽司|軍艦|手捲|刺身|生魚片)/.test(core) && !/丼/.test(core)) return ['sushi'];
    if (/(沙拉|凱撒|和風蔬食)/.test(core)) return ['salad'];
    if (/(鍋燒|臭臭鍋|豆腐鍋|原味鍋|奶香鍋|泡菜鍋|好辣鍋|麻辣鍋|咖哩鍋|雞肉鍋|素食鍋|小火鍋|涮涮鍋)/.test(core)) {
      return curry ? ['hotpot', 'curry'] : ['hotpot'];
    }

    const tags = new Set();

    // 3. 主食與餃子
    const coreRice = /(飯|丼|便當|餐盒|快餐|御膳|打拋豬|打拋牛)/.test(core);
    let coreNoodle =
      /(麵|粉|拉麵|河粉|米粉|冬粉|粿條|麵線)/.test(core) &&
      !/(麵包|麵筋|麵輪|粉圓|粉粿|涼粉)/.test(core);
    const dumpling = /(水餃|湯餃|煎餃|蒸餃|鍋貼|餛飩|扁食|抄手|炒手)/.test(core);

    // 舊規則相容：冬蔭功單獨出現（沒有括號選項）視為麵類
    if (!coreNoodle && !coreRice && !parenRice && !parenNoodle && /冬蔭功/.test(core)) {
      coreNoodle = true;
    }

    // 描述含「白飯」也視為飯類（可與麵類等並存）
    if (coreRice || parenRice || descRice) tags.add('rice');
    if (coreNoodle || parenNoodle) tags.add('noodle');
    if (dumpling) tags.add('dumpling');

    // 4. 湯品：「湯餃」視為餃子一個詞；已是飯／麵（湯麵、肉羹飯）則壓制湯品
    const soupText = core.replace(/湯餃/g, '');
    // 名稱含「湯餃」（如清羹湯餃）歸餃子，不歸湯品
    const soup = /(湯|羹|紫米粥)/.test(soupText) && !/湯餃/.test(core);
    if (soup && !coreRice && !coreNoodle) tags.add('soup');

    // 5. 甜品：偏乾、需要咀嚼的；名稱含湯／羹則不算甜品
    const dessert =
      /(雞蛋糕|豆花|剉冰|雪花冰|奶仙草冰|嫩仙草|滿溢仙草|布丁燒|芋圓|麻糬)/.test(core) ||
      (/冰$/.test(core) && !/(冰茶|冰飲|冰沙|冰咖啡)/.test(core));
    if (dessert && !soup) tags.add('dessert');

    // 6. 咖哩：疊加標籤，可與飯、麵、湯、餃子並存
    if (curry) tags.add('curry');

    // 7. 食物防護（不是分類）：名稱像小吃（烤、炸、地瓜…）且沒有其他分類時直接歸「其它」，
    //    避免被飲品弱規則的關鍵字（如「甘梅」）誤判；茶飲店不套用
    if (tags.size === 0 && !isDrinkShop &&
      /(烤|炸|雞排|鹹酥雞|天婦羅|雞塊|脆薯|薯條|地瓜|甜不辣|花枝丸|米血|糯米腸|雞皮|雞軟骨|銀絲卷|土魠魚|唐揚|卡拉|月亮蝦餅|蘿蔔糕|涼拌|豆干|豆腐|隔間肉|時蔬|燙青菜|豆芽菜|泡菜|滷蛋|魯蛋|皮蛋|烘蛋|高麗菜|去骨雞腿|單點|小菜|毛豆|海帶|筍乾|油豆腐|貢丸串|黑輪)/.test(core)) {
      return ['other'];
    }

    // 8. 飲品（弱規則）：沒有其他分類時才成立
    if (tags.size === 0) {
      if (/(愛玉|小井紅|紅茶|綠茶|青茶|烏龍|鐵觀音|四季春|蕎麥|大麥|麥茶|奶茶|拿鐵|奶霜|鮮奶|豆漿|可可|咖啡|冬瓜|檸檬|百香|芭樂|梅子|甘梅|柚子|荔枝|水蜜桃|哈密瓜|葡萄|可樂|雪碧|養樂多|烏梅汁|冷泡茶|薑母茶|紅棗茶|燕麥薏仁|黑芝麻堅果|仙草凍|冰沙|果茶|果露|歐蕾|瑪奇朵)/.test(core) || /(茶|奶|飲|饌|汁)$/.test(core)) {
        tags.add('drink');
      } else if (isDrinkShop) {
        tags.add('drink');
      }
    }

    if (tags.size === 0) return ['other'];

    return PRIMARY_ORDER.filter(k => tags.has(k));
  }

  function classifyMealCached(mealName, storeName, desc) {
    const key = storeName + '\u0001' + mealName + '\u0001' + (desc || '');
    let r = classifyCache.get(key);
    if (!r) {
      r = classifyMealMulti(mealName, storeName, desc);
      classifyCache.set(key, r);
    }
    return r;
  }

  function injectStyles() {
    if (document.getElementById('mula-helper-styles')) return;
    const style = document.createElement('style');
    style.id = 'mula-helper-styles';
    style.textContent = `
      #mula-helper-bar {
        position: sticky;
        top: 0;
        z-index: 9999;
        background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);
        color: #f8fafc;
        border-bottom: 1px solid #334155;
        box-shadow: 0 4px 14px rgba(2, 6, 23, 0.35);
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
        font-size: 13px;
        padding: 8px 14px;
        line-height: 1.4;
      }
      #mula-helper-bar * {
        box-sizing: border-box;
      }
      .mh-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        width: 100%;
      }
      .mh-row + .mh-row {
        margin-top: 7px;
        padding-top: 7px;
        border-top: 1px solid rgba(148, 163, 184, 0.18);
      }
      #mula-helper-bar.is-collapsed .mh-row-secondary {
        display: none !important;
      }
      .mh-brand {
        font-weight: 700;
        font-size: 14px;
        color: #fbbf24;
        letter-spacing: 0.3px;
        margin-right: 2px;
        white-space: nowrap;
      }
      .mh-switch {
        display: inline-flex;
        background: #020617;
        border: 1px solid #334155;
        border-radius: 7px;
        padding: 2px;
        gap: 2px;
      }
      .mh-switch button {
        border: none;
        background: transparent;
        color: #94a3b8;
        padding: 3px 9px;
        border-radius: 5px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background-color 0.15s, color 0.15s;
        white-space: nowrap;
      }
      .mh-switch button:hover:not(:disabled) {
        color: #f8fafc;
        background: rgba(255, 255, 255, 0.08);
      }
      .mh-switch button.active {
        background: #2563eb;
        color: #ffffff;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.35);
      }
      .mh-switch.is-disabled {
        opacity: 0.45;
      }
      .mh-switch button:disabled {
        cursor: not-allowed;
        pointer-events: none;
      }
      .mh-price-box {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: rgba(15, 23, 42, 0.75);
        border: 1px solid #334155;
        border-radius: 7px;
        padding: 2px 8px;
        color: #e2e8f0;
        font-size: 12px;
        white-space: nowrap;
      }
      .mh-price-box input {
        width: 58px;
        background: #020617;
        border: 1px solid #475569;
        border-radius: 4px;
        color: #f8fafc;
        padding: 2px 5px;
        font-size: 12px;
        outline: none;
      }
      .mh-price-box input:focus {
        border-color: #38bdf8;
      }
      .mh-checkbox {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        background: rgba(15, 23, 42, 0.75);
        border: 1px solid #334155;
        border-radius: 7px;
        padding: 3px 9px;
        cursor: pointer;
        user-select: none;
        font-size: 12px;
        color: #e2e8f0;
        white-space: nowrap;
      }
      .mh-checkbox input {
        accent-color: #2563eb;
        cursor: pointer;
        margin: 0;
      }
      .mh-right-group {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-left: auto;
        flex-wrap: wrap;
      }
      .mh-status-text {
        font-size: 12px;
        color: #cbd5e1;
        white-space: nowrap;
      }
      .mh-status-hint {
        color: #94a3b8;
        margin-right: 6px;
      }
      .mh-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 1px solid #475569;
        background: #1e293b;
        color: #f8fafc;
        border-radius: 7px;
        padding: 4px 10px;
        font-size: 12px;
        font-weight: 600;
        cursor: pointer;
        transition: background-color 0.15s, border-color 0.15s;
        white-space: nowrap;
      }
      .mh-btn:hover {
        background: #334155;
        border-color: #64748b;
      }
      .mh-btn-danger {
        background: #7f1d1d;
        border-color: #b91c1c;
        color: #ffffff;
      }
      .mh-btn-danger:hover {
        background: #991b1b;
        border-color: #dc2626;
      }
      .mh-btn-random {
        background: #b45309;
        border-color: #d97706;
        color: #ffffff;
      }
      .mh-btn-random:hover {
        background: #d97706;
        border-color: #f59e0b;
      }
      .mh-cat-label {
        font-weight: 700;
        color: #e2e8f0;
        font-size: 12px;
        white-space: nowrap;
      }
      .mh-cat-list {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 5px;
        flex: 1;
      }
      .mh-cat-btn {
        border: 1px solid #334155;
        background: #0f172a;
        color: #cbd5e1;
        border-radius: 999px;
        padding: 3px 9px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 0.15s, color 0.15s, border-color 0.15s;
        white-space: nowrap;
      }
      .mh-cat-btn:hover {
        background: #1e293b;
        color: #ffffff;
        border-color: #64748b;
      }
      .mh-cat-btn.active {
        background: #2563eb;
        color: #ffffff;
        border-color: #60a5fa;
        font-weight: 700;
      }

      /* 卡片內插入的一排：店名、分類圖示、收藏（固定高度，所有卡片一致） */
      .mh-card-meta-row {
        display: flex;
        flex-wrap: nowrap;
        align-items: center;
        gap: 6px;
        height: ${META_ROW_H}px;
        min-height: ${META_ROW_H}px;
        margin: 0 0 ${META_ROW_GAP}px 0;
        width: 100%;
        overflow: hidden;
        flex-shrink: 0;
      }
      .mh-badge-store,
      .mh-badge-cat {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 20px;
        border-radius: 999px;
        font-size: 11px;
        font-weight: 600;
        line-height: 1;
        white-space: nowrap;
        border: 1px solid transparent;
        flex-shrink: 0;
      }
      .mh-badge-store {
        padding: 0 8px;
        background: #eef2f7;
        color: #334155;
        border-color: #d5dde8;
        max-width: 130px;
        display: inline-block;
        line-height: 18px;
        overflow: hidden;
        text-overflow: ellipsis;
        flex-shrink: 1;
        pointer-events: none;
      }
      /* 分類只顯示圖示，完整名稱放在 title 提示 */
      .mh-badge-cat {
        min-width: 26px;
        padding: 0 5px;
        font-size: 13px;
        cursor: default;
        pointer-events: auto;
      }
      .mh-fav-btn {
        margin-left: auto;
        background: transparent !important;
        border: none !important;
        padding: 0 !important;
        width: 32px;
        height: ${META_ROW_H}px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        line-height: 1;
        flex-shrink: 0;
        position: relative;
        z-index: 3;
        pointer-events: auto !important;
      }
      .mh-fav-btn svg {
        pointer-events: none;
      }
      .mh-fav-btn:hover svg {
        opacity: 0.82;
      }

      /* 黑名單：倒讚按鈕（與收藏星星相同的尺寸與互動），位於星星左側 */
      .mh-bl-btn {
        margin-left: auto;
        background: transparent !important;
        border: none !important;
        padding: 0 !important;
        width: 32px;
        height: ${META_ROW_H}px;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        line-height: 1;
        flex-shrink: 0;
        position: relative;
        z-index: 3;
        pointer-events: auto !important;
      }
      .mh-bl-btn svg {
        pointer-events: none;
      }
      .mh-bl-btn:hover svg {
        opacity: 0.82;
      }
      .mh-bl-btn + .mh-fav-btn {
        margin-left: 0;
      }
      .mh-icon-bg {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 50%;
        background: transparent;
        pointer-events: none;
      }
      .mh-icon-bg.is-on {
        background: #fee2e2;
      }
      .mh-fav-btn svg,
      .mh-icon-bg {
        transform-origin: center;
      }
      .mh-pop {
        animation: mh-pop-icon 0.35s ease-out;
      }
      @keyframes mh-pop-icon {
        0% { transform: scale(0.8); }
        55% { transform: scale(1.25); }
        100% { transform: scale(1); }
      }
      @media (prefers-reduced-motion: reduce) {
        .mh-pop { animation: none; }
      }
      /* 黑名單卡片：黃底黑斜紋封鎖線（純視覺疊層，不攔截點擊；「黑名單」模式不顯示） */
      body:not(.mh-view-black) article.mealcard.mh-blacklisted {
        position: relative;
      }
      body:not(.mh-view-black) article.mealcard.mh-blacklisted::before {
        content: '';
        position: absolute;
        inset: 0;
        z-index: 5;
        pointer-events: none;
        border-radius: inherit;
        background: repeating-linear-gradient(45deg, #facc15 0, #facc15 12px, #111827 12px, #111827 24px);
        clip-path: polygon(0 26%, 100% 14%, 100% calc(14% + 30px), 0 calc(26% + 30px));
      }
      .mh-checkbox.is-disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .mh-checkbox.is-disabled input {
        cursor: not-allowed;
      }

      /* 全站總覽：一排四格 */
      .mh-global-wrapper {
        margin-bottom: 24px;
      }
      .mh-global-header {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        margin-bottom: 12px;
        padding-bottom: 8px;
        border-bottom: 2px solid #e2e8f0;
      }
      .mh-global-header h2 {
        margin: 0;
        font-size: 1.25rem;
        font-weight: 700;
        color: #1e293b;
      }
      .mh-global-count {
        font-size: 0.875rem;
        color: #64748b;
      }
      #mh-global-grid.menu-grid,
      #mh-global-grid {
        display: grid !important;
        grid-template-columns: repeat(4, minmax(0, 1fr)) !important;
        gap: 16px !important;
        align-items: stretch;
      }
      #mh-global-grid > article.mealcard {
        width: 100% !important;
        min-width: 0 !important;
        max-width: none !important;
        margin: 0 !important;
      }
      @media (max-width: 1200px) {
        #mh-global-grid.menu-grid,
        #mh-global-grid { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; }
      }
      @media (max-width: 800px) {
        #mh-global-grid.menu-grid,
        #mh-global-grid { grid-template-columns: repeat(2, minmax(0, 1fr)) !important; }
      }
      @media (max-width: 500px) {
        #mh-global-grid.menu-grid,
        #mh-global-grid { grid-template-columns: minmax(0, 1fr) !important; }
      }

      /* 隨便推薦：最上層偽元素畫整圈等粗邊框 */
      article.mealcard.mh-random-picked {
        position: relative;
        z-index: 2;
        box-shadow: 0 8px 22px rgba(245, 158, 11, 0.28) !important;
      }
      article.mealcard.mh-random-picked::after {
        content: '';
        position: absolute;
        inset: 0;
        border: 3px solid #f59e0b;
        border-radius: inherit;
        pointer-events: none;
        z-index: 6;
      }

      /* 隨便推薦：老虎機 */
      #mh-slot-overlay {
        position: fixed;
        inset: 0;
        z-index: 100003;
        background: rgba(2, 6, 23, 0.72);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
      }
      #mh-slot-overlay.is-open { display: flex; }
      .mh-slot-panel {
        position: relative;
        width: min(94vw, 560px);
        background: linear-gradient(160deg, #1e293b, #0f172a);
        border: 3px solid #f59e0b;
        border-radius: 22px;
        padding: 22px 22px 18px;
        color: #f8fafc;
        box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55), 0 0 0 4px rgba(245, 158, 11, 0.18);
        animation: mh-slot-in 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      .mh-slot-panel.is-hot {
        animation: mh-panel-hot 0.8s ease-in-out infinite;
      }
      @keyframes mh-panel-hot {
        0%, 100% { border-color: #f59e0b; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55), 0 0 0 4px rgba(245, 158, 11, 0.25); }
        50% { border-color: #ef4444; box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55), 0 0 0 6px rgba(239, 68, 68, 0.35), 0 0 36px 8px rgba(249, 115, 22, 0.55); }
      }
      @keyframes mh-slot-in {
        from { transform: scale(0.8); opacity: 0; }
        to { transform: scale(1); opacity: 1; }
      }
      .mh-slot-close {
        position: absolute;
        top: 10px;
        right: 12px;
        width: 34px;
        height: 34px;
        border-radius: 50%;
        border: 1px solid #475569;
        background: #1e293b;
        color: #e2e8f0;
        font-size: 16px;
        cursor: pointer;
      }
      .mh-slot-close:hover { background: #334155; }
      .mh-slot-title {
        text-align: center;
        font-size: 20px;
        font-weight: 800;
        color: #fbbf24;
        margin-bottom: 14px;
        letter-spacing: 1px;
      }
      .mh-slot-body {
        display: flex;
        align-items: stretch;
        gap: 14px;
      }
      .mh-slot-reels {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .mh-reel-label {
        font-size: 12px;
        color: #94a3b8;
        margin-bottom: 3px;
        font-weight: 700;
      }
      .mh-reel-window {
        height: 56px;
        border-radius: 12px;
        background: #f8fafc;
        color: #0f172a;
        border: 3px solid #cbd5e1;
        display: flex;
        align-items: center;
        justify-content: center;
        overflow: hidden;
        padding: 0 12px;
        box-shadow: inset 0 6px 10px rgba(15, 23, 42, 0.18), inset 0 -6px 10px rgba(15, 23, 42, 0.12);
      }
      .mh-reel-text {
        display: block;
        max-width: 100%;
        font-size: 20px;
        line-height: 1.3;
        font-weight: 800;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mh-reel-window.is-spinning .mh-reel-text {
        animation: mh-reel-tick 0.09s linear infinite;
        filter: blur(0.5px);
      }
      @keyframes mh-reel-tick {
        0% { transform: translateY(-35%); opacity: 0.3; }
        50% { transform: translateY(0); opacity: 1; }
        100% { transform: translateY(35%); opacity: 0.3; }
      }
      .mh-reel-window.is-stopped {
        border-color: #f59e0b;
        background: #fffbeb;
        animation: mh-reel-stop 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      @keyframes mh-reel-stop {
        0% { transform: scale(0.94); }
        60% { transform: scale(1.04); }
        100% { transform: scale(1); }
      }

      /* 拉霸：底座 / 熱力軌道 / 桿子 / 紅球 */
      .mh-lever {
        --heat: #64748b;
        position: relative;
        width: 64px;
        flex: 0 0 64px;
        min-height: 150px;
        cursor: grab;
        touch-action: none;
        user-select: none;
        -webkit-user-select: none;
        outline: none;
      }
      .mh-lever.is-dragging { cursor: grabbing; }
      .mh-lever.is-disabled { cursor: not-allowed; }
      .mh-lever.is-bump { animation: mh-lever-bump 0.35s ease-out; }
      @keyframes mh-lever-bump {
        0% { transform: translateY(0); }
        30% { transform: translateY(4px); }
        60% { transform: translateY(-2px); }
        100% { transform: translateY(0); }
      }
      .mh-lever:focus-visible .mh-lever-track { box-shadow: 0 0 0 3px rgba(251, 191, 36, 0.7); }
      .mh-lever-track {
        position: absolute;
        left: 50%;
        top: 10px;
        bottom: 0;
        width: 24px;
        margin-left: -12px;
        border-radius: 12px;
        overflow: hidden;
        background: #0b1220;
        box-shadow: inset 0 3px 6px rgba(0, 0, 0, 0.7), 0 0 0 2px #334155;
      }
      .mh-lever-heat-dim,
      .mh-lever-heat {
        position: absolute;
        left: 0;
        right: 0;
        top: 0;
        background-repeat: no-repeat;
        background-position: top;
      }
      .mh-lever-heat-dim { bottom: 0; opacity: 0.2; }
      .mh-lever-heat {
        height: 0;
        box-shadow: 0 0 12px 2px var(--heat);
      }
      .mh-lever.is-disabled .mh-lever-heat,
      .mh-lever.is-disabled .mh-lever-heat-dim {
        filter: grayscale(1);
        opacity: 0.3;
      }
      .mh-lever-mark {
        position: absolute;
        left: 50%;
        width: 40px;
        height: 0;
        margin-left: -20px;
        border-top: 2px dashed rgba(226, 232, 240, 0.65);
        z-index: 1;
        pointer-events: none;
      }
      .mh-lever-base {
        position: absolute;
        left: 50%;
        top: 0;
        width: 48px;
        height: 20px;
        margin-left: -24px;
        border-radius: 9px;
        background: linear-gradient(180deg, #e2e8f0, #64748b 55%, #334155);
        box-shadow: 0 3px 6px rgba(0, 0, 0, 0.5);
        z-index: 3;
      }
      .mh-lever-stick {
        position: absolute;
        left: 50%;
        top: 10px;
        height: 13px;
        width: 8px;
        margin-left: -4px;
        border-radius: 4px;
        background: linear-gradient(90deg, #64748b, #f1f5f9, #64748b);
        box-shadow: 0 0 4px rgba(0, 0, 0, 0.5);
        z-index: 1;
      }
      .mh-lever-knob {
        position: absolute;
        left: 50%;
        top: 0;
        width: 46px;
        height: 46px;
        margin-left: -23px;
        border-radius: 50%;
        background: radial-gradient(circle at 32% 30%, #fca5a5, #dc2626 60%, #7f1d1d);
        box-shadow: 0 4px 10px rgba(0, 0, 0, 0.45), 0 0 14px 3px var(--heat);
        z-index: 2;
        will-change: transform;
      }
      .mh-lever:not(.is-disabled):not(.is-dragging) .mh-lever-knob {
        animation: mh-knob-glow 1.6s ease-in-out infinite;
      }
      @keyframes mh-knob-glow {
        0%, 100% { box-shadow: 0 4px 10px rgba(0, 0, 0, 0.45), 0 0 6px 1px var(--heat); }
        50% { box-shadow: 0 4px 10px rgba(0, 0, 0, 0.45), 0 0 18px 6px var(--heat); }
      }
      .mh-lever.is-disabled .mh-lever-knob {
        background: radial-gradient(circle at 32% 30%, #cbd5e1, #64748b 60%, #334155);
        box-shadow: 0 4px 10px rgba(0, 0, 0, 0.45);
        animation: none;
      }
      .mh-slot-hint {
        text-align: center;
        margin-top: 14px;
        font-size: 14px;
        color: #cbd5e1;
        min-height: 20px;
      }
      .mh-slot-hint.is-shake { animation: mh-hint-shake 0.4s; color: #fca5a5; }
      @keyframes mh-hint-shake {
        0%, 100% { transform: translateX(0); }
        20% { transform: translateX(-6px); }
        40% { transform: translateX(6px); }
        60% { transform: translateX(-4px); }
        80% { transform: translateX(4px); }
      }
      #mh-slot-result-layer {
        position: absolute;
        inset: 0;
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: rgba(2, 6, 23, 0.45);
        border-radius: 19px;
      }
      #mh-slot-result-layer.is-show { display: flex; }
      .mh-result-card {
        width: min(90vw, 360px);
        background: #ffffff;
        color: #0f172a;
        border: 3px solid #f59e0b;
        border-radius: 18px;
        padding: 18px 18px 14px;
        text-align: center;
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
        animation: mh-result-in 0.5s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      @keyframes mh-result-in {
        from { transform: scale(0.6) rotate(-4deg); opacity: 0; }
        to { transform: scale(1) rotate(0); opacity: 1; }
      }
      .mh-result-badge {
        display: inline-block;
        font-size: 12px;
        font-weight: 700;
        padding: 2px 10px;
        border-radius: 999px;
        background: #fef3c7;
        color: #92400e;
        margin-bottom: 8px;
      }
      .mh-result-meal {
        font-size: 22px;
        font-weight: 800;
        line-height: 1.35;
        word-break: break-word;
      }
      .mh-result-price {
        font-size: 20px;
        font-weight: 800;
        color: #ea580c;
        margin: 4px 0 8px;
      }
      .mh-result-msg { font-size: 14px; line-height: 1.6; }
      .mh-result-extra { font-size: 13px; color: #b45309; margin-top: 2px; }
      .mh-result-actions {
        display: flex;
        gap: 10px;
        margin-top: 14px;
      }
      .mh-result-actions button {
        flex: 1;
        border-radius: 10px;
        padding: 9px 8px;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
        border: 1px solid #cbd5e1;
        background: #f1f5f9;
        color: #334155;
      }
      .mh-result-actions button.mh-result-ok {
        background: #f59e0b;
        border-color: #d97706;
        color: #ffffff;
      }
      .mh-burst-layer {
        position: fixed;
        width: 0;
        height: 0;
        z-index: 100005;
        pointer-events: none;
      }
      .mh-burst-piece {
        position: absolute;
        left: 0;
        top: 0;
        font-size: 22px;
        opacity: 0;
        animation: mh-burst 1.1s ease-out forwards;
      }
      @keyframes mh-burst {
        0% { opacity: 1; transform: translate(0, 0) rotate(0deg) scale(0.6); }
        70% { opacity: 1; }
        100% { opacity: 0; transform: translate(var(--dx), var(--dy)) rotate(var(--rot)) scale(1.1); }
      }
      article.mealcard.mh-random-picked {
        animation: mh-pop 0.65s cubic-bezier(0.34, 1.56, 0.64, 1);
      }
      @keyframes mh-pop {
        0% { transform: scale(1); }
        40% { transform: scale(1.06); }
        100% { transform: scale(1); }
      }
      @media (prefers-reduced-motion: reduce) {
        .mh-slot-panel, .mh-result-card { animation: none; }
        .mh-slot-panel.is-hot { animation: none; border-color: #ef4444; }
        .mh-lever.is-bump { animation: none; }
        .mh-reel-window.is-spinning .mh-reel-text,
        .mh-reel-window.is-stopped,
        .mh-lever:not(.is-disabled):not(.is-dragging) .mh-lever-knob,
        .mh-slot-hint.is-shake,
        article.mealcard.mh-random-picked { animation: none; }
      }

      /* 自訂彈窗 */
      #mh-confirm-overlay {
        position: fixed;
        inset: 0;
        z-index: 100000;
        background: rgba(2, 6, 23, 0.62);
        display: none;
        align-items: center;
        justify-content: center;
        padding: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans TC", sans-serif;
      }
      #mh-confirm-overlay.is-open {
        display: flex;
      }
      .mh-modal-box {
        background: #ffffff;
        color: #0f172a;
        border-radius: 12px;
        width: 100%;
        max-width: 380px;
        padding: 20px 22px;
        box-shadow: 0 20px 40px rgba(2, 6, 23, 0.35);
        border: 1px solid #e2e8f0;
      }
      .mh-modal-title {
        margin: 0 0 8px 0;
        font-size: 16px;
        font-weight: 700;
        color: #0f172a;
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .mh-modal-desc {
        margin: 0 0 18px 0;
        font-size: 14px;
        line-height: 1.55;
        color: #475569;
      }
      .mh-modal-actions {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
      }
      .mh-modal-btn {
        border-radius: 8px;
        padding: 7px 14px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid transparent;
        transition: background-color 0.15s, border-color 0.15s;
      }
      .mh-modal-btn:focus-visible {
        outline: 2px solid #2563eb;
        outline-offset: 2px;
      }
      .mh-modal-btn-cancel {
        background: #f1f5f9;
        color: #334155;
        border-color: #cbd5e1;
      }
      .mh-modal-btn-cancel:hover {
        background: #e2e8f0;
      }
      .mh-modal-btn-confirm {
        background: #dc2626;
        color: #ffffff;
        border-color: #b91c1c;
      }
      .mh-modal-btn-confirm:hover {
        background: #b91c1c;
      }

      @media (max-width: 900px) {
        .mh-right-group {
          margin-left: 0;
          width: 100%;
          justify-content: space-between;
        }
      }
    `;
    document.head.appendChild(style);
  }

  function createStarSvg(isFav) {
    const fill = isFav ? '#facc15' : 'none';
    const stroke = isFav ? '#ca8a04' : '#64748b';
    return `
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M12 2.6c.45 0 .86.26 1.05.67l2.22 4.65c.16.33.47.56.83.61l5.09.72c.95.13 1.33 1.3.64 1.97l-3.7 3.57c-.26.25-.38.62-.32.98l.89 5.06c.16.95-.84 1.67-1.69 1.22l-4.53-2.41a1.16 1.16 0 0 0-1.08 0l-4.53 2.41c-.85.45-1.85-.27-1.69-1.22l.89-5.06a1.16 1.16 0 0 0-.32-.98l-3.7-3.57c-.69-.67-.31-1.84.64-1.97l5.09-.72c.36-.05.67-.28.83-.61l2.22-4.65c.19-.41.6-.67 1.05-.67Z"
          fill="${fill}"
          stroke="${stroke}"
          stroke-width="2.3"
          stroke-linejoin="round"
          stroke-linecap="round"
        />
      </svg>
    `;
  }

  // 倒讚圖示：線稿（不填滿）；黑名單時線條變紅，後面加淺紅色圓底
  function createThumbDownSvg(isBlack) {
    const stroke = isBlack ? '#dc2626' : '#64748b';
    return `
      <span class="mh-icon-bg${isBlack ? ' is-on' : ''}">
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm7-13h2.67A2.31 2.31 0 0 1 22 4v7a2.31 2.31 0 0 1-2.33 2H17"
            fill="none"
            stroke="${stroke}"
            stroke-width="2.3"
            stroke-linejoin="round"
            stroke-linecap="round"
          />
        </svg>
      </span>
    `;
  }

  // 新選取時播放彈跳動畫（取消選取不播放）
  function playPop(btn) {
    const target = btn && btn.firstElementChild;
    if (!target) return;
    target.classList.remove('mh-pop');
    void target.offsetWidth;
    target.classList.add('mh-pop');
    target.addEventListener('animationend', () => target.classList.remove('mh-pop'), { once: true });
  }

  /* ---------- 彈窗（統一處理確認與提示） ---------- */

  function closeModal() {
    if (!modalEl) return;
    modalEl.classList.remove('is-open');
    document.documentElement.style.overflow = modalEl.dataset.prevOverflow || '';
    pendingConfirm = null;
  }

  function openModal({ title, desc, confirmText, cancelText, onConfirm }) {
    if (!modalEl) buildConfirmModal();
    const confirmBtn = modalEl.querySelector('#mh-modal-confirm');
    const cancelBtn = modalEl.querySelector('#mh-modal-cancel');

    modalEl.querySelector('#mh-modal-title').textContent = title;
    modalEl.querySelector('#mh-modal-desc').textContent = desc;
    cancelBtn.textContent = cancelText || '取消';

    if (typeof onConfirm === 'function') {
      confirmBtn.style.display = '';
      confirmBtn.textContent = confirmText || '確定';
      pendingConfirm = onConfirm;
    } else {
      confirmBtn.style.display = 'none';
      pendingConfirm = null;
    }

    if (!modalEl.classList.contains('is-open')) {
      modalEl.dataset.prevOverflow = document.documentElement.style.overflow || '';
      document.documentElement.style.overflow = 'hidden';
    }
    modalEl.classList.add('is-open');
    cancelBtn.focus();
  }

  function buildConfirmModal() {
    if (document.getElementById('mh-confirm-overlay')) {
      modalEl = document.getElementById('mh-confirm-overlay');
      return;
    }
    const overlay = document.createElement('div');
    overlay.id = 'mh-confirm-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
      <div class="mh-modal-box">
        <h3 class="mh-modal-title" id="mh-modal-title"></h3>
        <p class="mh-modal-desc" id="mh-modal-desc"></p>
        <div class="mh-modal-actions">
          <button type="button" class="mh-modal-btn mh-modal-btn-cancel" id="mh-modal-cancel">取消</button>
          <button type="button" class="mh-modal-btn mh-modal-btn-confirm" id="mh-modal-confirm">確定</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    modalEl = overlay;

    overlay.addEventListener('click', e => {
      if (e.target === overlay) closeModal();
    });
    overlay.querySelector('#mh-modal-cancel').addEventListener('click', closeModal);
    overlay.querySelector('#mh-modal-confirm').addEventListener('click', () => {
      const cb = pendingConfirm;
      closeModal();
      if (cb) cb();
    });

    document.addEventListener('keydown', e => {
      if (!overlay.classList.contains('is-open')) return;
      if (e.key === 'Escape') {
        closeModal();
        return;
      }
      if (e.key === 'Tab') {
        const btns = Array.from(overlay.querySelectorAll('button')).filter(b => b.style.display !== 'none');
        if (btns.length === 0) return;
        const first = btns[0];
        const last = btns[btns.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        } else if (!overlay.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    });
  }

  function openClearFavModal() {
    if (state.favorites.size === 0) {
      openModal({
        title: 'ℹ️ 提示',
        desc: '目前沒有已收藏的餐點喔！',
        cancelText: '知道了'
      });
      return;
    }
    openModal({
      title: '⚠️ 確認清空收藏',
      desc: `確定要清空所有已收藏的餐點（共 ${state.favorites.size} 項）嗎？此操作無法復原。`,
      confirmText: '確定清空',
      cancelText: '取消',
      onConfirm: () => {
        state.favorites.clear();
        saveFavorites();
        allCards.forEach(item => updateCardStar(item));
        applyAll();
      }
    });
  }

  function openClearBlModal() {
    if (state.blacklist.size === 0) {
      openModal({
        title: 'ℹ️ 提示',
        desc: '目前沒有黑名單的餐點喔！',
        cancelText: '知道了'
      });
      return;
    }
    openModal({
      title: '⚠️ 確認清空黑名單',
      desc: `確定要清空所有黑名單的餐點（共 ${state.blacklist.size} 項）嗎？此操作無法復原。`,
      confirmText: '確定清空',
      cancelText: '取消',
      onConfirm: () => {
        state.blacklist.clear();
        saveBlacklist();
        allCards.forEach(item => updateCardBlacklist(item));
        applyAll();
      }
    });
  }

  function updateHideBlacklistState() {
    const wrap = document.getElementById('mh-hide-blacklist-wrap');
    const input = document.getElementById('mh-hide-blacklist');
    if (!wrap || !input) return;
    const disabled = state.viewMode === 'black';
    wrap.classList.toggle('is-disabled', disabled);
    input.disabled = disabled;
  }

  /* ---------- 工具列 ---------- */

  function buildToolbar() {
    if (document.getElementById('mula-helper-bar')) {
      barEl = document.getElementById('mula-helper-bar');
      return;
    }

    const bar = document.createElement('div');
    bar.id = 'mula-helper-bar';
    if (state.collapsed) bar.classList.add('is-collapsed');

    const catButtonsHtml = CATEGORIES.map(
      c => `<button type="button" class="mh-cat-btn" data-cat="${c.key}">${c.label}</button>`
    ).join('');

    bar.innerHTML = `
      <div class="mh-row mh-row-primary">
        <span class="mh-brand">🍱 訂餐輔助工具</span>

        <div class="mh-switch" id="mh-view-switch" role="group" aria-label="顯示範圍">
          <button type="button" data-val="all" class="active">全部</button>
          <button type="button" data-val="fav">收藏</button>
          <button type="button" data-val="black">黑名單</button>
        </div>

        <div class="mh-switch" id="mh-scope-switch" role="group" aria-label="排序範圍">
          <button type="button" data-val="store" class="active">各店</button>
          <button type="button" data-val="global">全站</button>
        </div>

        <div class="mh-switch" id="mh-field-switch" role="group" aria-label="排序欄位">
          <button type="button" data-val="default" class="active">預設</button>
          <button type="button" data-val="price">金額</button>
          <button type="button" data-val="name">名稱</button>
        </div>

        <div class="mh-switch is-disabled" id="mh-order-switch" role="group" aria-label="排序方向">
          <button type="button" data-val="asc" class="active" disabled>小至大</button>
          <button type="button" data-val="desc" disabled>大至小</button>
        </div>

        <div class="mh-price-box">
          <span>💰 價格：最低 $</span>
          <input type="number" id="mh-min-price" min="0" placeholder="不限" />
          <span>～ 最高 $</span>
          <input type="number" id="mh-max-price" min="0" placeholder="不限" />
        </div>

        <label class="mh-checkbox">
          <input type="checkbox" id="mh-hide-soldout" />
          <span>隱藏已售完</span>
        </label>

        <label class="mh-checkbox" id="mh-hide-blacklist-wrap">
          <input type="checkbox" id="mh-hide-blacklist" />
          <span>隱藏黑名單</span>
        </label>

        <div class="mh-right-group">
          <span class="mh-status-text">
            <span class="mh-status-hint">提示：點擊卡片上 ☆ 收藏、👎 加入黑名單</span>
            <span id="mh-count-info">顯示 0 / 0 道餐點（已收藏 0 項）</span>
          </span>
          <button type="button" class="mh-btn" id="mh-toggle-btn">${state.collapsed ? '▼ 展開' : '▲ 收合'}</button>
        </div>
      </div>

      <div class="mh-row mh-row-secondary">
        <span class="mh-cat-label">🏷️ 分類：</span>
        <div class="mh-cat-list" id="mh-cat-list">
          ${catButtonsHtml}
        </div>
        <div class="mh-right-group">
          <button type="button" class="mh-btn mh-btn-danger" id="mh-clear-fav-btn">🗑️ 清空收藏</button>
          <button type="button" class="mh-btn mh-btn-danger" id="mh-clear-bl-btn">🗑️ 清空黑名單</button>
          <button type="button" class="mh-btn" id="mh-reset-btn">🔄 重設條件</button>
          <button type="button" class="mh-btn mh-btn-random" id="mh-random-btn">🎲 隨便推薦</button>
        </div>
      </div>
    `;

    document.body.insertBefore(bar, document.body.firstChild);
    barEl = bar;
    bindToolbarEvents();
  }

  function syncOrderSwitchState() {
    const orderSwitch = document.getElementById('mh-order-switch');
    if (!orderSwitch) return;
    const isDefault = state.sortField === 'default';
    orderSwitch.classList.toggle('is-disabled', isDefault);
    orderSwitch.querySelectorAll('button').forEach(btn => {
      btn.disabled = isDefault;
      btn.classList.toggle('active', btn.dataset.val === state.sortOrder);
    });
  }

  function getStickyOffset() {
    const bar = document.getElementById('mula-helper-bar');
    return (bar ? bar.getBoundingClientRect().height : 0) + 32;
  }

  function scrollCardIntoView(el, behavior) {
    const rect = el.getBoundingClientRect();
    const offset = getStickyOffset();
    const available = window.innerHeight - offset;
    const extra = Math.max(0, (available - rect.height) / 2);
    const top = rect.top + window.scrollY - offset - extra;
    window.scrollTo({ top: Math.max(0, top), behavior: behavior || 'smooth' });
  }

  function bindToolbarEvents() {
    document.getElementById('mh-view-switch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-val]');
      if (!btn) return;
      state.viewMode = btn.dataset.val;
      e.currentTarget.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
      applyAll();
    });

    document.getElementById('mh-scope-switch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-val]');
      if (!btn) return;
      state.scopeMode = btn.dataset.val;
      e.currentTarget.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
      applyAll();
    });

    document.getElementById('mh-field-switch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-val]');
      if (!btn) return;
      state.sortField = btn.dataset.val;
      e.currentTarget.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
      if (state.sortField === 'default') {
        state.sortOrder = 'asc';
      }
      syncOrderSwitchState();
      applyAll();
    });

    document.getElementById('mh-order-switch').addEventListener('click', e => {
      const btn = e.target.closest('button[data-val]');
      if (!btn || btn.disabled || state.sortField === 'default') return;
      state.sortOrder = btn.dataset.val;
      syncOrderSwitchState();
      applyAll();
    });

    const minInput = document.getElementById('mh-min-price');
    const maxInput = document.getElementById('mh-max-price');
    minInput.addEventListener('input', () => {
      state.minPrice = minInput.value.trim();
      applyAll();
    });
    maxInput.addEventListener('input', () => {
      state.maxPrice = maxInput.value.trim();
      applyAll();
    });

    document.getElementById('mh-hide-soldout').addEventListener('change', e => {
      state.hideSoldOut = e.target.checked;
      applyAll();
    });

    const toggleBtn = document.getElementById('mh-toggle-btn');
    toggleBtn.addEventListener('click', () => {
      state.collapsed = !state.collapsed;
      barEl.classList.toggle('is-collapsed', state.collapsed);
      toggleBtn.textContent = state.collapsed ? '▼ 展開' : '▲ 收合';
    });

    document.getElementById('mh-cat-list').addEventListener('click', e => {
      const btn = e.target.closest('button[data-cat]');
      if (!btn) return;
      const catKey = btn.dataset.cat;
      state.category = state.category === catKey ? null : catKey;
      e.currentTarget.querySelectorAll('button').forEach(b => {
        b.classList.toggle('active', b.dataset.cat === state.category);
      });
      applyAll();
    });

    document.getElementById('mh-clear-fav-btn').addEventListener('click', () => {
      openClearFavModal();
    });

    document.getElementById('mh-clear-bl-btn').addEventListener('click', () => {
      openClearBlModal();
    });

    document.getElementById('mh-hide-blacklist').addEventListener('change', e => {
      state.hideBlacklist = e.target.checked;
      applyAll();
    });

    document.getElementById('mh-reset-btn').addEventListener('click', () => {
      state.viewMode = 'all';
      state.scopeMode = 'store';
      state.sortField = 'default';
      state.sortOrder = 'asc';
      state.minPrice = '';
      state.maxPrice = '';
      state.hideSoldOut = false;
      state.hideBlacklist = false;
      state.category = null;

      document.querySelectorAll('#mh-view-switch button').forEach(b => b.classList.toggle('active', b.dataset.val === 'all'));
      document.querySelectorAll('#mh-scope-switch button').forEach(b => b.classList.toggle('active', b.dataset.val === 'store'));
      document.querySelectorAll('#mh-field-switch button').forEach(b => b.classList.toggle('active', b.dataset.val === 'default'));
      syncOrderSwitchState();

      minInput.value = '';
      maxInput.value = '';
      document.getElementById('mh-hide-soldout').checked = false;
      document.getElementById('mh-hide-blacklist').checked = false;
      document.querySelectorAll('#mh-cat-list button').forEach(b => b.classList.remove('active'));

      clearRandomHighlight();
      applyAll();
    });

    document.getElementById('mh-random-btn').addEventListener('click', () => {
      openSlotMachine();
    });
  }

  function clearRandomHighlight() {
    if (lastPickedCard) {
      lastPickedCard.classList.remove('mh-random-picked');
      lastPickedCard = null;
    }
    document.querySelectorAll('article.mealcard.mh-random-picked').forEach(el => {
      el.classList.remove('mh-random-picked');
    });
  }


  /* ---------- 隨便推薦：老虎機 ---------- */

  let slotEl = null;
  let slotTimers = [];
  let slotBusy = false;
  let slotResult = null;
  let slotPrevOverflow = '';
  let slotKeyHandler = null;

  // 拉霸狀態
  let leverY = 0;
  let leverRaf = null;
  let leverDrag = null;
  let leverDisabled = false;
  let leverGeoKey = '';
  const LEVER_KNOB = 46;
  const LEVER_MIN_MOVE = 6;
  const LEVER_TRIGGER_RATIO = 0.3;
  const LEVER_FULL_RATIO = 1;
  const LEVER_BOTTOM_RATIO = 0.985;
  const LEVER_HOT_RATIO = 0.9;
  const LEVER_AUTO_POWER = 0.5;
  const HEAT_IDLE_COLOR = '#64748b';
  const HEAT_STOPS = [
    [0, [59, 130, 246]],
    [0.25, [34, 211, 238]],
    [0.5, [34, 197, 94]],
    [0.7, [250, 204, 21]],
    [0.85, [249, 115, 22]],
    [1, [239, 68, 68]]
  ];

  const prefersReducedMotion = () =>
    !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  const MSG_HEAL = [
    '今天就吃這個吧！你值得好好吃一頓 🍱',
    '辛苦了，這一餐就是給你的小獎勵 ✨',
    '先吃飽，下午才有力氣面對世界 💪',
    '不用再糾結了，好好享受這一餐 🌤️'
  ];
  const MSG_FUNNY = [
    '命運選了它，不要再跟命運討價還價 🎲',
    '選擇障礙結案，這題你已經答完了 ✅',
    '連老虎機都看不下去，直接幫你決定了 😂',
    '再猶豫午休就結束了，衝！🏃'
  ];
  const MSG_DEV = [
    '工程師補充能量中：這份看起來剛好 ⚡',
    '這餐沒有 bug，吃就對了 🐛',
    'Deploy 到胃裡：Build passed ✅',
    '隨機演算法選出的最佳解，不用 code review 🍴'
  ];

  function pickOne(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function uniq(arr) {
    return Array.from(new Set(arr));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // 候選：目前篩選後可見、沒售完、且不在黑名單
  function getRandomCandidates() {
    return allCards.filter(item => item.visible && !item.isSoldOut && !state.blacklist.has(item.favKey));
  }

  // 逐層等機率：分類 → 店 → 餐點。已選分類時，分類固定。
  function drawRandomMeal(cands) {
    const catMap = new Map();
    cands.forEach(item => {
      (item.categoryKeys || [item.categoryKey]).forEach(k => {
        if (!catMap.has(k)) catMap.set(k, []);
        catMap.get(k).push(item);
      });
    });
    const catKey = state.category && catMap.has(state.category)
      ? state.category
      : pickOne(Array.from(catMap.keys()));
    const catItems = catMap.get(catKey);
    const storeName = pickOne(uniq(catItems.map(i => i.storeName)));
    const item = pickOne(catItems.filter(i => i.storeName === storeName));
    return { catKey, item, catItems, cands };
  }

  function buildResultMessage(item) {
    const title = pickOne(pickOne([MSG_HEAL, MSG_FUNNY, MSG_DEV]));
    const extras = [];
    if (item.price > 0 && item.price <= 100) extras.push('荷包也笑了 💰');
    if (state.favorites.has(item.favKey)) extras.push('這是你的最愛耶 ⭐');
    return { title, extra: extras.join('　') };
  }

  function spawnBurst(targetEl) {
    const rect = targetEl.getBoundingClientRect();
    const layer = document.createElement('div');
    layer.className = 'mh-burst-layer';
    layer.style.left = (rect.left + rect.width / 2) + 'px';
    layer.style.top = (rect.top + rect.height / 2) + 'px';
    const emojis = ['🎉', '🍱', '✨', '🍚', '⭐', '🥢'];
    const total = 18;
    for (let i = 0; i < total; i++) {
      const piece = document.createElement('span');
      piece.className = 'mh-burst-piece';
      piece.textContent = pickOne(emojis);
      const angle = (Math.PI * 2 * i) / total + Math.random() * 0.4;
      const dist = 100 + Math.random() * 100;
      piece.style.setProperty('--dx', Math.cos(angle) * dist + 'px');
      piece.style.setProperty('--dy', Math.sin(angle) * dist + 'px');
      piece.style.setProperty('--rot', (Math.random() * 540 - 270) + 'deg');
      piece.style.animationDelay = (Math.random() * 0.12) + 's';
      layer.appendChild(piece);
    }
    document.body.appendChild(layer);
    setTimeout(() => layer.remove(), 1600);
  }

  function showNoCandidateTip() {
    openModal({
      title: 'ℹ️ 提示',
      desc: '目前篩選條件下沒有可點購的餐點（已排除售完與黑名單），請先放寬篩選條件再試試！',
      cancelText: '知道了'
    });
  }

  function buildSlot() {
    const el = document.createElement('div');
    el.id = 'mh-slot-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '隨便推薦老虎機');
    el.innerHTML = `
      <div class="mh-slot-panel" id="mh-slot-panel">
        <button type="button" class="mh-slot-close" id="mh-slot-close" aria-label="關閉">✕</button>
        <div class="mh-slot-title">🎰 今天吃什麼？</div>
        <div class="mh-slot-body">
          <div class="mh-slot-reels">
            <div class="mh-reel" data-reel="cat">
              <div class="mh-reel-label">分類</div>
              <div class="mh-reel-window"><span class="mh-reel-text">？</span></div>
            </div>
            <div class="mh-reel" data-reel="store">
              <div class="mh-reel-label">店名</div>
              <div class="mh-reel-window"><span class="mh-reel-text">？</span></div>
            </div>
            <div class="mh-reel" data-reel="meal">
              <div class="mh-reel-label">餐點</div>
              <div class="mh-reel-window"><span class="mh-reel-text">？</span></div>
            </div>
          </div>
          <div class="mh-lever" id="mh-lever" role="button" tabindex="0" aria-label="拉霸：按住往下拉，或點一下自動拉">
            <span class="mh-lever-track">
              <span class="mh-lever-heat-dim" id="mh-lever-heat-dim"></span>
              <span class="mh-lever-heat" id="mh-lever-heat"></span>
            </span>
            <span class="mh-lever-mark" id="mh-lever-mark"></span>
            <span class="mh-lever-stick" id="mh-lever-stick"></span>
            <span class="mh-lever-base" id="mh-lever-base"></span>
            <span class="mh-lever-knob" id="mh-lever-knob"></span>
          </div>
        </div>
        <div class="mh-slot-hint" id="mh-slot-hint"></div>
        <div id="mh-slot-result-layer">
          <div class="mh-result-card">
            <div class="mh-result-badge" id="mh-result-badge"></div>
            <div class="mh-result-meal" id="mh-result-meal"></div>
            <div class="mh-result-price" id="mh-result-price"></div>
            <div class="mh-result-msg" id="mh-result-msg"></div>
            <div class="mh-result-extra" id="mh-result-extra"></div>
            <div class="mh-result-actions">
              <button type="button" id="mh-result-again">🎲 再抽一次</button>
              <button type="button" class="mh-result-ok" id="mh-result-ok">就決定是你了</button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    el.querySelector('#mh-slot-close').addEventListener('click', closeSlotMachine);
    el.querySelector('#mh-result-again').addEventListener('click', slotAgain);
    el.querySelector('#mh-result-ok').addEventListener('click', slotConfirm);
    bindLever(el.querySelector('#mh-lever'));
    return el;
  }

  /* ----- 拉霸互動 ----- */

  function leverTravel() {
    const lv = slotEl.querySelector('#mh-lever');
    return Math.max(60, lv.clientHeight - LEVER_KNOB - 4);
  }

  // 阻尼曲線：前段約 0.8~1.3 倍跟手，越接近底部越慢，拖動距離 D 時剛好到底（速度趨近 0）
  function leverYFromDrag(d, L, D) {
    return L * Math.sin((Math.PI / 2) * clamp(d / D, 0, 1));
  }

  function leverDragFromY(y, L, D) {
    return D * (2 / Math.PI) * Math.asin(clamp(y / L, 0, 1));
  }

  function heatColor(r) {
    if (r <= LEVER_TRIGGER_RATIO) return HEAT_IDLE_COLOR;
    const t = clamp((r - LEVER_TRIGGER_RATIO) / (1 - LEVER_TRIGGER_RATIO), 0, 1);
    for (let i = 1; i < HEAT_STOPS.length; i++) {
      const [t1, c1] = HEAT_STOPS[i];
      const [t0, c0] = HEAT_STOPS[i - 1];
      if (t <= t1) {
        const k = (t - t0) / (t1 - t0);
        const c = c0.map((v, idx) => Math.round(lerp(v, c1[idx], k)));
        return 'rgb(' + c.join(',') + ')';
      }
    }
    return 'rgb(239,68,68)';
  }

  // 依軌道實際高度設定熱力漸層與 30% 門檻刻線
  function setupLeverGeometry() {
    const lv = slotEl.querySelector('#mh-lever');
    const key = String(lv.clientHeight);
    if (leverGeoKey === key) return;
    leverGeoKey = key;
    const L = leverTravel();
    const trackH = Math.max(40, lv.clientHeight - 10);
    const pos = r => (r * L + 13).toFixed(1) + 'px';
    const parts = [HEAT_IDLE_COLOR + ' 0px', HEAT_IDLE_COLOR + ' ' + pos(LEVER_TRIGGER_RATIO)];
    HEAT_STOPS.forEach(([t, c]) => {
      const r = LEVER_TRIGGER_RATIO + (1 - LEVER_TRIGGER_RATIO) * t;
      parts.push('rgb(' + c.join(',') + ') ' + pos(r));
    });
    const grad = 'linear-gradient(to bottom, ' + parts.join(', ') + ', rgb(239,68,68) ' + trackH + 'px)';
    ['#mh-lever-heat', '#mh-lever-heat-dim'].forEach(sel => {
      const el = slotEl.querySelector(sel);
      el.style.backgroundImage = grad;
      el.style.backgroundSize = '100% ' + trackH + 'px';
    });
    slotEl.querySelector('#mh-lever-mark').style.top = (10 + LEVER_TRIGGER_RATIO * L + 13).toFixed(1) + 'px';
  }

  function applyLever(y) {
    setupLeverGeometry();
    const L = leverTravel();
    leverY = clamp(y, -6, L);
    const r = Math.max(0, leverY / L);
    const lv = slotEl.querySelector('#mh-lever');
    const knob = slotEl.querySelector('#mh-lever-knob');
    const stick = slotEl.querySelector('#mh-lever-stick');
    const base = slotEl.querySelector('#mh-lever-base');
    const heat = slotEl.querySelector('#mh-lever-heat');
    knob.style.transform = 'translateY(' + leverY.toFixed(1) + 'px) scale(' + (1 + 0.08 * r).toFixed(3) + ', ' + (1 - 0.16 * r).toFixed(3) + ')';
    stick.style.height = (leverY + 13).toFixed(1) + 'px';
    base.style.transform = 'translateY(' + (3 * r).toFixed(2) + 'px)';
    heat.style.height = Math.max(0, leverY + 13).toFixed(1) + 'px';
    heat.style.opacity = leverY > 1 ? '1' : '0';
    lv.style.setProperty('--heat', heatColor(r));
  }

  function setPanelHot(hot) {
    const panel = slotEl.querySelector('#mh-slot-panel');
    if (panel) panel.classList.toggle('is-hot', !!hot);
  }

  function cancelLeverAnim() {
    if (leverRaf) {
      cancelAnimationFrame(leverRaf);
      leverRaf = null;
    }
  }

  function animateLever(fn, duration, done) {
    cancelLeverAnim();
    const t0 = performance.now();
    const tick = now => {
      const t = Math.min(1, (now - t0) / duration);
      applyLever(fn(t));
      if (t < 1) {
        leverRaf = requestAnimationFrame(tick);
      } else {
        leverRaf = null;
        if (done) done();
      }
    };
    leverRaf = requestAnimationFrame(tick);
  }

  // 從目前位置帶彈性回彈到最上方
  function reboundLever(done) {
    setPanelHot(false);
    if (prefersReducedMotion()) {
      applyLever(0);
      if (done) done();
      return;
    }
    const y0 = leverY;
    animateLever(t => {
      if (t >= 1) return 0;
      const s = t * 0.7;
      return y0 * Math.exp(-9 * s) * Math.cos(12 * s);
    }, 700, done);
  }

  function setLeverEnabled(enabled) {
    leverDisabled = !enabled;
    const lv = slotEl.querySelector('#mh-lever');
    lv.classList.toggle('is-disabled', !enabled);
    lv.setAttribute('aria-disabled', enabled ? 'false' : 'true');
    lv.tabIndex = enabled ? 0 : -1;
  }

  function resetLever() {
    cancelLeverAnim();
    leverDrag = null;
    const lv = slotEl.querySelector('#mh-lever');
    lv.classList.remove('is-dragging', 'is-bump');
    setPanelHot(false);
    leverGeoKey = '';
    applyLever(0);
    setLeverEnabled(true);
  }

  function setSlotHint(text, shake) {
    const h = slotEl.querySelector('#mh-slot-hint');
    if (!h) return;
    h.textContent = text;
    h.classList.remove('is-shake');
    if (shake) {
      void h.offsetWidth;
      h.classList.add('is-shake');
    }
  }

  function leverHintFor(r) {
    if (r <= LEVER_TRIGGER_RATIO) return '再用力一點…';
    if (r < 0.55) return '輕輕拉';
    if (r < 0.8) return '用力拉！';
    if (r < LEVER_BOTTOM_RATIO) return '使出全力！！';
    return '拉到底了！！';
  }

  function powerFromRatio(r) {
    return clamp((r - LEVER_TRIGGER_RATIO) / (LEVER_FULL_RATIO - LEVER_TRIGGER_RATIO), 0, 1);
  }

  // 單擊 / 鍵盤：自動下拉到約 65% 再回彈，並以中等力道抽選
  function autoPull() {
    if (leverDisabled || slotBusy) return;
    if (prefersReducedMotion()) {
      startSpin(LEVER_AUTO_POWER);
      return;
    }
    const from = leverY;
    const target = leverTravel() * 0.65;
    animateLever(t => {
      const e = 1 - Math.pow(1 - t, 3);
      return from + (target - from) * e;
    }, 320, () => {
      startSpin(LEVER_AUTO_POWER);
      reboundLever();
    });
  }

  function endDrag(trigger) {
    if (!leverDrag) return;
    const dg = leverDrag;
    leverDrag = null;
    const lv = slotEl.querySelector('#mh-lever');
    lv.classList.remove('is-dragging');
    setPanelHot(false);
    if (!trigger) {
      reboundLever();
      setSlotHint('👉 拉下右邊的拉霸開始！');
      return;
    }
    if (dg.maxMove <= LEVER_MIN_MOVE) {
      reboundLever();
      autoPull();
      return;
    }
    const r = Math.max(0, leverY / leverTravel());
    if (r > LEVER_TRIGGER_RATIO) {
      startSpin(powerFromRatio(r));
      reboundLever();
    } else {
      reboundLever();
      setSlotHint('再拉大力一點！', true);
    }
  }

  function bindLever(lv) {
    lv.addEventListener('pointerdown', e => {
      if (leverDisabled || slotBusy) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      cancelLeverAnim();
      try { lv.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      const L = leverTravel();
      // 滿力道距離：到視窗底部的距離（確保把滑鼠拉到螢幕最下方一定能拉到底）
      const D = clamp(window.innerHeight - e.clientY - 10, L * 1.2, L * 2);
      leverDrag = {
        id: e.pointerId,
        startY: e.clientY,
        D,
        baseDrag: leverY > 0 ? leverDragFromY(leverY, L, D) : 0,
        maxMove: 0,
        bottomed: false
      };
      lv.classList.add('is-dragging');
    });

    lv.addEventListener('pointermove', e => {
      if (!leverDrag || e.pointerId !== leverDrag.id) return;
      const dy = e.clientY - leverDrag.startY;
      leverDrag.maxMove = Math.max(leverDrag.maxMove, Math.abs(dy));
      if (leverDrag.maxMove <= LEVER_MIN_MOVE && leverDrag.baseDrag === 0) return;
      const L = leverTravel();
      const y = leverYFromDrag(leverDrag.baseDrag + dy, L, leverDrag.D);
      applyLever(y);
      const r = y / L;
      setSlotHint(leverHintFor(r));
      setPanelHot(r >= LEVER_HOT_RATIO);
      if (r >= LEVER_BOTTOM_RATIO && !leverDrag.bottomed) {
        leverDrag.bottomed = true;
        lv.classList.remove('is-bump');
        void lv.offsetWidth;
        lv.classList.add('is-bump');
      } else if (r < LEVER_BOTTOM_RATIO - 0.05) {
        leverDrag.bottomed = false;
      }
    });

    lv.addEventListener('pointerup', e => {
      if (!leverDrag || e.pointerId !== leverDrag.id) return;
      endDrag(true);
    });
    lv.addEventListener('pointercancel', () => endDrag(false));
    lv.addEventListener('lostpointercapture', () => endDrag(false));

    lv.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        autoPull();
      }
    });
  }

  /* ----- 轉輪 ----- */

  function slotReel(name) {
    return slotEl.querySelector('.mh-reel[data-reel="' + name + '"] .mh-reel-window');
  }

  function resetReels() {
    ['cat', 'store', 'meal'].forEach(name => {
      const w = slotReel(name);
      w.classList.remove('is-spinning', 'is-stopped');
      const t = w.querySelector('.mh-reel-text');
      t.style.animationDuration = '';
      t.textContent = '？';
    });
  }

  function clearSlotTimers() {
    slotTimers.forEach(clearTimeout);
    slotTimers = [];
  }

  function spinReel(name, pool, finalText, stopAt, tickMs, onStop) {
    const w = slotReel(name);
    const t = w.querySelector('.mh-reel-text');
    w.classList.remove('is-stopped');
    w.classList.add('is-spinning');
    t.style.animationDuration = Math.max(0.05, tickMs * 0.9 / 1000) + 's';
    const start = performance.now();
    let prev = '';
    const step = () => {
      const elapsed = performance.now() - start;
      if (elapsed >= stopAt) {
        t.textContent = finalText;
        t.style.animationDuration = '';
        w.classList.remove('is-spinning');
        void w.offsetWidth;
        w.classList.add('is-stopped');
        if (onStop) onStop();
        return;
      }
      let txt = pickOne(pool);
      if (pool.length > 1) {
        let n = 0;
        while (txt === prev && n++ < 6) txt = pickOne(pool);
      }
      prev = txt;
      t.textContent = txt;
      const slow = Math.max(0, elapsed - (stopAt - 700)) / 700;
      slotTimers.push(setTimeout(step, tickMs + slow * 180));
    };
    step();
  }

  function padPool(pool, extra) {
    let out = uniq(pool);
    if (out.length < 3) out = uniq(out.concat(extra));
    return out.length ? out : ['？'];
  }

  // power：0（剛過門檻，慢轉、快停）到 1（拉到底，快轉、慢停）
  function startSpin(power) {
    if (slotBusy) return;
    const cands = getRandomCandidates();
    if (cands.length === 0) {
      closeSlotMachine();
      showNoCandidateTip();
      return;
    }
    slotBusy = true;
    setLeverEnabled(false);
    setPanelHot(false);
    setSlotHint('轉動中…');

    const p = clamp(power, 0, 1);
    const res = drawRandomMeal(cands);
    slotResult = res;
    const catLabel = (CATEGORY_MAP[res.catKey] || CATEGORY_MAP.other).label;
    const storePool = padPool(res.catItems.map(i => i.storeName), cands.map(i => i.storeName));
    const mealPool = padPool(
      res.catItems.filter(i => i.storeName === res.item.storeName).map(i => i.mealName),
      cands.filter(i => i.storeName === res.item.storeName).map(i => i.mealName)
        .concat(cands.map(i => i.mealName))
    );
    const catPool = uniq(cands.flatMap(i => i.categoryKeys || [i.categoryKey]));
    const catLabels = (catPool.length >= 4 ? catPool : CATEGORIES.map(c => c.key))
      .map(k => (CATEGORY_MAP[k] || CATEGORY_MAP.other).label);

    if (prefersReducedMotion()) {
      [['cat', catLabel], ['store', res.item.storeName], ['meal', res.item.mealName]].forEach(([n, txt]) => {
        slotReel(n).querySelector('.mh-reel-text').textContent = txt;
      });
      showSlotResult(res);
      return;
    }

    const tick = lerp(110, 45, p);
    spinReel('cat', catLabels, catLabel, lerp(800, 1800, p), tick);
    spinReel('store', storePool, res.item.storeName, lerp(1400, 3400, p), tick);
    spinReel('meal', mealPool, res.item.mealName, lerp(2000, 5000, p), tick, () => {
      slotTimers.push(setTimeout(() => showSlotResult(res), 650));
    });
  }

  function showSlotResult(res) {
    const info = CATEGORY_MAP[res.catKey] || CATEGORY_MAP.other;
    const msg = buildResultMessage(res.item);
    slotEl.querySelector('#mh-result-badge').textContent = info.label + '｜' + res.item.storeName;
    slotEl.querySelector('#mh-result-meal').textContent = res.item.mealName;
    slotEl.querySelector('#mh-result-price').textContent = '$' + res.item.price;
    slotEl.querySelector('#mh-result-msg').textContent = msg.title;
    const extraEl = slotEl.querySelector('#mh-result-extra');
    extraEl.textContent = msg.extra;
    extraEl.style.display = msg.extra ? '' : 'none';
    const layer = slotEl.querySelector('#mh-slot-result-layer');
    layer.classList.add('is-show');
    if (!prefersReducedMotion()) spawnBurst(layer.querySelector('.mh-result-card'));
    slotEl.querySelector('#mh-result-ok').focus();
  }

  function slotAgain() {
    slotEl.querySelector('#mh-slot-result-layer').classList.remove('is-show');
    clearSlotTimers();
    resetReels();
    slotResult = null;
    slotBusy = false;
    resetLever();
    setSlotHint('👉 再拉一次拉霸！');
    slotEl.querySelector('#mh-lever').focus();
  }

  function slotConfirm() {
    const item = slotResult && slotResult.item;
    closeSlotMachine();
    if (!item || !item.el) return;
    clearRandomHighlight();
    item.el.classList.add('mh-random-picked');
    lastPickedCard = item.el;
    scrollCardIntoView(item.el, 'smooth');
    clearTimeout(scrollFixTimer);
    scrollFixTimer = setTimeout(() => {
      if (lastPickedCard === item.el) scrollCardIntoView(item.el, 'auto');
    }, 700);
  }

  function openSlotMachine() {
    clearRandomHighlight();
    if (getRandomCandidates().length === 0) {
      showNoCandidateTip();
      return;
    }
    if (!slotEl) slotEl = buildSlot();
    clearSlotTimers();
    slotBusy = false;
    slotResult = null;
    resetReels();
    slotEl.querySelector('#mh-slot-result-layer').classList.remove('is-show');
    if (!slotEl.classList.contains('is-open')) {
      slotPrevOverflow = document.documentElement.style.overflow;
      document.documentElement.style.overflow = 'hidden';
    }
    slotEl.classList.add('is-open');
    resetLever();
    setSlotHint('👉 按住紅球往下拉，或點一下自動拉！');
    if (!slotKeyHandler) {
      slotKeyHandler = e => {
        if (e.key === 'Escape' && slotEl && slotEl.classList.contains('is-open')) {
          e.preventDefault();
          closeSlotMachine();
        }
      };
      document.addEventListener('keydown', slotKeyHandler);
    }
    slotEl.querySelector('#mh-lever').focus();
  }

  function closeSlotMachine() {
    if (!slotEl) return;
    clearSlotTimers();
    cancelLeverAnim();
    leverDrag = null;
    slotBusy = false;
    setPanelHot(false);
    slotEl.classList.remove('is-open');
    slotEl.querySelector('#mh-slot-result-layer').classList.remove('is-show');
    document.documentElement.style.overflow = slotPrevOverflow;
    if (slotKeyHandler) {
      document.removeEventListener('keydown', slotKeyHandler);
      slotKeyHandler = null;
    }
  }

  /* ---------- 卡片處理 ---------- */

  function parsePrice(cardEl) {
    const priceEl = cardEl.querySelector('.price');
    const raw = priceEl ? priceEl.textContent : cardEl.textContent;
    const match = raw.match(/\$\s*([\d,]+)/);
    return match ? parseInt(match[1].replace(/,/g, ''), 10) : 0;
  }

  function detectSoldOut(cardEl) {
    if (cardEl.classList.contains('is-sold-out')) return true;
    if (cardEl.querySelector('.sold-out, .badge-sold-out')) return true;
    const nodes = cardEl.querySelectorAll('span, div, button, em, strong, b, i, small, label');
    for (const n of nodes) {
      if (n.children.length > 0) continue;
      const t = (n.textContent || '').trim();
      if (t === '已售完' || t === '售完' || t === '已售罄') return true;
    }
    return false;
  }

  function updateCardStar(item, animate) {
    if (!item.favBtn) return;
    const isFav = state.favorites.has(item.favKey);
    item.favBtn.innerHTML = createStarSvg(isFav);
    if (animate && isFav) playPop(item.favBtn);
    item.favBtn.title = isFav ? '點擊取消收藏' : '點擊加入收藏';
    item.favBtn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
  }

  function updateCardBlacklist(item, animate) {
    if (!item.blBtn) return;
    const isBlack = state.blacklist.has(item.favKey);
    item.blBtn.innerHTML = createThumbDownSvg(isBlack);
    item.blBtn.title = isBlack ? '點擊取消黑名單' : '點擊加入黑名單';
    item.blBtn.setAttribute('aria-pressed', isBlack ? 'true' : 'false');
    item.el.classList.toggle('mh-blacklisted', isBlack);
    if (animate && isBlack) playPop(item.blBtn);
  }

  // clicked：被點擊的那一張卡片；只有它的新選取才播放彈跳
  function refreshAfterMark(item, popFav, popBlack) {
    allCards.forEach(c => {
      if (c.favKey === item.favKey) {
        updateCardStar(c, c === item && popFav);
        updateCardBlacklist(c, c === item && popBlack);
      }
    });
    if (state.viewMode !== 'all' || state.hideBlacklist) {
      applyAll();
    } else {
      updateStatusCount();
    }
  }

  // 收藏與黑名單互斥：加入其中一邊會自動移出另一邊
  function toggleFavorite(item) {
    let added = false;
    if (state.favorites.has(item.favKey)) {
      state.favorites.delete(item.favKey);
    } else {
      state.favorites.add(item.favKey);
      added = true;
      if (state.blacklist.delete(item.favKey)) saveBlacklist();
    }
    saveFavorites();
    refreshAfterMark(item, added, false);
  }

  function toggleBlacklist(item) {
    let added = false;
    if (state.blacklist.has(item.favKey)) {
      state.blacklist.delete(item.favKey);
    } else {
      state.blacklist.add(item.favKey);
      added = true;
      if (state.favorites.delete(item.favKey)) saveFavorites();
    }
    saveBlacklist();
    refreshAfterMark(item, false, added);
  }

  // 所有分類（主分類與次要分類）一律只顯示圖示，完整名稱放在 title / aria-label
  function renderCatBadges(metaRow, anchorBtn, keys) {
    const sig = keys.join(',');
    if (metaRow.dataset.catSig === sig) return;
    metaRow.querySelectorAll('.mh-badge-cat').forEach(el => el.remove());

    keys.forEach(key => {
      const info = CATEGORY_MAP[key] || CATEGORY_MAP.other;
      const el = document.createElement('span');
      el.className = 'mh-badge-cat';
      el.textContent = info.label.split(' ')[0];
      el.title = info.label.replace(/^\S+\s/, '');
      el.setAttribute('aria-label', el.title);
      el.style.backgroundColor = info.bg;
      el.style.color = info.color;
      el.style.borderColor = info.color + '33';
      metaRow.insertBefore(el, anchorBtn);
    });
    metaRow.dataset.catSig = sig;
  }

  function decorateCard(cardEl, storeName, origGrid, origIndex, favKey) {
    const h3 = cardEl.querySelector('h3');
    const mealName = h3 ? h3.textContent.trim() : '未命名餐點';
    const price = parsePrice(cardEl);
    const isSoldOut = detectSoldOut(cardEl);
    const descEl = cardEl.querySelector('.meal-description .description-full') || cardEl.querySelector('.meal-description');
    const mealDesc = descEl ? descEl.textContent.trim() : '';
    const categoryKeys = classifyMealCached(mealName, storeName, mealDesc);

    let metaRow = cardEl.querySelector('.mh-card-meta-row');
    let favBtn = metaRow ? metaRow.querySelector('.mh-fav-btn') : null;
    let blBtn = metaRow ? metaRow.querySelector('.mh-bl-btn') : null;

    if (!metaRow || !favBtn || !blBtn) {
      if (metaRow) metaRow.remove();
      metaRow = document.createElement('div');
      metaRow.className = 'mh-card-meta-row';

      const storeBadge = document.createElement('span');
      storeBadge.className = 'mh-badge-store';
      storeBadge.textContent = storeName;
      storeBadge.title = storeName;

      blBtn = document.createElement('button');
      blBtn.type = 'button';
      blBtn.className = 'mh-bl-btn';

      favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'mh-fav-btn';

      metaRow.appendChild(storeBadge);
      metaRow.appendChild(blBtn);
      metaRow.appendChild(favBtn);
      renderCatBadges(metaRow, blBtn, categoryKeys);

      // 只在標題前插入一排，不動圖片與其他結構
      if (h3 && h3.parentNode) {
        h3.parentNode.insertBefore(metaRow, h3);
      } else {
        cardEl.appendChild(metaRow);
      }
    } else {
      const storeBadge = metaRow.querySelector('.mh-badge-store');
      if (storeBadge && storeBadge.textContent !== storeName) {
        storeBadge.textContent = storeName;
        storeBadge.title = storeName;
      }
      renderCatBadges(metaRow, blBtn, categoryKeys);
    }

    const item = {
      el: cardEl,
      storeName,
      mealName,
      price,
      isSoldOut,
      categoryKeys,
      categoryKey: categoryKeys[0],
      favKey,
      origGrid,
      origIndex,
      favBtn,
      blBtn,
      visible: true
    };

    itemByEl.set(cardEl, item);
    updateCardStar(item);
    updateCardBlacklist(item);
    cardEl.dataset.mhProcessed = '1';
    return item;
  }

  function ensureGlobalSection(menuSectionsContainer) {
    if (globalSection && document.body.contains(globalSection.wrapper)) {
      return globalSection;
    }
    const wrapper = document.createElement('div');
    wrapper.id = 'mh-global-section';
    wrapper.className = 'mh-global-wrapper';
    wrapper.style.display = 'none';
    wrapper.innerHTML = `
      <div class="mh-global-header">
        <h2 id="mh-global-title">🔥 全站餐點總覽</h2>
        <span class="mh-global-count" id="mh-global-count">0 道餐點</span>
      </div>
      <div class="menu-grid" id="mh-global-grid"></div>
    `;
    menuSectionsContainer.parentNode.insertBefore(wrapper, menuSectionsContainer);
    globalSection = {
      wrapper,
      titleEl: wrapper.querySelector('#mh-global-title'),
      countEl: wrapper.querySelector('#mh-global-count'),
      gridEl: wrapper.querySelector('#mh-global-grid')
    };
    return globalSection;
  }

  function cardNeedsDecorate(cardEl) {
    return !cardEl.dataset.mhProcessed ||
      !cardEl.querySelector('.mh-card-meta-row .mh-fav-btn') ||
      !cardEl.querySelector('.mh-card-meta-row .mh-bl-btn');
  }

  function scanCards(forceReapply = false) {
    if (scanning) return;
    const menuSectionsContainer = document.querySelector('.menu-sections');
    if (!menuSectionsContainer) return;

    const sections = Array.from(menuSectionsContainer.querySelectorAll('section.menu-category'));
    if (sections.length === 0) return;

    scanning = true;
    try {
      ensureGlobalSection(menuSectionsContainer);

      const entries = [];
      let hasNewCard = false;

      sections.forEach(sec => {
        const h2 = sec.querySelector('h2');
        const storeName = h2 ? h2.textContent.trim() : '未知店家';
        const grid = sec.querySelector('.menu-grid');
        if (!grid) return;

        const cardsInOrig = Array.from(grid.querySelectorAll('article.mealcard'));
        let cardsInGlobal = Array.from(globalSection.gridEl.querySelectorAll('article.mealcard')).filter(
          c => c.dataset.mhStore === storeName
        );

        // 原站重繪出新卡片時，全站區裡同店的舊卡片已過期，移除避免重複
        if (cardsInOrig.some(c => !c.dataset.mhProcessed) && cardsInGlobal.length > 0) {
          cardsInGlobal.forEach(c => c.remove());
          cardsInGlobal = [];
        }

        const combined = [...cardsInOrig, ...cardsInGlobal];
        const secEntry = { sectionEl: sec, storeName, gridEl: grid };
        combined.forEach((cardEl, idx) => {
          if (cardNeedsDecorate(cardEl)) hasNewCard = true;
          const origIdx =
            cardEl.dataset.mhOrigIdx !== undefined ? parseInt(cardEl.dataset.mhOrigIdx, 10) : idx;
          cardEl.dataset.mhOrigIdx = String(origIdx);
          cardEl.dataset.mhStore = storeName;
          const h3 = cardEl.querySelector('h3');
          const mealName = h3 ? h3.textContent.trim() : '未命名餐點';
          entries.push({ cardEl, storeName, grid, origIdx, mealName, secEntry });
        });
      });

      const keyCount = new Map();
      entries.forEach(en => {
        const k = `${en.storeName}::${en.mealName}`;
        keyCount.set(k, (keyCount.get(k) || 0) + 1);
      });

      const nextAllCards = [];
      const sectionItems = new Map();

      entries.forEach(en => {
        const baseKey = `${en.storeName}::${en.mealName}`;
        const favKey =
          keyCount.get(baseKey) > 1 ? `${baseKey}::$${parsePrice(en.cardEl)}` : baseKey;
        const item = decorateCard(en.cardEl, en.storeName, en.grid, en.origIdx, favKey);
        nextAllCards.push(item);
        if (!sectionItems.has(en.secEntry)) sectionItems.set(en.secEntry, []);
        sectionItems.get(en.secEntry).push(item);
      });

      storeSections = [];
      sectionItems.forEach((items, secEntry) => {
        storeSections.push({
          sectionEl: secEntry.sectionEl,
          storeName: secEntry.storeName,
          gridEl: secEntry.gridEl,
          items
        });
      });
      allCards = nextAllCards;

      if (hasNewCard || forceReapply) {
        applyAll();
      } else {
        updateStatusCount();
      }
    } finally {
      scanning = false;
      // 丟棄由自己修改 DOM 產生的 mutation 紀錄，避免 observer 回饋迴圈
      if (observer) observer.takeRecords();
    }
  }

  function matchesFilter(item) {
    if (state.viewMode === 'fav' && !state.favorites.has(item.favKey)) {
      return false;
    }
    if (state.viewMode === 'black' && !state.blacklist.has(item.favKey)) {
      return false;
    }
    if (state.hideBlacklist && state.viewMode !== 'black' && state.blacklist.has(item.favKey)) {
      return false;
    }
    if (state.hideSoldOut && item.isSoldOut) {
      return false;
    }
    if (state.category && !item.categoryKeys.includes(state.category)) {
      return false;
    }
    const minP = state.minPrice !== '' ? parseInt(state.minPrice, 10) : null;
    const maxP = state.maxPrice !== '' ? parseInt(state.maxPrice, 10) : null;
    if (minP !== null && !Number.isNaN(minP) && item.price < minP) {
      return false;
    }
    if (maxP !== null && !Number.isNaN(maxP) && item.price > maxP) {
      return false;
    }
    return true;
  }

  function compareItems(a, b) {
    if (state.sortField === 'default') {
      return a.origIndex - b.origIndex;
    }
    let diff = 0;
    if (state.sortField === 'price') {
      diff = a.price - b.price;
      if (diff === 0) {
        diff = a.mealName.localeCompare(b.mealName, 'zh-Hant');
      }
    } else if (state.sortField === 'name') {
      diff = a.mealName.localeCompare(b.mealName, 'zh-Hant');
    }
    return state.sortOrder === 'asc' ? diff : -diff;
  }

  function setDisplay(el, visible) {
    const want = visible ? '' : 'none';
    if (el.style.display !== want) el.style.display = want;
  }

  // 只有順序真的不同時才搬動節點
  function placeCards(gridEl, orderedEls) {
    const current = Array.from(gridEl.children).filter(
      c => c.tagName === 'ARTICLE' && c.classList.contains('mealcard')
    );
    let same = current.length === orderedEls.length;
    if (same) {
      for (let i = 0; i < current.length; i++) {
        if (current[i] !== orderedEls[i]) {
          same = false;
          break;
        }
      }
    }
    if (same) return;
    const frag = document.createDocumentFragment();
    orderedEls.forEach(el => frag.appendChild(el));
    gridEl.appendChild(frag);
  }

  function applyAll() {
    const menuSectionsContainer = document.querySelector('.menu-sections');
    if (!menuSectionsContainer) return;
    ensureGlobalSection(menuSectionsContainer);

    document.body.classList.toggle('mh-view-black', state.viewMode === 'black');
    updateHideBlacklistState();

    allCards.forEach(item => {
      item.visible = matchesFilter(item);
    });

    if (state.scopeMode === 'store') {
      if (globalSection.wrapper.style.display !== 'none') globalSection.wrapper.style.display = 'none';
      if (menuSectionsContainer.style.display !== '') menuSectionsContainer.style.display = '';

      storeSections.forEach(sec => {
        const sorted = [...sec.items].sort(compareItems);
        let visibleInStore = 0;
        sorted.forEach(item => {
          setDisplay(item.el, item.visible);
          if (item.visible) visibleInStore++;
        });
        placeCards(sec.gridEl, sorted.map(i => i.el));

        const want = visibleInStore > 0 ? '' : 'none';
        if (sec.sectionEl.style.display !== want) sec.sectionEl.style.display = want;
      });
    } else {
      if (menuSectionsContainer.style.display !== 'none') menuSectionsContainer.style.display = 'none';
      if (globalSection.wrapper.style.display !== '') globalSection.wrapper.style.display = '';

      const sortedAll = [...allCards].sort((a, b) => {
        if (state.sortField === 'default') {
          if (a.storeName !== b.storeName) {
            return a.storeName.localeCompare(b.storeName, 'zh-Hant');
          }
          return a.origIndex - b.origIndex;
        }
        return compareItems(a, b);
      });

      let visibleTotal = 0;
      sortedAll.forEach(item => {
        setDisplay(item.el, item.visible);
        if (item.visible) visibleTotal++;
      });
      placeCards(globalSection.gridEl, sortedAll.map(i => i.el));

      globalSection.countEl.textContent = `${visibleTotal} 道餐點`;
    }

    updateStatusCount();

    if (observer) observer.takeRecords();
  }

  function updateStatusCount() {
    const countEl = document.getElementById('mh-count-info');
    if (!countEl) return;
    const total = allCards.length;
    const shown = allCards.filter(i => i.visible).length;
    const favCount = state.favorites.size;
    const blCount = state.blacklist.size;
    const text = `顯示 ${shown} / ${total} 道餐點（已收藏 ${favCount} 項、黑名單 ${blCount} 項）`;
    if (countEl.textContent !== text) countEl.textContent = text;
  }

  /* ---------- 全域事件（只註冊一次） ---------- */

  function onFavEvent(e) {
    const target = e.target;
    if (!target || !target.closest) return;
    const btn = target.closest('.mh-fav-btn, .mh-bl-btn');
    if (!btn) return;

    // 只攔截星號／倒讚本身；其他按鈕（含加入午餐袋）完全不經過這裡
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (e.type !== 'click') return;
    e.preventDefault();

    const card = btn.closest('article.mealcard');
    if (!card) return;
    let item = itemByEl.get(card);
    if (!item || (item.favBtn !== btn && item.blBtn !== btn)) {
      scanCards(false);
      item = itemByEl.get(card);
    }
    if (!item) return;
    if (btn.classList.contains('mh-bl-btn')) {
      toggleBlacklist(item);
    } else {
      toggleFavorite(item);
    }
  }

  function bindGlobalListeners() {
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(type => {
      document.addEventListener(type, onFavEvent, true);
    });
  }

  /*
   * 觀察原站重繪：在 MutationObserver 回呼內「同步」重新裝飾並套用篩選。
   * 回呼在瀏覽器繪製前執行，所以使用者不會看到未處理的中間畫面（避免閃爍）。
   */
  function startObserver() {
    if (observer) observer.disconnect();
    const target = document.getElementById('app') || document.body;

    observer = new MutationObserver(mutations => {
      if (scanning) return;
      let shouldRescan = false;
      for (const m of mutations) {
        if (m.type !== 'childList' || m.addedNodes.length === 0) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          if (
            node.id === 'mula-helper-bar' ||
            node.id === 'mh-global-section' ||
            node.id === 'mh-confirm-overlay' ||
            node.classList.contains('mh-card-meta-row')
          ) {
            continue;
          }

          if (node.matches('article.mealcard') && cardNeedsDecorate(node)) {
            shouldRescan = true;
            break;
          }
          if (node.matches('section.menu-category, .menu-sections')) {
            shouldRescan = true;
            break;
          }
          if (
            node.querySelector &&
            node.querySelector('section.menu-category, article.mealcard:not([data-mh-processed="1"])')
          ) {
            shouldRescan = true;
            break;
          }
          // 原站只重繪卡片內部、我們的標籤列消失時才補回
          const parentCard = node.closest('article.mealcard');
          if (parentCard && !parentCard.querySelector('.mh-card-meta-row .mh-fav-btn')) {
            shouldRescan = true;
            break;
          }
        }
        if (shouldRescan) break;
      }

      if (shouldRescan) {
        scanCards(false);
      }
    });

    observer.observe(target, { childList: true, subtree: true });
  }

  function init() {
    injectStyles();
    buildToolbar();
    buildConfirmModal();
    bindGlobalListeners();
    startObserver();

    let attempts = 0;
    const poll = setInterval(() => {
      attempts++;
      const cards = document.querySelectorAll('.menu-sections article.mealcard');
      if (cards.length > 0) {
        clearInterval(poll);
        scanCards(true);
      } else if (attempts > 60) {
        clearInterval(poll);
      }
    }, 250);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
