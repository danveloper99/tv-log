/**
 * TMDB 共用層（搜尋片名、類型對照；推薦功能 Recommend.gs 也用這裡的函式）。
 * 需要指令碼屬性 TMDB_API_KEY：v3 API Key，或較長的「API 讀取存取權杖」都可以。
 *
 *   tmdbGet_(path, params)     GET https://api.themoviedb.org/3{path}，預設 language=zh-TW，快取 6 小時，失敗 throw
 *   tmdbGenres_(mediaType)     'movie' | 'tv' → { id: '中文類型名' }
 *   action_tmdbSearch(req)     前端：{ action: 'tmdbSearch', token, query }
 *   action_tmdbDetails(req)    前端：{ action: 'tmdbDetails', token, items: [{ tmdbId, mediaType }] }（最多 25 筆）
 *                              回 { ok, results: [{ tmdbId, mediaType, totalEpisodes, seasons, inProduction,
 *                                    seasonList: [{ n, total, name }] }] }（不含第 0 季特別篇）
 *
 * 沒設定 key 時，action 會回 { ok:false, error:'NO_TMDB_KEY' }。
 */
const TMDB_CACHE_SEC = 21600;
// TMDB 的電視類型有些沒有中文翻譯，這裡補上
const TMDB_GENRE_ZH = {
  'Action & Adventure': '動作冒險', 'Sci-Fi & Fantasy': '科幻奇幻', 'War & Politics': '戰爭政治',
  'Kids': '兒童', 'News': '新聞', 'Reality': '實境', 'Soap': '肥皂劇', 'Talk': '談話節目',
};

function tmdbKey_() {
  const key = PropertiesService.getScriptProperties().getProperty('TMDB_API_KEY');
  if (!key) throw new Error('NO_TMDB_KEY');
  return key;
}

function tmdbGet_(path, params) {
  const key = tmdbKey_();
  const p = Object.assign({ language: 'zh-TW' }, params || {});
  const qs = Object.keys(p).sort().map(k => k + '=' + encodeURIComponent(p[k])).join('&');
  const cacheKey = 'tmdb:' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, path + '?' + qs));
  const cache = CacheService.getScriptCache();
  const hit = cache.get(cacheKey);
  if (hit) return JSON.parse(hit);

  const useBearer = key.length > 40;
  const url = 'https://api.themoviedb.org/3' + path + '?' + qs + (useBearer ? '' : '&api_key=' + encodeURIComponent(key));
  const res = UrlFetchApp.fetch(url, {
    muteHttpExceptions: true,
    headers: useBearer ? { Authorization: 'Bearer ' + key } : {},
  });
  const code = res.getResponseCode();
  if (code !== 200) throw new Error('TMDB_' + code);
  const text = res.getContentText();
  if (text.length < 90000) cache.put(cacheKey, text, TMDB_CACHE_SEC); // CacheService 單筆上限 100KB
  return JSON.parse(text);
}

function tmdbGenres_(mediaType) {
  const out = {};
  (tmdbGet_('/genre/' + (mediaType === 'movie' ? 'movie' : 'tv') + '/list').genres || [])
    .forEach(g => { out[g.id] = TMDB_GENRE_ZH[g.name] || g.name; });
  return out;
}

function action_tmdbSearch(req) {
  const q = String(req.query || '').trim();
  if (!q) return { ok: true, results: [] };
  try {
    const data = tmdbGet_('/search/multi', { query: q, include_adult: 'false' });
    const g = { movie: tmdbGenres_('movie'), tv: tmdbGenres_('tv') };
    const results = (data.results || [])
      .filter(r => r.media_type === 'movie' || r.media_type === 'tv')
      .slice(0, 8)
      .map(r => ({
        tmdbId: r.id,
        mediaType: r.media_type,
        title: r.title || r.name,
        originalTitle: r.original_title || r.original_name,
        year: String(r.release_date || r.first_air_date || '').slice(0, 4),
        posterPath: r.poster_path || null,
        genres: (r.genre_ids || []).map(id => g[r.media_type][id]).filter(Boolean),
        overview: r.overview || '',
      }));
    return { ok: true, results: results };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}

// 查劇的總集數（判斷看完了沒用）。電影不用查。
function action_tmdbDetails(req) {
  try {
    const items = (req.items || []).filter(i => i && i.tmdbId && i.mediaType === 'tv').slice(0, 25);
    const results = items.map(i => {
      try {
        const d = tmdbGet_('/tv/' + Number(i.tmdbId));
        return { tmdbId: Number(i.tmdbId), mediaType: 'tv', totalEpisodes: d.number_of_episodes || null,
          seasons: d.number_of_seasons || null, inProduction: !!d.in_production,
          seasonList: (d.seasons || []).filter(s => s.season_number > 0 && s.episode_count > 0)
            .map(s => ({ n: s.season_number, total: s.episode_count, name: s.name || '' })) };
      } catch (err) {
        if (String(err.message) === 'NO_TMDB_KEY') throw err;
        return { tmdbId: Number(i.tmdbId), mediaType: 'tv', error: String(err.message || err) };
      }
    });
    return { ok: true, results: results };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
}
