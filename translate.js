// 翻譯特訓 — 把固定幾句中翻英練到一字不差。對外只有 window.TranslateMode = { start, stop, isBusy }
// 題庫是獨立的 JSON（見 g8_1_unit5_translate.json）；批改沿用 trainer-grading.js 的 gradeSentence。
// 流程：先看一遍句子與答案 → 默寫 → 結算與紙筆默寫。
// 默寫有兩種：即時回饋（每打一個字母馬上判對錯，打錯會擋住，有音效）和考試模式（整句打完才批改）。
(function () {
    'use strict';

    const STORAGE_KEY = 'englishTranslate_v1';
    const POINTS_PER_WORD = 5;      // 老師的規則：錯一字扣 5 分
    const MISS_LOCK_MS = 300;       // 即時回饋：打錯後這段時間內連著按的「錯鍵」不重複算失誤（打對的鍵照收）
    const NEXT_GUARD_MS = 400;      // 即時回饋：剛打完一句的這段時間內按「下一句」不算（避免手滑跳過結果）
    const REVEAL_AFTER = 3;         // 即時回饋：同一個位置連錯這麼多次就補上正確字母
    const REQUEUE_MISSES = 3;       // 即時回饋：一句失誤這麼多次以上，最後再練一次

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

    // ---------- 練習紀錄：{ items: { 題號: { s: 默寫次數, w: 待加強次數 } }, best: { 單元代號: 一次寫對率 } } ----------
    function readStore() {
        try {
            const saved = JSON.parse(bridge.readStorage(STORAGE_KEY) || 'null');
            if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
                if (!saved.items || typeof saved.items !== 'object') saved.items = {};
                if (!saved.best || typeof saved.best !== 'object') saved.best = {};
                return saved;
            }
        } catch (error) {
            // 紀錄讀不到就從頭開始
        }
        return { items: {}, best: {} };
    }

    function writeStore(store) {
        bridge.writeStorage(STORAGE_KEY, JSON.stringify(store));
    }

    function recordFirstTry(id, correct) {
        const store = readStore();
        const stat = store.items[id] || {};
        const s = (Number(stat.s) || 0) + 1;
        const w = Math.max(0, (Number(stat.w) || 0) + (correct ? -1 : 1));
        store.items[id] = { s, w };
        writeStore(store);
    }

    function weakItems() {
        const store = readStore();
        return data.items.filter(item => Number(store.items[item.id] && store.items[item.id].w) > 0);
    }

    // 標準答案＝第一個樣板展開後的第一句（老師的寫法放最前面）
    function modelAnswer(item) {
        return grading().expandTemplate(item.answers[0])[0];
    }

    // 批改：在共用判分之上再檢查共用判分不管的標點（句子中間的句點、多打的符號、連字號），
    // 因為考試是錯一個地方就扣分。回傳 { verdict, notes, best, diff }
    function grade(value, item) {
        const G = grading();
        const result = G.gradeSentence(value, item.answers);
        if (result.verdict === 'wrong') {
            return { verdict: 'wrong', notes: [], best: result.best, diff: displayDiff(value, result.best) };
        }
        const notes = result.notes.slice();
        const given = G.canonical(value);
        const expected = G.canonical(result.best);
        const inner = text => (text.replace(/[.?!]$/, '').match(/[.?!]/g) || []).length;
        if (inner(given) < inner(expected)) notes.push('句子中間漏了句點（兩句之間要有句點）');
        if (inner(given) > inner(expected)) notes.push('多打了句點或問號');
        if (/[;:]/.test(given) && !/[;:]/.test(expected)) notes.push('標點不對（不需要分號或冒號）');
        if (given.includes('-') && !expected.includes('-')) notes.push('不需要連字號（-），兩個字中間用空白');
        return { verdict: notes.length === 0 ? 'ok' : 'careless', notes, best: result.best, diff: null };
    }

    // 給學生看的逐字對照：盡量保留他寫的樣子（It's 不要被展開成 It is）
    function displayDiff(value, best) {
        const G = grading();
        const givenForms = [G.tokens(G.baseNormalize(value)), G.tokens(G.canonical(value))];
        const answerForms = [G.tokens(G.baseNormalize(best)), G.tokens(G.canonical(best))];
        let pick = null;
        givenForms.forEach(given => answerForms.forEach(answer => {
            const diff = G.tokenDiff(given, answer);
            if (!pick || diff.distance < pick.distance) pick = diff;
        }));
        return pick.ops;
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

    function speak(text) {
        const synth = window.speechSynthesis;
        if (!synth || !text) return;
        synth.cancel();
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

    const isThe = word => String(word || '').toLowerCase() === 'the';
    const involvesThe = ops => (ops || []).some(op => op.type !== 'same' && (isThe(op.given) || isThe(op.expected)));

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
        const weak = weakItems();
        const best = store.best[listInfo.path];
        root.innerHTML = '';
        root.appendChild(header(backButton()));

        const card = h('div', 'handout-card');
        const facts = h('ul', 'handout-facts');
        facts.appendChild(h('li', '', `共 ${data.items.length} 句，都是小考會考的句子，大約 10 分鐘練完。`));
        facts.appendChild(h('li', '', '先把全部句子和答案看一遍、聽一遍，再開始默寫。'));
        facts.appendChild(h('li', '', '默寫：看中文，自己打出整句。每打一個字母馬上知道對不對，打錯會被擋住，要打對才能繼續。'));
        facts.appendChild(h('li', '', `大小寫、空白、句點、問號都要打。同一個位置連錯 ${REVEAL_AFTER} 次會幫你補上。`));
        facts.appendChild(h('li', '', `一句失誤 ${REQUEUE_MISSES} 次以上，最後會再練一次。`));
        facts.appendChild(h('li', '', `「考試模式」沒有即時提示，整句打完才批改（考試錯一個字扣 ${POINTS_PER_WORD} 分），考前用來檢驗自己。`));
        facts.appendChild(h('li', '', typeof best === 'number' ? `目前最佳紀錄：${best}% 的句子一次寫對` : '還沒有練習紀錄。'));
        card.appendChild(facts);

        const actions = h('div', 'handout-actions');
        const begin = h('button', 'start-button', '開始練習', { type: 'button' });
        begin.addEventListener('click', renderPreview);
        actions.appendChild(begin);
        const exam = h('button', 'start-button secondary', '✍️ 考試模式', { type: 'button' });
        exam.addEventListener('click', () => beginSession('full', null, 'exam'));
        actions.appendChild(exam);
        if (weak.length > 0) {
            const review = h('button', 'start-button secondary', `只練錯過的 ${weak.length} 句`, { type: 'button' });
            review.addEventListener('click', () => beginSession('weak'));
            actions.appendChild(review);
        }
        const paper = h('button', 'start-button secondary', '📝 紙筆默寫', { type: 'button' });
        paper.addEventListener('click', renderPaper);
        actions.appendChild(paper);
        card.appendChild(actions);
        card.appendChild(h('p', 'handout-fineprint', '「開始練習」和「考試模式」完成都有點數；「只練錯過的」和「紙筆默寫」不計點數。考試是手寫，練完記得拿紙寫一遍。'));
        root.appendChild(card);
        begin.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    // ---------- 一輪練習 ----------
    // kind：full（全部默寫，計點）、weak／retry（只默寫指定的句子，不計點）
    // mode：tap（即時回饋，預設）、exam（整句打完才批改）
    function beginSession(kind, retryItems, mode) {
        let items;
        if (kind === 'retry') items = retryItems.slice();
        else if (kind === 'weak') items = weakItems();
        else items = data.items.slice();
        if (items.length === 0) { renderIntro(); return; }
        session = {
            kind,
            mode: mode === 'exam' ? 'exam' : 'tap',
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
        if (session.mode === 'exam') renderWrite();
        else { warmAudio(); renderTap(); }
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
        let misses = 0;             // 這一句打錯的次數
        let reveals = 0;            // 被補上的字母數
        let missesHere = 0;         // 目前這個位置連錯幾次
        let hitThe = false;         // 有沒有錯在 the
        let done = false;
        let composing = false;
        let lockedUntil = 0;        // 打錯後短暫不算錯鍵，免得手停不下來、後面連按的字全被算成失誤
        const wordMisses = {};      // { 單字: 錯的次數 }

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
            if (revealed) {
                session.streak = 0;
                sfx.reveal();
            } else {
                session.streak++;
                setHint('');
                if (ch === ' ') sfx.word();
                else sfx.hit(session.streak);
            }
            if (candidates.includes(typed)) complete();
        }

        function reveal(message) {
            reveals++;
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
            const label = expected === ' ' ? '空白' : (here.word || '標點');
            wordMisses[label] = (wordMisses[label] || 0) + 1;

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
            const again = misses >= REQUEUE_MISSES || reveals > 0;
            if (state.firstTry) recordFirstTry(item.id, perfect);
            if (!perfect) {
                const reasons = Object.keys(wordMisses).filter(word => wordMisses[word] > 0).map(word => `${word}（錯 ${wordMisses[word]} 次）`);
                markMissed(item, reasons);
                if (hitThe) session.missedById[item.id].the = true;
            }
            if (again) session.queue.push(item);
            else session.cleared++;
            root.querySelector('.handout-progress').replaceWith(progressBar());

            input.disabled = true;
            track.classList.add('is-done');
            if (perfect) track.classList.add('is-perfect');
            setHint('');
            help.remove();
            feedback.className = `handout-feedback ${again ? 'is-wrong' : 'is-right'}`;
            const slips = [misses > 0 ? `失誤 ${misses} 次` : '', reveals > 0 ? `補了 ${reveals} 個字母` : ''].filter(Boolean).join('、');
            feedback.appendChild(h('p', 'handout-verdict', perfect ? '🎯 Perfect！零失誤'
                : again ? `打完了！不過${slips}，等一下再練一次這句。`
                    : `✅ 完成！${slips}`));
            // 顯示他自己打出來的寫法（例如 It's），不換成另一種算對的寫法
            const line = h('p', 'handout-full translate-model');
            appendMarkingThe(line, typed);
            line.appendChild(speakButton(typed));
            feedback.appendChild(line);
            if (hitThe) appendTheNote(feedback, item, true);
            if (item.note) feedback.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
            if (!hitThe) appendTheNote(feedback, item, false);
            if (perfect) sfx.win(); else sfx.word();
            setTimeout(() => { if (session && session.current === state) speak(typed); }, perfect ? 650 : 250);

            const next = h('button', 'start-button', session.queue.length === 0 ? '看結果' : '下一句', { type: 'button' });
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
        input.addEventListener('focus', () => track.classList.add('is-focus'));
        input.addEventListener('blur', () => track.classList.remove('is-focus'));
        track.addEventListener('click', () => { if (!done) input.focus({ preventScroll: true }); });
        help.addEventListener('click', () => { if (!done) { reveal(''); if (!done) input.focus({ preventScroll: true }); } });

        input.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    // ---------- 默寫（考試模式）：整句打完才批改 ----------
    function markMissed(item, reasons) {
        let entry = session.missedById[item.id];
        if (!entry) {
            entry = { item, reasons: [] };
            session.missedById[item.id] = entry;
            session.missed.push(entry);
        }
        reasons.forEach(reason => { if (reason && !entry.reasons.includes(reason)) entry.reasons.push(reason); });
    }

    // 逐字對照：寫對的照常顯示，寫錯的劃掉並補上正確的字
    function diffLine(ops) {
        const line = h('p', 'translate-diff');
        ops.forEach(op => {
            if (op.type === 'same') line.appendChild(h('span', '', op.given));
            else if (op.type === 'replace') {
                line.appendChild(h('del', 'translate-bad', op.given));
                line.appendChild(h('ins', 'translate-good', op.expected));
            } else if (op.type === 'missing') line.appendChild(h('ins', 'translate-good', op.expected));
            else line.appendChild(h('del', 'translate-bad', op.given));
            line.appendChild(document.createTextNode(' '));
        });
        return line;
    }

    function diffReasons(ops) {
        const reasons = [];
        ops.forEach(op => {
            if (op.type === 'replace') reasons.push(op.spelling ? `${op.expected} 拼錯（寫成 ${op.given}）` : `${op.expected} 寫成了 ${op.given}`);
            else if (op.type === 'missing') reasons.push(`漏了 ${op.expected}`);
            else if (op.type === 'extra') reasons.push(`多寫了 ${op.given}`);
        });
        return reasons;
    }

    function renderWrite() {
        const state = session.current;
        const { item } = state;
        const model = modelAnswer(item);

        root.innerHTML = '';
        const quit = h('button', 'quit-button', '離開', { type: 'button' });
        quit.addEventListener('click', confirmQuit);
        root.appendChild(header(quit));
        root.appendChild(progressBar());

        const form = h('form', 'handout-card', null, { autocomplete: 'off', novalidate: '' });
        if (!state.firstTry) form.appendChild(h('p', 'handout-again', '再考一次'));
        form.appendChild(h('p', 'translate-label', item.label || ''));
        form.appendChild(h('p', 'handout-zh', item.zh));
        const input = h('input', 'translate-input', null, {
            type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false',
            enterkeyhint: 'send', 'aria-label': '英文句子', placeholder: '在這裡打出整句英文',
        });
        // 照著訂正時要自己打，不能貼上
        input.addEventListener('paste', event => { if (state.phase === 'copy') event.preventDefault(); });
        form.appendChild(input);
        const feedback = h('div', 'handout-feedback', null, { role: 'status', 'aria-live': 'polite' });
        form.appendChild(feedback);
        const actions = h('div', 'handout-actions');
        const submit = h('button', 'start-button', '送出', { type: 'submit' });
        const giveUp = h('button', 'start-button secondary handout-small', '不會，看答案', { type: 'button' });
        actions.appendChild(submit);
        actions.appendChild(giveUp);
        form.appendChild(actions);
        root.appendChild(form);

        function settle(correctFirstTry) {
            if (state.firstTry && !state.recorded) {
                state.recorded = true;
                recordFirstTry(item.id, correctFirstTry);
            }
        }

        function showRight() {
            state.phase = 'done';
            settle(true);
            session.cleared++;
            root.querySelector('.handout-progress').replaceWith(progressBar());
            input.value = model;
            input.readOnly = true;
            input.classList.remove('is-wrong');
            input.classList.add('is-right');
            feedback.className = 'handout-feedback is-right';
            feedback.innerHTML = '';
            feedback.appendChild(h('p', 'handout-verdict', '✅ 完全正確！'));
            if (item.note) feedback.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
            appendTheNote(feedback, item, false);
            speak(model);
            actions.innerHTML = '';
            const next = h('button', 'start-button', session.queue.length === 0 ? '看結果' : '下一句', { type: 'button' });
            next.addEventListener('click', nextQuestion);
            actions.appendChild(next);
            next.focus({ preventScroll: true });
        }

        // 寫錯或看答案：顯示正確句子，照著打對一次，這句排到最後再默寫
        function showWrong(ops) {
            state.phase = 'copy';
            settle(false);
            const reasons = ops ? diffReasons(ops) : ['不會寫，看了答案'];
            const hitThe = involvesThe(ops);
            markMissed(item, reasons);
            if (hitThe) session.missedById[item.id].the = true;
            feedback.className = 'handout-feedback is-wrong';
            feedback.innerHTML = '';
            if (ops) {
                const count = ops.filter(op => op.type !== 'same').length;
                feedback.appendChild(h('p', 'handout-verdict', `❌ 錯了 ${count} 個字，考試會扣 ${count * POINTS_PER_WORD} 分`));
                feedback.appendChild(h('p', 'handout-note', '你寫的（紅色劃掉的是錯的，綠色是該寫的）：'));
                feedback.appendChild(diffLine(ops));
            } else {
                feedback.appendChild(h('p', 'handout-verdict', '沒關係，先看答案：'));
            }
            if (hitThe) appendTheNote(feedback, item, true);
            feedback.appendChild(h('p', 'handout-note', '正確的句子：'));
            feedback.appendChild(answerLine(item));
            if (!hitThe) appendTheNote(feedback, item, false);
            if (item.note) feedback.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
            feedback.appendChild(h('p', 'translate-todo', '👉 照著正確的句子打一遍，等一下會再考這句。'));
            speak(model);
            input.value = '';
            input.classList.add('is-wrong');
            input.placeholder = '照著上面正確的句子打一遍';
            giveUp.remove();
            submit.textContent = '打好了';
            input.focus({ preventScroll: true });
        }

        form.addEventListener('submit', event => {
            event.preventDefault();
            if (state.phase === 'done') { nextQuestion(); return; }
            const value = input.value.trim();
            if (!value) { input.focus({ preventScroll: true }); return; }
            const result = grade(value, item);

            if (state.phase === 'copy') {
                if (result.verdict === 'ok') {
                    session.queue.push(item);
                    nextQuestion();
                    return;
                }
                const old = feedback.querySelector('.translate-copy-error');
                if (old) old.remove();
                const hint = result.verdict === 'careless' ? result.notes.join('；') : '還有字不一樣，對照上面的句子再檢查一次';
                feedback.appendChild(h('p', 'translate-todo translate-copy-error', `⚠️ ${hint}`));
                input.focus({ preventScroll: true });
                return;
            }

            if (result.verdict === 'ok') { showRight(); return; }
            if (result.verdict === 'careless') {
                // 字都對，只差大小寫或標點：考試一樣會扣分，要改到對
                settle(false);
                markMissed(item, result.notes);
                input.classList.add('is-wrong');
                feedback.className = 'handout-feedback is-wrong';
                feedback.innerHTML = '';
                feedback.appendChild(h('p', 'handout-verdict', '差一點！字都對了，但是這些地方考試會扣分：'));
                const list = h('ul', 'translate-notes');
                result.notes.forEach(note => list.appendChild(h('li', '', note)));
                feedback.appendChild(list);
                feedback.appendChild(h('p', 'translate-todo', '👉 直接在上面改好，再送出一次。'));
                input.focus({ preventScroll: true });
                return;
            }
            showWrong(result.diff || []);
        });
        giveUp.addEventListener('click', () => showWrong(null));
        input.focus({ preventScroll: true });
        window.scrollTo(0, 0);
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
        const tap = session.mode !== 'exam';
        card.appendChild(h('h3', 'handout-result-title', missed.length === 0 ? (tap ? '全部零失誤！' : '全部一次寫對！') : '全部寫完了，完成！'));
        card.appendChild(h('p', 'handout-result-score', `${tap ? '零失誤' : '一次寫對'} ${firstTry} / ${total} 句（${percent}%）`));
        if (reward) {
            card.appendChild(h('p', 'handout-result-points', reward.points > 0
                ? `🪙 獲得 ${reward.points} 點${reward.firstClear > 0 ? `（含第一次完成 +${reward.firstClear}）` : ''}`
                : '今天的點數已經拿過了，明天再來可以再拿。'));
        } else {
            card.appendChild(h('p', 'handout-result-points', '加強練習不計點數。'));
        }
        card.appendChild(h('p', 'handout-fineprint', '考試是手寫：現在拿一張紙，用「紙筆默寫」把每一句寫一遍，最有效！'));

        const actions = h('div', 'handout-actions');
        const paper = h('button', 'start-button', '📝 紙筆默寫', { type: 'button' });
        paper.addEventListener('click', renderPaper);
        actions.appendChild(paper);
        if (missed.length > 0) {
            const retry = h('button', 'start-button secondary', `只練這次錯的 ${missed.length} 句`, { type: 'button' });
            const mode = session.mode;
            retry.addEventListener('click', () => beginSession('retry', missed.map(entry => entry.item), mode));
            actions.appendChild(retry);
        }
        const again = h('button', 'start-button secondary', '再練一次', { type: 'button' });
        again.addEventListener('click', renderIntro);
        actions.appendChild(again);
        card.appendChild(actions);
        root.appendChild(card);

        if (missed.length > 0) root.appendChild(missedList(missed, tap ? '考前小抄：這次有失誤的句子' : '考前小抄：這次沒有一次寫對的句子'));
        paper.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    // ---------- 紙筆默寫：只看中文，在紙上寫完再對答案 ----------
    function renderPaper() {
        session = null;
        root.innerHTML = '';
        const back = h('button', 'quit-button', '回上一頁', { type: 'button' });
        back.addEventListener('click', renderIntro);
        root.appendChild(header(back));

        const card = h('div', 'handout-card');
        card.appendChild(h('p', 'handout-fineprint translate-paper-tip', '拿一張紙，看中文把每一句英文寫下來。全部寫完再按「對答案」，自己用紅筆訂正。'));
        const rows = [];
        data.items.forEach(item => {
            const row = h('div', 'handout-missed');
            row.appendChild(h('p', 'handout-zh', `${item.label ? `${item.label}　` : ''}${item.zh}`));
            const answer = answerLine(item);
            answer.hidden = true;
            row.appendChild(answer);
            rows.push(answer);
            card.appendChild(row);
        });
        const actions = h('div', 'handout-actions translate-paper-actions');
        const reveal = h('button', 'start-button', '對答案', { type: 'button' });
        reveal.addEventListener('click', () => {
            const show = rows[0].hidden;
            rows.forEach(answer => { answer.hidden = !show; });
            reveal.textContent = show ? '把答案蓋起來' : '對答案';
        });
        actions.appendChild(reveal);
        card.appendChild(actions);
        root.appendChild(card);
        window.scrollTo(0, 0);
    }

    window.TranslateMode = { start, stop, isBusy };
})();
