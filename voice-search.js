// Search used by voice.html: returns EVERY item similar to what was spoken,
// matching both the Hindi and the English name.
(function (global) {
  const FILLER = new Set(('का की के को है हैं क्या भाव रेट दाम कीमत क़ीमत कितना कितने कितनी में बता बताओ बताइए बताना ' +
    'दो बोलो चाहिए मुझे हमें सारे सभी वाला वाले वाली और what is the of rate price').split(' '));

  // Words that mean the same item, so saying one also finds the other.
  const SAME = [
    ['चीनी', 'शक्कर', 'sugar', 'chini'], ['तेल', 'oil', 'tel'], ['चावल', 'rice', 'chawal'],
    ['आटा', 'atta', 'flour'], ['नमक', 'salt', 'namak'], ['दाल', 'dal', 'daal'],
    ['हल्दी', 'haldi', 'turmeric'], ['मिर्च', 'mirch', 'chilli'], ['धनिया', 'dhaniya', 'coriander'],
    ['जीरा', 'jeera', 'cumin'], ['साबुन', 'soap', 'sabun'], ['चाय', 'tea', 'chai']
  ];

  const CONSONANTS = {
    'क':'k','ख':'kh','ग':'g','घ':'gh','ङ':'n','च':'ch','छ':'chh','ज':'j','झ':'jh','ञ':'n',
    'ट':'t','ठ':'th','ड':'d','ढ':'dh','ण':'n','त':'t','थ':'th','द':'d','ध':'dh','न':'n',
    'प':'p','फ':'f','ब':'b','भ':'bh','म':'m','य':'y','र':'r','ल':'l','व':'v',
    'श':'sh','ष':'sh','स':'s','ह':'h','ळ':'l'
  };
  const VOWELS = { 'अ':'a','आ':'a','इ':'i','ई':'i','उ':'u','ऊ':'u','ऋ':'ri','ए':'e','ऐ':'ai','ओ':'o','औ':'au','ऑ':'o' };
  const MATRA = { 'ा':'a','ि':'i','ी':'i','ु':'u','ू':'u','ृ':'ri','े':'e','ै':'ai','ो':'o','ौ':'au','ॉ':'o' };

  const clean = s => String(s || '').normalize('NFD').replace(/\u093c/g, '').toLowerCase();
  const words = s => clean(s).split(/[^a-z0-9\u0900-\u0963\u0966-\u096f]+/).filter(Boolean);

  // One spelling for both scripts: "चीनी" and "cheeni" both become "chini".
  function roman(word) {
    const c = Array.from(word);
    let out = '';
    for (let i = 0; i < c.length; i++) {
      if (CONSONANTS[c[i]]) {
        out += CONSONANTS[c[i]];
        if (MATRA[c[i + 1]]) out += MATRA[c[++i]];
        else if (c[i + 1] === '्') i++;
        else if (i < c.length - 1) out += 'a';
      } else if (VOWELS[c[i]]) out += VOWELS[c[i]];
      else if (c[i] === 'ं' || c[i] === 'ँ') out += 'n';
      else if (/[a-z0-9]/.test(c[i])) out += c[i];
    }
    return out.replace(/ee/g, 'i').replace(/oo/g, 'u').replace(/aa/g, 'a')
      .replace(/w/g, 'v').replace(/ph/g, 'f').replace(/z/g, 'j')
      .replace(/([a-z])\1+/g, '$1');
  }

  function distance(a, b) {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] : 1 + Math.min(prev[j - 1], prev[j], cur[j - 1]);
      }
      prev = cur;
    }
    return prev[b.length];
  }

  // 3 = same word, 2 = the name's word starts with it, 1 = close spelling, 0 = no
  function wordScore(spoken, name) {
    if (spoken === name) return 3;
    const a = roman(spoken), b = roman(name);
    if (!a || !b) return 0;
    if (a === b) return 3;
    if (a.length >= 4 && b.startsWith(a)) return 2;
    // Short words differ by one letter too easily (dal/tel), so need 4+ letters
    // and the same first letter.
    const len = Math.max(a.length, b.length);
    return a[0] === b[0] && Math.min(a.length, b.length) >= 4 && distance(a, b) <= Math.floor(len / 4) ? 1 : 0;
  }

  function search(rows, query) {
    const tokens = words(query);
    if (!tokens.length) return { rows: [], score: 0, partial: false };
    const variants = tokens.map(t => {
      const group = SAME.find(g => g.some(w => clean(w) === t));
      return group ? [t].concat(group.map(clean)) : [t];
    });
    const table = rows.map(row => {
      const name = words(row.item_hi + ' ' + row.item_en);
      return { row, per: variants.map(v => Math.max(0, ...v.map(t => Math.max(0, ...name.map(n => wordScore(t, n)))))) };
    });
    // A close spelling counts only for a word that no item has as it is, so
    // "साबुन" does not also bring "साबुत".
    const min = variants.map((_, i) => table.some(s => s.per[i] >= 2) ? 2 : 1);
    const scored = table.map(({ row, per }) => {
      const good = per.filter((p, i) => p >= min[i]);
      return { row, hits: good.length, score: good.reduce((a, b) => a + b, 0) };
    });
    // Prefer items matching every spoken word; otherwise the most words.
    const hits = Math.max(0, ...scored.map(s => s.hits));
    if (!hits) return { rows: [], score: 0, partial: false };
    const found = scored.filter(s => s.hits === hits).sort((a, b) => b.score - a.score);
    return {
      rows: found.map(s => s.row),
      score: hits / tokens.length * 100 + found[0].score / tokens.length,
      partial: hits < tokens.length
    };
  }

  // The phone gives several guesses of what was said; keep the best-matching one.
  function best(rows, transcripts) {
    let chosen = null;
    for (const heard of transcripts) {
      const query = words(heard).filter(w => !FILLER.has(w)).join(' ');
      const result = Object.assign(search(rows, query), { heard: transcripts[0], query: query || heard });
      if (!chosen || result.score > chosen.score) chosen = result;
    }
    return chosen;
  }

  global.RateSearch = { best };
})(window);
