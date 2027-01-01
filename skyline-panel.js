/* SkyLine Panel for Loon：面板建私服账号，脚本接管渠道登录并重定向官方域名到自部署服务器 */
var GAME_ID = "ma75";
var SIGN_KEY = "lM8jwFDFbrbKABNJr3IAKZHyavfDQfHu";
var TARGET_HOST = "47.86.33.154:25565";
var TARGET = "http://" + TARGET_HOST;
var CURRENT_PHASE = "request";
function doneLocalResponse(status, headers, body) {
  const bodyStr = body === undefined || body === null ? "" : String(body);
  const h = {};
  const src = headers || {};
  for (const k in src) h[k] = src[k];
  let hasLen = false;
  for (const k in h) if (k.toLowerCase() === "content-length") hasLen = true;
  if (!hasLen) h["Content-Length"] = String(utf8Bytes(bodyStr).length);
  if (CURRENT_PHASE === "response") {
    $done({ status: Number(status) || 200, headers: h, body: bodyStr });
  } else {
    $done({ response: { status: Number(status) || 200, headers: h, body: bodyStr } });
  }
}

/* ================= 通用工具 ================= */

function nowMs() { return Date.now(); }

function randHex(n) {
  let s = "";
  const hex = "0123456789abcdef";
  for (let i = 0; i < n; i++) s += hex[Math.floor(Math.random() * 16)];
  return s;
}

function uuid() {
  const h = randHex(32);
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-4" + h.slice(13, 16) +
    "-" + "89ab"[Math.floor(Math.random() * 4)] + h.slice(17, 20) + "-" + h.slice(20);
}

function strictEncode(v) {
  return encodeURIComponent(String(v)).replace(/[!'()*]/g, function (c) {
    return "%" + c.charCodeAt(0).toString(16).toUpperCase();
  });
}

function qs(obj) {
  const parts = [];
  for (const k in obj) {
    if (obj[k] === undefined || obj[k] === null) continue;
    parts.push(strictEncode(k) + "=" + strictEncode(obj[k]));
  }
  return parts.join("&");
}

function parseQuery(str) {
  const out = {};
  if (!str) return out;
  String(str).replace(/^\?/, "").split("&").forEach(function (pair) {
    if (!pair) return;
    const i = pair.indexOf("=");
    const k = i < 0 ? pair : pair.slice(0, i);
    const v = i < 0 ? "" : pair.slice(i + 1);
    try { out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " ")); }
    catch (e) { out[k] = v; }
  });
  return out;
}

function safeJson(text, fallback) {
  try { return JSON.parse(text); } catch (e) { return fallback; }
}

var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64encode(str) {
  const bytes = utf8Bytes(String(str));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += B64[a >> 2];
    out += B64[((a & 3) << 4) | (b === undefined ? 0 : b >> 4)];
    out += b === undefined ? "=" : B64[((b & 15) << 2) | (c === undefined ? 0 : c >> 6)];
    out += c === undefined ? "=" : B64[c & 63];
  }
  return out;
}
function b64decode(str) {
  const clean = String(str).replace(/[^A-Za-z0-9+/=]/g, "");
  const bytes = [];
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64.indexOf(clean[i]), b = B64.indexOf(clean[i + 1]);
    const c = clean[i + 2] === "=" ? -1 : B64.indexOf(clean[i + 2]);
    const d = clean[i + 3] === "=" ? -1 : B64.indexOf(clean[i + 3]);
    bytes.push((a << 2) | (b >> 4));
    if (c >= 0) bytes.push(((b & 15) << 4) | (c >> 2));
    if (d >= 0) bytes.push(((c & 3) << 6) | d);
  }
  return utf8Decode(bytes);
}

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const lo = str.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00);
      bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return bytes;
}
function utf8Decode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length;) {
    const a = bytes[i++];
    if (a < 0x80) out += String.fromCharCode(a);
    else if ((a & 0xe0) === 0xc0) out += String.fromCharCode(((a & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if ((a & 0xf0) === 0xe0) {
      out += String.fromCharCode(((a & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f));
    } else {
      let code = ((a & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) |
        ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
      code -= 0x10000;
      out += String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
    }
  }
  return out;
}

function bytesToHex(bytes) {
  return bytes.map(function (b) { return (b < 16 ? "0" : "") + b.toString(16); }).join("");
}

/* ---- SHA-256 / HMAC-SHA256（纯 JS，uni_sauth 签名用） ---- */
var SHA256_K = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
function sha256Bytes(input) {
  const bytes = Array.isArray(input) ? input.slice() : utf8Bytes(String(input));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  // 长度高 32 位为 0（消息远小于 2^32 bit）
  bytes.push(0, 0, 0, 0,
    (bitLen >>> 24) & 0xff, (bitLen >>> 16) & 0xff, (bitLen >>> 8) & 0xff, bitLen & 0xff);
  let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const w = new Array(64);
  const rotr = function (x, n) { return (x >>> n) | (x << (32 - n)); };
  for (let off = 0; off < bytes.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) |
        (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a=h[0],b=h[1],c=h[2],d=h[3],e=h[4],f=h[5],g=h[6],hh=h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      hh=g; g=f; f=e; e=(d+t1)|0; d=c; c=b; b=a; a=(t1+t2)|0;
    }
    h = [(h[0]+a)|0,(h[1]+b)|0,(h[2]+c)|0,(h[3]+d)|0,
         (h[4]+e)|0,(h[5]+f)|0,(h[6]+g)|0,(h[7]+hh)|0];
  }
  const out = [];
  h.forEach(function (x) {
    out.push((x >>> 24) & 0xff, (x >>> 16) & 0xff, (x >>> 8) & 0xff, x & 0xff);
  });
  return out;
}
function sha256Hex(str) { return bytesToHex(sha256Bytes(str)); }
function hmacSha256Hex(key, msg) {
  let k = utf8Bytes(String(key));
  if (k.length > 64) k = sha256Bytes(k);
  while (k.length < 64) k.push(0);
  const ipad = k.map(function (b) { return b ^ 0x36; });
  const opad = k.map(function (b) { return b ^ 0x5c; });
  return bytesToHex(sha256Bytes(opad.concat(sha256Bytes(ipad.concat(utf8Bytes(String(msg)))))));
}

/* ---- MD5（纯 JS，B站等渠道签名用） ---- */
function md5Hex(str) {
  const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
             5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
             4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
             6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
  const K = [];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
  const bytes = utf8Bytes(String(str));
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 0; i < 4; i++) bytes.push((bitLen >>> (8 * i)) & 0xff);
  bytes.push(0, 0, 0, 0);
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  const rotl = function (x, n) { return (x << n) | (x >>> (32 - n)); };
  for (let off = 0; off < bytes.length; off += 64) {
    const M = [];
    for (let i = 0; i < 16; i++) {
      M[i] = bytes[off + i * 4] | (bytes[off + i * 4 + 1] << 8) |
        (bytes[off + i * 4 + 2] << 16) | (bytes[off + i * 4 + 3] << 24);
    }
    let A = a0, B = b0, C = c0, D = d0;
    for (let i = 0; i < 64; i++) {
      let F, g;
      if (i < 16) { F = (B & C) | (~B & D); g = i; }
      else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
      else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * i) % 16; }
      F = (F + A + K[i] + M[g]) | 0;
      A = D; D = C; C = B;
      B = (B + rotl(F, S[i])) | 0;
    }
    a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
  }
  const out = [];
  [a0, b0, c0, d0].forEach(function (x) {
    for (let i = 0; i < 4; i++) out.push((x >>> (8 * i)) & 0xff);
  });
  return bytesToHex(out);
}


/* ================= 状态 ================= */
var STORE_KEY = "skyline_panel_state";
function loadState() {
  try {
    var raw = $persistentStore.read(STORE_KEY);
    var s = raw ? safeJson(raw, null) : null;
    if (s && Array.isArray(s.accounts)) return s;
  } catch (e) {}
  return { accounts: [], activeId: "", pendingQr: null, diag: {} };
}
function saveState(s) {
  try { $persistentStore.write(JSON.stringify(s), STORE_KEY); } catch (e) {}
}
function diag(s, patch) {
  for (var k in patch) s.diag[k] = patch[k];
  s.diag.at = nowMs();
}
function activeAccount(s) {
  for (var i = 0; i < s.accounts.length; i++) {
    if (s.accounts[i].id === s.activeId) return s.accounts[i];
  }
  return null;
}
function newAccount(name) {
  var uid = String(1 + Math.floor(Math.random() * 9));
  for (var i = 0; i < 15; i++) uid += String(Math.floor(Math.random() * 10));
  return { id: "acc-" + randHex(8), name: name || "私服账号",
    uid: uid, token: "skyline-" + randHex(32), createdAt: nowMs() };
}
function bridgeUser(acc) {
  return { user: {
    id: acc.uid, token: acc.token, login_type: 1, login_channel: "netease",
    account: "skyline_private", client_username: acc.name,
    display_username: acc.name, nickname: acc.name, avatar: "",
    bind_user_id: "",
    client_data: b64encode(JSON.stringify({ display_username: acc.name })),
    need_aas: 0, need_mask: 0, realname_status: 2,
    realname_verify_status: 2, verify_status: 0, mobile_bind_status: 0,
    related_login_status: 0, detect_is_new_user: false, is_new: false
  }, ext_info: {} };
}
function jsonResponse(status, obj) {
  doneLocalResponse(status,
    { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store" }, JSON.stringify(obj));
}
function shortGameId(raw) {
  var s = String(raw || ""), idx = s.lastIndexOf("-");
  return idx >= 0 ? s.slice(idx + 1) : s;
}
function queryParam(urlInfo, key) {
  var q = parseQuery(urlInfo.query);
  return q[key] !== undefined ? String(q[key]) : "";
}
function mpayGameId(urlInfo) {
  return shortGameId(queryParam(urlInfo, "jf_game_id") ||
    queryParam(urlInfo, "game_id"));
}
function respStatus(resp) {
  if (!resp) return 0;
  if (resp.status !== undefined && resp.status !== null) return Number(resp.status);
  if (resp.statusCode !== undefined && resp.statusCode !== null) return Number(resp.statusCode);
  return 0;
}
function headerGet(headers, name) {
  if (!headers) return undefined;
  var lower = name.toLowerCase();
  for (var k in headers) if (k.toLowerCase() === lower) return headers[k];
  return undefined;
}

/* ================= 面板 ================= */
function panelHtml() {
  return "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">" +
  "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">" +
  "<title>SkyLine 私服</title><style>" +
  "body{margin:0;background:#000;color:#fff;font-family:-apple-system,sans-serif;padding:20px 16px 40px}" +
  "h1{font-size:22px;margin:8px 0 4px}.sub{color:#8a8a8e;font-size:13px;margin-bottom:20px}" +
  ".card{background:#1c1c1e;border-radius:14px;padding:16px;margin-bottom:12px}" +
  ".acc{display:flex;align-items:center;gap:10px;padding:12px 0;border-bottom:1px solid #2c2c2e}" +
  ".acc:last-child{border-bottom:none}.name{flex:1;font-size:16px}" +
  ".uid{color:#8a8a8e;font-size:12px;font-family:monospace}" +
  "button{background:#2c2c2e;color:#fff;border:none;border-radius:10px;padding:9px 16px;font-size:14px}" +
  "button.on{background:#30d158;color:#000;font-weight:600}button:disabled{opacity:.45}" +
  ".del{color:#ff453a;background:none;padding:9px 6px}" +
  "input{width:100%;box-sizing:border-box;background:#2c2c2e;border:none;border-radius:10px;color:#fff;padding:12px;font-size:15px;margin-bottom:10px}" +
  ".big{width:100%;padding:15px;font-size:16px;border-radius:12px;background:#30d158;color:#000;font-weight:600;margin-top:6px}" +
  ".ghost{width:100%;padding:13px;background:#1c1c1e;color:#30d158}" +
  "#msg{color:#8a8a8e;font-size:13px;text-align:center;margin-top:14px;min-height:18px}" +
  ".diag{color:#636366;font-size:12px;font-family:monospace;word-break:break-all}" +
  "</style></head><body>" +
  "<h1>SkyLine 私服</h1><div class=\"sub\">面板选好账号，打开游戏自动登录私服。关闭插件即恢复官方服。</div>" +
  "<div class=\"card\" id=\"list\">加载中</div>" +
  "<div class=\"card\"><input id=\"newname\" placeholder=\"新账号名字（可留空）\">" +
  "<button class=\"ghost\" onclick=\"createAcc()\">新建私服账号</button></div>" +
  "<button class=\"big\" onclick=\"openGame()\">打开游戏</button>" +
  "<button class=\"ghost\" style=\"margin-top:10px\" onclick=\"capture()\">捕获真实登录结构（诊断）</button>" +
  "<div id=\"msg\"></div><div class=\"card diag\" id=\"diag\"></div>" +
  "<script>" +
  "var API='/sky-multi-channel-login/skyline-api';" +
  "function msg(t){document.getElementById('msg').textContent=t}" +
  "function esc(s){return String(s).replace(/[&<>\"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]})}" +
  "function load(){fetch(API+'/state').then(function(r){return r.json()}).then(render).catch(function(){msg('面板接口没响应，确认 Loon 已开启且插件启用')})}" +
  "function render(s){var el=document.getElementById('list');" +
  "if(!s.accounts.length){el.innerHTML='还没有账号，先在下面新建一个';}" +
  "else{el.innerHTML=s.accounts.map(function(a){var on=a.id===s.activeId;" +
  "return '<div class=\"acc\"><div class=\"name\">'+esc(a.name)+'<div class=\"uid\">'+a.uid+'</div></div>'+" +
  "'<button class=\"'+(on?'on':'')+'\" '+(on?'disabled':'')+' onclick=\"enable(\\''+a.id+'\\')\">'+(on?'生效中':'启用')+'</button>'+" +
  "'<button class=\"del\" onclick=\"del(\\''+a.id+'\\')\">删除</button></div>'}).join('')}" +
  "document.getElementById('diag').textContent='诊断 '+JSON.stringify(s.diag||{})}" +
  "function post(p,b){return fetch(API+p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}).then(function(r){return r.json()})}" +
  "function createAcc(){var n=document.getElementById('newname').value.trim();post('/create',{name:n}).then(function(s){document.getElementById('newname').value='';render(s);msg('已新建并启用')})}" +
  "function enable(id){post('/enable',{id:id}).then(function(s){render(s);msg('已启用，打开游戏即可')})}" +
  "function del(id){if(!confirm('删除这个私服账号？游戏里的存档在服务器上，删了面板账号就找不回这个身份'))return;post('/delete',{id:id}).then(render)}" +
  "function capture(){post('/capture',{}).then(function(s){render(s);msg('捕获已开启：回游戏用真实账号登录一次，再回面板看诊断')})}" +
  "function openGame(){location.href='com.netease.sky://';setTimeout(function(){msg('没跳转就手动打开光遇')},1200)}" +
  "load();" +
  "</" + "script></body></html>";
}
function handlePanelApi(req, apiPath) {
  var s = loadState();
  var body = safeJson(req.body || "", {}) || {};
  if (apiPath === "/skyline-api/state") {
    jsonResponse(200, { accounts: s.accounts.map(publicAcc),
      activeId: s.activeId, diag: s.diag });
    return;
  }
  if (apiPath === "/skyline-api/create") {
    var acc = newAccount(String(body.name || "").slice(0, 24));
    s.accounts.push(acc); s.activeId = acc.id; saveState(s);
    jsonResponse(200, { accounts: s.accounts.map(publicAcc),
      activeId: s.activeId, diag: s.diag });
    return;
  }
  if (apiPath === "/skyline-api/enable") {
    for (var i = 0; i < s.accounts.length; i++) {
      if (s.accounts[i].id === body.id) s.activeId = body.id;
    }
    saveState(s);
    jsonResponse(200, { accounts: s.accounts.map(publicAcc),
      activeId: s.activeId, diag: s.diag });
    return;
  }
  if (apiPath === "/skyline-api/capture") {
    s.capture = true; s.activeId = ""; if (!s.diag || !s.diag.capture) s.diag = {}; saveState(s);
    jsonResponse(200, { accounts: s.accounts.map(publicAcc),
      activeId: s.activeId, diag: s.diag });
    return;
  }
  if (apiPath === "/skyline-api/delete") {
    s.accounts = s.accounts.filter(function (a) { return a.id !== body.id; });
    if (s.activeId === body.id) {
      s.activeId = s.accounts.length ? s.accounts[0].id : "";
    }
    saveState(s);
    jsonResponse(200, { accounts: s.accounts.map(publicAcc),
      activeId: s.activeId, diag: s.diag });
    return;
  }
  jsonResponse(404, { error: "unknown api" });
}
function publicAcc(a) {
  return { id: a.id, name: a.name, uid: a.uid };
}

/* ================= MPay 桥 ================= */
var BRIDGE_CODE_PREFIX = "skyline_qr_bridge_";
function handleLoginMethods(resp, rawGameId) {
  var s = loadState(), acc = activeAccount(s);
  diag(s, { stage: "login_methods", ready: !!acc }); saveState(s);
  if (shortGameId(rawGameId) !== GAME_ID || respStatus(resp) !== 200 ||
      !resp.body) { $done({}); return; }
  var data = safeJson(resp.body, null);
  if (!data || typeof data !== "object") { $done({}); return; }
  var entry = { type: 17, name: acc ? "SkyLine 私服秒登" : "扫码登录",
    login_url: "", icon_url: "", icon_url_large: "", text_color: "",
    hot: true };
  if (!Array.isArray(data.entrance) || !data.entrance.length ||
      !Array.isArray(data.entrance[0])) {
    data.entrance = [[entry]];
  } else {
    for (var i = 0; i < data.entrance.length; i++) {
      if (Array.isArray(data.entrance[i])) {
        data.entrance[i] = data.entrance[i].filter(function (it) {
          return !(it && Number(it.type) === 17);
        });
      }
    }
    if (acc) data.entrance[0].unshift(entry); else data.entrance[0].push(entry);
  }
  $done({ body: JSON.stringify(data) });
}
function handleConfig(resp, rawGameId) {
  if (shortGameId(rawGameId) !== GAME_ID || respStatus(resp) !== 200 ||
      !resp.body) { $done({}); return; }
  var data = safeJson(resp.body, null);
  var cfg = data && data.game && data.game.config;
  if (!cfg || typeof cfg !== "object") { $done({}); return; }
  cfg.qrcode_login_allow_third_party_channel = true;
  var modules = cfg.modules;
  if (modules && typeof modules === "object") {
    if (modules.login && typeof modules.login === "object") {
      modules.login.select_platform = true;
      modules.login.qrcode_select_platform = true;
    }
    var qr = modules["login.qrcode"] ||
      (modules.login && modules.login.qrcode);
    if (qr && typeof qr === "object") {
      qr.enabled = true; qr.allow_mobile = 1;
      qr.allow_third_party_channel = true;
      qr.allow_scan_mobile_qrcode = true;
      qr.only_allow_ios_scan = false;
    }
  }
  $done({ body: JSON.stringify(data) });
}
function handleCreateLoginRequest(req, urlInfo) {
  if (mpayGameId(urlInfo) !== GAME_ID) { $done({}); return; }
  var cv = queryParam(urlInfo, "cv");
  if (cv === "c3.15.0") { $done({}); return; }
  var base = req.url.split("?")[0];
  var parts = urlInfo.query ? urlInfo.query.split("&").filter(Boolean) : [];
  var replaced = false;
  for (var i = 0; i < parts.length; i++) {
    var eq = parts[i].indexOf("=");
    var k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
    if (k === "cv") { parts[i] = "cv=c3.15.0"; replaced = true; }
  }
  if (!replaced) parts.push("cv=c3.15.0");
  $done({ url: base + "?" + parts.join("&") });
}
function handleCreateLoginResponse(resp, urlInfo) {
  var s = loadState(), acc = activeAccount(s);
  if (mpayGameId(urlInfo) !== GAME_ID || respStatus(resp) !== 200 ||
      !resp.body) { $done({}); return; }
  var obj = safeJson(resp.body, null);
  if (!obj || typeof obj.uuid !== "string" || !obj.uuid) { $done({}); return; }
  if (!acc) { s.pendingQr = null; saveState(s); $done({}); return; }
  s.pendingQr = { uuid: obj.uuid, createdAt: nowMs(), confirmedAt: 0 };
  diag(s, { stage: "create_login", armed: true }); saveState(s);
  obj.query_interval = 1;
  obj.scanner_guide_text = "正在自动登录 SkyLine 私服 (" + acc.name + ")，无需扫码";
  $done({ body: JSON.stringify(obj) });
}
function handleQrQueryResponse(resp, urlInfo) {
  var s = loadState(), acc = activeAccount(s);
  var uuid = queryParam(urlInfo, "uuid");
  var p = s.pendingQr;
  if (!acc || !p || p.uuid !== uuid ||
      nowMs() - Number(p.createdAt || 0) >= 120000 ||
      respStatus(resp) !== 200 || !resp.body) { $done({}); return; }
  var obj = safeJson(resp.body, null);
  if (!obj || typeof obj !== "object") { $done({}); return; }
  delete obj.code; delete obj.reason;
  var qr = (obj.qrcode && typeof obj.qrcode === "object") ? obj.qrcode : {};
  qr.status = 2; qr.uuid = uuid; qr.valid = 1;
  obj.qrcode = qr;
  obj.login_info = { login_channel: "netease",
    code: BRIDGE_CODE_PREFIX + uuid };
  p.confirmedAt = nowMs(); s.pendingQr = p;
  diag(s, { stage: "qrcode_query", confirmed: true }); saveState(s);
  $done({ body: JSON.stringify(obj) });
}
function handleExchangeResponse(req, resp) {
  var s = loadState(), acc = activeAccount(s);
  var hit = String(req.url || "").indexOf(BRIDGE_CODE_PREFIX) >= 0 ||
    String(req.body || "").indexOf(BRIDGE_CODE_PREFIX) >= 0;
  var p = s.pendingQr;
  var confirmed = !!p && Number(p.confirmedAt || 0) > 0 &&
    nowMs() - Number(p.confirmedAt) <= 15000;
  if (!acc || (!hit && !confirmed)) { $done({}); return; }
  s.pendingQr = null;
  diag(s, { stage: "exchange", via: hit ? "plain" : "confirmed" });
  saveState(s);
  jsonResponse(200, bridgeUser(acc));
}
function handleUsersRequest(req, urlInfo) {
  var s = loadState(), acc = activeAccount(s);
  if (!acc) { $done({}); return; }
  var hay = urlInfo.path + "?" + (urlInfo.query || "") + " " +
    String(req.body || "");
  if (hay.indexOf(acc.uid) < 0 && hay.indexOf(acc.token) < 0) {
    $done({}); return;
  }
  diag(s, { stage: "users", path: urlInfo.path }); saveState(s);
  if (/realname|aas|anti/i.test(urlInfo.path)) {
    jsonResponse(200, { code: 0, status: 2, realname_status: 2,
      need_aas: 0, verify_status: 0, user: bridgeUser(acc).user });
  } else {
    jsonResponse(200, bridgeUser(acc));
  }
}

/* ================= uni_sauth 本地应答 ================= */
function fakeToken(len, seedStr) {
  var out = "";
  var i = 0;
  while (out.length < len) {
    out += sha256Hex(seedStr + ":" + i);
    i++;
  }
  return out.slice(0, len);
}
function handleUniSauthRequest(req) {
  var s = loadState();
  var acc = activeAccount(s);
  if (!acc) { $done({}); return; }
  var body = safeJson(req.body, {}) || {};
  var nowSec = Math.floor(nowMs() / 1000);
  var aid = "471321573";
  var udid = typeof body.udid === "string" && body.udid ? body.udid :
    (typeof body.sdk_udid === "string" && body.sdk_udid ? body.sdk_udid :
    fakeToken(8, acc.uid + "udid") + "-" + fakeToken(4, acc.uid + "u2") +
    "-4" + fakeToken(3, acc.uid + "u3") + "-a" + fakeToken(3, acc.uid + "u4") +
    "-" + fakeToken(12, acc.uid + "u5"));
  var chl = {
    gameid: GAME_ID, login_channel: "netease", sdkuid: acc.uid,
    aid: aid, udid: udid, timestamp: String(nowSec),
    sign: hmacSha256Hex(SIGN_KEY, GAME_ID + "netease" + acc.uid + aid +
      udid + String(nowSec))
  };
  var loginJson = {
    aid: aid, sdkuid: acc.uid,
    username: fakeToken(40, acc.uid + acc.token),
    server_time: nowSec,
    access_token: "", expires_in: "", refresh_token: "",
    refresh_expires_in: "",
    realname_msg: { realname_status: "1", is_adult: "1" },
    chl_sdk_json: chl,
    aas_version: "v3", config_enable_guardian: true,
    extra: { sdk_open_id: "", external_username: "", external_name: "",
      login_type: "", need_query_realname_guide: 0,
      initial_app_channel: "app_store", origin_login_channel: "",
      origin_sdkuid: "" },
    oauth2: { access_token: fakeToken(292, acc.token + "at"),
      refresh_token: fakeToken(303, acc.token + "rt") },
    region: ""
  };
  var outer = {
    code: 200, subcode: 0, status: "ok",
    aid: Number(aid) || 0, sdkuid: acc.uid, newtm: nowSec,
    unisdk_login_json: b64encode(JSON.stringify(loginJson)),
    data: { app_channel: "app_store", login_type: 7 },
    realname_msg: { oversea: false, id_hash: fakeToken(32, acc.uid + "id"),
      verify_status: 2, birthday: "", age_range: 3, update_guide: 1,
      age: 72, age_range_v2: 4 },
    aas_ban: { ban: -1, ban_msg: "" },
    first_login_platform: "ios", login_mode: "normal",
    universal_info: []
  };
  s.diag = { stage: "uni_sauth", at: nowMs(), account: acc.name };
  saveState(s);
  jsonResponse(200, outer);
}

function shapeOf(obj, depth) {
  depth = depth || 0;
  if (!obj || typeof obj !== "object") return typeof obj;
  if (Array.isArray(obj)) {
    return obj.length && depth < 3 ? [shapeOf(obj[0], depth + 1)] : "array";
  }
  var out = {};
  for (var k in obj) {
    var v = obj[k];
    if (v && typeof v === "object" && depth < 3) out[k] = shapeOf(v, depth + 1);
    else out[k] = Array.isArray(v) ? "array" : typeof v +
      (typeof v === "string" ? "(" + v.length + ")" : "");
  }
  return out;
}
function trimValues(v, depth) {
  if (typeof v === "string") return v.length > 80 ? v.slice(0, 80) + "...(" + v.length + ")" : v;
  if (!v || typeof v !== "object" || depth > 3) return v;
  if (Array.isArray(v)) return v.slice(0, 3).map(function (x) { return trimValues(x, depth + 1); });
  var out = {};
  for (var k in v) out[k] = trimValues(v[k], depth + 1);
  return out;
}
function handleSdkResponse(resp, urlInfo) {
  var s = loadState();
  if (!s.capture || !resp || !resp.body) { $done({}); return; }
  var body = safeJson(resp.body, null);
  var cap = s.diag && s.diag.capture ? s.diag.capture : {};
  var key = urlInfo.path.split("/").pop();
  cap[key] = { shape: shapeOf(body), values: trimValues(body, 0) };
  s.diag = { stage: "capture", at: nowMs(), capture: cap };
  saveState(s);
  $done({});
}
function handleUniSauthResponse(resp) {
  var s = loadState();
  if (!s.capture || !resp || !resp.body) { $done({}); return; }
  var body = safeJson(resp.body, null);
  var cap = { outer: shapeOf(body) };
  if (body && typeof body.unisdk_login_json === "string") {
    var lj = safeJson(b64decode(body.unisdk_login_json), null);
    cap.login = shapeOf(lj);
    if (lj && lj.props !== undefined) {
      cap.propsType = typeof lj.props;
      var props = typeof lj.props === "string" ? safeJson(lj.props, null) : lj.props;
      cap.props = shapeOf(props);
      if (props && typeof props.SAUTH_JSON === "string") {
        cap.sauth = shapeOf(safeJson(props.SAUTH_JSON, null));
      }
    }
  }
  cap.values = {
    status: body.status, aid: body.aid, subcode: body.subcode,
    first_login_platform: body.first_login_platform,
    login_mode: body.login_mode,
    data: body.data, realname_msg: body.realname_msg,
    aas_ban: body.aas_ban
  };
  if (body.unisdk_login_json) {
    var lj2 = safeJson(b64decode(body.unisdk_login_json), null);
    if (lj2) cap.values.login = {
      aid: lj2.aid, aas_version: lj2.aas_version,
      config_enable_guardian: lj2.config_enable_guardian,
      realname_msg: lj2.realname_msg, extra: lj2.extra,
      chl_gameid: lj2.chl_sdk_json && lj2.chl_sdk_json.gameid,
      chl_login_channel: lj2.chl_sdk_json && lj2.chl_sdk_json.login_channel
    };
  }
  s.diag = { stage: "capture", at: nowMs(), capture: cap };
  saveState(s);
  $done({});
}

/* ================= 官方域名重定向 ================= */
function handleRedirect(req) {
  var m = String(req.url).match(/^https?:\/\/[^\/]+(\/.*)?$/);
  var path = (m && m[1]) ? m[1] : "/";
  var headers = {}, src = req.headers || {};
  for (var k in src) {
    var lk = k.toLowerCase();
    if (lk === "host" || lk === ":authority") continue;
    headers[k] = src[k];
  }
  headers["Host"] = TARGET_HOST;
  var s = loadState();
  diag(s, { stage: "redirect", method: req.method, path: path.slice(0, 80) });
  saveState(s);
  $done({ url: TARGET + path, headers: headers });
}

/* ================= 分发 ================= */
function parseUrl(url) {
  var m = String(url).match(/^(https?):\/\/([^\/:?#]+)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (!m) return null;
  return { scheme: m[1], host: m[2], path: m[4] || "/",
    query: m[5] ? m[5].slice(1) : "" };
}
function main() {
  var req = typeof $request !== "undefined" ? $request : null;
  var resp = typeof $response !== "undefined" ? $response : null;
  if (!req || !req.url) { $done({}); return; }
  var urlInfo = parseUrl(req.url);
  if (!urlInfo) { $done({}); return; }
  var path = urlInfo.path;
  var isResp = !!resp;
  CURRENT_PHASE = isResp ? "response" : "request";

  if (urlInfo.host === "beisuye.github.io") {
    if (path === "/sky-multi-channel-login/skyline-panel" ||
        path === "/sky-multi-channel-login/skyline-panel/") {
      doneLocalResponse(200,
        { "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store" }, panelHtml());
      return;
    }
    if (path.indexOf("/sky-multi-channel-login/skyline-api/") === 0) {
      handlePanelApi(req, path.slice("/sky-multi-channel-login".length));
      return;
    }
    $done({}); return;
  }
  if (/\.radiance\.thatgamecompany\.com$/.test(urlInfo.host)) {
    if (!isResp) handleRedirect(req); else $done({});
    return;
  }
  if (urlInfo.host === "ma75.list.inner.netease.com") {
    if (isResp) handleSdkResponse(resp, urlInfo);
    else { var st2 = loadState(); diag(st2, { stage: "list_inner", path: path }); saveState(st2); $done({}); }
    return;
  }
  var sdkPath = path.match(/^\/[a-z0-9_]+\/sdk\/(check_enter|client_query_aas)$/);
  if (sdkPath) {
    if (isResp) { handleSdkResponse(resp, urlInfo); return; }
    var st = loadState();
    if (!activeAccount(st)) { $done({}); return; }
    diag(st, { stage: sdkPath[1] }); saveState(st);
    if (sdkPath[1] === "check_enter") {
      jsonResponse(200, { code: 200, subcode: 8,
        status: "adult no need to role_enter", msg: "", rm: "14",
        online_msg: null });
    } else {
      jsonResponse(200, { code: 200, subcode: 0, status: "ok", msg: "" });
    }
    return;
  }
  var sauth = path.match(/^\/([a-z0-9_]+)\/sdk\/uni_sauth$/);
  if (sauth && (urlInfo.host === "mgbsdk.matrix.netease.com" ||
      /^mgb-[a-z0-9_]+\.unisdk\.netease\.com$/.test(urlInfo.host))) {
    if (!isResp && sauth[1] === GAME_ID) handleUniSauthRequest(req);
    else if (isResp && sauth[1] === GAME_ID) handleUniSauthResponse(resp);
    else $done({});
    return;
  }
  if (urlInfo.host === "service.mkey.163.com") {
    var m = path.match(/^\/mpay\/games\/([^\/]+)\/login_methods$/);
    if (m) { if (isResp) handleLoginMethods(resp, m[1]); else $done({}); return; }
    m = path.match(/^\/mpay\/games\/([^\/]+)\/config$/);
    if (m) { if (isResp) handleConfig(resp, m[1]); else $done({}); return; }
    if (path === "/mpay/api/qrcode/create_login") {
      if (isResp) handleCreateLoginResponse(resp, urlInfo);
      else handleCreateLoginRequest(req, urlInfo);
      return;
    }
    if (path === "/mpay/api/qrcode/query") {
      if (isResp) handleQrQueryResponse(resp, urlInfo); else $done({});
      return;
    }
    if (path === "/mpay/api/users/login/qrcode/exchange_token") {
      if (!isResp) handleExchangeResponse(req, resp); else $done({});
      return;
    }
    if (path.indexOf("/mpay/api/users/") === 0) {
      if (!isResp) handleUsersRequest(req, urlInfo); else $done({});
      return;
    }
    $done({}); return;
  }
  $done({});
}
main();
