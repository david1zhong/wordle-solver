// Wordle solver: constraint filtering + next-guess ranking.
// A "row" is { letters: [5 chars], states: [5 of 'green'|'yellow'|'absent'] }.

// Build a set of constraints from all guess rows, then test candidate words.
// Correctly handles duplicate letters using per-letter min/max counts.

function rowConstraints(rows) {
  // Per-position: fixed green letter, or set of forbidden letters.
  const green = Array(5).fill(null);
  const forbiddenAt = Array.from({ length: 5 }, () => new Set());
  // Per-letter required minimum count, and exact-cap (max count) when a gray appears.
  const minCount = {};
  const maxCount = {}; // letter -> number (only set when capped)

  for (const row of rows) {
    if (!row || !row.letters) continue;
    // Count green+yellow occurrences of each letter in THIS row.
    const seen = {};
    for (let i = 0; i < 5; i++) {
      const ch = (row.letters[i] || '').toLowerCase();
      if (!ch || !/[a-z]/.test(ch)) continue;
      const st = row.states[i];
      if (st === 'green') {
        green[i] = ch;
        seen[ch] = (seen[ch] || 0) + 1;
      } else if (st === 'yellow') {
        forbiddenAt[i].add(ch);
        seen[ch] = (seen[ch] || 0) + 1;
      }
    }
    // Apply min counts from green+yellow seen this row.
    for (const ch in seen) {
      minCount[ch] = Math.max(minCount[ch] || 0, seen[ch]);
    }
    // Grays: a gray means this letter's count is capped at the number of
    // green+yellow of the same letter in this row.
    for (let i = 0; i < 5; i++) {
      const ch = (row.letters[i] || '').toLowerCase();
      if (!ch || !/[a-z]/.test(ch)) continue;
      if (row.states[i] === 'absent') {
        const cap = seen[ch] || 0;
        maxCount[ch] = maxCount[ch] === undefined ? cap : Math.min(maxCount[ch], cap);
        // An absent tile also forbids that letter at this exact position.
        forbiddenAt[i].add(ch);
      }
    }
  }
  return { green, forbiddenAt, minCount, maxCount };
}

function matches(word, c) {
  // Position checks.
  for (let i = 0; i < 5; i++) {
    if (c.green[i] && word[i] !== c.green[i]) return false;
    if (c.forbiddenAt[i].has(word[i])) return false;
  }
  // Count word letters.
  const wc = {};
  for (const ch of word) wc[ch] = (wc[ch] || 0) + 1;
  for (const ch in c.minCount) {
    if ((wc[ch] || 0) < c.minCount[ch]) return false;
  }
  for (const ch in c.maxCount) {
    if ((wc[ch] || 0) > c.maxCount[ch]) return false;
  }
  return true;
}

function filterCandidates(rows, pool) {
  const c = rowConstraints(rows);
  return pool.filter((w) => matches(w, c));
}

// Score a guess by positional letter frequency among the remaining candidates.
// Letters counted once per word (presence) to favor information gain over repeats.
function frequencyScores(candidates) {
  const posFreq = Array.from({ length: 5 }, () => ({}));
  const anyFreq = {};
  for (const w of candidates) {
    const uniq = new Set(w);
    for (const ch of uniq) anyFreq[ch] = (anyFreq[ch] || 0) + 1;
    for (let i = 0; i < 5; i++) {
      posFreq[i][w[i]] = (posFreq[i][w[i]] || 0) + 1;
    }
  }
  return { posFreq, anyFreq };
}

function rankCandidates(candidates) {
  const { posFreq, anyFreq } = frequencyScores(candidates);
  return candidates
    .map((w) => {
      const uniq = new Set(w);
      let score = 0;
      for (const ch of uniq) score += anyFreq[ch] || 0; // coverage of common letters
      for (let i = 0; i < 5; i++) score += (posFreq[i][w[i]] || 0) * 0.5; // positional fit
      return { word: w, score };
    })
    .sort((a, b) => b.score - a.score);
}

// ---- Entropy-based guess ranking ------------------------------------------
// Encodes the feedback of `guess` against a hypothetical `answer` as a code
// 0..242 (five trits: 0 absent, 1 yellow, 2 green), handling duplicates.
function patternCode(guess, answer) {
  const res = [0, 0, 0, 0, 0];
  const counts = {};
  for (let i = 0; i < 5; i++) counts[answer[i]] = (counts[answer[i]] || 0) + 1;
  for (let i = 0; i < 5; i++) {
    if (guess[i] === answer[i]) { res[i] = 2; counts[guess[i]]--; }
  }
  for (let i = 0; i < 5; i++) {
    if (res[i] === 0) {
      const g = guess[i];
      if (counts[g] > 0) { res[i] = 1; counts[g]--; }
    }
  }
  let code = 0;
  for (let i = 0; i < 5; i++) code = code * 3 + res[i];
  return code;
}

// Expected information (bits) a guess reveals over the remaining answer set.
function entropyOfGuess(guess, answers) {
  const buckets = new Map();
  for (const a of answers) {
    const c = patternCode(guess, a);
    buckets.set(c, (buckets.get(c) || 0) + 1);
  }
  const n = answers.length;
  let h = 0;
  for (const v of buckets.values()) { const p = v / n; h -= p * Math.log2(p); }
  return h;
}

function toCodes(w) {
  const a = new Uint8Array(5);
  for (let i = 0; i < 5; i++) a[i] = w.charCodeAt(i) - 97;
  return a;
}

// Wordle's Hard Mode legality for a candidate guess: every green letter stays
// in its revealed position, and every letter shown green or yellow is reused
// at least as many times as it was revealed. Grays are not restricted, and a
// yellow letter is allowed back in its old spot, matching Wordle's enforcement.
function hardModeLegal(word, c) {
  for (let i = 0; i < 5; i++) {
    if (c.green[i] && word[i] !== c.green[i]) return false;
  }
  const wc = {};
  for (const ch of word) wc[ch] = (wc[ch] || 0) + 1;
  for (const ch in c.minCount) {
    if ((wc[ch] || 0) < c.minCount[ch]) return false;
  }
  return true;
}

// Rank guesses by expected information gain. By default the guess pool is the
// remaining candidates; when the set is small, probe words from ALLOWED are
// added so a non-answer "splitter" can win. Tie-break prefers real answers.
// Allocation-light inner loop (typed arrays) so it stays interactive.
function rankByEntropy(candidates, opts) {
  opts = opts || {};
  const n = candidates.length;
  if (n <= 2) return candidates.map((w) => ({ word: w, bits: 0, remaining: n, isAnswer: true }));

  const candSet = new Set(candidates);
  let pool = candidates;
  if (opts.probes && typeof ALLOWED !== 'undefined') {
    // In hard mode a probe must itself be a legal guess, so only add allowed
    // words that reuse the revealed hints. Every candidate already qualifies.
    const hard = opts.hard;
    const seen = new Set(candidates);
    pool = candidates.slice();
    for (const w of ALLOWED) if (!seen.has(w)) {
      if (hard && !hardModeLegal(w, hard)) continue;
      seen.add(w); pool.push(w);
    }
  }

  const ans = candidates.map(toCodes);
  const counts = new Int8Array(26);
  const buckets = new Int32Array(243);
  const res = new Uint8Array(5);
  const invN = 1 / n;
  const scored = new Array(pool.length);

  for (let gi = 0; gi < pool.length; gi++) {
    const word = pool[gi];
    const g0 = word.charCodeAt(0) - 97, g1 = word.charCodeAt(1) - 97,
          g2 = word.charCodeAt(2) - 97, g3 = word.charCodeAt(3) - 97,
          g4 = word.charCodeAt(4) - 97;
    const touched = [];
    for (let ai = 0; ai < n; ai++) {
      const a = ans[ai];
      counts[a[0]]++; counts[a[1]]++; counts[a[2]]++; counts[a[3]]++; counts[a[4]]++;
      res[0] = res[1] = res[2] = res[3] = res[4] = 0;
      if (g0 === a[0]) { res[0] = 2; counts[g0]--; }
      if (g1 === a[1]) { res[1] = 2; counts[g1]--; }
      if (g2 === a[2]) { res[2] = 2; counts[g2]--; }
      if (g3 === a[3]) { res[3] = 2; counts[g3]--; }
      if (g4 === a[4]) { res[4] = 2; counts[g4]--; }
      if (res[0] === 0 && counts[g0] > 0) { res[0] = 1; counts[g0]--; }
      if (res[1] === 0 && counts[g1] > 0) { res[1] = 1; counts[g1]--; }
      if (res[2] === 0 && counts[g2] > 0) { res[2] = 1; counts[g2]--; }
      if (res[3] === 0 && counts[g3] > 0) { res[3] = 1; counts[g3]--; }
      if (res[4] === 0 && counts[g4] > 0) { res[4] = 1; counts[g4]--; }
      // restore counts to zero for next answer
      counts[a[0]] = 0; counts[a[1]] = 0; counts[a[2]] = 0; counts[a[3]] = 0; counts[a[4]] = 0;
      const code = ((res[0] * 3 + res[1]) * 3 + res[2]) * 3 * 3 + res[3] * 3 + res[4];
      if (buckets[code] === 0) touched.push(code);
      buckets[code]++;
    }
    let h = 0, sumSq = 0;
    for (let t = 0; t < touched.length; t++) {
      const v = buckets[touched[t]];
      const p = v * invN;
      h -= p * Math.log2(p);
      sumSq += v * v;
      buckets[touched[t]] = 0; // reset for next guess
    }
    // `remaining` = expected number of words still possible after this guess
    // (sum of squared bucket sizes over n). This is the plain-language figure
    // we surface instead of raw bits: "narrows N down to about K on average".
    scored[gi] = { word, bits: h, remaining: sumSq * invN, isAnswer: candSet.has(word) };
  }

  scored.sort((a, b) =>
    b.bits - a.bits ||
    (a.isAnswer === b.isAnswer ? 0 : a.isAnswer ? -1 : 1) ||
    a.word.localeCompare(b.word));
  return scored;
}

// ---- Conflict explanation --------------------------------------------------
// When no candidates remain, try to name why the clues are impossible.
function explainConflict(rows) {
  const c = rowConstraints(rows);
  // A letter that is both required and capped at zero.
  for (const ch in c.minCount) {
    if (c.minCount[ch] > 0 && c.maxCount[ch] === 0) {
      return `“${ch.toUpperCase()}” is marked as in the word (green/yellow) and also not in the word (gray) somewhere. Fix one.`;
    }
  }
  // A green letter that's forbidden at its own position.
  for (let i = 0; i < 5; i++) {
    if (c.green[i] && c.forbiddenAt[i].has(c.green[i])) {
      return `“${c.green[i].toUpperCase()}” is marked correct in position ${i + 1} but also wrong-spot/absent there. Fix one.`;
    }
  }
  // Two different greens claimed for the same position across rows.
  const greenAt = Array.from({ length: 5 }, () => new Set());
  for (const row of rows) {
    for (let i = 0; i < 5; i++) {
      const ch = (row.letters[i] || '').toLowerCase();
      if (ch && row.states[i] === 'green') greenAt[i].add(ch);
    }
  }
  for (let i = 0; i < 5; i++) {
    if (greenAt[i].size > 1) {
      const two = [...greenAt[i]].map((x) => x.toUpperCase()).join(' and ');
      return `Position ${i + 1} is marked correct for two different letters (${two}). Fix one.`;
    }
  }
  // More required letters than fit in five slots.
  let need = 0;
  for (const ch in c.minCount) need += c.minCount[ch];
  if (need > 5) return 'Your clues require more than 5 letters total. Check for an over-marked tile.';
  return null;
}

// Expose globally for non-module use.
window.WordleSolver = {
  rowConstraints, matches, filterCandidates, rankCandidates,
  patternCode, entropyOfGuess, rankByEntropy, explainConflict, hardModeLegal,
};
