/**
 * 推薦功能（第一版）。依賴 Tmdb.gs 的 tmdbGet_、tmdbGenres_，以及 Code.gs 的 sheet_。
 *
 *   action_recommend(req)  { action:'recommend', mediaType?: 'tv'|'movie'|'', limit?: 20 }
 *     → { ok, items:[{ tmdbId, mediaType, title, year, posterPath, genres, overview,
 *                       voteAverage, providers, reasons, score }], wants:[...], basis:{ seeds, rated } }
 *   action_recMark(req)    { action:'recMark', tmdbId, mediaType, kind:'want'|'skip'|'clear', title? }
 *
 * 做法：
 *   1. 種子 = 你看過的作品：5 星權重 2、4 星 1、沒打星 0.5、3 星 0.2，1–2 星不當種子；
 *      越近看的權重越高（半年減半）。
 *   2. 每部種子向 TMDB 要 recommendations，合併成候選；排除看過、想看、略過的。
 *   3. 類型口味 = 常看程度（這類佔你紀錄的比例）+ 評分口味（有打星的平均減 3，樣本少往 0 收斂）。
 *   4. 分數 = 種子支持度 + 類型口味 + TMDB 評分小幅加成 + 你常用平台上有得看的加成。
 *   5. 紀錄太少時，用口味最好的類型找熱門作品補足。
 */
const REC_REGION = 'TW';
const REC_MAX_SEEDS = 12;
const REC_HALF_LIFE_DAYS = 180;
const REC_MIN_VOTES = 50;
const SEED_WEIGHT = { 0: 0.5, 1: 0, 2: 0, 3: 0.2, 4: 1, 5: 2 }; // 0 = 沒打星

function recMarksSheet_() {
  return sheet_('recmarks', ['key', 'kind', 'title', 'at', 'json']);
}

function recReadMarks_() {
  const values = recMarksSheet_().getDataRange().getValues();
  const marks = {};
  for (let r = 1; r < values.length; r++) {
    const key = values[r][0];
    if (!key) continue;
    let extra = {};
    try { extra = JSON.parse(values[r][4] || '{}'); } catch (err) {}
    marks[key] = { kind: values[r][1], title: values[r][2], at: values[r][3], row: r + 1, item: extra };
  }
  return marks;
}

function recReadEntries_() {
  const values = sheet_('entries', ['id', 'updatedAt', 'deleted', 'title', 'json']).getDataRange().getValues();
  const out = [];
  for (let r = 1; r < values.length; r++) {
    try {
      const e = JSON.parse(values[r][4]);
      if (e && !e.deleted) out.push(e);
    } catch (err) {}
  }
  return out;
}

function action_recMark(req) {
  const id = Number(req.tmdbId);
  const mt = req.mediaType === 'movie' ? 'movie' : 'tv';
  if (!id) return { ok: false, error: '缺少 tmdbId' };
  const key = mt + ':' + id;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = recMarksSheet_();
    const marks = recReadMarks_();
    const cur = marks[key];
    if (req.kind === 'clear') {
      if (cur) sh.deleteRow(cur.row);
      return { ok: true };
    }
    const kind = req.kind === 'want' ? 'want' : 'skip';
    const row = [key, kind, String(req.title || ''), new Date().toISOString(), JSON.stringify(req.item || {})];
    if (cur) sh.getRange(cur.row, 1, 1, 5).setValues([row]);
    else sh.appendRow(row);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

function action_recommend(req) {
  const onlyType = req.mediaType === 'movie' || req.mediaType === 'tv' ? req.mediaType : '';
  const limit = Math.max(1, Math.min(40, Number(req.limit) || 20));
  const entries = recReadEntries_();
  const marks = recReadMarks_();
  const genreNames = { movie: tmdbGenres_('movie'), tv: tmdbGenres_('tv') };

  // 已看過（用 tmdbId，也用片名防沒對到 TMDB 的紀錄）
  const seen = {};
  const seenTitles = {};
  entries.forEach(e => {
    if (e.tmdbId) seen[(e.mediaType === 'movie' ? 'movie' : 'tv') + ':' + e.tmdbId] = true;
    if (e.title) seenTitles[String(e.title).trim()] = true;
  });

  // 類型口味 = 常看程度 + 評分口味
  const tasteSum = {}, tasteCnt = {}, watchCnt = {};
  entries.forEach(e => (e.genres || []).forEach(g => { watchCnt[g] = (watchCnt[g] || 0) + 1; }));
  entries.forEach(e => {
    const r = Number(e.rating) || 0;
    if (!r) return;
    (e.genres || []).forEach(g => {
      tasteSum[g] = (tasteSum[g] || 0) + (r - 3);
      tasteCnt[g] = (tasteCnt[g] || 0) + 1;
    });
  });
  const taste = {};
  const ratingTaste = {}, freq = {};
  const total = entries.filter(e => (e.genres || []).length).length || 1; // 只算有類型的紀錄
  Object.keys(tasteSum).forEach(g => { ratingTaste[g] = tasteSum[g] / (tasteCnt[g] + 1); });
  Object.keys(watchCnt).forEach(g => {
    // 看過 1 部的類型不算「常看」；比例 50% 以上約加 1 分
    freq[g] = watchCnt[g] >= 2 ? Math.min(1, 2 * watchCnt[g] / total) : 0;
    taste[g] = freq[g] + (ratingTaste[g] || 0);
  });

  // 常用平台
  const platformCount = {};
  entries.forEach(e => {
    const p = String(e.platform || '').trim();
    if (p) platformCount[p] = (platformCount[p] || 0) + 1;
  });
  const myPlatforms = Object.keys(platformCount);

  // 種子
  const today = Date.now();
  const seeds = entries
    .filter(e => e.tmdbId && SEED_WEIGHT[Number(e.rating) || 0] > 0)
    .map(e => {
      const days = e.watchedAt ? Math.max(0, (today - new Date(e.watchedAt).getTime()) / 864e5) : 365;
      let base = SEED_WEIGHT[Number(e.rating) || 0];
      // 沒打星又還沒看完：看得越少越弱（看不到一半可能是棄劇）
      if (!Number(e.rating) && e.status === 'watching' && e.totalEpisodes) {
        base *= Math.min(1, 0.4 + (Number(e.episodesWatched) || 0) / e.totalEpisodes);
      }
      // 重看過 = 強訊號：至少當 4 星，每多看一次 +50%，最多 2.5 倍
      const times = Math.max(1, Number(e.timesWatched) || 1);
      if (times > 1 && base > 0) base = Math.max(base, 1) * Math.min(2.5, 1 + 0.5 * (times - 1));
      const w = base * Math.pow(0.5, days / REC_HALF_LIFE_DAYS);
      return { e: e, w: Math.max(w, 0.08) };
    })
    .sort((a, b) => b.w - a.w)
    .slice(0, REC_MAX_SEEDS);

  const cands = {};
  function addCand(r, mt, support, seed) {
    mt = r.media_type || mt;
    if (mt !== 'movie' && mt !== 'tv') return;
    if (onlyType && mt !== onlyType) return;
    const key = mt + ':' + r.id;
    if (seen[key] || marks[key]) return;
    const title = r.title || r.name || '';
    if (seenTitles[title]) return;
    if ((r.vote_count || 0) < REC_MIN_VOTES) return;
    let c = cands[key];
    if (!c) {
      c = cands[key] = {
        tmdbId: r.id, mediaType: mt, title: title,
        year: String(r.release_date || r.first_air_date || '').slice(0, 4),
        posterPath: r.poster_path || null,
        genres: (r.genre_ids || []).map(id => genreNames[mt][id]).filter(Boolean),
        overview: r.overview || '',
        voteAverage: Math.round((r.vote_average || 0) * 10) / 10,
        support: 0, seeds: [],
      };
    }
    c.support += support;
    if (seed) c.seeds.push(seed);
  }

  seeds.forEach(s => {
    const mt = s.e.mediaType === 'movie' ? 'movie' : 'tv';
    let data;
    try { data = tmdbGet_('/' + mt + '/' + s.e.tmdbId + '/recommendations', { page: 1 }); }
    catch (err) { return; }
    (data.results || []).forEach((r, i) => {
      addCand(r, mt, s.w * (1 - i / 40), { title: s.e.title, rating: Number(s.e.rating), times: Number(s.e.timesWatched) || 1, w: s.w });
    });
  });

  // 紀錄少時：用口味最好的類型補熱門作品
  if (seeds.length < 5) {
    const topGenres = Object.keys(taste).filter(g => taste[g] > 0)
      .sort((a, b) => taste[b] - taste[a]).slice(0, 3);
    ['tv', 'movie'].forEach(mt => {
      if (onlyType && mt !== onlyType) return;
      const nameToId = {};
      Object.keys(genreNames[mt]).forEach(id => { nameToId[genreNames[mt][id]] = id; });
      const ids = topGenres.map(g => nameToId[g]).filter(Boolean);
      const params = { sort_by: 'popularity.desc', 'vote_count.gte': 200, page: 1 };
      if (ids.length) params.with_genres = ids.join('|');
      let data;
      try { data = tmdbGet_('/discover/' + mt, params); } catch (err) { return; }
      (data.results || []).forEach((r, i) => addCand(r, mt, 0.3 * (1 - i / 40), null));
    });
  }

  // 初步打分
  let list = Object.keys(cands).map(k => {
    const c = cands[k];
    const gs = c.genres.map(g => taste[g]).filter(v => v !== undefined);
    c.tasteScore = gs.length ? gs.reduce((a, b) => a + b, 0) / gs.length : 0;
    c.score = c.support + 0.6 * c.tasteScore + 0.1 * (c.voteAverage - 6.5);
    return c;
  }).sort((a, b) => b.score - a.score).slice(0, limit + 10);

  // 播放平台（台灣）＋平台加成
  list.forEach(c => {
    c.providers = [];
    try {
      const p = tmdbGet_('/' + c.mediaType + '/' + c.tmdbId + '/watch/providers', {});
      const tw = (p.results || {})[REC_REGION] || {};
      // 訂閱制優先，再加免費／含廣告的平台（不含租借、購買）
      c.providers = [].concat(tw.flatrate || [], tw.free || [], tw.ads || [])
        .map(x => x.provider_name).filter((n, i, a) => a.indexOf(n) === i);
    } catch (err) {}
    c.myProvider = c.providers.find(pv => myPlatforms.some(mp => recSamePlatform_(mp, pv))) || '';
    if (c.myProvider) c.score += 0.3;
  });
  list.sort((a, b) => b.score - a.score);
  list = list.slice(0, limit);

  // 理由
  list.forEach(c => {
    const reasons = [];
    c.seeds.sort((a, b) => b.w - a.w);
    const names = [];
    c.seeds.forEach(s => { if (names.indexOf(s.title) < 0) names.push(s.title); });
    if (names.length === 1 && c.seeds[0].times > 1) reasons.push('因為你重看過《' + names[0] + '》' + c.seeds[0].times + ' 次');
    else if (names.length === 1) reasons.push(c.seeds[0].rating >= 4
      ? '因為你給《' + names[0] + '》' + c.seeds[0].rating + ' 星'
      : '因為你看過《' + names[0] + '》');
    else if (names.length > 1) reasons.push('跟你看過的《' + names[0] + '》《' + names[1] + '》相似');
    const hiRated = c.genres.filter(g => (ratingTaste[g] || 0) > 0.3).sort((a, b) => ratingTaste[b] - ratingTaste[a]);
    const often = c.genres.filter(g => freq[g] > 0).sort((a, b) => watchCnt[b] - watchCnt[a]);
    if (hiRated.length) reasons.push('你常給「' + hiRated[0] + '」類高分');
    else if (often.length) reasons.push('你常看「' + often[0] + '」類（看過 ' + watchCnt[often[0]] + ' 部）');
    if (c.myProvider) reasons.push(c.myProvider + ' 上就有');
    else if (c.providers.length) reasons.push('可在 ' + c.providers.slice(0, 2).join('、') + ' 看');
    if (!reasons.length) reasons.push('近期熱門、評價不錯');
    c.reasons = reasons;
    c.score = Math.round(c.score * 100) / 100;
    delete c.support; delete c.seeds; delete c.tasteScore;
  });

  const wants = Object.keys(marks).filter(k => marks[k].kind === 'want').map(k => {
    const parts = k.split(':');
    return Object.assign({ tmdbId: Number(parts[1]), mediaType: parts[0], title: marks[k].title }, marks[k].item || {});
  });

  return { ok: true, items: list, wants: wants, basis: { seeds: seeds.length, rated: entries.filter(e => Number(e.rating) > 0).length } };
}

// 「網飛」「netflix」「Netflix Standard with Ads」都算同一個平台
function recSamePlatform_(a, b) {
  const norm = s => String(s).toLowerCase().replace(/\s+/g, '')
    .replace('網飛', 'netflix').replace('迪士尼', 'disney').replace('+', 'plus');
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  return x.indexOf(y) >= 0 || y.indexOf(x) >= 0 || x.slice(0, 5) === y.slice(0, 5);
}
