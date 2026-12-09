(() => {
  'use strict';

  if (window.__mulaHelperLoaded) return;
  window.__mulaHelperLoaded = true;

  const STORAGE_FAV_KEY = 'mula_bento_helper_favorites_v2';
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
    { key: 'side', label: '🍢 單點', bg: '#efe9ff', color: '#6d28d9' },
    { key: 'dessert', label: '🍮 甜品', bg: '#fbe9fb', color: '#a21caf' },
    { key: 'drink', label: '🥤 飲品', bg: '#e0f2fe', color: '#0369a1' },
    { key: 'other', label: '❓ 其它 (無法辨識)', bg: '#eceff3', color: '#475569' }
  ];

  const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map(c => [c.key, c]));

  // 主分類優先序（同時屬於多個分類時，排在最前面的是主分類）
  const PRIMARY_ORDER = ['sushi', 'salad', 'hotpot', 'rice', 'noodle', 'soup', 'dumpling', 'curry', 'side', 'dessert', 'drink', 'other'];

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
    favorites: loadFavorites()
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
  function classifyMealMulti(rawMealName, rawStoreName) {
    const raw = (rawMealName || '').trim();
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
    if (/(壽司|軍艦|手捲|刺身|生魚片)/.test(core)) return ['sushi'];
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

    if (coreRice || parenRice) tags.add('rice');
    if (coreNoodle || parenNoodle) tags.add('noodle');
    if (dumpling) tags.add('dumpling');

    // 4. 湯品：「湯餃」視為餃子一個詞；已是飯／麵（湯麵、肉羹飯）則壓制湯品
    const soupText = core.replace(/湯餃/g, '');
    const soup = /(湯|羹|紫米粥)/.test(soupText);
    if (soup && !coreRice && !coreNoodle) tags.add('soup');

    // 5. 甜品：偏乾、需要咀嚼的；名稱含湯／羹則不算甜品
    const dessert =
      /(雞蛋糕|豆花|剉冰|雪花冰|奶仙草冰|嫩仙草|滿溢仙草|布丁燒|芋圓|麻糬)/.test(core) ||
      (/冰$/.test(core) && !/(冰茶|冰飲|冰沙|冰咖啡)/.test(core));
    if (dessert && !soup) tags.add('dessert');

    // 6. 咖哩：疊加標籤，可與飯、麵、湯、餃子、單點並存
    if (curry) tags.add('curry');

    // 7. 單點：沒有任何主食／湯／甜品時才成立（咖哩不會壓制單點）
    const hasMain = Array.from(tags).some(t => t !== 'curry');
    if (!hasMain) {
      if (/(烤|炸|雞排|鹹酥雞|天婦羅|雞塊|脆薯|薯條|地瓜|甜不辣|花枝丸|米血|糯米腸|雞皮|雞軟骨|銀絲卷|土魠魚|唐揚|卡拉|月亮蝦餅|蘿蔔糕|涼拌|豆干|豆腐|隔間肉|時蔬|燙青菜|豆芽菜|泡菜|滷蛋|魯蛋|皮蛋|烘蛋|高麗菜|去骨雞腿|單點|小菜|毛豆|海帶|筍乾|油豆腐|貢丸串|黑輪)/.test(core)) {
        tags.add('side');
      }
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

  function classifyMealCached(mealName, storeName) {
    const key = storeName + '\u0001' + mealName;
    let r = classifyCache.get(key);
    if (!r) {
      r = classifyMealMulti(mealName, storeName);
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

        <div class="mh-right-group">
          <span class="mh-status-text">
            <span class="mh-status-hint">提示：點擊卡片上 ☆ 可切換收藏</span>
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

    document.getElementById('mh-reset-btn').addEventListener('click', () => {
      state.viewMode = 'all';
      state.scopeMode = 'store';
      state.sortField = 'default';
      state.sortOrder = 'asc';
      state.minPrice = '';
      state.maxPrice = '';
      state.hideSoldOut = false;
      state.category = null;

      document.querySelectorAll('#mh-view-switch button').forEach(b => b.classList.toggle('active', b.dataset.val === 'all'));
      document.querySelectorAll('#mh-scope-switch button').forEach(b => b.classList.toggle('active', b.dataset.val === 'store'));
      document.querySelectorAll('#mh-field-switch button').forEach(b => b.classList.toggle('active', b.dataset.val === 'default'));
      syncOrderSwitchState();

      minInput.value = '';
      maxInput.value = '';
      document.getElementById('mh-hide-soldout').checked = false;
      document.querySelectorAll('#mh-cat-list button').forEach(b => b.classList.remove('active'));

      clearRandomHighlight();
      applyAll();
    });

    document.getElementById('mh-random-btn').addEventListener('click', () => {
      clearRandomHighlight();
      const candidates = allCards.filter(item => item.visible && !item.isSoldOut);
      if (candidates.length === 0) {
        openModal({
          title: 'ℹ️ 提示',
          desc: '目前篩選條件下沒有可點購的餐點，請先放寬篩選條件再試試！',
          cancelText: '知道了'
        });
        return;
      }
      const picked = candidates[Math.floor(Math.random() * candidates.length)];
      picked.el.classList.add('mh-random-picked');
      lastPickedCard = picked.el;

      scrollCardIntoView(picked.el, 'smooth');
      clearTimeout(scrollFixTimer);
      scrollFixTimer = setTimeout(() => {
        if (lastPickedCard === picked.el) scrollCardIntoView(picked.el, 'auto');
      }, 700);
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

  function updateCardStar(item) {
    if (!item.favBtn) return;
    const isFav = state.favorites.has(item.favKey);
    item.favBtn.innerHTML = createStarSvg(isFav);
    item.favBtn.title = isFav ? '點擊取消收藏' : '點擊加入收藏';
    item.favBtn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
  }

  function toggleFavorite(item) {
    if (state.favorites.has(item.favKey)) {
      state.favorites.delete(item.favKey);
    } else {
      state.favorites.add(item.favKey);
    }
    saveFavorites();
    allCards.forEach(c => {
      if (c.favKey === item.favKey) {
        updateCardStar(c);
      }
    });
    if (state.viewMode === 'fav') {
      applyAll();
    } else {
      updateStatusCount();
    }
  }

  // 所有分類（主分類與次要分類）一律只顯示圖示，完整名稱放在 title / aria-label
  function renderCatBadges(metaRow, favBtn, keys) {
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
      metaRow.insertBefore(el, favBtn);
    });
    metaRow.dataset.catSig = sig;
  }

  function decorateCard(cardEl, storeName, origGrid, origIndex, favKey) {
    const h3 = cardEl.querySelector('h3');
    const mealName = h3 ? h3.textContent.trim() : '未命名餐點';
    const price = parsePrice(cardEl);
    const isSoldOut = detectSoldOut(cardEl);
    const categoryKeys = classifyMealCached(mealName, storeName);

    let metaRow = cardEl.querySelector('.mh-card-meta-row');
    let favBtn = metaRow ? metaRow.querySelector('.mh-fav-btn') : null;

    if (!metaRow || !favBtn) {
      if (metaRow) metaRow.remove();
      metaRow = document.createElement('div');
      metaRow.className = 'mh-card-meta-row';

      const storeBadge = document.createElement('span');
      storeBadge.className = 'mh-badge-store';
      storeBadge.textContent = storeName;
      storeBadge.title = storeName;

      favBtn = document.createElement('button');
      favBtn.type = 'button';
      favBtn.className = 'mh-fav-btn';

      metaRow.appendChild(storeBadge);
      metaRow.appendChild(favBtn);
      renderCatBadges(metaRow, favBtn, categoryKeys);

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
      renderCatBadges(metaRow, favBtn, categoryKeys);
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
      visible: true
    };

    itemByEl.set(cardEl, item);
    updateCardStar(item);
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
    return !cardEl.dataset.mhProcessed || !cardEl.querySelector('.mh-card-meta-row .mh-fav-btn');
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
    const text = `顯示 ${shown} / ${total} 道餐點（已收藏 ${favCount} 項）`;
    if (countEl.textContent !== text) countEl.textContent = text;
  }

  /* ---------- 全域事件（只註冊一次） ---------- */

  function onFavEvent(e) {
    const target = e.target;
    if (!target || !target.closest) return;
    const btn = target.closest('.mh-fav-btn');
    if (!btn) return;

    // 只攔截星號本身；其他按鈕（含加入午餐袋）完全不經過這裡
    e.stopPropagation();
    e.stopImmediatePropagation();

    if (e.type !== 'click') return;
    e.preventDefault();

    const card = btn.closest('article.mealcard');
    if (!card) return;
    let item = itemByEl.get(card);
    if (!item || item.favBtn !== btn) {
      scanCards(false);
      item = itemByEl.get(card);
    }
    if (item) toggleFavorite(item);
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
