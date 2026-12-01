/* =========================================================
   城堡物语 v2 · 主逻辑
   简化循环：雇人 → 建造 → 生产 → 行商卖钱 → 进入城堡修房间
   ========================================================= */
(function () {
  "use strict";

  const D = window.GameData;
  const I = window.Icons;
  const A = window.GameAudio;
  const $ = function (s, r) { return (r || document).querySelector(s); };
  const $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  const RES_ORDER = ["gold", "wood", "stone", "food"];
  const WORKER_MAP = {};
  D.WORKERS.forEach(function (w) { WORKER_MAP[w.id] = w; });
  const BUILDING_MAP = {};
  D.BUILDINGS.forEach(function (b) { BUILDING_MAP[b.id] = b; });

  let state = null;
  let started = false;
  let lastFrame = 0;
  let muted = false;
  let saveExists = false;
  let tradeNote = "";
  let lastFocus = null;
  let resizeObserver = null;
  let toastSeq = 0;

  const ui = {
    tab: "build",
    modalOpen: false,
    dialogueOpen: false,
    startHidden: false,
    guideSig: "",
    ledgerAccum: 0,
    questCheckAccum: 0,
    guideCheckAccum: 0,
    guideUiAccum: 0,
    uiAccum: 0,
    audioAccum: 0,
    saveAccum: 0,
    dailyAccum: 0,
    lastSavedAt: 0,
    lastRes: {},
    lastWeather: "",
    lastSoundMuted: null,
    highlightWorker: null,
    highlightArea: null,
    guideTarget: null,
    dialogue: null,
    festivalPrevSpeed: 1,
    lastMealDay: 0,
    hintIndex: 0,
    sidebarCollapsed: false,
    tradeTab: "sell",
    debugMode: false,
    placement: null,
    decorMode: false,
    dragRoom: null,
    dragDecor: null,
    painting: false,
    paintStart: null,
    tileBrush: null,
    ready: false,
    sections: { rooms: false, shops: false, decor: false },
    teachQueue: [],
    progressTick: 0,
    tileTool: "paint",
    tileHistory: [],
    moveSel: null,
    tileGesture: false
  };

  /* =========================================================
     初始化
     ========================================================= */
  function init() {
    muted = safeStorageGet(D.MUTE_KEY) === "1";
    I.paintDataIcons();
    buildResourceStrip();
    const steward = $("#stewardPortrait");
    if (steward) steward.src = I.npcPortrait("samuel");
    initScene();
    ui.lowPower = (window.innerWidth <= 1100 || window.innerHeight <= 620 || (navigator.maxTouchPoints || 0) > 0) && window.devicePixelRatio <= 3;
    if (window.CastleScene && window.CastleScene.setRenderScale) {
      window.CastleScene.setRenderScale(ui.lowPower ? 1.25 : 1.75);
      if (window.CastleScene.setLowPower) window.CastleScene.setLowPower(ui.lowPower);
    }
    if (window.CoverArt) window.CoverArt.init($("#coverCanvas"));
    bindEvents();
    detectSave();
    const previewSave = peekSave();
    state = (previewSave && normalizeState(previewSave)) || createInitialState();
    setSpeedButtons(1);
    renderAll(true);
    fitScene();
    const prefs = loadPrefs();
    ui.ready = true;
    if (prefs && prefs.ledgerWidth) applyLedgerWidth(prefs.ledgerWidth);
    if (prefs && prefs.sections) ui.sections = Object.assign(ui.sections, prefs.sections);
    if (prefs && prefs.sidebarCollapsed) setSidebarCollapsed(true);
    if (window.ResizeObserver) {
      resizeObserver = new ResizeObserver(fitScene);
      const holder = $("#sceneHolder");
      if (holder) resizeObserver.observe(holder);
    }
    let fitQueued = false;
    const queueFit = function () {
      if (fitQueued) return;
      fitQueued = true;
      requestAnimationFrame(function () { fitQueued = false; fitScene(); });
    };
    window.addEventListener("resize", queueFit);
    window.addEventListener("orientationchange", function () { setTimeout(queueFit, 120); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitScene);
    requestAnimationFrame(loop);
    updateSoundButton();
    updateStartScreen(peekSave());
  }

  function initScene() {
    window.CastleScene.init($("#scene"), {
      onBuilding: function (id) {
        const b = BUILDING_MAP[id];
        if (b && b.scene === "indoor") return;
        openAreaModal(id);
      },
      onShop: function (id) { openShopManageModal(id); },
      onResident: function (id) {
        const r = (state.genericResidents || []).filter(function (x) { return x.id === id; })[0];
        if (!r) return;
        const klass = D.GUEST_CLASSES.filter(function (c) { return c.id === (r.klass || "resident"); })[0];
        openCharacterModal({
          name: r.name, klass: r.klass || "resident", variant: r.variant || 0,
          role: klass ? klass.name : "居民", floor: r.floor || 0,
          view: state.view, status: klass ? klass.effectShort : "在城堡里生活"
        });
      },
      onCore: function (id) {
        const info = window.CastleScene && window.CastleScene.coreInfo ? window.CastleScene.coreInfo(id) : null;
        if (!info) return;
        openCharacterModal({
          name: info.name, klass: info.klass, variant: 0,
          role: info.role, view: "indoor", status: "在大厅里走动"
        });
      },
      onWorker: function (id) {
        if (!started) return;
        const w = WORKER_MAP[id];
        if (!w) return;
        const hired = state.workers[id] && state.workers[id].hired;
        openCharacterModal({
          name: w.name, klass: "resident", variant: 0, role: w.role || "工匠",
          view: "outdoor", status: hired ? "正在庭院里工作" : "还没有被雇佣",
          note: w.desc || "点击居民页可以雇佣或查看状态。"
        });
      },
      onCat: function () {
        if (!started) return;
        toast("呼噜呼噜……猫在阳光下翻了个身。它不负责生产，但负责让大家觉得像家。", "good", "heart");
      },
      onPlayer: function () {
        if (!started) return;
        ui.tab = "journal";
        renderLedger(true);
        updateTabs();
        toast("你翻开手记。城堡的每一步都记在这里。", "neutral", "book");
      },
      onCastle: function () {
        if (!started || ui.modalOpen) return;
        openCastleModal();
      },
      onCastleGate: function () {
        if (!started || ui.modalOpen) return;
        if (!state.interiorUnlocked) toast("城堡内部还没有开放。先在庭院建成两座建筑。", "bad", "lock");
        else switchView("indoor");
      },
      onTerritory: function (view) {
        if (!started || ui.modalOpen) return;
        switchView(view);
      },
      onLandPlot: function (index) {
        if (!started || ui.modalOpen || state.view !== "land") return;
        openLandPlotModal(index);
      },
      onLandShop: function (index) {
        if (!started || ui.modalOpen || state.view !== "land") return;
        buildLandShop(index);
      },
      onStairs: function () {
        if (!started || ui.modalOpen || state.view !== "expansion") return;
        goDownstairs();
      },
      onSocial: function (idA, idB) {
        if (!started || ui.modalOpen) return;
        onSocial(idA, idB);
      }
    });
  }

  function buildResourceStrip() {
    const strip = $("#resourceStrip");
    strip.innerHTML = RES_ORDER.map(function (key) {
      const r = D.RESOURCES[key];
      return '<div class="resource-pill" data-res-pill="' + key + '" title="' + r.name + "：" + r.hint + '">' +
        '<img src="' + I.icon(r.icon) + '" alt="">' +
        '<div class="res-copy"><span class="res-name">' + r.name + '</span>' +
        '<span class="res-value" id="resVal-' + key + '">0</span>' +
        '<span class="res-rate" id="resRate-' + key + '">' + (key === "gold" ? "靠行商" : "+0/分") + "</span></div></div>";
    }).join("");
    RES_ORDER.forEach(function (k) { ui.lastRes[k] = 0; });
  }

  /* =========================================================
     状态
     ========================================================= */
  function createInitialState() {
    const workers = {};
    D.WORKERS.forEach(function (w) { workers[w.id] = { hired: false }; });
    const buildings = {};
    D.BUILDINGS.forEach(function (b) { buildings[b.id] = { status: "locked", progress: 0, level: 1 }; });
    return {
      version: D.VERSION,
      day: 1,
      dayProgress: (D.START_HOUR - 6) / 24,
      speed: 1,
      weather: "clear",
      view: "outdoor",
      resources: { gold: 50, wood: 22, stone: 6, food: 10 },
      workers: workers,
      buildings: buildings,
      guideIndex: 0,
      interiorUnlocked: false,
      expansionUnlocked: false,
      menus: [],
      shops: { bakery: { status: "locked", level: 1 }, smithy: { status: "locked", level: 1 }, general: { status: "locked", level: 1 }, fishmonger: { status: "locked", level: 1 }, flower: { status: "locked", level: 1 } },
      expansionFloors: [{}],
      expansionFloorCount: 1,
      nextRoomId: 1,
      decor: [[]],
      floorTiles: [{}],
      tileStock: [{}],
      interiorDecor: null,
      floorSkins: { 0: { owned: ["stone"], selected: "stone" } },
      interiorSkin: { owned: ["stone"], selected: "stone" },
      menuDays: {},
      tipsSeen: {},
      castleName: "风息堡",
      warehouseRooms: [],
      warehouseTiles: {},
      kitchenFresh: 0,
      land: { crops: {}, harvested: {}, plots: [
        { unlocked: true, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null },
        { unlocked: false, crop: null, growth: 0, ready: false, plantedDay: null }
      ], shops: [null, null], cropsSeen: {} },
      currentFloor: 0,
      trade: { day: 1, bought: { wood: 0, stone: 0, food: 0 } },
      genericResidents: [],
      nextGenericId: 1,
      relations: {},
      flags: { introSeen: false, enteredCastle: false, festivalHeld: false, festivalDay: null, chapelBuilt: false, expVisited: false },
      expGuideIndex: 0,
      lastMeal: { day: 1, fed: true, upkeep: 0, residents: 0 },
      stats: { hired: 0, built: 0, soldWood: 0, soldStone: 0, soldFood: 0, playSeconds: 0 },
      log: [
        { day: 1, text: "你回到了风息堡。这里只剩断墙和一间还没塌的厨房。", kind: "good" },
        { day: 1, text: "老管家塞缪尔说：先请木匠，修伐木场，再把木头卖给行商。", kind: "info" }
      ],
      startedAt: Date.now(),
      lastSavedAt: 0
    };
  }

  function normalizeState(raw) {
    if (!raw || raw.version !== D.VERSION) return null;
    const base = createInitialState();
    const s = Object.assign(base, raw);
    s.resources = Object.assign({}, base.resources, raw.resources || {});
    Object.keys(base.resources).forEach(function (k) {
      const n = Number(s.resources[k]);
      s.resources[k] = isFinite(n) ? Math.max(0, n) : 0;
    });
    s.workers = {};
    D.WORKERS.forEach(function (w) {
      const saved = raw.workers && raw.workers[w.id] ? raw.workers[w.id] : {};
      s.workers[w.id] = { hired: !!saved.hired };
    });
    s.buildings = {};
    D.BUILDINGS.forEach(function (b) {
      const saved = raw.buildings && raw.buildings[b.id] ? raw.buildings[b.id] : {};
      let status = ["locked", "available", "building", "built"].indexOf(saved.status) >= 0 ? saved.status : "locked";
      s.buildings[b.id] = {
        status: status,
        progress: status === "built" ? 1 : clamp(Number(saved.progress) || 0, 0, 0.999),
        level: clamp(Math.floor(Number(saved.level) || 1), 1, D.MAX_BUILDING_LEVEL)
      };
    });
    s.day = Math.max(1, Number(s.day) || 1);
    s.dayProgress = clamp(Number(s.dayProgress) || 0, 0, 0.9999);
    s.speed = [0, 1, 2, 3].indexOf(Number(s.speed)) >= 0 ? Number(s.speed) : 1;
    s.weather = ["clear", "cloudy", "rain"].indexOf(s.weather) >= 0 ? s.weather : "clear";
    s.view = ["outdoor", "indoor", "expansion", "land"].indexOf(s.view) >= 0 ? s.view : "outdoor";
    s.guideIndex = clamp(Number(s.guideIndex) || 0, 0, D.GUIDE.length);
    s.flags = Object.assign({ introSeen: true, enteredCastle: false, festivalHeld: false, festivalDay: null, chapelBuilt: false, expVisited: false }, raw.flags || {});
    // 扩建层引导：旧存档若已举办过庆典则视为已玩过扩建层，不再重复引导
    s.expGuideIndex = raw.expGuideIndex === undefined
      ? (s.flags.festivalHeld ? EXP_GUIDE.length : 0)
      : clamp(Number(raw.expGuideIndex) || 0, 0, EXP_GUIDE.length);
    s.lastMeal = Object.assign({ day: 1, fed: true, upkeep: 0, residents: 0 }, raw.lastMeal || {});
    s.stats = Object.assign({ hired: 0, built: 0, soldWood: 0, soldStone: 0, soldFood: 0, playSeconds: 0 }, raw.stats || {});
    if (!Array.isArray(s.log)) s.log = base.log;

    // 修复解锁关系
    D.BUILDINGS.forEach(function (b) {
      const bs = s.buildings[b.id];
      if (b.scene === "outdoor") {
        const w = b.worker && s.workers[b.worker];
        if (statusSafe(bs) === "locked" && w && w.hired) bs.status = "available";
        if (bs.status === "built" && b.worker) s.workers[b.worker].hired = true;
      } else {
        if (bs.status === "built" && b.worker) s.workers[b.worker].hired = true;
      }
    });
    s.interiorUnlocked = !!s.interiorUnlocked || D.countOutdoorBuilt(s) >= 2;
    D.BUILDINGS.forEach(function (b) {
      if (b.scene === "indoor") {
        const bs = s.buildings[b.id];
        if (bs.status === "locked" && s.interiorUnlocked && b.id !== "chapel") bs.status = "available";
        if (b.id === "chapel") {
          const fourRooms = ["kitchen", "study", "barracks", "storeroom"].every(function (id) {
            return s.buildings[id].status === "built";
          });
          if (fourRooms && bs.status === "locked") bs.status = "available";
        }
      }
    });
    if (!s.interiorUnlocked && s.view === "indoor") s.view = "outdoor";
    if (s.buildings.chapel.status === "built") s.flags.chapelBuilt = true;
    // 新系统：菜单、商铺、扩建、面具居民
    s.menus = Array.isArray(raw.menus) ? raw.menus.filter(function (id) {
      return D.MENUS.some(function (m) { return m.id === id; });
    }) : [];
    const shopBase = { bakery: "locked", smithy: "locked", general: "locked" };
    s.shops = {};
    D.SHOPS.forEach(function (shop) {
      const saved = raw.shops && raw.shops[shop.id] && raw.shops[shop.id].status;
      s.shops[shop.id] = { status: ["locked", "available", "built"].indexOf(saved) >= 0 ? saved : "locked" };
    });
    let roomSeq = 0;
    function cleanFloor(src) {
      const out = {};
      const slotsById = {};
      D.EXPANSION_SLOTS.forEach(function (slot) { slotsById[slot.id] = slot; });
      const assign = function (saved, fallbackSlot) {
        if (!saved) return;
        const type = D.EXPANSION_ROOMS.some(function (r) { return r.id === saved.type; }) ? saved.type : null;
        if (!type) return;
        const fp = D.ROOM_FOOTPRINTS[(D.EXPANSION_ROOMS.filter(function (r) { return r.id === type; })[0] || {}).size || "S"];
        const x = Number(saved.x);
        const y = Number(saved.y);
        const ok = isFinite(x) && isFinite(y) &&
          x >= D.FLOOR_GRID.left && y >= D.FLOOR_GRID.top &&
          x + fp.w <= D.FLOOR_GRID.right && y + fp.h <= D.FLOOR_GRID.bottom;
        const fx = ok ? x : (fallbackSlot ? fallbackSlot.x : D.FLOOR_GRID.left);
        const fy = ok ? y : (fallbackSlot ? fallbackSlot.y : D.FLOOR_GRID.top);
        roomSeq += 1;
        const id = "r" + roomSeq;
        out[id] = { id: id, type: type, level: clamp(Math.floor(Number(saved.level) || 1), 1, 3), x: fx, y: fy };
      };
      if (src && !Array.isArray(src)) {
        Object.keys(src).forEach(function (key) {
          const saved = src[key];
          if (!saved) return;
          // 旧槽位存档：按槽位坐标迁移；新存档自带 x/y
          assign(saved, slotsById[key] || null);
        });
      }
      return out;
    }
    if (Array.isArray(raw.expansionFloors) && raw.expansionFloors.length) {
      s.expansionFloors = raw.expansionFloors.slice(0, D.MAX_FLOORS).map(cleanFloor);
    } else if (raw.expansionRooms) {
      const legacy = {};
      ["e1","e2","e3","e4","e5","e6"].forEach(function (id, i) {
        if (raw.expansionRooms[id]) legacy["s" + (i + 1)] = raw.expansionRooms[id];
      });
      s.expansionFloors = [cleanFloor(legacy)];
    } else {
      s.expansionFloors = [cleanFloor({})];
    }
    if (!s.expansionFloors.length) s.expansionFloors = [cleanFloor({})];
    s.nextRoomId = Math.max(Number(raw.nextRoomId) || 0, roomSeq + 1);
    // 每层装饰
    const rawDecor = Array.isArray(raw.decor) ? raw.decor : [];
    s.decor = [];
    for (let i = 0; i < D.MAX_FLOORS; i++) {
      const list = Array.isArray(rawDecor[i]) ? rawDecor[i] : [];
      s.decor.push(list.filter(function (d) {
        return d && D.DECOR_ITEMS.some(function (it) { return it.id === d.type; }) && isFinite(Number(d.x)) && isFinite(Number(d.y));
      }).map(function (d, k) {
        return { id: "d" + i + "_" + k + "_" + Math.floor(Math.random() * 1000), type: d.type, x: Number(d.x), y: Number(d.y) };
      }));
    }
    s.interiorDecor = D.DECOR_SETS.some(function (set) { return set.id === raw.interiorDecor; }) ? raw.interiorDecor : null;
    if (!s.land.crops || typeof s.land.crops !== "object") s.land.crops = {};
    if (!s.land.harvested || typeof s.land.harvested !== "object") s.land.harvested = {};
    s.kitchenFresh = Math.max(0, Math.floor(Number(s.kitchenFresh) || 0));
    s.tipsSeen = raw.tipsSeen && typeof raw.tipsSeen === "object" ? raw.tipsSeen : {};
    s.castleName = (raw.castleName && typeof raw.castleName === "string" && raw.castleName.trim()) ? raw.castleName.trim().slice(0, 14) : "风息堡";
    s.warehouseTiles = raw.warehouseTiles && typeof raw.warehouseTiles === "object" ? raw.warehouseTiles : {};
    s.warehouseRooms = Array.isArray(raw.warehouseRooms) ? raw.warehouseRooms.filter(function (r) {
      return r && D.EXPANSION_ROOMS.some(function (t) { return t.id === r.type; });
    }).map(function (r) { return { type: r.type, level: clamp(Math.floor(Number(r.level) || 1), 1, 3) }; }) : [];
    s.menuDays = raw.menuDays && typeof raw.menuDays === "object" ? raw.menuDays : {};
    s.menus.forEach(function (id) { if (!s.menuDays[id]) s.menuDays[id] = 3; });
    // 地砖：每层独立购买与铺设
    const rawTiles = Array.isArray(raw.floorTiles) ? raw.floorTiles : [];
    const rawStock = Array.isArray(raw.tileStock) ? raw.tileStock : [];
    s.floorTiles = [];
    s.tileStock = [];
    for (let i = 0; i < D.MAX_FLOORS; i++) {
      const tiles = rawTiles[i] && typeof rawTiles[i] === "object" ? rawTiles[i] : {};
      const clean = {};
      Object.keys(tiles).forEach(function (key) {
        const id = tiles[key];
        if (D.TILE_PACKS.some(function (p) { return p.id === id; }) && /^\d+,\d+$/.test(key)) clean[key] = id;
      });
      s.floorTiles.push(clean);
      const stock = rawStock[i] && typeof rawStock[i] === "object" ? rawStock[i] : {};
      const cleanStock = {};
      D.TILE_PACKS.forEach(function (p) { cleanStock[p.id] = Math.max(0, Math.floor(Number(stock[p.id]) || 0)); });
      s.tileStock.push(cleanStock);
    }
    // 地砖库存统一存进仓库（全楼层共用）：旧存档里按层存的库存并入仓库
    const wh = {};
    D.TILE_PACKS.forEach(function (p) {
      let n = Math.max(0, Math.floor(Number(s.warehouseTiles[p.id]) || 0));
      s.tileStock.forEach(function (st) { n += st[p.id] || 0; });
      if (n > 0) wh[p.id] = n;
    });
    s.warehouseTiles = wh;
    s.tileStock = s.tileStock.map(function () { return {}; });
    s.expansionFloorCount = clamp(Math.floor(Number(raw.expansionFloorCount) || 1), 1, D.MAX_FLOORS);
    // 有房间的楼层必须计入解锁层数
    s.expansionFloors.forEach(function (floor, i) {
      if (Object.keys(floor).some(function (k) { return !!floor[k]; })) s.expansionFloorCount = Math.max(s.expansionFloorCount, i + 1);
    });
    s.currentFloor = clamp(Number(raw.currentFloor) || 0, 0, s.expansionFloorCount - 1);
    s.floorSkins = {};
    const rawSkins = raw.floorSkins || {};
    Object.keys(rawSkins).forEach(function (key) {
      const idx = Number(key);
      if (!isFinite(idx) || idx < 0 || idx >= D.MAX_FLOORS) return;
      const src = rawSkins[key] || {};
      const owned = Array.isArray(src.owned) ? src.owned.filter(function (id) {
        return D.FLOOR_SKINS.some(function (sk) { return sk.id === id; });
      }) : [];
      if (owned.indexOf("stone") < 0) owned.push("stone");
      const selected = D.FLOOR_SKINS.some(function (sk) { return sk.id === src.selected; }) && owned.indexOf(src.selected) >= 0 ? src.selected : "stone";
      s.floorSkins[idx] = { owned: owned, selected: selected };
    });
    if (!s.floorSkins[0]) s.floorSkins[0] = { owned: ["stone"], selected: "stone" };
    const rawInterior = raw.interiorSkin || {};
    const interiorOwned = Array.isArray(rawInterior.owned) ? rawInterior.owned.filter(function (id) {
      return D.FLOOR_SKINS.some(function (sk) { return sk.id === id; });
    }) : [];
    if (interiorOwned.indexOf("stone") < 0) interiorOwned.push("stone");
    s.interiorSkin = {
      owned: interiorOwned,
      selected: D.FLOOR_SKINS.some(function (sk) { return sk.id === rawInterior.selected; }) && interiorOwned.indexOf(rawInterior.selected) >= 0 ? rawInterior.selected : "stone"
    };
    const rawLand = raw.land || {};
    const rawPlots = Array.isArray(rawLand.plots) ? rawLand.plots : [];
    s.land = { plots: [] };
    for (let i = 0; i < D.LAND_PLOT_RECTS.length; i++) {
      const src = rawPlots[i] || {};
      const crop = D.CROPS.some(function (c) { return c.id === src.crop; }) ? src.crop : null;
      s.land.plots.push({
        unlocked: i === 0 ? true : !!src.unlocked,
        crop: src.unlocked ? crop : null,
        growth: clamp(Number(src.growth) || 0, 0, 4),
        level: clamp(Number(src.level) || 1, 1, 3),
        ready: !!(src.unlocked && crop && src.ready),
        plantedDay: Number(src.plantedDay) || null
      });
    }
    const rawLandShops = Array.isArray(rawLand.shops) ? rawLand.shops : [];
    s.land.shops = [0, 1].map(function (i) {
      const id = rawLandShops[i];
      return D.LAND_SHOPS.some(function (sh) { return sh.id === id; }) ? id : null;
    });
    s.land.cropsSeen = {};
    Object.keys(rawLand.cropsSeen || {}).forEach(function (id) {
      if (D.CROPS.some(function (c) { return c.id === id; })) s.land.cropsSeen[id] = true;
    });
    s.genericResidents = Array.isArray(raw.genericResidents) ? raw.genericResidents.filter(function (r) {
      return r && D.MASK_TYPES.some(function (m) { return m.id === r.type; });
    }).map(function (r) {
      const klass = D.GUEST_CLASSES.some(function (c) { return c.id === r.klass; }) ? r.klass : "resident";
      return {
        id: Number(r.id) || 0,
        type: r.type,
        klass: klass,
        floor: clamp(Number(r.floor) || 0, 0, D.MAX_FLOORS - 1),
        variant: Number(r.variant) || 0,
        name: String(r.name || "面具居民")
      };
    }) : [];
    s.nextGenericId = Math.max(1, Number(raw.nextGenericId) || 1);
    s.trade = Object.assign({ day: s.day, bought: { wood: 0, stone: 0, food: 0 } }, raw.trade || {});
    s.trade.bought = Object.assign({ wood: 0, stone: 0, food: 0 }, s.trade.bought || {});
    Object.keys(s.trade.bought).forEach(function (k) {
      s.trade.bought[k] = Math.max(0, Math.floor(Number(s.trade.bought[k]) || 0));
    });
    if (s.trade.day !== s.day) s.trade = { day: s.day, bought: { wood: 0, stone: 0, food: 0 } };
    s.expansionUnlocked = !!raw.expansionUnlocked || ["kitchen","study","barracks","storeroom","chapel"].every(function (id) {
      return s.buildings[id] && s.buildings[id].status === "built";
    });
    if (s.view === "expansion" && !s.expansionUnlocked) s.view = "outdoor";
    refreshShopUnlocks(s);
    if (s.buildings.chapel.status === "built") s.flags.chapelBuilt = true;
    s.version = D.VERSION;
    return s;
  }

  function statusSafe(bs) { return bs ? bs.status : "locked"; }

  function peekSave() {
    try {
      const raw = storageGet(D.SAVE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.version === D.VERSION ? parsed : null;
    } catch (e) { return null; }
  }

  function detectSave() {
    const saved = peekSave();
    saveExists = !!saved;
    updateStartScreen(saved);
  }

  function saveState(silent) {
    if (!started || !state) return;
    try {
      state.lastSavedAt = Date.now();
      if (!storageSet(D.SAVE_KEY, JSON.stringify(state))) throw new Error("save failed");
      saveExists = true;
      ui.lastSavedAt = state.lastSavedAt;
      if (!silent) updateSaveStatus();
    } catch (e) {
      const el = $("#saveStatus");
      if (el) el.textContent = "无法写入自动存档";
    }
  }

  function updateSaveStatus() {
    const el = $("#saveStatus");
    if (!el) return;
    if (!ui.lastSavedAt) { el.textContent = "自动存档已开启"; return; }
    const d = new Date(ui.lastSavedAt);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    el.textContent = "已保存 · " + hh + ":" + mm;
  }

  // 存储：小红书容器内由 storage.js 提供 window.CastleStore（优先用容器 Storage API），否则用浏览器 localStorage
  function storageGet(k) {
    const S = window.CastleStore;
    if (S) return S.getItem(k);
    return localStorage.getItem(k);
  }
  function storageSet(k, v) {
    const S = window.CastleStore;
    if (S) return S.setItem(k, v) !== false;
    localStorage.setItem(k, v);
    return true;
  }
  function safeStorageGet(k) { try { return storageGet(k); } catch (e) { return null; } }
  function safeStorageSet(k, v) { try { storageSet(k, v); } catch (e) { /* ignore */ } }

  /* =========================================================
     开始 / 继续
     ========================================================= */
  function updateStartScreen(saved) {
    const continueBtn = $("#continueBtn");
    if (!continueBtn) return;
    if (saved) {
      continueBtn.hidden = false;
      continueBtn.textContent = "继续经营 · 第 " + saved.day + " 天";
      continueBtn.classList.remove("btn-ghost");
      continueBtn.classList.add("btn-gold");
      const newBtn = $("#newGameBtn");
      if (newBtn) { newBtn.classList.remove("btn-gold"); newBtn.classList.add("btn-ghost"); }
      const foot = $(".start-foot");
      if (foot) foot.textContent = "已有城堡存档 · 选择新故事会覆盖旧存档";
    } else {
      continueBtn.hidden = true;
    }
  }

  function ensureAudio() {
    try {
      A.init();
      A.setMuted(muted);
      A.startMusic();
      updateAudioEnvironment();
    } catch (e) { /* ignore */ }
    updateSoundButton();
  }

  function hideStart() {
    if (window.CoverArt) window.CoverArt.stop();
    if (ui.startHidden) return;
    ui.startHidden = true;
    const screen = $("#startScreen");
    screen.classList.add("hidden");
    setTimeout(function () { screen.style.display = "none"; }, 500);
  }

  function beginNewGame() {
    closeModal(true);
    hideStart();
    ensureAudio();
    state = createInitialState();
    started = true;
    state.speed = 1;
    ui.tab = "build";
    ui.guideSig = "";
    ui.lastSavedAt = 0;
    ui.highlightWorker = null;
    ui.highlightArea = null;
    setSpeedButtons(1);
    renderAll(true);
    saveState(true);
    openRenameModal(true);
  }

  function continueGame() {
    const saved = peekSave();
    const loaded = saved && normalizeState(saved);
    if (!loaded) { beginNewGame(); return; }
    closeModal(true);
    hideStart();
    ensureAudio();
    state = loaded;
    started = true;
    state.speed = 1;
    ui.tab = "build";
    ui.guideSig = "";
    ui.lastSavedAt = saved.lastSavedAt || 0;
    setSpeedButtons(1);
    renderAll(true);
    updateSaveStatus();
    toast("欢迎回来，殿下。" + cname() + "等了你 " + state.day + " 天。", "gold", "crest");
  }

  function cname() { return (state && state.castleName) || "风息堡"; }

  function showIntroDialogue() {
    showDialogue({
      npc: "samuel",
      lines: [
        "殿下，您终于回来了。" + cname() + "只剩断墙，地窖里还剩一点木材和金币。",
        "先在城门口请木匠巴特。修好伐木场，他就会自动生产木材。",
        "木材不仅能修房子，也能卖给门口的行商换金币。有了金币，才能请石匠、农夫，打开更多区域。",
        "记住：每个人每天都要吃饭。吃得饱，大家干活才更快。城堡里还有很多房间在等我们。"
      ],
      onDone: function () {
        state.flags.introSeen = true;
        addLog("塞缪尔把城堡钥匙交给了你。", "good");
        renderAll(true);
        saveState();
        toast("点击金色按钮就能雇佣巴特，不用自己找。", "gold", "people");
      }
    });
  }

  /* =========================================================
     循环
     ========================================================= */
  let lastDraw = 0;
  function loop(now) {
    const dt = Math.min(0.08, Math.max(0, (now - lastFrame) / 1000)) || 0;
    lastFrame = now;
    const minFrame = ui.lowPower ? 30 : 0;
    if (minFrame && now - lastDraw < minFrame) {
      requestAnimationFrame(loop);
      return;
    }
    lastDraw = now;
    if (started && !ui.modalOpen && !ui.dialogueOpen && state && state.speed > 0) {
      updateGame(dt * state.speed);
    }
    if (started && window.CastleScene) window.CastleScene.draw(dt, state);
    if (started) updateRealtimeUI(dt);
    requestAnimationFrame(loop);
  }

  function updateGame(dt) {
    if (state) {
      ui.progressTick = (ui.progressTick || 0) + dt;
      if (ui.progressTick > 0.25) {
        ui.progressTick = 0;
        const working = D.BUILDINGS.some(function (b) { return state.buildings[b.id].status === "building"; });
        if (working) updateProgressWidget();
      }
    }
    if (!state) return;
    state.stats.playSeconds += dt;
    state.dayProgress += dt / D.DAY_LENGTH;
    while (state.dayProgress >= 1) {
      state.dayProgress -= 1;
      onNewDay();
    }
    produce(dt);
    D.BUILDINGS.forEach(function (b) {
      const bs = state.buildings[b.id];
      if (bs.status !== "building") return;
      bs.progress += dt / b.time;
      if (bs.progress >= 1) {
        bs.progress = 1;
        completeBuilding(b);
      }
    });
    ui.guideCheckAccum += dt;
    if (ui.guideCheckAccum >= 0.35) {
      ui.guideCheckAccum = 0;
      checkGuide();
    }
    // 关系心跳：即使没有在路上撞见，也会定期发生互动
    if (state.view === "outdoor" && state.genericResidents.length >= 2) {
      ui.socialAccum = (ui.socialAccum || 0) + dt;
      if (ui.socialAccum >= 9) {
        ui.socialAccum = 0;
        const pool = state.genericResidents.slice(0, 8);
        const i = Math.floor(Math.random() * pool.length);
        let j = Math.floor(Math.random() * pool.length);
        if (j === i) j = (j + 1) % pool.length;
        if (pool[i] && pool[j] && pool[i].id !== pool[j].id) onSocial(pool[i].id, pool[j].id);
      }
    }
    ui.saveAccum += dt;
    if (ui.saveAccum >= 5) {
      ui.saveAccum = 0;
      saveState(true);
    }
  }

  function produce(dt) {
    const eff = efficiencyInfo();
    D.BUILDINGS.forEach(function (b) {
      const bs = state.buildings[b.id];
      if (bs.status !== "built") return;
      if (!b.worker || !state.workers[b.worker] || !state.workers[b.worker].hired) return;
      let mult = eff.multiplier * outputMultiplier(b) * (b.id === "farm" && state.weather === "rain" ? 1.25 : 1);
      if (b.id === "farm") mult *= 1 + expansionBonuses().foodBonus;
      Object.keys(b.output || {}).forEach(function (res) {
        state.resources[res] = (state.resources[res] || 0) + b.output[res] * mult * dt;
      });
    });
    state.resources.gold += (residentGoldRate() + shopIncomeRate()) * dt;
  }

  function buildingLevel(id) {
    return state.buildings[id] ? state.buildings[id].level || 1 : 1;
  }

  function outputMultiplier(b) {
    return 1 + 0.30 * (buildingLevel(b.id) - 1);
  }

  function kitchenFoodReduction() {
    const built = state.buildings.kitchen.status === "built";
    if (!built) return 0;
    return 1 + Math.floor((buildingLevel("kitchen") - 1) / 2);
  }

  function studyProductionBonus() {
    if (state.buildings.study.status !== "built") return 0;
    return 0.05 * (buildingLevel("study") - 1);
  }

  function storeroomSellBonus() {
    if (state.buildings.storeroom.status !== "built") return 0;
    return 0.10 * (buildingLevel("storeroom") - 1);
  }

  function roomSatisfactionBonus() {
    let n = 0;
    ["kitchen","study","barracks","storeroom","chapel"].forEach(function (id) {
      if (state.buildings[id].status === "built") n += (buildingLevel(id) - 1) * 2;
    });
    return n;
  }

  function upgradeCost(b) {
    const lv = buildingLevel(b.id);
    if (lv >= D.MAX_BUILDING_LEVEL) return null;
    if (b.id === "lumber") return { wood: 12 * lv, gold: 10 * lv };
    if (b.id === "farm") return { wood: 10 * lv, gold: 10 * lv, food: 4 * lv };
    if (b.id === "quarry") return { wood: 14 * lv, stone: 8 * lv, gold: 12 * lv };
    return { wood: 10 * lv, stone: 8 * lv, gold: 22 * lv };
  }

  function upgradeEffectText(b) {
    const lv = buildingLevel(b.id);
    if (lv >= D.MAX_BUILDING_LEVEL) return "已达到最高等级。";
    if (b.scene === "outdoor") return "产速 +30%（升级后 Lv." + (lv + 1) + "）。";
    if (b.id === "kitchen") return "每日口粮减免增加，满意度 +2。";
    if (b.id === "study") return "全城生产 +5%，满意度 +2。";
    if (b.id === "barracks") return "居民满意度 +2，驻守更安稳。";
    if (b.id === "storeroom") return "出售价格 +10%，满意度 +2。";
    if (b.id === "chapel") return "居民满意度 +2，城堡威望提高。";
    return "房间效果提高，满意度 +2。";
  }

  function upgradeBuilding(id) {
    if (!started) return;
    const b = BUILDING_MAP[id];
    const bs = state.buildings[id];
    if (!b || !bs || bs.status !== "built") { toast("先建成这个区域。", "bad", "lock"); return; }
    if (buildingLevel(id) >= D.MAX_BUILDING_LEVEL) { toast("已经达到最高等级。", "bad", "star"); return; }
    const cost = upgradeCost(b);
    if (!canAfford(cost)) { toast("扩建材料不够，还差：" + missingCostsText(cost), "bad", "hammer"); return; }
    payCost(cost);
    bs.level = buildingLevel(id) + 1;
    addLog("「" + b.name + "」扩建到 Lv." + bs.level + "。", "good");
    toast(b.name + " 升级到 Lv." + bs.level + "！" + upgradeEffectText(Object.assign({}, b, { scene: b.scene })), "gold", "star");
    A.sfx("complete");
    closeModal(true);
    ui.guideSig = "";
    renderAll(true);
    saveState();
  }

  function openUpgradeModal(id) {
    const b = BUILDING_MAP[id];
    const bs = state.buildings[id];
    if (!b || !bs || bs.status !== "built") return;
    const lv = buildingLevel(id);
    if (lv >= D.MAX_BUILDING_LEVEL) { toast(b.name + "已经达到 Lv." + D.MAX_BUILDING_LEVEL + "。", "good", "star"); return; }
    const cost = upgradeCost(b);
    const afford = canAfford(cost);
    openModal(
      modalHead(b.icon, b.scene === "indoor" ? "城堡房间 · 升级" : "庭院区域 · 扩建", b.name + " · Lv." + lv + " → Lv." + (lv + 1), "升级不需要重新施工，立刻生效。") +
      '<div class="modal-body"><div class="upgrade-preview"><div><span>当前等级</span><b>Lv.' + lv + "</b></div><div><span>下一等级</span><b>Lv." + (lv + 1) + "</b></div></div>" +
      '<div class="requirement"><img src="' + I.icon("sparkle") + '" alt="">' + upgradeEffectText(b) + "</div>" +
      '<div class="cost-row">' + costHTML(cost, true) + "</div>" +
      '<div class="modal-actions"><span class="modal-note">' + (afford ? "材料充足，可以立刻升级。" : "材料不足：" + missingCostsText(cost)) + "</span>" +
      '<button class="btn btn-ghost" data-action="close-modal">稍后</button>' +
      '<button class="btn btn-gold" data-action="upgrade-confirm" data-id="' + id + '"' + (afford ? "" : " disabled") + '>立刻升级</button></div></div>'
    );
  }

  function satisfactionInfo() {
    let score = 60;
    const reasons = [];
    const fed = state.lastMeal.fed !== false;
    if (fed) { score += 15; reasons.push({ label: "吃饱", value: 15, good: true }); }
    else { score -= 30; reasons.push({ label: "饿肚子", value: -30, good: false }); }
    const rooms = countResidents();
    const free = residentCapacity() - rooms;
    if (rooms > 0 && free >= 2) { score += 5; reasons.push({ label: "空间宽裕", value: 5, good: true }); }
    if (rooms > 0 && free <= 0) { score -= 5; reasons.push({ label: "空间已满", value: -5, good: false }); }
    let menuBonus = Math.min(20, state.menus.length * 4);
    menuBonus += Math.round(menuAffinity("missionary") * 100);
    if (menuBonus) { score += menuBonus; reasons.push({ label: "菜单丰富", value: menuBonus, good: true }); }
    const exp = expansionBonuses();
    if (exp.satisfaction) {
      score += exp.satisfaction;
      reasons.push({ label: "扩建层设施", value: exp.satisfaction, good: exp.satisfaction >= 0 });
    }
    const roomBonus = roomSatisfactionBonus();
    if (roomBonus) { score += roomBonus; reasons.push({ label: "房间升级", value: roomBonus, good: true }); }
    const shopCount = D.SHOPS.filter(function (sh) { return state.shops[sh.id].status === "built"; }).length;
    if (shopCount) { score += Math.min(3, shopCount); reasons.push({ label: "商铺服务", value: Math.min(3, shopCount), good: true }); }
    let guestSat = 0;
    state.genericResidents.forEach(function (r) { guestSat += guestClass(r.klass || "resident").satisfaction || 0; });
    if (guestSat) { score += Math.min(12, guestSat); reasons.push({ label: "客人满意度", value: Math.min(12, guestSat), good: true }); }
    if (state.expansionUnlocked && countResidents() > 0 && missionaryCount() === 0) {
      score -= 8;
      reasons.push({ label: "没有传教士", value: -8, good: false, detail: "居民产能 -20%" });
    }
    const missing = occupiedFloorsWithMissingFacilities();
    if (missing.length) {
      // 已在扩建层满意度中扣除，这里只作为说明
      reasons.push({ label: "缺少基础房间（效率下降）", value: -missingFacilityCount() * 8, good: false, detail: missing.map(function (m) { return "F" + m.floor + " 缺" + m.missing.join("/"); }).join("，") });
    }
    if (missing.length) score = Math.min(score, 72 - Math.min(10, missing.length * 4));
    score = clamp(Math.round(score), 0, 100);
    let mood = "满意";
    if (score < 25) mood = "想离开";
    else if (score < 45) mood = "不安";
    else if (score < 65) mood = "一般";
    else if (score < 85) mood = "满意";
    else mood = "非常满意";
    return { score: score, mood: mood, reasons: reasons, missing: missing };
  }

  function satisfactionMultiplier() {
    return 0.75 + satisfactionInfo().score / 100 * 0.45;
  }

  function countExpansionRoomsAll() {
    let n = 0;
    state.expansionFloors.forEach(function (rooms, i) { n += floorRoomList(i).length; });
    return n;
  }

  const CASTLE_STAGE_NAMES = ["断墙", "第一盏灯", "庭院苏醒", "旗帜升起", "石墙重立", "炊烟与书页", "兵营号角", "金顶初现", "风息重光"];

  function castleProgressStage() {
    return Math.min(8, D.countBuilt(state));
  }

  function castlePrestige() {
    let p = D.countHired(state) * 12 + state.genericResidents.length * 5;
    D.BUILDINGS.forEach(function (b) {
      const bs = state.buildings[b.id];
      if (bs.status === "built") p += b.scene === "outdoor" ? 18 : 22;
      p += (bs.level || 1) > 1 ? ((bs.level || 1) - 1) * 8 : 0;
    });
    D.SHOPS.forEach(function (sh) {
      if (state.shops[sh.id] && state.shops[sh.id].status === "built") p += 12;
    });
    p += countExpansionRoomsAll() * 8;
    state.expansionFloors.forEach(function (rooms, i) {
      floorRoomList(i).forEach(function (room) { p += (roomLevel(room) - 1) * 6; });
    });
    p += Math.max(0, state.expansionFloorCount - 1) * 30;
    p += state.menus.length * 4;
    return Math.round(p);
  }

  function castleLevelInfo() {
    const prestige = castlePrestige();
    let current = D.CASTLE_LEVELS[0];
    let next = null;
    D.CASTLE_LEVELS.forEach(function (l) {
      if (prestige >= l.min) current = l;
      else if (!next) next = l;
    });
    return { level: current.level, name: current.name, prestige: prestige, next: next };
  }

  function efficiencyInfo() {
    let bonus = 0;
    D.WORKERS.forEach(function (w) {
      if (state.workers[w.id] && state.workers[w.id].hired) bonus += w.bonus;
    });
    bonus += expansionBonuses().productionBonus + shopBonuses().productionBonus + studyProductionBonus() + ministerBonus() + menuAffinity("minister");
    const residents = countResidents();
    const fed = state.lastMeal.fed !== false;
    const sat = satisfactionInfo();
    const facilityPenalty = Math.max(0.55, 1 - missingFacilityCount() * 0.08);
    const multiplier = residents === 0 ? 1 : (1 + bonus) * (fed ? 1.1 : 0.7) * (0.75 + sat.score / 100 * 0.45) * facilityPenalty * missionaryPenalty();
    return {
      bonus: bonus,
      fed: fed,
      multiplier: multiplier,
      percent: Math.round((multiplier - 1) * 100),
      residents: residents,
      capacity: residentCapacity(),
      satisfaction: sat
    };
  }

  function countResidents() {
    return D.countHired(state) + state.genericResidents.length;
  }

  function menuMultiplier() {
    let mult = 1;
    state.menus.forEach(function (id) {
      const m = D.MENUS.filter(function (x) { return x.id === id; })[0];
      if (m) mult += m.bonus;
    });
    return mult * (1 + classCount("cook") * 0.05);
  }

  function floorRooms(index) {
    if (!state.expansionFloors[index]) state.expansionFloors[index] = {};
    return state.expansionFloors[index];
  }

  function currentFloorRooms() {
    return floorRooms(state.currentFloor || 0);
  }

  function roomTypeOf(room) {
    if (!room) return null;
    return D.EXPANSION_ROOMS.filter(function (r) { return r.id === room.type; })[0] || null;
  }

  function roomFootprint(type) {
    return D.ROOM_FOOTPRINTS[(type && type.size) || "S"] || D.ROOM_FOOTPRINTS.S;
  }

  function roomRectOf(room) {
    const type = roomTypeOf(room);
    const fp = roomFootprint(type);
    return { x: Number(room.x) || 0, y: Number(room.y) || 0, w: fp.w, h: fp.h };
  }

  function floorRoomList(index) {
    const rooms = floorRooms(index);
    return Object.keys(rooms).map(function (id) {
      const room = rooms[id];
      if (!room || !room.type || !roomTypeOf(room)) return null;
      room.id = id;
      return room;
    }).filter(Boolean);
  }

  function floorRoomCount(index) {
    return floorRoomList(index).length;
  }

  function floorHasType(index, typeId) {
    return floorRoomList(index).some(function (room) { return room.type === typeId; });
  }

  function floorRoomTypes(index) {
    return floorRoomList(index).map(roomTypeOf).filter(Boolean);
  }

  function roomLevel(room) {
    return clamp(Math.floor(Number(room && room.level) || 1), 1, 3);
  }

  function roomScale(room) {
    return 1 + (roomLevel(room) - 1) * 0.35;
  }

  function roomCapacity(type, room) {
    if (!type) return 0;
    return (type.capacity || 0) + (type.capacity ? roomLevel(room) - 1 : 0);
  }

  function floorRoomsDetailed(index) {
    return floorRoomList(index).map(function (room) {
      const type = roomTypeOf(room);
      const rect = roomRectOf(room);
      return { slot: { id: room.id, x: rect.x, y: rect.y, w: rect.w, h: rect.h, size: type.size }, room: room, type: type };
    });
  }

  function rectsOverlap(a, b, pad) {
    const p = pad || 0;
    return a.x < b.x + b.w + p && a.x + a.w + p > b.x && a.y < b.y + b.h + p && a.y + a.h + p > b.y;
  }

  function roomPlacementValid(index, rect, ignoreId) {
    const g = D.FLOOR_GRID;
    if (rect.x < g.left || rect.y < g.top || rect.x + rect.w > g.right || rect.y + rect.h > g.bottom) return false;
    if (rectsOverlap(rect, g.stairs, 4)) return false;
    return !floorRoomList(index).some(function (room) {
      if (ignoreId && room.id === ignoreId) return false;
      return rectsOverlap(rect, roomRectOf(room), 6);
    });
  }

  function decorPlacementValid(index, item, x, y, ignoreId) {
    const g = D.FLOOR_GRID;
    if (x < g.left || y < g.top || x + item.w > g.right || y + item.h > g.bottom) return false;
    if (rectsOverlap({ x: x, y: y, w: item.w, h: item.h }, g.stairs, 2)) return false;
    return !(state.decor[index] || []).some(function (d) {
      if (ignoreId && d.id === ignoreId) return false;
      const it = D.DECOR_ITEMS.filter(function (i) { return i.id === d.type; })[0];
      return it && rectsOverlap({ x: x, y: y, w: item.w, h: item.h }, { x: d.x, y: d.y, w: it.w, h: it.h }, 2);
    });
  }

  function floorFacilities(index) {
    const entries = floorRoomsDetailed(index);
    const types = entries.map(function (e) { return e.type; });
    return {
      rooms: types.length,
      toilet: types.some(function (t) { return t.basic === "toilet"; }),
      dining: types.some(function (t) { return t.basic === "dining"; }),
      beds: entries.reduce(function (n, e) { return n + roomCapacity(e.type, e.room); }, 0),
      satisfaction: entries.reduce(function (n, e) { return n + (e.type.satisfaction || 0) + (roomLevel(e.room) - 1) * 2; }, 0)
    };
  }

  function roomUpgradeCost(type, room) {
    const lv = roomLevel(room);
    return {
      wood: Math.ceil((type.cost.wood || 0) * 0.5 * lv),
      stone: Math.ceil((type.cost.stone || 0) * 0.5 * lv),
      gold: Math.ceil((type.cost.gold || 0) * 0.6 * lv)
    };
  }

  function roomUpgradeEffect(type, room) {
    const next = Math.min(3, roomLevel(room) + 1);
    const cap = roomCapacity(type, { level: next });
    return "升级到 Lv." + next + "：床位 " + cap +
      (type.residentBonus ? " · 居民收入 +" + Math.round(type.residentBonus * (1 + (next - 1) * 0.35) * 100) + "%" : "") +
      (type.productionBonus ? " · 生产 +" + Math.round(type.productionBonus * (1 + (next - 1) * 0.35) * 100) + "%" : "") +
      (type.defense ? " · 防御 +" + (type.defense + (next - 1) * 3) : "") +
      " · 满意度 +" + ((type.satisfaction || 0) + (next - 1) * 2);
  }

  function upgradeExpansionRoom(slotId) {
    const room = currentFloorRooms()[slotId];
    if (!room) return;
    const type = D.EXPANSION_ROOMS.filter(function (r) { return r.id === room.type; })[0];
    if (!type) return;
    if (roomLevel(room) >= 3) { toast("这间房已经达到 Lv.3。", "bad", "star"); return; }
    const cost = roomUpgradeCost(type, room);
    if (!canAfford(cost)) { toast("升级材料不够，还差：" + missingCostsText(cost), "bad", "hammer"); return; }
    payCost(cost);
    room.level = roomLevel(room) + 1;
    addLog("扩建层第 " + (state.currentFloor + 1) + " 层的「" + type.name + "」升级到 Lv." + room.level + "。", "good");
    toast(type.name + " 升级到 Lv." + room.level + "！" + roomUpgradeEffect(type, { level: room.level - 1 }), "gold", "star");
    A.sfx("complete");
    closeModal(true);
    ui.guideSig = "";
    renderAll(true);
    saveState();
  }

  function guestClass(id) {
    return D.GUEST_CLASSES.filter(function (c) { return c.id === id; })[0] || D.GUEST_CLASSES[0];
  }

  function guestsOnFloor(index) {
    return state.genericResidents.filter(function (r) { return (r.floor || 0) === index; });
  }

  function floorBeds(index) {
    return floorRoomsDetailed(index).reduce(function (n, e) { return n + roomCapacity(e.type, e.room); }, 0);
  }

  function floorFreeBeds(index) {
    return Math.max(0, floorBeds(index) - guestsOnFloor(index).length);
  }

  function classCount(id) {
    return state.genericResidents.filter(function (r) { return (r.klass || "resident") === id; }).length;
  }

  function classCountOnFloor(floor, id) {
    return state.genericResidents.filter(function (r) { return (r.floor || 0) === floor && (r.klass || "resident") === id; }).length;
  }

  function requirementsMet(index, klass) {
    return klass.requirements.every(function (typeId) { return floorHasType(index, typeId); });
  }

  function defenseValue() {
    let defense = classCount("soldier") * 15;
    state.expansionFloors.forEach(function (rooms, floorIndex) {
      floorRoomList(floorIndex).forEach(function (room) {
        const type = roomTypeOf(room);
        if (type && type.defense) defense += type.defense + (roomLevel(room) - 1) * 3;
      });
    });
    if (state.buildings.barracks.status === "built") defense += 5 + buildingLevel("barracks") * 2;
    if (state.workers.irondan.hired) defense += 8;
    defense *= 1 + menuAffinity("soldier");
    return Math.round(defense);
  }

  function requiredSoldiers() {
    return countResidents() <= 0 ? 0 : Math.max(1, Math.ceil(countResidents() / 4));
  }

  function missionaryCount() { return classCount("missionary"); }

  function missionaryPenalty() {
    if (!state || !state.expansionUnlocked) return 1;
    return countResidents() > 0 && missionaryCount() === 0 ? 0.8 : 1;
  }

  function ministerBonus() { return classCount("minister") * 0.06; }

  function guestIncome(r) {
    return guestClass(r.klass || "resident").income || 0;
  }

  function menuAffinity(klassId) {
    return state.menus.reduce(function (n, id) {
      const m = D.MENUS.filter(function (x) { return x.id === id; })[0];
      return n + (m && m.affinity && m.affinity[klassId] ? m.affinity[klassId] : 0);
    }, 0);
  }

  function classUnlockMet(klass) {
    if (!klass.unlock) return true;
    if (klass.unlock.crops) return Object.keys((state.land && state.land.cropsSeen) || {}).length >= klass.unlock.crops;
    if (klass.unlock.menus) return state.menus.length >= klass.unlock.menus;
    return true;
  }

  function classUnlockText(klass) {
    if (!klass.unlock) return "";
    if (klass.unlock.crops) return "收获 " + klass.unlock.crops + " 种作物后解锁";
    if (klass.unlock.menus) return "拥有 " + klass.unlock.menus + " 道菜谱后解锁";
    return "";
  }

  function menuUpkeep() {
    return state.menus.reduce(function (n, id) {
      const m = D.MENUS.filter(function (x) { return x.id === id; })[0];
      return n + (m ? (m.dailyFood || 1) : 0);
    }, 0);
  }

  function expansionBonuses() {
    let capacity = 0, residentBonus = 0, productionBonus = 0, foodBonus = 0, satisfaction = 0;
    state.expansionFloors.forEach(function (rooms, index) {
      floorRoomList(index).forEach(function (room) {
        const type = roomTypeOf(room);
        if (!type) return;
        const scale = roomScale(room);
        capacity += type.capacity ? roomCapacity(type, room) : 0;
        residentBonus += (type.residentBonus || 0) * scale;
        productionBonus += (type.productionBonus || 0) * scale;
        foodBonus += (type.foodBonus || 0) * scale;
        satisfaction += (type.satisfaction || 0) + (roomLevel(room) - 1) * 2;
      });
      const f = floorFacilities(index);
      if (f.rooms > 0) {
        if (!f.toilet) satisfaction -= 14;
        if (!f.dining) satisfaction -= 14;
      }
    });
    return { capacity: capacity, residentBonus: residentBonus, productionBonus: productionBonus, foodBonus: foodBonus, satisfaction: satisfaction };
  }

  function missingFacilityCount() {
    return occupiedFloorsWithMissingFacilities().reduce(function (n, f) { return n + f.missing.length; }, 0);
  }

  function occupiedFloorsWithMissingFacilities() {
    const out = [];
    for (let i = 0; i < state.expansionFloorCount; i++) {
      const f = floorFacilities(i);
      if (f.rooms <= 0) continue;
      const missing = [];
      if (!f.toilet) missing.push("厕所");
      if (!f.dining) missing.push("餐厅");
      if (missing.length) out.push({ floor: i + 1, missing: missing });
    }
    return out;
  }

  function shopLevel(id) {
    const st = state && state.shops ? state.shops[id] : null;
    return clamp(Math.floor(Number(st && st.level) || 1), 1, 3);
  }

  function shopLevelScale(id) {
    return 1 + (shopLevel(id) - 1) * 0.35;
  }

  function shopUpgradeCost(shop, level) {
    const lv = Math.max(1, level || shopLevel(shop.id));
    return {
      gold: Math.round((shop.cost.gold || 60) * 1.6 * lv),
      wood: Math.round((shop.cost.wood || 30) * 1.2 * lv),
      stone: Math.round((shop.cost.stone || 20) * 1.2 * lv)
    };
  }

  function menuShopBonus() {
    return Math.min(0.30, state.menus.length * 0.05);
  }

  function shopBonuses() {
    let residentBonus = 0, productionBonus = 0, income = 0;
    D.SHOPS.forEach(function (shop) {
      if (state.shops[shop.id] && state.shops[shop.id].status === "built") {
        const k = shopLevelScale(shop.id);
        residentBonus += (shop.residentBonus || 0) * k;
        productionBonus += (shop.productionBonus || 0) * k;
        income += (shop.income || 0) * k;
      }
    });
    (state.land && state.land.shops || []).forEach(function (id) {
      const shop = id ? landShopById(id) : null;
      if (!shop) return;
      residentBonus += shop.residentBonus || 0;
      income += shop.income || 0;
    });
    income *= 1 + menuShopBonus();
    return { residentBonus: residentBonus, productionBonus: productionBonus, income: income };
  }

  function residentCapacity() {
    return D.BASE_CAPACITY + expansionBonuses().capacity;
  }

  function residentGoldRate() {
    const named = D.countHired(state);
    let generic = 0;
    state.genericResidents.forEach(function (r) { generic += guestIncome(r); });
    const menu = menuMultiplier() * (1 + menuAffinity("resident"));
    const shop = 1 + shopBonuses().residentBonus + expansionBonuses().residentBonus;
    const fed = state.lastMeal.fed !== false ? 1.1 : 0.7;
    return (named * 0.035 + generic) * menu * shop * fed * satisfactionMultiplier() * Math.max(0.55, 1 - missingFacilityCount() * 0.08) * missionaryPenalty();
  }

  function shopIncomeRate() {
    return shopBonuses().income;
  }

  function refreshShopUnlocks(s) {
    s = s || state;
    if (!s) return;
    D.SHOPS.forEach(function (shop) {
      const st = s.shops[shop.id];
      if (!st || st.status === "built") return;
      let unlocked = false;
      if (shop.unlock === "kitchen") unlocked = s.buildings.kitchen.status === "built";
      else if (shop.unlock === "barracks") unlocked = s.buildings.barracks.status === "built";
      else if (shop.unlock === "allrooms") unlocked = ["kitchen","study","barracks","storeroom","chapel"].every(function (id) {
        return s.buildings[id].status === "built";
      });
      else if (shop.unlock === "stage5") unlocked = D.countBuilt(s) >= 5;
      else if (shop.unlock === "floor2") unlocked = !!s.expansionUnlocked && (s.expansionFloorCount || 1) >= 2;
      st.status = unlocked ? "available" : "locked";
    });
  }

  function guestFoodNeed(klass) {
    const c = D.GUEST_CLASSES.filter(function (x) { return x.id === klass; })[0];
    return (c && c.food) || 1;
  }

  function totalFoodNeed() {
    let need = (state.genericResidents || []).reduce(function (n, r) { return n + guestFoodNeed(r.klass || "resident"); }, 0);
    D.WORKERS.forEach(function (w) { if (state.workers[w.id] && state.workers[w.id].hired) need += 1; });
    return need;
  }

  function castleGoldUpkeep() {
    if (!state) return 0;
    const floors = Math.max(1, state.expansionFloorCount || 1);
    let rooms = 0;
    state.expansionFloors.forEach(function (_, i) { rooms += floorRoomList(i).length; });
    let decor = 0;
    (state.decor || []).forEach(function (list) { decor += (list || []).length; });
    return floors * 8 + rooms * 1 + decor * 1;
  }

  function kitchenDailyOutput() {
    return 4 + Math.min(state.kitchenFresh || 0, 20);
  }

  // 每日口粮消耗（居民口粮 - 厨房减免 + 商铺 + 菜品）
  function dailyFoodUpkeep() {
    const shopUpkeep = D.SHOPS.filter(function (sh) { return state.shops[sh.id].status === "built"; }).length + landShopBuiltCount();
    return Math.max(0, totalFoodNeed() - kitchenFoodReduction()) + shopUpkeep + menuUpkeep();
  }

  // 食物预测：明天厨房产出 - 明天消耗；库存还能撑几天
  function foodForecast() {
    const kitchenOk = state.buildings.kitchen.status === "built";
    const prod = kitchenOk ? kitchenDailyOutput() : 0;
    const upkeep = dailyFoodUpkeep();
    const net = prod - upkeep;
    const food = Math.floor(state.resources.food || 0);
    const days = net >= 0 ? Infinity : Math.floor(food / -net);
    return { prod: prod, upkeep: upkeep, net: net, food: food, days: days, fresh: state.kitchenFresh || 0 };
  }

  function foodChainHTML() {
    const f = foodForecast();
    return '<div class="food-chain"><b>食物从哪来、到哪去</b><br>' +
      '① 田里收获：作物直接给<b>食物</b>和金币，同时存 6 份<b>新鲜食材</b>（现有 ' + f.fresh + '），再给 2 份作物留着做菜。<br>' +
      '② 每天黎明：厨房做出 <b>4 + 新鲜食材（最多 20）</b> 份食物，新鲜食材随之用掉。<br>' +
      '③ 同一时刻居民开饭：每人 1 份，厨房减免一部分，商铺、菜品也要吃。<br>' +
      '<b>预计明天：+' + f.prod + ' − ' + f.upkeep + ' = ' + (f.net >= 0 ? "+" : "") + f.net + '</b>，库存 ' + f.food + (f.net < 0 ? "，约够 " + f.days + " 天" : "，吃得消") + '。' +
      (f.net < 0 ? '<br><b>建议</b>：多种几块田并及时收获，或去行商买食物。' : '') + '</div>';
  }

  function onNewDay() {
    state.day += 1;
    growLandCrops();
    const freshBefore = state.kitchenFresh || 0;
    const madeFood = kitchenDailyOutput();
    state.kitchenFresh = Math.max(0, freshBefore - Math.min(freshBefore, 20));
    state.resources.food = (state.resources.food || 0) + madeFood;
    addLog("厨房做出 " + madeFood + " 份食物（基础 4 + 新鲜食材 " + Math.min(freshBefore || 0, 20) + "）。", "good");
    const expired = [];
    state.menus.forEach(function (id) {
      if (state.menuDays[id] == null) state.menuDays[id] = 3;
      state.menuDays[id] -= 1;
      if (state.menuDays[id] <= 0) expired.push(id);
    });
    if (expired.length) {
      expired.forEach(function (id) {
        state.menus = state.menus.filter(function (x) { return x !== id; });
        delete state.menuDays[id];
        const m = D.MENUS.filter(function (x) { return x.id === id; })[0];
        if (m) addLog("「" + m.name + "」已经吃完了，需要重新准备。", "info");
      });
      setTimeout(function () {
        const names = expired.map(function (id) { const m = D.MENUS.filter(function (x) { return x.id === id; })[0]; return m ? m.name : id; }).join("、");
        toast("菜单吃完了：" + names + "。用领地作物再做一份吧。", "bad", "food");
      }, 600);
    }
    state.trade = { day: state.day, bought: { wood: 0, stone: 0, food: 0 } };
    state.weather = pickWeather();
    const residents = countResidents();
    const shopUpkeep = D.SHOPS.filter(function (sh) { return state.shops[sh.id].status === "built"; }).length + landShopBuiltCount();
    const need = totalFoodNeed();
    const upkeep = dailyFoodUpkeep();
    let fed = true;
    if (ui.debugMode) {
      fed = true;
    } else if (state.resources.food >= upkeep) {
      state.resources.food -= upkeep;
    } else {
      fed = false;
      state.resources.food = 0;
    }
    const goldUpkeep = castleGoldUpkeep();
    if (goldUpkeep > 0) {
      const paid = Math.min(state.resources.gold, goldUpkeep);
      state.resources.gold -= paid;
      if (paid >= goldUpkeep) addLog("城堡维护支出 " + goldUpkeep + " 金币。", "info");
      else addLog("金币不足，城堡维护只付了 " + Math.round(paid) + " / " + goldUpkeep + " 金币。", "bad");
    }
    state.lastMeal = { day: state.day, fed: fed, upkeep: upkeep, residents: residents, need: need, made: madeFood, goldUpkeep: goldUpkeep };
    state.menus.forEach(function (id) {
      const m = D.MENUS.filter(function (x) { return x.id === id; })[0];
      if (!m || !m.special || !m.attract) return;
      if (Math.random() > 0.7) return;
      if (floorFreeBeds(0) <= 0) return;
      const names = GUEST_NAMES[m.attract] || MASK_NAMES;
      const guest = {
        id: state.nextGenericId++,
        type: D.MASK_TYPES[Math.floor(Math.random() * D.MASK_TYPES.length)].id,
        klass: m.attract,
        floor: 0,
        variant: Math.floor(Math.random() * 4),
        name: names[Math.floor(Math.random() * names.length)] + "·访客"
      };
      state.genericResidents.push(guest);
      addLog("「" + m.name + "」的香气引来一位" + guestClass(m.attract).name + "访客。", "good");
      setTimeout(function () { toast("「" + m.name + "」引来一位" + guestClass(m.attract).name + "访客。", "gold", "people"); }, 900);
    });
    const weather = D.WEATHER[state.weather];
    addLog("第 " + state.day + " 天 · " + weather.name + "。" + (residents > 0
      ? "早餐消耗 " + upkeep + " 份食物，" + (fed ? "所有人都吃饱了。" : "食物不足，大家饿着肚子。")
      : (shopUpkeep > 0 ? "商铺消耗了 " + upkeep + " 份食物。" : "还没有居民需要吃早餐。")), fed ? "info" : "bad");
    if (residents > 0) {
      toast(fed
        ? "早餐时间：消耗 " + upkeep + " 份食物。居民干劲十足，生产效率 " + (efficiencyInfo().percent >= 0 ? "+" : "") + efficiencyInfo().percent + "%。"
        : "粮仓空了！今天的生产效率会大幅下降。去行商买点食物，或者让农夫加快生产。",
        fed ? "good" : "bad", fed ? "food" : "leaf");
    }
    if (residents > 0 && fed) {
      const ff = foodForecast();
      if (ff.net < 0 && ff.days <= 2) {
        setTimeout(function () { toast("食物快不够了：每天亏 " + (-ff.net) + " 份，库存只够 " + ff.days + " 天。去领地收获作物（新鲜食材能让厨房多出食物），或向行商买。", "bad", "food"); }, 1200);
      }
    }
    const sat = satisfactionInfo();
    if (sat.score < 30 && state.genericResidents.length > 0) {
      const leaveCount = Math.min(sat.score < 16 ? 2 : 1, state.genericResidents.length);
      const left = state.genericResidents.splice(0, leaveCount);
      left.forEach(function (r) {
        const type = D.MASK_TYPES.filter(function (m) { return m.id === r.type; })[0];
        addLog("满意度太低，「" + r.name + "」收拾行李离开了城堡。", "bad");
        setTimeout(function () {
          toast((type ? type.name : "面具居民") + "「" + r.name + "」不满意，离开了城堡。改善食物、菜单和基础房间。", "bad", "people");
        }, 300);
      });
    } else if (sat.score < 30 && residents > 0) {
      addLog("居民们开始抱怨：食物、菜单或基础房间需要改善。", "bad");
    }
    // 防御与隔壁村偷窃
    if (!ui.debugMode && state.expansionUnlocked) {
      const need = requiredSoldiers();
      const soldiers = classCount("soldier");
      if (need > 0 && soldiers < need) {
        const risk = Math.min(0.82, 0.30 + (need - soldiers) * 0.14);
        if (Math.random() < risk) {
          const woodLoss = Math.min(Math.floor(state.resources.wood * (0.12 + Math.random() * 0.12)), 60);
          const stoneLoss = Math.min(Math.floor(state.resources.stone * (0.10 + Math.random() * 0.10)), 50);
          const foodLoss = Math.min(Math.floor(state.resources.food * (0.10 + Math.random() * 0.10)), 40);
          const goldLoss = Math.min(Math.floor(state.resources.gold * 0.08), 60);
          state.resources.wood = Math.max(0, state.resources.wood - woodLoss);
          state.resources.stone = Math.max(0, state.resources.stone - stoneLoss);
          state.resources.food = Math.max(0, state.resources.food - foodLoss);
          state.resources.gold = Math.max(0, state.resources.gold - goldLoss);
          addLog("隔壁村的人趁夜摸进仓库，偷走了 " + woodLoss + " 木材、" + stoneLoss + " 石料、" + foodLoss + " 食物和 " + goldLoss + " 金币。需要更多士兵。", "bad");
          triggerRaidAlert(soldiers, need, true);
          setTimeout(function () {
            toast("防御不足！隔壁村偷走了物资。当前士兵 " + soldiers + "，建议至少 " + need + "。", "bad", "hammer");
          }, 420);
        } else {
          addLog("夜里有人在围墙外徘徊，但没敢进来。士兵不足，最好再招募一些。", "bad");
          triggerRaidAlert(soldiers, need, false);
        }
      }
    }

    if (Math.random() < 0.62) {
      const ev = pickEvent();
      if (ev) {
        const extraLog = [];
        ev.effect({
          addRes: function (key, amount) {
            state.resources[key] = Math.max(0, (state.resources[key] || 0) + amount);
          },
          log: function (text) { extraLog.push(text); },
          hasGuard: function () { return state.workers.irondan.hired; }
        });
        addLog("【" + ev.title + "】" + ev.text, ev.tone === "bad" ? "bad" : ev.tone === "good" ? "good" : "info");
        extraLog.forEach(function (t) { addLog(t, "info"); });
        setTimeout(function () {
          toast(ev.title + "：" + ev.text, ev.tone === "bad" ? "bad" : ev.tone === "good" ? "good" : "neutral", ev.icon);
        }, 160);
      }
    }
    updateAudioEnvironment();
    saveState();
    renderAll(true);
  }

  function pickWeather() {
    const r = Math.random();
    if (r < 0.18) return "rain";
    if (r < 0.45) return "cloudy";
    return "clear";
  }

  function pickEvent() {
    const total = D.EVENTS.reduce(function (n, e) { return n + e.weight; }, 0);
    let r = Math.random() * total;
    for (let i = 0; i < D.EVENTS.length; i++) {
      r -= D.EVENTS[i].weight;
      if (r <= 0) return D.EVENTS[i];
    }
    return D.EVENTS[D.EVENTS.length - 1];
  }

  /* =========================================================
     雇人 / 建造
     ========================================================= */
  function hireWorker(id) {
    if (!started) return false;
    const w = WORKER_MAP[id];
    if (!w) return false;
    if (state.workers[id].hired) {
      ui.tab = "people";
      renderLedger(true);
      return false;
    }
    if (w.scene === "indoor") {
      toast("城堡内的居民要通过修复房间来结识。", "neutral", "lock");
      return false;
    }
    if (!ui.debugMode && state.resources.gold < w.hireCost) {
      toast("金币不够。还差 " + Math.ceil(w.hireCost - state.resources.gold) + " 金币，去行商卖点资源吧。", "bad", "coin");
      openTradeModal("还差 " + Math.ceil(w.hireCost - state.resources.gold) + " 金币才能雇佣" + w.name + "。");
      return false;
    }
    if (!ui.debugMode) state.resources.gold -= w.hireCost;
    state.workers[id].hired = true;
    state.stats.hired += 1;
    const area = BUILDING_MAP[w.area];
    if (area && state.buildings[area.id].status === "locked") state.buildings[area.id].status = "available";
    addLog(w.name + " 加入了" + cname() + "。" + w.quirk, "good");
    toast(w.name + " 加入了！" + (area ? "「" + area.name + "」现在可以建造。" : ""), "gold", "people");
    A.sfx("hire");
    ui.guideSig = "";
    ui.highlightWorker = id;
    renderAll(true);
    checkGuide();
    saveState();
    return true;
  }

  function startBuild(id) {
    if (!started) return false;
    const b = BUILDING_MAP[id];
    if (!b) return false;
    const bs = state.buildings[id];
    if (bs.status === "built") return false;
    if (bs.status === "locked") {
      if (b.scene === "outdoor") {
        const w = b.worker && WORKER_MAP[b.worker];
        toast("先雇佣" + (w ? w.name : "对应工匠") + "，才能解锁这张蓝图。", "bad", "lock");
      } else if (!state.interiorUnlocked) {
        toast("进入城堡后才能修复这里。先建成两座庭院建筑。", "bad", "lock");
      } else {
        toast("这里还有前置条件未完成。", "bad", "lock");
      }
      return false;
    }
    if (bs.status === "building") return false;
    if (!canAfford(b.cost)) {
      toast("材料不够，还差：" + missingCostsText(b.cost), "bad", "hammer");
      if ((b.cost.gold || 0) > state.resources.gold &&
          (b.cost.wood || 0) <= state.resources.wood &&
          (b.cost.stone || 0) <= state.resources.stone) {
        openTradeModal("还差金币。把木材或石料卖给行商就能换钱。");
      }
      return false;
    }
    payCost(b.cost);
    if (ui.debugMode) {
      completeBuilding(b);
      if (ui.modalOpen) closeModal(true);
      return true;
    }
    bs.status = "building";
    bs.progress = 0;
    if (b.scene === "indoor") state.view = "indoor";
    addLog("「" + b.name + "」开始建造。", "info");
    toast("开工了：" + b.name + "，大约 " + b.time + " 秒完成。", "gold", "hammer");
    A.sfx("build");
    ui.guideSig = "";
    renderAll(true);
    saveState();
    if (ui.modalOpen) closeModal();
    return true;
  }

  function completeBuilding(b) {
    const bs = state.buildings[b.id];
    if (bs.status === "built") return;
    bs.status = "built";
    bs.progress = 1;
    state.stats.built += 1;
    if (b.completionGold) state.resources.gold += b.completionGold;
    let newWorker = null;
    if (b.scene === "indoor" && b.worker) {
      if (!state.workers[b.worker].hired) {
        state.workers[b.worker].hired = true;
        state.stats.hired += 1;
        newWorker = WORKER_MAP[b.worker];
      }
    }
    if (b.scene === "outdoor" && D.countOutdoorBuilt(state) >= 2 && !state.interiorUnlocked) {
      state.interiorUnlocked = true;
      ["kitchen", "study", "barracks", "storeroom"].forEach(function (id) {
        if (state.buildings[id].status === "locked") state.buildings[id].status = "available";
      });
      addLog("两座庭院建筑落成了。城堡大门打开，可以进入内部了。", "good");
      setTimeout(function () {
        toast("城堡大门打开了！现在可以进入城堡内部，修复房间并结识新居民。", "gold", "crest");
      }, 350);
    }
    if (b.scene === "indoor" && b.worker) {
      const fourRooms = ["kitchen", "study", "barracks", "storeroom"].every(function (id) {
        return state.buildings[id].status === "built";
      });
      if (fourRooms && state.buildings.chapel.status === "locked") {
        state.buildings.chapel.status = "available";
        addLog("四个房间都修复了。礼拜堂的门终于可以打开了。", "good");
        setTimeout(function () { toast("四个房间都恢复了！礼拜堂已开放。", "gold", "crest"); }, 450);
      }
    }
    if (b.id === "chapel") {
      state.flags.chapelBuilt = true;
      addLog("礼拜堂修复完成。彩窗重新亮了起来。", "good");
      toast("礼拜堂修复完成！" + cname() + "重新完整了。", "gold", "crest");
    }
    if (b.id === "kitchen") {
      addLog("厨房菜单开放：可以购买菜品，提高居民金币收入。", "good");
      setTimeout(function () { toast("厨房菜单开放了：点厨房卡片里的「菜单」，让居民赚得更多。", "gold", "food"); }, 750);
    }
    const shopBefore = JSON.parse(JSON.stringify(state.shops));
    refreshShopUnlocks();
    announceShopUnlocks(shopBefore);
    const baseRoomsDone = ["kitchen","study","barracks","storeroom","chapel"].every(function (id) {
      return state.buildings[id].status === "built";
    });
    if (baseRoomsDone && !state.expansionUnlocked) {
      state.expansionUnlocked = true;
      addLog("城堡扩建层开放了。现在可以建造更多房间，邀请戴面具的新居民。", "good");
      setTimeout(function () {
        toast("城堡扩建层开放了！点击画面上方的「扩建层」，建造新房间、邀请新居民。", "gold", "crest");
        teach("expansion", "扩建层开放", "扩建层可以自由摆放房间：工坊里买房间后，绿色表示能放。不同职业需要不同房间组合，先看招募弹窗里的条件。");
      }, 650);
    }
    if (baseRoomsDone) refreshShopUnlocks();
    addLog("「" + b.name + "」建成了。", "good");
    toast("「" + b.name + "」完成！" + (b.completionGold ? " 金币 +" + b.completionGold : ""), "gold", "check");
    A.sfx("complete");
    const newStage = castleProgressStage();
    if (newStage > 0) {
      setTimeout(function () {
        toast("城堡阶段 " + newStage + "/8：" + CASTLE_STAGE_NAMES[newStage] + "。外观发生了变化。", "gold", "crest");
      }, 1500);
    }
    if (window.CastleScene) window.CastleScene.burstBuilding(b.id);
    ui.guideSig = "";
    renderAll(true);
    checkGuide();
    saveState();
    if (newWorker) {
      setTimeout(function () { showResidentIntro(newWorker); }, 380);
    }
  }

  /* =========================================================
     行商 / 交易
     ========================================================= */
  function hasMerchant() { return state.workers.goldbell.hired; }

  function sellPrice(res) {
    const info = D.SELL_INFO[res];
    const merchant = hasMerchant() ? 1.5 : 1;
    return Math.max(1, Math.floor(info.gold * (merchant + storeroomSellBonus())));
  }

  function sellResource(res, all) {
    if (!started) return;
    const info = D.SELL_INFO[res];
    if (!info) return;
    const have = Math.floor(state.resources[res] || 0);
    if (have < info.amount) {
      toast(D.RESOURCES[res].name + "不够。需要 " + info.amount + "，现在只有 " + have + "。", "bad", D.RESOURCES[res].icon);
      return;
    }
    const batches = all ? Math.floor(have / info.amount) : 1;
    const sold = batches * info.amount;
    const gain = batches * sellPrice(res);
    state.resources[res] = have - sold;
    state.resources.gold += gain;
    if (res === "wood") state.stats.soldWood += sold;
    if (res === "stone") state.stats.soldStone += sold;
    if (res === "food") state.stats.soldFood += sold;
    addLog("把 " + sold + " " + D.RESOURCES[res].name + "卖给了行商，得到 " + gain + " 金币。", "good");
    toast("卖出 " + sold + " " + D.RESOURCES[res].name + " → 金币 +" + gain + "。", "gold", "coin");
    A.sfx("coin");
    ui.guideSig = "";
    renderAll(true);
    checkGuide();
    saveState();
    if (ui.modalOpen && $("#tradeModal")) refreshTradeModal();
  }

  function buyFood() {
    if (!started) return;
    const cost = D.BUY_FOOD.gold;
    if (!ui.debugMode && state.resources.gold < cost) {
      toast("金币不够。卖点木材或石料再来吧。", "bad", "coin");
      return;
    }
    if (!ui.debugMode) state.resources.gold -= cost;
    state.resources.food += D.BUY_FOOD.food;
    addLog("向行商买了 " + D.BUY_FOOD.food + " 份食物。", "good");
    toast("食物 +" + D.BUY_FOOD.food + "，金币 -" + cost + "。", "good", "food");
    A.sfx("coin");
    renderAll(true);
    saveState();
    if ($("#tradeModal")) refreshTradeModal();
  }

  /* =========================================================
     厨房菜单
     ========================================================= */
  function hasMenu(id) { return state.menus.indexOf(id) >= 0; }

  function affinityText(m) {
    if (!m.affinity) return "无角色加成";
    return Object.keys(m.affinity).map(function (id) {
      const k = D.GUEST_CLASSES.filter(function (x) { return x.id === id; })[0];
      return (k ? k.name : id) + " +" + Math.round(m.affinity[id] * 100) + "%";
    }).join(" · ");
  }

  function openMenuModal(note) {
    if (state.buildings.kitchen.status !== "built") {
      toast("先修复厨房，布丁才能开始准备菜单。", "bad", "lock");
      return;
    }
    const mult = menuMultiplier();
    const rows = D.MENUS.map(function (m) {
      const owned = hasMenu(m.id);
      const crop = m.requiresCrop ? D.CROPS.filter(function (c) { return c.id === m.requiresCrop; })[0] : null;
      const cropHave = crop ? ((state.land.crops && state.land.crops[crop.id]) || 0) : 0;
      const harvested = crop ? ((state.land.harvested && state.land.harvested[crop.id]) || 0) : 0;
      const cropOk = !m.requiresCrop || (state.land.cropsSeen && state.land.cropsSeen[m.requiresCrop]);
      const cropCost = m.special ? (m.cropCost || 5) : 1;
      const hasCrop = !crop || cropHave >= cropCost;
      const specialOk = !m.special || harvested >= (m.harvestNeed || 10);
      const unlocked = countResidents() >= (m.minResidents || 0) && cropOk && hasCrop && specialOk;
      const cropLine = crop ? ('<div class="menu-crop"><img src="' + (window.CastleScene && window.CastleScene.cropThumb ? window.CastleScene.cropThumb(crop.id) : "") + '" alt=""><span>' + (m.special ? '特殊菜谱 · 需要 ' + cropCost + ' 份' + crop.name : '需要 1 份' + crop.name) + '</span><em class="' + (hasCrop && specialOk ? "" : "lack") + '">库存 ' + cropHave + (m.special ? ' · 已收获 ' + harvested + '/' + m.harvestNeed : '') + '</em></div>') : "";
      const afford = canAfford(m.cost);
      return '<div class="menu-row' + (owned ? " owned" : "") + (unlocked ? "" : " locked") + '">' +
        '<div class="menu-icon"><img src="' + I.icon(m.icon) + '" alt=""></div>' +
        '<div class="menu-copy"><div class="menu-name">' + m.name + (owned ? '<span class="menu-owned">已上桌</span>' : "") + (owned || unlocked ? "" : '<span class="menu-lock">' + (!cropOk ? "需要收获" + (D.CROPS.filter(function (c) { return c.id === m.requiresCrop; })[0] || {}).name : "需要 " + m.minResidents + " 位居民") + "</span>") + "</div>" +
        '<div class="menu-desc">' + m.desc + "</div>" +
        '<div class="menu-meta">居民收入 +' + Math.round(m.bonus * 100) + "% · 商铺 +5% · 每天 " + (m.dailyFood || 1) + " 食物 · " + costHTML(m.cost, true) + "</div>" +
        cropLine +
        '<div class="menu-meta small">' + (m.special ? '<b class="menu-special">特殊菜谱</b> · ' : "") + affinityText(m) + ' · 上桌后供应 ' + (m.duration || 4) + ' 天' + (m.attract ? ' · 引来' + (D.GUEST_CLASSES.filter(function (c) { return c.id === m.attract; })[0] || {}).name : '') + '</div></div>' +
        '<div class="menu-actions">' + (owned
          ? '<span class="menu-check">已解锁</span>'
          : '<button class="btn btn-gold btn-small" data-action="buy-menu" data-id="' + m.id + '"' + (afford && unlocked ? "" : " disabled") + '>' + (unlocked ? "购买" : "未解锁") + '</button>') +
        "</div></div>";
    }).join("");
    openModal(
      modalHead("food", "厨房 · 菜单", "今晚吃什么？", "菜单越丰富，居民越有干劲，也越会赚钱。") +
      '<div class="modal-body" id="menuModal">' +
      '<div class="menu-summary"><div><span>菜品数量</span><b>' + state.menus.length + " / " + D.MENUS.length + "</b></div>" +
      '<div><span>居民收入倍率</span><b>×' + mult.toFixed(2) + "</b></div>" +
      '<div><span>居民收入</span><b>+' + (residentGoldRate() * 60).toFixed(1) + " 金/分</b></div>" +
      '<div><span>菜品食物</span><b>' + menuUpkeep() + " /天</b></div>" +
      '<div><span>商铺加成</span><b>+' + Math.round(menuShopBonus() * 100) + "%</b></div>" +
      '<div><span>每日食物需求</span><b>' + totalFoodNeed() + " /天</b></div>" +
      '<div><span>厨房今日产出</span><b>+' + kitchenDailyOutput() + " /天</b></div>" +
      '<div><span>新鲜食材</span><b>' + (state.kitchenFresh || 0) + "</b></div></div>" + foodChainHTML() +
      (note ? '<p class="modal-copy" style="margin-top:8px">' + escapeHTML(note) + "</p>" : '<p class="modal-copy" style="margin-top:8px">做菜需要金币、食物和 1 份对应作物；每道菜供应 4 天，同时提升居民收入与所有商铺收入。</p>') +
      '<div class="menu-list">' + rows + "</div>" +
      '<div class="modal-actions"><span class="modal-note">菜单收入也受「吃饱」和商铺加成影响</span>' +
      '<button class="btn btn-primary" data-action="close-modal">回去吃饭</button></div></div>',
      { className: "modal-menu" }
    );
  }

  function buyMenu(id) {
    if (!started) return;
    const m = D.MENUS.filter(function (x) { return x.id === id; })[0];
    if (!m || hasMenu(id)) return;
    if (state.buildings.kitchen.status !== "built") { toast("先修复厨房。", "bad", "lock"); return; }
    if (countResidents() < (m.minResidents || 0)) {
      toast("「" + m.name + "」需要 " + m.minResidents + " 位居民才会出现在菜单上。", "bad", "lock");
      return;
    }
    if (m.requiresCrop && !(state.land.cropsSeen && state.land.cropsSeen[m.requiresCrop])) {
      const c = D.CROPS.filter(function (x) { return x.id === m.requiresCrop; })[0];
      toast("先收获一份" + (c ? c.name : "作物") + "，才能解锁「" + m.name + "」。", "bad", "lock");
      return;
    }
    if (m.requiresCrop) {
      const c = D.CROPS.filter(function (x) { return x.id === m.requiresCrop; })[0];
      const have = (state.land.crops && state.land.crops[m.requiresCrop]) || 0;
      const cost = m.special ? (m.cropCost || 5) : 1;
      if (m.special) {
        const harvested = (state.land.harvested && state.land.harvested[m.requiresCrop]) || 0;
        if (harvested < (m.harvestNeed || 10)) {
          toast("特殊菜谱需要累计收获 " + m.harvestNeed + " 份" + (c ? c.name : "作物") + "（当前 " + harvested + "）。", "bad", "lock");
          return;
        }
      }
      if (have < cost) {
        toast("「" + m.name + "」需要 " + cost + " 份" + (c ? c.name : "作物") + "，现在只有 " + have + " 份。", "bad", "food");
        return;
      }
      state.land.crops[m.requiresCrop] = have - cost;
    }
    if (!canAfford(m.cost)) {
      toast("买不起这道菜，还差：" + missingCostsText(m.cost), "bad", "food");
      return;
    }
    payCost(m.cost);
    state.menus.push(id);
    state.menuDays[id] = m.duration || 4;
    addLog("厨房添了一道新菜：" + m.name + "（供应 4 天）。居民收入提高 " + Math.round(m.bonus * 100) + "%。", "good");
    teach("menu", "第一道菜上桌", "菜单会提升居民收入，并给所有商铺 +5% 收入；每道菜供应几天后会吃完，需要重新用作物制作。特殊菜谱还能吸引对应职业的访客。");
    toast(m.name + "上桌了！居民收入 +" + Math.round(m.bonus * 100) + "%。", "gold", "food");
    A.sfx("complete");
    ui.guideSig = "";
    renderAll(true);
    saveState();
    openMenuModal("又把一道菜端上了长桌。");
  }

  /* =========================================================
     商铺
     ========================================================= */
  function upgradeShop(id) {
    const shop = D.SHOPS.filter(function (s) { return s.id === id; })[0];
    if (!shop) return;
    const st = state.shops[id];
    if (!st || st.status !== "built") { toast("商铺还没开张。", "bad", "lock"); return; }
    const lv = shopLevel(id);
    if (lv >= 3) { toast("这家店已经到 Lv.3 了。", "neutral", "star"); return; }
    const cost = shopUpgradeCost(shop, lv);
    if (!canAfford(cost)) { toast("材料不够，还差：" + missingCostsText(cost), "bad", "coin"); return; }
    payCost(cost);
    st.level = lv + 1;
    addLog("「" + shop.name + "」升级到 Lv." + st.level + "。", "good");
    toast(shop.name + " 升级到 Lv." + st.level + "，收入与加成提高 50%。", "gold", "star");
    A.sfx("complete");
    closeModal(true);
    renderAll(true);
    saveState();
    openShopManageModal(id);
  }

  function shopInfoRows(shop, st) {
    const lv = shopLevel(shop.id);
    const k = shopLevelScale(shop.id);
    const statusText = st.status === "built" ? "营业中" : st.status === "available" ? "可建造" : "未解锁";
    const rows = [];
    rows.push(["类型", (shop.category || "商铺")]);
    rows.push(["状态", statusText]);
    if (st.status === "built") {
      rows.push(["等级", "Lv." + lv + " / 3"]);
      rows.push(["金币收入", "+" + (shop.income * k * 60).toFixed(1) + " / 分"]);
      if (shop.residentBonus) rows.push(["居民收入", "+" + Math.round(shop.residentBonus * k * 100) + "%"]);
      if (shop.productionBonus) rows.push(["生产效率", "+" + Math.round(shop.productionBonus * k * 100) + "%"]);
      if (menuShopBonus() > 0) rows.push(["菜单加成", "+" + Math.round(menuShopBonus() * 100) + "%"]);
    } else {
      rows.push(["解锁条件", shop.unlockText]);
    }
    return rows.map(function (r) {
      return '<div class="info-row"><span>' + r[0] + "</span><b>" + r[1] + "</b></div>";
    }).join("");
  }

  function openCharacterModal(character) {
    if (!character) return;
    const klass = D.GUEST_CLASSES.filter(function (c) { return c.id === character.klass; })[0];
    const loc = character.view === "outdoor" ? "庭院" : character.view === "expansion" ? "扩建层 · 第 " + ((character.floor || 0) + 1) + " 层" : "城堡大厅";
    const rows = [
      ["身份", character.role || (klass ? klass.name : "居民")],
      ["位置", loc],
      ["状态", character.status || (klass && klass.workText ? klass.workText : "在城堡里生活")],
      ["备注", character.note || "点击城堡里的其他角色也能查看身份。"]
    ];
    openModal(
      modalHead("people", "城堡居民 · 身份", character.name || "无名居民", character.role || (klass ? klass.name : "")) +
      '<div class="modal-body"><div class="character-card">' +
      '<img class="character-portrait" src="' + I.guestPortrait(character.klass || "resident", character.variant || 0) + '" alt="">' +
      '<div class="info-rows">' + rows.map(function (r) {
        return '<div class="info-row"><span>' + r[0] + "</span><b>" + r[1] + "</b></div>";
      }).join("") + "</div></div>" +
      (klass ? '<div class="modal-flavor">“' + (klass.effectShort || klass.desc || "") + '”</div>' : "") +
      '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">关闭</button></div></div>'
    );
  }

  function openShopManageModal(id) {
    const shop = D.SHOPS.filter(function (s) { return s.id === id; })[0];
    if (!shop || !started) return;
    refreshShopUnlocks();
    const st = state.shops[id];
    const lv = shopLevel(id);
    let actions = '<button class="btn btn-ghost" data-action="close-modal">关闭</button>';
    if (st.status === "available") {
      const afford = canAfford(shop.cost);
      actions = '<button class="btn btn-ghost" data-action="close-modal">稍后</button>' +
        '<button class="btn btn-gold" data-action="shop-build" data-id="' + id + '"' + (afford ? "" : " disabled") + ">建造商铺 · " + costShort(shop.cost) + "</button>";
    } else if (st.status === "built" && lv < 3) {
      const cost = shopUpgradeCost(shop, lv);
      const afford = canAfford(cost);
      actions = '<button class="btn btn-ghost" data-action="close-modal">关闭</button>' +
        '<button class="btn btn-gold" data-action="shop-upgrade" data-id="' + id + '"' + (afford ? "" : " disabled") + ">升级到 Lv." + (lv + 1) + " · " + costShort(cost) + "</button>";
    }
    openModal(
      modalHead(shop.icon, "庭院商铺 · " + (shop.category || "商铺"), shop.name + (st.status === "built" ? " · Lv." + lv : ""), shop.desc) +
      '<div class="modal-body"><div class="info-rows">' + shopInfoRows(shop, st) + "</div>" +
      '<div class="modal-flavor">“' + shop.flavor + '”</div>' +
      '<div class="modal-actions">' + actions + "</div></div>"
    );
  }

  function buyShop(id) {
    if (!started) return;
    const shop = D.SHOPS.filter(function (s) { return s.id === id; })[0];
    if (!shop) return;
    const st = state.shops[id];
    if (!st) return;
    if (st.status === "built") return;
    refreshShopUnlocks();
    if (st.status !== "available") {
      toast(shop.unlockText + "。", "bad", "lock");
      return;
    }
    if (!canAfford(shop.cost)) {
      toast("开业资金不够，还差：" + missingCostsText(shop.cost), "bad", "coin");
      return;
    }
    payCost(shop.cost);
    st.status = "built";
    addLog("「" + shop.name + "」在庭院开业了。" + shop.flavor, "good");
    teach("shop", "第一家商铺开张", "商铺会持续产出金币。点商铺可以看收益、升级到 Lv.3；商铺也会每天消耗 1 份食物，记得留够口粮。");
    toast(shop.name + "开业！金币 +" + (shop.income * 60).toFixed(1) + "/分" +
      (shop.residentBonus ? " · 居民收入 +" + Math.round(shop.residentBonus * 100) + "%" : "") +
      (shop.productionBonus ? " · 生产 +" + Math.round(shop.productionBonus * 100) + "%" : ""), "gold", "coin");
    A.sfx("complete");
    ui.guideSig = "";
    renderAll(true);
    saveState();
    if (ui.modalOpen) openShopModal();
  }

  function announceShopUnlocks(before) {
    D.SHOPS.forEach(function (shop) {
      const was = before[shop.id];
      const now = state.shops[shop.id];
      if (was && was.status !== "available" && now.status === "available") {
        addLog("庭院商铺解锁：「" + shop.name + "」。", "good");
        setTimeout(function () { toast("新商铺可开业：" + shop.name + "。切到庭院，在建设页底部开业。", "gold", "coin"); }, 500);
      }
    });
  }

  /* =========================================================
     引导
     ========================================================= */
  function currentGuide() {
    return D.GUIDE[state.guideIndex] || null;
  }

  /* 扩建层引导：扩建层开放后，一步步带玩家去扩建层 → 买房 → 买砖铺砖 → 摆装饰 */
  function tileTotal() {
    const w = state.warehouseTiles || {};
    return Object.keys(w).reduce(function (n, k) { return n + (w[k] || 0); }, 0);
  }
  function placedTileTotal() {
    return (state.floorTiles || []).reduce(function (n, f) { return n + Object.keys(f || {}).length; }, 0);
  }
  function anyExpansionRoom() {
    return (state.expansionFloors || []).some(function (_, i) { return floorRoomList(i).length > 0; });
  }
  function anyDecorPlaced() {
    return (state.decor || []).some(function (l) { return l && l.length > 0; });
  }
  const EXP_GUIDE = [
    {
      id: "exp_visit", title: "前往扩建层",
      desc: "扩建层开放了！点下面的金色按钮直接过去：那里可以自由摆放房间、装饰和地砖，也是招募新居民的地方。",
      action: { type: "gotoExpansion" }, reward: { gold: 60, wood: 25, stone: 20 },
      check: function (s) { return !!s.flags.expVisited || anyExpansionRoom(); },
      progress: function (s) { return s.flags.expVisited ? "已到达" : "待前往"; }
    },
    {
      id: "exp_room", title: "买一间房并放下",
      desc: "点顶栏「工坊」→「房间」，买一间厕所，再在场景里点击绿色位置放下。房间是居民住下的前提。",
      action: { type: "shopRoom" }, reward: { gold: 60 },
      check: function () { return anyExpansionRoom(); },
      progress: function () { return anyExpansionRoom() ? "1 / 1" : "0 / 1"; }
    },
    {
      id: "exp_tile", title: "买地砖并铺设地面",
      desc: "「工坊」→「地砖」里买几块砖（买下会存进仓库，不用马上铺），点「铺这种」进入装修模式，再点击或拖动地面铺砖。",
      action: { type: "tile" }, reward: { gold: 50 },
      check: function () { return placedTileTotal() > 0; },
      progress: function () { return tileTotal() > 0 ? "仓库有 " + tileTotal() + " 块 · 待铺设" : (placedTileTotal() > 0 ? "已铺设" : "待购买"); }
    },
    {
      id: "exp_decor", title: "摆一件装饰",
      desc: "「工坊」→「装饰」买一件喜欢的摆设，点击场景里的绿色位置放下。装饰只属于当前楼层。",
      action: { type: "shopDecor" }, reward: null,
      check: function () { return anyDecorPlaced(); },
      progress: function () { return anyDecorPlaced() ? "1 / 1" : "0 / 1"; }
    }
  ];

  function currentExpGuide() {
    if (!state || !state.expansionUnlocked) return null;
    return EXP_GUIDE[state.expGuideIndex] || null;
  }

  function checkExpGuide() {
    if (!state || !state.expansionUnlocked) return false;
    let changed = false;
    let guard = 0;
    while (guard++ < 5) {
      const step = currentExpGuide();
      if (!step || !step.check(state)) break;
      const reward = grantReward(step.reward);
      addLog("扩建引导完成：「" + step.title + "」" + (reward ? " 获得 " + reward : ""), "good");
      toast("完成：" + step.title + (reward ? " · " + reward : ""), "gold", "check");
      A.sfx("complete");
      state.expGuideIndex += 1;
      changed = true;
    }
    if (changed && !currentExpGuide()) {
      setTimeout(function () { toast("扩建层的基本玩法都学会了，接下来自由布置、招募居民吧。", "gold", "crest"); }, 700);
    }
    return changed;
  }

  function skipExpGuide() {
    if (!state) return;
    state.expGuideIndex = EXP_GUIDE.length;
    ui.guideSig = "";
    renderAll(true);
    saveState();
    toast("已跳过扩建层引导。", "neutral", "arrow");
  }

  function performExpGuideAction(step) {
    const a = step.action;
    if (a.type === "gotoExpansion") { switchView("expansion"); return; }
    if (state.view !== "expansion") switchView("expansion");
    if (a.type === "shopRoom") openBuildShopModal("room");
    else if (a.type === "shopDecor") openBuildShopModal("decor");
    else if (a.type === "tile") {
      const w = state.warehouseTiles || {};
      const have = Object.keys(w).filter(function (k) { return (w[k] || 0) > 0; })[0];
      if (have) {
        ui.tileBrush = have; ui.tileTool = "paint";
        closeModal(true);
        enterDecorMode();
        toast("已选中仓库里的地砖，点击或拖动地面铺设。", "gold", "sparkle");
      } else openBuildShopModal("tile");
    }
  }

  function checkGuide() {
    if (!state) return;
    if (checkExpGuide()) { ui.guideSig = ""; renderAll(true); saveState(); }
    if (state.flags.festivalHeld) return;
    let changed = false;
    let guard = 0;
    while (guard++ < 5) {
      const step = currentGuide();
      if (!step) break;
      if (!step.check(state)) break;
      if (step.action && step.action.type === "festival" && !state.flags.festivalHeld) break;
      const reward = grantReward(step.reward);
      addLog("目标完成：「" + step.title + "」" + (reward ? " 获得 " + reward : ""), "good");
      toast("目标完成：" + step.title + (reward ? " · " + reward : ""), "gold", "check");
      A.sfx("complete");
      state.guideIndex += 1;
      changed = true;
    }
    if (changed) {
      ui.guideSig = "";
      renderAll(true);
      saveState();
    }
  }

  function grantReward(reward) {
    if (!reward) return "";
    const parts = [];
    Object.keys(reward).forEach(function (k) {
      state.resources[k] = (state.resources[k] || 0) + reward[k];
      parts.push("+" + reward[k] + " " + D.RESOURCES[k].name);
    });
    return parts.join("、");
  }

  function performGuideAction() {
    if (!started || ui.modalOpen) return;
    const expStep = currentExpGuide();
    if (expStep) { performExpGuideAction(expStep); return; }
    if (state.flags.festivalHeld) { showEndingModal(); return; }
    const step = currentGuide();
    if (!step) { toast("所有目标都完成了。继续经营城堡吧。", "good", "crown"); return; }
    const a = step.action;
    if (!a) return;
    if (a.type === "hire") {
      const w = WORKER_MAP[a.id];
      if (!w) return;
      if (state.workers[a.id].hired) { checkGuide(); return; }
      if (!ui.debugMode && state.resources.gold < w.hireCost) {
        openTradeModal("还差 " + Math.ceil(w.hireCost - state.resources.gold) + " 金币才能雇佣" + w.name + "。卖掉木材或石料就有了。");
        return;
      }
      hireWorker(a.id);
    } else if (a.type === "build") {
      const b = BUILDING_MAP[a.id];
      if (!b) return;
      if (state.buildings[a.id].status === "built") { checkGuide(); return; }
      if (b.scene === "indoor") {
        if (!state.interiorUnlocked) { toast("先建成两座庭院建筑，城堡内部才会开放。", "bad", "lock"); return; }
        if (state.view !== "indoor") {
          state.view = "indoor";
          renderAll(true);
        }
      }
      if (state.buildings[a.id].status === "available" && !canAfford(b.cost)) {
        const missingWood = Math.max(0, (b.cost.wood || 0) - state.resources.wood);
        const missingStone = Math.max(0, (b.cost.stone || 0) - state.resources.stone);
        if (missingWood > 0 || missingStone > 0) {
          toast("材料还在路上：还差 " + missingCostsText(b.cost) + "。伐木场和采石场会自动生产，稍等一会儿；着急的话可以先去行商卖点存货换金币。", "neutral", "hammer");
          ui.tab = "build";
          updateTabs();
          renderLedger(true);
          return;
        }
        openTradeModal("修复「" + b.name + "」还差 " + Math.ceil((b.cost.gold || 0) - state.resources.gold) + " 金币。把木材或石料卖给行商就有了。");
        return;
      }
      startBuild(a.id);
    } else if (a.type === "sell") {
      sellResource(a.res, false);
    } else if (a.type === "enterCastle") {
      enterCastle();
    } else if (a.type === "festival") {
      promptFestival();
    }
  }

  function enterCastle() {
    if (!state.interiorUnlocked) {
      toast("先建成两座庭院建筑，城堡内部才会开放。", "bad", "lock");
      return;
    }
    if (!state.flags.enteredCastle) {
      state.flags.enteredCastle = true;
      addLog("你第一次走进了" + cname() + "内部。房间里落满灰尘，但壁炉还能用。", "good");
    }
    state.view = "indoor";
    if (window.CastleScene && window.CastleScene.hideTooltip) window.CastleScene.hideTooltip();
    ui.guideSig = "";
    renderAll(true);
    checkGuide();
    saveState();
    toast("这里是城堡内部。修复房间，让新居民住进来。", "gold", "crest");
  }

  /* =========================================================
     节日 / 结局
     ========================================================= */
  function promptFestival() {
    if (!started || ui.modalOpen) return;
    if (state.buildings.chapel.status !== "built") {
      toast("礼拜堂还没有修复完成。", "bad", "lock");
      return;
    }
    openModal(
      modalHead("crest", "终章", "举办丰收庆典", cname() + "重新完整了。") +
      '<div class="modal-body"><p class="modal-copy">所有庭院和房间都已经修复。点亮大厅的灯，邀请居民们坐下来吃一顿热饭吧。</p>' +
      '<div class="modal-flavor">“殿下，城堡不是石头堆起来的，是人一砖一瓦住出来的。”</div>' +
      '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">再等等</button>' +
      '<button class="btn btn-gold" data-action="festival-confirm"><img src="' + I.icon("bunting") + '" alt="">点亮丰收庆典</button></div></div>'
    );
  }

  function startFestivalAnimation() {
    if (!started) return;
    const overlay = $("#festivalOverlay");
    if (!overlay) { finishFestival(); return; }
    closeModal(true);
    state.view = "outdoor";
    ui.festivalPrevSpeed = state.speed || 1;
    state.speed = 0;
    const named = D.WORKERS.filter(function (w) { return state.workers[w.id].hired; });
    const people = named.map(function (w) {
      return '<div class="festival-person"><div class="festival-portrait" style="background:#2b2119"><img src="' + I.portraitFor(w) + '" alt=""></div><span class="festival-name">' + w.name + "</span></div>";
    });
    state.genericResidents.forEach(function (r, i) {
      const type = D.MASK_TYPES.filter(function (m) { return m.id === r.type; })[0] || D.MASK_TYPES[0];
      people.push('<div class="festival-person" style="--bob:' + (i * -0.24) + 's"><div class="festival-portrait" style="background:#2b2119"><img src="' + guestPortraitFor(r) + '" alt=""></div><span class="festival-name">' + r.name + "</span></div>");
    });
    let confetti = "";
    const colors = ["#d3a646", "#c15c4f", "#6f8d5b", "#f0d28a", "#5b7b9d", "#e6c675"];
    for (let i = 0; i < 28; i++) {
      confetti += '<i style="left:' + (Math.random() * 96 + 2) + "%;background:" + colors[i % colors.length] +
        ";--dur:" + (2.4 + Math.random() * 2.6).toFixed(2) + "s;--delay:" + (Math.random() * 2.2).toFixed(2) + 's"></i>';
    }
    let lanterns = "";
    for (let i = 0; i < 9; i++) {
      lanterns += '<em class="festival-lantern" style="left:' + (Math.random() * 92 + 4) + "%;bottom:-12px;--dur:" +
        (5 + Math.random() * 3).toFixed(1) + "s;--delay:" + (Math.random() * 2).toFixed(1) + 's"></em>';
    }
    overlay.innerHTML =
      '<div class="festival-confetti">' + confetti + "</div>" +
      '<div class="festival-lanterns">' + lanterns + "</div>" +
      '<div class="festival-stage">' +
      '<div class="festival-kicker">WINDREST · HARVEST FESTIVAL</div>' +
      '<h2 class="festival-title">丰收庆典</h2>' +
      '<div class="festival-sub">第 ' + state.day + " 天 · 所有居民都来到了城堡门外</div>" +
      '<div class="festival-crowd">' + people.join("") + "</div>" +
      '<button class="festival-btn" data-action="festival-complete">点亮最后一盏灯</button>' +
      "</div>";
    overlay.hidden = false;
    overlay.classList.remove("lit");
    A.sfx("festival");
    if (window.CastleScene) window.CastleScene.bellPulse();
  }

  function finishFestival() {
    if (state.flags.festivalHeld) return;
    const overlay = $("#festivalOverlay");
    if (overlay) overlay.classList.add("lit");
    state.flags.festivalHeld = true;
    state.flags.festivalDay = state.day;
    state.guideIndex = D.GUIDE.length;
    state.speed = ui.festivalPrevSpeed || 1;
    addLog("丰收庆典在" + cname() + "举行。所有居民聚在城堡门外，灯火和彩纸落满庭院。", "good");
    ui.guideSig = "";
    saveState();
    renderAll(true);
    setTimeout(function () {
      if (overlay) overlay.hidden = true;
      showEndingModal();
    }, 1200);
  }

  function holdFestival() {
    startFestivalAnimation();
  }

  function promptNewGame() {
    if (peekSave()) {
      openModal(
        modalHead("help", "重要决定", "开始新的故事？", "旧存档会被新的故事覆盖。") +
        '<div class="modal-body"><p class="modal-copy">当前的居民、建筑和手记都会留在上一段故事里。</p>' +
        '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">再想想</button>' +
        '<button class="btn btn-danger" data-action="reset-confirm">重新开始</button></div></div>'
      );
    } else {
      beginNewGame();
    }
  }

  /* =========================================================
     实时 UI
     ========================================================= */
  function updateRealtimeUI(dt) {
    ui.uiAccum += dt;
    if (ui.uiAccum >= 0.2) { ui.uiAccum = 0; updateTopbar(); }
    ui.dailyAccum += dt;
    if (ui.dailyAccum >= 0.5) { ui.dailyAccum = 0; updateDailyStatus(); updateHint(); }
    ui.guideUiAccum += dt;
    if (ui.guideUiAccum >= 0.5) {
      ui.guideUiAccum = 0;
      updateGuideBarIfChanged();
    }
    ui.ledgerAccum += dt;
    if (ui.ledgerAccum >= 1.2) {
      ui.ledgerAccum = 0;
      if (!ui.modalOpen && !ui.dialogueOpen) renderLedger(false);
    }
    ui.audioAccum += dt;
    if (ui.audioAccum >= 1.5) { ui.audioAccum = 0; updateAudioEnvironment(); }
  }

  function updateBuildShopButton() {
    const btn = $("#buildShopBtn");
    if (!btn || !state) return;
    btn.hidden = !started || !state.expansionUnlocked;
    btn.classList.toggle("locked", !state.expansionUnlocked);
    btn.title = "工坊：房间 / 装饰 / 地砖";
    const eg = currentExpGuide();
    btn.classList.toggle("guide-glow", !!(eg && eg.id !== "exp_visit" && !ui.decorMode && !ui.placement));
  }

  function updateShopButton() {
    const btn = $("#shopBtn");
    if (!btn || !state) return;
    const built = D.SHOPS.filter(function (s) { return state.shops[s.id].status === "built"; }).length;
    const count = $("#shopCount");
    if (count) count.textContent = built;
    btn.title = "庭院商铺：" + built + " / " + D.SHOPS.length + " 营业中，点击查看";
  }

  function openShopModal() {
    if (!started) return;
    refreshShopUnlocks();
    const built = D.SHOPS.filter(function (s) { return state.shops[s.id].status === "built"; }).length;
    const rows = D.SHOPS.map(function (shop) {
      const st = state.shops[shop.id];
      const can = canAfford(shop.cost);
      const status = st.status === "built"
        ? "营业中 · 金币 +" + (shop.income * 60).toFixed(1) + "/分"
        : st.status === "available"
          ? "可开业 · 金币 +" + (shop.income * 60).toFixed(1) + "/分"
          : shop.unlockText;
      const action = st.status === "built"
        ? '<span class="shop-open">营业中</span>'
        : st.status === "available"
          ? '<button class="btn btn-gold btn-small" data-action="shop-build" data-id="' + shop.id + '"' + (can ? "" : " disabled") + '>开业</button>'
          : '<span class="shop-lock">未开放</span>';
      return '<div class="quick-shop-row ' + st.status + '"><div class="quick-shop-icon"><img src="' + I.buildingIcon(shop.icon) + '" alt=""></div>' +
        '<div class="quick-shop-copy"><b>' + shop.name + '</b><span>' + status + '</span>' +
        (st.status === "available" ? '<em>' + costHTML(shop.cost, true) + '</em>' : "") + "</div>" +
        '<div class="quick-shop-action">' + action + "</div></div>";
    }).join("");
    openModal(
      modalHead("market", "庭院 · 商铺", "商铺一览", built + " / " + D.SHOPS.length + " 营业中 · 会持续带来金币") +
      '<div class="modal-body"><div class="quick-shop-list">' + rows + "</div>" +
      '<div class="modal-actions"><span class="modal-note">领地商铺在「领地」页底部建设</span><button class="btn btn-primary" data-action="close-modal">关闭</button></div></div>'
    );
  }

  function updateMenuButton() {
    const btn = $("#menuBtn");
    if (!btn || !state) return;
    const ready = state.buildings.kitchen.status === "built";
    btn.classList.toggle("locked", !ready);
    btn.classList.toggle("ready", ready);
    btn.title = ready
      ? "厨房菜单：已解锁 " + state.menus.length + " 道菜，点击购买"
      : "先修复厨房，才能准备菜单";
    const count = $("#menuCount");
    if (count) count.textContent = String(state.menus.length);
  }

  function updateTopbar() {
    if (!state) return;
    const hour = getHour();
    $("#dayLabel").textContent = "第 " + state.day + " 天";
    $("#clockLabel").textContent = String(Math.floor(hour)).padStart(2, "0") + ":" + String(Math.floor((hour % 1) * 60)).padStart(2, "0");
    $("#dayFill").style.width = (state.dayProgress * 100).toFixed(1) + "%";
    const weather = D.WEATHER[state.weather];
    if (ui.lastWeather !== state.weather) {
      ui.lastWeather = state.weather;
      $("#weatherIcon").src = I.icon(weather.icon);
      $("#weatherLabel").textContent = weather.name;
      $("#weatherIcon").title = weather.desc;
    }
    const rates = productionRates();
    RES_ORDER.forEach(function (key) {
      const el = $("#resVal-" + key);
      if (!el) return;
      if (ui.debugMode) {
        if (el.textContent !== "无限") el.textContent = "无限";
        const rateEl = $("#resRate-" + key);
        if (rateEl) rateEl.textContent = "无限";
        return;
      }
      const val = Math.floor(state.resources[key]);
      if (el.textContent !== String(val)) {
        el.textContent = val;
        if (val > ui.lastRes[key]) {
          el.classList.remove("bump");
          void el.offsetWidth;
          el.classList.add("bump");
          setTimeout(function () { el.classList.remove("bump"); }, 320);
        }
        ui.lastRes[key] = val;
      }
      const rateEl = $("#resRate-" + key);
      if (rateEl) {
        if (key === "gold") {
          const goldRate = (residentGoldRate() + shopIncomeRate()) * 60;
          rateEl.textContent = goldRate > 0 ? "+" + goldRate.toFixed(1) + "/分" : "靠行商";
        } else rateEl.textContent = "+" + (rates[key] * 60).toFixed(1) + "/分";
      }
    });
    setSpeedButtons(state.speed);
    updateSoundButton();
    updateProgressWidget();
  }

  function productionRates() {
    const eff = efficiencyInfo();
    const rates = { wood: 0, stone: 0, food: 0 };
    D.BUILDINGS.forEach(function (b) {
      const bs = state.buildings[b.id];
      if (bs.status !== "built" || !b.worker || !state.workers[b.worker] || !state.workers[b.worker].hired) return;
      const mult = eff.multiplier * outputMultiplier(b) * (b.id === "farm" && state.weather === "rain" ? 1.25 : 1);
      Object.keys(b.output || {}).forEach(function (k) {
        if (rates[k] != null) rates[k] += b.output[k] * mult;
      });
    });
    return rates;
  }

  function updateProgressWidget() {
    const total = D.COMPLETION_TOTAL;
    const built = D.countBuilt(state);
    let partial = 0;
    let buildingName = "";
    let buildingPct = 0;
    D.BUILDINGS.forEach(function (b) {
      const bs = state.buildings[b.id];
      if (!bs) return;
      if (bs.status === "built") partial += 1;
      else if (bs.status === "building") {
        const pr = Math.max(0, Math.min(1, bs.progress || 0));
        partial += pr;
        if (!buildingName) { buildingName = b.name; buildingPct = Math.round(pr * 100); }
      }
    });
    $("#progressValue").textContent = built + " / " + total;
    $("#progressFill").style.width = (partial / total * 100).toFixed(1) + "%";
    const info = castleLevelInfo();
    const stage = castleProgressStage();
    state.castleLevel = info.level;
    state.castlePrestige = info.prestige;
    state.castleStage = stage;
    const pw = $("#progressWidget");
    if (pw) {
      pw.title = "城堡阶段 " + stage + "/8 · " + CASTLE_STAGE_NAMES[stage] + " · Lv." + info.level + " " + info.name + " · 威望 " + info.prestige;
      $("#progressSub").textContent = buildingName
        ? "建造中：" + buildingName + " " + buildingPct + "%"
        : "阶段 " + stage + "/8 · " + CASTLE_STAGE_NAMES[stage] + " · Lv." + info.level;
    }
    const levelEl = $("#castleLevelText");
    if (levelEl) levelEl.textContent = "Lv." + info.level;
  }

  function updateDailyStatus() {
    const el = $("#dailyStatus");
    if (!el || !state) return;
    const eff = efficiencyInfo();
    const residents = countResidents();
    const shopUpkeep = D.SHOPS.filter(function (sh) { return state.shops[sh.id].status === "built"; }).length + landShopBuiltCount();
    const menuFood = menuUpkeep();
    const upkeep = Math.max(0, residents - kitchenFoodReduction()) + shopUpkeep + menuFood;
    const satTitle = escapeHTML(eff.satisfaction.reasons.map(function (r) {
      return r.label + " " + (r.value > 0 ? "+" : "") + r.value;
    }).join(" · "));
    const chips = [];
    chips.push('<span class="daily-chip"><img src="' + I.icon("people") + '" alt="">居民 <b>' + residents + '</b>/' + residentCapacity() + "</span>");
    const ff = foodForecast();
    chips.push('<span class="daily-chip ' + (ff.net < 0 ? "bad" : "good") + '" title="每天：厨房产出 +' + ff.prod + '（4 + 新鲜食材 ' + ff.fresh + '），口粮消耗 −' + ff.upkeep + '（居民 ' + residents + '，厨房减免 ' + kitchenFoodReduction() + '，商铺 ' + shopUpkeep + '，菜品 ' + menuFood + '）"><img src="' + I.icon("food") + '" alt="">食物 <b>' + ff.food + "</b> " + (ff.net >= 0 ? "+" : "") + ff.net + "/天</span>");
    chips.push('<span class="daily-chip"><img src="' + I.icon("sparkle") + '" alt="">效率 <b>' + (eff.percent >= 0 ? "+" : "") + eff.percent + "%</b></span>");
    chips.push('<span class="daily-chip ' + (eff.satisfaction.score >= 55 ? "good" : "bad") + '" title="' + satTitle + '">满意 <b>' + eff.satisfaction.score + "</b></span>");
    el.innerHTML = chips.join("");
  }

  function getHour() { return (6 + state.dayProgress * 24) % 24; }

  function setSpeedButtons(speed) {
    $$(".speed-btn").forEach(function (b) { b.classList.toggle("active", Number(b.dataset.speed) === speed); });
  }

  function updateSoundButton() {
    const btn = $("#soundBtn");
    if (!btn) return;
    if (ui.lastSoundMuted === muted && btn.firstElementChild) return;
    ui.lastSoundMuted = muted;
    btn.classList.toggle("muted", muted);
    btn.innerHTML = '<img src="' + I.icon(muted ? "soundOff" : "sound") + '" alt="">';
    btn.title = muted ? "开启声音" : "关闭声音";
  }

  function updateAudioEnvironment() {
    if (!started || !state) return;
    const hour = getHour();
    let night = 0;
    if (hour >= 20.5 || hour < 4.75) night = 1;
    else if (hour >= 18.3) night = clamp((hour - 18.3) / 2.2, 0, 1);
    else if (hour < 6.4) night = clamp((6.4 - hour) / 1.65, 0, 1);
    try {
      A.setNight(night);
      A.setRain(state.weather === "rain");
    } catch (e) { /* ignore */ }
  }

  function updateGuideBarIfChanged() {
    if (!state) return;
    const step = currentGuide();
    const eff = efficiencyInfo();
    let constructionSig = "";
    if (step && step.action && step.action.type === "build") {
      const bs = state.buildings[step.action.id];
      if (bs) constructionSig = bs.status + ":" + Math.floor((bs.progress || 0) * 100);
    }
    const sig = [
      state.guideIndex,
      state.expGuideIndex,
      state.expansionUnlocked ? tileTotal() : "",
      constructionSig,
      state.view,
      state.flags.festivalHeld ? "f" : "",
      Math.floor(state.resources.gold),
      Math.floor(state.resources.wood),
      Math.floor(state.resources.stone),
      Math.floor(state.resources.food),
      eff.residents,
      state.interiorUnlocked ? "i" : "",
      state.buildings.chapel.status
    ].join("|");
    if (sig !== ui.guideSig) {
      ui.guideSig = sig;
      renderGuideBar();
    }
    updateDailyStatus();
    updateHint();
  }

  /* =========================================================
     顶栏目标
     ========================================================= */
  function expGuideActionInfo(step) {
    const t = step.action.type;
    if (t === "gotoExpansion") return { label: state.view === "expansion" ? "已在扩建层" : "前往扩建层 ▸", cls: "btn-gold" };
    if (t === "shopRoom") return { label: "打开工坊 · 买房间", cls: "btn-gold" };
    if (t === "shopDecor") return { label: "打开工坊 · 买装饰", cls: "btn-gold" };
    if (t === "tile") return { label: tileTotal() > 0 ? "去铺地砖 ▸" : "打开工坊 · 买地砖", cls: "btn-gold" };
    return { label: "继续", cls: "btn-gold" };
  }

  function guideActionInfo(step) {
    if (!step) return { label: "完成", cls: "btn-wood" };
    const a = step.action;
    if (!a) return { label: "继续", cls: "btn-wood" };
    if (a.type === "hire") {
      const w = WORKER_MAP[a.id];
      if (state.workers[a.id].hired) return { label: "已雇佣", cls: "btn-wood", disabled: true };
      if (!ui.debugMode && state.resources.gold < w.hireCost) {
        return { label: "去行商凑 " + Math.ceil(w.hireCost - state.resources.gold) + " 金", cls: "btn-gold", short: "还差金币" };
      }
      return { label: "雇佣 " + w.name + " · " + w.hireCost + " 金", cls: "btn-gold" };
    }
    if (a.type === "build") {
      const b = BUILDING_MAP[a.id];
      const bs = state.buildings[a.id];
      if (bs.status === "built") return { label: "已完成", cls: "btn-wood", disabled: true };
      if (bs.status === "building") return { label: "施工中 " + Math.floor(bs.progress * 100) + "%", cls: "btn-wood", disabled: true };
      if (bs.status === "locked") return { label: "查看条件", cls: "btn-wood" };
      if (!canAfford(b.cost)) return { label: "材料不足 · 查看", cls: "btn-gold", short: missingCostsText(b.cost) };
      return { label: "建造 " + b.name + " · " + b.time + "秒", cls: "btn-gold" };
    }
    if (a.type === "sell") {
      const s = D.SELL_INFO[a.res];
      const have = Math.floor(state.resources[a.res] || 0);
      return {
        label: have >= s.amount ? "卖出 " + s.amount + " " + D.RESOURCES[a.res].name + " · +" + sellPrice(a.res) + "金" : "等待" + D.RESOURCES[a.res].name,
        cls: "btn-gold",
        disabled: have < s.amount,
        short: have < s.amount ? "还差 " + (s.amount - have) + " " + D.RESOURCES[a.res].name : ""
      };
    }
    if (a.type === "enterCastle") return { label: "进入城堡", cls: "btn-gold" };
    if (a.type === "festival") return { label: "举办丰收庆典", cls: "btn-gold" };
    return { label: "继续", cls: "btn-gold" };
  }

  function renderGuideBar() {
    const bar = $("#topObjective");
    if (!bar || !state) return;
    const ex = currentExpGuide();
    if (ex) {
      const exAction = expGuideActionInfo(ex);
      const exProgress = ex.progress ? ex.progress(state) : "";
      const exReward = ex.reward ? Object.keys(ex.reward).map(function (k) {
        return '<span class="top-obj-reward"><img src="' + I.icon(D.RESOURCES[k].icon) + '" alt="">+' + ex.reward[k] + '</span>';
      }).join("") : "";
      const base = currentGuide();
      const festivalPending = !state.flags.festivalHeld && base && base.action && base.action.type === "festival";
      bar.innerHTML =
        '<span class="top-obj-badge">扩</span>' +
        '<div class="top-obj-copy">' +
        '<div class="top-obj-kicker">扩建层引导 · ' + (state.expGuideIndex + 1) + " / " + EXP_GUIDE.length + '</div>' +
        '<div class="top-obj-title">' + ex.title + '</div>' +
        '<div class="top-obj-meta">' +
        (exProgress ? '<span class="top-obj-progress">' + exProgress + '</span>' : "") + exReward +
        '</div></div>' +
        '<div class="top-obj-actions">' +
        '<button class="btn ' + exAction.cls + ' top-obj-main" data-action="guide">' + escapeHTML(exAction.label) + '</button>' +
        (festivalPending ? '<button class="btn btn-wood btn-small top-obj-trade" data-action="festival">举办庆典</button>' : "") +
        '<button class="btn btn-ghost btn-small top-obj-trade" data-action="exp-guide-skip" title="跳过扩建层引导">跳过</button>' +
        '</div>';
      return;
    }
    if (state.flags.festivalHeld) {
      bar.innerHTML =
        '<span class="top-obj-badge">终</span>' +
        '<div class="top-obj-copy"><div class="top-obj-kicker">庆典之后 · 自由经营</div>' +
        '<div class="top-obj-title">灯火长明</div>' +
        '<div class="top-obj-meta">居民会自动生产金币 · 菜单和扩建层已开放</div></div>' +
        '<div class="top-obj-actions">' +
        (state.expansionUnlocked ? '<button class="btn btn-gold top-obj-trade" data-action="open-expansion">扩建层</button>' : "") +
        '</div>';
      return;
    }
    const step = currentGuide();
    if (!step) {
      bar.innerHTML =
        '<span class="top-obj-badge">完</span>' +
        '<div class="top-obj-copy"><div class="top-obj-kicker">自由经营</div>' +
        '<div class="top-obj-title" id="topObjTitle">风息堡的日常</div>' +
        '<div class="top-obj-meta">查看菜单、扩建房间，或者去庭院添一间商铺。</div></div>' +
        '<div class="top-obj-actions">' +
        (state.expansionUnlocked ? '<button class="btn btn-gold top-obj-trade" data-action="open-expansion">扩建层</button>' : "") +
        '</div>';
      return;
    }
    const idx = state.guideIndex;
    const action = guideActionInfo(step);
    const progress = step.progress ? step.progress(state) : "";
    const rewardHTML = step.reward ? Object.keys(step.reward).map(function (k) {
      return '<span class="top-obj-reward"><img src="' + I.icon(D.RESOURCES[k].icon) + '" alt="">+' + step.reward[k] + '</span>';
    }).join("") : "";
    bar.innerHTML =
      '<span class="top-obj-badge">' + (idx + 1) + '</span>' +
      '<div class="top-obj-copy">' +
      '<div class="top-obj-kicker">下一步 · ' + (idx + 1) + " / " + D.GUIDE.length + '</div>' +
      '<div class="top-obj-title">' + step.title + '</div>' +
      '<div class="top-obj-meta">' +
      (progress ? '<span class="top-obj-progress">' + progress + '</span>' : "") +
      rewardHTML +
      '</div></div>' +
      '<div class="top-obj-actions">' +
      '<button class="btn ' + action.cls + ' top-obj-main" data-action="guide"' + (action.disabled ? " disabled" : "") + '>' +
      escapeHTML(action.label) + '</button></div>';
  }

  function updateHint() {
    const hint = $("#hintText");
    if (!hint || !state) return;
    let text = "";
    const exStep = currentExpGuide();
    if (exStep) {
      text = exStep.desc;
    } else if (state.flags.festivalHeld) {
      text = state.expansionUnlocked
        ? "城堡扩建层已经开放：点击画面上方「扩建层」，建造新房间，邀请戴面具的居民。"
        : "庆典结束了，但炉火还在烧。可以继续经营，或回顾庆典。";
    } else {
      const step = currentGuide();
      if (step) text = step.desc;
      else if (state.expansionUnlocked) text = "扩建层已经开放，去建造新房间，邀请新的居民。";
      else text = "跟着金色按钮走，就能一步步修复城堡。";
    }
    if (hint.textContent !== text) hint.textContent = text;
  }

  /* =========================================================
     场景 / 视图
     ========================================================= */
  function switchView(view) {
    if (!started) return;
    if (view === "land") teach("land", "第一次来到领地", "点田地播种、成熟后收获。作物既能做菜，也能卖给行商；不同作物解锁的特殊菜谱门槛更高。");
    const tickerEl = $("#sceneTicker");
    if (tickerEl) { tickerEl.hidden = true; tickerEl.textContent = ""; }
    window.__castleBubbles = [];
    if (ui.placement) cancelPlacement();
    if (view === "indoor" && !state.interiorUnlocked) {
      toast("先建成两座庭院建筑，城堡内部才会开放。", "bad", "lock");
      return;
    }
    if (view === "expansion" && !state.expansionUnlocked) {
      toast("修复所有房间后，扩建层才会开放。", "bad", "lock");
      return;
    }
    if (view === "land" && state.view === "land") return;
    state.view = view;
    if (view === "expansion" && !state.flags.expVisited) {
      state.flags.expVisited = true;
      setTimeout(checkGuide, 200);
    }
    state.currentFloor = Math.max(0, Math.min(state.expansionFloorCount - 1, state.currentFloor || 0));
    if (view === "indoor") state.flags.enteredCastle = true;
    if (window.CastleScene && window.CastleScene.hideTooltip) window.CastleScene.hideTooltip();
    ui.guideSig = "";
    renderAll(true);
    checkGuide();
    saveState();
    A.sfx("page");
  }

  function updateSceneChrome() {
    const indoor = state.view === "indoor";
    const expansion = state.view === "expansion";
    const land = state.view === "land";
    const cn = (state && state.castleName) || "风息堡";
    $("#sceneLocationTitle").textContent = expansion ? cn + "扩建层 · 第 " + (state.currentFloor + 1) + " 层" : indoor ? cn + "大厅" : land ? cn + "领地" : cn + "庭院";
    $("#sceneLocationSub").textContent = expansion ? "UPPER WING · FLOOR " + (state.currentFloor + 1) : indoor ? "GREAT HALL · 内部" : land ? "OUTER FIELDS · 农田" : "WINDREST COURTYARD";
    const vs = $("#viewSwitch");
    if (vs) {
      vs.hidden = !started;
      $$(".view-btn", vs).forEach(function (b) {
        b.classList.toggle("active", b.dataset.view === state.view);
        if (b.dataset.view === "indoor") b.disabled = !state.interiorUnlocked;
        if (b.dataset.view === "expansion") {
          b.hidden = !state.expansionUnlocked;
          b.disabled = !state.expansionUnlocked;
          const eg = currentExpGuide();
          b.classList.toggle("guide-glow", !!(eg && eg.id === "exp_visit" && state.view !== "expansion"));
        }
      });
    }
    const frame = $("#sceneFrame");
    if (frame) {
      frame.classList.toggle("is-indoor", indoor || expansion);
      frame.classList.toggle("is-expansion", expansion);
    }
  }

  /* =========================================================
     弹窗
     ========================================================= */
  function modalHead(icon, kicker, title, subtitle) {
    const isBuildingIcon = D.BUILDINGS.some(function (b) { return b.icon === icon; });
    const iconSrc = isBuildingIcon ? I.buildingIcon(icon) : I.icon(icon);
    return '<div class="modal-page-head"><div class="modal-title-wrap">' +
      '<div class="modal-icon"><img src="' + iconSrc + '" alt=""></div>' +
      '<div><div class="modal-kicker">' + kicker + '</div><h3 class="modal-title">' + title + "</h3>" +
      '<div class="modal-subtitle">' + subtitle + "</div></div></div>" +
      '<button class="modal-close" data-action="close-modal" aria-label="关闭"><img src="' + I.icon("close") + '" alt=""></button></div>';
  }

  function openModal(innerHTML, options) {
    const opts = options || {};
    lastFocus = document.activeElement;
    const root = $("#modalRoot");
    root.innerHTML = '<div class="modal-backdrop"><div class="modal ' + (opts.className || "") + '">' + innerHTML + "</div></div>";
    ui.modalOpen = true;
    const backdrop = root.querySelector(".modal-backdrop");
    requestAnimationFrame(function () { backdrop.classList.add("show"); });
    if (opts.dismissible !== false) {
      backdrop.addEventListener("click", function (e) { if (e.target === backdrop) closeModal(); });
    }
    const closeBtn = root.querySelector(".modal-close");
    if (closeBtn) closeBtn.focus();
  }

  function closeModal(instant) {
    const root = $("#modalRoot");
    if (!root || !root.firstElementChild) { ui.modalOpen = false; return; }
    ui.modalOpen = false;
    const backdrop = root.querySelector(".modal-backdrop");
    if (backdrop) backdrop.classList.remove("show");
    if (instant) root.innerHTML = "";
    else setTimeout(function () { if (!ui.modalOpen) root.innerHTML = ""; }, 170);
    if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (e) { /* ignore */ } }
    setTimeout(pumpTeach, 220);
  }

  function showDialogue(opts) {
    const npc = D.NPCS[opts.npc] || D.NPCS.samuel;
    const lines = opts.lines.slice();
    let idx = 0, chars = 0, typing = false, timer = null;
    lastFocus = document.activeElement;
    const root = $("#modalRoot");
    root.innerHTML =
      '<div class="modal-backdrop show"><div class="modal dialogue-modal">' +
      '<div class="dialogue-side"><div class="dialogue-portrait"><img src="' + I.npcPortrait(opts.npc) + '" alt=""></div></div>' +
      '<div class="dialogue-content"><div class="dialogue-name">' + npc.name + "<small>" + npc.title + "</small></div>" +
      '<div class="dialogue-text" id="dialogueText"></div>' +
      '<div class="dialogue-bottom"><span class="dialogue-page" id="dialoguePage">1 / ' + lines.length + "</span>" +
      '<span class="dialogue-hint">点击继续</span>' +
      '<div class="dialogue-actions"><button class="btn btn-ghost btn-small" data-action="dialogue-skip">跳过</button>' +
      '<button class="btn btn-primary" data-action="dialogue-next">继续 ▸</button></div></div></div></div></div>';
    ui.modalOpen = true;
    ui.dialogueOpen = true;
    const textEl = $("#dialogueText");
    const pageEl = $("#dialoguePage");
    const nextBtn = root.querySelector('[data-action="dialogue-next"]');
    function paintText() {
      textEl.innerHTML = escapeHTML((lines[idx] || "").slice(0, chars)) + (typing ? '<span class="caret"></span>' : "");
    }
    function startLine() {
      chars = 0; typing = true;
      pageEl.textContent = (idx + 1) + " / " + lines.length;
      nextBtn.textContent = "继续 ▸";
      paintText();
      if (timer) clearInterval(timer);
      timer = setInterval(function () {
        if (chars < lines[idx].length) { chars++; paintText(); }
        else {
          typing = false; clearInterval(timer); timer = null;
          paintText(); nextBtn.textContent = idx === lines.length - 1 ? "结束对话" : "继续 ▸";
        }
      }, 26);
    }
    function finishLine() {
      if (timer) { clearInterval(timer); timer = null; }
      typing = false; chars = lines[idx].length; paintText();
      nextBtn.textContent = idx === lines.length - 1 ? "结束对话" : "继续 ▸";
    }
    function advance() {
      if (typing) { finishLine(); return; }
      if (idx < lines.length - 1) { idx++; startLine(); A.sfx("page"); }
      else finish();
    }
    function finish() {
      if (!ui.dialogueOpen) return;
      if (timer) clearInterval(timer);
      ui.dialogueOpen = false;
      ui.modalOpen = false;
      root.innerHTML = "";
      if (opts.onDone) opts.onDone();
    }
    window.__dialogueAdvance = advance;
    window.__dialogueFinish = finish;
    startLine();
    const modalEl = root.querySelector(".dialogue-modal");
    modalEl.addEventListener("click", function (e) { if (!e.target.closest("button")) advance(); });
  }

  function openAreaModal(id) {
    if (!started || !state) return;
    const b = BUILDING_MAP[id];
    if (!b) return;
    const bs = state.buildings[id];
    const w = b.worker ? WORKER_MAP[b.worker] : null;
    const status = b.scene === "indoor" ? (state.interiorUnlocked ? D.statusText(bs) : "未进入") : D.statusText(bs);
    const workerActive = w && state.workers[w.id].hired;
    const output = outputRateText(b);
    const rows = [];
    rows.push(["类型", b.scene === "indoor" ? "城堡房间" : "庭院建筑"]);
    rows.push(["状态", status]);
    if (bs.status === "built") {
      rows.push(["等级", "Lv." + (bs.level || 1) + " / " + D.MAX_BUILDING_LEVEL]);
      rows.push(["产出", output]);
      rows.push(["负责人", workerActive ? w.name : "尚未安排"]);
    } else if (bs.status === "available") {
      rows.push(["建造耗时", "约 " + b.time + " 秒"]);
      rows.push(["造价", costShort(b.cost)]);
    } else if (bs.status === "locked") {
      rows.push(["解锁条件", b.scene === "indoor" ? "先开放城堡内部" : (w ? "先雇佣 " + w.name : "完成前置目标")]);
    }
    const infoRows = '<div class="info-rows">' + rows.map(function (r) {
      return '<div class="info-row"><span>' + r[0] + "</span><b>" + r[1] + "</b></div>";
    }).join("") + "</div>";
    let extra = "";
    let actions = '<button class="btn btn-ghost" data-action="close-modal">关闭</button>';
    if (bs.status === "built") {
      const lvl = bs.level || 1;
      extra = '<div class="requirement"><img src="' + I.icon("sparkle") + '" alt="">' +
        (workerActive ? "现在由 " + w.name + " 自动运作 · " + output : "这个区域已经修复。" ) +
        "</div>" + '<div class="modal-flavor">“' + b.flavor + '”</div>';
      if (lvl < D.MAX_BUILDING_LEVEL) {
        actions = '<button class="btn btn-ghost" data-action="close-modal">关闭</button>' +
          '<button class="btn btn-wood" data-action="upgrade-open" data-id="' + b.id + '"><img src="' + I.icon("arrow") + '" alt="">升级房间 · Lv.' + lvl + '</button>';
      }
    } else if (bs.status === "building") {
      extra = '<div class="progress-bar staffed"><i style="width:' + Math.floor(bs.progress * 100) + '%"></i></div>' +
        '<div class="progress-label"><span>施工进度</span><span>' + Math.floor(bs.progress * 100) + "%</span></div>";
    } else if (bs.status === "available") {
      const afford = canAfford(b.cost);
      extra = '<div class="requirement"><img src="' + I.icon("clock") + '" alt="">约 ' + b.time + ' 秒完成，建成后自动运作</div>' +
        '<div class="modal-flavor">“' + b.flavor + '”</div>';
      actions = '<button class="btn btn-ghost" data-action="close-modal">稍后</button>' +
        '<button class="btn btn-gold" data-action="build" data-id="' + b.id + '"><img src="' + I.icon("hammer") + '" alt="">' +
        (afford ? "开始建造" : "材料不足") + "</button>";
    } else {
      let req = "";
      if (b.scene === "outdoor" && w) req = "先雇佣 " + w.name + "（" + w.hireCost + " 金币）";
      else if (b.scene === "indoor" && !state.interiorUnlocked) req = "建成两座庭院建筑后开放";
      else if (b.id === "chapel") req = "先修复四个房间";
      extra = '<div class="requirement"><img src="' + I.icon("lock") + '" alt="">' + req + "</div>";
      if (b.scene === "outdoor" && w) {
        actions = '<button class="btn btn-ghost" data-action="close-modal">关闭</button>' +
          '<button class="btn btn-gold" data-action="tab" data-tab="people"><img src="' + I.icon("people") + '" alt="">去居民页</button>';
      }
    }
    openModal(
      modalHead(b.icon, b.scene === "indoor" ? "城堡内部 · 房间" : "庭院 · 生产建筑", b.name, "需要 " + b.time + " 秒") +
      '<div class="modal-body"><p class="modal-copy">' + b.desc + "</p>" +
      infoRows +
      (bs.status === "available" ? '<div class="cost-row" style="margin-top:9px"><span class="cost-label">所需材料</span>' + costHTML(b.cost, true) + "</div>" : "") +
      extra +
      '<div class="modal-actions">' + actions + "</div></div>"
    );
  }

  function openRenameModal(first) {
    ui.namingIntro = !!first;
    const head = modalHead("crest", first ? "开局 · 命名" : "命名你的城堡", "给城堡起个名字", first ? "先给这座废墟起个名字吧，最多 14 个字；这个名字会出现在各个地方。" : "最多 14 个字；这个名字会出现在各个地方。");
    const headHTML = first ? head.replace(/<button class="modal-close"[\s\S]*?<\/button>/, "") : head;
    openModal(
      headHTML +
      '<div class="modal-body"><form id="renameForm" onsubmit="return false" style="display:flex;gap:8px;align-items:center">' +
      '<input class="rename-input" id="renameInput" type="text" maxlength="14" autocomplete="off" value="' + escapeHTML(state.castleName || "风息堡") + '" placeholder="输入城堡名字">' +
      '<button type="button" class="btn btn-gold" data-action="rename-confirm">确认</button></form>' +
      '<div class="modal-actions" style="margin-top:10px">' +
      (first ? '<button class="btn btn-ghost" data-action="rename-skip">沿用「' + escapeHTML(state.castleName || "风息堡") + '」</button>'
             : '<button class="btn btn-ghost" data-action="close-modal">取消</button>') +
      '</div></div>',
      { className: "modal-rename", dismissible: !first }
    );
    setTimeout(function () {
      const inp = $("#renameInput");
      if (!inp) return;
      inp.addEventListener("keydown", function (e) {
        if (e.key === "Enter") { e.preventDefault(); applyRename(); }
        e.stopPropagation();
      });
      inp.focus(); inp.select();
    }, 120);
  }

  function finishNaming() {
    if (!ui.namingIntro) return false;
    ui.namingIntro = false;
    closeModal(true);
    showIntroDialogue();
    return true;
  }

  function applyRename() {
    const inp = $("#renameInput");
    const name = (inp && inp.value && inp.value.trim()) ? inp.value.trim().slice(0, 14) : null;
    if (!name) { if (inp) inp.focus(); return; }
    state.castleName = name;
    addLog("城堡命名为「" + name + "」。", "good");
    A.sfx("complete");
    renderAll(true);
    saveState(true);
    if (finishNaming()) {
      toast("城堡定名为「" + name + "」。", "gold", "crest");
      return;
    }
    toast("城堡已命名为「" + name + "」。重新看看各处吧。", "gold", "crest");
    closeModal(true);
  }

  function openCastleModal() {
    const cn = cname();
    const built = D.countBuilt(state);
    const out = D.countBuilt(state, "outdoor");
    const inside = D.countBuilt(state, "indoor");
    openModal(
      modalHead("crest", "城堡档案", cn + (state.view === "indoor" ? "大厅" : "庭院"), "一座正在重新亮起灯的城堡") +
      '<div class="modal-body"><p class="modal-copy">' +
      (built >= 8 ? "所有区域都恢复了。" + cn + "重新完整，壁炉、厨房和每一扇窗都亮着。" : "还有房间在等一盏灯。继续修复，让更多居民住进来。") +
      "</p>" +
      '<div class="modal-stats">' +
      '<div class="modal-stat"><img src="' + I.icon("crown") + '" alt=""><span>复兴进度<b>' + built + " / " + D.COMPLETION_TOTAL + "</b></span></div>" +
      '<div class="modal-stat"><img src="' + I.icon("hammer") + '" alt=""><span>庭院<b>' + out + " / 3</b></span></div>" +
      '<div class="modal-stat"><img src="' + I.icon("book") + '" alt=""><span>城堡内<b>' + inside + " / 5</b></span></div>" +
      '<div class="modal-stat"><img src="' + I.icon("people") + '" alt=""><span>居民<b>' + D.countHired(state) + " / 7</b></span></div>" +
      "</div>" +
      '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">继续经营</button></div></div>'
    );
  }

  function tradeBought(res) {
    if (!state.trade || state.trade.day !== state.day) state.trade = { day: state.day, bought: { wood: 0, stone: 0, food: 0 } };
    return state.trade.bought[res] || 0;
  }

  function tradeRemaining(res) {
    return Math.max(0, D.BUY_INFO[res].daily - tradeBought(res));
  }

  function merchantDealCrop() {
    return D.CROPS[Math.floor((state.day || 1) % D.CROPS.length)];
  }

  function cropSellPrice(crop) {
    return Math.max(1, Math.round(crop.cost * 1.25 * (1 + storeroomSellBonus())));
  }

  function cropBuyPrice(crop) {
    const deal = merchantDealCrop().id === crop.id;
    return Math.max(1, Math.round(crop.cost * 1.8 * (deal ? 0.8 : 1)));
  }

  function sellCrop(id) {
    const crop = D.CROPS.filter(function (c) { return c.id === id; })[0];
    if (!crop) return;
    const have = (state.land.crops && state.land.crops[id]) || 0;
    if (have <= 0) { toast("没有可卖的" + crop.name + "。", "bad", "lock"); return; }
    state.land.crops[id] = have - 1;
    const price = cropSellPrice(crop);
    state.resources.gold += price;
    addLog("向行商卖出 1 份" + crop.name + "，+" + price + " 金币。", "good");
    toast("卖出" + crop.name + "，金币 +" + price + "。", "good", "coin");
    A.sfx("coin");
    renderAll(true);
    saveState();
    refreshTradeModal();
  }

  function buyCrop(id) {
    const crop = D.CROPS.filter(function (c) { return c.id === id; })[0];
    if (!crop) return;
    const price = cropBuyPrice(crop);
    if (state.resources.gold < price) { toast("金币不够，买一份" + crop.name + "需要 " + price + " 金。", "bad", "coin"); return; }
    state.resources.gold -= price;
    if (!state.land.crops) state.land.crops = {};
    state.land.crops[id] = (state.land.crops[id] || 0) + 1;
    addLog("向行商买入 1 份" + crop.name + "，花费 " + price + " 金币。", "info");
    toast("买入" + crop.name + "，金币 -" + price + "。", "good", "coin");
    A.sfx("coin");
    renderAll(true);
    saveState();
    refreshTradeModal();
  }

  function openTradeModal(note, tab) {
    tradeNote = note || "";
    if (tab) ui.tradeTab = tab;
    else if (note) ui.tradeTab = "sell";
    const active = ui.tradeTab || "sell";
    const sellRows = ["wood", "stone", "food"].map(function (res) {
      const info = D.SELL_INFO[res];
      const price = sellPrice(res);
      const have = Math.floor(state.resources[res]);
      const can = have >= info.amount;
      const allBatches = Math.floor(have / info.amount);
      return '<div class="trade-row">' +
        '<div class="trade-icon"><img src="' + I.icon(D.RESOURCES[res].icon) + '" alt=""></div>' +
        '<div class="trade-copy"><div class="trade-name">' + D.RESOURCES[res].name + ' <span>现有 ' + have + '</span></div>' +
        '<div class="trade-rate">' + info.amount + ' ' + D.RESOURCES[res].name + ' → <b>' + price + ' 金币</b>' +
        (hasMerchant() ? ' <span class="merchant-tag">金铃 +' + Math.round((0.5 + storeroomSellBonus()) * 100) + '%</span>' : "") + "</div></div>" +
        '<div class="trade-actions">' +
        '<button class="btn btn-gold btn-small" data-action="sell" data-res="' + res + '"' + (can ? "" : " disabled") + '>卖 ' + info.amount + '</button>' +
        '<button class="btn btn-wood btn-small" data-action="sell-all" data-res="' + res + '"' + (allBatches > 1 ? "" : " disabled") + '>全部 ' + (allBatches > 1 ? "+" + (allBatches * price) + "金" : "") + "</button>" +
        "</div></div>";
    }).join("");
    const buyRows = ["wood", "stone", "food"].map(function (res) {
      const info = D.BUY_INFO[res];
      const remain = tradeRemaining(res);
      const can = remain >= info.amount && (ui.debugMode || state.resources.gold >= info.gold);
      const maxBatches = Math.min(Math.floor(remain / info.amount), ui.debugMode ? 999 : Math.floor(state.resources.gold / info.gold));
      return '<div class="trade-row">' +
        '<div class="trade-icon"><img src="' + I.icon(D.RESOURCES[res].icon) + '" alt=""></div>' +
        '<div class="trade-copy"><div class="trade-name">' + D.RESOURCES[res].name + ' <span>现有 ' + Math.floor(state.resources[res]) + '</span></div>' +
        '<div class="trade-rate">' + info.gold + ' 金币 → <b>' + info.amount + ' ' + D.RESOURCES[res].name + '</b> · 今日还可买 <b>' + remain + '</b></div>' +
        '<div class="trade-daily"><i style="width:' + (tradeBought(res) / info.daily * 100) + '%"></i><span>' + tradeBought(res) + " / " + info.daily + "</span></div></div>" +
        '<div class="trade-actions">' +
        '<button class="btn btn-gold btn-small" data-action="buy-resource" data-res="' + res + '"' + (can ? "" : " disabled") + '>买 ' + info.amount + '</button>' +
        '<button class="btn btn-wood btn-small" data-action="buy-resource-all" data-res="' + res + '"' + (maxBatches > 1 ? "" : " disabled") + '>全部 ' + (maxBatches > 1 ? "+" + maxBatches * info.gold + "金币" : "") + "</button>" +
        "</div></div>";
    }).join("");
    const deal = merchantDealCrop();
    const cropRows = D.CROPS.map(function (crop) {
      const have = (state.land.crops && state.land.crops[crop.id]) || 0;
      const sellP = cropSellPrice(crop);
      const buyP = cropBuyPrice(crop);
      const isDeal = deal.id === crop.id;
      return '<div class="trade-row crop-trade">' +
        '<div class="trade-icon crop"><img src="' + (window.CastleScene && window.CastleScene.cropThumb ? window.CastleScene.cropThumb(crop.id) : "") + '" alt=""></div>' +
        '<div class="trade-copy"><div class="trade-name">' + crop.name + ' <span>库存 ' + have + '</span>' + (isDeal ? '<span class="merchant-tag">今日特价</span>' : "") + '</div>' +
        '<div class="trade-rate">卖 1 份 <b>' + sellP + ' 金</b> · 买 1 份 <b>' + buyP + ' 金</b></div></div>' +
        '<div class="trade-actions">' +
        '<button class="btn btn-wood btn-small" data-action="sell-crop" data-crop="' + crop.id + '"' + (have > 0 ? "" : " disabled") + '>卖 1</button>' +
        '<button class="btn btn-gold btn-small" data-action="buy-crop" data-crop="' + crop.id + '"' + (state.resources.gold >= buyP ? "" : " disabled") + '>买 1</button>' +
        "</div></div>";
    }).join("");
    const content = active === "crops"
      ? '<p class="modal-copy">作物既能下厨，也能直接卖给行商。金铃的今日特价作物买起来更便宜。</p><div class="trade-list">' + cropRows + "</div>"
      : active === "sell"
      ? '<p class="modal-copy">' + (tradeNote || "把多余的木材、石料和食物换成金币。金铃在账房时，出售价格会更高。") + '</p><div class="trade-list">' + sellRows + "</div>"
      : '<p class="modal-copy">用金币补缺口。每种物资每天能买的量有限，黎明时刷新。价格比卖出高，别指望靠倒卖发财。</p><div class="trade-list">' + buyRows + "</div>";
    openModal(
      modalHead("coin", "门口的行商", (state.castleName || "风息堡") + "的行商", "卖出手里的余粮，或者买进今天缺的材料。") +
      '<div class="modal-body" id="tradeModal">' +
      '<div class="trade-tabs">' +
      '<button class="trade-tab' + (active === "sell" ? " active" : "") + '" data-action="trade-tab" data-tab="sell">卖出 · 换金币</button>' +
      '<button class="trade-tab' + (active === "buy" ? " active" : "") + '" data-action="trade-tab" data-tab="buy">买入 · 每日限购</button>' +
      '<button class="trade-tab' + (active === "crops" ? " active" : "") + '" data-action="trade-tab" data-tab="crops">作物 · 今日特价</button>' +
      "</div>" + content +
      '<div class="modal-actions"><span class="modal-note">当前金币：<b>' + (ui.debugMode ? "无限" : Math.floor(state.resources.gold)) + "</b> · 第 " + state.day + " 天</span>" +
      '<button class="btn btn-primary" data-action="close-modal">继续经营</button></div></div>',
      { className: "modal-trade" }
    );
  }

  function refreshTradeModal() {
    const modal = $("#tradeModal");
    if (!modal) return;
    const sc = $(".modal").scrollTop;
    const note = tradeNote;
    openTradeModal(note);
    const m = $(".modal");
    if (m) m.scrollTop = sc;
  }

  function buyResource(res, all) {
    if (!started) return;
    const info = D.BUY_INFO[res];
    if (!info) return;
    if (state.trade.day !== state.day) state.trade = { day: state.day, bought: { wood: 0, stone: 0, food: 0 } };
    const remain = tradeRemaining(res);
    const maxBatches = Math.min(Math.floor(remain / info.amount), ui.debugMode ? 999 : Math.floor(state.resources.gold / info.gold));
    if (remain < info.amount) { toast("今天的" + D.RESOURCES[res].name + "已经买完了，黎明会补货。", "bad", "coin"); return; }
    if (!ui.debugMode && state.resources.gold < info.gold) { toast("金币不够。先卖点东西吧。", "bad", "coin"); return; }
    const batches = all ? Math.max(1, maxBatches) : 1;
    const bought = batches * info.amount;
    const cost = batches * info.gold;
    if (!ui.debugMode) state.resources.gold -= cost;
    state.resources[res] = (state.resources[res] || 0) + bought;
    state.trade.bought[res] = (state.trade.bought[res] || 0) + bought;
    addLog("向行商买入 " + bought + " " + D.RESOURCES[res].name + "，花费 " + cost + " 金币。", "info");
    toast("买入 " + bought + " " + D.RESOURCES[res].name + "，金币 -" + cost + "。今日剩余 " + tradeRemaining(res) + "。", "good", D.RESOURCES[res].icon);
    A.sfx("coin");
    renderAll(true);
    saveState();
    if ($("#tradeModal")) refreshTradeModal();
  }


  function openHelpModal() {
    openModal(
      modalHead("book", "经营手册", (state.castleName || "风息堡") + "经营手册", "从一条金色按钮开始，慢慢把城堡变成一座城。") +
      '<div class="modal-body"><div class="help-list">' +
      '<div class="help-item"><img src="' + I.icon("people") + '" alt=""><div><strong>① 雇人 → 解锁建筑</strong><p>先在居民页雇佣工匠。每个人都会解锁一座对应建筑，雇佣后建筑会自动出现在建设页。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("hammer") + '" alt=""><div><strong>② 建造 → 自动生产</strong><p>花材料建造。建成后对应居民会自动工作，不需要手动安排岗位，资源会持续积累。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("coin") + '" alt=""><div><strong>③ 木材/石料 → 金币</strong><p>点击右上角的行商按钮，把木材或石料卖给行商。金币用来雇佣新居民、修复城堡房间和购买食物。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("food") + '" alt=""><div><strong>④ 吃饭 → 效率</strong><p>每天黎明每位居民吃 1 份食物。吃饱时全员效率 +10%，饿肚子时效率 -30%。厨房会减少 1 份口粮需求。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("crest") + '" alt=""><div><strong>⑤ 两座建筑 → 城堡内部</strong><p>庭院建成两座建筑后，点击场景上方的「城堡内」，修复厨房、书房、兵营、账房和礼拜堂。每修好一个房间就会有一位新居民加入。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("food") + '" alt=""><div><strong>⑥ 厨房菜单 → 居民收入</strong><p>厨房修好后，点击顶栏金色「菜单」按钮购买菜肴。菜谱会随居民数量逐步解锁；每道菜提高居民金币收入，同时每天额外消耗 1–3 份食物。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("coin") + '" alt=""><div><strong>⑦ 庭院商铺 → 额外收入</strong><p>面包房、铁匠铺、杂货铺之外，还会解锁鱼摊（城堡阶段 5）和花摊（扩建第 2 层）。商铺持续产金币、提高居民收入，也各自增加 1 份/天食物消耗。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("sparkle") + '" alt=""><div><strong>⑧ 扩建层 → 房间、职业与配比</strong><p>修复所有房间后开放扩建层。每层 10 个不同尺寸的位置，房间可重复、位置自选。居民需要民居，士兵需要厕所+武器库+士兵营房，大臣需要会议室+书房+大臣办公室，传教士需要小礼拜堂+静修室。点击已建房间可以升级或拆除，升级会多出地毯、家具、床位和吊灯；地板/装修使用场景上方的「装修」按钮，与房间升级分开。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("bunting") + '" alt=""><div><strong>⑨ 全部修复 → 丰收庆典</strong><p>庭院 3 个区域 + 城堡内 5 个区域全部完成，就能举办庆典。庆典时所有居民会聚到城堡门外。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("cart") + '" alt=""><div><strong>⑩ 行商买入页</strong><p>行商现在有「卖出 / 买入」两页。木材、石料、食物都能买，但每种物资每天有购买上限，黎明刷新。卖出价格受金铃和账房等级影响。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("arrow") + '" alt=""><div><strong>⑪ 扩建与升级</strong><p>伐木场、农田、采石场可以扩建提高产速；城堡房间也可以升级，增强效果与满意度。顶栏进度会显示城堡等级与威望，外观会随等级变得更华丽。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("people") + '" alt=""><div><strong>⑫ 防御、满意度与离开</strong><p>士兵不足时隔壁村会偷物资；没有传教士时居民产能 -20%。食物、菜单、空间、基础设施和房间等级都会影响满意度，低于 30 时客人会离开。主线居民不会离开。每层建议至少 1 间厕所和 1 间餐厅。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("farm") + '" alt=""><div><strong>⑬ 领地农田</strong><p>顶部切换到「领地」，一页有 12 块田，用金币/木材逐块开垦。8 种作物按居民数解锁；作物成熟后收获并记录，用于解锁番茄意面、玉米面包、葡萄派、薰衣草茶。菜品会给不同职业加成；农夫/厨师是新增居民。领地底部还能建 2 个商铺；点击田地可开垦或升级田地。庭院城门可点击进入大厅。</p></div></div>' +
      '<div class="help-item"><img src="' + I.icon("hammer") + '" alt=""><div><strong>⑭ 调试模式</strong><p>按 `~` / `Ctrl+Shift+D` 打开。调试模式下建造立即完成，还可以一键加资源、解锁区域、满级和跳过一天。仅用于开发测试。</p></div></div>' +
      "</div>" +
      '<div class="modal-actions"><span class="modal-note">空格暂停 · 1/2/3 调速 · M 静音</span>' +
      '<button class="btn btn-primary" data-action="close-modal">开始经营</button></div></div>'
    );
  }

  function showResidentIntro(w) {
    if (!w) return;
    openModal(
      '<div class="resident-intro"><div class="resident-portrait"><img src="' + I.portraitFor(w) + '" alt=""></div>' +
      '<div class="resident-copy"><div class="modal-kicker">新居民加入</div><h3 class="modal-title">' + w.name + " · " + w.roleName + "</h3>" +
      '<p class="resident-quirk">“' + w.quirk + '”</p>' +
      '<div class="resident-perk"><img src="' + I.icon("sparkle") + '" alt=""><span><b>' + w.traitName + "</b> · " + w.traitDesc + "</span></div>" +
      '<p class="modal-copy" style="margin-top:10px">从今天起，' + w.name + " 每天会消耗 1 份食物，但也会让所有人都干得更快。</p>" +
      '<div class="modal-actions"><button class="btn btn-gold" data-action="close-modal">欢迎加入' + escapeHTML(cname()) + '</button></div></div></div>',
      { className: "modal-resident" }
    );
    A.sfx("hire");
  }

  function showEndingModal() {
    const stats = state.stats;
    const minutes = Math.max(1, Math.round(stats.playSeconds / 60));
    closeModal(true);
    openModal(
      '<div class="ending-head"><img src="' + I.icon("crest") + '" alt="">' +
      '<div class="ending-kicker">' + escapeHTML(cname()) + ' · 第 ' + state.day + " 天</div>" +
      '<h3 class="ending-title">灯火长明</h3>' +
      '<div class="ending-sub">A CASTLE ALIVE AGAIN</div></div>' +
      '<div class="ending-copy">你推开窗。大厅里有人唱歌，厨房里的汤还冒着热气，<br>' +
      '每个房间、每个人，把整座城堡都照亮了。<br><br>' +
      '二十年前的大火烧掉了屋顶，却没能烧掉人们回来的理由。<br>' +
      '今晚，' + escapeHTML(cname()) + '重新成为了家。</div>' +
      '<div class="ending-stats">' +
      '<div class="ending-stat"><span>经营天数</span><b>' + state.day + "</b></div>" +
      '<div class="ending-stat"><span>修复区域</span><b>' + D.countBuilt(state) + " / " + D.COMPLETION_TOTAL + "</b></div>" +
      '<div class="ending-stat"><span>城堡居民</span><b>' + countResidents() + "</b></div>" +
      '<div class="ending-stat"><span>累计卖货</span><b>' + (stats.soldWood + stats.soldStone + stats.soldFood) + "</b></div>" +
      "</div>" +
      '<div class="modal-actions" style="justify-content:center"><span class="modal-note">经营了约 ' + minutes + " 分钟</span>" +
      '<button class="btn btn-ghost" data-action="ending-title">回到标题</button>' +
      '<button class="btn btn-gold" data-action="ending-continue">继续经营城堡</button></div>',
      { className: "modal-ending", dismissible: false }
    );
  }

  /* =========================================================
     账房 UI
     ========================================================= */
  function renderAll(force) {
    if (!state) return;
    updateTopbar();
    const objTitle = $("#topObjTitle");
    if (objTitle) objTitle.textContent = ((state && state.castleName) || "风息堡") + "的日常";
    const tw = $(".time-widget");
    if (tw) tw.title = cname() + "的日与夜";
    const sceneCv = $("#scene");
    if (sceneCv) sceneCv.setAttribute("aria-label", cname() + "场景");
    updateMenuButton();
    updateShopButton();
    updateBuildShopButton();
    updateSceneChrome();
    ui.guideSig = "";
    renderGuideBar();
    updateTabs();
    renderLedger(true);
    renderSceneHotspots();
    renderFloorSwitch();
    updateLedgerScrim();
    const pl = $("#placementLayer");
    if (pl) {
      if (ui.decorMode || ui.placement) pl.hidden = false;
      else if (!ui.placement) pl.hidden = true;
    }
    document.body.classList.toggle("placement-on", !!(ui.decorMode || ui.placement));
    updateDailyStatus();
    updateHint();
    updateSaveStatus();
  }

  function updateTabs() {
    $$(".tab-btn").forEach(function (b) { b.classList.toggle("active", b.dataset.tab === ui.tab); });
  }

  function renderLedger(force) {
    if (!state) return;
    const body = $("#ledgerBody");
    if (!body) return;
    if (!force && document.activeElement && body.contains(document.activeElement)) return;
    if (!force && ui.modalOpen) return;
    const scroll = body.scrollTop;
    let html = "";
    if (ui.tab === "build") html = renderBuildTab();
    else if (ui.tab === "people") html = renderPeopleTab();
    else html = renderJournalTab();
    body.innerHTML = html;
    body.scrollTop = scroll;
    setLedgerHint();
    if (ui.highlightWorker) {
      const el = body.querySelector('[data-worker-card="' + ui.highlightWorker + '"]');
      if (el && force) { try { el.scrollIntoView({ block: "nearest" }); } catch (e) { /* ignore */ } }
      ui.highlightWorker = null;
    }
  }

  function setLedgerHint() {
    const hints = {
      build: state.view === "indoor" ? "修复房间会引入新居民，并提高生产效率" : "庭院建成两座建筑后，就能进入城堡内部",
      people: "居民会自动工作，不需要手动安排岗位",
      journal: "所有目标、记录和存档都在这里"
    };
    const el = $("#ledgerHint");
    if (el) el.textContent = hints[ui.tab] || "";
  }

  function sectionHead(left, right) {
    return '<div class="tab-section-head"><b>' + left + '</b><span class="count">' + right + "</span></div>";
  }

  function currentGuideTarget() {
    const step = currentGuide();
    if (!step || !step.action) return null;
    const a = step.action;
    if (a.type === "hire") return "worker:" + a.id;
    if (a.type === "build") return "area:" + a.id;
    return null;
  }

  function renderBuildTab() {
    const scene = state.view;
    if (scene === "expansion") return renderExpansionBuildTab();
    if (scene === "land") return renderLandBuildTab();
    const list = D.BUILDINGS.filter(function (b) { return b.scene === scene; });
    const built = list.filter(function (b) { return state.buildings[b.id].status === "built"; }).length;
    const target = currentGuideTarget();
    let html = sectionHead(scene === "indoor" ? "城堡内部" : "庭院建设", built + " / " + list.length + " 已完成");
    if (scene === "indoor" && !state.interiorUnlocked) {
      html += '<div class="empty-state"><img src="' + I.icon("lock") + '" alt="">城堡内部还没有开放。<br>先在庭院建成两座建筑。</div>';
      return html;
    }
    list.forEach(function (b) {
      const bs = state.buildings[b.id];
      const w = b.worker ? WORKER_MAP[b.worker] : null;
      const isTarget = target === "area:" + b.id;
      const status = bs.status;
      let cls = "card area-card";
      if (status === "locked") cls += " is-locked";
      if (status === "building") cls += " is-building";
      if (status === "built") cls += " is-built";
      if (isTarget) cls += " is-target";
      let tags = b.tags.map(function (t, i) { return '<span class="chip ' + (i === 0 ? "green" : "gold") + '">' + t + "</span>"; }).join("");
      let body = "";
      let action = "";
      if (status === "built") {
        const lv = buildingLevel(b.id);
        body = '<div class="area-status"><b>自动运作中</b> · ' + (w ? w.name : "无人值守") + ' · <span class="building-level">Lv.' + lv + "</span></div>";
        body += '<div class="area-output">' + outputRateText(b) + "</div>";
        action = (b.id === "kitchen" ? '<button class="btn btn-gold btn-small" data-action="menu"><img src="' + I.icon("food") + '" alt="">菜单</button>' : "") +
          (lv < D.MAX_BUILDING_LEVEL ? '<button class="btn btn-wood btn-small" data-action="upgrade-open" data-id="' + b.id + '"><img src="' + I.icon("arrow") + '" alt="">升级</button>' : '<span class="building-level max">Lv.MAX</span>') +
          '<button class="btn btn-ghost btn-small" data-action="show-area" data-id="' + b.id + '">详情</button>';
      } else if (status === "building") {
        body = '<div class="progress-bar"><i style="width:' + Math.floor(bs.progress * 100) + '%"></i></div>' +
          '<div class="progress-label"><span>施工进度</span><span>' + Math.floor(bs.progress * 100) + "%</span></div>";
        action = '<button class="btn btn-ghost btn-small" disabled>施工中</button>';
      } else if (status === "available") {
        body = '<div class="cost-row">' + costHTML(b.cost, true) + "</div>" +
          '<div class="area-hint">' + (b.effect || "建成后自动生产") + " · " + b.time + " 秒</div>";
        action = '<button class="btn btn-gold" data-action="build" data-id="' + b.id + '">' +
          '<img src="' + I.icon("hammer") + '" alt="">建造</button>';
      } else {
        const reason = b.scene === "outdoor" && w
          ? '<div class="lock-line"><img src="' + I.icon("lock") + '" alt="">先雇佣 ' + w.name + "（" + w.hireCost + " 金币）</div>"
          : '<div class="lock-line"><img src="' + I.icon("lock") + '" alt="">' + (b.id === "chapel" ? "修复四个房间后开放" : "进入城堡后开放") + "</div>";
        body = reason;
        action = b.scene === "outdoor" && w
          ? '<button class="btn btn-wood btn-small" data-action="tab" data-tab="people">去居民页</button>'
          : '<button class="btn btn-ghost btn-small" disabled>未开放</button>';
      }
      html += '<article class="' + cls + '" data-area-card="' + b.id + '">' +
        '<div class="card-icon"><img src="' + I.buildingIcon(b.icon) + '" alt=""></div>' +
        '<div class="card-main"><div class="card-title-row"><h3 class="card-title">' + b.name + "</h3>" + tags + "</div>" +
        '<div class="card-desc">' + b.desc + "</div>" +
        '<div class="area-room">' + b.room + "</div>" + body +
        '<div class="card-actions"><span class="card-status">' + (w ? (state.workers[w.id].hired ? "居民：" + w.name : "将入住：" + w.name) : "终章区域") + "</span>" + action + "</div>" +
        "</div></article>";
    });
    if (scene === "outdoor") html += renderShopsSection();
    if (scene === "indoor" && state.expansionUnlocked) {
      html += '<div class="expansion-entry"><div><b>城堡扩建层已开放</b><span>建造可重复的房间，增加床位和居民收入。</span></div>' +
        '<button class="btn btn-wood btn-small" data-action="open-expansion">去看看</button></div>';
    }
    return html;
  }

  function interiorSkinState() {
    if (!state.interiorSkin) state.interiorSkin = { owned: ["stone"], selected: "stone" };
    const st = state.interiorSkin;
    if (!Array.isArray(st.owned)) st.owned = ["stone"];
    if (st.owned.indexOf("stone") < 0) st.owned.push("stone");
    if (!st.selected || st.owned.indexOf(st.selected) < 0) st.selected = "stone";
    return st;
  }

  function currentInteriorSkin() {
    return interiorSkinState();
  }

  function applyInteriorSkin(id) {
    const skin = floorSkinById(id);
    const st = currentInteriorSkin();
    if (st.owned.indexOf(skin.id) < 0) return;
    st.selected = skin.id;
    toast("城堡内部地板换成「" + skin.name + "」。", "good", "sparkle");
    A.sfx("page");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function buyInteriorSkin(id) {
    const skin = floorSkinById(id);
    const st = currentInteriorSkin();
    if (st.owned.indexOf(skin.id) >= 0) { applyInteriorSkin(id); return; }
    if (!canAfford({ gold: skin.cost })) { toast("金币不够，装修需要 " + skin.cost + " 金币。", "bad", "coin"); return; }
    payCost({ gold: skin.cost });
    st.owned.push(skin.id);
    st.selected = skin.id;
    addLog("城堡内部购买了装修「" + skin.name + "」。", "good");
    toast("城堡内部已装修为「" + skin.name + "」。", "gold", "sparkle");
    A.sfx("complete");
    renderAll(true);
    saveState();
    openInteriorSkinModal();
  }

  function buyDecorSet(id) {
    const set = D.DECOR_SETS.filter(function (x) { return x.id === id; })[0];
    if (!set) return;
    if (state.interiorDecor === id) { toast("这套装修已经在用了。", "neutral", "sparkle"); return; }
    if (!canAfford(set.cost)) { toast("金币不够，还差：" + missingCostsText(set.cost), "bad", "coin"); return; }
    payCost(set.cost);
    state.interiorDecor = id;
    const st = interiorSkinState();
    if (st.owned.indexOf(set.skin) < 0) st.owned.push(set.skin);
    st.selected = set.skin;
    addLog("城堡大厅换上了「" + set.name + "」装修套装。", "good");
    toast("「" + set.name + "」已布置到城堡大厅。", "gold", "sparkle");
    A.sfx("complete");
    closeModal(true);
    renderAll(true);
    saveState();
    openBuildShopModal("floors");
  }

  function openInteriorSkinModal() {
    const st = interiorSkinState();
    const cards = D.FLOOR_SKINS.map(function (f) {
      const owned = st.owned.indexOf(f.id) >= 0;
      const active = st.selected === f.id;
      const can = owned || canAfford({ gold: f.cost });
      return '<div class="floor-card' + (active ? " active" : "") + '">' +
        '<div class="floor-swatch" style="background:' + f.base + ';border-color:' + f.b + '">' +
        '<span style="background:' + f.a + '"></span><span style="background:' + f.b + '"></span></div>' +
        '<div class="floor-copy"><b>' + f.name + '</b><em>' + (f.cost ? f.cost + " 金" : "默认") + '</em></div>' +
        (active
          ? '<button class="btn btn-ghost btn-small" disabled>使用中</button>'
          : '<button class="btn ' + (owned ? "btn-gold" : "btn-wood") + ' btn-small" data-action="pick-hall-floor" data-id="' + f.id + '"' + (can ? "" : " disabled") + '>' + (owned ? "使用" : "购买") + '</button>') +
        '</div>';
    }).join("");
    openModal(
      modalHead("sparkle", "城堡大厅 · 装修", "地板样式", "只替换大厅地板，不影响家具与人物；共 " + D.FLOOR_SKINS.length + " 种。") +
      '<div class="modal-body"><div class="floor-grid">' + cards + "</div>" +
      '<div class="modal-actions"><span class="modal-note">当前金币：' + Math.floor(state.resources.gold) + '</span>' +
      '<button class="btn btn-primary" data-action="close-modal">关闭</button></div></div>',
      { className: "modal-floors" }
    );
  }

  function buyFloorSkin(id) {
    const f = D.FLOOR_SKINS.filter(function (x) { return x.id === id; })[0];
    if (!f) return;
    const st = interiorSkinState();
    const owned = st.owned.indexOf(id) >= 0;
    if (!owned) {
      if (f.cost > 0) {
        if (!canAfford({ gold: f.cost })) { toast("金币不够，还差 " + (f.cost - Math.floor(state.resources.gold)) + " 金。", "bad", "coin"); return; }
        payCost({ gold: f.cost });
      }
      st.owned.push(id);
    }
    st.selected = id;
    addLog("大厅地板换成了「" + f.name + "」。", "good");
    toast("地板已换成「" + f.name + "」。", "gold", "sparkle");
    A.sfx("complete");
    closeModal(true);
    renderAll(true);
    saveState();
    openBuildShopModal("floors");
  }


  function floorSkinState(index) {
    if (!state.floorSkins) state.floorSkins = {};
    if (!state.floorSkins[index]) state.floorSkins[index] = { owned: ["stone"], selected: "stone" };
    const st = state.floorSkins[index];
    if (!Array.isArray(st.owned)) st.owned = ["stone"];
    if (st.owned.indexOf("stone") < 0) st.owned.push("stone");
    if (!st.selected || st.owned.indexOf(st.selected) < 0) st.selected = "stone";
    return st;
  }

  function floorSkinById(id) {
    return D.FLOOR_SKINS.filter(function (sk) { return sk.id === id; })[0] || D.FLOOR_SKINS[0];
  }

  function currentFloorSkin() {
    return floorSkinState(state.currentFloor || 0);
  }

  function applyFloorSkin(id) {
    const skin = floorSkinById(id);
    const st = currentFloorSkin();
    if (st.owned.indexOf(skin.id) < 0) return;
    st.selected = skin.id;
    toast("第 " + (state.currentFloor + 1) + " 层地板换成「" + skin.name + "」。", "good", "sparkle");
    A.sfx("page");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function buyExpansionFloorSkin(id) {
    const skin = floorSkinById(id);
    const st = currentFloorSkin();
    if (st.owned.indexOf(skin.id) >= 0) { applyFloorSkin(id); return; }
    if (!canAfford({ gold: skin.cost })) {
      toast("金币不够，购买「" + skin.name + "」需要 " + skin.cost + " 金币。", "bad", "coin");
      return;
    }
    payCost({ gold: skin.cost });
    st.owned.push(skin.id);
    st.selected = skin.id;
    addLog("第 " + (state.currentFloor + 1) + " 层购买了地板皮肤「" + skin.name + "」。", "good");
    toast("「" + skin.name + "」已应用到第 " + (state.currentFloor + 1) + " 层。", "gold", "sparkle");
    A.sfx("complete");
    renderAll(true);
    saveState();
    openFloorSkinModal();
  }

  function openFloorSkinModal() {
    const floor = state.currentFloor || 0;
    const st = currentFloorSkin();
    const rows = D.FLOOR_SKINS.map(function (skin) {
      const owned = st.owned.indexOf(skin.id) >= 0;
      const selected = st.selected === skin.id;
      const can = skin.cost === 0 || canAfford({ gold: skin.cost });
      return '<div class="floor-skin-row' + (selected ? " selected" : "") + '">' +
        '<div class="floor-skin-swatch" style="background:' + skin.base + '"><i style="background:' + skin.a + '"></i><i style="background:' + skin.b + '"></i></div>' +
        '<div class="floor-skin-copy"><b>' + skin.name + '</b><span>' + skin.desc + "</span>" +
        '<em>' + (owned ? "本层已拥有" : "仅限本层 · " + skin.cost + " 金币") + "</em></div>" +
        '<div class="floor-skin-action">' + (selected
          ? '<span class="menu-check">本层使用中</span>'
          : owned
            ? '<button class="btn btn-wood btn-small" data-action="apply-floor-skin" data-id="' + skin.id + '">使用</button>'
            : '<button class="btn btn-gold btn-small" data-action="buy-floor-skin" data-id="' + skin.id + '"' + (can ? "" : " disabled") + '>购买</button>') +
        "</div></div>";
    }).join("");
    openModal(
      modalHead("sparkle", "扩建层 · 地板皮肤", "第 " + (floor + 1) + " 层地板", "一次购买只解锁当前楼层；另一层需要单独购买。") +
      '<div class="modal-body"><div class="floor-skin-list">' + rows + "</div>" +
      '<div class="modal-actions"><span class="modal-note">当前金币：<b>' + (ui.debugMode ? "无限" : Math.floor(state.resources.gold)) + "</b></span>" +
      '<button class="btn btn-primary" data-action="close-modal">完成</button></div></div>',
      { className: "modal-floor-skin" }
    );
  }

  function expansionRoomBrief(type, room) {
    if (!type) return "";
    const parts = [];
    if (type.capacity) parts.push("床位 " + roomCapacity(type, room));
    if (type.defense) parts.push("防御 +" + (type.defense + (roomLevel(room) - 1) * 3));
    if (type.residentBonus) parts.push("收入 +" + Math.round(type.residentBonus * roomScale(room) * 100) + "%");
    if (type.productionBonus) parts.push("生产 +" + Math.round(type.productionBonus * roomScale(room) * 100) + "%");
    if (type.foodBonus) parts.push("食物 +" + Math.round(type.foodBonus * roomScale(room) * 100) + "%");
    if (type.satisfaction) parts.push("满意 +" + (type.satisfaction + (roomLevel(room) - 1) * 2));
    return parts.join(" · ") || "基础房";
  }

  function cropById(id) {
    return D.CROPS.filter(function (c) { return c.id === id; })[0] || D.CROPS[0];
  }

  function landShopById(id) {
    return D.LAND_SHOPS.filter(function (sh) { return sh.id === id; })[0] || null;
  }

  function landShopBuiltCount() {
    return (state.land.shops || []).filter(Boolean).length;
  }

  function buildLandShop(index) {
    if (!state.land || !state.land.plots) return;
    if (state.land.shops[index]) return;
    const shop = D.LAND_SHOPS[index];
    if (!shop) return;
    if (!canAfford(shop.cost)) { toast("建造" + shop.name + "还差：" + missingCostsText(shop.cost), "bad", "hammer"); return; }
    payCost(shop.cost);
    if (!state.land.shops) state.land.shops = [null, null];
    state.land.shops[index] = shop.id;
    addLog("领地里建起了「" + shop.name + "」。", "good");
    toast(shop.name + "开张，领地商铺开始营业。", "gold", "coin");
    A.sfx("build");
    renderAll(true);
    saveState();
  }

  function landPlotLevel(plot) {
    return Math.max(1, Math.min(3, Number(plot && plot.level) || 1));
  }

  function landUpgradeCost(plot) {
    const lv = landPlotLevel(plot);
    return lv >= 3 ? null : { gold: 60 + lv * 40, wood: 20 + lv * 10 };
  }

  function upgradeLandPlot(index) {
    const plot = state.land.plots[index];
    if (!plot || !plot.unlocked) return;
    const lv = landPlotLevel(plot);
    if (lv >= 3) { toast("这块田已经升到最高等级。", "bad", "star"); return; }
    const cost = landUpgradeCost(plot);
    if (!canAfford(cost)) { toast("升级田地还差：" + missingCostsText(cost), "bad", "hammer"); return; }
    payCost(cost);
    plot.level = lv + 1;
    addLog("第 " + (index + 1) + " 块田升级到 Lv." + plot.level + "。", "good");
    toast("第 " + (index + 1) + " 块田升级到 Lv." + plot.level + "，收成提高。", "gold", "farm");
    A.sfx("build");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function landYieldMultiplier(plot) {
    return 1 + (landPlotLevel(plot) - 1) * 0.18;
  }

  function landUnlockedCount() {
    return state.land.plots.filter(function (p) { return p.unlocked; }).length;
  }

  function nextLandPlot() {
    for (let i = 0; i < state.land.plots.length; i++) if (!state.land.plots[i].unlocked) return i;
    return -1;
  }

  function landExpandCost(index) {
    const n = Math.max(0, index);
    return { gold: 80 + n * 50, wood: 20 + n * 10 };
  }

  function landPlotState(plot) {
    if (!plot.unlocked) return "未开垦";
    if (!plot.crop) return "空地 · 可播种";
    const crop = cropById(plot.crop);
    return plot.ready ? crop.name + " · 可收获" : crop.name + " · " + plot.growth + "/" + crop.days + " 天";
  }

  function expandLandPlot(index) {
    const plot = state.land.plots[index];
    if (!plot || plot.unlocked) return;
    const first = nextLandPlot();
    if (first !== index) {
      toast("按顺序扩建：先开垦第 " + (first + 1) + " 块田。", "bad", "lock");
      return;
    }
    const cost = landExpandCost(index);
    if (!canAfford(cost)) { toast("资源不够，扩建这块田需要 " + costTextOnly(cost) + "。", "bad", "hammer"); return; }
    payCost(cost);
    plot.unlocked = true;
    addLog("领地开垦了第 " + (index + 1) + " 块田。", "good");
    toast("第 " + (index + 1) + " 块田已开垦。", "gold", "farm");
    A.sfx("build");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function sowLandCrop(index, cropId) {
    const plot = state.land.plots[index];
    if (!plot || !plot.unlocked || plot.crop) return;
    const crop = cropById(cropId);
    if (countResidents() < (crop.minResidents || 0)) { toast("「" + crop.name + "」需要 " + crop.minResidents + " 位居民后解锁。", "bad", "lock"); return; }
    if (!canAfford({ gold: crop.cost })) { toast("金币不够，播种需要 " + crop.cost + " 金币。", "bad", "coin"); return; }
    payCost({ gold: crop.cost });
    plot.crop = crop.id;
    plot.growth = 0;
    plot.ready = false;
    plot.plantedDay = state.day;
    addLog("第 " + (index + 1) + " 块田播下" + crop.name + "。", "good");
    teach("sow", "第一次播种", "食物的链条：① 作物成熟后点田地收获 → 直接得到食物和金币，还会给厨房存 6 份「新鲜食材」；② 每天黎明厨房做出「4 + 新鲜食材（最多 20）」份食物；③ 居民每人每天吃 1 份。顶栏「食物 +N/天」就是净收支，为负就多种田。");
    toast("播下" + crop.name + "，约 " + crop.days + " 天成熟。", "good", "farm");
    A.sfx("build");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function growLandCrops() {
    if (!state.land) return;
    state.land.plots.forEach(function (plot, i) {
      if (!plot.unlocked || !plot.crop || plot.ready) return;
      const crop = cropById(plot.crop);
      plot.growth = Math.min(crop.days, plot.growth + 1);
      if (plot.growth >= crop.days) {
        plot.ready = true;
        addLog("第 " + (i + 1) + " 块田的" + crop.name + "成熟了。", "good");
      }
    });
  }

  function harvestLandPlot(index) {
    const plot = state.land.plots[index];
    if (!plot || !plot.ready || !plot.crop) return;
    const crop = cropById(plot.crop);
    if (!state.land.cropsSeen) state.land.cropsSeen = {};
    state.land.cropsSeen[crop.id] = true;
    const yieldMult = (1 + classCount("farmer") * 0.08 + menuAffinity("farmer")) * landYieldMultiplier(plot);
    Object.keys(crop.harvest).forEach(function (k) {
      state.resources[k] = (state.resources[k] || 0) + Math.round(crop.harvest[k] * yieldMult);
    });
    const cropAmount = Math.max(1, Math.round(2 * yieldMult));
    if (!state.land.crops) state.land.crops = {};
    state.land.crops[crop.id] = (state.land.crops[crop.id] || 0) + cropAmount;
    state.land.harvested[crop.id] = (state.land.harvested[crop.id] || 0) + cropAmount;
    state.kitchenFresh = (state.kitchenFresh || 0) + 6;
    const gains = "「" + crop.name + "」×" + cropAmount + " · " + Object.keys(crop.harvest).map(function (k) { return D.RESOURCES[k].name + " +" + Math.round(crop.harvest[k] * yieldMult); }).join(" · ");
    addLog("收获第 " + (index + 1) + " 块田的" + crop.name + "：" + gains + "。", "good");
    toast("收获" + crop.name + "：" + gains + " · 新鲜食材 +6，明早厨房多出食物", "gold", "food");
    plot.crop = null;
    plot.growth = 0;
    plot.ready = false;
    plot.plantedDay = null;
    A.sfx("complete");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function openLandPlotModal(index) {
    const plot = state.land.plots[index];
    if (!plot) return;
    if (!plot.unlocked) {
      const cost = landExpandCost(index);
      openModal(
        modalHead("farm", "领地 · 第 " + (index + 1) + " 块田", "开垦新田", "开垦后可以播种；田地按顺序扩建。") +
        '<div class="modal-body"><div class="land-modal-cost">开垦费用：' + costTextOnly(cost) + "</div>" +
        '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">取消</button>' +
        '<button class="btn btn-gold" data-action="expand-land" data-plot="' + index + '"' + (canAfford(cost) ? "" : " disabled") + ">开垦</button></div></div>"
      );
      return;
    }
    if (!plot.crop) {
      const rows = D.CROPS.map(function (crop) {
        const unlocked = countResidents() >= (crop.minResidents || 0);
        const can = unlocked && canAfford({ gold: crop.cost });
        const gains = Object.keys(crop.harvest).map(function (k) { return D.RESOURCES[k].name + " +" + crop.harvest[k]; }).join(" · ");
        return '<button class="crop-row' + (unlocked ? "" : " crop-locked") + '" data-action="sow-land" data-plot="' + index + '" data-crop="' + crop.id + '"' + (can ? "" : " disabled") + ">" +
          '<span class="crop-icon"><img src="' + (window.CastleScene && window.CastleScene.cropThumb ? window.CastleScene.cropThumb(crop.id) : "") + '" alt=""></span><span class="crop-copy"><b>' + crop.name + '</b><em>' + (unlocked ? crop.days + " 天 · " + crop.cost + " 金" : "需要 " + crop.minResidents + " 居民") + '</em></span>' +
          '<span class="crop-gain">' + (unlocked ? gains : "未解锁") + "</span></button>";
      }).join("");
      const upCost = landUpgradeCost(plot);
      openModal(
        modalHead("farm", "领地 · 第 " + (index + 1) + " 块田", "播种", "选择一种作物；同一天只能种一次。") +
        '<div class="modal-body"><div class="land-plot-level">田地 Lv.' + landPlotLevel(plot) + " · 收成 +" + Math.round((landYieldMultiplier(plot) - 1) * 100) + "%</div>" +
        '<div class="crop-list">' + rows + "</div>" +
        '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">取消</button>' +
        (upCost ? '<button class="btn btn-wood" data-action="upgrade-land" data-plot="' + index + '"' + (canAfford(upCost) ? "" : " disabled") + ">升级田地 · " + costTextOnly(upCost) + "</button>" : '<span class="modal-note">田地已满级</span>') +
        "</div></div>"
      );
      return;
    }
    const crop = cropById(plot.crop);
    const gains = Object.keys(crop.harvest).map(function (k) { return D.RESOURCES[k].name + " +" + crop.harvest[k]; }).join(" · ");
    const upCost = landUpgradeCost(plot);
    openModal(
      modalHead("farm", "领地 · 第 " + (index + 1) + " 块田", crop.name, plot.ready ? "已经成熟，可以收获" : "第 " + (crop.days - plot.growth) + " 天后成熟") +
      '<div class="modal-body"><div class="land-plot-level">田地 Lv.' + landPlotLevel(plot) + " · 收成 +" + Math.round((landYieldMultiplier(plot) - 1) * 100) + "%</div>" +
      '<div class="land-modal-cost">' + (plot.ready ? "已经成熟，可以收获。" : "生长中：" + plot.growth + " / " + crop.days + " 天") + "</div>" +
      '<div class="requirement">预计收成：' + gains + "</div>" +
      '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">关闭</button>' +
      (upCost ? '<button class="btn btn-wood" data-action="upgrade-land" data-plot="' + index + '"' + (canAfford(upCost) ? "" : " disabled") + ">升级田地 · " + costTextOnly(upCost) + "</button>" : "") +
      (plot.ready ? '<button class="btn btn-gold" data-action="harvest-land" data-plot="' + index + '">收获</button>' : "") + "</div></div>"
    );
  }

  function renderLandBuildTab() {
    const plots = state.land.plots;
    const open = landUnlockedCount();
    const ready = plots.filter(function (p) { return p.ready; }).length;
    const growing = plots.filter(function (p) { return p.crop && !p.ready; }).length;
    let html = sectionHead("领地农田", open + "/" + D.LAND_PLOT_RECTS.length + " 已开垦");
    html += foodChainHTML();
    html += '<div class="floor-compact-stats land-stats">' +
      '<div class="floor-stat"><span>成熟</span><b>' + ready + "</b></div>" +
      '<div class="floor-stat"><span>生长中</span><b>' + growing + "</b></div></div>";
    html += '<div class="land-grid">';
    plots.forEach(function (plot, i) {
      const locked = !plot.unlocked;
      html += '<button class="land-tile ' + (locked ? "locked" : plot.ready ? "ready" : plot.crop ? "growing" : "empty") + '" data-action="land-plot" data-plot="' + i + '">' +
        '<span class="land-tile-id">田 ' + (i + 1) + " · Lv." + landPlotLevel(plot) + "</span><b>" + landPlotState(plot) + "</b></button>";
    });
    html += "</div>";
    const next = nextLandPlot();
    if (next >= 0) {
      const cost = landExpandCost(next);
      html += '<button class="btn btn-gold land-expand" data-action="expand-land" data-plot="' + next + '"' + (canAfford(cost) ? "" : " disabled") + ">开垦田 " + (next + 1) + " · " + costTextOnly(cost) + "</button>";
    } else {
      html += '<div class="floor-warning">土地已经全部开垦，没有更多田地了。</div>';
    }
    html += '<div class="tab-section-head" style="margin-top:10px"><b>领地商铺</b><span class="count">' + landShopBuiltCount() + "/2</span></div>";
    D.LAND_SHOPS.forEach(function (shop, i) {
      const built = state.land.shops && state.land.shops[i];
      html += '<button class="land-shop-tile ' + (built ? "built" : "") + '" data-action="land-shop" data-slot="' + i + '">' +
        '<b>' + (built ? "「" + shop.name + "」营业中" : "商铺位 " + (i + 1) + " · " + shop.name) + "</b>" +
        '<em>' + (built ? "金币 +" + (shop.income * 60).toFixed(1) + "/分" : costTextOnly(shop.cost)) + "</em></button>";
    });
    return html;
  }

  function snapGrid(v) {
    const c = D.FLOOR_GRID.cell;
    return Math.round(v / c) * c;
  }

  function findFreeSpot(floor, typeId) {
    const type = D.EXPANSION_ROOMS.filter(function (t) { return t.id === typeId; })[0];
    if (!type) return null;
    const fp = roomFootprint(type);
    const g = D.FLOOR_GRID;
    for (let y = g.top; y + fp.h <= g.bottom; y += g.cell) {
      for (let x = g.left; x + fp.w <= g.right; x += g.cell) {
        if (roomPlacementValid(floor, { x: x, y: y, w: fp.w, h: fp.h })) return { x: x, y: y };
      }
    }
    return null;
  }

  function placeRoomAt(typeId, x, y, free) {
    const type = D.EXPANSION_ROOMS.filter(function (t) { return t.id === typeId; })[0];
    if (!type) return null;
    const floor = state.currentFloor || 0;
    if (floorRoomCount(floor) >= D.FLOOR_GRID.maxRooms) {
      toast("这一层已经放满 " + D.FLOOR_GRID.maxRooms + " 间房，去下一层吧。", "bad", "lock");
      return null;
    }
    const fp = roomFootprint(type);
    const rect = { x: x, y: y, w: fp.w, h: fp.h };
    if (!roomPlacementValid(floor, rect)) return null;
    if (!free) {
      if (!canAfford(type.cost)) { toast("材料不够，还差：" + missingCostsText(type.cost), "bad", "hammer"); return null; }
      payCost(type.cost);
    }
    const id = "r" + (state.nextRoomId++);
    floorRooms(floor)[id] = { id: id, type: typeId, level: 1, x: x, y: y };
    addLog("第 " + (floor + 1) + " 层新建了「" + type.name + "」。", "good");
    toast("「" + type.name + "」已放下。" + type.desc, "gold", type.icon);
    const fac = floorFacilities(floor);
    if (fac.rooms > 0 && !fac.toilet && type.id !== "toilet") {
      setTimeout(function () { toast("第 " + (floor + 1) + " 层还没有厕所。", "bad", "toilet"); }, 500);
    }
    if (fac.rooms > 0 && !fac.dining && type.id !== "dining") {
      setTimeout(function () { toast("第 " + (floor + 1) + " 层还没有餐厅。", "bad", "food"); }, 800);
    }
    A.sfx("complete");
    ui.guideSig = "";
    ensureFloorProgression(false);
    renderAll(true);
    saveState();
    return id;
  }

  function placeDecorAt(typeId, x, y, free) {
    const item = D.DECOR_ITEMS.filter(function (i) { return i.id === typeId; })[0];
    if (!item) return null;
    const floor = state.currentFloor || 0;
    if (!free) {
      if (!canAfford(item.cost)) { toast("还差：" + missingCostsText(item.cost), "bad", "coin"); return null; }
      payCost(item.cost);
    }
    if (!state.decor[floor]) state.decor[floor] = [];
    const id = "d" + floor + "_" + Date.now().toString(36) + Math.floor(Math.random() * 100);
    state.decor[floor].push({ id: id, type: typeId, x: x, y: y });
    addLog("第 " + (floor + 1) + " 层摆上了「" + item.name + "」。", "good");
    teach("decor", "第一件装饰", "装饰只属于当前楼层。之后可以在房间弹窗里点「移动位置」拖动调整；地砖在工坊地砖页，可以单块点选或拖一片。");
    toast("「" + item.name + "」已摆好。", "good", item.icon);
    A.sfx("page");
    renderAll(true);
    saveState();
    return id;
  }

  function removeDecorItem(id) {
    const floor = state.currentFloor || 0;
    const list = state.decor[floor] || [];
    const idx = list.findIndex(function (d) { return d.id === id; });
    if (idx < 0) return;
    const item = D.DECOR_ITEMS.filter(function (i) { return i.id === list[idx].type; })[0];
    list.splice(idx, 1);
    toast((item ? item.name : "装饰") + " 已移除。", "neutral", "hammer");
    renderAll(true);
    saveState();
  }

  function startPlacement(kind, typeId, opts) {
    const fromWarehouse = !!(opts && opts.fromWarehouse);
    if (!started) return;
    if (!state.expansionUnlocked) { toast("修复所有房间后，扩建层才会开放。", "bad", "lock"); return; }
    if (state.view !== "expansion") switchView("expansion");
    const floor = state.currentFloor || 0;
    let w, h;
    if (kind === "room") {
      const type = D.EXPANSION_ROOMS.filter(function (t) { return t.id === typeId; })[0];
      if (!type) return;
      if (floorRoomCount(floor) >= D.FLOOR_GRID.maxRooms) { toast("这一层已经放满房间了。", "bad", "lock"); return; }
      if (!fromWarehouse && !canAfford(type.cost)) { toast("材料不够，还差：" + missingCostsText(type.cost), "bad", "hammer"); return; }
      const fp = roomFootprint(type);
      w = fp.w; h = fp.h;
    } else {
      const item = D.DECOR_ITEMS.filter(function (i) { return i.id === typeId; })[0];
      if (!item) return;
      if (!canAfford(item.cost)) { toast("还差：" + missingCostsText(item.cost), "bad", "coin"); return; }
      w = item.w; h = item.h;
    }
    ui.placement = { kind: kind, typeId: typeId, w: w, h: h, x: null, y: null, valid: false, fromWarehouse: fromWarehouse };
    closeModal(true);
    const layer = $("#placementLayer");
    if (layer) layer.hidden = false;
    const barBtn = document.querySelector(".placement-bar [data-action='placement-cancel']");
    if (barBtn) barBtn.textContent = "取消";
    const hint = $("#placementHint");
    if (hint) {
      hint.textContent = kind === "room"
        ? "移动光标选择位置，点击放置房间 · 绿色表示可放"
        : "移动光标选择位置，点击摆放装饰 · 绿色表示可放";
    }
    const ghost = $("#placementGhost");
    if (ghost) { ghost.hidden = true; ghost.className = "placement-ghost"; }
    document.body.classList.add("placement-on");
    toast(kind === "room" ? "选好位置后点击放置。" : "选好位置后点击摆放。", "neutral", "sparkle");
  }

  function cancelPlacement() {
    if (ui.decorMode) { exitDecorMode(); return; }
    ui.placement = null;
    ui.dragRoom = null;
    ui.dragDecor = null;
    const layer = $("#placementLayer");
    if (layer) layer.hidden = true;
    const tools = $("#placementTools");
    if (tools) tools.hidden = true;
    document.body.classList.remove("placement-on");
  }

  function movePlacement(lx, ly) {
    const p = ui.placement;
    if (!p) return;
    const g = D.FLOOR_GRID;
    let x = snapGrid(lx - p.w / 2);
    let y = snapGrid(ly - p.h / 2);
    x = Math.max(g.left, Math.min(g.right - p.w, x));
    y = Math.max(g.top, Math.min(g.bottom - p.h, y));
    p.x = x; p.y = y;
    const floor = state.currentFloor || 0;
    if (p.kind === "room") {
      p.valid = roomPlacementValid(floor, { x: x, y: y, w: p.w, h: p.h });
    } else {
      const item = D.DECOR_ITEMS.filter(function (i) { return i.id === p.typeId; })[0];
      p.valid = item ? decorPlacementValid(floor, item, x, y) : false;
    }
    const ghost = $("#placementGhost");
    if (ghost) {
      ghost.hidden = false;
      ghost.className = "placement-ghost " + (p.valid ? "valid" : "invalid");
      ghost.style.left = (x / 720 * 100) + "%";
      ghost.style.top = (y / 405 * 100) + "%";
      ghost.style.width = (p.w / 720 * 100) + "%";
      ghost.style.height = (p.h / 405 * 100) + "%";
    }
  }

  function commitPlacement() {
    const p = ui.placement;
    if (!p || !p.valid || p.x === null) {
      toast("这个位置放不下，换个地方试试。", "bad", "lock");
      return;
    }
    const id = p.kind === "room" ? placeRoomAt(p.typeId, p.x, p.y, p.fromWarehouse) : placeDecorAt(p.typeId, p.x, p.y);
    if (id) {
      if (p.fromWarehouse) {
        const idx = (state.warehouseRooms || []).findIndex(function (r) { return r.type === p.typeId; });
        if (idx >= 0) state.warehouseRooms.splice(idx, 1);
        saveState();
      }
      cancelPlacement();
    }
  }

  // 地砖库存 = 城堡仓库里的地砖：买下就入库，全楼层共用，不铺也不会丢
  function tileStockOf() {
    if (!state.warehouseTiles) state.warehouseTiles = {};
    D.TILE_PACKS.forEach(function (p) {
      if (typeof state.warehouseTiles[p.id] !== "number") state.warehouseTiles[p.id] = 0;
    });
    return state.warehouseTiles;
  }

  function buyTilePack(id, count) {
    const pack = D.TILE_PACKS.filter(function (p) { return p.id === id; })[0];
    if (!pack) return;
    const floor = state.currentFloor || 0;
    const n = Math.max(1, Math.floor(count || 1));
    const unit = tileUnitPrice(pack);
    const cost = { gold: unit * n };
    if (!canAfford(cost)) { toast("金币不够，还差：" + missingCostsText(cost), "bad", "coin"); return; }
    payCost(cost);
    const stock = tileStockOf(floor);
    stock[id] += n;
    toast("买到 " + n + " 块「" + pack.name + "」，已存入仓库（现有 " + stock[id] + " 块）。", "good", "sparkle");
    addLog("买了 " + n + " 块" + pack.name + "，存入仓库。", "good");
    teach("warehouse", "买下的地砖会存进仓库", "地砖买下后先放进城堡仓库，不用马上铺，任意楼层需要时再取用；铺的时候从仓库里扣。");
    renderAll(true);
    saveState();
    if (ui.modalOpen) openBuildShopModal("tile");
  }
  function tileAt(floor, lx, ly) {
    const cell = D.TILE_CELL;
    const cx = Math.floor((lx - D.FLOOR_GRID.left) / cell);
    const cy = Math.floor((ly - D.FLOOR_GRID.top) / cell);
    if (cx < 0 || cy < 0) return null;
    return { key: cx + "," + cy, cx: cx, cy: cy };
  }

  function pushTileSnapshot() {
    const f = state.currentFloor || 0;
    ui.tileHistory.push({
      floor: f,
      tiles: Object.assign({}, state.floorTiles[f])
    });
    if (ui.tileHistory.length > 40) ui.tileHistory.shift();
  }

  function undoTile() {
    const snap = ui.tileHistory.pop();
    if (!snap) { toast("没有可撤销的地砖操作。", "neutral", "arrow"); return; }
    const stock = tileStockOf();
    const nowTiles = state.floorTiles[snap.floor] || {};
    // 当前有而快照里没有/不同的：收回仓库；快照里有而现在没有/不同的：从仓库取出（不足则视为补回）
    Object.keys(nowTiles).forEach(function (key) {
      if (snap.tiles[key] !== nowTiles[key]) stock[nowTiles[key]] = (stock[nowTiles[key]] || 0) + 1;
    });
    Object.keys(snap.tiles).forEach(function (key) {
      if (nowTiles[key] !== snap.tiles[key]) stock[snap.tiles[key]] = Math.max(0, (stock[snap.tiles[key]] || 0) - 1);
    });
    state.floorTiles[snap.floor] = snap.tiles;
    teach("warehouse", "拆下来的地砖会进仓库", "撤销或擦掉的地砖会收进城堡仓库，之后可以在仓库里重新铺到任意楼层。");
    toast("已撤销上一步地砖操作。", "good", "arrow");
    A.sfx("page");
    renderAll(true);
    setTileToolUI();
    saveState();
  }

  function eraseTileAt(lx, ly, silent) {
    const t = tileAt(state.currentFloor || 0, lx, ly);
    if (!t) return 0;
    const floor = state.currentFloor || 0;
    const cur = state.floorTiles[floor][t.key];
    if (!cur) return 0;
    delete state.floorTiles[floor][t.key];
    if (!state.warehouseTiles) state.warehouseTiles = {};
    state.warehouseTiles[cur] = (state.warehouseTiles[cur] || 0) + 1;
    teach("warehouse", "拆下来的地砖会进仓库", "用橡皮擦掉或用撤销回退的地砖会收进城堡仓库，之后可以在仓库里重新铺到任意楼层。");
    if (!silent) { renderAll(true); setTileToolUI(); saveState(); }
    return 1;
  }

  function paintTileAt(lx, ly) {
    if ((ui.tileTool || "paint") === "erase") { eraseTileAt(lx, ly); return; }
    if (!ui.tileBrush) { toast("先在「地砖」里选一种砖。", "neutral", "sparkle"); return; }
    const t = tileAt(state.currentFloor || 0, lx, ly);
    if (!t) return;
    const floor = state.currentFloor || 0;
    const stock = tileStockOf(floor);
    if (state.floorTiles[floor][t.key] === ui.tileBrush) return;
    if (state.warehouseTiles && (state.warehouseTiles[ui.tileBrush] || 0) > 0) {
      state.warehouseTiles[ui.tileBrush] -= 1;
    } else if ((stock[ui.tileBrush] || 0) > 0) {
      stock[ui.tileBrush] -= 1;
    } else {
      toast("这种地砖用完了，去「地砖」补货，或从仓库取出。", "bad", "coin");
      return;
    }
    state.floorTiles[floor][t.key] = ui.tileBrush;
    teach("tile", "第一次铺地砖", "地砖是铺在地板上的装饰层：点击铺一块、按住拖动铺一片，橡皮可以擦除，撤销可以回退。");
    A.sfx("page");
    renderAll(true);
    setTileToolUI();
    saveState();
  }

  function tileCellRect(cx0, cy0, cx1, cy1) {
    const cell = D.TILE_CELL;
    const x0 = Math.min(cx0, cx1), x1 = Math.max(cx0, cx1);
    const y0 = Math.min(cy0, cy1), y1 = Math.max(cy0, cy1);
    return { x0: x0, y0: y0, x1: x1, y1: y1, px: 20 + x0 * cell, py: 40 + y0 * cell, w: (x1 - x0 + 1) * cell, h: (y1 - y0 + 1) * cell };
  }

  function showTileRectGhost(rect, valid) {
    const ghost = $("#placementGhost");
    if (!ghost) return;
    ghost.hidden = false;
    ghost.className = "placement-ghost tile " + (valid ? "valid" : "invalid");
    ghost.style.left = (rect.px / 720 * 100) + "%";
    ghost.style.top = (rect.py / 405 * 100) + "%";
    ghost.style.width = (rect.w / 720 * 100) + "%";
    ghost.style.height = (rect.h / 405 * 100) + "%";
  }

  function fillTileRect(cx0, cy0, cx1, cy1) {
    if (!ui.tileBrush) return;
    const floor = state.currentFloor || 0;
    const stock = tileStockOf(floor);
    const rect = tileCellRect(cx0, cy0, cx1, cy1);
    const cols = Math.floor((D.FLOOR_GRID.right - D.FLOOR_GRID.left) / D.TILE_CELL);
    const rows = Math.floor((D.FLOOR_GRID.bottom - D.FLOOR_GRID.top) / D.TILE_CELL);
    let placed = 0;
    for (let cy = rect.y0; cy <= rect.y1; cy++) {
      if (cy < 0 || cy >= rows) continue;
      for (let cx = rect.x0; cx <= rect.x1; cx++) {
        if (cx < 0 || cx >= cols) continue;
        if ((stock[ui.tileBrush] || 0) <= 0) break;
        const key = cx + "," + cy;
        if (state.floorTiles[floor][key] === ui.tileBrush) continue;
        stock[ui.tileBrush] -= 1;
        state.floorTiles[floor][key] = ui.tileBrush;
        placed++;
      }
    }
    if (placed) {
      toast("铺了 " + placed + " 块地砖。", "good", "sparkle");
      A.sfx("build");
      renderAll(true);
      setTileToolUI();
      saveState();
    } else if ((stock[ui.tileBrush] || 0) <= 0) {
      toast("这种地砖用完了，去「地砖」补货。", "bad", "coin");
    }
  }

  function tileRegionAt(cx, cy) {
    const floor = state.currentFloor || 0;
    const tiles = state.floorTiles[floor];
    if (!tiles[cx + "," + cy]) return null;
    const seen = {};
    const cells = [];
    const stack = [[cx, cy]];
    while (stack.length) {
      const cur = stack.pop();
      const key = cur[0] + "," + cur[1];
      if (seen[key] || !tiles[key]) continue;
      seen[key] = true;
      cells.push({ cx: cur[0], cy: cur[1], type: tiles[key] });
      stack.push([cur[0] + 1, cur[1]], [cur[0] - 1, cur[1]], [cur[0], cur[1] + 1], [cur[0], cur[1] - 1]);
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    cells.forEach(function (c) {
      minX = Math.min(minX, c.cx); minY = Math.min(minY, c.cy);
      maxX = Math.max(maxX, c.cx); maxY = Math.max(maxY, c.cy);
    });
    return { cells: cells, minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  function showMoveGhost(sel, dx, dy) {
    const ghost = $("#placementGhost");
    if (!ghost) return;
    const cell = D.TILE_CELL;
    const x = 20 + (sel.minX + dx) * cell;
    const y = 40 + (sel.minY + dy) * cell;
    const w = (sel.maxX - sel.minX + 1) * cell;
    const h = (sel.maxY - sel.minY + 1) * cell;
    ghost.hidden = false;
    ghost.className = "placement-ghost tile " + (sel.valid ? "valid" : "invalid");
    ghost.style.left = (x / 720 * 100) + "%";
    ghost.style.top = (y / 405 * 100) + "%";
    ghost.style.width = (w / 720 * 100) + "%";
    ghost.style.height = (h / 405 * 100) + "%";
  }

  function updateMoveSelection(lx, ly) {
    const sel = ui.moveSel;
    if (!sel) return;
    const t = tileAt(state.currentFloor || 0, lx, ly);
    if (!t) return;
    sel.dx = t.cx - sel.startCx;
    sel.dy = t.cy - sel.startCy;
    const floor = state.currentFloor || 0;
    const tiles = state.floorTiles[floor];
    const cols = Math.floor((D.FLOOR_GRID.right - D.FLOOR_GRID.left) / D.TILE_CELL);
    const rows = Math.floor((D.FLOOR_GRID.bottom - D.FLOOR_GRID.top) / D.TILE_CELL);
    let ok = true;
    sel.cells.forEach(function (c) {
      const nx = c.cx + sel.dx, ny = c.cy + sel.dy;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) { ok = false; return; }
      const other = tiles[nx + "," + ny];
      if (other && !sel.cellSet[nx + "," + ny]) ok = false;
    });
    sel.valid = ok;
    showMoveGhost(sel, sel.dx, sel.dy);
  }

  function commitMoveSelection() {
    const sel = ui.moveSel;
    ui.moveSel = null;
    const ghost = $("#placementGhost");
    if (ghost) ghost.hidden = true;
    if (!sel || !sel.valid || (!sel.dx && !sel.dy)) { renderAll(true); return; }
    const floor = state.currentFloor || 0;
    const tiles = state.floorTiles[floor];
    pushTileSnapshot();
    sel.cells.forEach(function (c) { delete tiles[c.cx + "," + c.cy]; });
    sel.cells.forEach(function (c) { tiles[(c.cx + sel.dx) + "," + (c.cy + sel.dy)] = c.type; });
    toast("已移动 " + sel.cells.length + " 块地砖。", "good", "sparkle");
    A.sfx("page");
    renderAll(true);
    saveState();
  }

  function setTileToolUI() {
    const box = $("#placementTools");
    if (!box) return;
    $$(".tool-btn", box).forEach(function (b) {
      if (!b.dataset.tool) return;
      b.classList.toggle("active", b.dataset.tool === (ui.tileTool || "paint"));
    });
    const hint = $("#placementHint");
    if (hint && ui.decorMode) {
      const tool = ui.tileTool || "paint";
      const bp = ui.tileBrush ? D.TILE_PACKS.filter(function (p) { return p.id === ui.tileBrush; })[0] : null;
      const left = bp ? ((state.warehouseTiles && state.warehouseTiles[bp.id]) || 0) : 0;
      hint.textContent = tool === "erase" ? "橡皮擦：拖动擦除地砖（擦下的砖会回仓库）"
        : tool === "move" ? "移动：按住一片已铺地砖拖动，松手放下"
        : bp ? "正在铺「" + bp.name + "」· 仓库剩 " + left + " 块 · 点击铺一块，按住拖动铺一片"
        : "还没选地砖：点左边「选砖」从仓库挑，或点「买砖」去购买";
    }
  }

  function enterDecorMode() {
    if (!state.expansionUnlocked) { toast("修好所有房间后，装修模式才会开放。", "bad", "lock"); return; }
    if (state.view !== "expansion") switchView("expansion");
    ui.decorMode = true;
    window.__decorMode = true;
    ui.placement = null;
    const layer = $("#placementLayer");
    if (layer) layer.hidden = false;
    document.body.classList.add("placement-on");
    const bar = $("#placementHint");
    if (bar) bar.textContent = "装修模式：拖动房间或装饰调整位置 · 选中地砖后点击地面铺设";
    if (!state.tipsSeen.decorModeIntro) {
      state.tipsSeen.decorModeIntro = true;
      toast("装修三步：① 选砖（仓库/买砖）② 点击或拖动地面铺 ③ 完成后点右侧「退出装修」。", "gold", "hammer");
    }
    const barBtn = document.querySelector(".placement-bar [data-action='placement-cancel']");
    if (barBtn) barBtn.textContent = "退出装修";
    const tools = $("#placementTools");
    if (tools) tools.hidden = false;
    setTileToolUI();
    toast("装修模式：可拖动房间、铺设地砖。", "gold", "sparkle");
    renderAll(true);
  }

  function exitDecorMode() {
    ui.decorMode = false;
    window.__decorMode = false;
    ui.dragRoom = null;
    ui.dragDecor = null;
    ui.painting = false;
    ui.paintStart = null;
    ui.tileBrush = null;
    const layer = $("#placementLayer");
    if (layer) layer.hidden = true;
    const tools = $("#placementTools");
    if (tools) tools.hidden = true;
    document.body.classList.remove("placement-on");
    renderAll(true);
  }

  function roomAtPoint(lx, ly) {
    const floor = state.currentFloor || 0;
    const list = floorRoomList(floor);
    for (let i = list.length - 1; i >= 0; i--) {
      const r = roomRectOf(list[i]);
      if (lx >= r.x && lx <= r.x + r.w && ly >= r.y && ly <= r.y + r.h) return list[i];
    }
    return null;
  }

  function decorAtPoint(lx, ly) {
    const floor = state.currentFloor || 0;
    const list = state.decor[floor] || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const d = list[i];
      const item = D.DECOR_ITEMS.filter(function (it) { return it.id === d.type; })[0];
      if (!item) continue;
      if (lx >= d.x && lx <= d.x + item.w && ly >= d.y && ly <= d.y + item.h) return { decor: d, item: item };
    }
    return null;
  }

  function beginDecorDrag(decor, item, lx, ly) {
    ui.dragDecor = { id: decor.id, type: decor.type, w: item.w, h: item.h, dx: lx - decor.x, dy: ly - decor.y, x: decor.x, y: decor.y };
  }

  function updateDecorDrag(lx, ly) {
    const d = ui.dragDecor;
    if (!d) return;
    let x = snapGrid(lx - d.dx);
    let y = snapGrid(ly - d.dy);
    const g = D.FLOOR_GRID;
    x = Math.max(g.left, Math.min(g.right - d.w, x));
    y = Math.max(g.top, Math.min(g.bottom - d.h, y));
    d.x = x; d.y = y;
    const item = D.DECOR_ITEMS.filter(function (i) { return i.id === d.type; })[0];
    const ok = item ? decorPlacementValid(state.currentFloor || 0, item, x, y, d.id) : false;
    d.valid = ok;
    const ghost = $("#placementGhost");
    if (ghost) {
      ghost.hidden = false;
      ghost.className = "placement-ghost " + (ok ? "valid" : "invalid");
      ghost.style.left = (x / 720 * 100) + "%";
      ghost.style.top = (y / 405 * 100) + "%";
      ghost.style.width = (d.w / 720 * 100) + "%";
      ghost.style.height = (d.h / 405 * 100) + "%";
    }
  }

  function commitDecorDrag() {
    const d = ui.dragDecor;
    ui.dragDecor = null;
    const ghost = $("#placementGhost");
    if (ghost) ghost.hidden = true;
    if (!d || d.valid === false) { renderAll(true); return; }
    const list = state.decor[state.currentFloor || 0] || [];
    const target = list.filter(function (it) { return it.id === d.id; })[0];
    if (!target) return;
    if (target.x === d.x && target.y === d.y) { renderAll(true); return; }
    target.x = d.x; target.y = d.y;
    A.sfx("page");
    toast("装饰位置已调整。", "good", "sparkle");
    renderAll(true);
    saveState();
  }

  function beginRoomDrag(room, lx, ly) {
    const r = roomRectOf(room);
    ui.dragRoom = { id: room.id, dx: lx - r.x, dy: ly - r.y, x: r.x, y: r.y, w: r.w, h: r.h };
  }

  function updateRoomDrag(lx, ly) {
    const d = ui.dragRoom;
    if (!d) return;
    let x = snapGrid(lx - d.dx);
    let y = snapGrid(ly - d.dy);
    const g = D.FLOOR_GRID;
    x = Math.max(g.left, Math.min(g.right - d.w, x));
    y = Math.max(g.top, Math.min(g.bottom - d.h, y));
    d.x = x; d.y = y;
    const ok = roomPlacementValid(state.currentFloor || 0, { x: x, y: y, w: d.w, h: d.h }, d.id);
    d.valid = ok;
    const ghost = $("#placementGhost");
    if (ghost) {
      ghost.hidden = false;
      ghost.className = "placement-ghost " + (ok ? "valid" : "invalid");
      ghost.style.left = (x / 720 * 100) + "%";
      ghost.style.top = (y / 405 * 100) + "%";
      ghost.style.width = (d.w / 720 * 100) + "%";
      ghost.style.height = (d.h / 405 * 100) + "%";
    }
  }

  function commitRoomDrag() {
    const d = ui.dragRoom;
    ui.dragRoom = null;
    const ghost = $("#placementGhost");
    if (ghost) ghost.hidden = true;
    if (!d || d.valid === false) { renderAll(true); return; }
    const floor = state.currentFloor || 0;
    const room = floorRooms(floor)[d.id];
    if (!room) return;
    if (room.x === d.x && room.y === d.y) { renderAll(true); return; }
    room.x = d.x; room.y = d.y;
    A.sfx("build");
    toast("房间位置已调整。", "good", "hammer");
    renderAll(true);
    saveState();
  }

  function roomShopCardsHTML() {
    const floor = state.currentFloor || 0;
    const full = floorRoomCount(floor) >= D.FLOOR_GRID.maxRooms;
    const wh = (state.warehouseRooms || []).length;
    return '<div class="tile-floor-entry"><div><b>我的仓库</b><span>' + (wh ? wh + ' 间房可取出' : "还没有收起的房间") + '</span></div>' +
      '<button class="btn btn-wood btn-small" data-action="open-warehouse">打开仓库</button></div>' +
      '<div class="catalog-grid">' + D.EXPANSION_ROOMS.map(function (type) {
      const can = canAfford(type.cost) && !full;
      return '<div class="catalog-card ' + (can ? "" : "locked") + '">' +
        '<div class="catalog-preview room"><img src="' + (window.CastleScene && window.CastleScene.roomThumb ? window.CastleScene.roomThumb(type.id, 1) : "") + '" alt=""><span class="catalog-size">' + type.size + '</span></div>' +
        '<div class="catalog-copy"><b>' + type.name + '</b><span>' + type.desc + '</span>' +
        '<em>' + costHTML(type.cost, true) + '</em></div>' +
        '<button class="btn btn-gold btn-small" data-action="place-room-start" data-type="' + type.id + '"' + (can ? "" : " disabled") + '>购买并放置</button></div>';
    }).join("") + "</div>";
  }

  function decorShopCardsHTML() {
    return '<div class="catalog-grid">' + D.DECOR_ITEMS.map(function (item) {
      const can = canAfford(item.cost);
      return '<div class="catalog-card ' + (can ? "" : "locked") + '">' +
        '<div class="catalog-preview decor"><img src="' + (window.CastleScene && window.CastleScene.decorThumb ? window.CastleScene.decorThumb(item.id) : I.icon(item.icon)) + '" alt=""></div>' +
        '<div class="catalog-copy"><b>' + item.name + '</b><span>' + item.desc + '</span>' +
        '<em>' + costHTML(item.cost, true) + '</em></div>' +
        '<button class="btn btn-gold btn-small" data-action="place-decor-start" data-type="' + item.id + '"' + (can ? "" : " disabled") + '>购买并摆放</button></div>';
    }).join("") + "</div>";
  }

  function tileUnitPrice(pack) {
    return Math.max(1, Math.round(pack.cost.gold / pack.count));
  }

  function tileRowsHTML() {
    const floor = state.currentFloor || 0;
    const stock = tileStockOf(floor);
    const note = '<div class="tile-flow"><b>① 买砖</b><i>▸</i><b>② 自动存入仓库</b><i>▸</i><b>③ 点「铺这种」铺设</b></div>' +
      '<p class="decorate-tip">买下的地砖会存进仓库（全楼层通用），不用马上铺，也不会丢。</p>';
    return note + '<div class="tile-list">' + D.TILE_PACKS.map(function (pack) {
      const owned = stock[pack.id] || 0;
      const unit = tileUnitPrice(pack);
      const can1 = state.resources.gold >= unit;
      const can10 = state.resources.gold >= unit * 10;
      return '<div class="tile-row">' +
        '<img class="tile-thumb" src="' + (window.CastleScene && window.CastleScene.tileThumb ? window.CastleScene.tileThumb(pack.id) : "") + '" alt="">' +
        '<div class="tile-copy"><b>' + pack.name + '</b><span>' + pack.desc + '</span>' +
        '<em>单价 ' + unit + ' 金/块 · 仓库库存 ' + owned + ' 块（全楼层通用）</em></div>' +
        '<div class="tile-actions"><span class="tile-price">' + unit + ' 金/块</span>' +
        '<button class="btn btn-wood btn-small" data-action="buy-tile" data-id="' + pack.id + '" data-count="1"' + (can1 ? "" : " disabled") + '>买 1</button>' +
        '<button class="btn btn-wood btn-small" data-action="buy-tile" data-id="' + pack.id + '" data-count="10"' + (can10 ? "" : " disabled") + '>买 10</button>' +
        '<button class="btn btn-gold btn-small" data-action="brush-tile" data-id="' + pack.id + '">铺这种</button>' +
        "</div></div>";
    }).join("") + "</div>";
  }

  function floorSwatchHTML(f, active, owned, kind) {
    return '<button class="floor-pick' + (active ? " active" : "") + '" data-action="floor-pick" data-kind="' + kind + '" data-id="' + f.id + '">' +
      '<span class="floor-pick-swatch" style="background:' + f.base + '"><i style="background:' + f.a + '"></i><i style="background:' + f.b + '"></i></span>' +
      '<b>' + f.name + '</b><em>' + (active ? "使用中" : owned ? "已拥有" : f.cost + " 金") + '</em></button>';
  }

  function applyHallFloorStyle(id) {
    const skin = floorSkinById(id);
    const st = state.interiorSkin;
    if (st.owned.indexOf(id) < 0) return;
    st.selected = id;
    toast("大厅地板已换成「" + skin.name + "」。", "good", "sparkle");
    A.sfx("page");
    renderAll(true);
    saveState();
    openBuildShopModal("floors");
  }

  function applyExpansionFloorStyle(id) {
    const skin = floorSkinById(id);
    const st = currentFloorSkin();
    if (st.owned.indexOf(id) < 0) return;
    st.selected = id;
    toast("第 " + (state.currentFloor + 1) + " 层地板已换成「" + skin.name + "」。", "good", "sparkle");
    A.sfx("page");
    renderAll(true);
    saveState();
    openBuildShopModal("floors");
  }

  function openWarehouseModal() {
    const rooms = state.warehouseRooms || [];
    if (ui.warehouseFloor == null || ui.warehouseFloor >= state.expansionFloorCount) ui.warehouseFloor = state.currentFloor || 0;
    const targetFloor = ui.warehouseFloor;
    const groups = {};
    rooms.forEach(function (r) {
      if (!groups[r.type]) groups[r.type] = { count: 0, level: 1 };
      groups[r.type].count++;
      groups[r.type].level = Math.max(groups[r.type].level, r.level || 1);
    });
    const tileStock = state.warehouseTiles || {};
    const tileCards = Object.keys(tileStock).filter(function (id) { return (tileStock[id] || 0) > 0; }).map(function (id) {
      const pack = D.TILE_PACKS.filter(function (p) { return p.id === id; })[0];
      if (!pack) return "";
      return '<button class="warehouse-tile" data-action="warehouse-brush" data-id="' + id + '">' +
        '<img src="' + (window.CastleScene && window.CastleScene.tileThumb ? window.CastleScene.tileThumb(id) : "") + '" alt="">' +
        '<b>' + pack.name + '</b><em>×' + tileStock[id] + '</em></button>';
    }).join("");
    const roomCards = Object.keys(groups).map(function (typeId) {
      const type = D.EXPANSION_ROOMS.filter(function (t) { return t.id === typeId; })[0];
      if (!type) return "";
      const g = groups[typeId];
      return '<button class="catalog-card" data-action="warehouse-place" data-type="' + typeId + '">' +
        '<div class="catalog-preview room"><img src="' + (window.CastleScene && window.CastleScene.roomThumb ? window.CastleScene.roomThumb(typeId, g.level) : "") + '" alt=""><span class="catalog-size">' + type.size + '</span></div>' +
        '<div class="catalog-copy"><b>' + type.name + '</b><span>Lv.' + g.level + ' · ×' + g.count + ' 间 · 免费放置</span></div>' +
        '<span class="warehouse-place-badge">放置到第 ' + (targetFloor + 1) + ' 层</span></button>';
    }).join("");
    openModal(
      modalHead("crest", "城堡仓库", rooms.length + " 间房", "拆除的房间会完整收进这里，点击即可免费放回任意楼层。") +
      '<div class="modal-body"><div class="warehouse-floor-row"><b>放置目标</b>' +
      Array.from({ length: state.expansionFloorCount }).map(function (_, i) {
        return '<button class="floor-btn' + (i === targetFloor ? " active" : "") + '" data-action="warehouse-floor" data-floor="' + i + '">第 ' + (i + 1) + ' 层</button>';
      }).join("") + '</div>' +
      (roomCards ? '<div class="catalog-grid">' + roomCards + "</div>" : '<div class="floor-warning" style="background:#f1e6cd;border-color:#c2a678;color:#7a5c39">仓库里还没有房间。拆除扩建层房间后会收进这里。</div>') +
      '<div class="decorate-head" style="margin-top:10px"><b>地砖</b><span>购买、擦除、撤销后都存在这里</span></div>' +
      (tileCards ? '<div class="warehouse-tiles">' + tileCards + "</div>" : '<p class="decorate-tip">仓库里还没有地砖。去工坊「地砖」页购买后会存在这里。</p>') +
      '<div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">关闭</button></div></div>',
      { className: "modal-warehouse" }
    );
  }

  function openFloorBuyConfirm(kind, id) {
    const skin = floorSkinById(id);
    const hall = kind === "hall";
    const areatxt = hall ? "城堡大厅" : "扩建层 · 第 " + ((state.currentFloor || 0) + 1) + " 层";
    const can = canAfford({ gold: skin.cost });
    openModal(
      modalHead("sparkle", "地板 · 确认购买", skin.name, areatxt + " · 单独购买") +
      '<div class="modal-body"><div class="floor-confirm-preview" style="background:' + skin.base + '">' +
      '<i style="background:' + skin.a + '"></i><i style="background:' + skin.b + '"></i></div>' +
      '<div class="info-rows"><div class="info-row"><span>铺设范围</span><b>' + areatxt + '</b></div>' +
      '<div class="info-row"><span>价格</span><b>' + (skin.cost ? skin.cost + " 金币" : "免费") + '</b></div>' +
      '<div class="info-row"><span>说明</span><b>' + skin.desc + '</b></div></div>' +
      '<div class="modal-actions"><span class="modal-note">' + (hall ? "只影响城堡大厅" : "只影响当前层") + '；不会影响家具与房间。</span>' +
      '<button class="btn btn-ghost" data-action="close-modal">取消</button>' +
      '<button class="btn btn-gold" data-action="floor-buy-confirm" data-kind="' + kind + '" data-id="' + id + '"' + (can ? "" : " disabled") + '>购买并铺设</button></div></div>'
    );
  }

  function floorsTabHTML() {
    const floor = state.currentFloor || 0;
    const fst = currentFloorSkin();
    let html = '<div class="decorate-panel">';
    if (!state.expansionUnlocked) {
      html += '<div class="decorate-section"><div class="decorate-head"><b>扩建层</b><span>未开放</span></div>' +
        '<p class="decorate-tip">修复完城堡大厅的房间后，这里会开放扩建层地板与地砖。</p></div></div>';
      return html;
    }
    if (state.expansionUnlocked) {
      html += '<div class="decorate-section"><div class="decorate-head"><b>扩建层 · 第 ' + (floor + 1) + ' 层地板</b><span>本层单独购买</span></div>' +
        '<p class="decorate-tip">每层单独购买、单独使用；买下后只对这一层生效，换到别的楼层要重新买。</p>' +
        '<div class="floor-picker">' + D.FLOOR_SKINS.map(function (f) {
          return floorSwatchHTML(f, fst.selected === f.id, fst.owned.indexOf(f.id) >= 0, "floor");
        }).join("") + "</div></div>";
    }
    html += '<p class="decorate-hint">地板整层替换；移动房间用房间弹窗的「移动位置」，地砖在「地砖」页铺设。</p></div>';
    return html;
  }

  function useExpansionFloor(id) {
    const skin = floorSkinById(id);
    const st = currentFloorSkin();
    if (st.owned.indexOf(id) < 0) {
      if (skin.cost > 0) {
        if (!canAfford({ gold: skin.cost })) { toast("金币不够，还差 " + (skin.cost - Math.floor(state.resources.gold)) + " 金。", "bad", "coin"); return; }
        payCost({ gold: skin.cost });
      }
      st.owned.push(id);
      addLog("第 " + (state.currentFloor + 1) + " 层购买了整层地板「" + skin.name + "」。", "good");
      toast("第 " + (state.currentFloor + 1) + " 层地板已换成「" + skin.name + "」。", "gold", "sparkle");
    } else {
      st.selected = id;
      toast("第 " + (state.currentFloor + 1) + " 层地板已换成「" + skin.name + "」。", "good", "sparkle");
    }
    st.selected = id;
    A.sfx("complete");
    renderAll(true);
    saveState();
    openBuildShopModal("floors");
  }

  function useHallFloor(id) {
    buyFloorSkin(id);
  }

  function openBuildShopModal(tab) {
    const locked = !state.expansionUnlocked;
    let t = ["room", "decor", "tile"].indexOf(tab) >= 0 ? tab : "room";
    if (locked) t = "room";
    const floor = state.currentFloor || 0;
    const tabs = [["room", "房间"], ["decor", "装饰"], ["tile", "地砖"]].map(function (item) {
      const dis = locked;
      return '<button class="shop-tab' + (item[0] === t ? " active" : "") + '" data-action="shop-tab" data-tab="' + item[0] + '"' + (dis ? " disabled" : "") + '>' + item[1] + "</button>";
    }).join("");
    let body = "";
    if (t === "room") body = roomShopCardsHTML();
    else if (t === "decor") body = decorShopCardsHTML();
    else body = tileRowsHTML();
    openModal(
      modalHead("hammer", "工坊 · 装修", "第 " + (floor + 1) + " 层", "房间、装饰、地砖与地板都在这里；购买后进入放置模式。") +
      '<div class="modal-body"><div class="shop-bar"><div class="shop-tabs">' + tabs + '</div>' +
      '<button class="warehouse-cta" data-action="open-warehouse">仓库 · ' + ((state.warehouseRooms || []).length + Object.keys(state.warehouseTiles || {}).reduce(function(n,k){return n + (state.warehouseTiles[k]||0);},0)) + '</button></div>' + body +
      '<div class="modal-actions"><span class="modal-note">' +
      (t === "room" ? "本层 " + floorRoomCount(floor) + " / " + D.FLOOR_GRID.maxRooms + " 间 · 仓库 " + (state.warehouseRooms || []).length + " 间" : t === "tile" ? "已铺 " + Object.keys(state.floorTiles[floor] || {}).length + " 块" : "") +
      '</span><button class="btn btn-wood" data-action="open-warehouse">仓库</button>' +
      '<button class="btn btn-primary" data-action="close-modal">关闭</button></div></div>',
      { className: "modal-shop" }
    );
  }

  function fillFloorConfirm(id) {
    const pack = D.TILE_PACKS.filter(function (p) { return p.id === id; })[0];
    if (!pack) return;
    const floor = state.currentFloor || 0;
    const stock = tileStockOf(floor);
    const g = D.FLOOR_GRID;
    const cols = Math.floor((g.right - g.left) / D.TILE_CELL);
    const rows = Math.floor((g.bottom - g.top) / D.TILE_CELL);
    let missing = 0;
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
      if (state.floorTiles[floor][cx + "," + cy] !== id) missing++;
    }
    const packs = Math.max(0, Math.ceil((missing - (stock[id] || 0)) / pack.count));
    const cost = packs * pack.cost.gold;
    openModal(
      modalHead("sparkle", "地砖 · 整层铺满", pack.name, "把第 " + (floor + 1) + " 层整片地面铺成这种砖。") +
      '<div class="modal-body"><div class="confirm-list">' +
      '<div><span>需要覆盖</span><b>' + missing + ' 格</b></div>' +
      '<div><span>现有库存</span><b>' + (stock[id] || 0) + ' 块</b></div>' +
      '<div><span>需补买</span><b>' + packs + ' 包（' + cost + ' 金）</b></div></div>' +
      '<div class="modal-actions"><span class="modal-note">' + (cost > 0 ? "将扣除 " + cost + " 金" : "库存足够，直接铺") + '</span>' +
      '<button class="btn btn-ghost" data-action="close-modal">取消</button>' +
      '<button class="btn btn-gold" data-action="fill-floor-apply" data-id="' + id + '"' + (cost > Math.floor(state.resources.gold) ? " disabled" : "") + '>铺满本层</button></div></div>'
    );
  }

  function applyFillFloor(id) {
    const pack = D.TILE_PACKS.filter(function (p) { return p.id === id; })[0];
    if (!pack) return;
    const floor = state.currentFloor || 0;
    const stock = tileStockOf(floor);
    const g = D.FLOOR_GRID;
    const cols = Math.floor((g.right - g.left) / D.TILE_CELL);
    const rows = Math.floor((g.bottom - g.top) / D.TILE_CELL);
    let missing = 0;
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
      if (state.floorTiles[floor][cx + "," + cy] !== id) missing++;
    }
    const packs = Math.max(0, Math.ceil((missing - (stock[id] || 0)) / pack.count));
    const cost = packs * pack.cost.gold;
    if (cost > 0) {
      if (!canAfford({ gold: cost })) { toast("金币不够，还差 " + (cost - Math.floor(state.resources.gold)) + " 金。", "bad", "coin"); return; }
      payCost({ gold: cost });
      stock[id] = (stock[id] || 0) + packs * pack.count;
    }
    pushTileSnapshot();
    for (let cy = 0; cy < rows; cy++) for (let cx = 0; cx < cols; cx++) {
      const key = cx + "," + cy;
      if (state.floorTiles[floor][key] === id) continue;
      if (state.floorTiles[floor][key]) {
        const old = state.floorTiles[floor][key];
        stock[old] = (stock[old] || 0) + 1;
      }
      state.floorTiles[floor][key] = id;
      stock[id] = Math.max(0, (stock[id] || 0) - 1);
    }
    addLog("第 " + (floor + 1) + " 层地面整片铺成了" + pack.name + "。", "good");
    toast("整层铺满：" + pack.name + "（覆盖 " + (cols * rows) + " 格）。", "gold", "sparkle");
    A.sfx("complete");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function openRoomCatalogModal() { openBuildShopModal("room"); }



  function openDecorCatalogModal() {
    const floor = state.currentFloor || 0;
    const stock = state.decor[floor] || [];
    const cards = D.DECOR_ITEMS.map(function (item) {
      const can = canAfford(item.cost);
      return '<div class="catalog-card ' + (can ? "" : "locked") + '">' +
        '<div class="catalog-preview decor"><img src="' + (window.CastleScene && window.CastleScene.decorThumb ? window.CastleScene.decorThumb(item.id) : I.icon(item.icon)) + '" alt=""></div>' +
        '<div class="catalog-copy"><b>' + item.name + '</b><span>' + item.desc + "</span>" +
        '<em>' + costHTML(item.cost, true) + "</em></div>" +
        '<button class="btn btn-gold btn-small" data-action="place-decor-start" data-type="' + item.id + '"' + (can ? "" : " disabled") + ">购买并摆放</button></div>";
    }).join("");
    openModal(
      modalHead("sparkle", "扩建层 · 装饰商店", "买一件，摆一件", "已摆 " + stock.length + " 件 · 只属于本层") +
      '<div class="modal-body"><div class="catalog-grid">' + cards + "</div>" +
      '<div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">关闭</button></div></div>',
      { className: "modal-catalog" }
    );
  }

  function openTileShopModal() {
    const floor = state.currentFloor || 0;
    const stock = tileStockOf(floor);
    const rows = D.TILE_PACKS.map(function (pack) {
      const owned = stock[pack.id] || 0;
      const can = canAfford(pack.cost);
      return '<div class="tile-row">' +
        '<img class="tile-thumb" src="' + (window.CastleScene && window.CastleScene.tileThumb ? window.CastleScene.tileThumb(pack.id) : "") + '" alt="">' +
        '<div class="tile-copy"><b>' + pack.name + '</b><span>' + pack.desc + '</span>' +
        '<em>每包 ' + pack.count + ' 块 · 仓库已有 ' + owned + ' 块</em></div>' +
        '<div class="tile-actions"><span class="tile-price">' + pack.cost.gold + ' 金</span>' +
        '<button class="btn btn-wood btn-small" data-action="buy-tile" data-id="' + pack.id + '"' + (can ? "" : " disabled") + '>买一包</button>' +
        '<button class="btn btn-gold btn-small" data-action="brush-tile" data-id="' + pack.id + '">铺这种</button>' +
        '</div></div>';
    }).join("");
    openModal(
      modalHead("sparkle", "扩建层 · 地砖", "按块铺满这一层", "买一包 20 块，选「铺这种」后点击地面逐块铺设。") +
      '<div class="modal-body"><div class="tile-list">' + rows + "</div>" +
      '<div class="modal-actions"><span class="modal-note">已铺 ' + Object.keys(state.floorTiles[floor] || {}).length + " 块</span>" +
      '<button class="btn btn-primary" data-action="close-modal">关闭</button></div></div>',
      { className: "modal-tiles" }
    );
  }

  function floorUnlockCost(nextIndex) {
    const n = Math.max(1, nextIndex || 1);
    return {
      gold: 620 + (n - 1) * 380,
      wood: 80 + (n - 1) * 40,
      stone: 60 + (n - 1) * 30
    };
  }

  function canBuyNextFloor() {
    return state && state.expansionUnlocked && state.currentFloor + 1 >= state.expansionFloorCount && state.expansionFloorCount < D.MAX_FLOORS;
  }

  function openFloorPurchaseModal() {
    if (!state.expansionUnlocked) return;
    if (state.currentFloor + 1 < state.expansionFloorCount) { goDownstairs(); return; }
    if (state.expansionFloorCount >= D.MAX_FLOORS) { toast("已经到了最底层。", "neutral", "lock"); return; }
    const nextIndex = state.expansionFloorCount;
    const cost = floorUnlockCost(nextIndex);
    const afford = canAfford(cost);
    openModal(
      modalHead("sparkle", "扩建层 · 新楼层", "开辟第 " + (nextIndex + 1) + " 层", "扩建层需要花钱修缮，不再随房间数量自动开放。") +
      '<div class="modal-body"><div class="confirm-list">' +
      '<div><span>当前楼层</span><b>第 ' + (state.currentFloor + 1) + ' 层</b></div>' +
      '<div><span>已开放</span><b>' + state.expansionFloorCount + ' 层</b></div>' +
      '<div><span>开拓费用</span><b>' + costShort(cost) + '</b></div></div>' +
      '<div class="modal-actions"><span class="modal-note">' + (afford ? "购买后可直接下去，也可以留在本层继续布置。" : "材料不足：" + missingCostsText(cost)) + '</span>' +
      '<button class="btn btn-ghost" data-action="close-modal">取消</button>' +
      '<button class="btn btn-gold" data-action="buy-floor-confirm" data-index="' + nextIndex + '"' + (afford ? "" : " disabled") + '>购买第 ' + (nextIndex + 1) + ' 层</button></div></div>'
    );
  }

  function buyNextFloor(index) {
    if (!state.expansionUnlocked) return;
    const nextIndex = Math.max(0, Number(index) || state.expansionFloorCount);
    if (nextIndex !== state.expansionFloorCount) { openFloorPurchaseModal(); return; }
    if (nextIndex >= D.MAX_FLOORS) { toast("已经到了最底层。", "neutral", "lock"); return; }
    const cost = floorUnlockCost(nextIndex);
    if (!canAfford(cost)) { toast("材料不够，还差：" + missingCostsText(cost), "bad", "coin"); return; }
    payCost(cost);
    state.expansionFloorCount = nextIndex + 1;
    if (!state.expansionFloors[nextIndex]) state.expansionFloors[nextIndex] = {};
    if (!state.decor[nextIndex]) state.decor[nextIndex] = [];
    if (!state.floorTiles[nextIndex]) state.floorTiles[nextIndex] = {};
    if (!state.tileStock[nextIndex]) state.tileStock[nextIndex] = {};
    addLog("花 " + costShort(cost) + " 开辟了第 " + (nextIndex + 1) + " 层。", "good");
    teach("floor", "开辟新楼层", "新楼层是空的：先买房、再放装饰。地板按层单独购买，记得在工坊地砖页切换。");
    toast("第 " + (nextIndex + 1) + " 层已开放，可以下去布置了。", "gold", "sparkle");
    A.sfx("complete");
    closeModal(true);
    renderAll(true);
    saveState();
  }

  function ensureFloorProgression() {
    // 楼层改为花钱购买，不再自动解锁
  }
  function renderExpansionBuildTab() {
    ensureFloorProgression(false);
    const floor = state.currentFloor || 0;
    const built = floorRoomCount(floor);
    const fac = floorFacilities(floor);
    const defense = defenseValue();
    const need = requiredSoldiers();
    const soldiers = classCount("soldier");
    const guests = guestsOnFloor(floor);
    const missing = [];
    if (fac.rooms > 0 && !fac.toilet) missing.push("缺厕所");
    if (fac.rooms > 0 && !fac.dining) missing.push("缺餐厅");
    if (need > 0 && soldiers < need) missing.push("缺士兵 " + soldiers + "/" + need);
    if (countResidents() > 0 && missionaryCount() === 0) missing.push("缺传教士");

    let html = sectionHead("第 " + (floor + 1) + " 层", built + " / " + D.FLOOR_GRID.maxRooms + " 房");
    html += '<div class="floor-compact-stats">' +
      '<div class="floor-stat"><span>床位</span><b>' + guests.length + " / " + floorBeds(floor) + "</b></div>" +
      '<div class="floor-stat"><span>传教</span><b>' + classCount("missionary") + "</b></div></div>";
    if (missing.length) html += '<div class="floor-warning">' + missing.join(" · ") + "</div>";
    html += '<div class="floor-actions"><button class="btn btn-gold btn-small" data-action="recruit-open"><img src="' + I.icon("people") + '" alt="">招募客人</button>' +
      '<button class="btn btn-gold btn-small" data-action="open-warehouse">仓库 ' + (state.warehouseRooms || []).length + '</button>' +
      '<span class="floor-guest-line">居民 ' + classCountOnFloor(floor, "resident") + " · 兵 " + classCountOnFloor(floor, "soldier") + " · 臣 " + classCountOnFloor(floor, "minister") + " · 传 " + classCountOnFloor(floor, "missionary") + " · 农 " + classCountOnFloor(floor, "farmer") + " · 厨 " + classCountOnFloor(floor, "cook") + "</span></div>";

    // 已建房间
    const rooms = floorRoomList(floor);
    html += '<button class="section-toggle' + (ui.sections.rooms ? " collapsed" : "") + '" data-action="toggle-section" data-section="rooms"><span>本层房间</span><em>' + rooms.length + ' 间 · 点击管理</em></button>';
    if (!ui.sections.rooms && rooms.length) {
      html += '<div class="room-chip-list">' + rooms.map(function (room) {
        const type = roomTypeOf(room);
        if (!type) return "";
        return '<button class="room-chip" data-hover-room="' + room.id + '" data-action="room-manage" data-room="' + room.id + '">' +
          '<span class="room-chip-size ' + type.size + '">' + type.size + '</span>' +
          '<b>' + type.name + '</b><em>Lv.' + roomLevel(room) + '</em></button>';
      }).join("") + "</div>";
    } else if (!ui.sections.rooms) {
      html += '<div class="floor-warning" style="background:#f1e6cd;border-color:#c2a678;color:#7a5c39">这一层还空着，从下面的房间商店买一间放上去。</div>';
    }

    const decors = state.decor[floor] || [];
    if (decors.length) {
      html += '<button class="section-toggle' + (ui.sections.decor ? " collapsed" : "") + '" data-action="toggle-section" data-section="decor"><span>已摆装饰</span><em>' + decors.length + ' 件</em></button>';
    }
    if (decors.length && !ui.sections.decor) {
      html += '<div class="decor-placed-list">' + decors.map(function (d) {
        const item = D.DECOR_ITEMS.filter(function (i) { return i.id === d.type; })[0];
        return '<button class="decor-placed" data-action="decor-remove" data-decor="' + d.id + '" title="装修模式中可拖动；点击这里移除">' + (item ? item.name : d.type) + " ×</button>";
      }).join("") + "</div>";
    }
    return html;
  }
  function openRecruitModal() {
    const floor = state.currentFloor || 0;
    const rows = D.GUEST_CLASSES.map(function (klass) {
      const met = requirementsMet(floor, klass);
      const unlocked = classUnlockMet(klass);
      const beds = floorFreeBeds(floor);
      const afford = canAfford(klass.cost);
      const enabled = met && unlocked && beds > 0 && afford;
      return '<div class="recruit-row ' + (enabled ? "ready" : "locked") + '">' +
        '<img class="recruit-portrait" src="' + I.guestPortrait(klass.id, 0) + '" alt="">' +
        '<div class="recruit-copy"><b>' + klass.name + '</b><span>' + klass.effectShort + (unlocked ? "" : " · " + classUnlockText(klass)) + "</span>" +
        '<div class="guest-req-row">' + guestRequirementHTML(klass, floor) + "</div></div>" +
        '<div class="recruit-action"><span class="guest-cost">' + costHTML(klass.cost, true) + "</span>" +
        '<button class="btn btn-gold btn-small" data-action="recruit-guest" data-class="' + klass.id + '"' + (enabled ? "" : " disabled") + ">招募</button></div></div>";
    }).join("");
    openModal(
      modalHead("people", "扩建层 · 第 " + (floor + 1) + " 层", "招募客人", "房间条件按本层计算；每位客人占 1 个床位。") +
      '<div class="modal-body"><div class="recruit-summary">床位 ' + guestsOnFloor(floor).length + " / " + floorBeds(floor) + " · 防御 " + defenseValue() + " · 士兵 " + classCount("soldier") + "/" + requiredSoldiers() + "</div>" +
      '<div class="recruit-list">' + rows + "</div>" +
      '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">关闭</button></div></div>'
    );
  }

  function goDownstairs() {
    if (!state.expansionUnlocked || state.view !== "expansion") return;
    const next = state.currentFloor + 1;
    if (next < state.expansionFloorCount) {
      state.currentFloor = next;
      renderAll(true);
      saveState();
      A.sfx("page");
      return;
    }
    openFloorPurchaseModal();
  }
  function renderFloorSwitch() {
    const el = $("#floorStrip");
    if (!el) return;
    const active = state && state.view === "expansion" && state.expansionUnlocked;
    if (active) ensureFloorProgression(false);
    el.hidden = !active;
    if (!active) { el.innerHTML = ""; return; }
    const floor = state.currentFloor || 0;
    let html = '<span class="floor-strip-label">楼层</span>';
    html += '<span class="floor-strip-stats">' +
      "<span>房间 <b>" + floorRoomCount(floor) + "/" + D.FLOOR_GRID.maxRooms + "</b></span>" +
      "<span>床位 <b>" + guestsOnFloor(floor).length + "/" + floorBeds(floor) + "</b></span>" +
      "<span>防御 <b>" + defenseValue() + "</b> · 兵 <b>" + classCount("soldier") + "/" + requiredSoldiers() + "</b></span>" +
      "<span>传教 <b>" + classCount("missionary") + "</b></span></span>";
    html += '<span class="floor-btn-row">';
    for (let i = 0; i < state.expansionFloorCount; i++) {
      html += '<button class="floor-btn' + (i === state.currentFloor ? " active" : "") + '" data-action="floor" data-floor="' + i + '">F' + (i + 1) + "</button>";
    }
    if (state.currentFloor + 1 >= state.expansionFloorCount && state.expansionFloorCount < D.MAX_FLOORS) {
      html += '<button class="floor-btn floor-buy" data-action="buy-floor">+ 购买下一层</button>';
    }
    html += "</span>";
    el.innerHTML = html;
    const activeFloorBtn = el.querySelector(".floor-btn.active");
    const row = el.querySelector(".floor-btn-row");
    if (activeFloorBtn && row) row.scrollLeft = Math.max(0, activeFloorBtn.offsetLeft - row.clientWidth / 2);
  }

  const PREFS_KEY = "castle-story-prefs-v1";

  function savePrefs() {
    safeStorageSet(PREFS_KEY, JSON.stringify({ sidebarCollapsed: !!ui.sidebarCollapsed, ledgerWidth: ui.ledgerWidth || 0, sections: ui.sections }));
  }

  function loadPrefs() {
    try {
      const raw = safeStorageGet(PREFS_KEY);
      if (!raw) return null;
      const p = JSON.parse(raw);
      return p && typeof p === "object" ? p : null;
    } catch (e) { return null; }
  }

  function applyLedgerWidth(w) {
    const width = Math.max(280, Math.min(560, Math.round(Number(w) || 0)));
    if (!width) return;
    ui.ledgerWidth = width;
    document.documentElement.style.setProperty("--ledger-w", width + "px");
    window.dispatchEvent(new Event("resize"));
  }

  function updateLedgerScrim() {
    const scrim = $("#ledgerScrim");
    if (!scrim) return;
    const drawer = isDrawerMode();
    const show = drawer && started && !ui.sidebarCollapsed;
    scrim.hidden = !show;
    scrim.classList.toggle("show", show);
  }

  function setSidebarCollapsed(collapsed) {
    ui.sidebarCollapsed = !!collapsed;
    updateLedgerScrim();
    const game = $(".game");
    const collapse = $("#ledgerCollapse");
    const expand = $("#ledgerExpand");
    if (game) game.classList.toggle("sidebar-collapsed", ui.sidebarCollapsed);
    if (expand) { expand.hidden = !ui.sidebarCollapsed; expand.title = "展开账房（Ctrl/⌘+B）"; expand.setAttribute("aria-expanded", String(!ui.sidebarCollapsed)); }
    if (collapse) { collapse.title = "收起账房（Ctrl/⌘+B）"; collapse.setAttribute("aria-expanded", String(!ui.sidebarCollapsed)); }
    document.body.classList.toggle("drawer-open", isDrawerMode() && !ui.sidebarCollapsed);
    if (ui.ready) savePrefs();
    window.dispatchEvent(new Event("resize"));
  }

  function renderShopsSection() {
    refreshShopUnlocks();
    const anyUnlocked = D.SHOPS.some(function (s) { return state.shops[s.id].status !== "locked"; });
    if (!anyUnlocked) return "";
    const builtShops = D.SHOPS.filter(function (s) { return state.shops[s.id].status === "built"; });
    const built = builtShops.length;
    const shopIncome = builtShops.reduce(function (n, s) { return n + (s.income || 0) * shopLevelScale(s.id); }, 0) * 60;
    const resBonus = builtShops.reduce(function (n, s) { return n + (s.residentBonus || 0) * shopLevelScale(s.id); }, 0);
    const prodBonus = builtShops.reduce(function (n, s) { return n + (s.productionBonus || 0) * shopLevelScale(s.id); }, 0);
    let html = '<div class="shop-section-head"><b>庭院商铺</b><span>' + built + " / " + D.SHOPS.length + " 营业中</span></div>";
    html += '<div class="shop-income-summary">' +
      '<div><span>金币收入</span><b>+' + shopIncome.toFixed(1) + "/分</b></div>" +
      '<div><span>居民收入</span><b>+' + Math.round(resBonus * 100) + "%</b></div>" +
      '<div><span>生产效率</span><b>+' + Math.round(prodBonus * 100) + "%</b></div>" +
      "<div><span>每日食物</span><b>-" + built + "</b></div></div>";
    D.SHOPS.forEach(function (shop) {
      const st = state.shops[shop.id];
      const affordable = canAfford(shop.cost);
      let action;
      let status;
      if (st.status === "built") {
        status = '<b>营业中</b> · 金币 +' + (shop.income * 60).toFixed(1) + '/分' +
          (shop.residentBonus ? " · 居民收入 +" + Math.round(shop.residentBonus * 100) + "%" : "") +
          (shop.productionBonus ? " · 生产 +" + Math.round(shop.productionBonus * 100) + "%" : "") +
          " · 每天消耗 1 食物";
        action = '<span class="shop-open">营业中</span>';
      } else if (st.status === "available") {
        status = "开业后金币 +" + (shop.income * 60).toFixed(1) + "/分" +
          (shop.residentBonus ? " · 居民收入 +" + Math.round(shop.residentBonus * 100) + "%" : "") +
          " · 每天消耗 1 食物";
        action = '<button class="btn btn-gold btn-small" data-action="shop-build" data-id="' + shop.id + '">开业</button>';
      } else {
        status = shop.unlockText;
        action = '<button class="btn btn-ghost btn-small" disabled>未开放</button>';
      }
      html += '<article class="shop-card ' + st.status + '">' +
        '<div class="shop-icon"><img src="' + I.buildingIcon(shop.icon) + '" alt=""></div>' +
        '<div class="shop-copy"><div class="shop-name">' + shop.name + '<span class="chip gold">商铺</span></div>' +
        '<div class="shop-desc">' + shop.desc + "</div>" +
        '<div class="shop-status">' + status + "</div>" +
        (st.status === "available" ? '<div class="cost-row">' + costHTML(shop.cost, true) + "</div>" : "") +
        '</div><div class="shop-action">' + action + "</div></article>";
    });
    return html;
  }

  function outputRateText(b) {
    if (!b.output || !Object.keys(b.output).length) return b.effect || "特殊效果";
    const eff = efficiencyInfo();
    const parts = Object.keys(b.output).map(function (k) {
      const mult = eff.multiplier * outputMultiplier(b) * (b.id === "farm" && state.weather === "rain" ? 1.25 : 1);
      return D.RESOURCES[k].name + " +" + (b.output[k] * mult * 60).toFixed(1) + "/分";
    });
    return parts.join(" · ") + " · Lv." + buildingLevel(b.id) + (b.effect ? " · " + b.effect : "");
  }

  function renderPeopleTab() {
    const eff = efficiencyInfo();
    const residents = countResidents();
    const capacity = residentCapacity();
    const kitchen = state.buildings.kitchen.status === "built";
    const shopUpkeep = D.SHOPS.filter(function (sh) { return state.shops[sh.id].status === "built"; }).length + landShopBuiltCount();
    const menuFood = menuUpkeep();
    const upkeep = Math.max(0, residents - kitchenFoodReduction()) + shopUpkeep + menuFood;
    const fed = state.lastMeal.fed !== false;
    const target = currentGuideTarget();
    const income = residentGoldRate() * 60;
    let html = sectionHead("居民与口粮", residents + " / " + capacity + " 空间");
    html += '<div class="people-summary">' +
      '<div class="summary-main"><img src="' + I.icon("people") + '" alt=""><div><b>' + residents + " 位居民</b><span>每天需要 " + upkeep + " 份食物 · 居民收入 +" + income.toFixed(1) + " 金/分</span></div></div>" +
      '<div class="summary-grid">' +
      '<div class="summary-box"><span>生产效率</span><b>' + (eff.percent >= 0 ? "+" : "") + eff.percent + "%</b></div>" +
      '<div class="summary-box"><span>早餐状态</span><b class="' + (fed ? "text-good" : "text-bad") + '">' + (fed ? "吃饱了" : "饿肚子") + "</b></div>" +
      '<div class="summary-box"><span>床位空间</span><b>' + residents + " / " + capacity + "</b></div>" +
      '<div class="summary-box"><span>菜单倍率</span><b>×' + menuMultiplier().toFixed(2) + "</b></div>" +
      '<div class="summary-box"><span>居民满意度</span><b class="' + (eff.satisfaction.score >= 55 ? "text-good" : "text-bad") + '">' + eff.satisfaction.score + " · " + eff.satisfaction.mood + "</b></div>" +
      "</div>" +
      '<div class="satisfaction-bar"><i style="width:' + eff.satisfaction.score + '%"></i></div>' +
      '<div class="satisfaction-reasons">' + eff.satisfaction.reasons.map(function (r) {
        return '<span class="' + (r.good ? "good" : "bad") + '">' + r.label + (r.value ? " " + (r.value > 0 ? "+" : "") + r.value : "") + (r.detail ? "：" + r.detail : "") + "</span>";
      }).join("") + "</div>" +
      '<div class="summary-note">' + (kitchen ? "厨房在运作：每日口粮 -" + kitchenFoodReduction() + "。" : "修复厨房后，每日口粮会减少 1 份。") +
      (shopUpkeep ? " 商铺每天额外消耗 " + shopUpkeep + " 份食物。" : "") +
      (menuFood ? " 已购菜品每天额外消耗 " + menuFood + " 份食物。" : "") +
      " 每名居民都会增加生产效率和金币收入。" + (state.expansionUnlocked ? " 扩建层可以建造客房，增加床位。" : " 修复所有房间后会开放扩建层。") +
      " 当前城堡 Lv." + castleLevelInfo().level + " · 威望 " + castleLevelInfo().prestige + "。" +
      '<div class="defense-line">防御 ' + defenseValue() + " · 士兵 " + classCount("soldier") + " / 需要 " + requiredSoldiers() +
      " · 传教士 " + classCount("missionary") + (classCount("missionary") === 0 && countResidents() > 0 ? "（居民产能 -20%）" : "") + "</div>" +
      "</div></div>";

    const hired = D.WORKERS.filter(function (w) { return state.workers[w.id].hired; });
    if (hired.length) {
      html += sectionHead("已在城堡里的人", "自动工作");
      hired.forEach(function (w) {
        const area = BUILDING_MAP[w.area];
        html += '<article class="resident-row" data-worker-card="' + w.id + '">' +
          '<div class="resident-row-portrait"><img src="' + I.portraitFor(w) + '" alt=""></div>' +
          '<div class="resident-row-main"><div class="resident-row-head"><b>' + w.name + "</b><span>" + w.roleName + "</span>" +
          '<em>' + Math.round(w.bonus * 100) + "% 加成</em></div>" +
          '<div class="resident-row-job">' + (area ? area.name : "城堡大厅") + " · 自动工作中</div>" +
          '<div class="resident-row-trait">' + w.traitName + " · " + w.traitDesc + "</div>" +
          "</div></article>";
      });
    }

    if (state.genericResidents.length) {
      html += sectionHead("城堡里的客人", state.genericResidents.length + " 人 · 在各自区域活动");
      state.genericResidents.forEach(function (r) {
        const klass = guestClass(r.klass || "resident");
        const perMin = (guestIncome(r) * menuMultiplier() * (1 + shopBonuses().residentBonus + expansionBonuses().residentBonus) * (fed ? 1.1 : 0.7) * missionaryPenalty() * 60).toFixed(1);
        const effect = klass.id === "soldier" ? "防御 +" + klass.defense
          : klass.id === "minister" ? "生产 +" + Math.round(klass.productionBonus * 100) + "%"
          : klass.id === "missionary" ? "维持居民产能 · 满意 +" + klass.satisfaction
          : "金币收入";
        html += '<article class="resident-row masked-row">' +
          '<div class="resident-row-portrait mask"><img src="' + guestPortraitFor(r) + '" alt=""></div>' +
          '<div class="resident-row-main"><div class="resident-row-head"><b>' + r.name + "</b><span>" + klass.name + ' · F' + ((r.floor || 0) + 1) + '</span><em class="mask-tag">' + effect + " · +" + perMin + '金/分</em></div>' +
          '<div class="resident-row-job">在第 ' + ((r.floor || 0) + 1) + ' 层活动 · 每天吃 1 份食物</div>' +
          '<div class="resident-row-trait">' + klass.trait + "</div>" +
          "</div></article>";
      });
    }

    if (state.expansionUnlocked) {
      html += sectionHead("招募客人", "按房间配比配置");
      html += '<div class="invite-card"><div class="invite-copy"><b>扩建层招募</b><span>居民 +收入、士兵 +防御、大臣 +生产、传教士维持产能。每位客人的招募条件按“所在楼层”的房间计算。</span>' +
        '<div class="invite-space">居民 ' + classCount("resident") + " · 士兵 " + classCount("soldier") + " · 大臣 " + classCount("minister") + " · 传教士 " + classCount("missionary") + "</div></div>" +
        '<button class="btn btn-gold" data-action="go-recruit"><img src="' + I.icon("people") + '" alt="">去扩建层</button></div>';
    } else {
      html += '<div class="invite-card locked-invite"><div class="invite-copy"><b>扩建层尚未开放</b><span>修复城堡全部房间后，解锁扩建层、房间配比与四类客人。</span></div></div>';
    }

    const outdoor = D.WORKERS.filter(function (w) { return w.scene === "outdoor" && !state.workers[w.id].hired; });
    if (outdoor.length) {
      html += sectionHead("还在城门口等待", "雇佣后解锁建筑");
      outdoor.forEach(function (w) {
        const area = BUILDING_MAP[w.area];
        const isTarget = target === "worker:" + w.id;
        html += '<article class="card worker-card' + (isTarget ? " is-target" : "") + '" data-worker-card="' + w.id + '">' +
          '<div class="card-icon portrait"><img src="' + I.portraitFor(w) + '" alt=""></div>' +
          '<div class="card-main"><div class="card-title-row"><h3 class="card-title">' + w.name + "</h3>" +
          '<span class="chip">' + w.roleName + '</span><span class="chip green">解锁 · ' + area.name + "</span></div>" +
          '<div class="card-quirk">' + w.quirk + "</div>" +
          '<div class="card-trait-line">' + w.traitName + " · " + w.traitDesc + "</div>" +
          '<div class="card-actions"><span class="card-status">每天吃 1 份食物</span>' +
          '<button class="btn btn-gold" data-action="hire" data-id="' + w.id + '"><img src="' + I.icon("coin") + '" alt="">' + w.hireCost + "</button></div>" +
          "</div></article>";
      });
    }

    const relRows = [];
    Object.keys(state.relations || {}).forEach(function (key) {
      const rel = state.relations[key];
      if (!rel || rel.status === "neutral") return;
      const ids = key.split("|").map(Number);
      const a = state.genericResidents.filter(function (r) { return r.id === ids[0]; })[0];
      const b = state.genericResidents.filter(function (r) { return r.id === ids[1]; })[0];
      if (!a || !b) return;
      relRows.push({ a: a, b: b, rel: rel });
    });
    relRows.sort(function (x, y) { return Math.abs(y.rel.affinity) - Math.abs(x.rel.affinity); });
    if (relRows.length) {
      html += sectionHead("城堡关系", relRows.length + " 对");
      html += '<div class="relation-list">' + relRows.slice(0, 6).map(function (row) {
        const kind = row.rel.status;
        return '<div class="relation-row ' + kind + '">' +
          '<img src="' + guestPortraitFor(row.a) + '" alt="">' +
          '<span class="relation-symbol">' + (kind === "love" ? "♥" : kind === "rival" ? "✕" : "·") + "</span>" +
          '<img src="' + guestPortraitFor(row.b) + '" alt="">' +
          '<div class="relation-copy"><b>' + row.a.name + " / " + row.b.name + "</b>" +
          '<span>' + relationLabel(kind) + " · 好感 " + (row.rel.affinity > 0 ? "+" : "") + row.rel.affinity + "</span></div></div>";
      }).join("") + "</div>";
    }

    const indoorLocked = D.WORKERS.filter(function (w) { return w.scene === "indoor" && !state.workers[w.id].hired; });
    if (indoorLocked.length) {
      html += sectionHead("城堡内的新面孔", "修复房间后加入");
      indoorLocked.forEach(function (w) {
        const area = BUILDING_MAP[w.area];
        html += '<article class="resident-row locked-row">' +
          '<div class="resident-row-portrait dim"><img src="' + I.portraitFor(w) + '" alt=""></div>' +
          '<div class="resident-row-main"><div class="resident-row-head"><b>???</b><span>' + w.roleName + '</span><em class="locked-tag">未结识</em></div>' +
          '<div class="resident-row-job">修复「' + area.name + "」后加入</div>" +
          '<div class="resident-row-trait">会为全城提供 +' + Math.round(w.bonus * 100) + "% 生产效率和金币收入</div>" +
          "</div></article>";
      });
    }
    return html;
  }

  function renderJournalTab() {
    let html = sectionHead((state.castleName || "风息堡") + "手记", "第 " + state.day + " 天");
    html += '<div class="journal-block"><div class="journal-title"><img src="' + I.icon("crest") + '" alt="">复兴进度</div>' +
      '<div class="journal-stats">' +
      '<div class="stat-box"><span>修复区域</span><b>' + D.countBuilt(state) + " / " + D.COMPLETION_TOTAL + "</b></div>" +
      '<div class="stat-box"><span>居民 / 空间</span><b>' + countResidents() + " / " + residentCapacity() + "</b></div>" +
      '<div class="stat-box"><span>菜单 / 商铺</span><b>' + state.menus.length + " / " + D.SHOPS.filter(function (x) { return state.shops[x.id].status === "built"; }).length + "</b></div>" +
      '<div class="stat-box"><span>城堡等级</span><b>Lv.' + castleLevelInfo().level + "</b></div>" +
      '<div class="stat-box"><span>累计卖货</span><b>' + (state.stats.soldWood + state.stats.soldStone + state.stats.soldFood) + "</b></div>" +
      "</div></div>";
    html += '<div class="journal-block"><div class="journal-title"><img src="' + I.icon("scroll") + '" alt="">目标清单</div><div class="guide-list">';
    D.GUIDE.forEach(function (step, i) {
      let cls = "guide-item";
      if (i < state.guideIndex) cls += " done";
      if (i === state.guideIndex) cls += " current";
      html += '<div class="' + cls + '"><span class="guide-index">' + (i < state.guideIndex ? "已" : (i + 1)) + "</span>" +
        "<div><b>" + step.title + "</b><span>" + (i < state.guideIndex ? "已完成" : i === state.guideIndex ? "下一步" : "等待解锁") + "</span></div></div>";
    });
    html += "</div></div>";
    html += '<div class="journal-block"><div class="journal-title"><img src="' + I.icon("book") + '" alt="">最近发生</div><div class="log-list">' +
      state.log.slice(-10).reverse().map(function (l) {
        return '<div class="log-entry ' + (l.kind || "") + '"><span class="log-day">D' + l.day + '</span><span>' + escapeHTML(l.text) + "</span></div>";
      }).join("") + "</div></div>";
    return html;
  }

  /* =========================================================
     室内热点
     ========================================================= */
  function renderSceneHotspots() {
    const layer = $("#interiorHotspots");
    if (!layer) return;
    if (ui.decorMode) { layer.hidden = true; layer.innerHTML = ""; return; }
    if (state && state.view === "indoor") { renderInteriorHotspots(); return; }
    if (state && state.view === "expansion") { renderExpansionHotspots(); return; }
    if (state && state.view === "land") { renderLandHotspots(); return; }
    if (state && state.view === "outdoor") {
      layer.hidden = false;
      layer.innerHTML = '<button class="gate-hotspot' + (state.interiorUnlocked ? "" : " locked") + '" data-action="enter-castle"><span>' + (state.interiorUnlocked ? "进入城堡" : "城堡未开放") + '</span></button>' +
        '<button class="territory-arrow right" data-action="territory-to" data-view="land">领地 →</button>';
      return;
    }
    layer.hidden = true;
    layer.innerHTML = "";
  }

  function renderInteriorHotspots() {
    const layer = $("#interiorHotspots");
    if (!layer) return;
    const active = state && state.view === "indoor" && state.interiorUnlocked;
    layer.hidden = !active;
    if (!active) { layer.innerHTML = ""; return; }
    const rooms = D.BUILDINGS.filter(function (b) { return b.scene === "indoor"; });
    const target = currentGuideTarget();
    layer.innerHTML = rooms.map(function (b) {
      const bs = state.buildings[b.id];
      const r = b.rect;
      const style = "left:" + (r.x / 720 * 100) + "%;top:" + (r.y / 405 * 100) + "%;width:" + (r.w / 720 * 100) + "%;height:" + (r.h / 405 * 100) + "%;";
      let plaque = "";
      if (bs.status === "built") {
        const w = b.worker ? WORKER_MAP[b.worker] : null;
        plaque = '<span class="room-plaque built"><img src="' + (w ? I.portraitFor(w) : I.icon("crest")) + '" alt="">' +
          '<span><b>' + b.name + '</b><em>' + (w ? w.name + " · 已入住" : "已修复") + " · Lv." + buildingLevel(b.id) + "</em></span></span>";
      } else if (bs.status === "building") {
        plaque = '<span class="room-plaque building"><b>' + b.name + '</b><em>修复中 ' + Math.floor(bs.progress * 100) + "%</em></span>";
      } else if (bs.status === "available") {
        plaque = '<span class="room-plaque available"><b>' + b.name + '</b><em>点击查看 · 可修复</em></span>';
      } else {
        plaque = '<span class="room-plaque locked"><img src="' + I.icon("lock") + '" alt=""><b>' + b.name + "</b><em>" + (b.id === "chapel" ? "修复四个房间后开放" : "未开放") + "</em></span>";
      }
      return '<button class="room-hotspot ' + bs.status + (target === "area:" + b.id ? " is-target" : "") + '" style="' + style + '" data-action="room" data-id="' + b.id + '" aria-label="' + b.name + '">' + plaque + "</button>";
    }).join("");
  }

  function renderLandHotspots() {
    const layer = $("#interiorHotspots");
    if (!layer) return;
    if (!state || state.view !== "land") { layer.hidden = true; layer.innerHTML = ""; return; }
    layer.hidden = false;
    layer.innerHTML = state.land.plots.map(function (plot, i) {
      const r = D.LAND_PLOT_RECTS[i];
      const style = "left:" + (r.x / 720 * 100) + "%;top:" + (r.y / 405 * 100) + "%;width:" + (r.w / 720 * 100) + "%;height:" + (r.h / 405 * 100) + "%;";
      const label = !plot.unlocked ? "开垦" : !plot.crop ? "播种" : plot.ready ? "收获" : "田 " + (i + 1);
      return '<button class="land-hotspot ' + (!plot.unlocked ? "locked" : plot.ready ? "ready" : "") + '" style="' + style + '" data-action="land-plot" data-plot="' + i + '" title="田 ' + (i + 1) + '"><span>' + label + "</span></button>";
    }).join("") + D.LAND_SHOP_RECTS.map(function (r, i) {
      const built = state.land.shops && state.land.shops[i];
      return '<button class="land-hotspot shop" style="left:' + (r.x / 720 * 100) + '%;top:' + (r.y / 405 * 100) + '%;width:' + (r.w / 720 * 100) + '%;height:' + (r.h / 405 * 100) + '%;" data-action="land-shop" data-slot="' + i + '" title="领地商铺"><span>' + (built ? "营业中" : "建商铺") + "</span></button>";
    }).join("") + '<button class="territory-arrow left" data-action="territory-to" data-view="outdoor">← 庭院</button>';
  }

  /* =========================================================
     扩建层与面具居民
     ========================================================= */
  function expansionRoomInfo(slotId) {
    const room = currentFloorRooms()[slotId];
    if (!room) return null;
    return D.EXPANSION_ROOMS.filter(function (r) { return r.id === room.type; })[0] || null;
  }

  function expansionIcon(type) {
    if (!type) return I.icon("sparkle");
    if (["tavern","market","library","tower","chapel","lumber","farm","quarry"].indexOf(type.icon) >= 0) {
      return I.buildingIcon(type.icon);
    }
    return I.icon(type.icon);
  }

  function expansionRoomRefund(type) {
    return {
      wood: Math.floor((type.cost.wood || 0) * 0.5),
      stone: Math.floor((type.cost.stone || 0) * 0.5),
      gold: Math.floor((type.cost.gold || 0) * 0.5)
    };
  }

  function openDemolishConfirm(slotId) {
    const room = currentFloorRooms()[slotId];
    if (!room) return;
    const type = D.EXPANSION_ROOMS.filter(function (r) { return r.id === room.type; })[0];
    if (!type) return;
    const floor = state.currentFloor;
    const remainingTypes = {};
    floorRoomList(floor).forEach(function (r) {
      if (r.id !== slotId) remainingTypes[r.type] = true;
    });
    const willLeave = guestsOnFloor(floor).filter(function (g) {
      const klass = guestClass(g.klass || "resident");
      return !klass.requirements.every(function (req) { return !!remainingTypes[req]; });
    });
    const bedsAfter = floorRoomsDetailed(floor).reduce(function (n, e) {
      return n + (e.slot.id === slotId ? 0 : roomCapacity(e.type, e.room));
    }, 0);
    const excess = Math.max(0, guestsOnFloor(floor).length - willLeave.length - bedsAfter);
    const refund = expansionRoomRefund(type);
    openModal(
      modalHead("hammer", "扩建层 · 拆除", "拆除「" + type.name + "」？", "会退还一半建造材料，但房间等级和装饰会消失。") +
      '<div class="modal-body"><div class="demolish-warning">' +
      (willLeave.length ? "<b>" + willLeave.length + " 位客人会因失去职业房间而离开。</b>" : "") +
      (excess > 0 ? "<b>还有 " + excess + " 位客人会因床位不足离开。</b>" : "") +
      (!willLeave.length && excess <= 0 ? "当前没有客人会因此离开。" : "") +
      "</div>" +
      '<div class="requirement"><img src="' + I.icon("coin") + '" alt="">拆除返还：' + costTextOnly(refund) + "</div>" +
      '<div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">保留房间</button>' +
      '<button class="btn btn-danger" data-action="demolish-confirm" data-slot="' + slotId + '">确认拆除</button></div></div>'
    );
  }

  function costShort(cost) {
    const names = { gold: "金", wood: "木", stone: "石", food: "食" };
    return RES_ORDER.filter(function (k) { return cost[k]; }).map(function (k) {
      return cost[k] + names[k];
    }).join("·") || "免费";
  }

  function costTextOnly(cost) {
    return RES_ORDER.filter(function (k) { return cost[k]; }).map(function (k) {
      return D.RESOURCES[k].name + " +" + cost[k];
    }).join(" · ") || "无";
  }

  function demolishExpansionRoom(slotId) {
    const rooms = currentFloorRooms();
    const room = rooms[slotId];
    if (!room) return;
    const type = D.EXPANSION_ROOMS.filter(function (r) { return r.id === room.type; })[0];
    if (!type) return;
    if (!state.warehouseRooms) state.warehouseRooms = [];
    state.warehouseRooms.push({ type: room.type, level: room.level || 1 });
    teach("warehouse", "拆下来的房间会进仓库", "拆除的房间会保留等级收进城堡仓库。点击工坊里的「仓库」或侧栏「仓库」按钮，就能把它免费放回任意楼层。地砖擦除或撤销后也会进仓库。");
    rooms[slotId] = null;
    const floor = state.currentFloor;
    // 先移除因职业房间缺失而不满足条件的客人
    const keep = [];
    const leaving = [];
    guestsOnFloor(floor).forEach(function (g) {
      const klass = guestClass(g.klass || "resident");
      const met = klass.requirements.every(function (req) { return floorHasType(floor, req); });
      if (met) keep.push(g); else leaving.push(g);
    });
    // 再按剩余床位移除多余客人
    let remaining = keep;
    const beds = floorBeds(floor);
    if (remaining.length > beds) {
      leaving = leaving.concat(remaining.slice(beds));
      remaining = remaining.slice(0, beds);
    }
    const keepIds = {};
    remaining.forEach(function (g) { keepIds[g.id] = true; });
    const leavingIds = {};
    leaving.forEach(function (g) { leavingIds[g.id] = true; });
    state.genericResidents = state.genericResidents.filter(function (g) {
      return !leavingIds[g.id] || (g.floor || 0) !== floor;
    });
    leaving.forEach(function (g) {
      addLog("拆除「" + type.name + "」后，「" + g.name + "」离开了城堡。", "bad");
    });
    addLog("第 " + (floor + 1) + " 层的「" + type.name + "」已收进仓库。", "info");
    toast("「" + type.name + "」已收进仓库。" + (leaving.length ? " " + leaving.length + " 位客人离开。" : ""), "good", "hammer");
    closeModal(true);
    ui.guideSig = "";
    renderAll(true);
    saveState();
  }

  function openExpansionRoomModal(roomId) {
    if (!state.expansionUnlocked) { toast("修复所有房间后，扩建层才会开放。", "bad", "lock"); return; }
    const room = currentFloorRooms()[roomId];
    if (!room) return;
    const type = roomTypeOf(room);
    if (!type) return;
    const lv = roomLevel(room);
    const cost = roomUpgradeCost(type, room);
    const afford = canAfford(cost);
    openModal(
      modalHead(type.icon, "扩建层 · 第 " + (state.currentFloor + 1) + " 层", type.name + " · Lv." + lv, type.size + " 尺寸房间") +
      '<div class="modal-body"><div class="room-preview-pair">' +
      '<div class="room-preview"><img src="' + (window.CastleScene && window.CastleScene.roomThumb ? window.CastleScene.roomThumb(type.id, lv) : "") + '" alt=""><span>当前 Lv.' + lv + '</span></div>' +
      (lv < 3 ? '<div class="room-preview next"><img src="' + (window.CastleScene && window.CastleScene.roomThumb ? window.CastleScene.roomThumb(type.id, lv + 1) : "") + '" alt=""><span>升级 Lv.' + (lv + 1) + '</span></div>' : "") +
      "</div>" +
      '<div class="upgrade-preview"><div><span>当前等级</span><b>Lv.' + lv + "</b></div><div><span>房间尺寸</span><b>" + type.size + "</b></div></div>" +
      '<div class="requirement"><img src="' + I.icon("sparkle") + '" alt="">' +
      "当前加成：床位 " + roomCapacity(type, room) +
      (type.residentBonus ? " · 居民收入 +" + Math.round(type.residentBonus * roomScale(room) * 100) + "%" : "") +
      (type.productionBonus ? " · 生产 +" + Math.round(type.productionBonus * roomScale(room) * 100) + "%" : "") +
      (type.foodBonus ? " · 食物 +" + Math.round(type.foodBonus * roomScale(room) * 100) + "%" : "") +
      (type.defense ? " · 防御 +" + (type.defense + (lv - 1) * 3) : "") +
      " · 满意度 +" + ((type.satisfaction || 0) + (lv - 1) * 2) + "</div>" +
      (lv < 3 ? '<div class="upgrade-next"><b>升级到 Lv.' + (lv + 1) + "</b><span>" + roomUpgradeEffect(type, room) + "</span>" +
        '<div class="cost-row">' + costHTML(cost, true) + "</div></div>" : '<div class="floor-full-note">这间房已达到 Lv.3 上限。</div>') +
      '<div class="modal-actions"><span class="modal-note">' + (lv < 3 && !afford ? "升级材料不足：" + missingCostsText(cost) : "") + "</span>" +
      '<button class="btn btn-ghost" data-action="close-modal">关闭</button>' +
      '<button class="btn btn-ghost" data-action="focus-room" data-room="' + roomId + '">场景定位</button>' +
      '<button class="btn btn-wood" data-action="move-room" data-room="' + roomId + '"><img src="' + I.icon("arrow") + '" alt="">移动位置</button>' +
      '<button class="btn btn-danger" data-action="demolish-open" data-room="' + roomId + '">拆除</button>' +
      (lv < 3 ? '<button class="btn btn-gold" data-action="upgrade-expansion" data-room="' + roomId + '"' + (afford ? "" : " disabled") + '><img src="' + I.icon("arrow") + '" alt="">升级房间</button>' : "") +
      "</div></div>"
    );
  }
  function guestPortraitFor(r) {
    const klass = guestClass(r.klass || "resident");
    if (klass.id === "resident") {
      const type = D.MASK_TYPES.filter(function (m) { return m.id === r.type; })[0] || D.MASK_TYPES[0];
      return I.maskedPortrait(type);
    }
    return I.guestPortrait(klass.id, r.variant || 0);
  }

  const SOCIAL_LINES = {
    resident: ["今天的汤不错。", "你看见我的钥匙了吗？", "井水比昨天凉。"],
    soldier: ["巡完这圈就换岗。", "墙头风大，别站太久。"],
    minister: ["账目又多了两页。", "这份契据要重抄。"],
    missionary: ["钟声快响了。", "愿今天平安。"],
    farmer: ["菜地该浇水了。", "今年的麦子不错。"],
    cook: ["面包快出炉了。", "谁来帮我搬面粉？"]
  };
  const LOVE_LINES = ["和你一起巡墙也不错。", "今晚一起看灯吗？", "你的面具很好看。", "这句话我只对你说。"];
  const FIGHT_LINES = ["你又把我的汤勺拿走了！", "别在走廊上跑！", "那是我的位置。", "上次的事我可没忘。"];

  function relationKey(a, b) {
    return [Number(a), Number(b)].sort(function (x, y) { return x - y; }).join("|");
  }

  function getRelation(a, b) {
    if (!state.relations) state.relations = {};
    const key = relationKey(a, b);
    if (!state.relations[key]) state.relations[key] = { affinity: 0, status: "neutral", lastDay: 0 };
    return state.relations[key];
  }

  function relationLabel(status) {
    return status === "love" ? "恋爱" : status === "rival" ? "不和" : status === "friend" ? "熟络" : "点头之交";
  }

  function pushBubble(id, text, tone, ms) {
    if (!window.__castleBubbles) window.__castleBubbles = [];
    window.__castleBubbles.push({ id: Number(id), text: text, tone: tone || "talk", until: Date.now() + (ms || 2800) });
    if (window.__castleBubbles.length > 10) window.__castleBubbles.splice(0, window.__castleBubbles.length - 10);
  }

  function pickLine(list) { return list[Math.floor(Math.random() * list.length)]; }

  function onSocial(idA, idB) {
    if (!state || !state.genericResidents) return;
    teach("talk", "居民会自己聊天", "居民相遇时会冒出一句对白，显示在顶部提示条；关系会随之变化。点击居民可以查看身份。");
    const a = state.genericResidents.filter(function (r) { return r.id === Number(idA); })[0];
    const b = state.genericResidents.filter(function (r) { return r.id === Number(idB); })[0];
    if (!a || !b) return;
    const rel = getRelation(a.id, b.id);
    const ka = a.klass || "resident", kb = b.klass || "resident";
    let delta = Math.round(Math.random() * 5 - 2);
    if ((ka === "soldier" && kb === "minister") || (ka === "minister" && kb === "soldier")) delta -= 1;
    if (ka === "resident" && kb === "resident") delta += 1;
    if (ka === "missionary" || kb === "missionary") delta += 1;
    rel.affinity = Math.max(-10, Math.min(10, rel.affinity + delta));
    rel.lastDay = state.day;
    const prev = rel.status;
    rel.status = rel.affinity >= 6 ? "love" : rel.affinity <= -5 ? "rival" : rel.affinity >= 2 ? "friend" : "neutral";

    if (rel.status === "love") {
      const line = pickLine(LOVE_LINES);
      pushBubble(a.id, line, "love");
      pushBubble(b.id, "……嗯。", "love");
    } else if (rel.status === "rival") {
      const line = pickLine(FIGHT_LINES);
      pushBubble(a.id, line, "fight");
      pushBubble(b.id, "你再说一遍？", "fight");
    } else {
      pushBubble(a.id, pickLine(SOCIAL_LINES[kb] || SOCIAL_LINES.resident), "talk");
      pushBubble(b.id, pickLine(SOCIAL_LINES[ka] || SOCIAL_LINES.resident), "talk");
    }

    if (prev !== rel.status) {
      if (rel.status === "love") {
        addLog("「" + a.name + "」和「" + b.name + "」在庭院里走到了一起。", "good");
        toast(a.name + " 和 " + b.name + " 恋爱了。", "good", "heart");
      } else if (rel.status === "rival") {
        addLog("「" + a.name + "」和「" + b.name + "」吵了一架，谁也不理谁。", "bad");
        toast(a.name + " 和 " + b.name + " 闹翻了。", "bad", "hammer");
      }
    }
  }

  function triggerRaidAlert(soldiers, need, stolen) {
    const count = Math.min(4, Math.max(2, need - soldiers + 1));
    window.__castleRaid = { until: Date.now() + 12000, count: count, stolen: !!stolen };
    teach("raid", "第一次遭遇入侵", "没有士兵时，隔壁村会来偷物资。修复兵营并招募士兵可以提高防御；训练场也能加防御。");
    const el = $("#raidAlert");
    if (!el) return;
    el.hidden = false;
    el.classList.remove("show");
    const title = $("#raidTitle");
    const text = $("#raidText");
    if (title) title.textContent = stolen ? "袭击！仓库被抢" : "袭击！守卫在院墙外拦住了他们";
    if (text) {
      text.textContent = stolen
        ? "士兵 " + soldiers + " / 需要 " + need + " · 有人闯进院子，尽快补兵"
        : "士兵 " + soldiers + " / 需要 " + need + " · 他们还在围墙外徘徊";
    }
    void el.offsetWidth;
    el.classList.add("show");
    clearTimeout(ui.raidTimer);
    ui.raidTimer = setTimeout(function () {
      el.hidden = true;
      el.classList.remove("show");
      if (window.__castleRaid) window.__castleRaid.until = 0;
    }, 10000);
  }

  const MASK_NAMES = ["阿灰", "铜扣", "小满", "青弦", "白羽", "栗子", "石南", "蜜糖", "夜莺", "七弦"];
  const GUEST_NAMES = {
    resident: ["阿灰", "铜扣", "小满", "青弦", "白羽"],
    soldier: ["铁牛", "石盾", "长枪", "哨兵", "重甲"],
    minister: ["金策", "灰袍", "文书", "账房先生"],
    missionary: ["灯烛", "钟声", "静修", "晚祷"],
    farmer: ["阿土", "麦穗", "青禾", "老犁"],
    cook: ["汤勺", "布丁", "胡椒", "奶油"]
  };

  function inviteGuest(klassId) {
    if (!started) return;
    if (!state.expansionUnlocked) { toast("修复所有房间后，扩建层才会开放。", "bad", "lock"); return; }
    const klass = D.GUEST_CLASSES.filter(function (c) { return c.id === klassId; })[0];
    if (!klass) return;
    if (!classUnlockMet(klass)) { toast("招募" + klass.name + "需要：" + classUnlockText(klass) + "。", "bad", "lock"); return; }
    const floor = state.currentFloor || 0;
    const missing = klass.requirements.filter(function (typeId) { return !floorHasType(floor, typeId); });
    if (missing.length) {
      const names = missing.map(function (id) {
        const room = D.EXPANSION_ROOMS.filter(function (r) { return r.id === id; })[0];
        return room ? room.name : id;
      }).join("、");
      toast("招募" + klass.name + "需要本层具备：" + names + "。", "bad", "lock");
      return;
    }
    if (floorFreeBeds(floor) <= 0) {
      toast("第 " + (floor + 1) + " 层没有空床位。先建民居、士兵营房、大臣办公室、静修室或其他卧室房。", "bad", "lock");
      return;
    }
    if (!canAfford(klass.cost)) {
      toast("招募" + klass.name + "还差：" + missingCostsText(klass.cost), "bad", klass.icon);
      return;
    }
    payCost(klass.cost);
    const names = GUEST_NAMES[klass.id] || MASK_NAMES;
    const name = names[Math.floor(Math.random() * names.length)] + "·" + klass.name;
    const mask = D.MASK_TYPES[Math.floor(Math.random() * D.MASK_TYPES.length)];
    const resident = {
      id: state.nextGenericId++,
      type: mask.id,
      klass: klass.id,
      floor: floor,
      variant: Math.floor(Math.random() * 4),
      name: name
    };
    state.genericResidents.push(resident);
    addLog("一位" + klass.name + "「" + name + "」住进了第 " + (floor + 1) + " 层。", "good");
    toast(klass.name + "「" + name + "」加入第 " + (floor + 1) + " 层。" +
      (klass.id === "soldier" ? " 防御 +" + klass.defense : "") +
      (klass.id === "minister" ? " 生产 +" + Math.round(klass.productionBonus * 100) + "%" : "") +
      (klass.id === "missionary" ? " 恢复居民产能" : ""), "gold", klass.icon);
    A.sfx("hire");
    teach("resident", "第一位客人入住", "点场景里的居民可以查看身份；每位居民每天都要吃饭，士兵吃得更多。人越多，食物压力越大，记得多种田。");
    if (ui.modalOpen) closeModal(true);
    renderAll(true);
    saveState();
  }

  function inviteResident() { inviteGuest("resident"); }

  function guestRequirementHTML(klass, floor) {
    return klass.requirements.map(function (typeId) {
      const room = D.EXPANSION_ROOMS.filter(function (r) { return r.id === typeId; })[0];
      const ok = floorHasType(floor, typeId);
      return '<span class="req-chip ' + (ok ? "ok" : "miss") + '">' + (ok ? "已" : "缺") + " " + (room ? room.name : typeId) + "</span>";
    }).join("");
  }

  function renderGuestRecruitSection(floor) {
    let html = '<div class="guest-recruit-head"><b>本层客人</b><span>防御 ' + defenseValue() + " · 需要士兵 " + requiredSoldiers() + "</span></div>";
    html += '<div class="guest-counts">' +
      '<span class="guest-count resident">居民 ' + classCountOnFloor(floor, "resident") + '</span>' +
      '<span class="guest-count soldier">士兵 ' + classCountOnFloor(floor, "soldier") + '</span>' +
      '<span class="guest-count minister">大臣 ' + classCountOnFloor(floor, "minister") + '</span>' +
      '<span class="guest-count missionary">传教士 ' + classCountOnFloor(floor, "missionary") + "</span></div>";
    if (classCount("missionary") === 0 && countResidents() > 0) {
      html += '<div class="facility-warning">没有传教士：居民产能 -20%。在小礼拜堂和静修室齐备的楼层招募一位传教士。</div>';
    }
    if (classCount("soldier") < requiredSoldiers() && countResidents() > 0) {
      html += '<div class="facility-warning">防御不足：需要至少 ' + requiredSoldiers() + " 名士兵。隔壁村可能偷走物资。</div>";
    }
    const floorGuests = guestsOnFloor(floor);
    if (floorGuests.length) {
      html += '<div class="floor-guest-list">' + floorGuests.map(function (r) {
        const klass = guestClass(r.klass || "resident");
        return '<div class="floor-guest"><img src="' + guestPortraitFor(r) + '" alt=""><span><b>' + r.name + '</b><em>' + klass.name + "</em></span></div>";
      }).join("") + "</div>";
    }
    html += '<div class="guest-recruit-grid">';
    D.GUEST_CLASSES.forEach(function (klass) {
      const met = requirementsMet(floor, klass);
      const beds = floorFreeBeds(floor);
      const afford = canAfford(klass.cost);
      const enabled = met && beds > 0 && afford;
      html += '<article class="guest-recruit-card ' + (enabled ? "ready" : "locked") + '">' +
        '<div class="guest-recruit-top"><img src="' + I.guestPortrait(klass.id, 0) + '" alt=""><div><b>' + klass.name + '</b><span>' + klass.effectShort + "</span></div></div>" +
        '<div class="guest-req-row">' + guestRequirementHTML(klass, floor) + "</div>" +
        '<div class="guest-recruit-foot"><span class="guest-cost">' + costHTML(klass.cost, true) + " · 床位 " + beds + "</span>" +
        '<button class="btn btn-gold btn-small" data-action="recruit-guest" data-class="' + klass.id + '"' + (enabled ? "" : " disabled") + ">招募</button></div></article>";
    });
    html += "</div>";
    return html;
  }


  function renderExpansionHotspots() {
    const layer = $("#interiorHotspots");
    if (!layer) return;
    if (!state || state.view !== "expansion" || !state.expansionUnlocked) { layer.hidden = true; layer.innerHTML = ""; return; }
    layer.hidden = false;
    const floor = state.currentFloor || 0;
    const rooms = floorRoomList(floor);
    layer.innerHTML = rooms.map(function (room) {
      const type = roomTypeOf(room);
      if (!type) return "";
      const r = roomRectOf(room);
      const style = "left:" + (r.x / 720 * 100) + "%;top:" + (r.y / 405 * 100) + "%;width:" + (r.w / 720 * 100) + "%;height:" + (r.h / 405 * 100) + "%;";
      return '<button class="room-hotspot built expansion-slot slot-' + type.size + '" style="' + style + '" data-action="room-manage" data-room="' + room.id + '" aria-label="' + type.name + '">' +
        '<span class="room-plaque built expansion-plaque"><img src="' + expansionIcon(type) + '" alt=""><span><b>' + type.name + '</b></span></span></button>';
    }).join("") +
      '<button class="stair-hotspot" data-action="floor-stairs" title="点击楼梯前往下一层"><span>' +
      (state.currentFloor + 1 < state.expansionFloorCount ? "下一层" : "购买下一层") +
      '</span></button>';
  }
  function setDebugMode(on) {
    ui.debugMode = !!on;
    const panel = $("#debugPanel");
    if (panel) panel.hidden = !ui.debugMode;
    document.body.classList.toggle("debug-on", ui.debugMode);
    const btn = $("#debugBtn") || $(".debug-toggle");
    if (btn) {
      btn.classList.toggle("active", ui.debugMode);
      btn.title = ui.debugMode ? "调试模式已开启 · 点击关闭" : "调试模式（~ 或 Ctrl+Shift+D）";
      btn.setAttribute("aria-label", ui.debugMode ? "关闭调试模式" : "开启调试模式");
    }
    toast(ui.debugMode ? "调试模式开启：建造会立即完成。" : "调试模式关闭。", ui.debugMode ? "gold" : "neutral", "hammer");
  }

  function debugAction(action) {
    if (!ui.debugMode) setDebugMode(true);
    if (action === "debug-res") {
      toast("调试：金币与物资已经视为无限。", "gold", "coin");
    } else if (action === "debug-finish") {
      D.BUILDINGS.forEach(function (b) {
        if (state.buildings[b.id].status === "building") completeBuilding(b);
      });
      toast("调试：所有施工已完成。", "gold", "hammer");
    } else if (action === "debug-max") {
      D.BUILDINGS.forEach(function (b) {
        if (state.buildings[b.id].status === "built") state.buildings[b.id].level = D.MAX_BUILDING_LEVEL;
      });
      toast("调试：所有区域已升到 Lv.MAX。", "gold", "star");
    } else if (action === "debug-unlock") {
      D.WORKERS.forEach(function (w) { state.workers[w.id].hired = true; });
      D.BUILDINGS.forEach(function (b) {
        state.buildings[b.id].status = "built";
        state.buildings[b.id].progress = 1;
        if (!state.buildings[b.id].level) state.buildings[b.id].level = 1;
      });
      state.interiorUnlocked = true;
      state.expansionUnlocked = true;
      state.flags.enteredCastle = true;
      state.flags.chapelBuilt = true;
      if (!state.expansionFloors.length) state.expansionFloors = [{}];
      state.expansionFloorCount = Math.max(1, state.expansionFloorCount);
      refreshShopUnlocks();
      toast("调试：所有区域已解锁。", "gold", "crest");
    } else if (action === "debug-bed") {
      state.expansionUnlocked = true;
      let floor = 0, placed = false;
      for (; floor < state.expansionFloorCount && !placed; floor++) {
        const spot = findFreeSpot(floor, "guest");
        if (spot) { placeRoomAt("guest", spot.x, spot.y, true); state.currentFloor = floor; placed = true; }
      }
      if (!placed) toast("调试：本层没有空位，先切换楼层或用扩建功能。", "bad", "sparkle");
      else { inviteResident(); toast("调试：已加一间客房并邀请居民。", "gold", "people"); }
    } else if (action === "debug-feed") {
      state.resources.food = Math.max(state.resources.food, 100);
      state.lastMeal.fed = true;
      toast("调试：食物补满。", "good", "food");
    } else if (action === "debug-day") {
      onNewDay();
      toast("调试：跳过一天。", "gold", "clock");
    } else if (action === "debug-close") {
      setDebugMode(false);
      return;
    }
    ui.guideSig = "";
    checkGuide();
    renderAll(true);
    saveState();
  }

  function bindEvents() {
    $("#newGameBtn").addEventListener("click", function () { if (peekSave()) promptNewGame(); else beginNewGame(); });
    $("#continueBtn").addEventListener("click", continueGame);
    $("#tradeBtn").addEventListener("click", function () { if (started) openTradeModal(""); });
    $("#menuBtn").addEventListener("click", function () { if (started) openMenuModal(""); });
    $("#shopBtn").addEventListener("click", function () { if (started) openShopModal(); });
    const buildShopBtn = $("#buildShopBtn");
    if (buildShopBtn) {
      buildShopBtn.addEventListener("click", function () {
        if (!started) return;
        if (!state.expansionUnlocked) { toast("修复所有房间后，扩建层工坊才会开放。", "bad", "lock"); return; }
        openBuildShopModal("room");
      });
    }
    const collapseBtn = $("#ledgerCollapse");
    if (collapseBtn) collapseBtn.addEventListener("click", function () { setSidebarCollapsed(true); });
    const expandBtn = $("#ledgerExpand");
    if (expandBtn) expandBtn.addEventListener("click", function () { setSidebarCollapsed(false); });
    const placeLayer = $("#placementLayer");
    if (placeLayer) {
      function layerPoint(e) {
        const frame = $("#sceneFrame");
        if (!frame) return null;
        const r = viewRect(frame);
        const p = viewPoint(e.clientX, e.clientY);
        return { x: (p.x - r.left) / r.width * 720, y: (p.y - r.top) / r.height * 405 };
      }
      placeLayer.addEventListener("pointermove", function (e) {
        const p = layerPoint(e);
        if (!p) return;
        if (ui.placement) { movePlacement(p.x, p.y); return; }
        if (ui.decorMode && ui.dragRoom) { updateRoomDrag(p.x, p.y); return; }
        if (ui.decorMode && ui.dragDecor) { updateDecorDrag(p.x, p.y); return; }
        if (ui.decorMode && ui.moveSel) { updateMoveSelection(p.x, p.y); return; }
        if (ui.decorMode && !ui.painting && !ui.dragRoom && !ui.dragDecor && !ui.moveSel && ui.tileBrush && (ui.tileTool || "paint") !== "move") {
          const ht = tileAt(state.currentFloor || 0, p.x, p.y);
          if (ht) showTileRectGhost(tileCellRect(ht.cx, ht.cy, ht.cx, ht.cy), (ui.tileTool || "paint") !== "erase");
          return;
        }
        if (ui.decorMode && ui.painting && ui.paintStart) {
          const t = tileAt(state.currentFloor || 0, p.x, p.y);
          if (!t) return;
          const rect = tileCellRect(ui.paintStart.cx, ui.paintStart.cy, t.cx, t.cy);
          const stock = tileStockOf(state.currentFloor || 0);
          showTileRectGhost(rect, (stock[ui.tileBrush] || 0) > 0);
        }
      });
      placeLayer.addEventListener("pointerdown", function (e) {
        const p = layerPoint(e);
        if (!p) return;
        if (ui.placement) { movePlacement(p.x, p.y); return; }
        if (!ui.decorMode) return;
        const tool = ui.tileTool || "paint";
        if (tool === "move") {
          const t0 = tileAt(state.currentFloor || 0, p.x, p.y);
          if (!t0) return;
          const region = tileRegionAt(t0.cx, t0.cy);
          if (!region) { toast("这里还没有铺地砖。", "neutral", "sparkle"); return; }
          const set = {};
          region.cells.forEach(function (c) { set[c.cx + "," + c.cy] = true; });
          ui.moveSel = Object.assign({}, region, { startCx: t0.cx, startCy: t0.cy, dx: 0, dy: 0, valid: true, cellSet: set });
          showMoveGhost(ui.moveSel, 0, 0);
          return;
        }
        const dec = decorAtPoint(p.x, p.y);
        if (dec) { beginDecorDrag(dec.decor, dec.item, p.x, p.y); return; }
        const room = roomAtPoint(p.x, p.y);
        if (room) { beginRoomDrag(room, p.x, p.y); return; }
        if (tool === "erase" || ui.tileBrush) {
          const t = tileAt(state.currentFloor || 0, p.x, p.y);
          if (!t) return;
          pushTileSnapshot();
          ui.painting = true;
          ui.paintStart = { cx: t.cx, cy: t.cy };
          if (placeLayer.setPointerCapture && e.pointerId != null) {
            try { placeLayer.setPointerCapture(e.pointerId); } catch (err) {}
          }
          if (tool === "erase") eraseTileAt(p.x, p.y);
          else paintTileAt(p.x, p.y);
          showTileRectGhost(tileCellRect(t.cx, t.cy, t.cx, t.cy), true);
        }
      });
      placeLayer.addEventListener("pointerup", function (e) {
        if (ui.moveSel) { e.preventDefault(); commitMoveSelection(); return; }
        if (ui.painting && ui.paintStart) {
          const p = layerPoint(e);
          const t = p ? tileAt(state.currentFloor || 0, p.x, p.y) : null;
          const end = t || ui.paintStart;
          if ((ui.tileTool || "paint") === "erase") {
            for (let cy = Math.min(ui.paintStart.cy, end.cy); cy <= Math.max(ui.paintStart.cy, end.cy); cy++) {
              for (let cx = Math.min(ui.paintStart.cx, end.cx); cx <= Math.max(ui.paintStart.cx, end.cx); cx++) {
                eraseTileAt(20 + cx * D.TILE_CELL + 2, 40 + cy * D.TILE_CELL + 2, true);
              }
            }
            renderAll(true);
            saveState();
          } else {
            fillTileRect(ui.paintStart.cx, ui.paintStart.cy, end.cx, end.cy);
          }
          ui.paintStart = null;
          const ghost = $("#placementGhost");
          if (ghost) ghost.hidden = true;
        }
        ui.painting = false;
        if (ui.placement) {
          if (ui.placement.valid) commitPlacement();
          return;
        }
        if (!ui.decorMode) return;
        if (ui.dragRoom) { e.preventDefault(); commitRoomDrag(); return; }
        if (ui.dragDecor) { e.preventDefault(); commitDecorDrag(); }
      });
      placeLayer.addEventListener("pointerleave", function () {
        const ghost = $("#placementGhost");
        if (ghost && !ui.painting && !ui.moveSel && !ui.dragRoom && !ui.dragDecor && !ui.placement) ghost.hidden = true;
      });
      placeLayer.addEventListener("click", function (e) {
        if (ui.placement) { e.preventDefault(); commitPlacement(); return; }
        if (ui.decorMode && ui.dragRoom) { e.preventDefault(); commitRoomDrag(); return; }
        if (ui.decorMode && ui.dragDecor) { e.preventDefault(); commitDecorDrag(); }
      });
    }
    const resizer = $("#ledgerResizer");
    const ledgerEl = $(".ledger");
    if (resizer && ledgerEl) {
      let drag = null;
      resizer.addEventListener("pointerdown", function (e) {
        if (isDrawerMode()) return;
        drag = { x: e.clientX, w: ledgerEl.getBoundingClientRect().width };
        resizer.setPointerCapture(e.pointerId);
        document.body.classList.add("resizing-ledger");
        e.preventDefault();
      });
      resizer.addEventListener("pointermove", function (e) {
        if (!drag) return;
        const width = drag.w - (e.clientX - drag.x);
        applyLedgerWidth(width);
      });
      resizer.addEventListener("pointerup", function () {
        if (!drag) return;
        drag = null;
        document.body.classList.remove("resizing-ledger");
        savePrefs();
      });
      resizer.addEventListener("dblclick", function () {
        ui.ledgerWidth = 0;
        document.documentElement.style.removeProperty("--ledger-w");
        window.dispatchEvent(new Event("resize"));
        savePrefs();
      });
    }
    document.addEventListener("mouseover", function (e) {
      const el = e.target.closest ? e.target.closest("[data-hover-room]") : null;
      if (!el) return;
      const room = currentFloorRooms()[el.dataset.hoverRoom];
      if (!room) { window.__hoverRoom = null; return; }
      const r = roomRectOf(room);
      window.__hoverRoom = { x: r.x, y: r.y, w: r.w, h: r.h };
    });
    document.addEventListener("mouseout", function (e) {
      const el = e.target.closest ? e.target.closest("[data-hover-room]") : null;
      if (el) window.__hoverRoom = null;
    });
    const scrim = $("#ledgerScrim");
    if (scrim) scrim.addEventListener("click", function () { setSidebarCollapsed(true); });
    if (isDrawerMode()) setSidebarCollapsed(true);
    // 右缘滑动开关账房抽屉（坐标先换算到页面内部坐标，横屏旋转时也正确）
    let swipe = null;
    document.addEventListener("pointerdown", function (e) {
      if (ui.placement || ui.decorMode) return;
      const p = viewPoint(e.clientX, e.clientY);
      const edge = viewSize().w - p.x;
      const drawerOpen = !ui.sidebarCollapsed;
      if (!drawerOpen && edge > 42) return;
      swipe = { x: p.x, y: p.y, t: Date.now() };
    }, { passive: true });
    document.addEventListener("pointercancel", function () { swipe = null; }, { passive: true });
    document.addEventListener("pointerup", function (e) {
      if (!swipe) return;
      const p = viewPoint(e.clientX, e.clientY);
      const dx = p.x - swipe.x;
      const dy = p.y - swipe.y;
      const dt = Date.now() - swipe.t;
      swipe = null;
      if (dt > 900 || Math.abs(dx) < 46 || Math.abs(dy) > 70) return;
      if (dx < 0 && ui.sidebarCollapsed) setSidebarCollapsed(false);
      else if (dx > 0 && !ui.sidebarCollapsed) setSidebarCollapsed(true);
    }, { passive: true });
    window.addEventListener("resize", updateLedgerScrim);
    var locCopy = $("#sceneLocationCopy");
    if (locCopy) locCopy.addEventListener("click", function () { if (started) openRenameModal(); });
    $("#viewSwitch").addEventListener("click", function (e) {
      const b = e.target.closest("[data-view]");
      if (b) switchView(b.dataset.view);
    });

    document.addEventListener("click", function (e) {
      const el = e.target.closest("[data-action]");
      if (!el || el.disabled) return;
      const action = el.dataset.action;
      if (action === "speed") {
        if (!started) return;
        state.speed = Number(el.dataset.speed);
        setSpeedButtons(state.speed);
        A.sfx("click");
        saveState(true);
      } else if (action === "sound") toggleMute();
      else if (action === "help") { if (started) openHelpModal(); }
      else if (action === "trade") { if (started) openTradeModal(""); }
      else if (action === "guide") { performGuideAction(); }
      else if (action === "tab") {
        if (!started) return;
        closeModal();
        ui.tab = el.dataset.tab;
        updateTabs();
        renderLedger(true);
        const body = $("#ledgerBody");
        if (body) body.scrollTop = 0;
        A.sfx("page");
      } else if (action === "hire") hireWorker(el.dataset.id);
      else if (action === "build") startBuild(el.dataset.id);
      else if (action === "show-area" || action === "room") openAreaModal(el.dataset.id);
      else if (action === "sell") sellResource(el.dataset.res, false);
      else if (action === "sell-all") sellResource(el.dataset.res, true);
      else if (action === "buy-food") buyFood();
      else if (action === "debug-toggle") setDebugMode(!ui.debugMode);
      else if (action.indexOf("debug-") === 0) debugAction(action);
      else if (action === "trade-tab") { ui.tradeTab = el.dataset.tab; openTradeModal(tradeNote); }
      else if (action === "buy-resource") buyResource(el.dataset.res, false);
      else if (action === "sell-crop") sellCrop(el.dataset.crop);
      else if (action === "buy-crop") buyCrop(el.dataset.crop);
      else if (action === "buy-resource-all") buyResource(el.dataset.res, true);
      else if (action === "upgrade-open") openUpgradeModal(el.dataset.id);
      else if (action === "upgrade-confirm") upgradeBuilding(el.dataset.id);
      else if (action === "menu") openMenuModal("");
      else if (action === "buy-menu") buyMenu(el.dataset.id);
      else if (action === "shop-build") buyShop(el.dataset.id);
      else if (action === "shop-upgrade") upgradeShop(el.dataset.id);
      else if (action === "room-manage") openExpansionRoomModal(el.dataset.room);
      else if (action === "open-room-catalog") openBuildShopModal("room");
      else if (action === "shop-tab") openBuildShopModal(el.dataset.tab);
      else if (action === "open-warehouse") openWarehouseModal();
      else if (action === "warehouse-brush") {
        ui.tileBrush = el.dataset.id;
        ui.tileTool = "paint";
        closeModal(true);
        enterDecorMode();
        toast("已选中仓库里的地砖，点击地面铺设。", "gold", "sparkle");
      }
      else if (action === "warehouse-floor") { ui.warehouseFloor = Number(el.dataset.floor) || 0; openWarehouseModal(); }
      else if (action === "warehouse-place") {
        const targetFloor = ui.warehouseFloor == null ? (state.currentFloor || 0) : ui.warehouseFloor;
        if (targetFloor >= state.expansionFloorCount) { toast("这个楼层还没开放。", "bad", "lock"); return; }
        state.currentFloor = targetFloor;
        closeModal(true);
        startPlacement("room", el.dataset.type, { fromWarehouse: true });
      }
      else if (action === "rename-confirm") applyRename();
      else if (action === "rename-skip") finishNaming();
      else if (action === "exp-guide-skip") skipExpGuide();
      else if (action === "goto-expansion") { closeModal(true); switchView("expansion"); }
      else if (action === "floor-pick") {
        const kind = el.dataset.kind;
        const id = el.dataset.id;
        const owned = kind === "hall" ? state.interiorSkin.owned.indexOf(id) >= 0 : currentFloorSkin().owned.indexOf(id) >= 0;
        if (owned) { if (kind === "hall") applyHallFloorStyle(id); else applyExpansionFloorStyle(id); }
        else openFloorBuyConfirm(kind, id);
      }
      else if (action === "floor-buy-confirm") {
        useExpansionFloor(el.dataset.id);
      }
      else if (action === "tile-tool") {
        ui.tileTool = el.dataset.tool || "paint";
        setTileToolUI();
        if (ui.tileTool === "paint" && !ui.tileBrush) toast("先在「地砖」里选一种砖。", "neutral", "sparkle");
      }
      else if (action === "tile-undo") undoTile();
      else if (action === "open-decor-catalog") openDecorCatalogModal();
      else if (action === "open-tile-shop") openBuildShopModal("tile");
      else if (action === "buy-tile") buyTilePack(el.dataset.id, Number(el.dataset.count) || 1);
      else if (action === "brush-tile") { ui.tileBrush = el.dataset.id; closeModal(true); enterDecorMode(); }
      else if (action === "decor-mode") { if (ui.decorMode) exitDecorMode(); else enterDecorMode(); }
      else if (action === "toggle-section") {
        const key = el.dataset.section;
        ui.sections[key] = !ui.sections[key];
        savePrefs();
        renderLedger(true);
      }
      else if (action === "focus-room") {
        const id = el.dataset.room;
        const room = currentFloorRooms()[id];
        if (room) {
          const r = roomRectOf(room);
          window.__focusRoom = { x: r.x, y: r.y, w: r.w, h: r.h, until: Date.now() + 3200 };
          closeModal(true);
          if (isDrawerMode()) setSidebarCollapsed(true);
          toast("已在场景中标出这间房。", "neutral", "sparkle");
        }
      }
      else if (action === "move-room") { closeModal(true); enterDecorMode(); toast("按住房间拖动即可换位置。", "neutral", "arrow"); }
      else if (action === "place-room-start") startPlacement("room", el.dataset.type);
      else if (action === "place-decor-start") startPlacement("decor", el.dataset.type);
      else if (action === "decor-remove") removeDecorItem(el.dataset.decor);
      else if (action === "placement-cancel") cancelPlacement();
      else if (action === "upgrade-expansion") upgradeExpansionRoom(el.dataset.room);
      else if (action === "recruit-open") openRecruitModal();
      else if (action === "land-plot") openLandPlotModal(Number(el.dataset.plot));
      else if (action === "expand-land") expandLandPlot(Number(el.dataset.plot));
      else if (action === "sow-land") sowLandCrop(Number(el.dataset.plot), el.dataset.crop);
      else if (action === "harvest-land") harvestLandPlot(Number(el.dataset.plot));
      else if (action === "land-shop") buildLandShop(Number(el.dataset.slot));
      else if (action === "upgrade-land") upgradeLandPlot(Number(el.dataset.plot));
      else if (action === "enter-castle") {
        if (!state.interiorUnlocked) toast("城堡内部还没有开放。先在庭院建成两座建筑。", "bad", "lock");
        else switchView("indoor");
      }
      else if (action === "territory-to") switchView(el.dataset.view);
      else if (action === "decor-open") openBuildShopModal("floors");
      else if (action === "buy-floor-skin") buyExpansionFloorSkin(el.dataset.id);
      else if (action === "apply-floor-skin") applyFloorSkin(el.dataset.id);
      else if (action === "apply-interior-skin") applyInteriorSkin(el.dataset.id);
      else if (action === "buy-interior-skin") buyInteriorSkin(el.dataset.id);
      else if (action === "buy-floor-skin") buyFloorSkin(el.dataset.id);
      else if (action === "buy-decor-set") buyDecorSet(el.dataset.set);
      else if (action === "demolish-open") openDemolishConfirm(el.dataset.room);
      else if (action === "demolish-confirm") demolishExpansionRoom(el.dataset.room || el.dataset.slot);
      else if (action === "invite") inviteResident();
      else if (action === "go-recruit") { ui.tab = "build"; switchView("expansion"); }
      else if (action === "recruit-guest") inviteGuest(el.dataset.class);
      else if (action === "open-expansion") switchView("expansion");
      else if (action === "floor") {
        state.currentFloor = Math.max(0, Math.min(state.expansionFloorCount - 1, Number(el.dataset.floor) || 0));
        renderAll(true);
        saveState();
        A.sfx("page");
      }
      else if (action === "floor-stairs") goDownstairs();
      else if (action === "buy-floor") openFloorPurchaseModal();
      else if (action === "buy-floor-confirm") buyNextFloor(el.dataset.index);
      else if (action === "festival-confirm") holdFestival();
      else if (action === "festival-complete") finishFestival();
      else if (action === "festival") promptFestival();
      else if (action === "show-ending") { if (state.flags.festivalHeld) showEndingModal(); }
      else if (action === "ending-continue") {
        closeModal();
        state.speed = ui.festivalPrevSpeed || 1;
        setSpeedButtons(state.speed);
        toast("庆典结束了，但城堡的日常还在继续。", "good", "bunting");
        saveState();
      } else if (action === "ending-title") { saveState(true); location.reload(); }
      else if (action === "reset-game") promptNewGame();
      else if (action === "reset-confirm") {
        closeModal(true);
        const screen = $("#startScreen");
        if (screen) screen.style.display = "none";
        ui.startHidden = true;
        beginAfterReset();
      } else if (action === "close-modal") closeModal();
      else if (action === "dialogue-next") { if (window.__dialogueAdvance) window.__dialogueAdvance(); }
      else if (action === "dialogue-skip") { if (window.__dialogueFinish) window.__dialogueFinish(); }
      else if (action === "view") switchView(el.dataset.view);
    });

    document.addEventListener("keydown", function (e) {
      if (ui.dialogueOpen) {
        if (e.key === " " || e.key === "Enter") { e.preventDefault(); if (window.__dialogueAdvance) window.__dialogueAdvance(); }
        else if (e.key === "Escape") { e.preventDefault(); if (window.__dialogueFinish) window.__dialogueFinish(); }
        return;
      }
      if (e.key === "Escape") {
        if (ui.namingIntro) { e.preventDefault(); finishNaming(); return; }
        if (ui.placement) { e.preventDefault(); cancelPlacement(); return; }
        if (ui.decorMode) { e.preventDefault(); exitDecorMode(); return; }
        if (isDrawerMode() && !ui.sidebarCollapsed) { e.preventDefault(); setSidebarCollapsed(true); return; }
        if (ui.modalOpen) { e.preventDefault(); closeModal(); }
        return;
      }
      if (!started) return;
      if (e.target && ["INPUT", "SELECT", "TEXTAREA"].indexOf(e.target.tagName) >= 0) return;
      if (e.key === "`" || (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "d")) { e.preventDefault(); setDebugMode(!ui.debugMode); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") { e.preventDefault(); setSidebarCollapsed(!ui.sidebarCollapsed); return; }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && ui.decorMode) { e.preventDefault(); undoTile(); return; }
      if (e.code === "Space") { e.preventDefault(); state.speed = state.speed === 0 ? 1 : 0; setSpeedButtons(state.speed); }
      else if (["1", "2", "3"].indexOf(e.key) >= 0) { state.speed = Number(e.key); setSpeedButtons(state.speed); }
      else if (e.key === "m" || e.key === "M") toggleMute();
    });

    document.addEventListener("visibilitychange", function () {
      lastFrame = performance.now();
      if (document.hidden && started) saveState(true);
    });
    window.addEventListener("beforeunload", function () { if (started) saveState(true); });
  }

  function beginAfterReset() {
    closeModal(true);
    hideStart();
    ensureAudio();
    state = createInitialState();
    started = true;
    state.speed = 1;
    ui.tab = "build";
    ui.guideSig = "";
    ui.lastSavedAt = 0;
    ui.highlightWorker = null;
    setSpeedButtons(1);
    renderAll(true);
    saveState(true);
    openRenameModal(true);
  }

  function toggleMute() {
    muted = !muted;
    safeStorageSet(D.MUTE_KEY, muted ? "1" : "0");
    A.setMuted(muted);
    updateSoundButton();
    if (started) toast(muted ? "声音已关闭。" : "声音已开启。", "neutral", muted ? "soundOff" : "sound");
  }

  /* =========================================================
     工具
     ========================================================= */
  function canAfford(cost) {
    if (!cost || ui.debugMode) return true;
    return Object.keys(cost).every(function (k) { return (state.resources[k] || 0) >= cost[k]; });
  }
  function payCost(cost) {
    if (ui.debugMode) return;
    Object.keys(cost).forEach(function (k) { state.resources[k] = Math.max(0, (state.resources[k] || 0) - cost[k]); });
  }
  function costHTML(cost, check) {
    if (!cost) return "";
    const parts = [];
    RES_ORDER.forEach(function (k) {
      const amount = cost[k];
      if (!amount) return;
      const lack = check && !ui.debugMode && (state.resources[k] || 0) < amount;
      parts.push('<span class="cost' + (lack ? " lack" : "") + '"><img src="' + I.icon(D.RESOURCES[k].icon) + '" alt="">' + amount + "</span>");
    });
    return parts.length ? parts.join("") : '<span class="cost">无需材料</span>';
  }
  function missingCostsText(cost) {
    const parts = [];
    Object.keys(cost).forEach(function (k) {
      const missing = cost[k] - (state.resources[k] || 0);
      if (missing > 0) parts.push(Math.ceil(missing) + " " + D.RESOURCES[k].name);
    });
    return parts.join("、") || "无";
  }
  function addLog(text, kind) {
    state.log.push({ day: state.day, text: text, kind: kind || "info" });
    if (state.log.length > 70) state.log = state.log.slice(-70);
  }
  function pumpTeach() {
    if (!ui.teachQueue.length) return;
    if (ui.modalOpen || ui.dialogueOpen || !started) { setTimeout(pumpTeach, 900); return; }
    const t = ui.teachQueue.shift();
    openModal(
      modalHead("help", "新手引导 · 塞缪尔的建议", t.title, "第一次遇到，先看一眼再继续。") +
      '<div class="modal-body"><div class="tutorial-card">' +
      '<img src="' + I.npcPortrait("samuel") + '" alt="">' +
      '<p>' + escapeHTML(t.text) + '</p></div>' +
      '<div class="modal-actions"><button class="btn btn-gold btn-big" data-action="close-modal">知道了，继续</button></div></div>',
      { className: "modal-tutorial" }
    );
  }

  function teach(key, title, text) {
    if (!state || !started) return;
    if (!state.tipsSeen) state.tipsSeen = {};
    if (state.tipsSeen[key]) return;
    state.tipsSeen[key] = true;
    ui.teachQueue.push({ title: title, text: text });
    saveState();
    addLog("【教学】" + title, "info");
    setTimeout(pumpTeach, 500);
  }

  function toast(text, kind, icon) {
    const stack = $("#toastStack");
    if (!stack) return;
    while (stack.children.length >= 3) stack.removeChild(stack.firstElementChild);
    const el = document.createElement("div");
    el.className = "toast " + (kind || "neutral");
    el.dataset.toastId = String(++toastSeq);
    el.innerHTML = '<img src="' + I.icon(icon || "sparkle") + '" alt=""><span>' + escapeHTML(text) + "</span>";
    stack.appendChild(el);
    setTimeout(function () {
      el.classList.add("out");
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 260);
    }, 3600);
  }
  function escapeHTML(text) {
    return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  // 横屏适配（orient.js 把页面整体旋转 90°）下的坐标换算；未启用时为恒等映射
  function viewPoint(cx, cy) {
    const V = window.__castleView;
    return V && V.point ? V.point(cx, cy) : { x: cx, y: cy };
  }
  function viewRect(el) {
    const V = window.__castleView;
    return V && V.rect ? V.rect(el) : el.getBoundingClientRect();
  }
  function viewSize() {
    const V = window.__castleView;
    return V && V.lw ? { w: V.lw, h: V.lh } : { w: window.innerWidth, h: window.innerHeight };
  }
  // 账房是否为抽屉模式（手机 / 窄屏 / 矮屏）
  function isDrawerMode() {
    const V = window.__castleView;
    return V && typeof V.compact === "boolean" ? V.compact : window.innerWidth <= 1080;
  }
  function clamp(v, min, max) { v = Number(v); return isFinite(v) ? Math.max(min, Math.min(max, v)) : min; }

  function fitScene() {
    const holder = $("#sceneHolder");
    const frame = $("#sceneFrame");
    if (!holder || !frame) return;
    const maxW = holder.clientWidth;
    const maxH = holder.clientHeight;
    if (maxW <= 0 || maxH <= 0) return;
    let w = maxW;
    let h = w * 9 / 16;
    if (h > maxH) { h = maxH; w = h * 16 / 9; }
    frame.style.width = Math.floor(w) + "px";
    frame.style.height = Math.floor(h) + "px";
  }

  /* =========================================================
     开发辅助
     ========================================================= */
  window.CastleGame = {
    getState: function () { return state; },
    addRes: function (obj) {
      Object.keys(obj).forEach(function (k) { state.resources[k] = (state.resources[k] || 0) + obj[k]; });
      renderAll(true);
    },
    hire: function (id) { hireWorker(id); },
    build: function (id) { startBuild(id); },
    sell: function (res, all) { sellResource(res, all); },
    enter: function () { enterCastle(); },
    menu: function (id) { buyMenu(id); },
    shop: function (id) { buyShop(id); },
    expand: function (type) { startPlacement("room", type || "guest"); },
    workshop: function (tab) { openBuildShopModal(tab || "room"); },
    shopModal: function (id) { openShopManageModal(id); },
    character: function (info) { openCharacterModal(info || {}); },
    shopUpgrade: function (id) { upgradeShop(id); },
    floors: function () { openBuildShopModal("floors"); },
    rename: function () { openRenameModal(); },
    buyFloor: function (id) { buyFloorSkin(id); },
    upgrade: function (id) { upgradeBuilding(id); },
    invite: function () { inviteResident(); },
    nextDay: function () { onNewDay(); renderAll(true); saveState(); },
    fastForward: function (seconds) {
      const wasModal = ui.modalOpen, wasDialogue = ui.dialogueOpen;
      ui.modalOpen = false; ui.dialogueOpen = false;
      const steps = Math.max(1, Math.ceil((seconds || 1) / 0.1));
      for (let i = 0; i < steps; i++) updateGame(0.1);
      ui.modalOpen = wasModal; ui.dialogueOpen = wasDialogue;
      renderAll(true);
    },
    completeAll: function () {
      D.WORKERS.forEach(function (w) {
        state.workers[w.id].hired = true;
        const area = BUILDING_MAP[w.area];
        if (area) { state.buildings[area.id].status = "built"; state.buildings[area.id].progress = 1; }
      });
      state.buildings.chapel.status = "built";
      state.buildings.chapel.progress = 1;
      state.interiorUnlocked = true;
      state.expansionUnlocked = true;
      state.flags.enteredCastle = true;
      state.flags.chapelBuilt = true;
      state.guideIndex = D.GUIDE.length - 1;
      state.resources = { gold: 240, wood: 120, stone: 90, food: 60 };
      refreshShopUnlocks();
      renderAll(true);
    }
  };

  // 容器内存储需要先异步读回存档，再启动游戏（window.__castleBoot 由 storage.js 提供，线上版不存在）
  const boot = window.__castleBoot;
  if (boot && typeof boot.then === "function") boot.then(init, init);
  else init();
})();
