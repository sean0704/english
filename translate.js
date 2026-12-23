// 講義翻譯 — 把固定幾句中翻英練到一字不差。對外只有 window.TranslateMode = { start, stop, isBusy }
// 題庫是獨立的 JSON（見 g8_1_unit5_translate.json）；答案樣板的展開沿用 trainer-grading.js。
// 流程：先看一遍句子與答案 → 默寫 → 結算。
// 默寫是即時回饋：每打一個字母馬上判對錯，打錯會擋住，有音效。
(function () {
    'use strict';

    const STORAGE_KEY = 'englishTranslate_v1';
    const MISS_LOCK_MS = 300;       // 即時回饋：打錯後這段時間內連著按的「錯鍵」不重複算失誤（打對的鍵照收）
    const NEXT_GUARD_MS = 400;      // 即時回饋：剛打完一句的這段時間內按「下一句」不算（避免手滑跳過結果）
    const REVEAL_AFTER = 3;         // 即時回饋：同一個位置連錯這麼多次就補上正確字母
    const CHANCES = 5;              // 即時回饋：一句有這麼多次機會，失誤和補字母各用掉 1 次；用完就算錯題，馬上再練一次（大小寫、空白、標點的失誤不計入）

    let bridge = null;
    let root = null;
    let listInfo = null;
    let data = null;
    let session = null;
    let startToken = 0;
    const cache = {};

    const grading = () => window.TrainerGrading;

    function h(tag, cls, text, attrs) {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text !== undefined && text !== null) el.textContent = text;
        if (attrs) Object.keys(attrs).forEach(key => el.setAttribute(key, attrs[key]));
        return el;
    }

    // ---------- 練習紀錄：{ best: { 單元代號: 一次過關率 } }（舊版留下的 items 不再使用，原樣保留） ----------
    function readStore() {
        try {
            const saved = JSON.parse(bridge.readStorage(STORAGE_KEY) || 'null');
            if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
                if (!saved.best || typeof saved.best !== 'object') saved.best = {};
                return saved;
            }
        } catch (error) {
            // 紀錄讀不到就從頭開始
        }
        return { best: {} };
    }

    function writeStore(store) {
        bridge.writeStorage(STORAGE_KEY, JSON.stringify(store));
    }

    // 標準答案＝第一個樣板展開後的第一句（老師的寫法放最前面）
    function modelAnswer(item) {
        return grading().expandTemplate(item.answers[0])[0];
    }

    function validate(json) {
        if (!json || !json.unit || !Array.isArray(json.items) || json.items.length === 0) return false;
        return json.items.every(item => item && item.id && typeof item.zh === 'string'
            && Array.isArray(item.answers) && item.answers.length > 0 && item.answers.every(answer => typeof answer === 'string'));
    }

    // ---------- 進入點 ----------
    async function start(bridgeApi, info) {
        bridge = bridgeApi;
        listInfo = info;
        root = document.getElementById('translate-container');
        session = null;
        const token = ++startToken;
        root.innerHTML = '';
        root.appendChild(h('p', 'handout-loading', '題目載入中…'));

        if (!grading()) {
            await fail('批改程式沒有載入成功，請重新整理頁面再試一次。');
            return;
        }
        try {
            if (!cache[info.file]) {
                const json = await bridge.fetchJson(info.file);
                if (!validate(json)) throw new Error('invalid translate data');
                json.items.forEach(item => modelAnswer(item)); // 樣板寫錯就在這裡擋下
                cache[info.file] = json;
            }
        } catch (error) {
            if (token !== startToken) return;
            await fail('題庫沒有載入成功，請檢查網路後再試一次。');
            return;
        }
        if (token !== startToken) return;
        data = cache[info.file];
        renderIntro();
    }

    async function fail(message) {
        await bridge.showDialog({ title: '載入失敗', message });
        bridge.exit();
    }

    function stop() {
        startToken++;
        session = null;
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        if (root) root.innerHTML = '';
    }

    function isBusy() {
        return Boolean(session && !session.finished);
    }

    // ---------- 共用畫面元件 ----------
    function header(rightButton) {
        const bar = h('div', 'handout-header');
        const titles = h('div', 'handout-titles');
        titles.appendChild(h('h2', 'handout-title', listInfo.name));
        titles.appendChild(h('p', 'handout-subtitle', data.unit.subtitle || ''));
        bar.appendChild(titles);
        if (rightButton) bar.appendChild(rightButton);
        return bar;
    }

    function backButton() {
        const back = h('button', 'quit-button', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        return back;
    }

    function progressBar() {
        const progress = h('div', 'handout-progress');
        const track = h('div', 'handout-progress-track');
        const fill = h('div', 'handout-progress-fill');
        fill.style.width = `${Math.round((session.cleared / session.total) * 100)}%`;
        track.appendChild(fill);
        progress.appendChild(track);
        progress.appendChild(h('span', 'handout-progress-text', `已寫對 ${session.cleared} / ${session.total}`));
        return progress;
    }

    // queue＝排在正在唸的後面，不打斷它（打錯時唸單字、打完唸整句用）；否則先停掉正在唸的再唸
    function speak(text, queue) {
        const synth = window.speechSynthesis;
        if (!synth || !text) return;
        if (!queue) synth.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        const voice = bridge.getPreferredVoice ? bridge.getPreferredVoice() : null;
        if (voice) utterance.voice = voice;
        utterance.lang = voice ? voice.lang : 'en-US';
        utterance.rate = 0.85;
        synth.speak(utterance);
    }

    function speakButton(text) {
        const button = h('button', 'handout-speak', '🔊', { type: 'button', title: '再聽一次', 'aria-label': '再聽一次' });
        button.addEventListener('click', () => speak(text));
        return button;
    }

    // 把文字接到 parent 後面，其中的 the 另外標成藍色（Ryan 常多寫或漏寫 the）
    function appendMarkingThe(parent, text) {
        text.split(/\b(the)\b/i).forEach((part, index) => {
            if (!part) return;
            if (index % 2 === 1) parent.appendChild(h('span', 'translate-the', part));
            else parent.appendChild(document.createTextNode(part));
        });
    }

    function answerLine(item) {
        const line = h('p', 'handout-full translate-model');
        appendMarkingThe(line, modelAnswer(item));
        line.appendChild(speakButton(modelAnswer(item)));
        return line;
    }

    // 這一句 the 的用法說明；emphasize＝這次就是錯在 the，要特別醒目
    function theNote(item, emphasize) {
        if (!item.the) return null;
        return h('p', `translate-the-note${emphasize ? ' is-hit' : ''}`, `${emphasize ? '📌 這次錯在 the！' : '🔹 '}${item.the}`);
    }

    function appendTheNote(parent, item, emphasize) {
        const note = theNote(item, emphasize);
        if (note) parent.appendChild(note);
    }

    async function confirmQuit() {
        const leave = await bridge.showDialog({
            title: '要離開嗎？',
            message: '這一輪還沒完成，現在離開不會拿到點數。',
            confirmText: '離開',
            cancelText: '繼續練習',
            focusCancel: true,
        });
        if (leave && session) renderIntro();
    }

    // ---------- 開始前的說明畫面 ----------
    function renderIntro() {
        session = null;
        const store = readStore();
        const best = store.best[listInfo.path];
        root.innerHTML = '';
        root.appendChild(header(backButton()));

        const card = h('div', 'handout-card');
        const facts = h('ul', 'handout-facts');
        facts.appendChild(h('li', '', `共 ${data.items.length} 句，都是小考會考的句子，大約 10 分鐘練完。`));
        facts.appendChild(h('li', '', '先把全部句子和答案看一遍、聽一遍，再開始默寫。'));
        facts.appendChild(h('li', '', '默寫：看中文，自己打出整句。每打一個字母馬上知道對不對，打錯會被擋住，要打對才能繼續。'));
        facts.appendChild(h('li', '', `大小寫、空白、句點、問號都要打。同一個位置連錯 ${REVEAL_AFTER} 次會幫你補上。`));
        facts.appendChild(h('li', '', '大小寫、空白、標點打錯會被擋住，但不算失誤。'));
        facts.appendChild(h('li', '', `每一句有 ${CHANCES} 次機會，打錯字母或補一個字母都會用掉 1 次；用完就算錯題，要馬上再練一次，練到過關。`));
        facts.appendChild(h('li', '', typeof best === 'number' ? `目前最佳紀錄：${best}% 的句子一次寫對` : '還沒有練習紀錄。'));
        card.appendChild(facts);

        const actions = h('div', 'handout-actions');
        const begin = h('button', 'start-button', '開始練習', { type: 'button' });
        begin.addEventListener('click', renderPreview);
        actions.appendChild(begin);
        card.appendChild(actions);
        card.appendChild(h('p', 'handout-fineprint', '完成「開始練習」就有點數。考試是手寫，練完記得拿紙寫一遍。'));
        root.appendChild(card);
        begin.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    // ---------- 一輪練習 ----------
    // kind：full（全部默寫，計點）、retry（只默寫這次錯的句子，不計點）
    function beginSession(kind, retryItems) {
        let items;
        if (kind === 'retry') items = retryItems.slice();
        else items = data.items.slice();
        if (items.length === 0) { renderIntro(); return; }
        session = {
            kind,
            streak: 0,          // 連續打對幾個字母：只用來讓音效越打越高，畫面上不顯示
            items,
            queue: items.slice(),
            total: items.length,
            cleared: 0,
            missed: [],          // 沒有一次寫對的句子：{ item, reasons: [] }
            missedById: {},
            finished: false,
            current: null,
        };
        nextQuestion();
    }

    function nextQuestion() {
        if (session.queue.length === 0) {
            finish();
            return;
        }
        if (window.speechSynthesis) window.speechSynthesis.cancel();
        const item = session.queue.shift();
        session.current = { item, phase: 'answer', firstTry: !session.missedById[item.id] };
        warmAudio();
        renderTap();
    }

    // ---------- 開始前先看一遍：照考卷題號分組，標出易錯片語與扣分點 ----------
    // 把標準答案裡的易錯片語（item.keys）包成橘色
    function markedSentence(item) {
        const text = modelAnswer(item);
        const line = h('p', 'translate-pv-en');
        const keys = Array.isArray(item.keys) ? item.keys.filter(Boolean) : [];
        let rest = text;
        while (rest) {
            let hit = null;
            keys.forEach(key => {
                const match = new RegExp(`(^|[^A-Za-z])(${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?![A-Za-z])`).exec(rest);
                if (match && (!hit || match.index + match[1].length < hit.index)) hit = { index: match.index + match[1].length, key };
            });
            if (!hit) { appendMarkingThe(line, rest); break; }
            if (hit.index > 0) appendMarkingThe(line, rest.slice(0, hit.index));
            const keySpan = h('span', 'translate-key');
            appendMarkingThe(keySpan, hit.key);
            line.appendChild(keySpan);
            rest = rest.slice(hit.index + hit.key.length);
        }
        line.appendChild(speakButton(text));
        return line;
    }

    function speakAll() {
        const synth = window.speechSynthesis;
        if (!synth) return;
        const wasSpeaking = synth.speaking || synth.pending;
        synth.cancel();
        if (wasSpeaking) return;        // 正在唸的時候再按一次＝停止
        const voice = bridge.getPreferredVoice ? bridge.getPreferredVoice() : null;
        data.items.forEach(item => {
            const utterance = new SpeechSynthesisUtterance(modelAnswer(item));
            if (voice) utterance.voice = voice;
            utterance.lang = voice ? voice.lang : 'en-US';
            utterance.rate = 0.85;
            synth.speak(utterance);
        });
    }

    function renderPreview() {
        session = null;
        root.innerHTML = '';
        const tools = h('div', 'translate-pv-tools');
        const all = h('button', 'quit-button', '🔊 全部唸一遍', { type: 'button', title: '再按一次可以停止' });
        all.addEventListener('click', speakAll);
        const back = h('button', 'quit-button', '回上一頁', { type: 'button' });
        back.addEventListener('click', () => { if (window.speechSynthesis) window.speechSynthesis.cancel(); renderIntro(); });
        tools.appendChild(all);
        tools.appendChild(back);
        root.appendChild(header(tools));
        root.appendChild(h('p', 'translate-pv-lead', '橘色是最容易錯的片語，紅色小標是扣分點，藍色底線是 the。看完按最下面的按鈕開始默寫。'));
        // 單元自己的文法規則卡（例如 be going to 還是 will）：[{ title, items: [] }]
        (Array.isArray(data.unit.rules) ? data.unit.rules : []).forEach(entry => {
            if (!entry || !Array.isArray(entry.items) || entry.items.length === 0) return;
            const rule = h('section', 'translate-the-rule translate-grammar-rule');
            rule.appendChild(h('h3', 'translate-the-rule-title', entry.title || '文法重點'));
            const list = h('ol', 'translate-the-rule-list');
            entry.items.forEach(text => list.appendChild(h('li', '', text)));
            rule.appendChild(list);
            root.appendChild(rule);
        });
        if (Array.isArray(data.unit.theRule) && data.unit.theRule.length > 0) {
            const rule = h('section', 'translate-the-rule');
            rule.appendChild(h('h3', 'translate-the-rule-title', '什麼時候要加 the？'));
            const list = h('ol', 'translate-the-rule-list');
            data.unit.theRule.forEach(text => list.appendChild(h('li', '', text)));
            rule.appendChild(list);
            root.appendChild(rule);
        }

        // 同一個題號的句子放在同一張卡
        const groups = [];
        data.items.forEach(item => {
            const no = item.no || '';
            let group = groups.find(entry => entry.no === no);
            if (!group) { group = { no, items: [] }; groups.push(group); }
            group.items.push(item);
        });
        groups.forEach(group => {
            const card = h('section', 'translate-pv-q');
            const isNumber = /^\d+$/.test(group.no);
            card.appendChild(h('div', `translate-pv-no${isNumber ? '' : ' is-extra'}`, group.no, { 'aria-label': isNumber ? `第 ${group.no} 題` : group.no }));
            const body = h('div', 'translate-pv-body');
            group.items.forEach(item => {
                const row = h('div', 'translate-pv-s');
                row.appendChild(h('p', 'translate-pv-zh', item.zh));
                row.appendChild(markedSentence(item));
                if (item.tip) row.appendChild(h('span', 'translate-pv-tip', `⚠️ ${item.tip}`));
                appendTheNote(row, item, false);
                body.appendChild(row);
            });
            card.appendChild(body);
            root.appendChild(card);
        });

        const bar = h('div', 'translate-pv-go');
        const go = h('button', 'start-button', '我看完了，開始默寫', { type: 'button' });
        go.addEventListener('click', () => { if (window.speechSynthesis) window.speechSynthesis.cancel(); beginSession('full'); });
        bar.appendChild(go);
        root.appendChild(bar);
        window.scrollTo(0, 0);
    }

    // ---------- 默寫（即時回饋）：每打一個字母馬上判對錯，打錯擋住 ----------
    // 音效用程式合成，不需要音檔（做法同 typing.js）
    let audioCtx = null;
    function tone(freq, duration, { type = 'square', volume = 0.06, slideTo = 0, delay = 0 } = {}) {
        try {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
            const t0 = audioCtx.currentTime + delay;
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = type;
            osc.frequency.setValueAtTime(freq, t0);
            if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + duration);
            gain.gain.setValueAtTime(volume, t0);
            gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
            osc.connect(gain).connect(audioCtx.destination);
            osc.start(t0);
            osc.stop(t0 + duration + 0.02);
        } catch (error) { /* 沒有音效不影響練習 */ }
    }
    // 在按鈕點擊時先把音效準備好，第一個字母才不會慢半拍
    function warmAudio() {
        try {
            if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (audioCtx.state === 'suspended') audioCtx.resume();
        } catch (error) { /* 沒有音效不影響練習 */ }
    }

    const sfx = {
        hit: streak => tone(420 + Math.min(streak, 40) * 14, 0.07, { type: 'square', volume: 0.05 }),
        miss: () => tone(140, 0.16, { type: 'sawtooth', volume: 0.07, slideTo: 90 }),
        word: () => { tone(660, 0.09, { type: 'triangle', volume: 0.09 }); tone(990, 0.14, { type: 'triangle', volume: 0.09, delay: 0.08 }); },
        reveal: () => tone(330, 0.2, { type: 'triangle', volume: 0.07, slideTo: 260 }),
        win: () => { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.18, { type: 'triangle', volume: 0.09, delay: i * 0.11 })); },
    };

    function restartClass(el, cls) {
        el.classList.remove(cls);
        void el.offsetWidth;        // 強制重排，動畫才會重播
        el.classList.add(cls);
    }

    // 這一句所有算對的寫法（含 It's／It is 互換）
    function candidatesOf(item) {
        const out = [];
        grading().expandAll(item.answers).forEach(answer => {
            [answer, answer.replace(/\bIt's\b/g, 'It is'), answer.replace(/\bIt is\b/g, "It's")].forEach(text => {
                if (!out.includes(text)) out.push(text);
            });
        });
        return out;
    }

    function renderTap() {
        const state = session.current;
        const { item } = state;
        const candidates = candidatesOf(item);
        let typed = '';
        let misses = 0;             // 這一句打錯的次數（全部，含不計入的）
        let counted = 0;            // 計入錯題門檻的失誤次數（大小寫、空白、標點的失誤不計入）
        let reveals = 0;            // 被補上的字母數（全部）
        let countedReveals = 0;     // 計入錯題門檻的補字母數
        let missesHere = 0;         // 目前這個位置連錯幾次
        let countedHere = 0;        // 目前這個位置計入的失誤次數
        let hitThe = false;         // 有沒有錯在 the
        let done = false;
        let composing = false;
        let lockedUntil = 0;        // 打錯後短暫不算錯鍵，免得手停不下來、後面連按的字全被算成失誤
        const wordMisses = {};      // { 單字: 錯的次數 }
        const spokenWords = new Set();  // 打錯時已經唸過的單字（記單字的起點位置；同一個字只自動唸一次）

        root.innerHTML = '';
        const quit = h('button', 'quit-button', '離開', { type: 'button' });
        quit.addEventListener('click', confirmQuit);
        root.appendChild(header(quit));
        root.appendChild(progressBar());

        const card = h('div', 'handout-card translate-tap');
        const top = h('div', 'translate-tap-top');
        const tags = h('div', '');
        if (!state.firstTry) tags.appendChild(h('p', 'handout-again', '再練一次'));
        tags.appendChild(h('p', 'translate-label', item.label || ''));
        top.appendChild(tags);
        card.appendChild(top);
        card.appendChild(h('p', 'handout-zh', item.zh));

        const track = h('div', 'translate-tap-track');
        const textEl = h('span', 'translate-tap-text');
        const caret = h('span', 'translate-tap-caret', null, { 'aria-hidden': 'true' });
        const placeholder = h('span', 'translate-tap-placeholder', '點這裡，開始打英文句子');
        const input = h('input', 'translate-tap-input', null, {
            type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'none', spellcheck: 'false',
            'aria-label': '在這裡打英文句子，每個字母會立刻判斷對錯',
        });
        track.appendChild(textEl);
        track.appendChild(caret);
        track.appendChild(placeholder);
        track.appendChild(input);
        card.appendChild(track);

        // 狀態列：作答時隨時看得到這一句目前的失誤、補字母，以及會不會要再練
        const status = h('div', 'translate-status', null, { role: 'group', 'aria-label': '這一句目前的狀態' });
        const dots = count => Array.from({ length: count }, () => h('span', 'translate-status-dot', null, { 'aria-hidden': 'true' }));
        const chip = (cls, label) => {
            const el = h('div', `translate-status-chip ${cls}`);
            el.appendChild(h('span', 'translate-status-label', label));
            return el;
        };
        const missChip = chip('is-miss', '已用機會');
        const missDots = dots(CHANCES);
        missDots.forEach(dot => missChip.appendChild(dot));
        const missCount = h('span', 'translate-status-num', `0 / ${CHANCES}`);
        missChip.appendChild(missCount);
        const missDetail = h('span', 'translate-status-detail', '（失誤 0、補字母 0）');
        missChip.appendChild(missDetail);
        const freeChip = chip('is-free', '大小寫・空白・標點');
        const freeCount = h('span', 'translate-status-num', '0（不算失誤）');
        freeChip.appendChild(freeCount);
        const hereChip = chip('is-here', '這個位置連錯');
        const hereDots = dots(REVEAL_AFTER);
        hereDots.forEach(dot => hereChip.appendChild(dot));
        hereChip.appendChild(h('span', 'translate-status-num', `滿 ${REVEAL_AFTER} 次自動補`));
        const verdict = h('div', 'translate-status-verdict');
        [missChip, freeChip, hereChip, verdict].forEach(el => status.appendChild(el));
        card.appendChild(status);
        card.appendChild(h('p', 'translate-status-rule', `每句 ${CHANCES} 次機會：打錯字母、補一個字母各用掉 1 次，用完 → 這句馬上再練一次。大小寫、空白、標點打錯會被擋住，但不用掉機會。打錯字母時會唸一次那個單字。`));

        const shown = { used: 0, free: 0 };
        const usedChances = () => counted + countedReveals;
        function updateStatus() {
            const free = misses - counted;
            const used = usedChances();
            const again = used >= CHANCES;
            missDots.forEach((dot, index) => dot.classList.toggle('is-on', index < used));
            missCount.textContent = `${used} / ${CHANCES}`;
            missDetail.textContent = `（失誤 ${counted}、補字母 ${countedReveals}）`;
            missChip.classList.toggle('is-bad', again);
            freeCount.textContent = `${free}（不算失誤）`;
            hereDots.forEach((dot, index) => dot.classList.toggle('is-on', index < missesHere));
            hereChip.classList.toggle('is-active', missesHere > 0);
            const near = used === CHANCES - 1;
            verdict.textContent = again ? '🔁 這句要再練一次' : near ? '⚠️ 只剩 1 次機會' : '✅ 目前過關';
            verdict.className = `translate-status-verdict ${again ? 'is-again' : near ? 'is-near' : 'is-pass'}`;
            // 數字有變的那一格跳一下，眼睛才會注意到
            if (used !== shown.used) restartClass(missChip, 'is-bump');
            if (free !== shown.free) restartClass(freeChip, 'is-bump');
            shown.used = used; shown.free = free;
        }
        updateStatus();

        const hint = h('p', 'translate-tap-hint', '', { role: 'status', 'aria-live': 'polite' });
        card.appendChild(hint);
        const feedback = h('div', 'handout-feedback');
        card.appendChild(feedback);
        const actions = h('div', 'handout-actions');
        const help = h('button', 'start-button secondary handout-small', '💡 卡住了，補一個字母', { type: 'button' });
        actions.appendChild(help);
        card.appendChild(actions);
        root.appendChild(card);

        const live = () => candidates.filter(text => text.startsWith(typed));
        const primary = () => live()[0];
        const expectedChar = () => primary()[typed.length];

        // 目前位置所在的單字（去掉標點）與它的起點
        function wordHere() {
            const text = primary();
            const pos = typed.length;
            let start = pos;
            while (start > 0 && text[start - 1] !== ' ') start--;
            let end = pos;
            while (end < text.length && text[end] !== ' ') end++;
            return { start, word: text.slice(start, end).replace(/[.?!,]/g, '') };
        }

        function setHint(text, kind) {
            hint.textContent = text || '';
            hint.className = `translate-tap-hint${kind ? ` is-${kind}` : ''}`;
        }

        function accept(ch, revealed) {
            typed += ch;
            textEl.appendChild(h('span', `translate-tap-ch is-pop${revealed ? ' is-reveal' : ''}`, ch));
            placeholder.hidden = true;
            track.classList.remove('is-miss');      // 打對了就把打錯時的紅框收掉
            missesHere = 0;
            countedHere = 0;
            if (revealed) {
                session.streak = 0;
                sfx.reveal();
            } else {
                session.streak++;
                setHint('');
                if (ch === ' ') sfx.word();
                else sfx.hit(session.streak);
            }
            updateStatus();
            if (candidates.includes(typed)) complete();
        }

        function reveal(message) {
            reveals++;
            // 自己按「補一個字母」一律計入；連錯自動補的，只有這個位置有計入的失誤才算
            if (!message || countedHere > 0) countedReveals++;
            const word = wordHere().word || '標點';
            wordMisses[word] = (wordMisses[word] || 0) + (message ? 0 : 1);
            const ch = expectedChar();
            accept(ch, true);
            if (!done) setHint(message || `💡 幫你補上「${ch === ' ' ? '空白' : ch}」，記住它！`, 'help');
        }

        function miss(ch) {
            const expected = expectedChar();
            const here = wordHere();
            const atWordStart = typed.length === here.start;
            misses++;
            missesHere++;
            lockedUntil = performance.now() + MISS_LOCK_MS;
            session.streak = 0;
            sfx.miss();
            restartClass(track, 'is-miss');
            // 大小寫不對、該打空白或標點時打錯：照樣擋住，但不計入錯題門檻
            const caseOnly = ch !== expected && ch.toLowerCase() === expected.toLowerCase();
            const free = caseOnly || expected === ' ' || /[.?!,']/.test(expected);
            if (!free) {
                counted++;
                countedHere++;
                const label = here.word || '標點';
                wordMisses[label] = (wordMisses[label] || 0) + 1;
                // 打錯字母：唸出這個單字（每個字只唸一次）。稍等一下再唸，才不會和錯誤音疊在一起
                if (here.word && !spokenWords.has(here.start)) {
                    spokenWords.add(here.start);
                    const word = here.word;
                    setTimeout(() => { if (session && session.current === state && !done) speak(word, true); }, 200);
                }
            }

            let message = `✗ 不是「${ch === ' ' ? '空白' : ch}」`;
            let kind = 'miss';
            if (ch !== expected && ch.toLowerCase() === expected.toLowerCase()) {
                message = expected === expected.toUpperCase() ? `✗ 這個字母要大寫（按住 Shift 再打 ${ch.toLowerCase()}）` : '✗ 這個字母要小寫';
            } else if (atWordStart && here.word.toLowerCase() === 'the') {
                hitThe = true;
                message = `📌 這裡要加 the！${item.the || ''}`;
                kind = 'the';
            } else if (atWordStart && ch.toLowerCase() === 't' && expected.toLowerCase() !== 't' && item.the) {
                hitThe = true;
                message = `📌 想打 the 嗎？${item.the}`;
                kind = 'the';
            } else if (expected === ' ') {
                message = '✗ 這個字已經打完了，先按空白鍵';
            } else if (ch === ' ') {
                message = '✗ 這個字還沒打完';
            } else if (/[.?!,']/.test(expected)) {
                message = '✗ 這裡要打標點符號';
            }
            setHint(message, kind);
            updateStatus();
            if (missesHere >= REVEAL_AFTER) reveal(`💡 連錯 ${REVEAL_AFTER} 次，幫你補上「${expected === ' ' ? '空白' : expected}」，記住它！`);
        }

        function handle(ch) {
            if (done || ch === '\n' || ch === '\r') return;
            // 打對的鍵永遠立刻收（剛打錯馬上改對也不會被吃掉）
            if (live().some(text => text[typed.length] === ch)) { lockedUntil = 0; accept(ch, false); return; }
            // 剛打錯後連著按下去的錯鍵不重複算失誤；一直按就一直延後，停手後才重新計算
            if (performance.now() < lockedUntil) { lockedUntil = performance.now() + MISS_LOCK_MS; return; }
            // 多按的空白不算錯（句首、或剛打過空白）
            if (ch === ' ' && (typed === '' || typed.endsWith(' '))) return;
            miss(ch);
        }

        function complete() {
            done = true;
            const perfect = misses === 0 && reveals === 0;
            // 錯題＝要重練：失誤加補字母，把這一句的機會用完
            const again = usedChances() >= CHANCES;
            if (again) {
                const reasons = Object.keys(wordMisses).filter(word => wordMisses[word] > 0).map(word => `${word}（錯 ${wordMisses[word]} 次）`);
                markMissed(item, reasons);
                if (hitThe) session.missedById[item.id].the = true;
            }
            if (again) session.queue.unshift(item);   // 錯題馬上接著再練，不排到最後
            else session.cleared++;
            root.querySelector('.handout-progress').replaceWith(progressBar());

            input.disabled = true;
            track.classList.add('is-done');
            if (perfect) track.classList.add('is-perfect');
            setHint('');
            help.remove();
            feedback.className = `handout-feedback ${again ? 'is-wrong' : 'is-right'}`;
            const slips = [counted > 0 ? `失誤 ${counted} 次` : '', countedReveals > 0 ? `補了 ${countedReveals} 個字母` : ''].filter(Boolean).join('、');
            const freeMisses = misses - counted;
            feedback.appendChild(h('p', 'handout-verdict', perfect ? '🎯 Perfect！零失誤'
                : again ? `打完了！不過 ${CHANCES} 次機會用完了（${slips}），馬上再練一次這句。`
                    : `✅ 過關！${slips}`));
            if (freeMisses > 0) feedback.appendChild(h('p', 'handout-note', `大小寫／空白標點打錯 ${freeMisses} 次不計，但考試會扣分，要留意。`));
            // 顯示他自己打出來的寫法（例如 It's），不換成另一種算對的寫法
            const line = h('p', 'handout-full translate-model');
            appendMarkingThe(line, typed);
            line.appendChild(speakButton(typed));
            feedback.appendChild(line);
            if (hitThe) appendTheNote(feedback, item, true);
            if (item.note) feedback.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
            if (!hitThe) appendTheNote(feedback, item, false);
            if (perfect) sfx.win(); else sfx.word();
            setTimeout(() => { if (session && session.current === state) speak(typed, true); }, perfect ? 650 : 250);

            const next = h('button', 'start-button', again ? '再練一次' : session.queue.length === 0 ? '看結果' : '下一句', { type: 'button' });
            const finishedAt = performance.now();
            next.addEventListener('click', () => { if (performance.now() - finishedAt >= NEXT_GUARD_MS) nextQuestion(); });
            actions.appendChild(next);
            next.focus({ preventScroll: true });
        }

        // 有些鍵盤（Android）打英文也會先「組字」，這時欄位內容會一直累加，所以只處理新增的字元；
        // 組字結束或沒有在組字時才清空欄位。
        let seen = '';
        const clean = value => value.normalize('NFKC').replace(/[‘’ʼ`´＇]/g, "'");
        input.addEventListener('compositionstart', () => { composing = true; });
        input.addEventListener('compositionend', () => { composing = false; input.value = ''; seen = ''; });
        input.addEventListener('input', event => {
            const value = clean(input.value);
            let added = '';
            if (value.startsWith(seen)) added = value.slice(seen.length);
            else if (value.length > seen.length) added = value.slice(-1);      // 鍵盤改寫了前面的內容：只看最後一個字
            seen = value;
            if (!composing && !event.isComposing) { input.value = ''; seen = ''; }
            for (const ch of added) {
                // 注音等非英文字元：不算失誤，提醒切換輸入法
                if (/[^\x20-\x7e]/.test(ch)) { if (!done) setHint('請切換成英文輸入法再打', 'miss'); continue; }
                handle(ch);
            }
        });
        input.addEventListener('paste', event => event.preventDefault());
        // 按鍵按久一點，鍵盤會自動連發同一個字母；連發的不收，否則第一下打對、後面連發的會被判成打錯
        input.addEventListener('keydown', event => { if (event.repeat) event.preventDefault(); });
        input.addEventListener('focus', () => track.classList.add('is-focus'));
        input.addEventListener('blur', () => track.classList.remove('is-focus'));
        track.addEventListener('click', () => { if (!done) input.focus({ preventScroll: true }); });
        help.addEventListener('click', () => { if (!done) { reveal(''); if (!done) input.focus({ preventScroll: true }); } });

        input.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    // 記下這一輪的錯題與錯的地方
    function markMissed(item, reasons) {
        let entry = session.missedById[item.id];
        if (!entry) {
            entry = { item, reasons: [] };
            session.missedById[item.id] = entry;
            session.missed.push(entry);
        }
        reasons.forEach(reason => { if (reason && !entry.reasons.includes(reason)) entry.reasons.push(reason); });
    }

    // ---------- 結算 ----------
    function grantRewards() {
        const rewards = bridge.rewards;
        const ledger = bridge.getLedger();
        const today = bridge.getLocalDateString();
        let firstClear = 0;
        if (!ledger.once[listInfo.path]) {
            ledger.once[listInfo.path] = today;
            firstClear = rewards.FIRST_CLEAR;
            bridge.grantPoints(firstClear, `第一次完成 ${listInfo.short}`);
        }
        if (!ledger.daily || ledger.daily.date !== today) ledger.daily = { date: today, flags: {} };
        if (!ledger.daily.flags || typeof ledger.daily.flags !== 'object') ledger.daily.flags = {};
        const already = Number(ledger.daily.flags[listInfo.path]) || 0;
        const points = Math.max(0, rewards.DAILY - already);
        if (points > 0) {
            ledger.daily.flags[listInfo.path] = already + points;
            bridge.grantPoints(points, `完成 ${listInfo.short}`);
        }
        bridge.saveLedger();
        bridge.recordPracticeDay(listInfo.path);
        return { points: points + firstClear, firstClear };
    }

    function missedList(entries, title) {
        const list = h('div', 'handout-card');
        list.appendChild(h('h3', 'handout-missed-title', title));
        entries.forEach(entry => {
            const row = h('div', 'handout-missed');
            row.appendChild(h('p', 'handout-zh', `${entry.item.label ? `${entry.item.label}　` : ''}${entry.item.zh}`));
            row.appendChild(answerLine(entry.item));
            if (entry.reasons.length > 0) row.appendChild(h('p', 'translate-reasons', `⚠️ 你錯的地方：${entry.reasons.join('、')}`));
            appendTheNote(row, entry.item, Boolean(entry.the));
            if (entry.item.note) row.appendChild(h('p', 'handout-note', `📖 ${entry.item.note}`));
            list.appendChild(row);
        });
        return list;
    }

    function finish() {
        session.finished = true;
        const total = session.total;
        const missed = session.missed.slice();
        const firstTry = total - missed.length;
        const percent = Math.round((firstTry / total) * 100);
        const kind = session.kind;

        let reward = null;
        if (kind === 'full') {
            const store = readStore();
            if (!(store.best[listInfo.path] >= percent)) store.best[listInfo.path] = percent;
            writeStore(store);
            reward = grantRewards();
        }

        root.innerHTML = '';
        root.appendChild(header(backButton()));
        const card = h('div', 'handout-card handout-result');
        card.appendChild(h('p', 'handout-result-icon', missed.length === 0 ? '🎉' : '💪'));
        card.appendChild(h('h3', 'handout-result-title', missed.length === 0 ? '全部一次過關！' : '全部寫完了，完成！'));
        card.appendChild(h('p', 'handout-result-score', `一次過關 ${firstTry} / ${total} 句（${percent}%）`));
        if (reward) {
            card.appendChild(h('p', 'handout-result-points', reward.points > 0
                ? `🪙 獲得 ${reward.points} 點${reward.firstClear > 0 ? `（含第一次完成 +${reward.firstClear}）` : ''}`
                : '今天的點數已經拿過了，明天再來可以再拿。'));
        } else {
            card.appendChild(h('p', 'handout-result-points', '加強練習不計點數。'));
        }
        card.appendChild(h('p', 'handout-fineprint', '考試是手寫：練完記得拿一張紙，把每一句寫一遍，最有效！'));

        const actions = h('div', 'handout-actions');
        if (missed.length > 0) {
            const retry = h('button', 'start-button secondary', `只練這次錯的 ${missed.length} 句`, { type: 'button' });
            retry.addEventListener('click', () => beginSession('retry', missed.map(entry => entry.item)));
            actions.appendChild(retry);
        }
        const again = h('button', 'start-button', '再練一次', { type: 'button' });
        again.addEventListener('click', renderIntro);
        actions.appendChild(again);
        card.appendChild(actions);
        root.appendChild(card);

        if (missed.length > 0) root.appendChild(missedList(missed, '考前小抄：這次要加強的句子'));
        again.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    window.TranslateMode = { start, stop, isBusy };
})();
