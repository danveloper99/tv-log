/**
 * 追劇紀錄：Google Apps Script 同步後台
 *
 * 路由：所有請求都是 POST，body 為 JSON 字串（Content-Type: text/plain），格式
 *   { action: '<名稱>', token: '<APP_TOKEN>', ...參數 }
 * 回傳一律 JSON：{ ok: true, ... } 或 { ok: false, error: '...' }
 * 新增功能：在任一 .gs 檔定義 function action_<名稱>(req)，例如 Search.gs 的 action_search，
 * 不用改這個檔。
 *
 * 指令碼屬性（專案設定 > 指令碼屬性）：
 *   APP_TOKEN     自訂一串長密碼，網頁設定頁要填同一串
 *   SHEET_ID      （選填）要用的試算表 ID；不填就用這個指令碼綁定的試算表
 *   TMDB_API_KEY  TMDB 的 API Key（v3）或 API 讀取存取權杖，搜尋片名和推薦用
 */

const ACTIONS = {
  ping: () => ({ ok: true, time: new Date().toISOString() }),
  sync: syncAction,
};

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); }
  catch (err) { return json_({ ok: false, error: 'bad json' }); }
  const token = PropertiesService.getScriptProperties().getProperty('APP_TOKEN');
  if (!token || req.token !== token) return json_({ ok: false, error: '密碼不對' });
  const fn = ACTIONS[req.action] || globalThis['action_' + req.action];
  if (!fn) return json_({ ok: false, error: '未知的 action: ' + req.action });
  try { return json_(fn(req)); }
  catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
}

function doGet() {
  return json_({ ok: true, app: 'tvlog' });
}

/* ---------- sync ---------- */
// 工作表「entries」：id | updatedAt | deleted | title | json
// 工作表「settings」：key | value（存 settings 物件的 JSON，在 A1/B1）
function syncAction(req) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sh = sheet_('entries', ['id', 'updatedAt', 'deleted', 'title', 'json']);
    const values = sh.getDataRange().getValues();
    const rowById = {};
    const server = {};
    for (let r = 1; r < values.length; r++) {
      const id = values[r][0];
      if (!id) continue;
      rowById[id] = r + 1;
      try { server[id] = JSON.parse(values[r][4]); } catch (err) {}
    }

    const toAppend = [];
    (req.entries || []).forEach(e => {
      if (!e || !e.id || !e.updatedAt) return;
      const cur = server[e.id];
      if (cur && String(cur.updatedAt) >= String(e.updatedAt)) return;
      server[e.id] = e;
      const row = [e.id, e.updatedAt, e.deleted ? true : false, e.title || '', JSON.stringify(e)];
      if (rowById[e.id]) sh.getRange(rowById[e.id], 1, 1, 5).setValues([row]);
      else toAppend.push(row);
    });
    if (toAppend.length) sh.getRange(sh.getLastRow() + 1, 1, toAppend.length, 5).setValues(toAppend);

    // settings
    const ss = sheet_('settings', ['settings']);
    let settings = {};
    try { settings = JSON.parse(ss.getRange(2, 1).getValue() || '{}'); } catch (err) {}
    if (req.settings && String(req.settings.updatedAt || '') > String(settings.updatedAt || '')) {
      settings = req.settings;
      ss.getRange(2, 1).setValue(JSON.stringify(settings));
    }

    return { ok: true, entries: Object.keys(server).map(k => server[k]), settings: settings };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- helpers ---------- */
function spreadsheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

function sheet_(name, header) {
  const ss = spreadsheet_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
