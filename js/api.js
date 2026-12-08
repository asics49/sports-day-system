/* =====================================================================
 * api.js — 與後端 (Google Apps Script) 溝通的共用函式
 * 重點：POST 一律用 text/plain 送出，避免觸發 CORS 預檢而失敗。
 * ===================================================================== */

function apiReady() {
  return CONFIG.API_URL && CONFIG.API_URL.indexOf("PASTE_YOUR") < 0;
}

// Apps Script 的回應要經過第二段轉址（script.googleusercontent.com/macros/echo）才拿得到，
// 實測約 1/10 會在這一段拿到 404「找不到網頁／無法開啟這個檔案」的 HTML——後端其實已經執行完，只是結果遺失。
// 這種情況丟 ApiLostResponse，讓呼叫端知道「動作可能已經完成」。
class ApiLostResponse extends Error {}

async function parseApiResponse(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ApiLostResponse("Google 伺服器這次沒有把結果傳回來（HTTP " + res.status + "，常見的暫時性問題）。");
  }
}

// 重送也不會造成重複或錯誤的動作，遇到結果遺失可以自動再送一次
// register：後端會略過已報名的項目（2026-10-12 起座號也統一比對，不會再因「08」vs「8」重複）；updatestudent 是「設定成」，重送結果一樣
const RETRY_SAFE_POST = ["login", "googlelogin", "submitscore", "deletescore", "deleteregbatch", "importreg", "register", "updatestudent", "submitprelim", "seteventprelim", "drawlane", "drawfinalall", "submitlineup", "submitintro", "submitstaffreg", "setintrounits"];

async function withRetry(fn, times) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!(e instanceof ApiLostResponse) && !(e instanceof TypeError)) throw e; // TypeError＝網路層 fetch 失敗
      if (i >= times) {
        if (e instanceof TypeError) throw new ApiLostResponse("連不到伺服器（" + e.message + "），請確認網路後再試。");
        throw e;
      }
      await new Promise(r => setTimeout(r, 800 * (i + 1)));
    }
  }
}

async function apiGet(action, params) {
  if (!apiReady()) throw new Error("尚未連線後端：請先在 js/config.js 填入 API_URL。");
  const url = new URL(CONFIG.API_URL);
  url.searchParams.set("action", action);
  Object.keys(params || {}).forEach(function (k) {
    if (params[k] !== undefined && params[k] !== null && params[k] !== "")
      url.searchParams.set(k, params[k]);
  });
  // 讀取一律可以重試
  const data = await withRetry(async () => parseApiResponse(await fetch(url.toString(), { method: "GET" })), 2);
  if (data.ok === false) throw new Error(data.error || "查詢失敗");
  return data;
}

async function apiPost(action, body) {
  if (!apiReady()) throw new Error("尚未連線後端：請先在 js/config.js 填入 API_URL。");
  const payload = Object.assign({ action: action }, body || {});
  const send = async () => parseApiResponse(await fetch(CONFIG.API_URL, {
    method: "POST",
    // 不設 application/json，用 text/plain 屬於「簡單請求」，不會被瀏覽器擋
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload),
  }));
  // Google 偶爾會把 POST 的內容弄丟、改跑 doGet，回 {ok:true, msg:"API 正常運作…"}——動作其實沒做，
  // 但 ok:true 會被當成成功。這種回應一律視為「結果遺失」。
  const sendChecked = async () => {
    const d = await send();
    if (d && (d.noop || /請帶 action 參數/.test(d.msg || ""))) throw new ApiLostResponse("Google 伺服器這次沒有收到送出的內容（常見的暫時性問題）。");
    return d;
  };
  // 新增公告/賽程/帳號這類動作重送會產生重複資料，不自動重試，交給呼叫端提示使用者確認
  const data = RETRY_SAFE_POST.indexOf(String(action).toLowerCase()) >= 0 ? await withRetry(sendChecked, 2) : await sendChecked();
  if (data.ok === false) throw new Error(data.error || "送出失敗");
  return data;
}

/* ---- 小工具 ---- */
function el(id) { return document.getElementById(id); }

// 班級統一成「6年10班」：老師會打 610、6年10班、六年十班、６年１０班……，存成不同字串會被當成不同班
function normalizeClassName(s) {
  s = String(s == null ? "" : s).replace(/\s/g, "").replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
  if (!s) return "";
  var m = s.match(/^([1-6])(\d{2})$/);
  if (m) return m[1] + "年" + Number(m[2]) + "班";
  m = s.match(/^([1-6一二三四五六])年級?([0-9一二三四五六七八九十]+)班?$/);
  if (m) {
    var g = zhNum(m[1]), c = zhNum(m[2]);
    if (g && c) return g + "年" + c + "班";
  }
  return s;
}
function zhNum(t) {
  if (/^\d+$/.test(t)) return Number(t);
  var d = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (t === "十") return 10;
  var m = t.match(/^([一二三四五六七八九])?十([一二三四五六七八九])?$/);
  if (m) return (m[1] ? d[m[1]] : 1) * 10 + (m[2] ? d[m[2]] : 0);
  return d[t] || 0;
}
// 座號統一成不含前導 0 的數字字串（「08」「８」→「8」），跟後端 normSeat 相同
function normalizeSeat(s) {
  s = String(s == null ? "" : s).replace(/\s/g, "").replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); });
  return /^\d+$/.test(s) ? String(Number(s)) : s;
}
// 不用報名的項目（大隊接力等，見 config.js noRegEvents）
// 預賽規則：60公尺、100公尺、400公尺接力各取前 8 名進決賽；1、2 年級大隊接力取前 4 名。回傳晉級人數（0＝沒有預賽規則）
function prelimQuota(e) {
  var n = String(e && e["名稱"]), g = String(e && e["組別"]);
  if (n === "60公尺" || n === "100公尺" || n === "400公尺接力") return 8;
  if (n === "大隊接力" && (g === "1年級" || g === "2年級")) return 4;
  return 0;
}
// 以「班」為單位的項目（接力）：預賽名單是班級，不是個人
function isTeamEvent(e) { return /接力/.test(String(e && e["名稱"])); }
// 公告排序：置頂的在最上面，其餘（以及置頂之間）依日期由新到舊；同一天依寫入順序，後寫入的在上面（後端有給 _i＝在試算表的列序）
function sortAnnouncements(list) {
  var t = function (a) { var d = new Date(a["日期"]).getTime(); return isNaN(d) ? 0 : d; };
  return (list || []).map(function (a, i) { return { a: a, i: i }; }).sort(function (x, y) {
    var p = (String(y.a["置頂"]) === "是") - (String(x.a["置頂"]) === "是");
    if (p) return p;
    return t(y.a) - t(x.a) || ((y.a._i != null && x.a._i != null) ? y.a._i - x.a._i : x.i - y.i);
  }).map(function (o) { return o.a; });
}
function isNoRegEvent(e) { return (CONFIG.noRegEvents || []).indexOf(String(e && e["名稱"])) >= 0; }
// 賽程的適用年級（回傳 [4,5,6] 這種陣列；null＝全校）：「4-6年級」「5、6年級」「6年級」；
// 年級欄空白時看項目名稱（如「6年級全員競賽」）。秩序冊與賽事行事曆頁共用。
function scheduleGrades(r) {
  var t = String(r["年級"] || "") || String(r["項目"] || "");
  var m = t.match(/([1-6])\s*[-~～－至]\s*([1-6])\s*年級/);
  if (m) { var a = []; for (var g = Number(m[1]); g <= Number(m[2]); g++) a.push(g); return a; }
  var list = (t.match(/[1-6](?=[^年]*年級)|[1-6](?=年級)/g) || []).map(Number);
  return list.length ? list.filter(function (x, i) { return list.indexOf(x) === i; }) : null;
}
function isStdClassName(s) { return /^[1-6]年\d{1,2}班$/.test(String(s)); }

// 登入回應的 perms 由後端依「授權」分頁算好（admin 一律全部）；後端寫入 API 也會再檢查一次
function hasPerm(auth, p) {
  return !!auth && (auth.role === "admin" || (auth.perms || []).indexOf(p) >= 0);
}
// 這個功能上線前登入的瀏覽器，存的 AUTH 沒有 perms（也可能沒有 grade），要求重登一次
function isStaleAuth(auth) {
  return !!(auth && auth.token && (!("perms" in auth) || !("grade" in auth)));
}

// 先整段跳脫再把網址換成超連結，所以內容裡的 HTML 不會被執行。
// 網址只比對 ASCII 字元，「請看https://x.com報名」這種黏著中文的寫法也能正確切開。
function linkify(s) {
  const t = String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
  return t.replace(/(?:https?:\/\/|www\.)[A-Za-z0-9\-._~:/?#\[\]@!$&()*+,;=%]+/g, function (m) {
    let url = m, tail = "";
    while (/[.,!?)\]]$/.test(url)) { tail = url.slice(-1) + tail; url = url.slice(0, -1); }
    const href = /^www\./.test(url) ? "https://" + url : url;
    return '<a href="' + href + '" target="_blank" rel="noopener noreferrer">' + url + "</a>" + tail;
  });
}

function toast(msg, type) {
  let box = el("toast");
  if (!box) {
    box = document.createElement("div");
    box.id = "toast";
    document.body.appendChild(box);
  }
  box.textContent = msg;
  box.className = "toast show " + (type || "");
  clearTimeout(window.__t);
  window.__t = setTimeout(function () { box.className = "toast"; }, 3800);
}

function setBusy(node, busy, text) {
  if (!node) return;
  node.disabled = busy;
  if (busy) { node.dataset.old = node.textContent; node.textContent = text || "處理中…"; }
  else if (node.dataset.old) node.textContent = node.dataset.old;
}

// 介紹詞單位清單：後端「介紹詞單位」分頁有設定就用它，沒有就用 config.js 的 introUnits／introNotes。
// 回傳 [{單位, 說明}]（依出場順序）
function introUnitList(res) {
  if (res && Array.isArray(res.units)) return res.units.map(u => ({ 單位: String(u["單位"]), 說明: String(u["說明"] || "") }));
  const notes = CONFIG.introNotes || {};
  return (CONFIG.introUnits || []).map(u => ({ 單位: u, 說明: notes[u] || "" }));
}
