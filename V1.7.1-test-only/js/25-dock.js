/* ==========================================================================
 * 模块 25 · 左侧主导航 Dock（js/25-dock.js）
 *
 * 职责：在桌面端把游戏的全部功能入口集中到左侧固定导航栏，并把各模块
 *       已有的打开函数与隐藏的旧入口按钮连接起来；同步当前打开的面板高亮、
 *       每日天数、硬币余额、全屏状态和版本号。
 * 依赖：全部 DOM 与各模块已暴露的全局入口（openDailyModal / openShopModal /
 *       openTeachMode / openChallengeModal / openDifficultyModal /
 *       openMoreModesModal），不改变原有业务逻辑。
 * 设计要点：
 *   1) 按钮只做分发：状态行「新游戏」触发隐藏的 #reset，侧栏点隐藏的
 *      #toggle*Sidebar，原有模块的监听器、音效与持久化全部照常生效。
 *   2) 点击 Dock 时阻断冒泡，避免 08-ui.js 的「点外面收起侧栏」立即生效。
 *   3) 只在桌面端显示；≤1000px 由 redesign.css 隐藏，恢复原版按钮布局。
 *   4) 个性化与设置各自合并为系统组中的一个入口，共享抽屉展示全部分区；
 *      存档 / 关于共用系统抽屉且各只显示所点分区。窄屏时个性化与系统内容
 *      会临时移回设置抽屉，保持原版布局。
 * ========================================================================== */

(function initLeftDock() {
    'use strict';

    var dock = document.getElementById('rmDock');
    if (!dock) return;

    var infoTab = 'rules';
    var recordTab = 'achievements';
    var pendingSync = false;
    var collapseBtn = byId('rmDockCollapse');
    var expandBtn = byId('rmDockExpand');
    var categoryState = {};
    var CATEGORY_CONFIG = {
        'personalize': { sidebar: 'personalizeSidebar', section: null },
        'settings': { sidebar: 'settingSidebar', section: null },
        'save': { sidebar: 'systemSidebar', section: 'SaveManage' },
        'about': { sidebar: 'systemSidebar', section: 'AboutSection' }
    };
    var CATEGORY_SIDEBARS = ['settingSidebar', 'personalizeSidebar', 'systemSidebar'];
    var ALL_SIDEBARS = ['infoSidebar', 'achSidebar', 'createSidebar'].concat(CATEGORY_SIDEBARS);

    function byId(id) { return document.getElementById(id); }
    function hasOpen(id) {
        var el = byId(id);
        return !!(el && el.classList && el.classList.contains('open'));
    }
    function modalShown(id) {
        var el = byId(id);
        return !!(el && el.style && el.style.display === 'block');
    }
    function clickHidden(id) {
        var el = byId(id);
        if (el && typeof el.click === 'function') el.click();
    }
    function closeAllSidebars() {
        ALL_SIDEBARS.forEach(function (id) {
            var el = byId(id);
            if (!el) return;
            el.classList.remove('open');
            if (CATEGORY_SIDEBARS.indexOf(id) >= 0) cleanupCategoryView(id);
            else clearHiddenSections(el);
        });
    }

    /* 收起某个共享侧栏的局部过滤，只保留搜索用的隐藏类清理 */
    function clearHiddenSections(el) {
        if (!el) return;
        var hidden = el.querySelectorAll('.rm-section-hidden, .rm-sub-hidden');
        for (var i = 0; i < hidden.length; i++) {
            hidden[i].classList.remove('rm-section-hidden', 'rm-sub-hidden');
        }
        el.classList.remove('rm-section-only');
    }

    function setAccordionOpen(el, open) {
        if (!el) return;
        el.classList.toggle('rm-acc-open', !!open);
        el.classList.toggle('rm-acc-closed', !open);
        var head = el.querySelector('.rm-acc-head');
        if (head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
    }

    /* 只保留侧栏 direct-section 中的指定分区 */
    function showDirectSection(sidebar, keepId) {
        if (!sidebar) return;
        var children = sidebar.children;
        for (var i = 0; i < children.length; i++) {
            var child = children[i];
            if (!child.classList) continue;
            if (!child.classList.contains('sidebar-section')) continue;
            child.classList.toggle('rm-section-hidden', child.id !== keepId);
        }
    }

    /* 清掉分类侧栏的过滤结果：恢复所有分区、收齐手风琴 */
    function cleanupCategoryView(sidebarId) {
        var sb = byId(sidebarId);
        if (!sb) return;
        clearHiddenSections(sb);
        if (sidebarId === 'personalizeSidebar') {
            var groups = sb.querySelectorAll('.personalize-group');
            for (var i = 0; i < groups.length; i++) {
                groups[i].classList.remove('pers-acc-open', 'rm-sub-hidden');
                groups[i].classList.add('pers-acc-closed');
                var phead = groups[i].querySelector('.pers-acc-head');
                if (phead) phead.setAttribute('aria-expanded', 'false');
            }
        } else if (sidebarId === 'systemSidebar') {
            var accs = sb.querySelectorAll('.sidebar-section.set-acc');
            for (var j = 0; j < accs.length; j++) setAccordionOpen(accs[j], false);
        }
        categoryState[sidebarId] = '';
    }

    /* 按按钮只展示它对应的那一部分内容 */
    function applyCategoryView(action) {
        var cfg = CATEGORY_CONFIG[action];
        if (!cfg) return;
        var sb = byId(cfg.sidebar);
        if (!sb) return;
        // 单项入口（设置 / 个性化）显示抽屉里的全部分区，不做分项过滤
        if (!cfg.section) {
            clearHiddenSections(sb);
            if (cfg.sidebar === 'personalizeSidebar') {
                var allGroups = sb.querySelectorAll('.personalize-group');
                for (var k = 0; k < allGroups.length; k++) {
                    allGroups[k].classList.remove('rm-sub-hidden');
                }
            }
            return;
        }
        sb.classList.add('rm-section-only');
        var keep = cfg.sidebar === 'personalizeSidebar' ? 'PersonalizeSection' : cfg.section;
        showDirectSection(sb, keep);
        if (cfg.sidebar === 'personalizeSidebar') {
            var groups = sb.querySelectorAll('.personalize-group');
            for (var i = 0; i < groups.length; i++) {
                var on = groups[i].id === cfg.section;
                groups[i].classList.toggle('rm-sub-hidden', !on);
                groups[i].classList.toggle('pers-acc-open', on);
                groups[i].classList.toggle('pers-acc-closed', !on);
                var head = groups[i].querySelector('.pers-acc-head');
                if (head) head.setAttribute('aria-expanded', on ? 'true' : 'false');
            }
        } else if (cfg.sidebar === 'systemSidebar') {
            var accs = sb.querySelectorAll('.sidebar-section.set-acc');
            for (var j = 0; j < accs.length; j++) {
                setAccordionOpen(accs[j], accs[j].id === cfg.section);
            }
        }
    }

    function toggleCategory(action) {
        var cfg = CATEGORY_CONFIG[action];
        if (!cfg) return;
        var sb = byId(cfg.sidebar);
        if (!sb) return;
        var open = sb.classList.contains('open');
        try {
            if (window.AudioFX && typeof AudioFX.confirm === 'function') AudioFX.confirm();
        } catch (e) {}
        if (open && categoryState[cfg.sidebar] === action) {
            sb.classList.remove('open');
            cleanupCategoryView(cfg.sidebar);
            requestSync();
            return;
        }
        if (!open) {
            closeAllSidebars();
            sb.classList.add('open');
        } else {
            ALL_SIDEBARS.forEach(function (id) {
                if (id === cfg.sidebar) return;
                var other = byId(id);
                if (!other) return;
                other.classList.remove('open');
                if (CATEGORY_SIDEBARS.indexOf(id) >= 0) cleanupCategoryView(id);
                else clearHiddenSections(other);
            });
        }
        categoryState[cfg.sidebar] = action;
        applyCategoryView(action);
        if (cfg.sidebar === 'systemSidebar' && cfg.section === 'SaveManage' &&
                window.RMSave && typeof window.RMSave.refreshHint === 'function') {
            try { window.RMSave.refreshHint(); } catch (e) {}
        }
        requestSync();
    }

    /* 侧栏在桌面端分为「设置 / 个性化 / 系统」三个。≤1000px 时需要把后两组
       临时移回 settingSidebar，保持原版手机布局的活动入口；回到桌面再分开。 */
    var layoutCompact = null;
    function syncSidebarLayout() {
        var compact = window.innerWidth <= 1000;
        if (layoutCompact === compact) return;
        layoutCompact = compact;
        var setSb = byId('settingSidebar');
        var persSb = byId('personalizeSidebar');
        var sysSb = byId('systemSidebar');
        var pers = byId('PersonalizeSection');
        var save = byId('SaveManage');
        var about = byId('AboutSection');
        if (!setSb || !persSb || !sysSb || !pers || !save || !about) return;
        CATEGORY_SIDEBARS.forEach(function (id) {
            var sb = byId(id);
            if (sb) {
                sb.classList.remove('open');
                cleanupCategoryView(id);
            }
        });
        if (compact) {
            if (pers.parentNode !== setSb) {
                setSb.appendChild(pers);
                setSb.appendChild(save);
                setSb.appendChild(about);
            }
        } else {
            if (pers.parentNode !== persSb) {
                persSb.appendChild(pers);
                sysSb.appendChild(save);
                sysSb.appendChild(about);
            }
        }
        requestSync();
    }
    function openSidebar(sidebarId, toggleId) {
        var sb = byId(sidebarId);
        if (!sb) return false;
        if (!sb.classList.contains('open')) clickHidden(toggleId);
        return sb.classList.contains('open');
    }
    function openPanel(target) {
        var el = (typeof target === 'string') ? byId(target) : target;
        if (!el) return;
        if (el.classList.contains('record-acc-closed')) {
            if (typeof window.toggleRecordAcc === 'function') {
                window.toggleRecordAcc(el.id);
            } else {
                var head = el.querySelector('.record-acc-head, .rm-acc-head');
                if (head) head.click();
            }
        }
    }
    function scrollToEl(el) {
        if (el && typeof el.scrollIntoView === 'function') {
            try { el.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { el.scrollIntoView(); }
        }
    }
    function openInfo(tab) {
        infoTab = tab;
        openSidebar('infoSidebar', 'toggleInfoSidebar');
        var side = byId('infoSidebar');
        var target = byId(tab === 'rules' ? 'accRule' : 'accMine');
        if (side && target) {
            showDirectSection(side, target.id);
            setAccordionOpen(target, true);
        }
        if (tab === 'rules') {
            scrollToEl(target);
        } else {
            if (target && target.scrollIntoView) {
                try { target.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { target.scrollIntoView(); }
            }
        }
    }
    function openRecord(tab) {
        recordTab = tab;
        openSidebar('achSidebar', 'toggleAchSidebar');
        var side = byId('achSidebar');
        var rec = byId('recSection');
        var ach = byId('achSection');
        var showRecords = tab === 'records';
        if (side) {
            if (rec) rec.classList.toggle('rm-section-hidden', !showRecords);
            if (ach) ach.classList.toggle('rm-section-hidden', showRecords);
            var stats = byId('achStats');
            if (stats) stats.classList.toggle('rm-section-hidden', showRecords);
            var foot = side.querySelector('.sidebar-version');
            if (foot) foot.classList.add('rm-section-hidden');
        }
        if (showRecords) {
            openPanel(rec);
            scrollToEl(rec);
        } else {
            openPanel(ach);
            scrollToEl(ach);
        }
    }
    function togglePanel(sidebarId, toggleId) {
        if (hasOpen(sidebarId)) clickHidden(toggleId);
        else openSidebar(sidebarId, toggleId);
    }
    function openMusic() {
        if (window.BiliPlayer && typeof BiliPlayer.isEnabled === 'function' && BiliPlayer.isEnabled()) {
            if (typeof BiliPlayer.toggle === 'function') BiliPlayer.toggle();
            return;
        }
        openSidebar('settingSidebar', 'toggleSettingSidebar');
        var snd = byId('SoundSetting');
        if (snd && snd.scrollIntoView) {
            try { snd.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { snd.scrollIntoView(); }
        }
    }
    function run(action) {
        // 与旧版主按钮条的显隐逻辑一致：进入教学后，新一局类入口不可用
        if (document.body.classList.contains('teach-mode') &&
                (action === 'daily' || action === 'challenge' ||
                 action === 'tutorial' || action === 'difficulty' || action === 'more')) {
            return;
        }
        switch (action) {
            case 'daily':
                closeAllSidebars();
                if (typeof window.openDailyModal === 'function') window.openDailyModal();
                else clickHidden('dailyBtn');
                break;
            case 'challenge':
                closeAllSidebars();
                if (typeof window.openChallengeModal === 'function') window.openChallengeModal();
                else clickHidden('challengeBtn');
                break;
            case 'tutorial':
                closeAllSidebars();
                if (typeof window.openTeachMode === 'function') window.openTeachMode();
                else clickHidden('tutorialBtn');
                break;
            case 'difficulty':
                closeAllSidebars();
                if (typeof window.openDifficultyModal === 'function') window.openDifficultyModal();
                else clickHidden('difficultyBtn');
                break;
            case 'more':
                closeAllSidebars();
                if (typeof window.openMoreModesModal === 'function') window.openMoreModesModal();
                break;
            case 'rules':
                openInfo('rules');
                break;
            case 'mines':
                openInfo('mines');
                break;
            case 'records':
                openRecord('records');
                break;
            case 'achievements':
                openRecord('achievements');
                break;
            case 'create':
                togglePanel('createSidebar', 'toggleCreateSidebar');
                break;
            case 'personalize':
            case 'settings':
            case 'save':
            case 'about':
                toggleCategory(action);
                break;
            case 'shop':
                closeAllSidebars();
                if (typeof window.openShopModal === 'function') window.openShopModal();
                else clickHidden('shopBtn');
                break;
            case 'music':
                openMusic();
                break;
            case 'fullscreen':
                if (typeof window.toggleFullscreen === 'function') window.toggleFullscreen();
                break;
        }
        syncNow();
    }

    function activeAction() {
        if (modalShown('dailyModal')) return 'daily';
        if (modalShown('challengeModal')) return 'challenge';
        if (modalShown('difficultyModal')) return 'difficulty';
        if (modalShown('moreModesModal')) return 'more';
        if (modalShown('shopModal')) return 'shop';
        if (hasOpen('infoSidebar')) return infoTab;
        if (hasOpen('achSidebar')) return recordTab;
        if (hasOpen('createSidebar')) return 'create';
        if (hasOpen('settingSidebar')) return categoryState.settingSidebar || '';
        if (hasOpen('personalizeSidebar')) return categoryState.personalizeSidebar || '';
        if (hasOpen('systemSidebar')) return categoryState.systemSidebar || '';
        if (document.body.classList.contains('teach-mode')) return 'tutorial';
        var bar = byId('dailyBar');
        if (bar && bar.style.display !== 'none') return 'daily';
        return 'new';
    }

    function syncActive() {
        var active = activeAction();
        if (document.body.classList.contains('teach-mode')) active = '';
        var items = dock.querySelectorAll('.rm-dock-item');
        for (var i = 0; i < items.length; i++) {
            var on = items[i].getAttribute('data-dock-action') === active;
            items[i].classList.toggle('active', on);
            if (on) items[i].setAttribute('aria-current', 'page');
            else items[i].removeAttribute('aria-current');
        }
    }

    function textOf(id) {
        var el = byId(id);
        return el ? String(el.textContent || '').trim() : '';
    }
    function syncBadges() {
        var days = textOf('dailyBtnDays');
        var dailyBadge = byId('rmDockDailyBadge');
        var dailyDays = byId('rmDockDailyDays');
        if (dailyBadge) dailyBadge.textContent = days || '0';
        if (dailyDays) dailyDays.textContent = days || '0';
        var coins = textOf('shopBtnCoins');
        var coinEl = byId('rmDockCoins');
        if (coinEl) coinEl.textContent = coins || '0';
        var fsLabel = document.querySelector('#fullscreenBtn .rm-fs-label');
        var dockFs = byId('rmDockFullscreenLabel');
        if (dockFs) dockFs.textContent = fsLabel ? fsLabel.textContent.trim() : '全屏';
        var version = textOf('aboutVersion');
        var dockVer = byId('rmDockVersion');
        if (dockVer && version) dockVer.textContent = version;
    }

    function syncNow() {
        syncTutorialLock();
        syncActive();
        syncBadges();
    }

    /* 教学中锁定「玩法」组：按钮禁用、变淡，离开教学后自动恢复 */
    function syncTutorialLock() {
        var locked = document.body.classList.contains('teach-mode');
        var items = dock.querySelectorAll('[data-dock-group="play"] .rm-dock-item');
        for (var i = 0; i < items.length; i++) {
            items[i].disabled = locked;
            items[i].setAttribute('aria-disabled', locked ? 'true' : 'false');
        }
    }
    function requestSync() {
        if (pendingSync) return;
        pendingSync = true;
        requestAnimationFrame(function () {
            pendingSync = false;
            syncNow();
        });
    }

    function setDockCollapsed(on, persist) {
        on = !!on;
        document.body.classList.toggle('rm-dock-collapsed', on);
        if (collapseBtn) collapseBtn.setAttribute('aria-expanded', on ? 'false' : 'true');
        if (expandBtn) expandBtn.setAttribute('aria-expanded', on ? 'true' : 'false');
        if (persist) {
            try { localStorage.setItem('rmDockCollapsed', on ? '1' : '0'); } catch (e) {}
        }
        requestSync();
    }

    if (collapseBtn) {
        collapseBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            setDockCollapsed(true, true);
        });
    }
    if (expandBtn) {
        expandBtn.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            setDockCollapsed(false, true);
        });
    }

    // 状态行里的「新游戏」按钮：复用原版 #reset 的处理器（含成就模块的包装）
    var inlineNewGame = byId('rmInlineNewGame');
    if (inlineNewGame) {
        inlineNewGame.addEventListener('click', function (e) {
            e.preventDefault();
            e.stopPropagation();
            if (document.body.classList.contains('teach-mode')) return;
            clickHidden('reset');
            requestSync();
        });
    }

    // 给所有侧栏补一个统一的关闭按钮（原版只能点空白处或再点入口来收）
    function addDrawerCloseButtons() {
        ALL_SIDEBARS.forEach(function (id) {
            var sb = byId(id);
            if (!sb || sb.querySelector('.rm-drawer-close')) return;
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'rm-drawer-close';
            btn.setAttribute('aria-label', '关闭侧栏');
            btn.setAttribute('title', '关闭');
            btn.textContent = '✕';
            btn.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                sb.classList.remove('open');
                if (CATEGORY_SIDEBARS.indexOf(id) >= 0) cleanupCategoryView(id);
                requestSync();
            });
            sb.appendChild(btn);
        });
    }

    dock.addEventListener('click', function (e) {
        // 阻止 08-ui 的全局「点外面收起侧栏」处理器立刻把刚打开的侧栏收掉
        e.stopPropagation();
        var target = e.target && e.target.closest ? e.target.closest('.rm-dock-item') : null;
        if (!target || !dock.contains(target)) return;
        var action = target.getAttribute('data-dock-action');
        if (action) run(action);
    });

    // 状态监听：弹窗与侧栏的显隐、教学模式 body 类变化
    var stateIds = ['difficultyModal', 'moreModesModal', 'challengeModal', 'dailyModal', 'shopModal',
        'infoSidebar', 'achSidebar', 'createSidebar', 'settingSidebar', 'personalizeSidebar', 'systemSidebar'];
    if (window.MutationObserver) {
        stateIds.forEach(function (id) {
            var el = byId(id);
            if (!el) return;
            new MutationObserver(requestSync).observe(el, { attributes: true, attributeFilter: ['class', 'style'] });
        });
        new MutationObserver(requestSync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    document.addEventListener('fullscreenchange', function () { syncBadges(); });
    document.addEventListener('webkitfullscreenchange', function () { syncBadges(); });
    window.addEventListener('resize', function () {
        syncSidebarLayout();
        if (window.innerWidth > 1000) syncBadges();
    });

    syncSidebarLayout();
    addDrawerCloseButtons();
    try {
        if (localStorage.getItem('rmDockCollapsed') === '1') setDockCollapsed(true, false);
    } catch (e) {}
    syncNow();
    // 每日天数 / 硬币 / 全屏文案不是属性变化，低频同步即可
    setInterval(syncBadges, 1200);

    window.RMLeftDock = { openPanel: run, sync: syncNow };
})();
