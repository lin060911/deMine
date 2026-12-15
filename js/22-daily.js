/* ==========================================================================
 * 模块 22 · 每日挑战界面与对局接入（js/22-daily.js）
 *
 * 职责：把 21-daily-core 的每日任务模型接到页面与对局流程——维护每日打卡
 *   存档（mineDaily）、渲染标题下的每日挑战按钮 / 挑战面板 / 日历 / 任务卡，
 *   按「本地日期 + 任务 id」派生种子生成四个任务的固定棋盘，通关时登记打卡
 *   并展示每日结果卡；完成 / 重玩时按 21-daily-core 的硬币口径在结果卡与任务
 *   面板显示奖励，并通知 24-shop 刷新入口余额。
 * 依赖：RMDailyCore（21-daily-core）、Store（01-storage）、00-core 的全局参数
 *   与状态（isDailyMode / dailyTaskId）、03-timer、05-generator 的
 *   genFreeGame / genTetrisGame、06-render 的渲染与模式同步函数、08-ui 的
 *   showWinResult / checkWin / closeWinResult 接入点、10-game / 11-create /
 *   13-achievements 包装后的 fullReset 与 newGame。
 * 对外：window.RMDaily（open / close / startTask / exit / refresh / getTodayKey /
 *   getChecks / getStats / getTasks / getCurrentTask）；内联入口 openDailyModal /
 *   closeDailyModal / startDailyTask / exitDailyMode；handleDailyWin、
 *   finishDailyAfterWin 供 08-ui 调用。
 * 约束：
 *   1) 每日棋盘只由种子决定：生成期间临时替换 Math.random 与 seriesState，
 *      结束后在 finally 中无条件还原，不写存档、不改玩家的系列开关；
 *   2) 打卡记录写入受管附加键 mineDaily（{ v:2, checks:{ "YYYY-MM-DD": [任务id, ...] } }），
 *      同一天每完成一个任务就向数组追加一个 id（去重），数组长度即日历绿色深度；
 *      旧版 v1 的字符串值在读取时自动迁移为单元素数组；不改变存档 schema /
 *      format / dataVersion 与二进制位段；
 *   3) 每日对局以 diff="daily" 标记，不计入常规成绩与胜场；通关时只结算通用
 *      成就（临时以 diff=null 调用 checkWinAchievements，避免把每日硬核 / 骨牌局
 *      误计入预设难度专属成就）；
 *   3.1) 硬币不在每日模块本地存余额：累计获得永远由打卡表现算（每任务 +1🪙，
 *      当日全清额外 +1🪙），钱包扣费与 owned 由 24-shop 持有；本模块只负责把
 *      完成后的本局奖励文案写进结果卡、把「已完成 n/4」奖励提示写进任务面板。
 *   4) 每日对局不读取玩家的硬核 / 骨牌偏好，本局玩法由任务表显式给出；退出
 *      每日模式统一回到标准参数的新局（与退出练习同一套收尾）。
 * ========================================================================== */

(function initDailyChallenge() {
    "use strict";

    var Core = window.RMDailyCore;
    if (!Core) {
        if (window.RM && RM.warn) RM.warn("daily:init", "RMDailyCore 缺失");
        return;
    }

    /* 存档键与内存态：checks 只保存合法日期键到任务 id 的映射 */
    var STORE_KEY = "mineDaily";
    var state = { checks: {} };
    var midnightTimer = 0;
    var ui = { btn: null, days: null, modal: null };
    var mobileQuery = window.matchMedia ? window.matchMedia("(max-width: 700px)") : null;

    /** 按 id 取节点（缺失时返回 null，调用方逐项判空）。 */
    function byId(id) {
        return document.getElementById(id);
    }

    /* ---------- 1. 打卡存档 ---------- */

    /**
     * 把某天的打卡值规整为已去重、仅含已知任务 id 的数组：兼容旧档的单个
     * 字符串值（迁移为单元素数组）与新增的多任务数组。
     * @param {*} value 存档中的单日值
     * @returns {string[]} 任务 id 列表
     */
    function normalizeTaskList(value) {
        var out = [];
        var list = Array.isArray(value) ? value : (typeof value === "string" ? [ value ] : []);
        for (var i = 0; i < list.length; i++) {
            var id = list[i];
            if (typeof id !== "string" || !Core.taskById(id)) continue;
            if (out.indexOf(id) === -1) out.push(id);
        }
        return out;
    }

    /**
     * 从 Store 读入打卡表并清洗：只保留合法日期键与已知任务 id，单日值统一
     * 规整为任务 id 数组（空数组的日期丢弃）；结构异常时回退为空表。
     * @sideeffect 改写内存中的 state.checks
     */
    function loadState() {
        var clean = {};
        try {
            var saved = window.Store ? Store.getJSON(STORE_KEY, null) : null;
            if (saved && typeof saved === "object" && saved.checks && typeof saved.checks === "object") {
                for (var k in saved.checks) {
                    if (!Object.prototype.hasOwnProperty.call(saved.checks, k)) continue;
                    if (!Core.isValidDateKey(k)) continue;
                    var list = normalizeTaskList(saved.checks[k]);
                    if (list.length) clean[k] = list;
                }
            }
        } catch (e) {
            if (window.RM && RM.warn) RM.warn("daily:load", e);
        }
        state.checks = clean;
    }

    /**
     * 把打卡表写回 Store 的 mineDaily 附加键（v2：单日值为任务 id 数组）。
     * 存储失败只记录告警，不打断对局。
     * @sideeffect 写 Store
     */
    function saveState() {
        try {
            if (window.Store) Store.setJSON(STORE_KEY, { v: 2, checks: state.checks });
        } catch (e) {
            if (window.RM && RM.warn) RM.warn("daily:save", e);
        }
    }

    /**
     * 读取某天已完成的任务 id 列表（拷贝，外部修改不会影响存档态）。
     * @param {string} dayKey 本地日期键
     * @returns {string[]} 任务 id 数组；未打卡返回空数组
     */
    function getDayTasks(dayKey) {
        var v = state.checks[dayKey];
        if (Array.isArray(v)) return v.slice();
        return typeof v === "string" && v ? [ v ] : [];
    }

    /**
     * 登记某天完成某任务：把任务 id 追加到当日数组（已存在则忽略）；第一个
     * 任务即完成当日打卡，后续任务只加深当日绿色深度，不重复计打卡天数。
     * @param {string} taskId 任务 id
     * @param {string} dayKey 本地日期键 YYYY-MM-DD
     * @returns {boolean} 本次是否新增了该任务记录
     * @sideeffect 可能写入 Store
     */
    function recordCheckin(taskId, dayKey) {
        if (!dayKey) dayKey = Core.dateKey(new Date());
        if (!Core.isValidDateKey(dayKey) || !Core.taskById(taskId)) return false;
        var list = state.checks[dayKey];
        if (!Array.isArray(list)) {
            list = normalizeTaskList(list);
            state.checks[dayKey] = list;
        }
        if (list.indexOf(taskId) !== -1) return false;
        list.push(taskId);
        saveState();
        return true;
    }

    /* ---------- 2. 按钮与挑战面板 ---------- */

    /**
     * 刷新每日挑战按钮与（打开中的）面板：按钮显示当前连续打卡天数并按
     * 天数切换主题；面板打开时同步重绘统计、日历与任务卡。
     * @sideeffect 改写按钮文本 / 类 / CSS 变量，可能重绘弹窗内容
     */
    function refreshDailyUI() {
        if (!ui.btn) ui.btn = byId("dailyBtn");
        if (!ui.days) ui.days = byId("dailyBtnDays");
        var todayKey = Core.dateKey(new Date());
        var stats = Core.computeStats(state.checks, todayKey);
        if (ui.btn) {
            Core.applyButtonTheme(ui.btn, stats.current);
            ui.btn.setAttribute("aria-label", "每日挑战：当前连续打卡 " + stats.current + " 天");
            ui.btn.title = "每日挑战 · 当前连续打卡 " + stats.current + " 天";
        }
        if (ui.days) ui.days.textContent = String(stats.current);
        if (ui.modal && ui.modal.style.display === "block") renderDailyModal();
        /* 每日任务完成会改变 mineDaily → 硬币累计获得；同步商店入口余额 */
        if (window.RMShop && typeof RMShop.refresh === "function") RMShop.refresh();
    }

    /**
     * 打开每日挑战面板：收起其它弹层与侧栏，重绘内容并滚到日历最右侧
     * （今天所在周）。
     * @sideeffect 显示 #dailyModal，播放弹窗音效
     */
    function openDailyModal() {
        if (typeof AudioFX !== "undefined" && AudioFX.confirm) AudioFX.confirm();
        if (typeof closeAllModals === "function") closeAllModals();
        if (typeof closeSidebarsExcept === "function") closeSidebarsExcept(null);
        if (!ui.modal) ui.modal = byId("dailyModal");
        if (!ui.modal) return;
        ui.modal.style.display = "block";
        renderDailyModal();
        if (typeof AudioFX !== "undefined" && AudioFX.modalOpen) AudioFX.modalOpen();
        var sc = byId("dailyCalScroll");
        if (sc) {
            /* 等一帧让网格完成布局后再滚到最右，窄屏默认看到今天所在列 */
            requestAnimationFrame(function() {
                if (sc) sc.scrollLeft = sc.scrollWidth;
            });
        }
    }

    /**
     * 关闭每日挑战面板。
     * @sideeffect 隐藏 #dailyModal
     */
    function closeDailyModal() {
        if (!ui.modal) ui.modal = byId("dailyModal");
        if (ui.modal) ui.modal.style.display = "none";
        if (typeof guideRefresh === "function") guideRefresh();
    }

    /**
     * 重绘面板：当前连续 / 总打卡 / 最高连续三项统计、53 周日历与四张任务卡。
     * @sideeffect 改写面板内各节点
     */
    function renderDailyModal() {
        var today = new Date();
        var todayKey = Core.dateKey(today);
        var stats = Core.computeStats(state.checks, todayKey);
        var nowEl = byId("dailyStreakNow");
        var totalEl = byId("dailyTotalDays");
        var bestEl = byId("dailyBestStreak");
        if (nowEl) nowEl.textContent = String(stats.current);
        if (totalEl) totalEl.textContent = String(stats.total);
        if (bestEl) bestEl.textContent = String(stats.best);
        renderCalendar(today);
        renderTasks(todayKey);
    }

    /**
     * 渲染 GitHub 风格日历：53 列 × 7 行，列按周排布（周日在最上），未来日期
     * 置浅，今天带描边；已打卡格为绿色，并按当日完成任务数附加 depth-1~4
     * 类，任务越多绿色越深；顶部月份刻度按每月 1 日所在周定位。
     * @param {Date} today 今天
     * @sideeffect 写入 #dailyCalGrid / #dailyCalMonths
     */
    function renderCalendar(today) {
        var grid = byId("dailyCalGrid");
        var monthBox = byId("dailyCalMonths");
        if (!grid) return;
        var cal = Core.buildCalendar(state.checks, today, 53);
        var html = "";
        for (var i = 0; i < cal.cells.length; i++) {
            var c = cal.cells[i];
            var cls = "daily-cal-cell";
            if (c.checked) cls += " is-checked depth-" + Math.max(1, Math.min(4, c.count || 1));
            if (c.future) cls += " is-future";
            if (c.today) cls += " is-today";
            var tip = c.key + " · ";
            if (c.checked) {
                var names = [];
                for (var ti = 0; ti < c.tasks.length; ti++) {
                    var tk = Core.taskById(c.tasks[ti]);
                    if (tk) names.push(tk.icon + " " + tk.name);
                }
                tip += "已打卡 " + c.count + "/" + Core.TASKS.length + " 项" +
                    (names.length ? "（" + names.join("、") + "）" : "");
            } else if (c.future) {
                tip += "未到日期";
            } else {
                tip += "未打卡";
            }
            html += "<div class=\"" + cls + "\" style=\"grid-column:" + (c.col + 1) +
                ";grid-row:" + (c.row + 1) + ";\" title=\"" + tip +
                "\" aria-label=\"" + tip + "\"></div>";
        }
        grid.innerHTML = html;
        if (monthBox) {
            var mhtml = "";
            for (var j = 0; j < cal.months.length; j++) {
                var m = cal.months[j];
                var span = Math.min(3, cal.weeks - m.col);
                mhtml += "<span class=\"daily-cal-month\" style=\"grid-column:" + (m.col + 1) +
                    " / span " + span + ";\">" + m.label + "</span>";
            }
            monthBox.innerHTML = mhtml;
        }
    }

    /**
     * 渲染四张任务卡：显示棋盘参数、玩法胶囊与今日完成状态；按钮始终可点，
     * 当日已经完成的每一个任务都显示徽标并把按钮文案变为「再玩一次」，
     * 其余任务显示「开始挑战」。
     * @param {string} todayKey 今天的本地日期键
     * @sideeffect 写入 #dailyTaskList 与 #dailyTodayState
     */
    function renderTasks(todayKey) {
        var list = byId("dailyTaskList");
        if (!list) return;
        var doneTasks = getDayTasks(todayKey);
        var stateEl = byId("dailyTodayState");
        if (stateEl) {
            var doneCount = doneTasks.length;
            var totalTasks = Core.TASKS.length;
            stateEl.classList.toggle("is-done", doneCount > 0);
            if (doneCount === 0) {
                stateEl.textContent = "今日尚未打卡";
            } else if (doneCount >= totalTasks) {
                stateEl.textContent = "今日已打卡 ✅ · 已完成" + totalTasks + "/" + totalTasks +
                    "项 获得额外1🪙";
            } else {
                stateEl.textContent = "今日已打卡 ✅ · 已完成" + doneCount + "/" + totalTasks +
                    "项 全部完成可额外获得1🪙";
            }
        }
        var html = "";
        for (var i = 0; i < Core.TASKS.length; i++) {
            var t = Core.TASKS[i];
            var done = doneTasks.indexOf(t.id) !== -1;
            html += "<div class=\"daily-task-card" + (done ? " is-done" : "") +
                "\" data-task=\"" + t.id + "\">" +
                "<div class=\"daily-task-icon\" aria-hidden=\"true\">" + t.icon + "</div>" +
                "<div class=\"daily-task-info\">" +
                    "<div class=\"daily-task-name\">" + t.name +
                        (done ? "<span class=\"daily-task-badge\">今日已完成</span>" : "") +
                    "</div>" +
                    "<div class=\"daily-task-desc\">" + t.desc + "</div>" +
                    "<span class=\"daily-task-mode " + t.modeClass + "\">" + t.mode + "</span>" +
                    "<span class=\"daily-task-reward\" title=\"完成该任务 +1🪙\">+1🪙</span>" +
                "</div>" +
                "<button type=\"button\" class=\"daily-task-start\" onclick=\"startDailyTask('" +
                    t.id + "')\">" + (done ? "再玩一次" : "开始挑战") + "</button>" +
                "</div>";
        }
        list.innerHTML = html;
    }

    /**
     * 按视口宽度摆放唯一的每日挑战按钮：≤700px 时插入主按钮条
     * 「挑战」与「教学」之间；桌面端回到标题之后，由样式固定在左上角。
     * @sideeffect 移动 #dailyBtn 的 DOM 位置
     */
    function placeDailyButton() {
        var btn = byId("dailyBtn");
        if (!btn) return;
        var isMobile = mobileQuery ? mobileQuery.matches : window.innerWidth <= 700;
        if (isMobile) {
            var panel = document.querySelector(".panel");
            var teachBtn = byId("tutorialBtn");
            if (panel && btn.parentNode !== panel) panel.insertBefore(btn, teachBtn || null);
        } else {
            var header = document.querySelector("header.hero");
            if (header && (btn.parentNode !== header.parentNode || btn.previousElementSibling !== header)) {
                header.parentNode.insertBefore(btn, header.nextSibling);
            }
        }
    }

    /**
     * 预约到本地次日 00:00:01 刷新按钮与面板，跨天后自动显示新一天的状态；
     * 页面从后台回到前台时另由 visibilitychange 兜底补刷。
     * @sideeffect 设置 midnightTimer 定时器
     */
    function scheduleMidnightRefresh() {
        clearTimeout(midnightTimer);
        var now = new Date();
        var next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
        var delay = Math.max(1000, next.getTime() - now.getTime());
        midnightTimer = setTimeout(function() {
            refreshDailyUI();
            scheduleMidnightRefresh();
        }, delay);
    }

    /* ---------- 3. 任务开局 ---------- */

    /**
     * 用日期种子与任务指定的系列视图生成棋盘：临时替换 Math.random 为
     * mulberry32，并把 seriesState 换成「仅基础」或「全部开启」，结束后
     * 无条件还原，避免影响玩家存档与后续随机局。
     * @param {Object} task 任务定义
     * @param {string} dayKey 本地日期键
     * @sideeffect 写入 G；临时改写 Math.random 与 seriesState
     */
    function generateDailyBoard(task, dayKey) {
        var random = Core.makeRandom(Core.seedFor(dayKey, task.id));
        var originalRandom = Math.random;
        var originalSeries = seriesState;
        Math.random = random;
        seriesState = task.series === "basic"
            ? { basic: true, special: false, physics: false, symmetry: false, tactical: false, poker: false }
            : { basic: true, special: true, physics: true, symmetry: true, tactical: true, poker: true };
        try {
            if (task.tetris) genTetrisGame();
            else genFreeGame();
        } finally {
            Math.random = originalRandom;
            seriesState = originalSeries;
        }
    }

    /**
     * 开始（或重开）一个每日任务：重置对局 → 写入任务参数与玩法快照 → 用
     * 当日种子出题 → 渲染并启动计时。全程不写成绩、不改变玩家偏好。
     * @param {string} taskId 任务 id
     * @sideeffect 重置计时 / 棋盘并生成题目；置 isDailyMode / dailyTaskId / diff
     */
    function startDailyGame(taskId) {
        var task = Core.taskById(taskId);
        if (!task) return;
        var dayKey = Core.dateKey(new Date());
        if (typeof showBoardLoading === "function") showBoardLoading();
        try {
            fullReset();
            /* fullReset 会清掉每日标记并隐藏状态条，这里在重置后显式恢复本局模式 */
            isDailyMode = true;
            dailyTaskId = task.id;
            isFreeMode = false;
            isTutorialMode = false;
            isPracticeMode = false;
            isPresetPending = false;
            pendingDiff = null;
            currentTutorialType = null;
            isRefreshFreeGame = false;
            window._guideLockedDifficulty = null;
            window._guideLockedSeries = null;
            diff = "daily";
            applyBoardParams({ size: task.size, total: task.total, kinds: task.kinds, type: 0, spec: 0 });
            gameHardcore = !!task.hardcore;
            gameTetris = !!task.tetris;
            if (typeof syncHardcoreUI === "function") syncHardcoreUI();
            /* 硬核任务沿用硬核局规则：静默关闭两项地块提示并锁定 */
            if (gameHardcore) {
                if (typeof setInfluenceHint === "function" && typeof influenceHintOn !== "undefined" && influenceHintOn) {
                    setInfluenceHint(false, true);
                }
                if (typeof setEffectPreview === "function" && typeof effectPreviewOn !== "undefined" && effectPreviewOn) {
                    setEffectPreview(false, true);
                }
            }
            if (gameTetris && typeof lockInfluenceHintForTetris === "function") lockInfluenceHintForTetris();
            if (typeof syncTetrisUI === "function") syncTetrisUI();
            if (typeof refreshHardcoreStat === "function") refreshHardcoreStat();
            generateDailyBoard(task, dayKey);
            render();
            if (typeof renderRecordList === "function") renderRecordList();
            var win = byId("win");
            if (win) win.style.display = "none";
            showDailyBar(task);
            refreshDailyUI();
            /* 先标记已开始，防止首次落子时的自动计时再次启动 */
            ts = true;
            startTi();
        } finally {
            if (typeof hideBoardLoading === "function") hideBoardLoading();
        }
        if (gameTetris && typeof renderTetroOverlay === "function") {
            renderTetroOverlay();
            setTimeout(function() {
                if (gameTetris) renderTetroOverlay();
            }, 950);
        }
    }

    /**
     * 面板任务卡「开始挑战 / 再玩一次」的入口：关闭面板并开局。
     * @param {string} taskId 任务 id
     * @sideeffect 关闭 #dailyModal 并调用 startDailyGame
     */
    function startDailyTask(taskId) {
        var task = Core.taskById(taskId);
        if (!task) return;
        if (typeof AudioFX !== "undefined" && AudioFX.confirm) AudioFX.confirm();
        closeDailyModal();
        startDailyGame(task.id);
    }

    /** 在游戏区顶部显示当前每日任务状态条。 */
    function showDailyBar(task) {
        var bar = byId("dailyBar");
        var txt = byId("dailyBarText");
        if (txt && task) txt.textContent = "📆 每日挑战 · " + task.icon + " " + task.name;
        if (bar) bar.style.display = "flex";
    }

    /** 隐藏每日任务状态条。 */
    function hideDailyBar() {
        var bar = byId("dailyBar");
        if (bar) bar.style.display = "none";
    }

    /**
     * 结束每日模式并回到当前进度的标准参数新局：清理每日标记与状态条，
     * 调用 applyStandardParams 后交给包装后的 newGame 生成普通对局。
     * @sideeffect 清 isDailyMode / dailyTaskId，可能触发出题与渲染
     */
    function leaveDailyAndStartStandard() {
        isDailyMode = false;
        dailyTaskId = null;
        hideDailyBar();
        isFreeMode = false;
        isTutorialMode = false;
        isPracticeMode = false;
        diff = null;
        if (typeof applyStandardParams === "function") applyStandardParams();
        if (typeof newGame === "function") newGame();
    }

    /**
     * 状态条「退出每日挑战」入口：正在每日模式时退出并回到标准新局。
     * @sideeffect 调用 leaveDailyAndStartStandard
     */
    function exitDailyMode() {
        if (!isDailyMode) return;
        if (typeof AudioFX !== "undefined" && AudioFX.confirm) AudioFX.confirm();
        leaveDailyAndStartStandard();
    }

    /* ---------- 4. 通关结算 ---------- */

    /**
     * 每日任务通关结算（由 08-ui 的 checkWin 在停表后调用）：把本局任务追加
     * 到当日已完成数组（第一个任务即完成打卡，重复完成同一任务不重复计数），
     * 显示每日结果卡，再以 diff=null 结算通用成就，避免每日硬核 / 骨牌局被
     * 当成预设难度计入专属成就。
     * @returns {boolean} 始终返回 true，表示本局由每日流程接管
     * @sideeffect 可能写入 Store、显示 #win、触发成就 / 成就提示
     */
    function handleDailyWin() {
        if (!isDailyMode) return false;
        var task = Core.taskById(dailyTaskId);
        var todayKey = Core.dateKey(new Date());
        var before = getDayTasks(todayKey);
        var alreadyChecked = before.length > 0;
        var alreadyTask = before.indexOf(dailyTaskId) !== -1;
        /* 奖励口径：首次完成该任务 +1🪙；若它正好补齐 4/4，再额外 +1🪙；
         * 重玩已完成任务不加分，全清奖励因此每天最多触发一次 */
        var taskAward = alreadyTask ? 0 : 1;
        var fullAward = (!alreadyTask && before.length === Core.TASKS.length - 1) ? 1 : 0;
        var gained = taskAward + fullAward;
        if (!alreadyTask) recordCheckin(dailyTaskId, todayKey);
        var todayTasks = getDayTasks(todayKey);
        var stats = Core.computeStats(state.checks, todayKey);
        hideDailyBar();
        if (task && typeof showWinResult === "function") {
            showWinResult("daily", { time: RM.timer.ms() });
            var iconEl = byId("winIcon");
            if (iconEl) iconEl.textContent = task.icon;
            var titleEl = byId("winTitle");
            if (titleEl) {
                titleEl.textContent = alreadyTask
                    ? "今日挑战完成！"
                    : (alreadyChecked ? "任务完成！今日已打卡" : "今日打卡成功！");
            }
            var modeEl = byId("winMode");
            if (modeEl) modeEl.textContent = "📆 每日挑战 · " + task.icon + " " + task.name;
            var countEl = byId("winCount");
            if (countEl) {
                countEl.hidden = false;
                countEl.textContent = "📆 已连续打卡 " + stats.current + " 天" +
                    " · 今日已完成 " + todayTasks.length + "/" + Core.TASKS.length + " 项" +
                    " · 本局 +" + gained + "🪙" +
                    (gained === 0 ? "（重玩不重复给分）" : (fullAward ? "（含全清奖励 +1🪙）" : ""));
            }
        }
        refreshDailyUI();
        if (typeof checkWinAchievements === "function") {
            var prevDiff = diff;
            try {
                diff = null;
                checkWinAchievements();
            } catch (e) {
                if (window.RM && RM.warn) RM.warn("daily:ach", e);
            } finally {
                diff = prevDiff;
            }
        }
        return true;
    }

    /**
     * 每日结果卡关闭后的收尾（由 08-ui 的 closeWinResult 调用）：结束每日
     * 模式并回到标准参数的新局。非每日模式返回 false，让原流程继续。
     * @returns {boolean} 是否已接管
     * @sideeffect 调用 leaveDailyAndStartStandard
     */
    function finishDailyAfterWin() {
        if (!isDailyMode) return false;
        leaveDailyAndStartStandard();
        return true;
    }

    /* ---------- 5. 包装全局入口 ---------- */

    /* 保存包装前的实现：每日模块最后加载，包装的是创造 / 成就模块之后的版本，
     * 这样任何入口触发 fullReset 都会同时清掉每日标记并收起面板 / 状态条 */
    var _dailyOrigFullReset = fullReset;
    fullReset = function() {
        var result = _dailyOrigFullReset.apply(this, arguments);
        isDailyMode = false;
        dailyTaskId = null;
        hideDailyBar();
        if (ui.modal) ui.modal.style.display = "none";
        return result;
    };

    var _dailyOrigNewGame = newGame;
    newGame = function() {
        /* 每日模式中点「新游戏」= 用同一任务重开（棋盘仍由当日种子决定） */
        if (isDailyMode && dailyTaskId) {
            startDailyGame(dailyTaskId);
            return;
        }
        return _dailyOrigNewGame.apply(this, arguments);
    };

    /* ---------- 6. 对外接口与初始化 ---------- */

    window.openDailyModal = openDailyModal;
    window.closeDailyModal = closeDailyModal;
    window.startDailyTask = startDailyTask;
    window.exitDailyMode = exitDailyMode;
    window.handleDailyWin = handleDailyWin;
    window.finishDailyAfterWin = finishDailyAfterWin;

    window.RMDaily = {
        open: openDailyModal,
        close: closeDailyModal,
        startTask: startDailyTask,
        exit: exitDailyMode,
        refresh: refreshDailyUI,
        getTodayKey: function() { return Core.dateKey(new Date()); },
        getChecks: function() { return JSON.parse(JSON.stringify(state.checks)); },
        getStats: function() { return Core.computeStats(state.checks, Core.dateKey(new Date())); },
        getTasks: function() { return Core.TASKS.slice(); },
        getCurrentTask: function() { return isDailyMode ? dailyTaskId : null; }
    };

    /**
     * 模块初始化：读存档、摆放按钮、首次刷新并注册外部点击 / Esc / 跨天刷新。
     * @sideeffect 读写 DOM，注册事件监听与定时器
     */
    function init() {
        ui.btn = byId("dailyBtn");
        ui.days = byId("dailyBtnDays");
        ui.modal = byId("dailyModal");
        loadState();
        placeDailyButton();
        refreshDailyUI();
        scheduleMidnightRefresh();
        if (mobileQuery) {
            if (mobileQuery.addEventListener) mobileQuery.addEventListener("change", placeDailyButton);
            else if (mobileQuery.addListener) mobileQuery.addListener(placeDailyButton);
        } else {
            window.addEventListener("resize", placeDailyButton);
        }
        /* 点击面板外关闭：点遮罩或卡片外空白都算外部，点每日按钮本身除外 */
        document.addEventListener("click", function(e) {
            var m = byId("dailyModal");
            if (!m || m.style.display !== "block") return;
            var card = m.querySelector(".game-modal-card");
            if (e.target === m) closeDailyModal();
            else if (card && e.target && !card.contains(e.target) &&
                !(e.target.closest && e.target.closest("#dailyBtn"))) closeDailyModal();
        });
        document.addEventListener("keydown", function(e) {
            if (e.key !== "Escape") return;
            var m = byId("dailyModal");
            if (m && m.style.display === "block") closeDailyModal();
        });
        /* 从后台回到前台时按当前日期补刷一次，避免跨天仍显示旧天数 */
        document.addEventListener("visibilitychange", function() {
            if (!document.hidden) {
                refreshDailyUI();
                placeDailyButton();
            }
        });
    }

    init();
})();
