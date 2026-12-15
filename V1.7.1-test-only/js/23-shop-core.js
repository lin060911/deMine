/* ==========================================================================
 * 模块 23 · 硬币商店核心（js/23-shop-core.js）
 *
 * 职责：提供硬币商店的纯数据与纯计算——在售清单（6 套 WebGL 背景、
 *   34 个普通雷样式）、价格、免费 / 特殊内容的归属，以及钱包的清洗、
 *   累计获得推导、是否拥有、余额、兑换报价与购买结果。
 * 依赖：RMDailyCore（21-daily-core，用于由打卡表推导累计获得硬币）；
 *   不依赖 Store、DOM 或任何游戏全局，可被主页面与测试网页共同加载。
 * 对外：window.RMShopCore（SHOP_BGS、SHOP_EMOJIS、PRICES、FREE_BGS、
 *   FREE_EMOJIS、BRAIN_REWARD_EMOJI、normalizeWallet、findItem、itemsOf、
 *   priceFor、isFree、isShopItem、isSpecial、isUnlocked、isLocked、
 *   ownedCount、walletSummary、quote、purchase、grant、lockLabel）。
 * 约束：
 *   1) 钱包只存 { spent, owned:{ bg:[...], emoji:[...] } }，绝不存余额或累计
 *      获得；余额永远按 walletSummary() 的「累计获得 − 已花费」现算。
 *   2) 累计获得只由 mineDaily 打卡表推导：每日完成任务数 × 1 + 当日完成
 *      全部四个任务的额外 1；重玩同一任务不会产生新的任务 id。
 *   3) 商店首期只卖 34 个普通雷（💣 与 😎 脑王认证不在售）；😎 通过首次
 *      通关脑王自动解锁，写入同一 owned.emoji 但不计入商店分母。
 *   4) 普通雷清单与 19-personalize 的 MINE_EMOJIS 保持一致：顺序为
 *      💣 → 下列 34 个在售项 → 😎；背景清单与 19-personalize 的 BG_DEFS 中
 *      6 套 shader 背景一致。修改任一侧时需同步另一侧与 README / 测试页。
 * ========================================================================== */

(function() {
    "use strict";

    /* 每日奖励推导：由 21-daily-core 提供 coinBreakdown；兼容测试页按顺序加载 */
    var Core = window.RMDailyCore || null;

    /* ---------- 1. 在售清单与免费 / 特殊内容 ---------- */

    var PRICES = { bg: 10, emoji: 2 };

    /* 6 套 WebGL 着色器背景（与 19-personalize 中 type: "shader" 的 6 项一致）：
     * shader 为 20-webgl-bg 的着色器名，desc 用于商店预览窗口说明。 */
    var SHOP_BGS = [
        { id: "silk", name: "丝绸", glyph: "〰", shader: "silk", desc: "丝绸质感，鼠标可搅动",
          thumb: "linear-gradient(135deg,#071014,#e9514e 38%,#e2a33b 72%,#f6e7c1)" },
        { id: "latent", name: "隐现", glyph: "▨", shader: "latent", desc: "隐现的像素光带",
          thumb: "linear-gradient(135deg,#070512,#4c1d95 35%,#0e7490 68%,#f472b6)" },
        { id: "auroraLake", name: "极光", glyph: "✦", shader: "aurora", desc: "极光与湖面倒影",
          thumb: "linear-gradient(180deg,#04121c,#0a5c4a 34%,#22c55e 52%,#0b3d3a 76%,#06181c)" },
        { id: "fog", name: "烟雾", glyph: "☁", shader: "fog", desc: "浮尘微光",
          thumb: "linear-gradient(160deg,#0e0e1c,#3b3f88 48%,#b8c4ff 88%)" },
        { id: "ripple", name: "波纹", glyph: "≈", shader: "ripple", desc: "泳池水光",
          thumb: "linear-gradient(160deg,#083344,#0e7490 40%,#67e8f9 72%,#fef3c7)" },
        { id: "moon", name: "月夜湖面", glyph: "🌙", shader: "moon", desc: "月光、水面涟漪",
          thumb: "linear-gradient(180deg,#050b1a 0%,#0b2a5a 42%,#4070e6 68%,#0a2240 100%)" }
    ];

    /* 34 个在售普通雷样式：即 19-personalize 的 MINE_EMOJIS 去掉首项 💣
     * 与末项 😎（脑王认证，特殊解锁，不出售）。 */
    var SHOP_EMOJIS = [
        { id: "🚩", name: "标记" },
        { id: "💩", name: "便便" },
        { id: "🐶", name: "旺财" },
        { id: "🐱", name: "咪咪" },
        { id: "🐰", name: "团子" },
        { id: "🐮", name: "牛啊" },
        { id: "🐸", name: "蛙啊" },
        { id: "🦐", name: "Niko" },
        { id: "🐳", name: "DeepSeek" },
        { id: "🐣", name: "259" },
        { id: "🏀", name: "篮球" },
        { id: "🎱", name: "黑8" },
        { id: "💰", name: "小金库" },
        { id: "🍟", name: "薯条" },
        { id: "🍉", name: "吃瓜" },
        { id: "🍎", name: "万有引力" },
        { id: "🌵", name: "仙人" },
        { id: "🍀", name: "幸运" },
        { id: "🤣", name: "哈哈哈" },
        { id: "🥰", name: "我喜欢你" },
        { id: "🫪", name: "我的妈呀" },
        { id: "🦄", name: "独角" },
        { id: "🐼", name: "胖达" },
        { id: "🐡", name: "炸开" },
        { id: "🕊️", name: "鸽鸽" },
        { id: "🐝", name: "活力" },
        { id: "⚓", name: "锚" },
        { id: "⛄", name: "融化" },
        { id: "✈️", name: "起飞" },
        { id: "🍌", name: "大香蕉" },
        { id: "🪦", name: "RIP" },
        { id: "🤬", name: "艹" },
        { id: "😇", name: "L1Nzy" },
        { id: "🏆", name: "BLG牛逼" }
    ];

    /* 免费内容：初始 + 5 套轻量场景背景；初始普通雷 💣。三态色系全部免费，
     * 不属于商店钱包的管理范围。 */
    var FREE_BGS = [ "none", "solidCream", "solidMist", "sakura", "ghosts", "candy" ];
    var FREE_EMOJIS = [ "💣" ];
    var BRAIN_REWARD_EMOJI = "😎";
    var BRAIN_REWARD_NAME = "脑王认证";

    /* ---------- 2. 基础查询 ---------- */

    function hasOwn(o, k) {
        return Object.prototype.hasOwnProperty.call(o, k);
    }

    function indexOfId(list, id) {
        for (var i = 0; i < list.length; i++) if (list[i].id === id) return i;
        return -1;
    }

    /** 在售清单（返回内部数组，调用方只读）。 */
    function itemsOf(kind) {
        if (kind === "bg") return SHOP_BGS;
        if (kind === "emoji") return SHOP_EMOJIS;
        return [];
    }

    /** 在售项定义；未知 id 返回 null。 */
    function findItem(kind, id) {
        if (typeof id !== "string") return null;
        var list = itemsOf(kind);
        var i = indexOfId(list, id);
        return i === -1 ? null : list[i];
    }

    /** 单项价格（🪙）；未知类型返回 0。 */
    function priceFor(kind) {
        return hasOwn(PRICES, kind) ? PRICES[kind] : 0;
    }

    /** 是否在售（需要拥有才能使用）。 */
    function isShopItem(kind, id) {
        return !!findItem(kind, id);
    }

    /** 是否免费内容（不在商店出售、始终可用）。 */
    function isFree(kind, id) {
        if (kind === "bg") return FREE_BGS.indexOf(id) !== -1;
        if (kind === "emoji") return FREE_EMOJIS.indexOf(id) !== -1;
        return false;
    }

    /** 是否为脑王首通特殊奖励（😎 脑王认证）。 */
    function isSpecial(kind, id) {
        return kind === "emoji" && id === BRAIN_REWARD_EMOJI;
    }

    /* ---------- 3. 钱包清洗与拥有判断 ---------- */

    /** 非负整数清洗：非法值回退 0。 */
    function nonNegInt(v) {
        var n = Math.floor(Number(v));
        return isFinite(n) && n > 0 ? n : 0;
    }

    /**
     * 把任意来源（存档 / 导入 / 测试）的钱包规整为白名单结构：
     *   { spent:非负整数, owned:{ bg:[在售背景 id], emoji:[在售 emoji 或 😎] } }
     * 仅保留合法 id 并去重；未知内容与旧余额字段一律丢弃。
     * @param {*} raw 原始钱包对象
     * @returns {{spent:number, owned:{bg:string[], emoji:string[]}}} 清洗结果
     */
    function normalizeWallet(raw) {
        var out = { spent: 0, owned: { bg: [], emoji: [] } };
        if (!raw || typeof raw !== "object") return out;
        out.spent = nonNegInt(raw.spent);
        var owned = raw.owned && typeof raw.owned === "object" ? raw.owned : null;
        if (!owned) return out;
        var kinds = [ "bg", "emoji" ];
        for (var ki = 0; ki < kinds.length; ki++) {
            var kind = kinds[ki];
            var list = Array.isArray(owned[kind]) ? owned[kind] : [];
            for (var i = 0; i < list.length; i++) {
                var id = list[i];
                if (typeof id !== "string" || out.owned[kind].indexOf(id) !== -1) continue;
                if (isShopItem(kind, id) || isSpecial(kind, id)) out.owned[kind].push(id);
            }
        }
        return out;
    }

    /** 钱包是否已拥有某项（免费内容恒为 true，未知内容为 false）。 */
    function isUnlocked(wallet, kind, id) {
        if (isFree(kind, id)) return true;
        if (!isShopItem(kind, id) && !isSpecial(kind, id)) return false;
        var w = normalizeWallet(wallet);
        return w.owned[kind].indexOf(id) !== -1;
    }

    /** 是否需要拥有而未拥有（设置栏 / 商店据此拦截并引导解锁）。 */
    function isLocked(wallet, kind, id) {
        return !isUnlocked(wallet, kind, id);
    }

    /** 已拥有商店在售项数量（免费内容与 😎 不计入）。 */
    function ownedCount(wallet, kind) {
        var w = normalizeWallet(wallet);
        var list = itemsOf(kind);
        var n = 0;
        for (var i = 0; i < list.length; i++) {
            if (w.owned[kind].indexOf(list[i].id) !== -1) n++;
        }
        return n;
    }

    /**
     * 授予拥有权（不扣币）：用于首次通关脑王的 😎 奖励与旧版外观迁移。
     * 免费 / 未知 / 已拥有的情况不产生变化。
     * @returns {{wallet:Object, changed:boolean}} 新钱包与是否变化
     */
    function grant(wallet, kind, id) {
        var w = normalizeWallet(wallet);
        if (isFree(kind, id) || !(isShopItem(kind, id) || isSpecial(kind, id))) {
            return { wallet: w, changed: false };
        }
        if (w.owned[kind].indexOf(id) !== -1) return { wallet: w, changed: false };
        var next = normalizeWallet(w);
        next.owned[kind].push(id);
        return { wallet: next, changed: true };
    }

    /**
     * 钱包汇总：累计获得由打卡表现算，余额 = 累计获得 − 已花费（不小于 0）。
     * 拥有数量只统计商店在售项，与「n/m」分母严格一致。
     * @param {Object} checks 打卡表
     * @param {Object} wallet 钱包（spent + owned）
     * @returns {{earned:number, spent:number, balance:number, taskCoins:number,
     *   fullClearDays:number, fullClearCoins:number, days:number, ownedBg:number,
     *   totalBg:number, ownedEmoji:number, totalEmoji:number}} 汇总
     */
    function walletSummary(checks, wallet) {
        var w = normalizeWallet(wallet);
        var bd = Core && typeof Core.coinBreakdown === "function"
            ? Core.coinBreakdown(checks)
            : { taskCoins: 0, fullClearDays: 0, fullClearCoins: 0, earned: 0, days: 0 };
        return {
            earned: bd.earned,
            spent: w.spent,
            balance: Math.max(0, bd.earned - w.spent),
            taskCoins: bd.taskCoins,
            fullClearDays: bd.fullClearDays,
            fullClearCoins: bd.fullClearCoins,
            days: bd.days,
            ownedBg: ownedCount(w, "bg"),
            totalBg: SHOP_BGS.length,
            ownedEmoji: ownedCount(w, "emoji"),
            totalEmoji: SHOP_EMOJIS.length
        };
    }

    /* ---------- 4. 报价与购买 ---------- */

    /**
     * 生成某商品（或 😎 特殊奖励）的当前报价：是否在售 / 免费 / 已拥有、
     * 单价、余额、是否买得起、还差多少。未知 id 返回 null。
     * @param {Object} checks 打卡表
     * @param {Object} wallet 钱包
     * @param {string} kind "bg" | "emoji"
     * @param {string} id 商品 id
     * @returns {?Object} 报价
     */
    function quote(checks, wallet, kind, id) {
        var item = findItem(kind, id);
        var special = isSpecial(kind, id);
        if (!item && !special) return null;
        var w = normalizeWallet(wallet);
        var sum = walletSummary(checks, w);
        var free = isFree(kind, id);
        var owned = w.owned[kind].indexOf(id) !== -1;
        var price = item ? priceFor(kind) : 0;
        return {
            kind: kind,
            id: id,
            item: item || { id: id, name: BRAIN_REWARD_NAME },
            shopItem: !!item,
            special: special,
            free: free,
            owned: owned,
            unlocked: free || owned,
            price: price,
            affordable: !!item && sum.balance >= price,
            missing: item ? Math.max(0, price - sum.balance) : 0,
            summary: sum
        };
    }

    /**
     * 纯购买计算：校验在售、未拥有与余额充足后，返回扣除硬币并加入 owned 的
     * 新钱包；不修改入参。已拥有 / 免费 / 硬币不足 / 未知 id 分别返回失败原因。
     * @param {Object} checks 打卡表
     * @param {Object} wallet 钱包
     * @param {string} kind "bg" | "emoji"
     * @param {string} id 商品 id
     * @returns {{ok:boolean, reason:string, wallet:Object, quote:?Object, paid:number}}
     *   购买结果；wallet 总是清洗后的钱包
     */
    function purchase(checks, wallet, kind, id) {
        var w = normalizeWallet(wallet);
        if (isFree(kind, id)) return { ok: false, reason: "free", wallet: w, quote: null, paid: 0 };
        var q = quote(checks, w, kind, id);
        if (!q) return { ok: false, reason: "unknown", wallet: w, quote: null, paid: 0 };
        if (q.free) return { ok: false, reason: "free", wallet: w, quote: q, paid: 0 };
        if (!q.shopItem) return { ok: false, reason: "special", wallet: w, quote: q, paid: 0 };
        if (q.owned) return { ok: false, reason: "owned", wallet: w, quote: q, paid: 0 };
        if (!q.affordable) return { ok: false, reason: "insufficient", wallet: w, quote: q, paid: 0 };
        var next = normalizeWallet(w);
        next.spent += q.price;
        next.owned[kind].push(id);
        return { ok: true, reason: "ok", wallet: next, quote: q, paid: q.price };
    }

    /** 设置栏锁定角标文案：在售项显示价格，😎 显示脑王专属。 */
    function lockLabel(kind, id) {
        if (isSpecial(kind, id)) return "🔒 脑王";
        if (!isShopItem(kind, id)) return "";
        return "🔒 " + priceFor(kind) + "🪙";
    }

    window.RMShopCore = {
        SHOP_BGS: SHOP_BGS,
        SHOP_EMOJIS: SHOP_EMOJIS,
        PRICES: PRICES,
        FREE_BGS: FREE_BGS,
        FREE_EMOJIS: FREE_EMOJIS,
        BRAIN_REWARD_EMOJI: BRAIN_REWARD_EMOJI,
        BRAIN_REWARD_NAME: BRAIN_REWARD_NAME,
        normalizeWallet: normalizeWallet,
        findItem: findItem,
        itemsOf: itemsOf,
        priceFor: priceFor,
        isFree: isFree,
        isShopItem: isShopItem,
        isSpecial: isSpecial,
        isUnlocked: isUnlocked,
        isLocked: isLocked,
        ownedCount: ownedCount,
        walletSummary: walletSummary,
        quote: quote,
        purchase: purchase,
        grant: grant,
        lockLabel: lockLabel
    };
})();
