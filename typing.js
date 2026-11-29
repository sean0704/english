// 英打練習：打字打怪闖關。畫面與規則都在這個檔案，透過 script.js 傳進來的 bridge 使用共用工具與點數。
// 對外：window.TypingMode = { start, stop, isBusy, lockInfo, weakKeys, keyLabel, parseKeyStats, REWARDS, BEST_KEY, KEYS_KEY, DRILL_PATH, DRILL_NAME, sprintBest, formatSeconds, SPRINT_KEY, SPRINT_PATH, SPRINT_NAME }
(function () {
    'use strict';

    // ---------- 規則 ----------
    // 只給一次：每關第一次過關、第一次打敗最終魔王。每天都有：每關打倒魔王過關一次、打敗最終魔王一次
    const REWARDS = { FIRST_CLEAR: 10, BOSS_FIRST_CLEAR: 30, DAILY_CLEAR: 5, BOSS_DAILY_CLEAR: 10 };
    const STAR_ACCURACY = 0.95; // 三顆星需要的準確率（和點數無關）
    const BEST_KEY = 'englishTyping_best_v1';
    const SOUND_KEY = 'englishTyping_sound';
    // 弱點鍵：每個鍵「第一下」打對／打錯的累積紀錄 { 字元: { h, m } }。越近期的佔越重
    const KEYS_KEY = 'englishTyping_keys_v1';
    const KEY_DECAY = 0.7;      // 每練到一次，舊紀錄打七折再加上這一場的
    const WEAK_MIN_MISS = 1;    // 累積打錯至少這麼多才算弱點
    const WEAK_MIN_RATE = 0.04; // 而且錯誤率至少這麼高
    const WEAK_MAX = 5;         // 一次最多加強幾個鍵
    const DRILL_WORDS = 24;     // 弱點加強挑幾個單字（另外再加鍵位組合）
    const DRILL_PATH = 'typing:drill';
    // A 到 Z 計時挑戰：只記最佳秒數 { ms, date }，沒有點數
    const SPRINT_PATH = 'typing:atoz';
    const SPRINT_KEY = 'englishTyping_atoz_v1';
    const SPRINT_LETTERS = 'abcdefghijklmnopqrstuvwxyz';
    const MAX_HEARTS = 3;
    // 連擊越高，每一下打得越痛
    const COMBO_TIERS = [{ at: 50, mult: 4 }, { at: 25, mult: 3 }, { at: 10, mult: 2 }, { at: 0, mult: 1 }];

    // 每一關打三隻：兩隻小怪加一隻魔王。fill 是「攻擊倒數」從空到滿的秒數，越小越緊張
    const WAVES = [{ hp: 60, fill: 16 }, { hp: 100, fill: 14 }, { hp: 150, fill: 12, boss: true }];
    // 小怪每一場隨機抽兩隻，每次玩都不太一樣
    const MINIONS = [
        { emoji: '👾', name: '鍵盤小怪' }, { emoji: '🦖', name: '亂碼暴龍' }, { emoji: '👻', name: '漏字幽靈' },
        { emoji: '🦇', name: '錯鍵蝙蝠' }, { emoji: '🕷️', name: '亂敲蜘蛛' }, { emoji: '🦂', name: '標點毒蠍' },
        { emoji: '🐙', name: '八爪亂打怪' }, { emoji: '🧟', name: '拼錯殭屍' }, { emoji: '🦀', name: '橫行螃蟹' },
        { emoji: '🐍', name: '繞路大蛇' }, { emoji: '🤖', name: '當機機器人' }, { emoji: '🦑', name: '墨水烏賊' },
        { emoji: '🐊', name: '咬字鱷魚' }, { emoji: '🦍', name: '重拳猩猩' }, { emoji: '🐺', name: '搶拍野狼' },
        { emoji: '🦏', name: '橫衝犀牛' },
    ];
    // 每一關有自己的魔王
    const BOSSES = {
        // theme：登場時戰鬥區換成這隻魔王的場景（背景與登場動作在 typing.css）；particle／motion：背景飄的東西和飄法；cry：登場喊話
        home: { emoji: '👹', name: '鍵位大王', theme: 'home', particle: '⚡', motion: 'twinkle', cry: '鍵位大王駕到！' },
        top: { emoji: '🦅', name: '高空魔鷹', theme: 'top', particle: '☁', motion: 'drift', cry: '魔鷹從高空俯衝！' },
        bottom: { emoji: '🦈', name: '深海巨鯊', theme: 'bottom', particle: '○', motion: 'rise', cry: '巨鯊浮出海面！' },
        words: { emoji: '🧙', name: '咒語巫師', theme: 'words', particle: '✦', motion: 'twinkle', cry: '巫師開始唸咒！' },
        vocab: { emoji: '🐲', name: '錯字魔龍', theme: 'vocab', particle: '•', motion: 'rise', cry: '魔龍噴出火焰！' },
        drill: { emoji: '🎯', name: '弱點標靶', theme: 'home', particle: '✦', motion: 'twinkle', cry: '瞄準弱點標靶！' },
    };
    let lastMinions = []; // 上一場出過的小怪，下一場盡量不重複

    function pickMonsters(levelId) {
        // 最終魔王：關卡自己指定三個階段，不抽小怪
        if (LEVELS[levelId].waves) return LEVELS[levelId].waves.map(wave => ({ ...wave }));
        const fresh = shuffle(MINIONS.filter(m => !lastMinions.includes(m.name)));
        const minions = fresh.slice(0, WAVES.length - 1);
        lastMinions = minions.map(m => m.name);
        return WAVES.map((wave, i) => ({ ...wave, ...(wave.boss ? BOSSES[levelId] || BOSSES.vocab : minions[i]) }));
    }

    const LEVELS = {
        home: {
            name: '基本鍵位',
            intro: '手指放在 A S D F 和 J K L ; 上，這一排是每根手指的「家」。',
            words: ['asdf', 'jkl;', 'fjfj', 'dkdk', 'slsl', 'a;a;', 'dad', 'sad', 'lad', 'all', 'ask', 'add', 'fall', 'lass', 'had', 'has', 'glad', 'half', 'hall', 'dash', 'flash', 'shall', 'glass', 'salad', 'flask', 'a lad', 'a salad', 'ask dad', 'all fall', 'dad has a flag'],
        },
        top: {
            name: '上排鍵',
            intro: '打上排時手指往上伸，打完要回到 A S D F 和 J K L ; 。',
            words: ['the', 'you', 'your', 'type', 'quiet', 'water', 'today', 'study', 'write', 'party', 'hurry', 'after', 'their', 'sister', 'father', 'eight', 'house', 'light', 'right', 'read', 'words', 'weather', 'story', 'order', 'future', 'yellow', 'should', 'teeth', 'great', 'these', 'those', 'little', 'people', 'quite', 'tired', 'together'],
        },
        bottom: {
            name: '下排鍵',
            intro: '打下排時手指往下彎，手腕不要跟著移動。',
            words: ['zoo', 'box', 'very', 'move', 'name', 'back', 'come', 'next', 'exam', 'buzz', 'mix', 'cabin', 'music', 'number', 'monkey', 'banana', 'camera', 'visit', 'brave', 'cover', 'voice', 'between', 'change', 'example', 'machine', 'vacation', 'excited', 'amazing', 'lazy', 'zebra', 'knock', 'black', 'climb', 'movie', 'because'],
        },
        words: {
            name: '常用單字',
            intro: '眼睛看畫面、不要看鍵盤，照著指法圖慢慢打，準確比快重要。',
            words: ['about', 'again', 'always', 'animal', 'answer', 'before', 'better', 'breakfast', 'brother', 'children', 'different', 'dinner', 'early', 'every', 'family', 'favorite', 'friend', 'garden', 'happy', 'homework', 'important', 'kitchen', 'library', 'morning', 'mother', 'never', 'often', 'picture', 'question', 'school', 'something', 'teacher', 'thank you', 'tomorrow', 'usually', 'weekend', 'window', 'yesterday', 'good morning', 'see you later'],
        },
        vocab: {
            name: '課本單字',
            intro: '這一關的字都是課本單元的單字，順便複習拼法。',
            words: [], // 開始時從開放中的單字拼寫單元載入
        },
    };

    // ---------- 最終魔王 ----------
    // 前五關都過關才能挑戰。同一隻魔王變身三次，每個階段換一批題目：鍵位 → 單字 → 短句
    const FINAL_SENTENCES = [
        'see you tomorrow', 'i like to read', 'good morning', 'how are you today', 'thank you very much',
        'this is my friend', 'we play after school', 'she has a red bike', 'what time is it', 'i am very happy',
        'open the window', 'he is my brother', 'do your homework', 'my favorite animal', 'come back home',
        'it is a sunny day', 'i can type fast', 'look at the picture', 'time for dinner', 'let me try again',
        'where is my book', 'have a nice weekend', 'we are a family', 'never give up',
    ];
    const FINAL_PHASES = [
        // 三個階段各有場景：亂碼虛空（飄著亂碼）→ 暴怒雷雲（閃電）→ 終極煉獄（火星）
        { emoji: '😈', name: '亂碼魔王', pool: 'keys', theme: 'final1', particle: '#@%&?!', motion: 'twinkle', cry: '最終魔王降臨！' },
        { emoji: '👿', name: '暴怒魔王', pool: 'words', theme: 'final2', particle: '⚡', motion: 'twinkle', cry: '魔王暴怒了！' },
        { emoji: '💀', name: '終極型態', pool: 'sentences', theme: 'final3', particle: '•', motion: 'rise', cry: '終極型態覺醒！' },
    ];
    const GOLD_EVERY = 5;        // 每幾個字出現一個「弱點字」
    const SPACE_KNOCKBACK = 0.2; // 魔王關的短句：每打完其中一個單字，攻擊倒數打退一點
    const finalWaves = (hps, fills) => FINAL_PHASES.map((phase, i) => ({ ...phase, boss: true, hp: hps[i], fill: fills[i] }));
    const FINAL_TIPS = [
        '最終魔王會變身三次：先考鍵位，再考單字，最後考短句。',
        '金色的字是魔王的弱點，整個字都沒打錯，傷害加倍！',
        '打短句時，每打完一個單字（按下空白鍵）也能把攻擊倒數打退一點。',
    ];
    LEVELS.final = {
        name: '最終魔王',
        intro: '前五關學到的全部用上！手指放回 A S D F 和 J K L ; ，穩穩地打。',
        tips: FINAL_TIPS.concat('每次魔王變身會補回一顆愛心；三顆愛心用完就失敗。'),
        requires: ['home', 'top', 'bottom', 'words', 'vocab'],
        lockedHint: '先通過前五關，才能挑戰最終魔王。',
        firstClear: REWARDS.BOSS_FIRST_CLEAR,
        dailyClear: REWARDS.BOSS_DAILY_CLEAR,
        healOnPhase: true,
        waves: finalWaves([150, 200, 240], [12, 11, 10]),
        winTitle: '你打敗了最終魔王！',
        challengeText: '挑戰最終魔王',
        words: [],
    };

    // ---------- 隱藏牛關 ----------
    // 彩蛋關：前五關都拿到三顆星、而且打敗過最終魔王才會出現（在那之前選單上完全看不到）。
    // 五頭牛輪番上場，題目越來越長；倒數更快、打退更少、打錯罰更重，而且換階段不補愛心。只有第一次通關給點數
    const COW_SENTENCES = [
        'the cows are not what they seem', 'never stop typing until the end', 'my fingers stay on the home keys',
        'a brown cow jumps over the fence', 'there is no secret level here', 'please close the gate behind you',
        'the farmer counts all the cows', 'i practice typing every single day', 'look at the screen not the keys',
        'we drink fresh milk for breakfast', 'the herd is running down the hill', 'slow and steady wins the race',
        'three stars on every single level', 'the king of cows is very angry', 'keep calm and type the words',
        'my hands know where the keys are', 'green grass grows on the big farm', 'the last cow is the strongest one',
        'do not look down at your fingers', 'you found the hidden cow level',
    ];
    const COW_PHASES = [
        // 五個場景：牧場白天 → 黃昏衝鋒 → 泥沼 → 暴風草原 → 牛魔王的火焰牛棚
        { emoji: '🐄', name: '暴走乳牛', pool: 'words', theme: 'cow1', particle: '🌼', motion: 'drift', cry: '哞～～你闖進了隱藏牛關！', hp: 200, fill: 9 },
        { emoji: '🐂', name: '蠻牛衝鋒隊', pool: 'longWords', theme: 'cow2', particle: '💨', motion: 'drift', cry: '蠻牛衝過來了！', hp: 220, fill: 8 },
        { emoji: '🐃', name: '泥沼水牛', pool: 'sentences', theme: 'cow3', particle: '○', motion: 'rise', cry: '水牛從泥沼站起來！', hp: 240, fill: 7 },
        { emoji: '🦬', name: '狂奔野牛', pool: 'cowSentences', theme: 'cow4', particle: '⚡', motion: 'twinkle', cry: '野牛群狂奔而來！', hp: 260, fill: 7 },
        { emoji: '🐮', name: '牛魔王', pool: 'cowSentences', theme: 'cow5', particle: '•', motion: 'rise', cry: '牛魔王親自出馬！', hp: 280, fill: 6.5 },
    ];
    const STAR_LEVELS = ['home', 'top', 'bottom', 'words', 'vocab'];
    LEVELS.cow = {
        name: '隱藏牛關',
        intro: '哞～你找到隱藏牛關了！五頭牛輪番上場，這裡比最終魔王難很多。',
        tips: [
            '一共五個階段：單字 → 長單字 → 短句 → 長句 → 牛魔王的長句。',
            '這一關的攻擊倒數更快，打完字只能把它打退一點點，打錯會被追得更緊。',
            '換階段不會補愛心；三顆愛心要撐完五頭牛。',
            '金色的字是弱點，整個字都沒打錯，傷害加倍！',
        ],
        requires: [...STAR_LEVELS, 'final'],
        requiresStars: STAR_LEVELS, // 這幾關的最佳紀錄都要三顆星
        hidden: true,                // 還沒解鎖時選單上完全不顯示
        lockedHint: '前五關都拿到三顆星，而且打敗最終魔王，隱藏牛關才會出現。',
        firstClear: 50,
        firstClearLabel: '第一次通過隱藏牛關',
        dailyClear: 0,               // 沒有每日點數
        healOnPhase: false,
        rules: { wordKnock: 0.35, spaceKnock: 0.13, missPush: 0.1 },
        waves: COW_PHASES.map(phase => ({ ...phase, boss: true })),
        bossLabel: '🐄 隱藏牛關',
        entrySfx: 'moo',
        resultIcon: '🐄',
        winTitle: '哞！你通過了隱藏牛關！',
        challengeText: '🐄 挑戰隱藏牛關',
        words: [],
    };

    // ---------- 弱點加強 ----------
    // 不在選單的關卡清單裡（不算通關進度、沒有點數與星星）。題目在進入時依累積的弱點鍵產生；
    // practice：沒有攻擊倒數、不扣愛心、不會失敗
    LEVELS.drill = {
        name: '弱點加強',
        practice: true,
        intro: '',
        tips: [
            '題目集中在你最常打錯的鍵：有鍵位組合，也有含這些鍵的單字。',
            '這裡沒有攻擊倒數，也不會扣愛心，慢慢打、用正確的手指按。',
            '純練習，不計點數與星星。打對的次數多了，這些鍵就會從弱點名單消失。',
        ],
        rules: { missPush: 0 },
        keys: [],
        words: [],
    };

    // ---------- A 到 Z 計時挑戰 ----------
    // 也不在選單的關卡清單裡。沒有怪獸：照順序打完 26 個字母，比誰快。sprint：走自己的畫面與結算
    LEVELS.atoz = {
        name: 'A 到 Z 計時挑戰',
        sprint: true,
        intro: '從 A 打到 Z，看你要花幾秒！',
        tips: [
            '按下第一個鍵就開始計時，打完 Z 停止。',
            '打錯不會前進，時間照跑，所以打對比亂按快。',
            '只記最佳秒數，不計點數。打錯的鍵一樣會記進弱點名單。',
        ],
        words: [],
    };
    const formatSeconds = ms => (Math.max(0, Number(ms) || 0) / 1000).toFixed(2);
    // 存檔裡的最佳成績（毫秒）；沒有紀錄或存檔壞掉回傳 0
    function sprintBest(raw) {
        try { const v = JSON.parse(raw || '{}'); const ms = Number(v && v.ms); return ms > 0 && Number.isFinite(ms) ? ms : 0; } catch (e) { return 0; }
    }

    // 還沒解鎖時回傳 { done, total, missing, text, hidden }；可以玩就回傳 null。
    // ledger 是點數帳本（過關紀錄在 once）；best 是最佳紀錄（星數），沒給就自己讀
    function lockInfo(levelId, ledger, best) {
        const def = LEVELS[levelId];
        if (!def || !def.requires) return null;
        const once = ledger && typeof ledger.once === 'object' && ledger.once ? ledger.once : {};
        const records = best && typeof best === 'object' ? best : (bridge ? readBest() : {});
        const starsOf = id => (records[id] && Number(records[id].stars)) || 0;
        const needStars = def.requiresStars || [];
        const missing = def.requires.filter(id => !once[id] || (needStars.includes(id) && starsOf(id) < 3));
        if (missing.length === 0) return null;
        const total = def.requires.length;
        const done = total - missing.length;
        return { done, total, missing, hidden: Boolean(def.hidden), text: total > 1 ? `已通過 ${done}/${total} 關` : '先打敗最終魔王', hint: def.lockedHint };
    }

    // 隱藏牛關的長單字：從各關題目挑七個字母以上、沒有空白的字；太少就退回一般單字
    function longWordPool() {
        const all = [...new Set([...LEVELS.top.words, ...LEVELS.bottom.words, ...LEVELS.words.words, ...LEVELS.vocab.words])];
        const long = all.filter(w => w.length >= 7 && !w.includes(' '));
        return long.length >= 10 ? long : poolWords('words');
    }

    // 這一階段的題目。一般關卡整場都用同一份；魔王關每個階段不一樣
    const poolCache = {};
    function poolWords(key) {
        if (!key) return LEVELS[level.id].words;
        if (!poolCache[key]) {
            poolCache[key] = key === 'keys' ? [...LEVELS.home.words, ...LEVELS.top.words, ...LEVELS.bottom.words]
                : key === 'words' ? [...new Set([...LEVELS.words.words, ...LEVELS.vocab.words])]
                    : key === 'longWords' ? longWordPool()
                        : key === 'cowSentences' ? COW_SENTENCES
                            : FINAL_SENTENCES;
        }
        return poolCache[key];
    }

    // ---------- 指法 ----------
    const FINGERS = {
        lp: { hand: '左手', name: '小指' }, lr: { hand: '左手', name: '無名指' }, lm: { hand: '左手', name: '中指' }, li: { hand: '左手', name: '食指' },
        ri: { hand: '右手', name: '食指' }, rm: { hand: '右手', name: '中指' }, rr: { hand: '右手', name: '無名指' }, rp: { hand: '右手', name: '小指' },
        th: { hand: '左右手', name: '大拇指' },
    };
    const KEY_ROWS = [
        [['q', 'lp'], ['w', 'lr'], ['e', 'lm'], ['r', 'li'], ['t', 'li'], ['y', 'ri'], ['u', 'ri'], ['i', 'rm'], ['o', 'rr'], ['p', 'rp']],
        [['a', 'lp'], ['s', 'lr'], ['d', 'lm'], ['f', 'li'], ['g', 'li'], ['h', 'ri'], ['j', 'ri'], ['k', 'rm'], ['l', 'rr'], [';', 'rp'], ["'", 'rp']],
        [['z', 'lp'], ['x', 'lr'], ['c', 'lm'], ['v', 'li'], ['b', 'li'], ['n', 'ri'], ['m', 'ri'], [',', 'rm'], ['.', 'rr'], ['/', 'rp']],
    ];
    const FINGER_OF = { ' ': 'th' };
    KEY_ROWS.forEach(row => row.forEach(([key, finger]) => { FINGER_OF[key] = finger; }));
    // 用實體按鍵位置（event.code）判斷，開著中文輸入法也能正常玩
    const CODE_TO_CHAR = { Space: ' ', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/' };
    'abcdefghijklmnopqrstuvwxyz'.split('').forEach(c => { CODE_TO_CHAR[`Key${c.toUpperCase()}`] = c; });
    const HOME_KEYS = new Set(['a', 's', 'd', 'f', 'j', 'k', 'l', ';']);
    const TYPABLE = /^[a-z;',./ ]+$/;

    // 手指要從基本鍵往哪裡伸：{ home: 這根手指的基本鍵, dx: -1 左／+1 右, dy: -1 上排／+1 下排, text }。基本鍵和空白鍵沒有
    const REACH_OF = {};
    KEY_ROWS.forEach((row, r) => row.forEach(([key, finger], col) => {
        const home = KEY_ROWS[1].find(([k, f]) => f === finger && HOME_KEYS.has(k))[0];
        if (key === home) return;
        const dx = Math.sign(col - KEY_ROWS[1].findIndex(([k]) => k === home));
        const dy = r - 1;
        const side = dx > 0 ? '右' : dx < 0 ? '左' : '';
        REACH_OF[key] = { home, dx, dy, text: dy < 0 ? `往${side}上伸` : dy > 0 ? `往${side}下彎` : `往${side}伸` };
    }));

    // ---------- 弱點鍵 ----------
    const keyLabel = ch => (ch === ' ' ? '空白鍵' : ch.toUpperCase());
    const keyNum = (entry, field) => Math.max(0, Number(entry && entry[field]) || 0);
    function parseKeyStats(raw) {
        try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; }
    }
    function readKeyStats() { return parseKeyStats(bridge.readStorage(KEYS_KEY)); }
    // 最需要加強的幾個鍵（最弱的排前面）。不碰存檔，首頁也用這個
    function weakKeys(stats) {
        const source = stats && typeof stats === 'object' ? stats : {};
        return Object.keys(source).filter(ch => FINGER_OF[ch]).map(ch => {
            const hits = keyNum(source[ch], 'h');
            const misses = keyNum(source[ch], 'm');
            return { ch, misses, rate: misses / (hits + misses || 1), score: misses / (hits + misses + 2) };
        }).filter(k => k.misses >= WEAK_MIN_MISS && k.rate >= WEAK_MIN_RATE)
            .sort((a, b) => b.score - a.score).slice(0, WEAK_MAX).map(k => k.ch);
    }
    // 把這一場的紀錄併進存檔，回傳併入之前的舊數值（結算比較用）。只動這一場出現過的鍵，沒練到的弱點不會自己消失
    function commitKeyStats() {
        const stats = readKeyStats();
        const before = {};
        const round = n => Math.round(n * 100) / 100;
        Object.entries(game.keys).forEach(([ch, now]) => {
            const old = { h: keyNum(stats[ch], 'h'), m: keyNum(stats[ch], 'm') };
            before[ch] = old;
            stats[ch] = { h: round(old.h * KEY_DECAY + now.h), m: round(old.m * KEY_DECAY + now.m) };
        });
        if (Object.keys(before).length) bridge.writeStorage(KEYS_KEY, JSON.stringify(stats));
        return before;
    }
    function countKey(ch, field) {
        const entry = game.keys[ch] || (game.keys[ch] = { h: 0, m: 0 });
        entry[field]++;
    }

    // 每根手指的基本鍵；弱點鍵本身就是基本鍵時，配另一隻手對稱的那個鍵
    const HOME_OF_FINGER = {};
    KEY_ROWS[1].forEach(([key, finger]) => { if (HOME_KEYS.has(key)) HOME_OF_FINGER[finger] = key; });
    const MIRROR_KEY = { a: ';', s: 'l', d: 'k', f: 'j', j: 'f', k: 'd', l: 's', ';': 'a' };
    // 弱點加強的題目：鍵位組合（像第 1 關的 fjfj）加上弱點鍵比例最高的單字
    function buildDrillPool(keys) {
        const drills = [];
        keys.forEach(k => {
            if (k === ' ') return;
            const p = HOME_KEYS.has(k) ? MIRROR_KEY[k] : HOME_OF_FINGER[FINGER_OF[k]];
            drills.push(p + k + p + k, k + p + k + p, k + k + p + k);
        });
        const wanted = new Set(keys);
        const all = [...new Set([...LEVELS.home.words, ...LEVELS.top.words, ...LEVELS.bottom.words, ...LEVELS.words.words, ...LEVELS.vocab.words, ...(wanted.has(' ') ? FINAL_SENTENCES : [])])];
        const scored = all.map(word => {
            const count = word.split('').filter(c => wanted.has(c)).length;
            return { word, count, ratio: count / word.length };
        }).filter(x => x.count > 0).sort((a, b) => b.ratio - a.ratio || b.count - a.count);
        const pool = [...new Set([...drills, ...scored.slice(0, DRILL_WORDS).map(x => x.word)])];
        // 題目太少時補幾個常用單字，免得一直重複
        return pool.length >= 6 ? pool : [...new Set([...pool, ...LEVELS.words.words.slice(0, 8)])];
    }

    // ---------- 狀態 ----------
    let bridge = null;
    let root = null;
    let level = null;      // { id, name }
    let game = null;       // 一場遊戲的狀態；結算或離開後為 null
    let els = null;        // 這一場畫面上會更新的元素
    let frameId = 0;
    let audioCtx = null;
    let soundOn = true;
    let startToken = 0;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

    function h(tag, cls, text, attrs) {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined && text !== null) node.textContent = text;
        if (attrs) for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        return node;
    }
    function shuffle(list) {
        const a = list.slice();
        for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
        return a;
    }
    function multiplierOf(combo) { return COMBO_TIERS.find(t => combo >= t.at).mult; }

    // ---------- 音效（程式合成，不需要音檔） ----------
    function tone(freq, duration, { type = 'square', volume = 0.06, slideTo = 0, delay = 0 } = {}) {
        if (!soundOn) return;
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
        } catch (e) { /* 沒有音效不影響遊戲 */ }
    }
    const sfx = {
        hit: combo => tone(420 + Math.min(combo, 40) * 14, 0.07, { type: 'square', volume: 0.05 }),
        miss: () => tone(140, 0.16, { type: 'sawtooth', volume: 0.07, slideTo: 90 }),
        word: () => { tone(660, 0.09, { type: 'triangle', volume: 0.09 }); tone(990, 0.14, { type: 'triangle', volume: 0.09, delay: 0.08 }); },
        tier: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.1, { type: 'square', volume: 0.06, delay: i * 0.06 })); },
        kill: () => { tone(300, 0.35, { type: 'sawtooth', volume: 0.1, slideTo: 50 }); tone(880, 0.25, { type: 'triangle', volume: 0.08, delay: 0.12 }); },
        hurt: () => tone(200, 0.4, { type: 'sawtooth', volume: 0.12, slideTo: 60 }),
        win: () => { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, 0.18, { type: 'triangle', volume: 0.09, delay: i * 0.11 })); },
        lose: () => { [392, 330, 262].forEach((f, i) => tone(f, 0.25, { type: 'triangle', volume: 0.09, delay: i * 0.18 })); },
        boss: () => { [196, 185, 196, 147].forEach((f, i) => tone(f, 0.22, { type: 'sawtooth', volume: 0.1, delay: 0.15 + i * 0.16 })); tone(98, 0.8, { type: 'square', volume: 0.07, slideTo: 60, delay: 0.15 }); },
        finalBoss: () => { tone(65, 1.6, { type: 'sawtooth', volume: 0.11, slideTo: 45 }); [147, 139, 147, 110, 98].forEach((f, i) => tone(f, 0.3, { type: 'square', volume: 0.09, delay: 0.3 + i * 0.26 })); tone(220, 0.5, { type: 'sawtooth', volume: 0.1, slideTo: 55, delay: 1.6 }); },
        phase: () => { tone(160, 0.7, { type: 'sawtooth', volume: 0.12, slideTo: 55, delay: 0.3 }); tone(80, 0.7, { type: 'square', volume: 0.07, slideTo: 40, delay: 0.3 }); },
        moo: () => { tone(150, 0.9, { type: 'sawtooth', volume: 0.12, slideTo: 95 }); tone(300, 0.9, { type: 'triangle', volume: 0.07, slideTo: 190 }); tone(120, 0.7, { type: 'sawtooth', volume: 0.12, slideTo: 80, delay: 1.0 }); },
        unlock: () => { [659, 784, 988, 1319, 1568].forEach((f, i) => tone(f, 0.16, { type: 'triangle', volume: 0.09, delay: i * 0.09 })); },
    };

    // ---------- 題目 ----------
    async function loadVocabWords() {
        const results = await Promise.allSettled(bridge.getVocabPaths().map(path => bridge.fetchJson(path)));
        const words = new Set();
        results.forEach(r => {
            if (r.status !== 'fulfilled') return;
            const list = Array.isArray(r.value) ? r.value : (r.value && Array.isArray(r.value.words) ? r.value.words : []);
            list.forEach(entry => {
                const word = String((entry && entry.english) || '').toLowerCase().replace(/\s+/g, ' ').trim();
                if (word.length >= 2 && word.length <= 18 && TYPABLE.test(word)) words.add(word);
            });
        });
        return [...words];
    }

    // ---------- 進入 ----------
    async function start(bridgeApi, listInfo) {
        bridge = bridgeApi;
        root = document.getElementById('typing-container');
        const token = ++startToken;
        const id = String(listInfo.path).replace(/^typing:/, '');
        level = { id: LEVELS[id] ? id : 'home', name: listInfo.name };
        soundOn = bridge.readStorage(SOUND_KEY) !== 'off';
        endLoop();
        game = null;
        document.removeEventListener('keydown', onKeyDown); // 「挑戰下一關」會再呼叫一次 start，避免重複掛上
        document.addEventListener('keydown', onKeyDown);
        const def = LEVELS[level.id];
        // 選單上鎖的關卡選不到；這裡再擋一次（記住的上次選擇、其他分頁改了存檔）
        const lock = lockInfo(level.id, bridge.getLedger());
        if (lock) { renderLocked(lock); return; }
        // 魔王關的第二階段也會用到課本單字
        if ((level.id === 'vocab' || def.waves) && LEVELS.vocab.words.length === 0) {
            root.innerHTML = '';
            root.appendChild(h('p', 'typing-loading', '單字載入中…'));
            const words = await loadVocabWords();
            if (token !== startToken) return;
            // 載不到課本單字時用常用單字頂替，還是可以練
            LEVELS.vocab.words = words.length >= 10 ? words : LEVELS.words.words;
            delete poolCache.words;
            delete poolCache.longWords;
        }
        if (level.id === 'drill') {
            const keys = weakKeys(readKeyStats());
            if (!keys.length) { renderNoWeakKeys(); return; }
            def.keys = keys;
            def.words = buildDrillPool(keys);
            def.intro = `這次加強：${keys.map(keyLabel).join('、')}。先求打對，速度自然會變快。`;
        }
        renderIntro();
    }
    function startDrill() { start(bridge, { path: DRILL_PATH, name: LEVELS.drill.name }); }

    // 弱點加強：目前沒有需要加強的鍵
    function renderNoWeakKeys() {
        endLoop();
        game = { phase: 'locked' };
        els = null;
        root.innerHTML = '';
        root.guide = null;
        const box = h('div', 'typing-intro typing-locked');
        box.appendChild(h('div', 'typing-result-icon', '🎉', { 'aria-hidden': 'true' }));
        box.appendChild(h('h1', 'typing-title', '目前沒有需要加強的鍵'));
        box.appendChild(h('p', 'typing-intro-lead', '打關卡時打錯的鍵會記下來，之後就能在這裡針對它們練習。'));
        const actions = h('div', 'typing-actions');
        const back = h('button', 'start-button', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        actions.appendChild(back);
        box.appendChild(actions);
        root.appendChild(box);
        back.focus({ preventScroll: true });
    }

    // 還沒解鎖：列出還差哪幾關
    function renderLocked(lock) {
        endLoop();
        game = { phase: 'locked' };
        els = null;
        root.innerHTML = '';
        root.guide = null;
        const def = LEVELS[level.id];
        const box = h('div', 'typing-intro typing-locked');
        box.appendChild(h('div', 'typing-result-icon', '🔒', { 'aria-hidden': 'true' }));
        box.appendChild(h('h1', 'typing-title', `${level.name}還沒解鎖`));
        box.appendChild(h('p', 'typing-intro-lead', lock.hint));
        const names = {};
        bridge.getLevels().forEach(l => { names[l.path.replace(/^typing:/, '')] = l.name; });
        const list = h('ul', 'typing-tips typing-lock-list');
        def.requires.forEach(id => list.appendChild(h('li', lock.missing.includes(id) ? 'is-todo' : 'is-done', `${lock.missing.includes(id) ? '⬜' : '✅'} ${names[id] || LEVELS[id].name}${(def.requiresStars || []).includes(id) ? '（三顆星）' : ''}`)));
        box.appendChild(list);
        const actions = h('div', 'typing-actions');
        const back = h('button', 'start-button', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        actions.appendChild(back);
        box.appendChild(actions);
        root.appendChild(box);
        back.focus({ preventScroll: true });
    }

    function stop() {
        startToken++;
        endLoop();
        document.removeEventListener('keydown', onKeyDown);
        game = null;
        els = null;
        if (root) root.innerHTML = '';
    }

    // 只有開打之後才算「練習中」（離站前要確認）
    function isBusy() { return Boolean(game && game.phase === 'play'); }

    function endLoop() { if (frameId) { cancelAnimationFrame(frameId); frameId = 0; } }

    // ---------- 開始前：姿勢與指法提醒 ----------
    function renderIntro() {
        endLoop();
        game = { phase: 'intro' };
        els = null;
        root.innerHTML = '';
        const box = h('div', 'typing-intro');
        box.appendChild(h('h1', 'typing-title', `英打練習｜${level.name}`));
        box.appendChild(h('p', 'typing-intro-lead', LEVELS[level.id].intro));
        const tips = h('ul', 'typing-tips');
        (LEVELS[level.id].tips || ['每按一個正確的鍵，就打怪獸一下；連續打對會累積連擊，傷害加倍。',
            '怪獸頭上的「攻擊倒數」滿了會扣一顆愛心，打完一個字可以把它打退。',
            '打錯不會前進，連擊會歸零。看畫面下方亮起來的鍵和手指，用正確的手指按。',
            '打倒三隻怪獸就過關，三顆愛心用完就失敗。']).forEach(t => tips.appendChild(h('li', '', t)));
        box.appendChild(tips);
        const sprintMs = LEVELS[level.id].sprint ? sprintBest(bridge.readStorage(SPRINT_KEY)) : 0;
        if (sprintMs) box.appendChild(h('p', 'typing-best', `🏅 最佳紀錄：${formatSeconds(sprintMs)} 秒`));
        const best = LEVELS[level.id].sprint ? null : readBest()[level.id];
        if (best) box.appendChild(h('p', 'typing-best', `🏅 最佳紀錄：每分鐘 ${best.wpm} 字・準確率 ${best.acc}%・${'★'.repeat(best.stars)}${'☆'.repeat(3 - best.stars)}`));
        box.appendChild(buildGuide());
        const actions = h('div', 'typing-actions');
        const go = h('button', 'start-button typing-go', '按空白鍵開始', { type: 'button' });
        go.addEventListener('click', beginGame);
        actions.appendChild(go);
        const back = h('button', 'start-button secondary', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        actions.appendChild(back);
        box.appendChild(actions);
        root.appendChild(box);
        setGuideTarget(' ');
        go.focus({ preventScroll: true });
    }

    // ---------- 指法圖：鍵盤＋雙手 ----------
    function buildGuide() {
        const guide = h('div', 'typing-guide');
        // 由上到下：雙手 → 鍵盤 → 指法文字
        const caption = h('p', 'typing-finger-caption', '', { 'aria-live': 'off' });
        const keyboard = h('div', 'typing-keyboard', null, { 'aria-hidden': 'true' });
        const keyEls = {};
        KEY_ROWS.forEach((row, r) => {
            const rowEl = h('div', `typing-key-row row-${r}`);
            row.forEach(([key, finger]) => {
                const el = h('span', `typing-key f-${finger}${HOME_KEYS.has(key) ? ' is-home' : ''}${key === 'f' || key === 'j' ? ' has-bump' : ''}`, key.toUpperCase());
                keyEls[key] = el;
                rowEl.appendChild(el);
            });
            keyboard.appendChild(rowEl);
        });
        const spaceRow = h('div', 'typing-key-row row-3');
        keyEls[' '] = h('span', 'typing-key typing-key-space f-th', '空白鍵');
        spaceRow.appendChild(keyEls[' ']);
        keyboard.appendChild(spaceRow);
        guide.appendChild(keyboard);

        // 雙手：每根手指一個圓角長條，該用哪一根就亮哪一根
        const NS = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(NS, 'svg');
        svg.setAttribute('viewBox', '0 0 520 128');
        svg.setAttribute('class', 'typing-hands');
        svg.setAttribute('aria-hidden', 'true');
        const fingerEls = {};
        const shape = (tag, attrs, cls) => {
            const node = document.createElementNS(NS, tag);
            Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, v));
            if (cls) node.setAttribute('class', cls);
            svg.appendChild(node);
            return node;
        };
        // [手指代號, x, 長度]；右手是左手的鏡像
        const left = [['lp', 34, 50], ['lr', 68, 68], ['lm', 102, 78], ['li', 136, 68]];
        const drawHand = (list, palmX, thumbX, thumbAngle, label, labelX) => {
            shape('rect', { x: palmX, y: 80, width: 150, height: 44, rx: 20 }, 'typing-palm');
            list.forEach(([id, x, len]) => { fingerEls[id] = [shape('rect', { x, y: 96 - len, width: 26, height: len, rx: 13 }, `typing-finger f-${id}`)]; });
            const thumb = shape('rect', { x: thumbX, y: 56, width: 26, height: 52, rx: 13, transform: `rotate(${thumbAngle} ${thumbX + 13} 102)` }, 'typing-finger f-th');
            (fingerEls.th = fingerEls.th || []).push(thumb);
            const text = shape('text', { x: labelX, y: 112, 'text-anchor': 'middle' }, 'typing-hand-label');
            text.textContent = label;
        };
        drawHand(left, 30, 160, 50, '左手', 98);
        drawHand(left.map(([id, x, len]) => [`r${id[1]}`, 520 - x - 26, len]), 340, 334, -50, '右手', 422);
        guide.insertBefore(svg, keyboard);
        guide.appendChild(caption);

        guide.keyEls = keyEls;
        guide.fingerEls = fingerEls;
        guide.caption = caption;
        root.guide = guide;
        return guide;
    }

    // 標出下一個要按的鍵和該用的手指
    function setGuideTarget(char) {
        const guide = root.guide;
        if (!guide) return;
        Object.values(guide.keyEls).forEach(el => el.classList.remove('is-next'));
        Object.values(guide.fingerEls).forEach(list => list.forEach(el => el.classList.remove('is-active')));
        Object.values(guide.keyEls).forEach(el => el.classList.remove('is-from'));
        Object.values(guide.fingerEls).forEach(list => list.forEach(el => { el.classList.remove('is-reach'); el.style.transform = ''; }));
        const finger = FINGER_OF[char];
        if (!finger) { guide.caption.textContent = ''; return; }
        guide.keyEls[char].classList.add('is-next');
        guide.fingerEls[finger].forEach(el => el.classList.add('is-active'));
        const info = FINGERS[finger];
        const reach = REACH_OF[char]; // 基本鍵和空白鍵沒有
        guide.caption.textContent = '';
        guide.caption.appendChild(document.createTextNode('用 '));
        guide.caption.appendChild(h('strong', `typing-finger-name f-${finger}`, `${info.hand}${info.name}`));
        if (reach) guide.caption.appendChild(h('span', 'typing-reach', ` ${reach.text}`));
        guide.caption.appendChild(document.createTextNode(` 按 ${char === ' ' ? '空白鍵' : char.toUpperCase()}`));
        if (!reach) return;
        // 手指跟著動：上排伸長、下排縮短、往旁邊就傾斜
        guide.fingerEls[finger].forEach(el => {
            el.classList.add('is-reach');
            el.style.transform = `rotate(${reach.dx * 16}deg) scaleY(${reach.dy < 0 ? 1.2 : reach.dy > 0 ? 0.74 : 1})`;
        });
        // 鍵盤上：這根手指的基本鍵（出發點）淡淡亮起
        guide.keyEls[reach.home].classList.add('is-from');
    }
    function flashKey(char, cls) {
        const el = root.guide && root.guide.keyEls[char];
        if (!el) return;
        el.classList.remove(cls);
        void el.offsetWidth;
        el.classList.add(cls);
        setTimeout(() => el.classList.remove(cls), 220);
    }

    // ---------- 遊戲畫面 ----------
    function soundButton() {
        const btn = h('button', 'typing-icon-btn', '', { type: 'button' });
        const render = () => { btn.textContent = soundOn ? '🔊' : '🔇'; btn.setAttribute('aria-label', soundOn ? '關閉音效' : '開啟音效'); btn.title = soundOn ? '關閉音效' : '開啟音效'; };
        btn.addEventListener('click', () => { soundOn = !soundOn; bridge.writeStorage(SOUND_KEY, soundOn ? 'on' : 'off'); render(); btn.blur(); });
        render();
        return btn;
    }
    function quitButton() {
        const btn = h('button', 'quit-button', '離開', { type: 'button' });
        btn.addEventListener('click', () => { btn.blur(); confirmQuit(); });
        return btn;
    }

    function beginGame() {
        if (LEVELS[level.id].sprint) { beginSprint(); return; }
        endLoop();
        const isFinal = Boolean(LEVELS[level.id].waves);
        const practice = Boolean(LEVELS[level.id].practice);
        game = {
            practice, keys: {}, posMissed: false, // 弱點紀錄：這一場每個鍵第一下的對錯、目前這一格是不是已經打錯過
            phase: 'play', queue: [], pool: null, word: '', pos: 0, monsters: pickMonsters(level.id),
            final: isFinal, wordSeq: 0, wordGold: false, wordMiss: false, // 魔王關：第幾個字、是不是弱點字、這個字有沒有打錯
            rules: { wordKnock: 0.45, spaceKnock: SPACE_KNOCKBACK, missPush: 0.06, ...(LEVELS[level.id].rules || {}) }, // 打退與打錯的幅度，關卡可以自己調
            monsterIndex: -1, hp: 0, maxHp: 0, gauge: 0, fill: 16, graceUntil: 0,
            hearts: MAX_HEARTS, combo: 0, maxCombo: 0, correct: 0, wrong: 0, score: 0, words: 0,
            activeMs: 0, lastFrame: 0, armed: false, // armed：按下第一個鍵之後才開始計時與倒數
        };
        root.innerHTML = '';
        const stage = h('div', `typing-stage${isFinal ? ' is-final' : ''}${practice ? ' is-practice' : ''}`);

        const top = h('div', 'typing-top');
        top.appendChild(h('span', 'typing-level-name', level.name));
        const hearts = h('span', 'typing-hearts', '', { 'aria-label': '剩餘愛心' });
        const wave = h('span', 'typing-wave');
        const score = h('span', 'typing-score');
        top.appendChild(hearts);
        top.appendChild(wave);
        top.appendChild(score);
        top.appendChild(soundButton());
        top.appendChild(quitButton());
        stage.appendChild(top);

        const arena = h('div', 'typing-arena');
        const gaugeWrap = h('div', 'typing-gauge');
        gaugeWrap.appendChild(h('span', 'typing-gauge-label', '⚠️ 攻擊倒數'));
        const gaugeTrack = h('div', 'typing-gauge-track');
        const gaugeFill = h('div', 'typing-gauge-fill');
        gaugeTrack.appendChild(gaugeFill);
        gaugeWrap.appendChild(gaugeTrack);
        arena.appendChild(gaugeWrap);
        const monster = h('div', 'typing-monster', '', { 'aria-hidden': 'true' });
        arena.appendChild(monster);
        const monsterName = h('div', 'typing-monster-name');
        arena.appendChild(monsterName);
        const hpTrack = h('div', 'typing-hp-track');
        const hpFill = h('div', 'typing-hp-fill');
        hpTrack.appendChild(hpFill);
        arena.appendChild(hpTrack);
        const combo = h('div', 'typing-combo');
        arena.appendChild(combo);
        const banner = h('div', 'typing-banner', '', { 'aria-hidden': 'true' });
        arena.appendChild(banner);
        const fx = h('div', 'typing-fx', null, { 'aria-hidden': 'true' });
        arena.appendChild(fx);
        stage.appendChild(arena);

        const wordZone = h('div', 'typing-word-zone');
        const word = h('div', 'typing-word', '', { 'aria-label': '要打的字' });
        const next = h('div', 'typing-next');
        const hint = h('div', 'typing-start-hint', '按下第一個鍵就開始！');
        wordZone.appendChild(word);
        wordZone.appendChild(next);
        wordZone.appendChild(hint);
        stage.appendChild(wordZone);
        stage.appendChild(buildGuide());
        root.appendChild(stage);

        els = { stage, arena, hearts, wave, score, gaugeFill, gaugeWrap, monster, monsterName, hpFill, combo, banner, fx, word, next, hint };
        nextMonster();
        nextWord();
        renderHud();
        game.lastFrame = performance.now();
        frameId = requestAnimationFrame(loop);
    }

    function renderHud() {
        els.hearts.textContent = '❤️'.repeat(game.hearts) + '🖤'.repeat(MAX_HEARTS - game.hearts);
        els.wave.textContent = `第 ${game.monsterIndex + 1} / ${game.monsters.length} ${game.final ? '階段' : '隻'}`;
        els.score.textContent = `⭐ ${game.score}`;
        els.hpFill.style.width = `${Math.max(0, game.hp / game.maxHp) * 100}%`;
        const mult = multiplierOf(game.combo);
        els.combo.textContent = '';
        if (game.combo >= 3) {
            els.combo.appendChild(h('span', 'typing-combo-count', String(game.combo)));
            els.combo.appendChild(h('span', 'typing-combo-label', mult > 1 ? `連擊 ×${mult}` : '連擊'));
        }
        els.combo.dataset.mult = String(mult);
    }
    function renderGauge() {
        els.gaugeFill.style.width = `${Math.min(1, game.gauge) * 100}%`;
        els.gaugeWrap.classList.toggle('is-danger', game.gauge >= 0.7);
    }
    function renderWord() {
        els.word.textContent = '';
        els.word.classList.toggle('is-gold', game.wordGold);
        els.word.classList.toggle('is-long', game.word.length > 14);
        game.word.split('').forEach((ch, i) => {
            const cls = i < game.pos ? 'done' : i === game.pos ? 'current' : 'todo';
            els.word.appendChild(h('span', `typing-char ${cls}${ch === ' ' ? ' is-space' : ''}`, ch === ' ' ? '␣' : ch));
        });
        els.next.textContent = `下一個：${game.queue[0] || ''}`;
        setGuideTarget(game.word[game.pos]);
    }

    function nextWord() {
        if (game.queue.length < 2) game.queue = game.queue.concat(shuffle(game.pool).filter(w => w !== game.word));
        game.word = game.queue.shift();
        game.pos = 0;
        game.wordSeq++;
        game.wordGold = game.final && game.wordSeq % GOLD_EVERY === 0;
        game.wordMiss = false;
        renderWord();
    }
    function nextMonster() {
        game.monsterIndex++;
        const m = game.monsters[game.monsterIndex];
        const transformed = game.final && game.monsterIndex > 0; // 魔王變身（不是換一隻新的）
        game.hp = game.maxHp = m.hp;
        game.fill = m.fill;
        game.gauge = 0;
        game.graceUntil = performance.now() + (transformed ? 1400 : 900); // 新怪獸登場時先不倒數
        // 換階段就換題目；正在打的字照樣打完
        const pool = poolWords(m.pool);
        if (pool !== game.pool) { game.pool = pool; game.queue = shuffle(pool).filter(w => w !== game.word); }
        els.monster.textContent = m.emoji;
        els.monster.className = `typing-monster${m.boss ? ' is-boss' : ''}${game.final ? ' is-final' : ''} ${transformed ? 'is-transform' : 'is-enter'}`;
        els.monsterName.textContent = !m.boss ? m.name : game.final ? `${LEVELS[level.id].bossLabel || '👑 最終魔王'}　${m.name}` : `👑 魔王　${m.name}`;
        if (game.final) els.stage.dataset.phase = String(game.monsterIndex + 1);
        if (m.theme) enterBossScene(m, transformed);
        renderGauge();
    }

    // 魔王登場（每一關的魔王、最終魔王的每個階段）：戰鬥區換成牠的場景，背景飄東西，喊一聲，多給一點準備時間
    // transformed：最終魔王變身。變身的吼聲在 dealDamage 已經播了，這裡只換場景
    function enterBossScene(m, transformed) {
        els.arena.dataset.boss = m.theme;
        game.graceUntil = performance.now() + (game.final && !transformed ? 2200 : 1500);
        if (!transformed) (sfx[LEVELS[level.id].entrySfx] || (game.final ? sfx.finalBoss : sfx.boss))();
        showBanner(`⚠️ ${m.cry}${game.phaseNote || ''}`, 'bad');
        game.phaseNote = '';
        restartClass(els.arena, 'is-boss-flash');
        const old = els.arena.querySelector('.typing-ambient');
        if (old) old.remove();
        if (reducedMotion.matches) return;
        const ambient = h('div', `typing-ambient motion-${m.motion}`, null, { 'aria-hidden': 'true' });
        const glyphs = Array.from(m.particle); // 可以給好幾種，每一顆隨機挑一種
        const count = game.final ? 16 : 12;
        for (let i = 0; i < count; i++) {
            const dot = h('span', 'typing-ambient-dot', glyphs[Math.floor(Math.random() * glyphs.length)]);
            dot.style.left = `${4 + Math.random() * 92}%`;
            dot.style.top = `${8 + Math.random() * 78}%`;
            dot.style.fontSize = `${0.7 + Math.random() * 1.1}rem`;
            dot.style.animationDuration = `${2.4 + Math.random() * 2.6}s`;
            dot.style.animationDelay = `${-Math.random() * 4}s`;
            ambient.appendChild(dot);
        }
        els.arena.insertBefore(ambient, els.arena.firstChild);
    }

    // ---------- 主迴圈：攻擊倒數 ----------
    function loop(now) {
        frameId = requestAnimationFrame(loop);
        if (!game || game.phase !== 'play') return;
        if (game.sprint) { renderSprintTimer(); return; }
        const dt = Math.min(100, now - game.lastFrame);
        game.lastFrame = now;
        // 還沒開打、視窗開著、切到別的分頁時都不倒數
        if (!game.armed || bridge.isAnyModalOpen() || document.hidden) return;
        game.activeMs += dt;
        if (game.practice) return; // 弱點加強沒有攻擊倒數
        if (now < game.graceUntil) return;
        game.gauge += dt / 1000 / game.fill;
        if (game.gauge >= 1) monsterAttack();
        renderGauge();
    }

    function monsterAttack() {
        game.gauge = 0;
        game.hearts--;
        game.combo = 0;
        game.lostHeart = true;
        sfx.hurt();
        restartClass(els.stage, 'is-hurt');
        restartClass(els.monster, 'is-attack');
        showBanner('被打到了！', 'bad');
        renderHud();
        if (game.hearts <= 0) finish(false);
    }

    // ---------- 按鍵 ----------
    function onKeyDown(event) {
        if (!game || bridge.isAnyModalOpen()) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target;
        const onButton = target instanceof HTMLElement && target.tagName === 'BUTTON';
        if (game.phase === 'intro') {
            if (event.code === 'Space' && !onButton) { event.preventDefault(); beginGame(); }
            return;
        }
        if (game.phase !== 'play') return;
        if (event.key === 'Escape') { event.preventDefault(); confirmQuit(); return; }
        const char = CODE_TO_CHAR[event.code] || (event.key.length === 1 ? event.key.toLowerCase() : '');
        if (!char || !FINGER_OF[char]) return;
        event.preventDefault(); // 空白鍵不捲頁、引號不觸發瀏覽器的快速搜尋
        if (event.repeat) return;
        if (!game.armed) { game.armed = true; game.lastFrame = game.startAt = performance.now(); els.hint.hidden = true; }
        if (game.sprint) { sprintKey(char); return; }
        if (char === game.word[game.pos]) hitKey(char);
        else missKey(char);
    }

    function hitKey(char) {
        const beforeMult = multiplierOf(game.combo);
        game.combo++;
        game.maxCombo = Math.max(game.maxCombo, game.combo);
        game.correct++;
        if (!game.posMissed) countKey(char, 'h'); // 同一格只算第一下
        game.posMissed = false;
        const mult = multiplierOf(game.combo);
        game.pos++;
        game.gauge = Math.max(0, game.gauge - 0.02);
        flashKey(char, 'is-hit');
        sfx.hit(game.combo);
        if (mult > beforeMult) { sfx.tier(); showBanner(`連擊 ×${mult}！`, 'good'); }
        const wordDone = game.pos >= game.word.length;
        let damage = mult;
        if (game.final && char === ' ' && !wordDone) game.gauge = Math.max(0, game.gauge - game.rules.spaceKnock);
        if (wordDone) {
            // 打完一個字：追加一擊，並把怪獸的攻擊倒數打退
            let bonus = Math.ceil(game.word.length / 2) * mult;
            // 弱點字整個字都沒打錯：追加的這一擊加倍
            if (game.wordGold && !game.wordMiss) { bonus *= 2; showBanner('弱點命中！', 'good'); }
            damage += bonus;
            game.words++;
            game.gauge = Math.max(0, game.gauge - game.rules.wordKnock);
            sfx.word();
        }
        dealDamage(damage, wordDone);
        if (!game || game.phase !== 'play') return;
        if (wordDone) nextWord(); else renderWord();
        renderHud();
        renderGauge();
        restartClass(els.combo, 'is-bump');
    }

    function missKey(char) {
        game.wrong++;
        // 記在「應該按的鍵」上；同一格連續按錯只算一次
        if (!game.posMissed) { countKey(game.word[game.pos], 'm'); game.posMissed = true; }
        game.wordMiss = true;
        game.combo = 0;
        game.gauge = Math.min(0.999, game.gauge + game.rules.missPush);
        sfx.miss();
        flashKey(char, 'is-miss');
        restartClass(els.word, 'is-miss');
        renderHud();
        renderGauge();
    }

    function dealDamage(damage, heavy) {
        game.hp -= damage;
        game.score += damage * 10;
        restartClass(els.monster, heavy ? 'is-hit-heavy' : 'is-hit');
        popNumber(damage, heavy);
        sparks(heavy ? 10 : 4);
        if (heavy) restartClass(els.arena, 'is-shake');
        if (game.hp > 0) return;
        // 打倒了
        sfx.kill();
        sparks(22, true);
        restartClass(els.arena, 'is-shake-big');
        if (game.monsterIndex + 1 >= game.monsters.length) { renderHud(); finish(true); return; }
        if (game.final) {
            // 魔王關：不是換下一隻，而是變身進入下一個階段
            const healed = LEVELS[level.id].healOnPhase && game.hearts < MAX_HEARTS;
            if (healed) game.hearts++;
            sfx.phase();
            game.phaseNote = healed ? ' ❤️ +1' : ''; // 接在下一個階段的登場喊話後面
        } else {
            showBanner('擊倒！', 'good');
        }
        nextMonster();
    }

    // ---------- A 到 Z 計時挑戰 ----------
    function beginSprint() {
        endLoop();
        game = { phase: 'play', sprint: true, word: SPRINT_LETTERS, pos: 0, keys: {}, posMissed: false, correct: 0, wrong: 0, armed: false, startAt: 0, lastFrame: 0 };
        root.innerHTML = '';
        const stage = h('div', 'typing-stage is-sprint');
        const top = h('div', 'typing-top');
        top.appendChild(h('span', 'typing-level-name', level.name));
        top.appendChild(soundButton());
        top.appendChild(quitButton());
        stage.appendChild(top);
        const zone = h('div', 'typing-word-zone typing-sprint-zone');
        const timer = h('div', 'typing-sprint-timer', '0.0 秒', { 'aria-hidden': 'true' });
        const word = h('div', 'typing-word typing-sprint-letters', '', { 'aria-label': '照順序從 A 打到 Z' });
        const hint = h('div', 'typing-start-hint', '按下第一個鍵就開始計時！');
        zone.appendChild(timer);
        zone.appendChild(word);
        zone.appendChild(hint);
        stage.appendChild(zone);
        stage.appendChild(buildGuide());
        root.appendChild(stage);
        els = { stage, timer, word, hint };
        renderSprintLetters();
        frameId = requestAnimationFrame(loop);
    }
    function renderSprintLetters() {
        els.word.textContent = '';
        game.word.split('').forEach((ch, i) => {
            els.word.appendChild(h('span', `typing-char ${i < game.pos ? 'done' : i === game.pos ? 'current' : 'todo'}`, ch.toUpperCase()));
        });
        setGuideTarget(game.word[game.pos]);
    }
    function renderSprintTimer() {
        if (!game.armed || bridge.isAnyModalOpen()) return;
        els.timer.textContent = `${((performance.now() - game.startAt) / 1000).toFixed(1)} 秒`;
    }
    function sprintKey(char) {
        if (char !== game.word[game.pos]) {
            game.wrong++;
            if (!game.posMissed) { countKey(game.word[game.pos], 'm'); game.posMissed = true; }
            sfx.miss();
            flashKey(char, 'is-miss');
            restartClass(els.word, 'is-miss');
            return;
        }
        game.correct++;
        if (!game.posMissed) countKey(char, 'h');
        game.posMissed = false;
        game.pos++;
        flashKey(char, 'is-hit');
        sfx.hit(game.pos);
        if (game.pos < game.word.length) { renderSprintLetters(); return; }
        finishSprint(performance.now() - game.startAt);
    }
    function finishSprint(ms) {
        endLoop();
        game.phase = 'result';
        commitKeyStats();
        const oldBest = sprintBest(bridge.readStorage(SPRINT_KEY));
        const isBest = !oldBest || ms < oldBest;
        if (isBest) bridge.writeStorage(SPRINT_KEY, JSON.stringify({ ms: Math.round(ms), date: bridge.getLocalDateString() }));
        sfx.win();
        const total = game.correct + game.wrong;

        root.innerHTML = '';
        root.guide = null;
        const box = h('div', 'typing-result');
        box.appendChild(h('div', 'typing-result-icon', isBest && oldBest ? '🎉' : '⏱️', { 'aria-hidden': 'true' }));
        box.appendChild(h('h1', 'typing-title', `${formatSeconds(ms)} 秒！A 到 Z 完成`));
        const grid = h('div', 'typing-stat-grid');
        [['這次', `${formatSeconds(ms)} 秒`], ['最佳紀錄', `${formatSeconds(isBest ? ms : oldBest)} 秒`], ['準確率', `${Math.round(game.correct / total * 100)}%`], ['打錯', `${game.wrong} 次`]].forEach(([label, value]) => {
            const cell = h('div', 'typing-stat');
            cell.appendChild(h('div', 'typing-stat-value', value));
            cell.appendChild(h('div', 'typing-stat-label', label));
            grid.appendChild(cell);
        });
        box.appendChild(grid);
        if (isBest) box.appendChild(h('p', 'typing-best', oldBest ? `🎉 刷新最佳紀錄！快了 ${formatSeconds(oldBest - ms)} 秒` : '🏅 第一筆紀錄！下次試試看能不能更快。'));
        else box.appendChild(h('p', 'typing-tip-line', `💡 離最佳紀錄還差 ${formatSeconds(ms - oldBest)} 秒。`));
        const missed = Object.entries(game.keys).filter(([, s]) => s.m > 0).slice(0, WEAK_MAX);
        if (missed.length) {
            const line = h('p', 'typing-weak-line');
            line.appendChild(h('span', 'typing-weak-label', '這次打錯：'));
            missed.forEach(([ch]) => line.appendChild(h('span', 'typing-key-chip', keyLabel(ch))));
            box.appendChild(line);
        }
        const actions = h('div', 'typing-actions');
        const again = h('button', 'start-button', '再挑戰一次', { type: 'button' });
        again.addEventListener('click', beginSprint);
        actions.appendChild(again);
        if (weakKeys(readKeyStats()).length) {
            const drill = h('button', 'start-button secondary', '🎯 加強練習弱點鍵', { type: 'button' });
            drill.addEventListener('click', startDrill);
            actions.appendChild(drill);
        }
        const back = h('button', 'start-button secondary', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        actions.appendChild(back);
        box.appendChild(actions);
        root.appendChild(box);
        again.focus({ preventScroll: true });
    }

    // ---------- 特效 ----------
    const FX_CLASSES = ['is-hit', 'is-hit-heavy', 'is-attack', 'is-enter', 'is-transform', 'is-shake', 'is-shake-big', 'is-boss-flash', 'is-hurt', 'is-bump', 'is-miss'];
    function restartClass(el, cls) {
        el.classList.remove(...FX_CLASSES); // 同一個元素一次只播一種特效，後來的蓋掉前面的
        void el.offsetWidth; // 強制重排，讓同一個動畫可以連續重播
        el.classList.add(cls);
    }
    function showBanner(text, tone) {
        els.banner.textContent = text;
        els.banner.className = `typing-banner tone-${tone}`;
        restartClass(els.banner, 'is-show');
    }
    function popNumber(damage, heavy) {
        const el = h('span', `typing-damage${heavy ? ' is-heavy' : ''}`, `-${damage}`);
        el.style.left = `${50 + (Math.random() - 0.5) * 26}%`;
        el.style.top = `${38 + (Math.random() - 0.5) * 16}%`;
        els.fx.appendChild(el);
        setTimeout(() => el.remove(), 700);
    }
    function sparks(count, big) {
        if (reducedMotion.matches) return;
        for (let i = 0; i < count; i++) {
            const el = h('span', 'typing-spark', ['✦', '★', '✸', '•'][i % 4]);
            el.style.left = '50%';
            el.style.top = '45%';
            els.fx.appendChild(el);
            const angle = Math.random() * Math.PI * 2;
            const dist = (big ? 90 : 46) + Math.random() * (big ? 110 : 54);
            const anim = el.animate([
                { transform: 'translate(-50%, -50%) scale(1)', opacity: 1 },
                { transform: `translate(calc(-50% + ${Math.cos(angle) * dist}px), calc(-50% + ${Math.sin(angle) * dist}px)) scale(0.2)`, opacity: 0 },
            ], { duration: big ? 650 : 380, easing: 'cubic-bezier(0.1, 0.7, 0.3, 1)' });
            const done = () => el.remove();
            anim.finished.then(done, done);
        }
    }

    // ---------- 離開 ----------
    async function confirmQuit() {
        if (!game || game.phase !== 'play') { bridge.exit(); return; }
        const askedAt = performance.now();
        const ok = await bridge.showDialog({ title: '要離開這一關嗎？', message: game.sprint ? '這次挑戰的成績不會保留。' : game.practice ? '這次練習的進度不會保留。' : '這一關的進度不會保留，也拿不到這一關的點數。', confirmText: '離開', cancelText: '繼續打', focusCancel: true });
        if (ok) bridge.exit();
        else if (game) {
            game.lastFrame = performance.now();
            if (game.sprint && game.armed) game.startAt += performance.now() - askedAt; // 問要不要離開的這段時間不算
        }
    }

    // ---------- 結算 ----------
    function readBest() {
        try { const v = JSON.parse(bridge.readStorage(BEST_KEY) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
    }

    // 回傳這次拿到的點數明細 [{ label, points }]
    function grantRewards() {
        const ledger = bridge.getLedger();
        const today = bridge.getLocalDateString();
        if (!ledger.daily || ledger.daily.date !== today || typeof ledger.daily.flags !== 'object' || !ledger.daily.flags) ledger.daily = { date: today, points: 0, flags: {} };
        const got = [];
        const give = (points, label) => { if (points > 0) { bridge.grantPoints(points, `「${level.name}」${label}`); got.push({ label, points }); } };
        const def = LEVELS[level.id];
        if (!ledger.once[level.id]) { ledger.once[level.id] = today; give(def.firstClear || REWARDS.FIRST_CLEAR, def.firstClearLabel || (def.waves ? '第一次打敗魔王' : '第一次過關')); }
        // 每一關每天只給一次；同一天重打同一關不會再拿
        const flag = `clear:${level.id}`;
        const points = def.dailyClear ?? REWARDS.DAILY_CLEAR; // 0 表示這一關沒有每日點數
        if (points > 0 && !ledger.daily.flags[flag]) {
            ledger.daily.flags[flag] = true;
            ledger.daily.points = (Number(ledger.daily.points) || 0) + points;
            give(points, def.waves ? '今日打敗最終魔王' : '今日打倒魔王過關');
        }
        bridge.saveLedger();
        return got;
    }

    function finish(won) {
        endLoop();
        const total = game.correct + game.wrong;
        const accuracy = total ? game.correct / total : 0;
        const minutes = Math.max(game.activeMs, 1000) / 60000;
        const wpm = Math.round(game.correct / 5 / minutes);
        const practice = game.practice;
        const stars = !won || practice ? 0 : (accuracy >= STAR_ACCURACY && !game.lostHeart ? 3 : accuracy >= 0.9 ? 2 : 1);
        const keysBefore = commitKeyStats(); // 過關、失敗、練習都記
        const stats = { won, practice, accuracy, wpm, stars, score: game.score, maxCombo: game.maxCombo, words: game.words, keys: game.keys, keysBefore };
        game.phase = 'result';
        (won ? sfx.win : sfx.lose)();

        let rewards = [];
        let isNewBest = false;
        let unlocked = []; // 這次過關新解鎖的關卡
        if (won && !practice) {
            const lockedLevels = () => bridge.getLevels().filter(l => lockInfo(l.path.replace(/^typing:/, ''), bridge.getLedger()));
            const before = lockedLevels();
            rewards = grantRewards();
            const best = readBest();
            const old = best[level.id];
            const accPct = Math.round(accuracy * 100);
            if (!old || wpm > old.wpm) { isNewBest = Boolean(old); best[level.id] = { wpm, acc: accPct, stars: Math.max(stars, old ? old.stars : 0) }; }
            else if (stars > old.stars) best[level.id] = { ...old, stars };
            bridge.writeStorage(BEST_KEY, JSON.stringify(best));
            // 最佳紀錄先存好再比對：隱藏牛關看的是星數
            const after = lockedLevels().map(l => l.path);
            unlocked = before.filter(l => !after.includes(l.path));
        }
        // 讓最後一擊的特效播完再換畫面
        const token = startToken;
        setTimeout(() => { if (token === startToken && game && game.phase === 'result') renderResult(stats, rewards, isNewBest, unlocked); }, won ? 900 : 700);
    }

    function renderResult(stats, rewards, isNewBest, unlocked) {
        root.innerHTML = '';
        root.guide = null;
        const def = LEVELS[level.id];
        const box = h('div', `typing-result${stats.won ? '' : ' is-fail'}${stats.won && def.waves ? ' is-final' : ''}`);
        box.appendChild(h('div', 'typing-result-icon', !stats.won ? '💪' : stats.practice ? '🎯' : def.resultIcon || (def.waves ? '👑' : '🏆'), { 'aria-hidden': 'true' }));
        const title = h('h1', 'typing-title', !stats.won ? '差一點！再試一次' : stats.practice ? `練習完成！${level.name}` : (def.winTitle || `過關！${level.name}`));
        box.appendChild(title);
        if (stats.practice) box.appendChild(h('p', 'typing-intro-lead', '純練習，不計點數與星星。'));
        else if (stats.won) box.appendChild(h('div', 'typing-stars', '★'.repeat(stats.stars) + '☆'.repeat(3 - stats.stars), { 'aria-label': `${stats.stars} 顆星` }));
        else box.appendChild(h('p', 'typing-intro-lead', '愛心用完了。先求打對，速度自然會變快。'));
        const grid = h('div', 'typing-stat-grid');
        [['每分鐘字數', String(stats.wpm)], ['準確率', `${Math.round(stats.accuracy * 100)}%`], ['最高連擊', String(stats.maxCombo)], ['分數', String(stats.score)]].forEach(([label, value]) => {
            const cell = h('div', 'typing-stat');
            cell.appendChild(h('div', 'typing-stat-value', value));
            cell.appendChild(h('div', 'typing-stat-label', label));
            grid.appendChild(cell);
        });
        box.appendChild(grid);
        if (isNewBest) box.appendChild(h('p', 'typing-best', '🎉 刷新最佳紀錄！'));
        if (unlocked.length) {
            const secret = unlocked.every(l => (LEVELS[l.path.replace(/^typing:/, '')] || {}).hidden);
            box.appendChild(h('p', 'typing-unlock', secret ? `❓ 咦？遠方傳來一聲「哞～」……${unlocked.map(l => l.name).join('、')}出現了！` : `🔓 解鎖新關卡：${unlocked.map(l => l.name).join('、')}！`));
            sfx.unlock();
        }
        const keyLine = (label, chips) => {
            const line = h('p', 'typing-weak-line');
            line.appendChild(h('span', 'typing-weak-label', label));
            chips.forEach(text => line.appendChild(h('span', 'typing-key-chip', text)));
            box.appendChild(line);
        };
        if (stats.practice) {
            // 這次加強的鍵：之前的正確率 → 這一場的正確率（都只看每一格的第一下）
            const pct = entry => `${Math.round(entry.h / (entry.h + entry.m) * 100)}%`;
            const chips = def.keys.filter(ch => stats.keys[ch]).map(ch => {
                const before = stats.keysBefore[ch];
                return `${keyLabel(ch)}　${before && before.h + before.m > 0 ? `${pct(before)} → ` : ''}${pct(stats.keys[ch])}`;
            });
            if (chips.length) keyLine('正確率變化：', chips);
        } else {
            const missed = Object.entries(stats.keys).filter(([, s]) => s.m > 0).sort((a, b) => b[1].m - a[1].m).slice(0, WEAK_MAX);
            if (missed.length) keyLine('這次最常打錯：', missed.map(([ch, s]) => `${keyLabel(ch)} ×${s.m}`));
        }
        if (stats.won && !stats.practice) {
            box.appendChild(h('p', 'typing-reward-line', rewards.length
                ? '🪙 ' + rewards.map(r => `${r.label} +${r.points}`).join('、')
                : def.dailyClear === 0 ? '隱藏關只有第一次通關有點數，再來是為了榮耀！' : '今天這一關的點數已經拿過了，明天再來拿！'));
            if (stats.stars < 3) box.appendChild(h('p', 'typing-tip-line', stats.accuracy < STAR_ACCURACY ? `💡 準確率到 ${Math.round(STAR_ACCURACY * 100)}% 而且不被打到，就能拿三顆星。` : '💡 不被怪獸打到就能拿三顆星。'));
        }
        const actions = h('div', 'typing-actions');
        const again = h('button', `start-button${stats.won && !stats.practice ? ' secondary' : ''}`, stats.practice ? '再練一次' : stats.won ? '再玩一次' : '再試一次', { type: 'button' });
        // 弱點加強再練一次：弱點名單可能變了，重新出題
        again.addEventListener('click', stats.practice ? startDrill : renderIntro);
        const levels = bridge.getLevels();
        // 弱點加強不在關卡清單裡，沒有「下一關」
        let nextLevel = stats.won && !stats.practice ? levels[levels.findIndex(l => l.path === `typing:${level.id}`) + 1] : null;
        const nextId = nextLevel ? nextLevel.path.replace(/^typing:/, '') : '';
        if (nextLevel && lockInfo(nextId, bridge.getLedger())) nextLevel = null; // 下一關還沒解鎖
        let primary = again;
        if (nextLevel) {
            primary = h('button', 'start-button', (LEVELS[nextId] && LEVELS[nextId].challengeText) || '挑戰下一關', { type: 'button' });
            primary.addEventListener('click', () => { bridge.selectLevel(nextLevel.path); start(bridge, nextLevel); });
            actions.appendChild(primary);
        }
        // 一般關卡打完：有累積的弱點鍵就可以直接去加強
        let drill = null;
        if (!stats.practice && weakKeys(readKeyStats()).length) {
            drill = h('button', 'start-button secondary', '🎯 加強練習弱點鍵', { type: 'button' });
            drill.addEventListener('click', startDrill);
        }
        if (!stats.won) actions.appendChild(again);
        if (drill) actions.appendChild(drill);
        if (stats.won) actions.appendChild(again);
        const back = h('button', 'start-button secondary', '返回主選單', { type: 'button' });
        back.addEventListener('click', () => bridge.exit());
        actions.appendChild(back);
        box.appendChild(actions);
        root.appendChild(box);
        primary.focus({ preventScroll: true });
    }

    window.TypingMode = { start, stop, isBusy, lockInfo, weakKeys, keyLabel, parseKeyStats, REWARDS, BEST_KEY, KEYS_KEY, DRILL_PATH, DRILL_NAME: LEVELS.drill.name, sprintBest, formatSeconds, SPRINT_KEY, SPRINT_PATH, SPRINT_NAME: LEVELS.atoz.name };
})();
