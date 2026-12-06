(() => {
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const TYPE_LABEL = { tv: '電視劇', movie: '電影' };
  const DEFAULT_PLATFORMS = ['Netflix', 'Disney+', 'Max', 'Apple TV+', 'Prime Video', 'friDay影音', 'LINE TV', 'myVideo', 'KKTV', 'Catchplay+', '愛奇藝', 'YouTube', '第四台', '電影院', '飛機上'];

  const state = { type: '', q: '', sort: 'date' };
  const POSTER = 'https://image.tmdb.org/t/p/w92';
  const POSTER_LIST = 'https://image.tmdb.org/t/p/w154';

  // ---------- 每個彈跳視窗右上角都有固定的 X ----------
  const origShowModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () {
    if (!this.querySelector(':scope > .dlg-x') && !this.querySelector('[data-act=close]')) {
      const x = document.createElement('button');
      x.type = 'button'; x.className = 'dlg-x'; x.setAttribute('aria-label', '關閉'); x.textContent = '✕';
      x.addEventListener('click', () => this.close());
      this.insertBefore(x, this.firstChild);
    }
    return origShowModal.call(this);
  };

  // ---------- toast ----------
  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ---------- render ----------
  function stars(n) {
    if (!n) return '<span class="muted small">未評分</span>';
    return `<span class="rstars" aria-label="${n} 星">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`;
  }

  function statusTag(e) {
    return progressTag(e) + (e.timesWatched > 1 ? `<span class="stag times">看了 ${e.timesWatched} 次</span>` : '');
  }
  // 「第 2 季第 3 集」；只有一季時省略季
  function whereText(e) {
    const p = e.progress; if (!p) return '';
    const multi = (e.seasons || []).length > 1 || (e.seasons || []).some(s => s.n > 1) || (p.season && p.season > 1);
    const s = multi && p.season ? `第 ${p.season} 季` : '';
    const ep = p.episode ? `第 ${p.episode} 集` : (p.episodeTitle ? `「${p.episodeTitle}」` : '');
    return s + ep;
  }
  function progressTag(e) {
    const ns = (e.seasons || []).filter(s => s.total).length;
    const ep = e.episodesWatched ? (e.totalEpisodes ? `${e.episodesWatched}/${e.totalEpisodes} 集` : `看了 ${e.episodesWatched} 集`) : '';
    const where = whereText(e);
    if (e.status === 'finished') return `<span class="stag finished">看完了${e.mediaType === 'tv' ? (ns > 1 ? ` · 共 ${ns} 季` : ep ? ' · ' + ep : '') : ''}</span>`;
    if (e.status === 'watching') return `<span class="stag watching">${where ? '看到' + where : '還沒看完'}${ns > 1 ? ` · 共 ${ns} 季` : ep ? ' · ' + ep : ''}</span>`;
    if (where) return `<span class="stag">看到${where}</span>`;
    if (ep) return `<span class="stag">${ep}</span>`;
    return e.mediaType === 'tv' && e.totalEpisodes ? `<span class="stag">共 ${e.totalEpisodes} 集</span>` : '';
  }

  function coverHtml(e) {
    if (e.posterPath) return `<img class="poster" loading="lazy" alt="" src="${POSTER_LIST}${esc(e.posterPath)}">`;
    let h = 0; for (const ch of e.title) h = (h * 31 + ch.codePointAt(0)) % 360;
    return `<span class="poster cover" aria-hidden="true" style="background:linear-gradient(160deg,hsl(${h} 45% 48%),hsl(${(h + 40) % 360} 50% 30%))">${esc([...e.title][0] || '?')}</span>`;
  }

  function render() {
    const all = Store.all();
    // stats
    const year = String(new Date().getFullYear());
    const rated = all.filter(e => e.rating);
    const avg = rated.length ? (rated.reduce((a, e) => a + e.rating, 0) / rated.length).toFixed(1) : '–';
    $('#stats').innerHTML = `
      <div class="stat"><b>${all.length}</b><span>總共看過</span></div>
      <div class="stat"><b>${all.filter(e => (e.watchedAt || '').startsWith(year)).length}</b><span>${year} 年</span></div>
      <div class="stat"><b>${avg}</b><span>平均評分</span></div>`;

    // filter + sort
    const q = state.q.trim().toLowerCase();
    let list = all.filter(e => (!state.type || (state.type === 'watching' ? e.status === 'watching' : e.mediaType === state.type)) &&
      (!q || [e.title, e.platform, e.note, ...(e.genres || [])].join(' ').toLowerCase().includes(q)));
    if (state.sort === 'rating') list.sort((a, b) => b.rating - a.rating || b.watchedAt.localeCompare(a.watchedAt));
    else if (state.sort === 'title') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
    else list.sort((a, b) => b.watchedAt.localeCompare(a.watchedAt) || b.updatedAt.localeCompare(a.updatedAt));

    const el = $('#list');
    if (!all.length) {
      el.innerHTML = `<div class="empty"><b>🎬</b>還沒有紀錄。按右下角 ＋ 加入第一部看過的劇或電影。</div>`;
      return;
    }
    if (!list.length) { el.innerHTML = `<div class="empty">找不到符合的紀錄。</div>`; return; }

    let html = '', lastMonth = null;
    for (const e of list) {
      if (state.sort === 'date') {
        const m = (e.watchedAt || '').slice(0, 7);
        if (m !== lastMonth) { html += `<div class="month">${m ? m.replace('-', ' 年 ') + ' 月' : '未填日期'}</div>`; lastMonth = m; }
      }
      html += `<button class="item" data-id="${esc(e.id)}">
        ${coverHtml(e)}
        <span class="main">
          <div class="title"><span class="badge ${e.mediaType}">${TYPE_LABEL[e.mediaType]}</span>${esc(e.title)}</div>
          <div class="meta">${stars(e.rating)} · ${esc(e.watchedAt)}${e.platform ? ' · ' + esc(e.platform) : ''}${statusTag(e)}</div>
          ${e.genres && e.genres.length ? `<div class="tags">${e.genres.map(g => `<span class="tag">${esc(g)}</span>`).join('')}</div>` : ''}
          ${e.note ? `<div class="note">${esc(e.note)}</div>` : ''}
        </span>
      </button>`;
    }
    el.innerHTML = html;
  }

  function refreshDatalists() {
    const all = Store.all();
    const used = [...new Set(all.map(e => e.platform).filter(Boolean))];
    const platforms = [...used, ...DEFAULT_PLATFORMS.filter(p => !used.includes(p))];
    $('#whereList').innerHTML = platforms.map(p => `<option value="${esc(p)}">`).join('');
    const genres = [...new Set(all.flatMap(e => e.genres || []))];
    $('#genreList').innerHTML = genres.map(g => `<option value="${esc(g)}">`).join('');
  }

  // ---------- editor ----------
  const form = $('#form'), editor = $('#editor');
  let editingId = null;
  let tmdb = null; // 目前選定的 TMDB 片 { tmdbId, posterPath, title, year, mediaType }

  function setRating(n) {
    form.elements.rating.value = n;
    document.querySelectorAll('#starInput button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) <= n));
  }
  $('#starInput').addEventListener('click', ev => {
    const b = ev.target.closest('button'); if (!b) return;
    const v = Number(b.dataset.v);
    setRating(Number(form.elements.rating.value) === v ? 0 : v); // 再點一次同一顆可清除
  });

  function openEditor(id) {
    editingId = id || null;
    const e = id ? Store.get(id) : null;
    form.reset();
    $('#formTitle').textContent = e ? '編輯紀錄' : '新增紀錄';
    form.elements.title.value = e ? e.title : '';
    form.querySelector(`input[name=mediaType][value=${e ? e.mediaType : 'tv'}]`).checked = true;
    form.elements.watchedAt.value = e ? e.watchedAt : today();
    form.elements.platform.value = e ? e.platform : '';
    form.elements.genres.value = e ? (e.genres || []).join(', ') : '';
    form.elements.note.value = e ? e.note : '';
    form.elements.timesWatched.value = e ? e.timesWatched || 1 : 1;
    form.elements.progSeason.value = e && e.progress && e.progress.season ? e.progress.season : '';
    form.elements.progEpisode.value = e && e.progress && e.progress.episode ? e.progress.episode : '';
    editingSeasons = e ? e.seasons || [] : [];
    renderSeasons();
    form.elements.episodesWatched.value = e && e.episodesWatched ? e.episodesWatched : '';
    form.elements.totalEpisodes.value = e && e.totalEpisodes ? e.totalEpisodes : '';
    form.querySelector(`input[name=status][value=${e && e.statusManual ? e.status || 'auto' : 'auto'}]`).checked = true;
    syncTypeClass();
    setRating(e ? e.rating : 0);
    setPicked(e && e.tmdbId ? { tmdbId: e.tmdbId, posterPath: e.posterPath, title: e.title, mediaType: e.mediaType } : null);
    hideSuggest();
    checkSeen();
    $('#deleteBtn').hidden = !e;
    refreshDatalists();
    editor.showModal();
    if (!e) form.elements.title.focus();
  }

  form.addEventListener('submit', ev => {
    ev.preventDefault();
    const title = form.elements.title.value.trim();
    if (!title) { form.elements.title.focus(); return; }
    Store.save({
      ...(editingId ? { id: editingId } : {}),
      title,
      mediaType: form.querySelector('input[name=mediaType]:checked').value,
      watchedAt: form.elements.watchedAt.value,
      platform: form.elements.platform.value.trim(),
      rating: Number(form.elements.rating.value),
      genres: form.elements.genres.value.split(/[,，、]/).map(s => s.trim()).filter(Boolean),
      note: form.elements.note.value.trim(),
      tmdbId: tmdb ? tmdb.tmdbId : null,
      posterPath: tmdb ? tmdb.posterPath : null,
      ...statusFields(),
      timesWatched: Math.max(1, Math.floor(Number(form.elements.timesWatched.value) || 1)),
    });
    backfillEpisodes();
    editor.close();
    toast(editingId ? '已更新' : '已新增');
  });
  $('#cancelBtn').onclick = () => editor.close();

  $('#timesMinus').onclick = () => { const f = form.elements.timesWatched; f.value = Math.max(1, (Number(f.value) || 1) - 1); };
  $('#timesPlus').onclick = () => { const f = form.elements.timesWatched; f.value = (Number(f.value) || 1) + 1; };

  let editingSeasons = [];
  function renderSeasons() {
    const box = $('#seasonList');
    const ss = editingSeasons;
    if (!ss.length) { box.hidden = true; box.innerHTML = ''; return; }
    const ps = Number(form.elements.progSeason.value) || null, pe = Number(form.elements.progEpisode.value) || null;
    box.hidden = false;
    box.innerHTML = ss.map(s => {
      const done = s.total && ((s.watched && s.watched >= s.total) || (ps && (s.n < ps || (s.n === ps && pe && pe >= s.total))));
      const here = ps === s.n;
      return `<div class="srow${done ? ' done' : ''}${here ? ' here' : ''}">
        <span>第 ${s.n} 季</span>
        <span class="muted">${s.watched ? `看過 ${s.watched} 集` : ''}${s.watched && s.total ? ' / ' : ''}${s.total ? `共 ${s.total} 集` : ''}</span>
        <span class="mark">${done ? '✓' : here ? '看到這裡' : ''}</span></div>`;
    }).join('');
  }
  form.elements.progSeason.addEventListener('input', renderSeasons);
  form.elements.progEpisode.addEventListener('input', renderSeasons);

  function syncTypeClass() {
    form.classList.toggle('is-movie', form.querySelector('input[name=mediaType]:checked').value === 'movie');
  }
  form.querySelectorAll('input[name=mediaType]').forEach(r => r.addEventListener('change', syncTypeClass));

  // 表單的集數／看完了沒 → 資料欄位
  function statusFields() {
    const mediaType = form.querySelector('input[name=mediaType]:checked').value;
    const pick = form.querySelector('input[name=status]:checked').value;
    const ew = mediaType === 'tv' ? Number(form.elements.episodesWatched.value) || null : null;
    const te = mediaType === 'tv' ? Number(form.elements.totalEpisodes.value) || null : null;
    const ps = mediaType === 'tv' ? Number(form.elements.progSeason.value) || null : null;
    const pe = mediaType === 'tv' ? Number(form.elements.progEpisode.value) || null : null;
    const cur = editingId ? Store.get(editingId) : null;
    const keepTitle = cur && cur.progress && cur.progress.season === ps && cur.progress.episode === pe ? cur.progress.episodeTitle : '';
    const f = { episodesWatched: ew, totalEpisodes: te, statusManual: pick !== 'auto',
      progress: ps || pe ? { season: ps || 1, episode: pe, episodeTitle: keepTitle } : null };
    if (pick !== 'auto') f.status = pick;
    else if (mediaType === 'movie') f.status = 'finished';
    else f.status = Store.autoStatus({ mediaType, episodesWatched: ew, totalEpisodes: te, progress: f.progress, seasons: cur ? cur.seasons : [] }) || '';
    return f;
  }

  // ---------- 片名搜尋（TMDB，經由 GAS） ----------
  const sg = $('#suggest');
  let sgTimer, sgSeq = 0, sgResults = [];
  function hideSuggest() { sg.hidden = true; sg.innerHTML = ''; }
  function setPicked(p) {
    tmdb = p;
    const el = $('#picked');
    if (!p) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = `${p.posterPath ? `<img class="poster" alt="" src="${POSTER}${esc(p.posterPath)}">` : ''}
      <span>已對應 TMDB：${esc(p.title)}${p.year ? '（' + esc(p.year) + '）' : ''}</span>
      <button type="button" class="x" aria-label="取消對應">×</button>`;
    el.querySelector('.x').onclick = () => setPicked(null);
  }
  // 新增時如果這部已經記過，提醒並可直接記成「再看一次」
  function findSeen() {
    if (editingId) return null;
    const t = form.elements.title.value.trim().toLowerCase();
    return Store.all().find(e => (tmdb && e.tmdbId && e.tmdbId === tmdb.tmdbId) || (t && e.title.trim().toLowerCase() === t)) || null;
  }
  function checkSeen() {
    const box = $('#seenBefore'), e = findSeen();
    if (!e) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = `你看過了：${esc(e.title)}（${esc(e.watchedAt || '日期不明')}${e.timesWatched > 1 ? `，已看 ${e.timesWatched} 次` : ''}）
      <div class="seen-actions"><button type="button" class="go" data-act="again">記成再看一次</button><button type="button" data-act="open">打開那筆</button></div>`;
    box.querySelector('[data-act=again]').onclick = () => {
      editor.close(); openEditor(e.id);
      form.elements.timesWatched.value = (e.timesWatched || 1) + 1;
      form.elements.watchedAt.value = today();
      toast('已改成第 ' + ((e.timesWatched || 1) + 1) + ' 次，日期改成今天，確認後按儲存');
    };
    box.querySelector('[data-act=open]').onclick = () => { editor.close(); openEditor(e.id); };
  }

  form.elements.title.addEventListener('input', () => {
    checkSeen();
    const q = form.elements.title.value.trim();
    if (tmdb && q !== tmdb.title) setPicked(null);
    clearTimeout(sgTimer);
    if (q.length < 1 || !Store.local().gasUrl) { hideSuggest(); return; }
    sgTimer = setTimeout(async () => {
      const seq = ++sgSeq;
      sg.hidden = false; sg.innerHTML = '<div class="msg">搜尋中…</div>';
      try {
        const { results } = await Store.api('tmdbSearch', { query: q });
        if (seq !== sgSeq) return;
        sgResults = results;
        sg.innerHTML = results.length ? results.map((r, i) => `<button type="button" data-i="${i}">
            ${r.posterPath ? `<img class="poster" loading="lazy" alt="" src="${POSTER}${esc(r.posterPath)}">` : '<span class="poster"></span>'}
            <span class="sg-main"><div class="sg-title">${esc(r.title)}</div>
            <div class="sg-sub">${TYPE_LABEL[r.mediaType]}${r.year ? ' · ' + esc(r.year) : ''}${r.originalTitle && r.originalTitle !== r.title ? ' · ' + esc(r.originalTitle) : ''}</div>
            <div class="sg-sub">${esc(r.genres.join('、'))}</div></span></button>`).join('')
          : '<div class="msg">找不到，可以直接手動填。</div>';
      } catch (err) {
        if (seq !== sgSeq) return;
        sg.innerHTML = `<div class="msg">${err.message === 'NO_TMDB_KEY' ? '還沒設定 TMDB 金鑰，類型請先手動填。' : '搜尋失敗，可以直接手動填。'}</div>`;
      }
    }, 400);
  });
  sg.addEventListener('click', ev => {
    const b = ev.target.closest('button[data-i]'); if (!b) return;
    const r = sgResults[Number(b.dataset.i)];
    form.elements.title.value = r.title;
    form.querySelector(`input[name=mediaType][value=${r.mediaType}]`).checked = true;
    const cur = form.elements.genres.value.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
    form.elements.genres.value = [...new Set([...r.genres, ...cur])].join(', ');
    setPicked({ tmdbId: r.tmdbId, posterPath: r.posterPath, title: r.title, year: r.year, mediaType: r.mediaType });
    form.elements.totalEpisodes.value = '';
    syncTypeClass();
    hideSuggest();
    checkSeen();
  });
  form.elements.title.addEventListener('keydown', ev => { if (ev.key === 'Escape' && !sg.hidden) { ev.preventDefault(); hideSuggest(); } });
  $('#deleteBtn').onclick = () => {
    const e = Store.get(editingId);
    if (e && confirm(`刪除「${e.title}」？`)) { Store.remove(editingId); editor.close(); toast('已刪除'); }
  };

  $('#addBtn').onclick = () => openEditor();
  $('#topBtn').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
  $('#list').addEventListener('click', ev => { const b = ev.target.closest('.item'); if (b) openEditor(b.dataset.id); });

  // ---------- filters ----------
  $('#search').addEventListener('input', ev => { state.q = ev.target.value; render(); });
  $('#sort').addEventListener('change', ev => { state.sort = ev.target.value; render(); });
  $('#typeChips').addEventListener('click', ev => {
    const b = ev.target.closest('.chip'); if (!b) return;
    state.type = b.dataset.type;
    document.querySelectorAll('#typeChips .chip').forEach(c => c.classList.toggle('on', c === b));
    render();
  });

  // ---------- menu: sync / export / import ----------
  function syncStatusText() {
    const l = Store.local();
    if (!l.gasUrl) return '還沒設定同步，資料只存在這個瀏覽器。';
    return l.lastSyncAt ? `已設定同步。上次同步：${new Date(l.lastSyncAt).toLocaleString('zh-TW')}` : '已設定同步，還沒成功同步過。';
  }
  $('#menuBtn').onclick = () => { $('#syncStatus').textContent = syncStatusText(); $('#menu').showModal(); };
  $('#closeMenu').onclick = () => $('#menu').close();

  async function doSync(showToast) {
    try {
      const r = await Store.sync();
      if (r.skipped) { if (showToast) toast('請先到「同步設定」填網址'); return; }
      if (showToast) toast(r.added || r.updated ? `同步完成：新增 ${r.added}、更新 ${r.updated}` : '同步完成');
    } catch (err) {
      toast('同步失敗：' + err.message);
    }
    $('#syncStatus').textContent = syncStatusText();
  }
  Store.onError = err => toast('同步失敗：' + err.message);
  $('#syncNowBtn').onclick = () => doSync(true);

  const settings = $('#settings'), sform = $('#settingsForm');
  $('#settingsBtn').onclick = () => {
    const l = Store.local();
    sform.elements.gasUrl.value = l.gasUrl || ''; sform.elements.token.value = l.token || '';
    settings.showModal();
  };
  $('#settingsCancel').onclick = () => settings.close();
  sform.addEventListener('submit', ev => {
    ev.preventDefault();
    Store.setLocal({ gasUrl: sform.elements.gasUrl.value.trim(), token: sform.elements.token.value.trim() });
    settings.close();
    doSync(true).then(backfillPosters);
  });

  $('#exportBtn').onclick = () => {
    const data = { app: 'tvlog', version: 1, exportedAt: new Date().toISOString(), entries: Store.raw() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `追劇紀錄備份-${today()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('已匯出');
  };
  $('#importFile').addEventListener('change', async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const list = Array.isArray(data) ? data : data.entries;
      if (!Array.isArray(list)) throw new Error('格式不對');
      const r = Store.merge(list);
      toast(`匯入完成：新增 ${r.added}、更新 ${r.updated}`);
      $('#menu').close();
    } catch (err) { toast('匯入失敗：' + err.message); }
    ev.target.value = '';
  });

  // ---------- 幫沒有海報的舊紀錄補海報 ----------
  // 用片名查 TMDB，取第一個同類型（劇／電影）的結果。每筆只試一次，存在這台裝置。
  let backfilling = false, again = false;
  async function backfillPosters() {
    if (!Store.local().gasUrl) return;
    if (backfilling) { again = true; return; }
    const tried = new Set(Store.local().posterTried || []);
    const todo = Store.all().filter(e => !e.posterPath && !e.tmdbId && !tried.has(e.id));
    if (!todo.length) { backfillEpisodes(); return; }
    backfilling = true;
    try {
      for (const e of todo) {
        tried.add(e.id);
        try {
          const { results } = await Store.api('tmdbSearch', { query: e.title });
          // 先找同類型的；找不到時，片名完全一樣的也算（並修正劇／電影）
          const r = results.find(x => x.mediaType === e.mediaType && x.posterPath) ||
            results.find(x => x.posterPath && x.title === e.title);
          const cur = Store.get(e.id);
          if (r && cur && !cur.posterPath) {
            Store.save({ id: e.id, tmdbId: r.tmdbId, mediaType: r.mediaType, posterPath: r.posterPath, genres: cur.genres.length ? cur.genres : r.genres });
          }
        } catch (err) {
          if (err.message === 'NO_TMDB_KEY') break;
        }
      }
    } finally {
      Store.setLocal({ posterTried: [...tried] });
      backfilling = false;
      if (again) { again = false; backfillPosters(); }
      else backfillEpisodes();
    }
  }

  $('#deleteAllBtn').onclick = async () => {
    const n = Store.all().length;
    if (!n) { toast('目前沒有紀錄'); return; }
    if (!confirm(`確定要刪除全部 ${n} 筆紀錄嗎？\n手機、電腦和 Google 試算表都會一起刪除。`)) return;
    Store.removeAll();
    $('#menu').close();
    toast(`已刪除 ${n} 筆`);
    await doSync(false);
  };
  // ---------- 向 TMDB 查總集數，判斷看完了沒 ----------
  // 舊版匯入只把集數寫在心得裡（「Netflix 匯入：看了 N 集」），把它搬到 episodesWatched，並把這行自動字眼從心得刪掉；
  // 已有集數和總集數但還沒判斷的，補上看完了沒
  function migrateEpisodes() {
    for (const e of Store.all()) {
      if (e.mediaType !== 'tv') continue;
      const patch = {};
      if (!e.episodesWatched) { const m = (e.note || '').match(/Netflix 匯入：看了 (\d+) 集/); if (m) patch.episodesWatched = +m[1]; }
      if (/^Netflix 匯入/m.test(e.note || '')) patch.note = e.note.split('\n').filter(l => !l.startsWith('Netflix 匯入')).join('\n').trim();
      const st = Store.autoStatus({ ...e, ...patch });
      if (st && st !== e.status) patch.status = st;
      if (Object.keys(patch).length) Store.save({ id: e.id, ...patch });
    }
  }

  let epBusy = false, epAgain = false;
  async function backfillEpisodes() {
    if (!Store.local().gasUrl) return;
    if (epBusy) { epAgain = true; return; }
    migrateEpisodes();
    const tried = new Set(Store.local().epTried2 || []);
    const todo = Store.all().filter(e => e.mediaType === 'tv' && e.tmdbId && (!e.totalEpisodes || !e.seasons.some(s => s.total)) && !tried.has(e.id));
    if (!todo.length) return;
    epBusy = true;
    try {
      for (let i = 0; i < todo.length; i += 20) {
        const chunk = todo.slice(i, i + 20);
        let results;
        try { ({ results } = await Store.api('tmdbDetails', { items: chunk.map(e => ({ tmdbId: e.tmdbId, mediaType: 'tv' })) })); }
        catch (err) { break; } // GAS 還沒更新或沒有 key：下次再試
        const byId = new Map(results.filter(r => r.totalEpisodes).map(r => [r.tmdbId, r]));
        chunk.forEach(e => tried.add(e.id));
        for (const e of chunk) {
          const r = byId.get(e.tmdbId), cur = Store.get(e.id);
          if (!r || !cur) continue;
          const patch = { totalEpisodes: r.totalEpisodes,
            seasons: Store.mergeSeasons(cur.seasons, (r.seasonList || []).map(s => ({ n: s.n, total: s.total }))) };
          const st = Store.autoStatus({ ...cur, ...patch });
          Store.save({ id: e.id, ...patch, ...(st ? { status: st } : {}) });
        }
      }
    } finally {
      Store.setLocal({ epTried2: [...tried] });
      epBusy = false;
      if (epAgain) { epAgain = false; backfillEpisodes(); }
    }
  }

  $('#netflixBtn').onclick = () => { $('#menu').close(); Netflix.open(); };
  window.TVLog = { toast, backfillPosters, backfillEpisodes };

  // ---------- start ----------
  Store.onChange(render);
  render();
  doSync(false).then(backfillPosters);
  // 從背景回到前景時（例如手機切回來）再同步一次
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') doSync(false); });
})();
