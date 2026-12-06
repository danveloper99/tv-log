// 推薦功能（第一版）：右上角「推薦」按鈕 → 依觀看紀錄推薦的劇和電影。
// 自成一檔，只需要在 index.html 的 app.js 後面加 <script src="rec.js"></script>。
// 後端：GAS 的 action_recommend / action_recMark（gas/Recommend.gs）。
(() => {
  const POSTER = 'https://image.tmdb.org/t/p/w154';
  const TYPE_LABEL = { tv: '電視劇', movie: '電影' };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  // 各平台的搜尋網址（直接連到該平台搜這部片）；沒列到的平台改用 Google 搜「片名 平台」
  const PROVIDER_SEARCH = [
    [/netflix/i, q => 'https://www.netflix.com/search?q=' + q],
    [/disney/i, q => 'https://www.disneyplus.com/search?q=' + q],
    [/prime|amazon/i, q => 'https://www.primevideo.com/search/?phrase=' + q],
    [/apple/i, q => 'https://tv.apple.com/search?term=' + q],
    [/youtube/i, q => 'https://www.youtube.com/results?search_query=' + q],
  ];
  function providerUrl(name, title) {
    const q = encodeURIComponent(title);
    const hit = PROVIDER_SEARCH.find(([re]) => re.test(name));
    return hit ? hit[1](q) : 'https://www.google.com/search?q=' + encodeURIComponent(title + ' ' + name);
  }
  const shortName = n => String(n).replace(/\s*(Standard with Ads|Basic with Ads|with Ads)$/i, '');
  const state = { type: '', tab: 'rec', items: [], wants: [], loading: false, error: '' };

  // ---------- 樣式 ----------
  const css = document.createElement('style');
  css.textContent = `
  .rec-btn { background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 6px 14px; color: var(--text); font-size: 15px; margin-left: auto; margin-right: 4px; }
  #recDialog { width: min(720px, 100vw); max-width: 100vw; height: min(92vh, 100dvh); padding: 0; }
  #recDialog .rec-head { position: sticky; top: 0; background: var(--card); padding: 14px 16px 10px; border-bottom: 1px solid var(--line); z-index: 1; }
  #recDialog .rec-head h2 { display: flex; align-items: center; margin: 0 0 10px; }
  #recDialog .rec-head h2 .spacer { flex: 1; }
  #recDialog .rec-body { padding: 12px 16px 24px; }
  .rec-card { display: flex; gap: 12px; background: var(--bg); border-radius: var(--radius); padding: 10px; margin-bottom: 10px; }
  .rec-card img, .rec-card .noimg { width: 77px; height: 115px; border-radius: 8px; object-fit: cover; flex: none; background: var(--line); }
  .rec-card .info { flex: 1; min-width: 0; }
  .rec-card h3 { margin: 0; font-size: 17px; }
  .rec-card .meta { color: var(--muted); font-size: 13px; }
  .rec-card .why { margin: 6px 0; padding: 0; list-style: none; font-size: 14px; }
  .rec-card .why li::before { content: '・'; color: var(--accent); }
  .rec-card .ov { color: var(--muted); font-size: 13px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .rec-card .btns { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
  .rec-card .btns button { background: var(--card); border: 1px solid var(--line); border-radius: 999px; padding: 4px 12px; font-size: 14px; }
  .rec-card .btns .want.on { border-color: var(--accent); color: var(--accent); }
  .rec-card .go { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
  .rec-card .go a { border-radius: 999px; padding: 4px 12px; font-size: 14px; text-decoration: none; background: var(--accent); color: #fff; }
  .rec-card .go a.where { background: none; border: 1px solid var(--line); color: var(--muted); }
  .rec-empty { color: var(--muted); text-align: center; padding: 40px 10px; }
  `;
  document.head.appendChild(css);

  // ---------- DOM ----------
  const btn = document.createElement('button');
  btn.className = 'rec-btn'; btn.textContent = '推薦';
  const menuBtn = document.querySelector('#menuBtn');
  menuBtn.parentNode.insertBefore(btn, menuBtn);

  const dlg = document.createElement('dialog');
  dlg.id = 'recDialog';
  dlg.innerHTML = `
    <div class="rec-head">
      <h2>推薦給你 <span class="spacer"></span><button class="icon-btn" data-act="close" aria-label="關閉">✕</button></h2>
      <div class="chips" id="recTabs">
        <button data-tab="rec" class="chip on">推薦</button>
        <button data-tab="want" class="chip">想看清單</button>
        <span style="width:12px"></span>
        <button data-type="" class="chip on">全部</button>
        <button data-type="tv" class="chip">電視劇</button>
        <button data-type="movie" class="chip">電影</button>
      </div>
    </div>
    <div class="rec-body" id="recBody"></div>`;
  document.body.appendChild(dlg);
  const body = dlg.querySelector('#recBody');

  function toast(msg) {
    const t = document.querySelector('#toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2200);
  }

  const ERR = {
    NO_GAS: '還沒設定同步。請先到「⋯ → 同步設定」貼上 GAS 網址和密碼。',
    NO_TMDB_KEY: 'GAS 還沒設定 TMDB_API_KEY，請到 GAS 專案設定的指令碼屬性加上。',
  };

  function card(c, isWant) {
    const want = isWant || state.wants.some(w => w.tmdbId === c.tmdbId && w.mediaType === c.mediaType);
    const img = c.posterPath ? `<img loading="lazy" src="${POSTER}${esc(c.posterPath)}" alt="">` : '<div class="noimg"></div>';
    const meta = [TYPE_LABEL[c.mediaType], c.year, c.voteAverage ? `TMDB ${c.voteAverage}` : '', (c.genres || []).slice(0, 3).join('、')].filter(Boolean).join(' · ');
    const why = (c.reasons || []).map(r => `<li>${esc(r)}</li>`).join('');
    return `<article class="rec-card" data-key="${c.mediaType}:${c.tmdbId}">
      ${img}
      <div class="info">
        <h3>${esc(c.title)}</h3>
        <div class="meta">${esc(meta)}</div>
        ${why ? `<ul class="why">${why}</ul>` : ''}
        ${c.overview ? `<div class="ov">${esc(c.overview)}</div>` : ''}
        <div class="btns">
          <button class="want ${want ? 'on' : ''}" data-act="want">${want ? '✓ 想看' : '＋ 想看'}</button>
          <button data-act="seen">看過了</button>
          ${isWant ? '' : '<button data-act="skip">不感興趣</button>'}
        </div>
        <div class="go">${(c.providers || []).slice(0, 3).map(p =>
          `<a href="${esc(providerUrl(p, c.title))}" target="_blank" rel="noopener">▶ ${esc(shortName(p))}</a>`).join('')}
          <a class="where" href="https://www.themoviedb.org/${c.mediaType}/${c.tmdbId}/watch?locale=TW" target="_blank" rel="noopener">${(c.providers || []).length ? '其他平台' : '哪裡看？'}</a>
        </div>
      </div>
    </article>`;
  }

  function render() {
    dlg.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === state.tab));
    dlg.querySelectorAll('[data-type]').forEach(b => b.classList.toggle('on', b.dataset.type === state.type));
    if (state.loading) { body.innerHTML = '<p class="rec-empty">正在依你的紀錄找片…（第一次約 10 秒）</p>'; return; }
    if (state.error) { body.innerHTML = `<p class="rec-empty">${esc(ERR[state.error] || '推薦失敗：' + state.error)}</p>`; return; }
    if (state.tab === 'want') {
      const list = state.wants.filter(w => !state.type || w.mediaType === state.type);
      body.innerHTML = list.length ? list.map(w => card(w, true)).join('') : '<p class="rec-empty">還沒有想看的作品。在推薦裡按「＋ 想看」就會出現在這裡。</p>';
      return;
    }
    body.innerHTML = state.items.length ? state.items.map(c => card(c, false)).join('')
      : '<p class="rec-empty">還找不到推薦。多記幾部、打個分數（並用片名搜尋讓它對到 TMDB），推薦會更準。</p>';
  }

  async function load() {
    state.loading = true; state.error = ''; render();
    try {
      // 先同步，讓後端拿到最新紀錄
      await Store.sync().catch(() => {});
      const data = await Store.api('recommend', { mediaType: state.type, limit: 20 });
      state.items = data.items || []; state.wants = data.wants || [];
    } catch (err) {
      state.error = String(err.message || err);
    } finally {
      state.loading = false; render();
    }
  }

  function find(key) {
    const [mt, id] = key.split(':');
    return state.items.find(c => c.mediaType === mt && String(c.tmdbId) === id)
      || state.wants.find(c => c.mediaType === mt && String(c.tmdbId) === id);
  }

  function slim(c) {
    return { title: c.title, year: c.year, posterPath: c.posterPath, genres: c.genres, overview: c.overview, voteAverage: c.voteAverage, reasons: c.reasons, providers: c.providers || [] };
  }

  async function mark(c, kind) {
    try { await Store.api('recMark', { tmdbId: c.tmdbId, mediaType: c.mediaType, kind, title: c.title, item: slim(c) }); }
    catch (err) { toast('沒存到：' + (ERR[err.message] || err.message)); throw err; }
  }

  body.addEventListener('click', async ev => {
    const b = ev.target.closest('[data-act]'); if (!b) return;
    const el = b.closest('.rec-card'); const c = el && find(el.dataset.key); if (!c) return;
    const act = b.dataset.act;
    if (act === 'want') {
      const on = state.wants.some(w => w.tmdbId === c.tmdbId && w.mediaType === c.mediaType);
      await mark(c, on ? 'clear' : 'want');
      if (on) state.wants = state.wants.filter(w => !(w.tmdbId === c.tmdbId && w.mediaType === c.mediaType));
      else state.wants.unshift({ tmdbId: c.tmdbId, mediaType: c.mediaType, ...slim(c) });
      toast(on ? '已移出想看清單' : '已加入想看清單');
    } else if (act === 'skip') {
      await mark(c, 'skip');
      state.items = state.items.filter(x => x !== c);
      toast('之後不會再推薦這部');
    } else if (act === 'seen') {
      Store.save({ title: c.title, mediaType: c.mediaType, tmdbId: c.tmdbId, posterPath: c.posterPath, genres: c.genres || [], watchedAt: today(), rating: 0, platform: '', note: '' });
      // 已經在想看清單的話，順手移掉
      if (state.wants.some(w => w.tmdbId === c.tmdbId && w.mediaType === c.mediaType)) {
        mark(c, 'clear').catch(() => {});
        state.wants = state.wants.filter(w => !(w.tmdbId === c.tmdbId && w.mediaType === c.mediaType));
      }
      state.items = state.items.filter(x => x !== c);
      toast('已加到紀錄，回清單點它補上評分和平台');
    }
    render();
  });

  dlg.addEventListener('click', ev => {
    if (ev.target.closest('[data-act="close"]')) { dlg.close(); return; }
    const t = ev.target.closest('[data-tab]');
    if (t) { state.tab = t.dataset.tab; render(); return; }
    const ty = ev.target.closest('[data-type]');
    if (ty && ty.closest('#recTabs')) { state.type = ty.dataset.type; if (state.tab === 'rec') load(); else render(); }
  });

  btn.addEventListener('click', () => { dlg.showModal(); load(); });
})();
