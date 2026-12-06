// 資料層：瀏覽器（localStorage）當本機快取，Google Apps Script 當同步後台。
// 每筆紀錄：
//   id          字串 UUID
//   tmdbId      數字或 null（之後用 TMDB 搜尋帶入）
//   mediaType   'tv' | 'movie'
//   title       片名
//   watchedAt   'YYYY-MM-DD'
//   platform    在哪裡看
//   rating      1–5（0 = 還沒評分）
//   genres      字串陣列（自己標的類型）
//   note        心得
//   posterPath  TMDB 海報路徑或 null
//   episodesWatched  看過幾集（劇；Netflix 匯入會自動填）或 null
//   totalEpisodes    TMDB 上的總集數（劇）或 null
//   status      'finished' 看完了 | 'watching' 還沒看完 | '' 不確定（電影預設 finished）
//   statusManual     true = 使用者手動設定的，不要自動覆蓋
//   timesWatched     看過幾次（預設 1，重看就加）
//   seasons     [{ n: 季數, watched: 看過幾集或 null, total: TMDB 這季總集數或 null }]
//   progress    { season, episode, episodeTitle } 看到哪裡（最後看的那集）或 null
//   createdAt / updatedAt  ISO 時間；deleted: true 代表已刪除（保留以便同步）
// 合併規則：同一 id 以 updatedAt 較新者為準。
const Store = (() => {
  const KEY = 'tvlog.entries.v1';
  const SETTINGS_KEY = 'tvlog.settings.v1';   // 會同步：tmdbApiKey 等
  const LOCAL_KEY = 'tvlog.local.v1';         // 只在這台：gasUrl、token、lastSyncAt
  const listeners = new Set();

  const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  let entries = read(KEY, []);
  let settings = read(SETTINGS_KEY, {});
  let local = read(LOCAL_KEY, {});

  const now = () => new Date().toISOString();
  const uid = () => (crypto.randomUUID && crypto.randomUUID()) ||
    Date.now().toString(36) + Math.random().toString(36).slice(2);

  function persist(quiet) {
    localStorage.setItem(KEY, JSON.stringify(entries));
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    localStorage.setItem(LOCAL_KEY, JSON.stringify(local));
    if (!quiet) listeners.forEach(fn => fn());
  }

  function normalize(e) {
    return {
      id: e.id, tmdbId: e.tmdbId ? Number(e.tmdbId) : null,
      mediaType: e.mediaType === 'movie' ? 'movie' : 'tv',
      title: String(e.title || '').trim(),
      watchedAt: e.watchedAt || '', platform: e.platform || '',
      rating: Math.max(0, Math.min(5, Number(e.rating) || 0)),
      genres: Array.isArray(e.genres) ? e.genres : [],
      note: e.note || '', posterPath: e.posterPath || null,
      seasons: Array.isArray(e.seasons) ? e.seasons.filter(s => s && s.n > 0).map(s => ({ n: +s.n, watched: s.watched > 0 ? +s.watched : null, total: s.total > 0 ? +s.total : null })).sort((a, b) => a.n - b.n) : [],
      progress: e.progress && (e.progress.season || e.progress.episode) ? { season: +e.progress.season || null, episode: +e.progress.episode || null, episodeTitle: String(e.progress.episodeTitle || '') } : null,
      timesWatched: e.timesWatched > 1 ? Math.floor(Number(e.timesWatched)) : 1,
      episodesWatched: e.episodesWatched > 0 ? Number(e.episodesWatched) : null,
      totalEpisodes: e.totalEpisodes > 0 ? Number(e.totalEpisodes) : null,
      status: ['finished', 'watching'].includes(e.status) ? e.status : (e.mediaType === 'movie' && !e.statusManual ? 'finished' : ''),
      ...(e.statusManual ? { statusManual: true } : {}),
      createdAt: e.createdAt || e.updatedAt || now(), updatedAt: e.updatedAt || now(),
      ...(e.deleted ? { deleted: true } : {}),
    };
  }

  function mergeList(incoming) {
    let added = 0, updated = 0;
    const byId = new Map(entries.map(e => [e.id, e]));
    for (const raw of incoming || []) {
      if (!raw || !raw.id || !raw.title) continue;
      const e = normalize(raw), cur = byId.get(e.id);
      if (!cur) { byId.set(e.id, e); if (!e.deleted) added++; }
      else if (e.updatedAt > cur.updatedAt) { byId.set(e.id, e); updated++; }
    }
    entries = [...byId.values()];
    return { added, updated };
  }

  function mergeSettings(s) {
    if (s && (s.updatedAt || '') > (settings.updatedAt || '')) settings = { ...s };
  }

  // ---- 呼叫 GAS ----
  async function api(action, params) {
    if (!local.gasUrl || !local.token) throw new Error('NO_GAS');
    // 用 text/plain 避免 CORS 預檢，GAS 才收得到
    const res = await fetch(local.gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ ...params, action, token: local.token }),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || '連線失敗');
    return data;
  }

  // ---- 同步 ----
  let syncing = null, timer = null;
  async function sync() {
    if (!local.gasUrl || !local.token) return { skipped: true };
    if (syncing) return syncing;
    syncing = (async () => {
      const data = await api('sync', { entries, settings });
      const r = mergeList(data.entries);
      mergeSettings(data.settings);
      local.lastSyncAt = now();
      persist();
      return r;
    })();
    try { return await syncing; } finally { syncing = null; }
  }
  function scheduleSync() {
    clearTimeout(timer);
    timer = setTimeout(() => sync().catch(err => Store.onError && Store.onError(err)), 800);
  }

  return {
    all() { return entries.filter(e => !e.deleted); },
    raw() { return entries.slice(); },
    get(id) { return entries.find(e => e.id === id && !e.deleted); },
    save(data) {
      const t = now();
      const i = data.id ? entries.findIndex(e => e.id === data.id) : -1;
      let e;
      if (i >= 0) e = entries[i] = normalize({ ...entries[i], ...data, updatedAt: t });
      else { e = normalize({ ...data, id: uid(), createdAt: t, updatedAt: t }); entries.push(e); }
      persist(); scheduleSync(); return e;
    },
    // 一次新增多筆（匯入用），只存一次、同步一次
    saveMany(list) {
      const t = now();
      const out = list.map(d => normalize({ ...d, id: uid(), createdAt: t, updatedAt: t }));
      entries.push(...out); persist(); scheduleSync(); return out;
    },
    remove(id) {
      const e = entries.find(x => x.id === id);
      if (e) { e.deleted = true; e.updatedAt = now(); persist(); scheduleSync(); }
    },
    // 全部標記為刪除（保留刪除標記，同步後其他裝置和試算表也會一起刪掉，不會被同步回來）
    // 依集數自動判斷看完了沒（使用者手動設定過的不動）
    // 看完 = 看到最後一季的最後一集，或看過的集數 >= 總集數
    autoStatus(e) {
      if (e.statusManual || e.mediaType !== 'tv') return null;
      const seasons = (e.seasons || []).filter(s => s.total);
      const lastS = seasons[seasons.length - 1], p = e.progress;
      if (lastS && p && p.season === lastS.n && p.episode && p.episode >= lastS.total) return 'finished';
      if (!e.episodesWatched || !e.totalEpisodes) return p && lastS ? 'watching' : null;
      return e.episodesWatched >= e.totalEpisodes ? 'finished' : 'watching';
    },
    // 合併兩份季資料：看過的集數取較大，總集數有就用
    mergeSeasons(a, b) {
      const m = new Map();
      for (const s of [...(a || []), ...(b || [])]) {
        const c = m.get(s.n) || { n: s.n, watched: null, total: null };
        if (s.watched && (!c.watched || s.watched > c.watched)) c.watched = s.watched;
        if (s.total) c.total = s.total;
        m.set(s.n, c);
      }
      return [...m.values()].sort((x, y) => x.n - y.n);
    },
    removeAll() {
      const t = now(); let n = 0;
      entries.forEach(e => { if (!e.deleted) { e.deleted = true; e.updatedAt = t; n++; } });
      local.posterTried = [];
      persist(); scheduleSync(); return n;
    },
    merge(incoming) { const r = mergeList(incoming); persist(); scheduleSync(); return r; },

    settings() { return { ...settings }; },
    setSettings(patch) { settings = { ...settings, ...patch, updatedAt: now() }; persist(); scheduleSync(); },
    local() { return { ...local }; },
    setLocal(patch) { local = { ...local, ...patch }; persist(true); },

    sync, api, onError: null,
    onChange(fn) { listeners.add(fn); },
  };
})();
