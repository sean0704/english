// 講義填空 — 老師講義的例句填空練習。對外只有 window.HandoutMode = { start, stop, isBusy }
// 題庫是獨立的 JSON（見 g8_1_unit6_handout.json）；批改沿用 trainer-grading.js 的 gradeBlank。
(function () {
    'use strict';

    const STORAGE_KEY = 'englishHandout_v1';
    const MIXED_SIZE = 25;          // 「全部混合」一輪的題數
    const MAX_HEARTS = 5;           // 比照單字拼寫：答錯扣一顆，用完這一輪就失敗（用提示不扣）
    const REFILL_EVERY = 5;         // 每答對這麼多句補一顆愛心（最多補到滿）
    const DAILY_CAP = 100;          // 這個模式一天最多拿的點數

    let bridge = null;
    let root = null;
    let listInfo = null;
    let data = null;                // 目前題庫（JSON）
    let session = null;             // 進行中的一輪練習
    let startToken = 0;             // 讓過期的非同步載入失效
    const cache = {};               // 已載入的題庫：{ 檔名: json }

    const grading = () => window.TrainerGrading;

    function h(tag, cls, text, attrs) {
        const el = document.createElement(tag);
        if (cls) el.className = cls;
        if (text !== undefined && text !== null) el.textContent = text;
        if (attrs) Object.keys(attrs).forEach(key => el.setAttribute(key, attrs[key]));
        return el;
    }

    function shuffle(list) {
        const copy = list.slice();
        for (let i = copy.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [copy[i], copy[j]] = [copy[j], copy[i]];
        }
        return copy;
    }

    // ---------- 練習紀錄：{ items: { 題號: { s: 作答次數, w: 待加強次數 } }, best: { 單元代號: 一次答對率 } } ----------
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

    function itemStat(store, id) {
        const stat = store.items[id];
        return { s: Number(stat && stat.s) || 0, w: Number(stat && stat.w) || 0 };
    }

    // ---------- 題目 ----------
    const isMixed = () => listInfo.group === 'all';

    function poolItems() {
        return isMixed() ? data.items.slice() : data.items.filter(item => String(item.group) === String(listInfo.group));
    }

    function weakItems() {
        const store = readStore();
        return poolItems().filter(item => itemStat(store, item.id).w > 0);
    }

    function firstAnswer(blank) {
        return grading().expandTemplate(blank.answer)[0];
    }

    function fullSentence(item) {
        return item.prompt.replace(/\{\{(\d+)\}\}/g, (match, n) => firstAnswer(item.blanks[Number(n) - 1]));
    }

    function validate(json) {
        if (!json || !json.unit || !Array.isArray(json.items) || json.items.length === 0) return false;
        return json.items.every(item => item && item.id && typeof item.prompt === 'string' && Array.isArray(item.blanks)
            && item.blanks.length > 0 && item.blanks.every(blank => blank && typeof blank.answer === 'string'));
    }

    // ---------- 進入點 ----------
    async function start(bridgeApi, info) {
        bridge = bridgeApi;
        listInfo = info;
        root = document.getElementById('handout-container');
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
                if (!validate(json)) throw new Error('invalid handout data');
                cache[info.file] = json;
            }
        } catch (error) {
            if (token !== startToken) return;
            await fail('題庫沒有載入成功，請檢查網路後再試一次。');
            return;
        }
        if (token !== startToken) return;
        data = cache[info.file];
        if (poolItems().length === 0) {
            await fail('這個單元目前沒有題目。');
            return;
        }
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

    // ---------- 開始前的說明畫面 ----------
    function header(rightButton) {
        const bar = h('div', 'handout-header');
        const titles = h('div', 'handout-titles');
        titles.appendChild(h('h2', 'handout-title', listInfo.name));
        titles.appendChild(h('p', 'handout-subtitle', data.unit.subtitle || ''));
        bar.appendChild(titles);
        if (rightButton) bar.appendChild(rightButton);
        return bar;
    }

    function renderIntro() {
        session = null;
        const store = readStore();
        const pool = poolItems();
        const weak = weakItems();
        const best = store.best[listInfo.path];
        root.innerHTML = '';

        const back = h('button', 'quit-button', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        root.appendChild(header(back));

        const card = h('div', 'handout-card');
        const count = isMixed() ? Math.min(MIXED_SIZE, pool.length) : pool.length;
        const facts = h('ul', 'handout-facts');
        facts.appendChild(h('li', '', isMixed()
            ? `從全部 ${pool.length} 句裡抽 ${count} 句，以前錯過的和還沒練過的會先出。`
            : `這一組共 ${count} 句，都是講義上的例句。`));
        facts.appendChild(h('li', '', '看中文，把英文句子的空格填回去；一格填一個字。按 Enter 送出。'));
        facts.appendChild(h('li', '', '答錯的句子會在這一輪的最後再考一次，全部答對才算完成。'));
        facts.appendChild(h('li', '', `有 ${MAX_HEARTS} 顆愛心 ❤️：答錯或看答案扣一顆，扣完就失敗、拿不到點數。用 💡 提示不扣；每答對 ${REFILL_EVERY} 句補一顆。`));
        facts.appendChild(h('li', '', typeof best === 'number' ? `目前最佳紀錄：一次答對 ${best}%` : '還沒有練習紀錄。'));
        card.appendChild(facts);

        let shuffleBox = null;
        if (!isMixed()) {
            const label = h('label', 'handout-option');
            shuffleBox = h('input', '', null, { type: 'checkbox' });
            label.appendChild(shuffleBox);
            label.appendChild(document.createTextNode(' 打亂順序（不勾就照講義的順序）'));
            card.appendChild(label);
        }

        const actions = h('div', 'handout-actions');
        const begin = h('button', 'start-button', '開始練習', { type: 'button' });
        begin.addEventListener('click', () => beginSession('full', Boolean(shuffleBox && shuffleBox.checked)));
        actions.appendChild(begin);
        if (weak.length > 0) {
            const review = h('button', 'start-button secondary', `只練錯過的 ${weak.length} 句`, { type: 'button' });
            review.addEventListener('click', () => beginSession('weak', true));
            actions.appendChild(review);
        }
        card.appendChild(actions);
        if (weak.length > 0) card.appendChild(h('p', 'handout-fineprint', '「只練錯過的」是加強用，不計點數，也不扣愛心。'));
        root.appendChild(card);
        begin.focus({ preventScroll: true });
    }

    // ---------- 一輪練習 ----------
    // kind：full（整組，計點）、weak（只練以前錯過的，不計點）、retry（只練這一輪錯的，不計點）
    function beginSession(kind, shuffled, retryItems) {
        const store = readStore();
        let items;
        if (kind === 'retry') {
            items = shuffle(retryItems);
        } else if (kind === 'weak') {
            items = shuffle(weakItems());
        } else if (isMixed()) {
            items = shuffle(poolItems())
                .map(item => ({ item, stat: itemStat(store, item.id) }))
                .sort((a, b) => (b.stat.w - a.stat.w) || (a.stat.s - b.stat.s))
                .slice(0, MIXED_SIZE)
                .map(entry => entry.item);
            items = shuffle(items);
        } else {
            items = shuffled ? shuffle(poolItems()) : poolItems();
        }
        if (items.length === 0) { renderIntro(); return; }
        session = {
            kind,
            queue: items.slice(),
            total: items.length,
            cleared: 0,
            missed: [],          // 這一輪沒有一次答對的題目（照出現順序、不重複）
            missedIds: {},
            finished: false,
            current: null,
            hearts: kind === 'full' ? MAX_HEARTS : null,   // 加強練習（weak／retry）不算愛心
        };
        nextQuestion();
    }

    function nextQuestion() {
        if (session.queue.length === 0) { finish(); return; }
        const item = session.queue.shift();
        session.current = { item, phase: 'answer', hinted: false, failed: false };
        renderQuestion();
    }

    function renderQuestion() {
        const { item } = session.current;
        const state = session.current;
        root.innerHTML = '';

        const quit = h('button', 'quit-button', '離開', { type: 'button' });
        quit.addEventListener('click', confirmQuit);
        root.appendChild(header(quit));

        const progress = h('div', 'handout-progress');
        const track = h('div', 'handout-progress-track');
        const fill = h('div', 'handout-progress-fill');
        fill.style.width = `${Math.round((session.cleared / session.total) * 100)}%`;
        track.appendChild(fill);
        progress.appendChild(track);
        progress.appendChild(h('span', 'handout-progress-text', `已完成 ${session.cleared} / ${session.total}`));
        root.appendChild(progress);
        let heartsEl = null;
        if (session.hearts !== null) {
            heartsEl = heartsRow(session.hearts);
            root.appendChild(heartsEl);
            if (session.refilled) {
                root.appendChild(h('p', 'handout-refill', `答對 ${REFILL_EVERY} 句，愛心回補！❤️`, { role: 'status' }));
                session.refilled = false;
            }
        }

        const form = h('form', 'handout-card handout-question', null, { autocomplete: 'off', novalidate: '' });
        if (session.missedIds[item.id]) form.appendChild(h('p', 'handout-again', '再考一次'));
        form.appendChild(h('p', 'handout-zh', item.zh || ''));

        const sentence = h('p', 'handout-sentence');
        const inputs = [];
        item.prompt.split(/(\{\{\d+\}\})/).forEach(part => {
            const match = part.match(/^\{\{(\d+)\}\}$/);
            if (!match) { if (part) sentence.appendChild(document.createTextNode(part)); return; }
            const index = Number(match[1]) - 1;
            const input = h('input', 'handout-blank', null, {
                type: 'text', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false',
                enterkeyhint: 'send', 'aria-label': `第 ${index + 1} 格`,
            });
            const length = firstAnswer(item.blanks[index]).length;
            input.style.width = `${Math.max(7, length + 2)}ch`;
            // 訂正時要自己打，不能貼上
            input.addEventListener('paste', event => { if (state.phase === 'retype') event.preventDefault(); });
            inputs[index] = input;
            sentence.appendChild(input);
        });
        form.appendChild(sentence);

        const feedback = h('div', 'handout-feedback', null, { role: 'status', 'aria-live': 'polite' });
        form.appendChild(feedback);

        const actions = h('div', 'handout-actions');
        const submit = h('button', 'start-button', '送出', { type: 'submit' });
        const hint = h('button', 'start-button secondary handout-small', '💡 提示', { type: 'button' });
        const giveUp = h('button', 'start-button secondary handout-small', '不會，看答案', { type: 'button' });
        actions.appendChild(submit);
        actions.appendChild(hint);
        actions.appendChild(giveUp);
        form.appendChild(actions);
        root.appendChild(form);

        const firstOpen = () => inputs.find(input => !input.readOnly && !input.value.trim()) || inputs.find(input => !input.readOnly);

        hint.addEventListener('click', () => {
            state.hinted = true;
            inputs.forEach((input, index) => {
                input.placeholder = firstAnswer(item.blanks[index]).split(' ').map(word => `${word[0]}…`).join(' ');
            });
            // 提示同時唸出整句英文；按過之後按鈕變成「再聽一次」，可以重複聽
            hint.textContent = '🔊 再聽一次';
            speak(fullSentence(item));
            const target = firstOpen();
            if (target) target.focus();
        });

        giveUp.addEventListener('click', () => reveal(inputs.map(() => false)));

        // 顯示正確答案，錯的格子清空等學生照著重打
        function reveal(okList) {
            state.failed = true;
            if (session.hearts !== null) {
                session.hearts -= 1;
                const fresh = heartsRow(session.hearts);
                heartsEl.replaceWith(fresh);
                heartsEl = fresh;
                if (session.hearts <= 0) { revealOut(okList); return; }
            }
            state.phase = 'retype';
            inputs.forEach((input, index) => {
                input.classList.remove('is-wrong', 'is-right');
                if (okList[index]) {
                    input.readOnly = true;
                    input.classList.add('is-right');
                } else {
                    input.value = '';
                    input.placeholder = '';
                    input.classList.add('is-wrong');
                }
            });
            feedback.className = 'handout-feedback is-wrong';
            feedback.innerHTML = '';
            feedback.appendChild(h('p', 'handout-verdict', '❌ 答錯了，正確答案是：'));
            feedback.appendChild(answerLine(item));
            feedback.appendChild(h('p', 'handout-note', '請把紅色的格子照著打一次，再按 Enter。這一句等一下會再考一次。'));
            hint.hidden = true;
            giveUp.hidden = true;
            submit.textContent = '訂正好了';
            const target = firstOpen();
            if (target) target.focus();
        }

        // 最後一顆愛心也沒了：只顯示正確答案，不用訂正，按下去看結果
        function revealOut(okList) {
            state.phase = 'out';
            inputs.forEach((input, index) => {
                input.readOnly = true;
                input.classList.remove('is-wrong', 'is-right');
                input.classList.add(okList[index] ? 'is-right' : 'is-wrong');
            });
            feedback.className = 'handout-feedback is-wrong';
            feedback.innerHTML = '';
            feedback.appendChild(h('p', 'handout-verdict', '❌ 答錯了，正確答案是：'));
            feedback.appendChild(answerLine(item));
            feedback.appendChild(h('p', 'handout-note', '💔 愛心用完了，這一輪到這裡結束。'));
            hint.hidden = true;
            giveUp.hidden = true;
            submit.textContent = '看結果';
            submit.focus({ preventScroll: true });
            speak(fullSentence(item));
        }

        function showCorrect() {
            state.phase = 'done';
            inputs.forEach((input, index) => {
                input.readOnly = true;
                input.classList.remove('is-wrong');
                input.classList.add('is-right');
                input.value = bestSpelling(input.value, item.blanks[index]);
            });
            feedback.className = 'handout-feedback is-right';
            feedback.innerHTML = '';
            feedback.appendChild(h('p', 'handout-verdict', state.failed ? '✏️ 訂正完成' : '✅ 答對了！'));
            const line = h('p', 'handout-full');
            line.appendChild(document.createTextNode(fullSentence(item)));
            if (window.speechSynthesis) {
                const speakBtn = h('button', 'handout-speak', '🔊', { type: 'button', title: '聽這一句', 'aria-label': '聽這一句' });
                speakBtn.addEventListener('click', () => speak(fullSentence(item)));
                line.appendChild(speakBtn);
            }
            feedback.appendChild(line);
            if (item.note) feedback.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
            hint.hidden = true;
            giveUp.hidden = true;
            submit.textContent = session.queue.length === 0 && !state.failed ? '看結果' : '下一題';
            submit.focus({ preventScroll: true });
            // 答對或訂正完成時自動唸一次整句，加深印象
            speak(fullSentence(item));
        }

        form.addEventListener('submit', event => {
            event.preventDefault();
            if (state.phase === 'done') { settle(); return; }
            if (state.phase === 'out') { settleOut(); return; }

            const open = inputs.filter(input => !input.readOnly);
            const empty = open.find(input => !input.value.trim());
            if (empty) {
                if (state.phase === 'answer') {
                    feedback.className = 'handout-feedback';
                    feedback.innerHTML = '';
                    feedback.appendChild(h('p', 'handout-note', '還有空格沒填喔。真的不會可以按「不會，看答案」。'));
                }
                empty.focus();
                return;
            }

            const results = inputs.map((input, index) => (input.readOnly ? { ok: true } : grading().gradeBlank(input.value, item.blanks[index].answer)));
            const allOk = results.every(result => result.ok);
            if (allOk) { showCorrect(); return; }

            if (state.phase === 'answer') {
                reveal(results.map(result => result.ok));
                return;
            }
            // 訂正時還是打錯：只清掉錯的格子，答案仍留在畫面上
            inputs.forEach((input, index) => {
                if (input.readOnly) return;
                if (results[index].ok) {
                    input.readOnly = true;
                    input.classList.remove('is-wrong');
                    input.classList.add('is-right');
                } else {
                    input.value = '';
                }
            });
            const target = firstOpen();
            if (target) target.focus();
        });

        // 這一題結束：記錄成績、答錯的排到最後再考
        function settle() {
            const store = readStore();
            const stat = itemStat(store, item.id);
            stat.s += 1;
            const firstTry = !state.failed && !state.hinted && !session.missedIds[item.id];
            if (state.failed) {
                stat.w = Math.min(stat.w + 1, 3);
                session.queue.push(item);
            } else {
                session.cleared += 1;
                if (firstTry) stat.w = Math.max(stat.w - 1, 0);
                // 每答對 REFILL_EVERY 句補一顆愛心
                if (session.hearts !== null && session.cleared % REFILL_EVERY === 0 && session.hearts < MAX_HEARTS) {
                    session.hearts += 1;
                    session.refilled = true;
                }
            }
            if (!firstTry && !session.missedIds[item.id]) {
                session.missedIds[item.id] = true;
                session.missed.push(item);
            }
            store.items[item.id] = stat;
            writeStore(store);
            if (window.speechSynthesis) window.speechSynthesis.cancel();
            nextQuestion();
        }

        // 愛心用完：記下這一題答錯，然後結束這一輪
        function settleOut() {
            const store = readStore();
            const stat = itemStat(store, item.id);
            stat.s += 1;
            stat.w = Math.min(stat.w + 1, 3);
            store.items[item.id] = stat;
            writeStore(store);
            if (!session.missedIds[item.id]) {
                session.missedIds[item.id] = true;
                session.missed.push(item);
            }
            if (window.speechSynthesis) window.speechSynthesis.cancel();
            failSession();
        }

        const target = firstOpen();
        if (target) target.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    function heartsRow(count) {
        const row = h('div', 'handout-hearts', null, { role: 'img', 'aria-label': `剩餘愛心 ${Math.max(0, count)} / ${MAX_HEARTS}` });
        for (let i = 0; i < MAX_HEARTS; i++) {
            row.appendChild(h('span', `handout-heart${i < count ? ' full' : ''}`, '❤️', { 'aria-hidden': 'true' }));
        }
        return row;
    }

    // 答對時把輸入整理成標準寫法（大小寫、空白），拼法照學生填的那個可接受答案
    function bestSpelling(value, blank) {
        const G = grading();
        const key = G.looseKey(value);
        const match = G.expandTemplate(blank.answer).find(answer => G.looseKey(answer) === key);
        return match || value.trim();
    }

    function answerLine(item) {
        const line = h('p', 'handout-full');
        item.prompt.split(/(\{\{\d+\}\})/).forEach(part => {
            const match = part.match(/^\{\{(\d+)\}\}$/);
            if (!match) { if (part) line.appendChild(document.createTextNode(part)); return; }
            line.appendChild(h('strong', 'handout-answer', firstAnswer(item.blanks[Number(match[1]) - 1])));
        });
        return line;
    }

    function speak(text) {
        const synth = window.speechSynthesis;
        if (!synth) return;
        synth.cancel();
        // 只唸英文：題目裡的中文說明（如「美國地鐵：」）和符號不唸
        const spoken = text.replace(/[　-鿿＀-￯]+/g, ' ').replace(/[—↔=]/g, ', ').replace(/^[\s,]+/, '').trim();
        if (!spoken) return;
        const utterance = new SpeechSynthesisUtterance(spoken);
        const voice = bridge.getPreferredVoice ? bridge.getPreferredVoice() : null;
        if (voice) utterance.voice = voice;
        utterance.lang = voice ? voice.lang : 'en-US';
        utterance.rate = 0.9;
        synth.speak(utterance);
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

    // ---------- 結算 ----------
    function grantRewards() {
        const rewards = bridge.rewards;
        const target = rewards.DAILY;
        const ledger = bridge.getLedger();
        const today = bridge.getLocalDateString();
        // 只給一次：這個單元第一次完成
        let firstClear = 0;
        if (!ledger.once[listInfo.path]) {
            ledger.once[listInfo.path] = today;
            firstClear = rewards.FIRST_CLEAR;
            bridge.grantPoints(firstClear, `第一次完成 ${listInfo.short}`);
        }
        // 每天都有：每個單元每天算一次
        if (!ledger.daily || ledger.daily.date !== today) ledger.daily = { date: today, points: 0, flags: {} };
        const daily = ledger.daily;
        if (!daily.flags || typeof daily.flags !== 'object') daily.flags = {};
        const already = Number(daily.flags[listInfo.path]) || 0;
        const points = Math.max(0, Math.min(target - already, DAILY_CAP - (Number(daily.points) || 0)));
        if (points > 0) {
            daily.flags[listInfo.path] = already + points;
            daily.points = (Number(daily.points) || 0) + points;
            const label = `完成 ${listInfo.short}`;
            bridge.grantPoints(points, label);
        }
        bridge.saveLedger();
        bridge.recordPracticeDay(listInfo.path);
        return { points: points + firstClear, firstClear, already };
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
        const back = h('button', 'quit-button', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        root.appendChild(header(back));

        const card = h('div', 'handout-card handout-result');
        card.appendChild(h('p', 'handout-result-icon', missed.length === 0 ? '🎉' : '💪'));
        card.appendChild(h('h3', 'handout-result-title', missed.length === 0 ? '全部一次答對！' : '這一輪完成了！'));
        card.appendChild(h('p', 'handout-result-score', `一次答對 ${firstTry} / ${total} 句（${percent}%）`));
        if (session.hearts !== null) card.appendChild(h('p', 'handout-result-hearts', `❤️ 剩餘愛心 ${session.hearts} / ${MAX_HEARTS}`));
        if (reward) {
            card.appendChild(h('p', 'handout-result-points', reward.points > 0
                ? `🪙 獲得 ${reward.points} 點${reward.firstClear > 0 ? `（含第一次完成 +${reward.firstClear}）` : ''}`
                : '今天這個單元的點數已經拿過了，明天再來可以再拿。'));
        } else {
            card.appendChild(h('p', 'handout-result-points', '加強練習不計點數。'));
        }

        const actions = h('div', 'handout-actions');
        if (missed.length > 0) {
            const retry = h('button', 'start-button', `只練這次錯的 ${missed.length} 句`, { type: 'button' });
            retry.addEventListener('click', () => beginSession('retry', true, missed));
            actions.appendChild(retry);
        }
        const again = h('button', `start-button${missed.length > 0 ? ' secondary' : ''}`, '再練一次', { type: 'button' });
        again.addEventListener('click', renderIntro);
        actions.appendChild(again);
        card.appendChild(actions);
        root.appendChild(card);

        if (missed.length > 0) {
            const list = h('div', 'handout-card');
            list.appendChild(h('h3', 'handout-missed-title', '這次沒有一次答對的句子'));
            missed.forEach(item => {
                const row = h('div', 'handout-missed');
                row.appendChild(h('p', 'handout-zh', item.zh || ''));
                row.appendChild(answerLine(item));
                if (item.note) row.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
                list.appendChild(row);
            });
            root.appendChild(list);
        }
        const focusTarget = actions.querySelector('button');
        if (focusTarget) focusTarget.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    // 愛心用完：這一輪失敗，不給點數、不記最佳紀錄
    function failSession() {
        session.finished = true;
        const missed = session.missed.slice();
        const cleared = session.cleared;
        const total = session.total;

        root.innerHTML = '';
        const back = h('button', 'quit-button', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        root.appendChild(header(back));

        const card = h('div', 'handout-card handout-result');
        card.appendChild(h('p', 'handout-result-icon', '💔'));
        card.appendChild(h('h3', 'handout-result-title', '練習失敗'));
        card.appendChild(h('p', 'handout-result-score', `愛心已耗盡，這次完成了 ${cleared} / ${total} 句。`));
        card.appendChild(h('p', 'handout-result-points', '複習一下下面這些句子，再試一次吧！這一輪沒有點數。'));
        const actions = h('div', 'handout-actions');
        const retry = h('button', 'start-button', `先練這次錯的 ${missed.length} 句`, { type: 'button' });
        retry.addEventListener('click', () => beginSession('retry', true, missed));
        actions.appendChild(retry);
        const again = h('button', 'start-button secondary', '再試一次', { type: 'button' });
        again.addEventListener('click', renderIntro);
        actions.appendChild(again);
        card.appendChild(actions);
        root.appendChild(card);

        const list = h('div', 'handout-card');
        list.appendChild(h('h3', 'handout-missed-title', '這次沒有一次答對的句子'));
        missed.forEach(item => {
            const row = h('div', 'handout-missed');
            row.appendChild(h('p', 'handout-zh', item.zh || ''));
            row.appendChild(answerLine(item));
            if (item.note) row.appendChild(h('p', 'handout-note', `📖 ${item.note}`));
            list.appendChild(row);
        });
        root.appendChild(list);
        retry.focus({ preventScroll: true });
        window.scrollTo(0, 0);
    }

    window.HandoutMode = { start, stop, isBusy };
})();
