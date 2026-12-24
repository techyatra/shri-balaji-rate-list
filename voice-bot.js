// Shared Hindi voice rate-bot logic — used by both index.html (full rate-list app)
// and voice.html (standalone mic-only shortcut page for Android home screen).
//
// Usage:
//   createRateVoiceBot({
//     getRows: () => allRows,                 // returns current array of row objects
//     elements: { btn, panel, statusEl, transcriptEl, answerEl }  // DOM elements (not ids)
//   });

(function (global) {
  function verifyState(v) {
    const s = (v || '').trim().toLowerCase();
    if (s === 'yes') return 'unsure';
    if (s === 'no') return 'verified';
    return 'unset';
  }

  // ---------- Devanagari -> rough Roman transliteration ----------
  // Not linguistically perfect, but good enough to fuzzy-match a spoken Hindi
  // product name against the rate list's English name column, which is where
  // most items actually live (many rows have no Hindi name filled in at all).
  const CONSONANTS = {
    'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'ng',
    'च':'ch','छ':'chh','ज':'j','झ':'jh','ञ':'ny',
    'ट':'t','ठ':'th','ड':'d','ढ':'dh','ण':'n',
    'त':'t','थ':'th','द':'d','ध':'dh','न':'n',
    'प':'p','फ':'ph','ब':'b','भ':'bh','म':'m',
    'य':'y','र':'r','ल':'l','व':'v',
    'श':'sh','ष':'sh','स':'s','ह':'h',
    'ळ':'l','ड़':'r','ढ़':'rh','क़':'q','ख़':'kh','ग़':'g','ज़':'z','फ़':'f'
  };
  const VOWEL_INDEP = { 'अ':'a','आ':'aa','इ':'i','ई':'ii','उ':'u','ऊ':'uu','ऋ':'ri','ए':'e','ऐ':'ai','ओ':'o','औ':'au' };
  const MATRA = { 'ा':'aa','ि':'i','ी':'ii','ु':'u','ू':'uu','ृ':'ri','े':'e','ै':'ai','ो':'o','ौ':'au' };
  const VIRAMA = '्', ANUSVARA = 'ं', VISARGA = 'ः', CHANDRABINDU = 'ँ';

  function transliterateWord(word) {
    let out = '';
    const chars = Array.from(word);
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      const next = chars[i + 1];
      if (CONSONANTS[c]) {
        out += CONSONANTS[c];
        if (next === VIRAMA) { i++; }
        else if (next && MATRA[next]) { out += MATRA[next]; i++; }
        else if (next === ANUSVARA) { out += 'an'; i++; }
        else out += 'a';
      } else if (VOWEL_INDEP[c]) {
        out += VOWEL_INDEP[c];
      } else if (c === ANUSVARA) { out += 'n'; }
      else if (c === VISARGA) { out += 'h'; }
      else if (c === CHANDRABINDU) { /* nasalization, skip */ }
      else if (/[a-zA-Z0-9]/.test(c)) { out += c.toLowerCase(); }
    }
    // Word-final schwa deletion: spoken Hindi drops the trailing inherent "a"
    // of the last syllable ("शिखर" is said "shikhar", not "shikhara"). Our
    // scheme uses a single "a" for that inherent vowel and "aa" for the long
    // vowel sign, so only strip a single trailing a (never "aa").
    if (out.length > 2 && out.endsWith('a') && !out.endsWith('aa')) {
      out = out.slice(0, -1);
    }
    return out;
  }

  function transliterate(str) {
    return String(str || '').split(' ').map(transliterateWord).join(' ');
  }

  function normalizeLatin(s) {
    return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function levenshtein(a, b) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    const dp = [];
    for (let i = 0; i <= a.length; i++) dp.push([i]);
    for (let j = 0; j <= b.length; j++) dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        dp[i][j] = a[i - 1] === b[j - 1]
          ? dp[i - 1][j - 1]
          : 1 + Math.min(dp[i - 1][j - 1], dp[i - 1][j], dp[i][j - 1]);
      }
    }
    return dp[a.length][b.length];
  }

  // Scores how well two already-romanized strings match. Guards against two
  // failure modes seen in practice: (1) very short item names (2-3 letter
  // codes) scoring artificially high against almost anything just because
  // the denominator is tiny, and (2) a query that's much longer/shorter than
  // the candidate still being accepted via raw edit-distance ratio.
  function fuzzyScore(a, b) {
    if (!a || !b || b.length < 3) return 0;
    const minLen = Math.min(a.length, b.length);
    const maxLen = Math.max(a.length, b.length);
    const contains = a.includes(b) || b.includes(a);
    if (!contains && minLen / maxLen < 0.45) return 0;
    if (contains) return minLen / maxLen;
    const dist = levenshtein(a, b);
    return 1 - dist / maxLen;
  }

  // FUZZY_THRESHOLD: below this score, we'd rather say "not found" than risk
  // reading out the wrong item's price.
  const FUZZY_THRESHOLD = 0.55;

  function createRateVoiceBot(options) {
    const getRows = options.getRows;
    const { btn, panel, statusEl, transcriptEl, answerEl } = options.elements;

    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR || !global.speechSynthesis) {
      if (btn) btn.hidden = true;
      if (options.onUnsupported) options.onUnsupported();
      return null;
    }

    // Common Hindi question phrasing to strip out of what was heard, so
    // "चीनी का भाव क्या है" becomes just "चीनी" before searching the rate list.
    const FILLER_WORDS = [
      'का भाव क्या है', 'की कीमत क्या है', 'का रेट क्या है', 'का दाम क्या है',
      'के भाव क्या है', 'के रेट क्या है',
      'कितने का है', 'कितने की है', 'कितना है', 'कितने में है',
      'बता दो', 'बतादो', 'बताओ', 'बोलो',
      'का भाव', 'की कीमत', 'का रेट', 'का दाम', 'के भाव', 'के रेट',
      'भाव क्या है', 'रेट क्या है', 'दाम क्या है', 'कीमत क्या है',
      'चाहिए', 'भाव', 'रेट', 'दाम', 'कीमत', 'क्या है', 'है', 'का', 'की', 'के'
    ];

    function extractQuery(transcript) {
      let q = ' ' + transcript.trim() + ' ';
      FILLER_WORDS.forEach(w => { q = q.split(' ' + w + ' ').join(' '); });
      q = q.replace(/\s+/g, ' ').trim();
      return q || transcript.trim();
    }

    let chosenVoice = null;
    function pickVoice() {
      const voices = global.speechSynthesis.getVoices();
      const hiVoices = voices.filter(v => v.lang && v.lang.toLowerCase().startsWith('hi'));
      // Prefer an explicitly-named male voice if the phone's TTS engine offers
      // one (most Android phones only ship a single default hi-IN voice, so
      // this often falls back to that one regardless).
      chosenVoice = hiVoices.find(v => /male/i.test(v.name))
        || hiVoices.find(v => v.lang === 'hi-IN')
        || hiVoices[0]
        || null;
    }
    pickVoice();
    global.speechSynthesis.onvoiceschanged = pickVoice;

    function speak(text) {
      try {
        global.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = 'hi-IN';
        if (chosenVoice) u.voice = chosenVoice;
        u.rate = 1.15;
        // Keep the answer panel open for as long as it's actually being read
        // out — a multi-item answer (several matches) takes much longer to
        // speak than a single-item one, and the panel used to close on a
        // fixed timer tied to when listening stopped, cutting the narration
        // off mid-sentence. We now close it shortly after the utterance
        // really ends, with a generous length-based fallback in case the
        // browser never fires onend (known to happen on some Android
        // WebViews/TTS engines).
        const fallbackMs = Math.max(4000, text.length * 90) + 3000;
        scheduleHide(fallbackMs);
        u.onend = () => scheduleHide(2500);
        u.onerror = () => scheduleHide(2500);
        global.speechSynthesis.speak(u);
      } catch (err) {
        console.error(err);
        scheduleHide(2500);
      }
    }

    function findMatches(query) {
      const rows = getRows() || [];
      const f = query.toLowerCase();

      // 1) Fast path: direct substring match against Hindi name / English name /
      // vendor, exactly as the on-page search box does.
      const direct = rows.filter(r => (r.item_hi + ' ' + r.item_en + ' ' + r.vendor).toLowerCase().includes(f));
      if (direct.length) return { matches: direct, fuzzy: false, score: 1 };

      // 2) Fuzzy fallback: romanize the (Devanagari) query and compare against
      // each row's English name. This is what rescues items whose Hindi name
      // column is blank, or spelled slightly differently than how the phone
      // transcribed the spoken word.
      if (!/[\u0900-\u097F]/.test(query)) return { matches: [], fuzzy: false, score: 0 };
      const romanQuery = normalizeLatin(transliterate(query));
      if (!romanQuery) return { matches: [], fuzzy: false, score: 0 };

      let best = [];
      let bestScore = 0;
      for (const r of rows) {
        const romanEn = normalizeLatin(r.item_en);
        if (!romanEn) continue;
        const score = fuzzyScore(romanQuery, romanEn);
        if (score > bestScore + 0.02) { bestScore = score; best = [r]; }
        else if (Math.abs(score - bestScore) <= 0.02 && score > 0) { best.push(r); }
      }
      return bestScore >= FUZZY_THRESHOLD
        ? { matches: best, fuzzy: true, score: bestScore }
        : { matches: [], fuzzy: false, score: 0 };
    }

    // A sheet cell like "85/90" means two price tiers. Spoken aloud as
    // "85/90" it's confusing, so read it out as "85 से 90 रुपये". Shown on
    // screen it becomes "85–90" for the same reason.
    function parsePriceRange(selling) {
      const s = String(selling == null ? '' : selling).trim();
      const m = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
      return m ? [m[1], m[2]] : null;
    }
    function formatPriceSpoken(selling) {
      if (selling === '' || selling == null) return 'अभी दर्ज नहीं है';
      const range = parsePriceRange(selling);
      if (range) return range[0] + ' से ' + range[1] + ' रुपये';
      return selling + ' रुपये';
    }
    function formatPriceDisplay(selling) {
      if (selling === '' || selling == null) return '—';
      const range = parsePriceRange(selling);
      if (range) return range[0] + '–' + range[1];
      return String(selling);
    }

    // We only ever speak/show ONE number per item: the wholesale (selling)
    // price — never the purchase "rate" column, and never both together.
    function describeItem(r) {
      const name = r.item_hi || r.item_en || 'yeh item';
      let msg = name + ' का होलसेल भाव ' + formatPriceSpoken(r.selling);
      if (r.unit) msg += ' (' + r.unit + ' के हिसाब से)';
      msg += '।';
      return msg;
    }

    // The phone's recognizer returns several guesses for what was heard
    // (maxAlternatives below) — often the top guess is a garbled phonetic
    // miss on a brand/product name, while guess #2 or #3 is exact. We run
    // matching against every alternative and keep whichever produced the
    // most confident result, rather than only trying the first guess.
    function handleTranscripts(transcripts) {
      transcriptEl.textContent = '"' + transcripts[0] + '"';

      let bestQuery = null;
      let best = { matches: [], fuzzy: false, score: 0 };
      for (const t of transcripts) {
        const query = extractQuery(t);
        if (!query) continue;
        const r = findMatches(query);
        if (r.matches.length && r.score > best.score) {
          best = r;
          bestQuery = query;
        }
        if (r.matches.length && !r.fuzzy) break; // exact match — good enough, stop looking
      }

      if (!bestQuery) {
        statusEl.textContent = 'समझ नहीं पाया';
        answerEl.textContent = 'Item ka naam dobara boliye.';
        speak('माफ़ कीजिए, समझ नहीं पाया। कृपया दोबारा बोलिए।');
        return;
      }
      const { matches, fuzzy } = best;
      if (matches.length === 0) {
        statusEl.textContent = 'नहीं मिला';
        answerEl.textContent = '"' + bestQuery + '" rate list me nahi mila.';
        speak('माफ़ कीजिए, ' + bestQuery + ' रेट लिस्ट में नहीं मिला। हो सकता है item ka naam alag tarah se likha ho.');
        return;
      }

      // When one spoken name matches several items (e.g. same product in
      // different pack sizes), read out and show EVERY one of them with its
      // own wholesale price — never silently pick just the first and drop
      // the rest. No other caveat text — just the names and prices.
      statusEl.textContent = matches.length > 1 ? matches.length + ' items मिले' : 'मिल गया';
      answerEl.innerHTML = matches.map(r =>
        (r.item_hi || r.item_en) + ' — ₹' + formatPriceDisplay(r.selling) + (r.unit ? ' (' + r.unit + ')' : '')
      ).join('<br>');
      speak(matches.map(r => describeItem(r)).join(' '));
    }

    let recognition = null;
    let listening = false;
    let hidePanelTimer = null;
    function scheduleHide(ms) {
      if (hidePanelTimer) clearTimeout(hidePanelTimer);
      hidePanelTimer = setTimeout(() => { panel.hidden = true; hidePanelTimer = null; }, ms);
    }

    function startListening() {
      if (listening) return;
      if (hidePanelTimer) { clearTimeout(hidePanelTimer); hidePanelTimer = null; }
      recognition = new SR();
      recognition.lang = 'hi-IN';
      recognition.interimResults = false;
      recognition.maxAlternatives = 5;

      listening = true;
      btn.classList.add('listening');
      panel.hidden = false;
      statusEl.textContent = 'सुन रहा हूँ… बोलिए';
      transcriptEl.textContent = '';
      answerEl.textContent = '';

      recognition.onresult = (e) => {
        const alternatives = [];
        for (let i = 0; i < e.results[0].length; i++) alternatives.push(e.results[0][i].transcript);
        handleTranscripts(alternatives);
      };
      recognition.onerror = (e) => {
        statusEl.textContent = 'सुनाई नहीं दिया';
        answerEl.textContent = e.error === 'not-allowed'
          ? 'Microphone ki permission allow karein.'
          : 'Dobara mic button dabayein aur try karein.';
        scheduleHide(5000);
      };
      recognition.onend = () => {
        listening = false;
        btn.classList.remove('listening');
        // speak() (called from handleTranscripts, which runs synchronously
        // inside onresult just before this fires) already schedules the
        // panel's hide based on how long the answer takes to read out — do
        // not stomp on that with a fixed timer here. Only fall back to a
        // short timer when nothing ever matched/spoke at all, e.g. the
        // recognizer timed out on silence with no onresult.
        if (!hidePanelTimer) scheduleHide(4000);
      };
      try {
        recognition.start();
      } catch (err) {
        listening = false;
        btn.classList.remove('listening');
        panel.hidden = true;
      }
    }

    btn.addEventListener('click', () => {
      if (listening) {
        if (recognition) recognition.stop();
        return;
      }
      startListening();
    });

    return { startListening: startListening };
  }

  global.createRateVoiceBot = createRateVoiceBot;
})(window);
