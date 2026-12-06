// 匯入 Netflix 觀看紀錄。支援兩種 CSV：
// 1) 帳號 → 個人檔案 → 觀看紀錄 → 「全部下載」：NetflixViewingHistory.csv，欄位 Title, Date
// 2) 帳號 → 「取得我的資訊」完整資料：CONTENT_INTERACTION/ViewingActivity.csv，
//    欄位 Profile Name, Start Time, Duration, Attributes, Title, Supplemental Video Type, …
// 同一部劇的各集合併成一筆（日期用最後看的那天），已經有的片名會跳過。
const Netflix = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function parseCSV(text) {
    text = text.replace(/^﻿/, '');
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(x => x.trim()));
  }

  const pad = n => String(n).padStart(2, '0');
  // 'YYYY/M/D'、'YYYY-MM-DD hh:mm:ss'（UTC）、'M/D/YY'、'D/M/YY'、'D.M.YY'
  function parseDate(s, dayFirst) {
    s = String(s || '').trim();
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
    if (m) {
      if (m[4] != null) { // 完整資料版是 UTC，轉成本地日期
        const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }
      return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
    }
    m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})$/);
    if (m) {
      let a = +m[1], b = +m[2], y = +m[3];
      if (y < 100) y += 2000;
      const [mo, d] = dayFirst ? [b, a] : [a, b];
      return `${y}-${pad(mo)}-${pad(d)}`;
    }
    return '';
  }

  // 判斷是不是影集的某一集：
  //  1) 「想見你: 第 1 季: 第 3 集」有季／集字樣 → 想見你（劇）
  //  2) 冒號分成 3 段以上 → 劇
  //  3) 「青春共體: 每集不同的標題」：同一個冒號前綴出現 2 次以上（不同集名）→ 劇
  //  其他（例如只出現一次的「沙丘：第二部」）→ 電影
  const EP = /(第\s*[\d一二三四五六七八九十百]+\s*[季集章話]|季|集數|限定影集|迷你影集|Season|Series|Episode|Chapter|Part\s*\d|Volume|Vol\.|Book\s*\d|Limited|Collection|シーズン|시즌)/i;
  const SEP = /\s*[:：]\s*/;
  // 季、集編號：「第 2 季」「Season 2」「第 3 集」「Episode 3」「(Episode 3)」；限定影集算第 1 季
  const ZH_NUM = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const toNum = s => /^\d+$/.test(s) ? +s : (s.length === 1 ? ZH_NUM[s] : s.startsWith('十') ? 10 + (ZH_NUM[s[1]] || 0) : (ZH_NUM[s[0]] || 0) * 10 + (ZH_NUM[s[2]] || 0)) || null;
  function seasonEpisode(raw) {
    const parts = raw.split(SEP).slice(1);
    let season = null, episode = null, episodeTitle = '';
    for (const p of parts) {
      let m;
      if (season == null && (m = p.match(/第\s*([\d一二三四五六七八九十]+)\s*季|Season\s*(\d+)|シーズン\s*(\d+)|시즌\s*(\d+)/i))) season = toNum(m[1] || m[2] || m[3] || m[4]);
      else if (season == null && /限定影集|迷你影集|Limited Series|Miniseries/i.test(p)) season = 1;
      if ((m = p.match(/第\s*([\d一二三四五六七八九十]+)\s*[集話章]|Episode\s*(\d+)|Chapter\s*(\d+)/i))) { episode = toNum(m[1] || m[2] || m[3]); }
    }
    const last = parts[parts.length - 1] || '';
    if (!/^(第\s*[\d一二三四五六七八九十]+\s*[集話季]|Season\s*\d+|Episode\s*\d+)$/i.test(last)) episodeTitle = last.replace(/\s*[（(](Episode|第)\s*\d+\s*[集)）]?\)?$/i, '').trim();
    return { season, episode, episodeTitle };
  }
  const partsOf = t => t.split(SEP).map(s => s.trim()).filter(Boolean);
  function splitTitle(t, prefixCount) {
    const parts = partsOf(t);
    if (parts.length >= 2) {
      if (parts.slice(1).some(p => EP.test(p))) return { title: parts[0], mediaType: 'tv' };
      if (parts.length >= 3) return { title: parts[0], mediaType: 'tv' };
      if (prefixCount && (prefixCount.get(parts[0].toLowerCase()) || 0) >= 2) return { title: parts[0], mediaType: 'tv' };
    }
    return { title: t.trim(), mediaType: 'movie' };
  }

  // 回傳 { profiles: [...], items: [{title, mediaType, watchedAt, first, count, profile}] }
  function parse(text) {
    const rows = parseCSV(text);
    if (!rows.length) throw new Error('檔案是空的');
    const head = rows[0].map(h => h.trim().toLowerCase());
    const iTitle = head.indexOf('title');
    if (iTitle < 0) throw new Error('看不懂這個檔案，要用 Netflix 下載的觀看紀錄 CSV');
    const iDate = head.indexOf('date') >= 0 ? head.indexOf('date') : head.indexOf('start time');
    const iProfile = head.indexOf('profile name');
    const iSupp = head.indexOf('supplemental video type');
    const iDur = head.indexOf('duration');
    const body = rows.slice(1);
    // 判斷日期是月/日還是日/月：只要有一個前段 > 12 就是日在前
    const dayFirst = iDate >= 0 && body.some(r => { const m = String(r[iDate]).match(/^(\d{1,2})[/.]/); return m && +m[1] > 12; });

    // 先算每個冒號前綴有幾個不同的完整片名
    const seen = new Map();
    for (const r of body) {
      const raw = (r[iTitle] || '').trim(), parts = partsOf(raw);
      if (parts.length < 2) continue;
      const k = parts[0].toLowerCase();
      if (!seen.has(k)) seen.set(k, new Set());
      seen.get(k).add(raw);
    }
    const prefixCount = new Map([...seen].map(([k, v]) => [k, v.size]));

    const groups = new Map(), profiles = new Set();
    for (const r of body) {
      const raw = (r[iTitle] || '').trim();
      if (!raw) continue;
      if (iSupp >= 0 && (r[iSupp] || '').trim()) continue; // 預告片、花絮
      if (iDur >= 0) { const d = (r[iDur] || '').split(':').map(Number); if (d.length === 3 && d[0] * 3600 + d[1] * 60 + d[2] < 120) continue; } // 看不到 2 分鐘的不算
      const profile = iProfile >= 0 ? (r[iProfile] || '').trim() : '';
      if (profile) profiles.add(profile);
      const { title, mediaType } = splitTitle(raw, prefixCount);
      const date = parseDate(r[iDate], dayFirst);
      const key = profile + '\u0000' + title.toLowerCase();
      const g = groups.get(key) || { title, mediaType, watchedAt: '', first: '', count: 0, profile, episodes: new Set(), bySeason: new Map(), last: null };
      if (!g.episodes.has(raw) && mediaType === 'tv') {
        const se = seasonEpisode(raw), n = se.season || 1;
        g.bySeason.set(n, (g.bySeason.get(n) || 0) + 1);
        // 最後看的那集：日期最新的；同一天取檔案裡較前面的（Netflix 由新到舊排）
        if (!g.last || (date && date > g.last.date)) g.last = { date, season: n, episode: se.episode, episodeTitle: se.episodeTitle };
      }
      g.episodes.add(raw);
      g.count = g.episodes.size;
      if (mediaType === 'tv') g.mediaType = 'tv';
      if (date && date > g.watchedAt) g.watchedAt = date;
      if (date && (!g.first || date < g.first)) g.first = date;
      groups.set(key, g);
    }
    const items = [...groups.values()].sort((a, b) => b.watchedAt.localeCompare(a.watchedAt));
    items.forEach(g => {
      g.seasons = [...g.bySeason].sort((a, b) => a[0] - b[0]).map(([n, watched]) => ({ n, watched, total: null }));
      g.progress = g.last ? { season: g.last.season, episode: g.last.episode, episodeTitle: g.last.episodeTitle } : null;
    });
    return { profiles: [...profiles], items };
  }

  // ---------- 介面 ----------
  let dlg, state;
  function ensureDialog() {
    if (dlg) return;
    const css = document.createElement('style');
    css.textContent = `
      #nfDialog .nf-list { max-height: 50vh; overflow-y: auto; border: 1px solid var(--line); border-radius: 10px; margin: 10px 0; }
      #nfDialog .nf-row { display: flex; gap: 10px; align-items: center; padding: 8px 10px; border-bottom: 1px solid var(--line); font-size: 15px; color: var(--text); margin: 0; }
      #nfDialog .nf-row:last-child { border-bottom: 0; }
      #nfDialog .nf-row input { width: 20px; height: 20px; flex: none; margin: 0; }
      #nfDialog .nf-row .sub { color: var(--muted); font-size: 13px; }
      #nfDialog .nf-row.dup { opacity: .5; }
      #nfDialog .nf-bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      #nfDialog .nf-bar select { width: auto; }
      #nfDialog .linkish { background: none; border: 0; color: var(--accent); padding: 4px 0; }`;
    document.head.appendChild(css);
    dlg = document.createElement('dialog');
    dlg.id = 'nfDialog';
    dlg.innerHTML = `
      <h2>匯入 Netflix 觀看紀錄</h2>
      <p class="muted small">在電腦版 Netflix：帳戶 → 個人檔案 → 觀看紀錄 → 頁面最下方「全部下載」，會得到 NetflixViewingHistory.csv，選那個檔案就好。</p>
      <label class="wide file-btn">選擇 CSV 檔<input id="nfFile" type="file" accept=".csv,text/csv" hidden></label>
      <div id="nfBody"></div>
      <div class="actions">
        <span class="spacer"></span>
        <button type="button" id="nfCancel">取消</button>
        <button type="button" id="nfGo" class="primary" disabled>匯入</button>
      </div>`;
    document.body.appendChild(dlg);
    dlg.querySelector('#nfCancel').onclick = () => dlg.close();
    dlg.querySelector('#nfFile').addEventListener('change', async ev => {
      const f = ev.target.files[0]; ev.target.value = '';
      if (!f) return;
      try { state = parse(await f.text()); state.profile = state.profiles[0] || ''; renderList(); }
      catch (err) { dlg.querySelector('#nfBody').innerHTML = `<p class="muted">${esc(err.message)}</p>`; dlg.querySelector('#nfGo').disabled = true; }
    });
    dlg.querySelector('#nfGo').onclick = doImport;
  }

  const existingTitles = () => new Set(Store.all().map(e => e.title.trim().toLowerCase()));
  // 之前匯入時被誤拆成很多筆的同一部劇（例如「青春共體: 某集標題」）
  function straysOf(item) {
    if (item.mediaType !== 'tv') return [];
    const pre = item.title.toLowerCase();
    return Store.all().filter(e => e.platform === 'Netflix' && e.title.toLowerCase() !== pre &&
      e.title.toLowerCase().startsWith(pre) && /^\s*[:：]/.test(e.title.slice(item.title.length)));
  }

  function renderList() {
    const have = existingTitles();
    const items = state.items.filter(i => !state.profile || i.profile === state.profile);
    const byTitle = new Map(Store.all().map(e => [e.title.trim().toLowerCase(), e]));
    items.forEach(i => {
      i.dup = have.has(i.title.toLowerCase()); i.strays = straysOf(i);
      // 已經記過的劇：如果這次集數比較多或日期比較新，就更新集數（重匯可以跟上追劇進度）
      const ex = i.dup ? byTitle.get(i.title.toLowerCase()) : null;
      i.update = ex && i.mediaType === 'tv' && (i.count > (ex.episodesWatched || 0) || i.watchedAt > ex.watchedAt || !ex.progress) ? ex : null;
      if (i.checked == null) i.checked = !i.dup || !!i.update;
    });
    const fix = items.filter(i => i.checked && i.strays.length).reduce((a, i) => a + i.strays.length, 0);
    state.view = items;
    const n = items.filter(i => i.checked).length;
    dlg.querySelector('#nfBody').innerHTML = `
      <div class="nf-bar">
        ${state.profiles.length > 1 ? `<select id="nfProfile" aria-label="個人檔案">${state.profiles.map(p => `<option ${p === state.profile ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select>` : ''}
        <span class="muted small">找到 ${items.length} 部，已選 ${n} 部${items.some(i => i.dup && !i.update) ? '（灰色的是已經記過的）' : ''}${items.some(i => i.update) ? `，其中 ${items.filter(i => i.update && i.checked).length} 部會更新看過的集數` : ''}${fix ? `。之前被拆開的 ${fix} 筆會合併回去` : ''}</span>
        <button type="button" class="linkish" id="nfAll">全選</button><button type="button" class="linkish" id="nfNone">全不選</button>
      </div>
      <div class="nf-list">${items.map((i, k) => `
        <label class="nf-row${i.dup && !i.update ? ' dup' : ''}"><input type="checkbox" data-k="${k}" ${i.checked ? 'checked' : ''}>
          <span><div>${esc(i.title)}</div><div class="sub">${i.mediaType === 'tv' ? `電視劇 · ${i.count} 集` : '電影'} · ${esc(i.watchedAt || '日期不明')}${i.strays.length ? ` · 合併之前拆開的 ${i.strays.length} 筆` : ''}${i.update ? ` · 更新集數（原本 ${i.update.episodesWatched || '?'} 集）` : ''}</div></span>
        </label>`).join('')}</div>
      <p class="muted small">匯入後評分是空的，可以之後再補；海報和類型會自動去 TMDB 找。</p>`;
    dlg.querySelector('#nfGo').disabled = !n;
    dlg.querySelector('#nfGo').textContent = n ? `匯入 ${n} 部` : '匯入';
    const sel = dlg.querySelector('#nfProfile');
    if (sel) sel.onchange = () => { state.profile = sel.value; renderList(); };
    dlg.querySelectorAll('.nf-list input').forEach(cb => cb.onchange = () => { state.view[+cb.dataset.k].checked = cb.checked; renderList(); });
    dlg.querySelector('#nfAll').onclick = () => { state.view.forEach(i => i.checked = true); renderList(); };
    dlg.querySelector('#nfNone').onclick = () => { state.view.forEach(i => i.checked = false); renderList(); };
  }

  function doImport() {
    const all = state.view.filter(i => i.checked);
    const ups = all.filter(i => i.update), pick = all.filter(i => !i.dup);
    const noteOf = () => ''; // 集數存在 episodesWatched，心得欄不再自動寫字
    ups.forEach(i => {
      const cur = Store.get(i.update.id); if (!cur) return;
      const userNotes = (cur.note || '').split('\n').filter(n => n && !n.startsWith('Netflix 匯入'));
      const ew = Math.max(i.count, cur.episodesWatched || 0);
      const patch = { id: cur.id, episodesWatched: ew, watchedAt: i.watchedAt > cur.watchedAt ? i.watchedAt : cur.watchedAt,
        seasons: Store.mergeSeasons(cur.seasons, i.seasons), progress: i.progress || cur.progress,
        note: [noteOf(i), ...userNotes].filter(Boolean).join('\n') };
      const st = Store.autoStatus({ ...cur, ...patch });
      if (st) patch.status = st;
      Store.save(patch);
    });
    const list = pick.map(i => {
      const old = i.strays || [];
      const userNotes = old.map(e => e.note).filter(n => n && !n.startsWith('Netflix 匯入'));
      return {
        title: i.title, mediaType: i.mediaType, watchedAt: i.watchedAt, platform: 'Netflix',
        episodesWatched: i.mediaType === 'tv' ? i.count : null,
        seasons: i.mediaType === 'tv' ? i.seasons : [], progress: i.mediaType === 'tv' ? i.progress : null,
        rating: Math.max(0, ...old.map(e => e.rating || 0)), genres: [],
        note: [noteOf(i), ...userNotes].filter(Boolean).join('\n'),
      };
    });
    pick.forEach(i => (i.strays || []).forEach(e => Store.remove(e.id)));
    Store.saveMany(list);
    dlg.close();
    if (window.TVLog) { TVLog.toast(`已匯入 ${list.length} 部${ups.length ? `、更新 ${ups.length} 部` : ''}，正在找海報、類型和總集數…`); TVLog.backfillPosters(); }
  }

  function open() { ensureDialog(); state = null; dlg.querySelector('#nfBody').innerHTML = ''; dlg.querySelector('#nfGo').disabled = true; dlg.showModal(); }

  return { parse, parseCSV, parseDate, splitTitle, seasonEpisode, open };
})();
