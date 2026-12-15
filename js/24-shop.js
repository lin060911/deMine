/* ==========================================================================
 * 模块 24 · 硬币商店界面与兑换接入（js/24-shop.js）
 *
 * 职责：把 23-shop-core 的纯数据接到页面与钱包——读写受管附加键 mineShop、
 *   刷新每日挑战按钮下方的「N🪙」入口、渲染并操作硬币商店弹窗；在设置栏
 *   与商店里拦截未解锁外观，按确认流程执行兑换、扣币、写入 owned 并立即
 *   应用；首次通关脑王时自动发放 😎「脑王认证」；为 6 套稀有背景提供独立
 *   预览窗口（优先调用 20-webgl-bg 的独立预览实例，不可用时回退渐变示意）。
 * 依赖：RMShopCore（23-shop-core）、RMDailyCore（21-daily-core 的硬币明细）、
 *   RMDaily（22-daily，读取已清洗的打卡表）、Store（01-storage）、
 *   RMPersonalize（19-personalize，读取 / 应用外观与刷新锁定角标）、
 *   openConfirmModal（08-ui）、closeAllModals / closeSidebarsExcept、
 *   AudioFX、RM.toast、guideRefresh；RMShaderBG（20-webgl-bg，可选的预览实时
 *   渲染）；DOM 中的 #shopBtn / #shopModal / #shopPreviewModal 等。
 * 对外：window.RMShop = { open, close, refresh, closePreview, requestUnlock,
 *   unlockBrainReward, isLocked, lockLabel, getWallet, getSummary }；内联入口 openShopModal /
 *   closeShopModal；RMPersonalize 通过 RMShop.isLocked / lockLabel /
 *   requestUnlock 接入锁定判断与设置栏的「前往兑换」引导。
 * 约束：
 *   1) 钱包只存 spent 与 owned，不存余额 / 累计获得；余额由
 *      RMShopCore.walletSummary() 用 RMDaily 的打卡表现算。
 *   2) 兑换只在商店确认后发生：设置栏点击未解锁项仅提示「未解锁，确定前往
 *      兑换？」并打开商店定位到该商品，不直接扣币。
 *   3) 😎「脑王认证」不入商店：首次通关脑王由 08-ui 调用 unlockBrainReward()
 *      写入 owned.emoji；旧存档里已通关脑王但尚未拥有 😎 的情况在初始化时补发。
 *   4) 旧版（V1.7.0 及以前）没有 mineShop：若玩家当时已选用在售付费外观，
 *      首次加载时把该外观补进 owned（不扣 spent）以保留既有选择；此后严格校验。
 *   5) 预览窗口的实时画布依赖 20-webgl-bg#startPreview 的独立 preview 实例，
 *      不得调用主背景 start/stop；预览打开 / 关闭 / 视口变化时只操作 preview
 *      API；预览 CTA 在未解锁时先关闭预览再弹出商店兑换确认。
 *   6) 商店商品点击委托必须 stopPropagation：兑换 / 应用后 renderShop() 会
 *      替换 innerHTML，旧点击目标脱离文档后会让 document 的外部点击监听误关商店。
 * ========================================================================== */

(function initCoinShop() {
    "use strict";

    var Core = window.RMShopCore;
    if (!Core) {
        if (window.RM && RM.warn) RM.warn("shop:init", "RMShopCore 缺失");
        return;
    }

    var STORE_KEY = "mineShop";
    var wallet = Core.normalizeWallet(null);
    var ui = { btn: null, coins: null, modal: null, balance: null, earned: null, spent: null,
        ownedBg: null, ownedEmoji: null, bgGrid: null, emojiGrid: null,
        preview: null, previewStage: null, previewCanvas: null, previewTitle: null,
        previewGlyph: null, previewDesc: null, previewBadge: null, previewState: null,
        previewCta: null, previewClose: null };
    var pendingLocate = null;
    var locateTimer = 0;
    var previewBgId = null;
    var previewResizeTimer = 0;
    var mobileQuery = window.matchMedia ? window.matchMedia("(max-width: 700px)") : null;

    /** 按 id 取节点（缺失时返回 null，调用方逐项判空）。 */
    function byId(id) {
        return document.getElementById(id);
    }

    /** HTML 属性转义：商品名 / emoji 写入 innerHTML 前统一转义。 */
    function esc(s) {
        return String(s == null ? "" : s).replace(/[&<>"']/g, function(ch) {
            if (ch === "&") return "&amp;";
            if (ch === "<") return "&lt;";
            if (ch === ">") return "&gt;";
            if (ch === "\"") return "&quot;";
            return "&#39;";
        });
    }

    function audio(name) {
        try {
            if (window.AudioFX && typeof AudioFX[name] === "function") AudioFX[name]();
        } catch (e) {}
    }

    function toast(msg) {
        try {
            if (window.RM && typeof RM.toast === "function") RM.toast(msg);
        } catch (e) {}
    }

    /* ---------- 1. 钱包读写与迁移 ---------- */

    /** 读取 mineDaily 的已清洗打卡表；RMDaily 尚未就绪时直接读 Store 兜底。 */
    function getChecks() {
        try {
            if (window.RMDaily && typeof RMDaily.getChecks === "function") return RMDaily.getChecks();
            var saved = window.Store ? Store.getJSON("mineDaily", null) : null;
            if (saved && typeof saved === "object" && saved.checks && typeof saved.checks === "object") {
                return saved.checks;
            }
        } catch (e) {}
        return {};
    }

    /** 当前累计获得 / 余额 / 拥有数量汇总。 */
    function getSummary() {
        return Core.walletSummary(getChecks(), wallet);
    }

    /** 按「spent + owned」写回 Store，绝不写入余额或累计获得。 */
    function saveWallet() {
        try {
            if (!window.Store) return;
            var w = Core.normalizeWallet(wallet);
            Store.setJSON(STORE_KEY, {
                spent: w.spent,
                owned: { bg: w.owned.bg.slice(), emoji: w.owned.emoji.slice() }
            });
        } catch (e) {
            if (window.RM && RM.warn) RM.warn("shop:save", e);
        }
    }

    /** 读取 brainCleared 标志（首次通关脑王后为 true）。 */
    function brainCleared() {
        try {
            return !!(window.Store && Store.get("brainCleared") === "true");
        } catch (e) {
            return false;
        }
    }

    /** 取个性定制当前使用的外观 id；接口缺失时按默认值兜底。 */
    function currentLooks() {
        try {
            if (window.RMPersonalize && typeof RMPersonalize.getState === "function") {
                var st = RMPersonalize.getState();
                return { bg: st.bg, mineEmoji: st.mineEmoji };
            }
        } catch (e) {}
        return { bg: "none", mineEmoji: "💣" };
    }

    /** 当前选中的付费外观若不在 owned 中，退回对应的免费默认项。 */
    function enforceOwnership() {
        if (!window.RMPersonalize) return;
        var st = currentLooks();
        if (Core.isLocked(wallet, "bg", st.bg) && typeof RMPersonalize.setBackground === "function") {
            RMPersonalize.setBackground("none");
        }
        if (Core.isLocked(wallet, "emoji", st.mineEmoji) && typeof RMPersonalize.setMineEmoji === "function") {
            RMPersonalize.setMineEmoji("💣");
        }
    }

    /**
     * 初始化读钱包：
     *   1) 无 mineShop 旧档：保留当时已选的在售付费外观（补进 owned，不扣币），
     *      但 😎 仍须脑王通关才发放；
     *   2) 已通关脑王但钱包没有 😎：补发；
     *   3) 当前外观不在 owned 中：退回初始背景 / 💣。
     */
    function loadWallet() {
        var raw = null;
        try {
            raw = window.Store ? Store.getJSON(STORE_KEY, null) : null;
        } catch (e) {
            raw = null;
        }
        var hadWallet = !!(raw && typeof raw === "object");
        wallet = Core.normalizeWallet(raw);
        var changed = false;

        if (!hadWallet) {
            var st = currentLooks();
            if (Core.isShopItem("bg", st.bg)) {
                var gb = Core.grant(wallet, "bg", st.bg);
                wallet = gb.wallet;
                changed = changed || gb.changed;
            }
            if (Core.isShopItem("emoji", st.mineEmoji)) {
                var ge = Core.grant(wallet, "emoji", st.mineEmoji);
                wallet = ge.wallet;
                changed = changed || ge.changed;
            }
        }
        if (brainCleared()) {
            var gs = Core.grant(wallet, "emoji", Core.BRAIN_REWARD_EMOJI);
            wallet = gs.wallet;
            changed = changed || gs.changed;
        }
        if (changed) saveWallet();
        enforceOwnership();
    }

    /* ---------- 2. 商店按钮与弹窗刷新 ---------- */

    /** 取商店入口节点与内部节点缓存。 */
    function cacheUI() {
        ui.btn = byId("shopBtn");
        ui.coins = byId("shopBtnCoins");
        ui.modal = byId("shopModal");
        if (!ui.modal) return;
        ui.balance = byId("shopBalance");
        ui.earned = byId("shopEarned");
        ui.spent = byId("shopSpent");
        ui.ownedBg = byId("shopOwnedBg");
        ui.ownedEmoji = byId("shopOwnedEmoji");
        ui.bgGrid = byId("shopBgGrid");
        ui.emojiGrid = byId("shopEmojiGrid");
        ui.preview = byId("shopPreviewModal");
        ui.previewStage = byId("shopPreviewStage");
        ui.previewCanvas = byId("shopPreviewCanvas");
        ui.previewTitle = byId("shopPreviewTitle");
        ui.previewGlyph = byId("shopPreviewGlyph");
        ui.previewDesc = byId("shopPreviewDesc");
        ui.previewBadge = byId("shopPreviewBadge");
        ui.previewState = byId("shopPreviewState");
        ui.previewCta = byId("shopPreviewCta");
        ui.previewClose = byId("shopPreviewClose");
    }

    /**
     * 刷新商店入口与（打开中的）弹窗：入口文字只显示当前可花硬币「N🪙」，
     * 同时通知个性定制重绘锁定角标；弹窗打开时重绘余额 / 拥有数量 / 商品。
     * @sideeffect 改写 #shopBtnCoins、标题与弹窗内容
     */
    function refresh() {
        cacheUI();
        var sum = getSummary();
        if (ui.coins) ui.coins.textContent = String(sum.balance);
        if (ui.btn) {
            ui.btn.title = "硬币商店 · 当前 " + sum.balance + "🪙 · 共获得 " + sum.earned + "🪙";
            ui.btn.setAttribute("aria-label", "硬币商店，当前硬币 " + sum.balance + " 枚");
            ui.btn.classList.toggle("has-coins", sum.balance > 0);
        }
        if (window.RMPersonalize && typeof RMPersonalize.refreshLocks === "function") {
            try { RMPersonalize.refreshLocks(); } catch (e) {}
        }
        if (ui.modal && ui.modal.style.display === "block") renderShop();
        if (previewBgId && ui.preview && ui.preview.style.display === "block") renderPreviewState();
    }

    /** 打开商店弹窗；可传入 {kind,id} 让目标商品高亮并滚动到可见区域。 */
    function openShop(target) {
        closeShopPreview();
        audio("confirm");
        if (typeof closeAllModals === "function") closeAllModals();
        if (typeof closeSidebarsExcept === "function") closeSidebarsExcept(null);
        cacheUI();
        if (!ui.modal) return;
        pendingLocate = target && target.kind && target.id ? { kind: target.kind, id: target.id } : null;
        ui.modal.style.display = "block";
        var body = ui.modal.querySelector(".game-modal-body");
        if (body) body.scrollTop = 0;
        renderShop();
        audio("modalOpen");
        /* 引导层 z-index 高于弹窗：弹窗打开时立刻刷新指引，避免气泡压住标题 */
        if (typeof guideRefresh === "function") guideRefresh();
    }

    /** 关闭商店弹窗。 */
    function closeShopModal() {
        closeShopPreview();
        cacheUI();
        if (ui.modal) ui.modal.style.display = "none";
        pendingLocate = null;
        clearTimeout(locateTimer);
        if (typeof guideRefresh === "function") guideRefresh();
    }

    /* ---------- 3. 商店弹窗渲染 ---------- */

    /** 当前在售项状态徽标：使用中 / 已拥有 / 未解锁价格。 */
    function itemState(kind, id, current) {
        var q = Core.quote(getChecks(), wallet, kind, id);
        var selected = kind === "bg" ? current.bg === id : current.mineEmoji === id;
        if (!q) return { cls: "", badge: "", title: "" };
        if (q.unlocked) {
            return {
                cls: selected ? " is-selected" : " is-owned",
                badge: selected ? "使用中" : "已拥有",
                title: (selected ? "当前正在使用" : "已拥有，点击使用") + " · " + q.item.name
            };
        }
        return {
            cls: " is-locked" + (q.affordable ? " can-buy" : " no-coins"),
            badge: "🔒 " + q.price + "🪙",
            title: q.item.name + " 未解锁，需要 " + q.price + "🪙" +
                (q.affordable ? "，点击兑换" : "（硬币不足，还差 " + q.missing + "🪙）")
        };
    }

    /**
     * 生成 6 张背景商品卡 HTML：外层 .shop-item 承载状态类与定位高亮，内部主按钮
     * 负责选择 / 兑换，左上角「预览」按钮单独打开预览窗口（不触发兑换）。
     */
    function renderBgCards(current) {
        var items = Core.itemsOf("bg");
        var html = "";
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var st = itemState("bg", item.id, current);
            html += '<div class="shop-item shop-bg-item' + st.cls + '" data-shop-kind="bg" data-shop-id="' +
                esc(item.id) + '">' +
                '<button type="button" class="shop-item-main shop-bg-main" title="' + esc(st.title) +
                    '" aria-label="' + esc(st.title) + '">' +
                    '<span class="shop-bg-thumb" style="background:' + esc(item.thumb) + ';">' +
                        '<span class="shop-bg-glyph" aria-hidden="true">' + item.glyph + '</span>' +
                        '<span class="shop-bg-shade" aria-hidden="true"></span>' +
                    '</span>' +
                    '<span class="shop-item-name">' + esc(item.name) + '</span>' +
                    '<span class="shop-item-meta">' + esc(st.badge) + '</span>' +
                '</button>' +
                '<button type="button" class="shop-preview-btn" data-preview-bg="' + esc(item.id) +
                    '" title="预览「' + esc(item.name) + '」" aria-label="预览背景：' + esc(item.name) + '">预览</button>' +
            '</div>';
        }
        return html;
    }

    /** 生成 34 张普通雷商品卡 HTML。 */
    function renderEmojiCards(current) {
        var items = Core.itemsOf("emoji");
        var html = "";
        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var st = itemState("emoji", item.id, current);
            html += '<button type="button" class="shop-item shop-emoji-item' + st.cls + '" data-shop-kind="emoji" data-shop-id="' +
                esc(item.id) + '" title="' + esc(st.title) + '" aria-label="' + esc(st.title) + '">' +
                '<span class="shop-emoji-glyph" aria-hidden="true">' + item.id + '</span>' +
                '<span class="shop-item-name">' + esc(item.name) + '</span>' +
                '<span class="shop-item-meta">' + esc(st.badge) + '</span>' +
            '</button>';
        }
        return html;
    }

    /** 在弹窗内按 kind/id 找商品卡；忽略当前正在查找的旧高亮。 */
    function findItemEl(kind, id) {
        if (!ui.modal) return null;
        var nodes = ui.modal.querySelectorAll(".shop-item");
        for (var i = 0; i < nodes.length; i++) {
            if (nodes[i].getAttribute("data-shop-kind") === kind &&
                nodes[i].getAttribute("data-shop-id") === id) return nodes[i];
        }
        return null;
    }

    /** 把目标商品滚到弹窗可视区中部，并短暂加高亮类（.is-target）。 */
    function highlightTarget(target) {
        var el = findItemEl(target.kind, target.id);
        if (!el) return;
        el.classList.add("is-target");
        var run = function() {
            try {
                if (el.scrollIntoView) el.scrollIntoView({ behavior: "smooth", block: "center" });
            } catch (e) {
                try { if (el.scrollIntoView) el.scrollIntoView(); } catch (e2) {}
            }
        };
        if (window.requestAnimationFrame) {
            requestAnimationFrame(function() { setTimeout(run, 30); });
        } else {
            setTimeout(run, 0);
        }
        clearTimeout(locateTimer);
        locateTimer = setTimeout(function() {
            try { el.classList.remove("is-target"); } catch (e) {}
        }, 2200);
    }

    /**
     * 重绘商店弹窗：余额 / 累计获得 / 已花费、已拥有 n/m、6 个背景卡与 34 个
     * 普通雷卡；保持弹窗内滚动位置，并在有 pendingLocate 时高亮定位目标。
     * @sideeffect 改写弹窗内各节点
     */
    function renderShop() {
        cacheUI();
        if (!ui.modal) return;
        var sum = getSummary();
        if (ui.balance) ui.balance.textContent = String(sum.balance);
        if (ui.earned) ui.earned.textContent = String(sum.earned);
        if (ui.spent) ui.spent.textContent = String(sum.spent);
        if (ui.ownedBg) ui.ownedBg.textContent = sum.ownedBg + "/" + sum.totalBg;
        if (ui.ownedEmoji) ui.ownedEmoji.textContent = sum.ownedEmoji + "/" + sum.totalEmoji;
        var body = ui.modal.querySelector(".game-modal-body");
        var keepScroll = body ? body.scrollTop : 0;
        var current = currentLooks();
        if (ui.bgGrid) ui.bgGrid.innerHTML = renderBgCards(current);
        if (ui.emojiGrid) ui.emojiGrid.innerHTML = renderEmojiCards(current);
        if (body) body.scrollTop = keepScroll;
        if (pendingLocate) {
            var target = pendingLocate;
            pendingLocate = null;
            highlightTarget(target);
        }
    }

    /* ---------- 3.1 稀有背景实时预览窗口 ---------- */

    /**
     * 刷新预览窗口里的拥有 / 使用状态与操作按钮：
     *   使用中 → 按钮禁用；已拥有未使用 →「使用此背景」；未解锁 → 显示价格与
     *   「前往兑换」或硬币不足差额。不读写钱包。
     * @sideeffect 改写 #shopPreviewState / #shopPreviewCta
     */
    function renderPreviewState() {
        if (!previewBgId) return;
        var q = Core.quote(getChecks(), wallet, "bg", previewBgId);
        if (!q) return;
        var current = currentLooks();
        var selected = current.bg === previewBgId;
        var stateText, ctaText, disabled = false;
        if (q.owned) {
            stateText = selected ? "✅ 使用中" : "已拥有 · 可随时使用";
            ctaText = selected ? "已在使用" : "使用此背景";
            disabled = selected;
        } else {
            stateText = "🔒 未解锁 · 需要 " + q.price + "🪙";
            ctaText = q.affordable ? "前往兑换（" + q.price + "🪙）" : "硬币不足 · 还差 " + q.missing + "🪙";
        }
        if (ui.previewState) ui.previewState.textContent = stateText;
        if (ui.previewCta) {
            ui.previewCta.textContent = ctaText;
            ui.previewCta.disabled = disabled;
            ui.previewCta.classList.toggle("is-locked", !q.owned);
        }
    }

    /**
     * 打开稀有背景预览窗口：先用商品缩略渐变做立即可见的“预览示意”，随后
     * 在独立画布上启动 20-webgl-bg 的 startPreview() 实时 WebGL 预览（固定传入
     * null 使用背景自带原始配色，不跟随当前三态主题色）；引擎缺失 / WebGL
     * 不可用时自动保留 CSS 示意，不影响关闭与兑换。
     * @param {string} id 背景 id
     * @sideeffect 显示 #shopPreviewModal、启动 / 停止预览引擎
     */
    function openPreview(id) {
        cacheUI();
        var item = Core.findItem("bg", id);
        if (!item || !ui.preview) return;
        previewBgId = item.id;
        if (ui.previewTitle) ui.previewTitle.textContent = item.name;
        if (ui.previewGlyph) ui.previewGlyph.textContent = item.glyph;
        if (ui.previewDesc) ui.previewDesc.textContent = item.desc || "";
        if (ui.previewStage) {
            ui.previewStage.style.background = item.thumb;
            ui.previewStage.classList.remove("is-live");
        }
        if (ui.previewBadge) ui.previewBadge.textContent = "预览示意";
        renderPreviewState();
        ui.preview.style.display = "block";
        audio("modalOpen");
        var engine = window.RMShaderBG;
        var canLive = !!(engine && typeof engine.startPreview === "function" && item.shader &&
            (!engine.isSupported || engine.isSupported()));
        if (!canLive) return;
        var launch = function() {
            if (previewBgId !== item.id) return;
            /* 预览固定使用背景自带的原始配色：主题色参数传 null，不读取当前三态
             * 色系 / 主题色跟随开关，避免预览与实际拥有的默认观感不一致 */
            var ok = false;
            try { ok = !!engine.startPreview(ui.previewCanvas, item.shader, null); } catch (e) { ok = false; }
            if (ok && previewBgId === item.id) {
                if (ui.previewStage) ui.previewStage.classList.add("is-live");
                if (ui.previewBadge) ui.previewBadge.textContent = "预览中";
                try { engine.resizePreview(); } catch (e2) {}
            } else {
                try { engine.stopPreview(); } catch (e3) {}
                if (ui.previewStage) ui.previewStage.classList.remove("is-live");
                if (ui.previewBadge) ui.previewBadge.textContent = "预览示意";
            }
        };
        if (window.requestAnimationFrame) requestAnimationFrame(launch);
        else setTimeout(launch, 0);
    }

    /**
     * 关闭预览窗口并停止独立预览引擎；不影响商店弹窗与当前页面背景。
     * @sideeffect 隐藏 #shopPreviewModal、停止 preview rAF
     */
    function closeShopPreview() {
        var wasOpen = !!(ui.preview && ui.preview.style.display === "block");
        previewBgId = null;
        clearTimeout(previewResizeTimer);
        try {
            if (window.RMShaderBG && typeof RMShaderBG.stopPreview === "function") RMShaderBG.stopPreview();
        } catch (e) {}
        if (ui.preview) ui.preview.style.display = "none";
        if (ui.previewStage) ui.previewStage.classList.remove("is-live");
        if (wasOpen && typeof guideRefresh === "function") guideRefresh();
    }

    /** 预览窗口操作：已拥有则应用，未解锁则关闭预览并在商店上弹出兑换确认。 */
    function onPreviewAction() {
        if (!previewBgId) return;
        var id = previewBgId;
        var q = Core.quote(getChecks(), wallet, "bg", id);
        if (!q) return;
        if (q.owned) {
            if (currentLooks().bg !== id) {
                applyItem("bg", id);
                refresh();
            } else {
                renderPreviewState();
            }
            return;
        }
        closeShopPreview();
        requestUnlock("bg", id, "shop");
    }

    /* 视口尺寸变化时防抖重适配预览画布（预览打开期间） */
    function schedulePreviewResize() {
        if (!previewBgId) return;
        clearTimeout(previewResizeTimer);
        previewResizeTimer = setTimeout(function() {
            if (!previewBgId) return;
            try {
                if (window.RMShaderBG && typeof RMShaderBG.resizePreview === "function") RMShaderBG.resizePreview();
            } catch (e) {}
        }, 140);
    }

    /* ---------- 4. 兑换与未解锁交互 ---------- */

    /** 应用已有权使用的外观；成功后播放确认音并刷新界面。 */
    function applyItem(kind, id) {
        var ok = false;
        try {
            if (kind === "bg") ok = !!(window.RMPersonalize && RMPersonalize.setBackground(id));
            else ok = !!(window.RMPersonalize && RMPersonalize.setMineEmoji(id));
        } catch (e) {
            if (window.RM && RM.warn) RM.warn("shop:apply", e);
        }
        if (ok) audio("confirm");
        return ok;
    }

    /** 真正执行购买：扣币、写入 owned、保存钱包、应用外观并提示结果。 */
    function buyItem(kind, id) {
        var res = Core.purchase(getChecks(), wallet, kind, id);
        if (!res.ok) {
            if (res.reason === "insufficient") {
                toast("🪙 硬币不足，还差 " + (res.quote ? res.quote.missing : 0) + " 枚");
            } else if (res.reason === "owned") {
                toast("该外观已经拥有");
            }
            refresh();
            return false;
        }
        wallet = res.wallet;
        saveWallet();
        var applied = applyItem(kind, id);
        refresh();
        var item = Core.findItem(kind, id);
        toast("🪙 兑换成功：「" + (item ? item.name : id) + "」" + (applied ? "，已切换为当前外观" : ""));
        return true;
    }

    /** 脑王认证（😎）的专属解锁说明弹窗：不出售、不扣币。 */
    function showBrainRewardInfo() {
        if (typeof openConfirmModal !== "function") return;
        audio("locked");
        openConfirmModal({
            icon: "😎",
            title: "「脑王认证」未解锁",
            body: "首次通关「🤯 脑王」难度后自动解锁，<br>不在硬币商店出售，也无需硬币兑换。",
            buttons: [ { label: "知道了", cls: "rm-btn-cancel", act: "cancel" } ],
            onAction: function() {}
        });
    }

    /** 设置栏点击未解锁项：先提示「未解锁，确定前往兑换？」，确认后打开商店定位。 */
    function promptFromSettings(q) {
        if (typeof openConfirmModal !== "function") return;
        audio("locked");
        openConfirmModal({
            icon: "🔒",
            title: "未解锁",
            body: "「" + esc(q.item.name) + "」需要 <b>" + q.price + "🪙</b>，当前 <b>" +
                q.summary.balance + "🪙</b>。<br>未解锁，确定前往兑换？",
            buttons: [
                { label: "前往兑换", cls: "rm-btn-primary", act: "go" },
                { label: "取消", cls: "rm-btn-cancel", act: "cancel" }
            ],
            onAction: function(act) {
                if (act !== "go") return;
                openShop({ kind: q.kind, id: q.id });
            }
        });
    }

    /** 商店内点击未解锁项：硬币足够时询问是否兑换；不足时说明差额并引导去每日挑战。 */
    function promptFromShop(q) {
        if (typeof openConfirmModal !== "function") return;
        audio("locked");
        if (q.affordable) {
            openConfirmModal({
                icon: "🪙",
                title: "是否兑换？",
                body: "「" + esc(q.item.name) + "」需要 <b>" + q.price + "🪙</b>，当前 <b>" +
                    q.summary.balance + "🪙</b>。<br>未解锁，确定兑换吗？",
                buttons: [
                    { label: "兑换", cls: "rm-btn-primary", act: "buy" },
                    { label: "取消", cls: "rm-btn-cancel", act: "cancel" }
                ],
                onAction: function(act) {
                    if (act === "buy") buyItem(q.kind, q.id);
                }
            });
        } else {
            openConfirmModal({
                icon: "🪙",
                title: "是否兑换？",
                body: "「" + esc(q.item.name) + "」需要 <b>" + q.price + "🪙</b>，当前 <b>" +
                    q.summary.balance + "🪙</b>，还差 <b>" + q.missing + "🪙</b>。<br>" +
                    "硬币不足，暂时无法兑换；完成每日挑战任务可获得硬币。",
                buttons: [
                    { label: "前往每日挑战", cls: "rm-btn-primary", act: "daily" },
                    { label: "取消", cls: "rm-btn-cancel", act: "cancel" }
                ],
                onAction: function(act) {
                    if (act !== "daily") return;
                    if (typeof closeAllModals === "function") closeAllModals();
                    if (typeof openDailyModal === "function") openDailyModal();
                }
            });
        }
    }

    /**
     * 未解锁外观的统一入口。source="settings"（默认）时只提示并打开商店定位；
     * source="shop" 时在商店内直接询问是否扣币兑换（或提示差额）。
     * 非在售内容：只处理 😎 脑王认证的说明，其余未知 id 忽略。
     * @param {string} kind "bg" | "emoji"
     * @param {string} id 外观 id
     * @param {string} [source="settings"] 触发来源
     */
    function requestUnlock(kind, id, source) {
        var q = Core.quote(getChecks(), wallet, kind, id);
        if (!q) {
            if (kind === "emoji" && id === Core.BRAIN_REWARD_EMOJI) showBrainRewardInfo();
            return;
        }
        /* 😎 脑王认证不是在售商品：未拥有时只提示脑王首通条件，绝不进入报价 / 兑换 */
        if (q.special) {
            if (q.owned) {
                applyItem(kind, id);
                refresh();
            } else {
                showBrainRewardInfo();
            }
            return;
        }
        if (q.unlocked) {
            applyItem(kind, id);
            refresh();
            return;
        }
        if (source === "shop") promptFromShop(q);
        else promptFromSettings(q);
    }

    /**
     * 商店弹窗点击委托：已解锁项直接使用；未解锁项走 source="shop" 的确认。
     * @sideeffect 可能改变外观 / 弹确认框
     */
    function onShopClick(e) {
        /* 商品点击可能触发重绘（innerHTML 替换）：必须阻止冒泡，否则 document 的
         * “点卡片外关闭”监听会因旧目标已摘出 DOM 而误关商店 */
        if (e.stopPropagation) e.stopPropagation();
        var previewBtn = e.target && e.target.closest ? e.target.closest("[data-preview-bg]") : null;
        if (previewBtn) {
            var previewId = previewBtn.getAttribute("data-preview-bg");
            if (previewId) openPreview(previewId);
            return;
        }
        var btn = e.target && e.target.closest ? e.target.closest(".shop-item") : null;
        if (!btn) return;
        var kind = btn.getAttribute("data-shop-kind");
        var id = btn.getAttribute("data-shop-id");
        if (!kind || !id) return;
        var q = Core.quote(getChecks(), wallet, kind, id);
        if (!q) return;
        if (q.unlocked) {
            applyItem(kind, id);
            refresh();
        } else {
            requestUnlock(kind, id, "shop");
        }
    }

    /* ---------- 5. 脑王奖励与旧档补发 ---------- */

    /**
     * 首次通关脑王时由 08-ui#checkWin 调用：把 😎「脑王认证」写入 owned 并刷新。
     * 已拥有时无副作用，重复调用安全。
     * @returns {boolean} 本次是否新解锁
     * @sideeffect 写钱包、刷新商店与个性定制锁定角标
     */
    function unlockBrainReward() {
        var res = Core.grant(wallet, "emoji", Core.BRAIN_REWARD_EMOJI);
        if (!res.changed) {
            refresh();
            return false;
        }
        wallet = res.wallet;
        saveWallet();
        refresh();
        return true;
    }

    /* ---------- 6. 按钮摆放与弹窗外部关闭 ---------- */

    /**
     * 按视口宽度摆放唯一的商店按钮：桌面端紧跟每日挑战按钮（由样式固定在
     * 其下方）；≤700px 时移入底部可折叠按钮条 .right-sidebar-container，
     * 与创造 / 设置按钮同排，随工具条一起收起 / 展开。
     * @sideeffect 移动 #shopBtn 的 DOM 位置
     */
    function placeShopButton() {
        var btn = byId("shopBtn");
        if (!btn) return;
        var isMobile = mobileQuery ? mobileQuery.matches : window.innerWidth <= 700;
        if (isMobile) {
            var bar = document.querySelector(".right-sidebar-container");
            if (bar && btn.parentNode !== bar) bar.insertBefore(btn, bar.firstChild);
        } else {
            var daily = byId("dailyBtn");
            if (daily && daily.parentNode) {
                if (btn.parentNode !== daily.parentNode || btn.previousElementSibling !== daily) {
                    daily.parentNode.insertBefore(btn, daily.nextSibling);
                }
            }
        }
    }

    /* ---------- 7. 初始化与对外接口 ---------- */

    window.RMShop = {
        open: openShop,
        close: closeShopModal,
        refresh: refresh,
        closePreview: closeShopPreview,
        requestUnlock: requestUnlock,
        unlockBrainReward: unlockBrainReward,
        isLocked: function(kind, id) { return Core.isLocked(wallet, kind, id); },
        lockLabel: function(kind, id) { return Core.lockLabel(kind, id); },
        getWallet: function() { return Core.normalizeWallet(wallet); },
        getSummary: getSummary
    };
    window.openShopModal = function() { openShop(); };
    window.closeShopModal = closeShopModal;

    /**
     * 模块初始化：缓存节点、读钱包、摆放按钮、挂弹窗点击 / 外部关闭 / Esc /
     * 视口变化监听，并做首次刷新。
     * @sideeffect 读写 DOM 与 Store，注册事件监听
     */
    function init() {
        cacheUI();
        loadWallet();
        placeShopButton();
        refresh();
        if (ui.modal) ui.modal.addEventListener("click", onShopClick);
        if (ui.preview) {
            ui.preview.addEventListener("click", function(e) {
                if (e.target === ui.preview) closeShopPreview();
            });
        }
        if (ui.previewCta) ui.previewCta.addEventListener("click", onPreviewAction);
        if (ui.previewClose) ui.previewClose.addEventListener("click", closeShopPreview);
        window.addEventListener("resize", schedulePreviewResize);
        if (mobileQuery) {
            if (mobileQuery.addEventListener) mobileQuery.addEventListener("change", placeShopButton);
            else if (mobileQuery.addListener) mobileQuery.addListener(placeShopButton);
        } else {
            window.addEventListener("resize", placeShopButton);
        }
        document.addEventListener("click", function(e) {
            var m = byId("shopModal");
            if (!m || m.style.display !== "block") return;
            /* 确认框位于商店之上：点确认框按钮 / 遮罩不应连带关闭商店
             *（08-ui 的按钮已 stopPropagation，这里兜底遮罩与键盘） */
            if (e.target && e.target.closest &&
                (e.target.closest(".rm-confirm-modal") || e.target.closest(".rm-confirm-overlay"))) return;
            /* 预览窗口位于商店之上：点预览层 / 预览卡片不应连带关闭商店 */
            if (e.target && e.target.closest && e.target.closest(".shop-preview-layer")) return;
            var card = m.querySelector(".game-modal-card");
            if (e.target === m) closeShopModal();
            else if (card && e.target && !card.contains(e.target) &&
                !(e.target.closest && e.target.closest("#shopBtn"))) closeShopModal();
        });
        document.addEventListener("keydown", function(e) {
            if (e.key !== "Escape") return;
            var cf = document.querySelector(".rm-confirm-modal");
            if (cf && cf.style.display === "block") {
                if (typeof closeConfirmModal === "function") closeConfirmModal();
                return;
            }
            if (ui.preview && ui.preview.style.display === "block") {
                closeShopPreview();
                return;
            }
            var m = byId("shopModal");
            if (m && m.style.display === "block") closeShopModal();
        });
    }

    init();
})();
