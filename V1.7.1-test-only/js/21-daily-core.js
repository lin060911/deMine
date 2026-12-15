/* ==========================================================================
 * 模块 21 · 每日挑战核心（js/21-daily-core.js）
 *
 * 职责：提供每日挑战的数据与计算——四个固定任务的定义、本地日期键与
 *   种子派生、可复现的伪随机数发生器、按连续打卡天数生成按钮主题并给传入
 *   的按钮补齐小火星 / 火苗粒子、打卡统计（当前连续 / 总天数 / 最高连续）、
 *   GitHub 风格日历数据，以及由打卡记录推导的硬币奖励计算。
 * 依赖：无（不依赖 Store 与任何游戏全局，只可选地操作调用方传入的按钮节点，
 *   可被主页面与测试网页共同加载）。
 * 对外：window.RMDailyCore（TASKS、taskById、dateKey、isValidDateKey、
 *   keyFromDayNumber、dayNumberFromKey、dayNumberFromDate、seedFor、makeRandom、
 *   themeForStreak、applyButtonTheme、computeStats、buildCalendar、
 *   COIN_PER_TASK、COIN_FULL_CLEAR_BONUS、coinBreakdown、computeEarnedCoins）。
 * 设计要点：
 *   1) 同一天同一任务的棋盘必须对所有玩家一致：种子只取「本地日期 YYYY-MM-DD
 *      + 任务 id」，经 FNV-1a 散列后交给 mulberry32；不依赖玩家进度、系列
 *      开关或网络。
 *   2) 日期键一律按本地年月日生成与展示（打卡的"今天"由玩家本地时区决定），
 *      连续天数计算通过 Date.UTC 的"日序号"相减完成，避开夏令时造成的 23/25h。
 *   3) 硬币奖励不单独存余额：累计获得只由打卡表推导——每日完成任务数 × 1，
 *      再加上当日完成全部四个任务的额外 +1；同一天重复任务只算一次，
 *      因此每天最多 5🪙。钱包的 spent / owned 由商店模块另行持有。
 *   4) 按钮主题档位：0 黑灰 / 1 渐黄（1~6 天）/ 2 金底小火星（7~29 天）/
 *      3 红底火苗（30 天起）；样式表只消费 --daily-* 变量与粒子节点，
 *      测试网页复用同一函数。
 * ========================================================================== */

(function() {
    "use strict";

    /* ---------- 1. 任务定义 ---------- */

    /* 所有系列全开：仅作为每日任务出题时的临时系列视图，不会写回存档 */
    var ALL_SERIES = {
        basic: true, special: true, physics: true, symmetry: true, tactical: true, poker: true
    };

    /* 四个每日任务：前三个走经典自由出题（genFreeGame），最后一个走骨牌出题
     * （genTetrisGame）。size 为正方形边长，total 为总雷数，kinds 为地雷种类数
     * （含普通雷，骨牌局不使用）；hardcore / tetris 是开局快照，不读取玩家偏好。
     * 顺序即面板展示顺序。 */
    var TASKS = [
        {
            id: "basic",
            icon: "💣",
            name: "基本功",
            desc: "16×16 棋盘 · 总雷数 14 · 地雷种类 5 · 仅基础系列",
            mode: "经典模式",
            modeClass: "is-classic",
            size: 16,
            total: 14,
            kinds: 5,
            series: "basic",
            hardcore: false,
            tetris: false
        },
        {
            id: "quality",
            icon: "🗿",
            name: "高质量",
            desc: "14×14 棋盘 · 总雷数 12 · 地雷种类 10 · 全部系列临时开启",
            mode: "经典模式",
            modeClass: "is-classic",
            size: 14,
            total: 12,
            kinds: 10,
            series: "all",
            hardcore: false,
            tetris: false
        },
        {
            id: "hard",
            icon: "🪚",
            name: "硬实力",
            desc: "10×10 棋盘 · 总雷数 8 · 地雷种类 6 · 全部系列临时开启",
            mode: "硬核模式",
            modeClass: "is-hardcore",
            size: 10,
            total: 8,
            kinds: 6,
            series: "all",
            hardcore: true,
            tetris: false
        },
        {
            id: "tetris",
            icon: "🐻",
            name: "北冰洋",
            desc: "10×10 棋盘 · 8 块骨牌 · 俄罗斯方块模式",
            mode: "俄罗斯方块模式",
            modeClass: "is-tetris",
            size: 10,
            total: 8,
            kinds: 8,
            series: "all",
            hardcore: false,
            tetris: true
        }
    ];

    /**
     * 按 id 查找任务定义。
     * @param {string} id 任务 id
     * @returns {Object|null} 任务定义；未知 id 返回 null
     */
    function taskById(id) {
        for (var i = 0; i < TASKS.length; i++) {
            if (TASKS[i].id === id) return TASKS[i];
        }
        return null;
    }

    /* ---------- 2. 本地日期键与日序号 ---------- */

    /**
     * 两位补零。
     * @param {number} n 0~99 的整数
     * @returns {string} 补零后的两位字符串
     */
    function pad2(n) {
        return n < 10 ? "0" + n : "" + n;
    }

    /**
     * 把 Date 的本地年月日格式化为打卡键 YYYY-MM-DD。
     * @param {Date} date 日期对象
     * @returns {string} 本地日期键
     */
    function dateKey(date) {
        var d = date || new Date();
        return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
    }

    /**
     * 校验字符串是否为合法的 YYYY-MM-DD 日历日期（拒绝 2 月 30 日之类的假日期）。
     * @param {*} key 待校验值
     * @returns {boolean} 合法返回 true
     */
    function isValidDateKey(key) {
        if (typeof key !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false;
        var parts = key.split("-");
        var y = +parts[0], m = +parts[1], d = +parts[2];
        if (m < 1 || m > 12 || d < 1 || d > 31) return false;
        var dt = new Date(Date.UTC(y, m - 1, d));
        return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
    }

    /**
     * 把本地 Date 转成 UTC 日序号（自 1970-01-01 起的天数），用于跨天差值计算。
     * @param {Date} date 日期对象
     * @returns {number} 日序号
     */
    function dayNumberFromDate(date) {
        var d = date || new Date();
        return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
    }

    /**
     * 把打卡键解析为日序号；非法日期返回 NaN。
     * @param {string} key YYYY-MM-DD
     * @returns {number} 日序号或 NaN
     */
    function dayNumberFromKey(key) {
        if (!isValidDateKey(key)) return NaN;
        var p = key.split("-");
        return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5);
    }

    /**
     * 把日序号转回 YYYY-MM-DD，配合 UTC 取年月日避免时区偏移。
     * @param {number} n 日序号
     * @returns {string} YYYY-MM-DD
     */
    function keyFromDayNumber(n) {
        var d = new Date(n * 864e5);
        return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
    }

    /**
     * 把日序号拆成 UTC 年月日与星期（0=周日）。
     * @param {number} n 日序号
     * @returns {{year:number, month:number, day:number, weekday:number}} 日期分段
     */
    function partsFromDayNumber(n) {
        var d = new Date(n * 864e5);
        return {
            year: d.getUTCFullYear(),
            month: d.getUTCMonth() + 1,
            day: d.getUTCDate(),
            weekday: d.getUTCDay()
        };
    }

    /* ---------- 3. 种子与可复现随机数 ---------- */

    /**
     * FNV-1a 32 位字符串散列，作为种子派生函数。
     * @param {string} text 输入文本
     * @returns {number} 无符号 32 位散列值
     */
    function hashSeed(text) {
        var h = 2166136261 >>> 0;
        for (var i = 0; i < text.length; i++) {
            h ^= text.charCodeAt(i);
            h = Math.imul(h, 16777619) >>> 0;
        }
        return h >>> 0;
    }

    /**
     * 计算某天某任务的棋盘种子；任务之间与日期之间互不相同。
     * @param {string} dayKey 本地日期键 YYYY-MM-DD
     * @param {string} taskId 任务 id
     * @returns {number} 无符号 32 位种子
     */
    function seedFor(dayKey, taskId) {
        return hashSeed("RM-DAILY|" + dayKey + "|" + taskId);
    }

    /**
     * 创建 mulberry32 伪随机数发生器；同一种子在不同浏览器得到相同序列。
     * @param {number} seed 32 位种子
     * @returns {function():number} 返回 [0,1) 随机数的函数
     */
    function makeRandom(seed) {
        var a = seed >>> 0;
        return function() {
            a = (a + 0x6D2B79F5) | 0;
            var t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /* ---------- 4. 按钮主题 ---------- */

    /**
     * 数值保留两位小数，避免把浮点误差写进 CSS 变量。
     * @param {number} v 数值
     * @returns {number} 四舍五入到两位小数
     */
    function round2(v) {
        return Math.round(v * 100) / 100;
    }

    /**
     * 生成 CSS 颜色字符串（hsl / hsla）。
     * @param {number} h 色相（度）
     * @param {number} s 饱和度（%）
     * @param {number} l 亮度（%）
     * @param {number} [a] 透明度；缺省输出 hsl
     * @returns {string} CSS 颜色
     */
    function hsl(h, s, l, a) {
        var hh = ((round2(h) % 360) + 360) % 360;
        if (a == null) return "hsl(" + round2(hh) + ", " + round2(s) + "%, " + round2(l) + "%)";
        return "hsla(" + round2(hh) + ", " + round2(s) + "%, " + round2(l) + "%, " + round2(a) + ")";
    }

    /**
     * 按连续打卡天数计算按钮主题。
     *   tier 0  天数 = 0：常态黑灰色胶囊
     *   tier 1  1~6 天：墨灰逐渐变黄（固定金黄相 46°，饱和度 4%→96%）
     *   tier 2  7~29 天：深色金底 + 小火星，文字由金黄逐渐变橙红（色相 48°→14°）
     *   tier 3  30 天起：红底火苗 + 小火星最终形态
     * @param {number} streak 当前连续打卡天数
     * @returns {{tier:number, streak:number, vars:Object}} tier 与 CSS 变量表
     */
    function themeForStreak(streak) {
        var n = Math.max(0, Math.floor(Number(streak) || 0));
        var tier, vars;
        if (n <= 0) {
            tier = 0;
            vars = {
                "--daily-ink": "#4b5563",
                "--daily-bg": "rgba(255, 255, 255, .82)",
                "--daily-border": "rgba(255, 255, 255, .9)",
                "--daily-glow": "rgba(0, 0, 0, 0)",
                "--daily-spark": "#cbd5e1"
            };
        } else if (n <= 6) {
            tier = 1;
            var t = n / 6;
            /* 色相固定在金黄附近，只把饱和度从近灰逐步拉满，避免经过绿色 */
            var h = 46;
            var s = 4 + (96 - 4) * t;
            var l = 42 + (43 - 42) * t;
            vars = {
                "--daily-ink": hsl(h, s, l),
                "--daily-bg": "rgba(255, 255, 255, .82)",
                "--daily-border": hsl(h, 82, 52, .28 + .42 * t),
                "--daily-glow": hsl(h, 92, 55, .18 * t),
                "--daily-spark": hsl(h, 95, 58)
            };
        } else if (n <= 29) {
            tier = 2;
            var t2 = (n - 7) / 22;
            var h2 = 48 + (14 - 48) * t2;
            vars = {
                "--daily-ink": hsl(h2, 100, 64),
                "--daily-bg": "linear-gradient(160deg, " + hsl(h2, 78, 21) + ", " + hsl(h2 - 16, 82, 12) + ")",
                "--daily-border": hsl(h2, 92, 62, .78),
                "--daily-glow": hsl(h2, 95, 55, .55),
                "--daily-spark": hsl(h2, 100, 68)
            };
        } else {
            tier = 3;
            vars = {
                "--daily-ink": "#ffe3d1",
                "--daily-bg": "linear-gradient(160deg, #7d1d0c 0%, #3d0a06 58%, #230403 100%)",
                "--daily-border": "rgba(255, 104, 66, .92)",
                "--daily-glow": "rgba(255, 62, 32, .62)",
                "--daily-spark": "#ffb347"
            };
        }
        return { tier: tier, streak: n, vars: vars };
    }

    /**
     * 给按钮补齐粒子容器并按 tier 生成粒子：
     *   tier 2：若干颗小火星，各自拥有随机起点、随机水平 / 向上位移、随机大小、
     *           随机周期与负延迟（初始即处于动画中段，彼此不同步）；
     *   tier 3：在按钮底边生成 5 簇柔和火苗 + 较少的火星，火苗使用交替缓动、
     *           随机周期与负延迟，动作连续平滑。
     * 粒子坐标 / 位移 / 时长全部写成 CSS 变量，动画只做单方向的位移与透明度
     * 过渡，不在同一轮里来回折返，避免视觉上的“抽搐”。
     * @param {Element} el 按钮元素（需为 button.daily-btn）
     * @param {number} tier 主题档位（2 或 3）
     * @sideeffect 在按钮内创建或复用 .daily-btn-fx 并重建其子节点
     */
    function buildDailyFx(el, tier) {
        if (!el || !el.ownerDocument) return;
        var doc = el.ownerDocument;
        var fx = el.querySelector(".daily-btn-fx");
        if (!fx) {
            fx = doc.createElement("span");
            fx.className = "daily-btn-fx";
            fx.setAttribute("aria-hidden", "true");
            el.appendChild(fx);
        }
        while (fx.firstChild) fx.removeChild(fx.firstChild);
        var frag = doc.createDocumentFragment();
        var i, node;

        /* 最终形态的红焰火苗：沿按钮底边排布，随机高度 / 周期 / 倾斜 */
        if (tier === 3) {
            for (i = 0; i < 5; i++) {
                node = doc.createElement("i");
                node.className = "daily-flame";
                node.style.setProperty("--flame-x", (10 + i * 20 + (Math.random() * 8 - 4)).toFixed(1) + "%");
                node.style.setProperty("--flame-w", (8 + Math.random() * 5).toFixed(1) + "px");
                node.style.setProperty("--flame-h", (12 + Math.random() * 8).toFixed(1) + "px");
                node.style.setProperty("--flame-dur", (1.9 + Math.random() * 1.2).toFixed(2) + "s");
                node.style.setProperty("--flame-delay", (-Math.random() * 2.6).toFixed(2) + "s");
                var tiltA = Math.random() * 14 - 7;
                node.style.setProperty("--flame-tilt-a", tiltA.toFixed(1) + "deg");
                node.style.setProperty("--flame-tilt-b", (-tiltA * 0.8).toFixed(1) + "deg");
                frag.appendChild(node);
            }
        }

        /* 随机蹦出的小火星：每颗独立参数，负延迟让它们在页面出现时就已错开 */
        var count = tier === 3 ? 7 : 8;
        for (i = 0; i < count; i++) {
            node = doc.createElement("i");
            node.className = "daily-spark";
            var xPct = 8 + Math.random() * 84;
            var yPct = 16 + Math.random() * 66;
            /* 靠近两侧的火星向外弹，中间的火星主要向上弹 */
            var edge = (xPct - 50) / 50;
            var dx = edge * (4 + Math.random() * 8) + (Math.random() * 2 - 1) * 4;
            var dy = -(6 + Math.random() * 14);
            var dur = 1.6 + Math.random() * 1.8;
            node.style.setProperty("--spark-x", xPct.toFixed(1) + "%");
            node.style.setProperty("--spark-y", yPct.toFixed(1) + "%");
            node.style.setProperty("--spark-dx", dx.toFixed(1) + "px");
            node.style.setProperty("--spark-dy", dy.toFixed(1) + "px");
            node.style.setProperty("--spark-size", (2.2 + Math.random() * 2.2).toFixed(1) + "px");
            node.style.setProperty("--spark-dur", dur.toFixed(2) + "s");
            node.style.setProperty("--spark-delay", (-Math.random() * (dur + 0.4)).toFixed(2) + "s");
            node.style.setProperty("--spark-peak", (0.65 + Math.random() * 0.35).toFixed(2));
            frag.appendChild(node);
        }
        fx.appendChild(frag);
    }

    /**
     * 把主题写到按钮元素上：切换 daily-tier-0~3 类、下发 --daily-* 变量，并在
     * 档位变化时重建粒子（同一档位内重复刷新不重排粒子，避免动画被重置）。
     * @param {Element} el 按钮元素
     * @param {number} streak 当前连续打卡天数
     * @returns {Object} themeForStreak 的返回值
     */
    function applyButtonTheme(el, streak) {
        var theme = themeForStreak(streak);
        if (!el) return theme;
        for (var i = 0; i <= 3; i++) el.classList.remove("daily-tier-" + i);
        el.classList.add("daily-tier-" + theme.tier);
        el.setAttribute("data-tier", String(theme.tier));
        for (var k in theme.vars) {
            if (Object.prototype.hasOwnProperty.call(theme.vars, k)) el.style.setProperty(k, theme.vars[k]);
        }
        var prevFxTier = el.getAttribute("data-daily-fx-tier");
        if (theme.tier >= 2) {
            if (prevFxTier !== String(theme.tier) || !el.querySelector(".daily-btn-fx")) {
                buildDailyFx(el, theme.tier);
                el.setAttribute("data-daily-fx-tier", String(theme.tier));
            }
        } else {
            var fx = el.querySelector(".daily-btn-fx");
            if (fx && fx.parentNode) fx.parentNode.removeChild(fx);
            el.removeAttribute("data-daily-fx-tier");
        }
        return theme;
    }

    /* ---------- 5. 打卡统计与日历 ---------- */

    /**
     * 把某天的打卡值规整成任务 id 数组：兼容旧档的单个字符串与新增的
     * 多任务数组（数组内去重、忽略空值）；空数组 / 空值视为未打卡。
     * @param {*} value 打卡表中的单日值
     * @returns {string[]} 任务 id 列表（可能为空数组）
     */
    function tasksOfValue(value) {
        var out = [];
        if (Array.isArray(value)) {
            for (var i = 0; i < value.length; i++) {
                var id = value[i];
                if (typeof id === "string" && id && out.indexOf(id) === -1) out.push(id);
            }
        } else if (typeof value === "string" && value) {
            out.push(value);
        }
        return out;
    }

    /* ---------- 4.1 硬币奖励（由打卡记录推导，不单独存余额） ---------- */

    /* 每个已完成的不同任务固定 +1🪙；当日四个任务全部完成再额外 +1🪙。
     * 两值只作为展示 / 校验常量导出，累计获得永远由 coinBreakdown 现算。 */
    var COIN_PER_TASK = 1;
    var COIN_FULL_CLEAR_BONUS = 1;

    /**
     * 取某天打卡值中「已知任务 id」的去重列表：未知 id 不计入奖励，
     * 旧版单个字符串与新版数组都兼容。
     * @param {*} value 打卡表中的单日值
     * @returns {string[]} 已知任务 id 列表
     */
    function knownTaskIds(value) {
        var list = tasksOfValue(value);
        var out = [];
        for (var i = 0; i < list.length; i++) {
            if (taskById(list[i]) && out.indexOf(list[i]) === -1) out.push(list[i]);
        }
        return out;
    }

    /**
     * 由打卡表推导硬币奖励明细：
     *   任务硬币 = 所有日期上已完成的不同任务数之和；
     *   全清奖励 = 当日完成全部四个任务的日期数 × 1；
     *   累计获得 = 任务硬币 + 全清奖励。
     * 同一天重复完成同一任务在数组中只保留一个 id，因此天然不重复计分；
     * 未来新增任务时每多完成一种也会按任务数计算，全清奖励仍只发一次。
     * @param {Object} checks 打卡表 { "YYYY-MM-DD": "任务id" | ["任务id", ...] }
     * @returns {{taskCoins:number, fullClearDays:number, fullClearCoins:number,
     *   earned:number, days:number}} 奖励明细
     */
    function coinBreakdown(checks) {
        checks = checks && typeof checks === "object" ? checks : {};
        var taskCoins = 0;
        var fullClearDays = 0;
        var days = 0;
        for (var k in checks) {
            if (!Object.prototype.hasOwnProperty.call(checks, k)) continue;
            if (!isValidDateKey(k)) continue;
            var list = knownTaskIds(checks[k]);
            if (!list.length) continue;
            days++;
            taskCoins += list.length * COIN_PER_TASK;
            if (list.length >= TASKS.length) fullClearDays++;
        }
        var fullClearCoins = fullClearDays * COIN_FULL_CLEAR_BONUS;
        return {
            taskCoins: taskCoins,
            fullClearDays: fullClearDays,
            fullClearCoins: fullClearCoins,
            earned: taskCoins + fullClearCoins,
            days: days
        };
    }

    /**
     * 打卡表对应的累计获得硬币数（钱包余额由「累计获得 − 已花费」计算）。
     * @param {Object} checks 打卡表
     * @returns {number} 累计获得硬币
     */
    function computeEarnedCoins(checks) {
        return coinBreakdown(checks).earned;
    }

    /**
     * 计算打卡统计。
     *   当前连续：从今天起向前数连续打卡天数；今天尚未打卡但昨天已打卡时，
     *   仍从昨天起算（当天还没结束，不提前清零）。
     *   最高连续：全部历史中最长的一段连续打卡。
     *   总天数：所有已打卡日期去重后的数量。
     * @param {Object} checks 打卡表 { "YYYY-MM-DD": "任务id" | ["任务id", ...] }
     * @param {string} todayKey 今天的本地日期键
     * @returns {{current:number, total:number, best:number}} 统计结果
     */
    function computeStats(checks, todayKey) {
        checks = checks && typeof checks === "object" ? checks : {};
        var daySet = {};
        var nums = [];
        for (var k in checks) {
            if (!Object.prototype.hasOwnProperty.call(checks, k)) continue;
            if (!isValidDateKey(k)) continue;
            if (tasksOfValue(checks[k]).length === 0) continue;
            var n = dayNumberFromKey(k);
            if (!daySet[n]) {
                daySet[n] = true;
                nums.push(n);
            }
        }
        nums.sort(function(a, b) { return a - b; });
        var best = 0, run = 0, prev = null;
        for (var i = 0; i < nums.length; i++) {
            run = (prev !== null && nums[i] === prev + 1) ? run + 1 : 1;
            if (run > best) best = run;
            prev = nums[i];
        }
        var todayNum = dayNumberFromKey(todayKey);
        var cur = 0;
        if (!isNaN(todayNum)) {
            var cursor = daySet[todayNum] ? todayNum : (daySet[todayNum - 1] ? todayNum - 1 : null);
            while (cursor !== null && daySet[cursor]) {
                cur++;
                cursor--;
            }
        }
        return { current: cur, total: nums.length, best: best };
    }

    /**
     * 生成 GitHub 贡献图样式的日历数据：列为周（周日在最上），最后一列是
     * 本周；共 weeks 列（默认 53 周 ≈ 一年），今天之后的日期标记 future。
     * @param {Object} checks 打卡表
     * @param {Date} today 今天（按本地年月日取日期）
     * @param {number} [weeks=53] 显示的周列数
     * @returns {{cells:Array, months:Array, weeks:number, startKey:string, endKey:string, todayKey:string}}
     *   cells 含 key / col / row / year / month / day / checked / count / tasks /
     *   future / today / task（task 为当日首个完成任务，保留以兼容旧调用）；
     *   months 含 col / label，用于顶部月份刻度
     */
    function buildCalendar(checks, today, weeks) {
        checks = checks && typeof checks === "object" ? checks : {};
        var w = Math.max(1, Math.min(60, Math.floor(Number(weeks) || 53)));
        var now = today || new Date();
        var todayNum = dayNumberFromDate(now);
        var dow = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getDay();
        /* 起始周 = 今天所在周的周日，再向前推 (w-1) 周 */
        var startNum = todayNum - dow - (w - 1) * 7;
        var cells = [];
        var months = [];
        for (var col = 0; col < w; col++) {
            var monthStart = null;
            for (var row = 0; row < 7; row++) {
                var n = startNum + col * 7 + row;
                var key = keyFromDayNumber(n);
                var parts = partsFromDayNumber(n);
                var dayTasks = tasksOfValue(checks[key]);
                var checked = dayTasks.length > 0;
                cells.push({
                    key: key,
                    col: col,
                    row: row,
                    year: parts.year,
                    month: parts.month,
                    day: parts.day,
                    checked: checked,
                    count: dayTasks.length,
                    tasks: dayTasks,
                    future: n > todayNum,
                    today: n === todayNum,
                    task: checked ? dayTasks[0] : null
                });
                if (parts.day === 1) {
                    monthStart = { col: col, label: parts.month + "月", month: parts.month };
                }
            }
            if (monthStart) months.push(monthStart);
        }
        return {
            cells: cells,
            months: months,
            weeks: w,
            startKey: keyFromDayNumber(startNum),
            endKey: keyFromDayNumber(startNum + w * 7 - 1),
            todayKey: keyFromDayNumber(todayNum)
        };
    }

    /* ---------- 6. 导出 ---------- */

    window.RMDailyCore = {
        TASKS: TASKS,
        ALL_SERIES: ALL_SERIES,
        taskById: taskById,
        dateKey: dateKey,
        isValidDateKey: isValidDateKey,
        dayNumberFromDate: dayNumberFromDate,
        dayNumberFromKey: dayNumberFromKey,
        keyFromDayNumber: keyFromDayNumber,
        partsFromDayNumber: partsFromDayNumber,
        seedFor: seedFor,
        makeRandom: makeRandom,
        themeForStreak: themeForStreak,
        applyButtonTheme: applyButtonTheme,
        computeStats: computeStats,
        buildCalendar: buildCalendar,
        COIN_PER_TASK: COIN_PER_TASK,
        COIN_FULL_CLEAR_BONUS: COIN_FULL_CLEAR_BONUS,
        coinBreakdown: coinBreakdown,
        computeEarnedCoins: computeEarnedCoins
    };
})();
