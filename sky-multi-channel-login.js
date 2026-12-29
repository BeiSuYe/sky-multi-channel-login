/*
 * Sky Multi-Channel Login — 光遇全渠道登入器（自研净室重写版）
 * 形态：Stash / Loon / Shadowrocket / ProxyPin 四平台共用单文件脚本（平台适配层见下）。
 * 控制台入口 https://beisuye.github.io/sky-multi-channel-login/
 * （唯一入口，GitHub Pages 同域托管面板与更新文件）
 * 只做《光·遇》(ma75)：iOS 官服 / 安卓官服 / 华为 / 荣耀 / vivo / B站 /
 * 4399 / 九游 UC / 233乐园 / 应用宝(微信/QQ)。
 * 机制依据 SPEC.md 记录的协议事实自行实现；未真机验证的细节在代码中标注 TODO。
 * 凭证只保存在本机代理 App 持久化存储（明文 JSON，四平台各自独立、不互通），
 * 不外发任何第三方服务器。
 */
"use strict";

var VERSION = "1.8.0";
var BUILD = "1.8.0-r6"; // 小修构建标识，面板自检显示，确认是否拉到新脚本
var GAME_ID = "ma75";
var SIGN_KEY = "lM8jwFDFbrbKABNJr3IAKZHyavfDQfHu"; // 光遇 UniSDK 签名密钥（协议事实，见 SPEC 6.1）
var APP_SCHEME = "com.netease.mpay.2jfepsztqu7vc0fg";
var STORE_KEY = "sky_multi_channel_login";
var PLAN_KEY = "sky_multi_channel_login_plan_" + GAME_ID;
var DIAG_KEY = "sky_multi_channel_login_diag";
var EXCH_KEY = "sky_multi_channel_login_bridge_exch";
var PREPARED_KEY = "sky_multi_channel_login_prepared_" + GAME_ID;
var PANEL_PATHS = ["/sky-multi-channel-login"];
var MITM_HOSTS = ["mgbsdk.matrix.netease.com", "beisuye.github.io",
  "mgb-g37.unisdk.netease.com", "service.mkey.163.com", "m.4399api.com",
  "joint.vivo.com.cn"];

/* ================= 平台适配层（Stash / Loon / Shadowrocket / ProxyPin） =================
   前三平台脚本 API 同源（$persistentStore/$httpClient/$notification/$done/
   $request/$response），核心登录逻辑共用一份，差异只收敛在这里：
   - 平台识别：Loon 插件与小火箭模块的规则带 argument="platform=loon" /
     argument=platform=shadowrocket（脚本内 $argument）；Loon 另有 $loon
     全局字符串兜底；Stash 覆写不带 argument，默认 stash。
   - $httpClient timeout 单位：Loon 为毫秒，Stash/小火箭为秒。
   - 本地应答形态：request 阶段三平台均 $done({response:{...}})；
     response 阶段须 $done({status,headers,body})（Loon/小火箭不认
     {response} 包装），且小火箭需要显式 Content-Length。
   - $script.type 只有 Stash 有；Loon 的 $script 只有 name/startTime，
     阶段判定回退到「有 $response 即 response」。
   - 脚本内 $httpClient 访问 MITM 域名时带旁路头，入口处直接放行，
     避免 Loon/小火箭把脚本自己的请求再次送进脚本造成重入。 */
function detectPlatform() {
  try {
    if (typeof $argument === "string") {
      if ($argument.indexOf("platform=loon") >= 0) return "loon";
      if ($argument.indexOf("platform=shadowrocket") >= 0) return "shadowrocket";
      if ($argument.indexOf("platform=stash") >= 0) return "stash";
    }
  } catch (e) { /* ignore */ }
  try {
    if (typeof $loon !== "undefined" && $loon) return "loon";
  } catch (e) { /* ignore */ }
  try {
    // ProxyPin：有 File 与应用支持目录 API（三平台无此全局）。
    // 不查 $persistentStore：适配层垫片会在重载时留下该全局。
    if (typeof File === "function" &&
        typeof getApplicationSupportDirectory === "function") return "proxypin";
  } catch (e) { /* ignore */ }
  return "stash";
}
var PLATFORM_ID = detectPlatform();
var PLATFORM_LABEL = PLATFORM_ID === "loon" ? "Loon"
  : PLATFORM_ID === "shadowrocket" ? "Shadowrocket"
  : PLATFORM_ID === "proxypin" ? "ProxyPin" : "Stash";
var CURRENT_PHASE = "request";

/* 本地生成响应（面板/API/users 本地应答/回调页），按阶段选 $done 形态。 */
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

/* ================= 状态存储 ================= */

function defaultState() {
  return {
    version: 1,
    activeMode: "ios",           // ios | official | 渠道 id
    accounts: {},                // channelId -> [{id,uid,nick,cred,updatedAt}]
    selected: {},                // channelId -> account id
    devices: {},                 // channelId -> 设备指纹对象
    diag: {},                    // channelId/mode -> {at, ok, stage, detail}
    lastRewrite: null,           // {at, mode, result, reason}
    pendingBridgeQr: null,       // {uuid, gameId, mode, createdAt, confirmedAt?}
    bridgeIdentity: null,        // {uid: 16 位数字, token} 自研生成持久化复用
    bridgeExchangeMark: null,    // {at, plain} exchange 请求侧 15 秒标记
    lastMpayDiag: null,          // MPay/uni_sauth 各阶段诊断
    lastQrChannel: null,         // 真扫码 exchange 捕获 {gameId,channel,createdAt}
    lastQrSauth: null,           // 真扫第三方渠道捕获 {gameId,channel,sauth,createdAt}
    pendingLogin: {},            // channelId -> 服务端登录 session（不回传面板）
    settings: { rememberQr: false }
  };
}

function attachBase(state) {
  try {
    Object.defineProperty(state, "__base", {
      value: JSON.stringify(state), enumerable: false,
      writable: true, configurable: true });
  } catch (e) { /* ignore */ }
  return state;
}

/* 存量账号 id 迁移：vivo 旧 id 以 subOpenId 为键 -> 主 openId 并合并；
   应用宝 id 带 entry（wechat/qq）防同 openid 碰撞。 */
function migrateAccounts(state) {
  try {
    if (!state.accounts || typeof state.accounts !== "object") return;
    if (!state.selected || typeof state.selected !== "object") state.selected = {};
    const vivo = state.accounts.nearme_vivo;
    if (Array.isArray(vivo)) {
      const byId = {}, out = [];
      vivo.forEach(function (a) {
        if (!a || typeof a !== "object") return;
        const openId = a.cred && a.cred.openId ? String(a.cred.openId) : "";
        if (openId && String(a.uid) !== openId) {
          const oldId = a.id;
          a.uid = openId; a.id = "nearme_vivo:" + openId;
          if (state.selected.nearme_vivo === oldId) {
            state.selected.nearme_vivo = a.id;
          }
        }
        if (byId[a.id]) {
          const prev = byId[a.id];
          if ((a.updatedAt || 0) >= (prev.updatedAt || 0)) {
            out[out.indexOf(prev)] = a; byId[a.id] = a;
          }
        } else { byId[a.id] = a; out.push(a); }
      });
      state.accounts.nearme_vivo = out;
    }
    // 九游主键改 passportKey||accountId：旧条目用 phone/mobile 补齐
    // passportKey，同手机号多条（旧选号流程各存一条）合并为一条，
    // 无手机号但 accountId 出现在另一条 subAccounts 里的并入那条，
    // 不留孤儿；合并时保留选中/最新条目的凭证并并集小号列表。
    const uc = state.accounts.uc_platform;
    if (Array.isArray(uc) && uc.length) {
      const ucKeyOf = function (a) {
        const c = (a && a.cred) || {};
        return String(c.passportKey || c.phone || c.mobile || "");
      };
      uc.forEach(function (a) {
        if (!a || typeof a !== "object") return;
        if (!a.cred || typeof a.cred !== "object") a.cred = {};
        const key = ucKeyOf(a);
        if (key && !a.cred.passportKey) a.cred.passportKey = key;
        if (!a.cred.mobile && a.cred.phone) a.cred.mobile = a.cred.phone;
        if (!a.cred.phone && a.cred.mobile) a.cred.phone = a.cred.mobile;
      });
      const groups = {}, order = [];
      uc.forEach(function (a) {
        if (!a || typeof a !== "object") return;
        let key = ucKeyOf(a);
        if (!key) {
          const aid = String((a.cred && a.cred.accountId) || a.uid || "");
          const host = uc.filter(function (b) {
            return b !== a && ucKeyOf(b) && b.cred &&
              Array.isArray(b.cred.subAccounts) &&
              b.cred.subAccounts.some(function (x) {
                return String(x && x.subOpenId) === aid;
              });
          })[0];
          if (host) key = ucKeyOf(host);
          else key = aid;
          if (key && !a.cred.passportKey) a.cred.passportKey = key;
        }
        if (!groups[key]) { groups[key] = []; order.push(key); }
        groups[key].push(a);
      });
      const mergedUc = order.map(function (key) {
        const list = groups[key];
        let keep = list[0];
        list.forEach(function (a) {
          const selBoost = state.selected.uc_platform === a.id ? 1 : 0;
          const keepBoost = state.selected.uc_platform === keep.id ? 1 : 0;
          if (selBoost > keepBoost ||
              (selBoost === keepBoost &&
               (a.updatedAt || 0) >= (keep.updatedAt || 0))) keep = a;
        });
        const subs = {}, subList = [];
        list.forEach(function (a) {
          const c = a.cred || {};
          ["serviceTicket", "refreshToken", "sid", "accountId"].forEach(function (f) {
            if (!keep.cred[f] && c[f]) keep.cred[f] = c[f];
          });
          (Array.isArray(c.subAccounts) ? c.subAccounts : []).forEach(function (x) {
            const id = String((x && x.subOpenId) || "");
            if (id && !subs[id]) { subs[id] = true; subList.push(x); }
          });
        });
        if (subList.length) keep.cred.subAccounts = subList;
        keep.cred.passportKey = key;
        if (!keep.cred.mobile && /^\d{5,}$/.test(key)) keep.cred.mobile = key;
        if (!keep.cred.phone && keep.cred.mobile) keep.cred.phone = keep.cred.mobile;
        const oldIds = list.map(function (a) { return a.id; });
        keep.uid = key;
        keep.id = "uc_platform:" + key;
        if (oldIds.indexOf(state.selected.uc_platform) >= 0) {
          state.selected.uc_platform = keep.id;
        }
        return keep;
      });
      state.accounts.uc_platform = mergedUc;
    }
    const my = state.accounts.myapp;
    if (Array.isArray(my)) {
      my.forEach(function (a) {
        if (!a || typeof a !== "object") return;
        const entry = a.cred && a.cred.entry ? String(a.cred.entry) : "";
        if (entry && a.id === "myapp:" + String(a.uid)) {
          const oldId = a.id;
          a.id = "myapp:" + entry + ":" + String(a.uid);
          if (state.selected.myapp === oldId) state.selected.myapp = a.id;
        }
      });
    }
  } catch (e) { /* 迁移失败不阻断 */ }
}

function loadState() {
  try {
    const raw = $persistentStore.read(STORE_KEY);
    if (!raw) return attachBase(defaultState());
    const parsed = safeJson(raw, null);
    if (!parsed || typeof parsed !== "object") return attachBase(defaultState());
    const base = defaultState();
    for (const k in base) if (parsed[k] === undefined) parsed[k] = base[k];
    // settings 内部字段补默认：只补缺失项，用户已存的开/关不覆盖
    if (!parsed.settings || typeof parsed.settings !== "object") {
      parsed.settings = base.settings;
    } else if (parsed.settings.rememberQr === undefined) {
      parsed.settings.rememberQr = base.settings.rememberQr;
    }
    migrateAccounts(parsed);
    return attachBase(parsed);
  } catch (e) { return attachBase(defaultState()); }
}

/* 合并式保存：只把本次相对加载时改动过的顶层字段写回最新存储，
   避免并发脚本实例（面板轮询/登录异步回调/游戏每秒 query）用旧快照
   整包覆盖掉刚保存的账号、activeMode 或 pendingBridgeQr。 */
function saveState(state) {
  try {
    const baseRaw = state.__base;
    if (!baseRaw) {
      $persistentStore.write(JSON.stringify(state), STORE_KEY);
      attachBase(state);
      return;
    }
    const base = safeJson(baseRaw, {}) || {};
    const latestRaw = $persistentStore.read(STORE_KEY);
    const latest = (latestRaw && safeJson(latestRaw, null)) || {};
    const merged = {};
    for (const k in latest) merged[k] = latest[k];
    const keys = {};
    for (const k in base) keys[k] = true;
    for (const k in state) keys[k] = true;
    const nested = { accounts: true, selected: true, devices: true, diag: true, settings: true, pendingLogin: true };
    for (const k in keys) {
      const before = base[k] === undefined ? undefined : JSON.stringify(base[k]);
      const after = state[k] === undefined ? undefined : JSON.stringify(state[k]);
      if (before === after) continue;
      if (after === undefined) { delete merged[k]; continue; }
      if (nested[k] && isPlainObject(base[k]) && isPlainObject(state[k]) &&
          isPlainObject(merged[k])) {
        // 渠道级合并：只写本次改动的渠道子键，不覆盖并发保存的其他渠道
        const sub = {};
        for (const sk in merged[k]) sub[sk] = merged[k][sk];
        const subKeys = {};
        for (const sk in base[k]) subKeys[sk] = true;
        for (const sk in state[k]) subKeys[sk] = true;
        for (const sk in subKeys) {
          const sb = base[k][sk] === undefined ? undefined
            : JSON.stringify(base[k][sk]);
          const sa = state[k][sk] === undefined ? undefined
            : JSON.stringify(state[k][sk]);
          if (sb === sa) continue;
          if (sa === undefined) delete sub[sk];
          else sub[sk] = state[k][sk];
        }
        merged[k] = sub;
      } else {
        merged[k] = state[k];
      }
    }
    const defaults = defaultState();
    for (const k in defaults) if (merged[k] === undefined) merged[k] = defaults[k];
    $persistentStore.write(JSON.stringify(merged), STORE_KEY);
    // 同步调用方持有的 state 与合并结果，后续保存以新基线比较
    for (const k in state) if (!(k in merged)) delete state[k];
    for (const k in merged) state[k] = merged[k];
    attachBase(state);
  } catch (e) { /* 存储失败不阻断登录 */ }
}

function recordDiag(state, key, ok, stage, detail) {
  state.diag[key] = { at: nowMs(), ok: !!ok, stage: stage || "", detail: String(detail || "").slice(0, 200) };
}

function notify(title, body) {
  try {
    if (typeof $notification !== "undefined" && $notification &&
        typeof $notification.post === "function") {
      $notification.post(title, "", body || "");
    }
  } catch (e) { /* ignore */ }
}

/* ================= HTTP（$httpClient 封装，三平台） ================= */

function httpRequest(method, url, opts, cb) {
  opts = opts || {};
  const headers = {};
  const src = opts.headers || {};
  for (const k in src) headers[k] = src[k];
  let body = opts.body;
  if (opts.form) {
    body = qs(opts.form);
    if (!headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    }
  } else if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    if (!headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/json";
    }
  }
  // 访问 MITM 域名时带旁路头，避免脚本自己的请求被再次拦截重入
  const hostMatch = /^https?:\/\/([^/?#]+)/i.exec(String(url || ""));
  const reqHost = hostMatch ? hostMatch[1].toLowerCase() : "";
  if (MITM_HOSTS.indexOf(reqHost) >= 0 ||
      /^mgb-[a-z0-9_]+\.unisdk\.netease\.com$/.test(reqHost)) {
    headers["X-Sky-Login-Bypass"] = "1";
  }
  const timeoutSec = opts.timeout || 15;
  const req = {
    url: url,
    headers: headers,
    body: body,
    // Loon 的 $httpClient timeout 单位是毫秒，Stash/小火箭是秒
    timeout: PLATFORM_ID === "loon" ? timeoutSec * 1000 : timeoutSec,
    "auto-redirect": opts.autoRedirect !== false,
    "auto-cookie": !!opts.autoCookie
  };
  const done = function (error, response, data) {
    if (error) {
      cb({ stage: "http", message: String(error), status: 0 }, null);
      return;
    }
    const text = data === undefined || data === null
      ? (response && typeof response.body === "string" ? response.body : "")
      : String(data);
    cb(null, {
      status: response
        ? Number(response.status !== undefined && response.status !== null
            ? response.status : response.statusCode) || 0
        : 0,
      headers: response ? (response.headers || {}) : {},
      body: text,
      json: safeJson(text, null)
    });
  };
  try {
    if (method === "GET") $httpClient.get(req, done);
    else if (method === "POST") $httpClient.post(req, done);
    else $httpClient[method.toLowerCase()](req, done);
  } catch (e) {
    cb({ stage: "http", message: String(e && e.message || e), status: 0 }, null);
  }
}

/* 渠道适配器上下文 */
function makeCtx(state) {
  return {
    http: httpRequest,
    state: state,
    device: function (channelId) {
      if (!state.devices[channelId]) state.devices[channelId] = {};
      return state.devices[channelId];
    },
    rand: randHex,
    uuid: uuid,
    now: nowMs,
    md5: md5Hex,
    sha256: sha256Hex,
    hmacSha256: hmacSha256Hex,
    qs: qs,
    parseQuery: parseQuery,
    b64encode: b64encode,
    b64decode: b64decode,
    logDiag: function (channelId, stage, ok, detail) {
      recordDiag(state, channelId, ok, stage, detail);
    }
  };
}

/* ================= 渠道注册表（适配器在文件后部合并） ================= */

var CHANNEL_META = [
  { id: "ios",      name: "iOS 官服",   kind: "official" },
  { id: "official", name: "安卓官服",   kind: "official" },
  { id: "huawei",   name: "华为",       kind: "channel" },
  { id: "honor_sdk",name: "荣耀",       kind: "channel" },
  { id: "nearme_vivo", name: "vivo",    kind: "channel" },
  { id: "bilibili_sdk", name: "B站",    kind: "channel" },
  { id: "4399com",  name: "4399",       kind: "channel" },
  { id: "uc_platform", name: "九游",    kind: "channel" },
  { id: "m233",     name: "233乐园",    kind: "channel" },
  { id: "myapp",    name: "应用宝",     kind: "channel" }
];

/* ================= 账号管理 ================= */

function accountId(channelId, uid) { return channelId + ":" + String(uid); }

function upsertAccount(state, channelId, account) {
  if (!state.accounts[channelId]) state.accounts[channelId] = [];
  const entry = channelId === "myapp" && account.cred && account.cred.entry
    ? String(account.cred.entry) + ":" : "";
  const id = accountId(channelId, entry + String(account.uid));
  let list = state.accounts[channelId];
  let found = null;
  for (let i = 0; i < list.length; i++) if (list[i].id === id) found = list[i];
  if (channelId === "uc_platform") {
    // 九游新登录主键为 passportKey；旧条目可能以 accountId 为键，
    // 只要 accountId / 小号列表能对上就并入同一条并清掉其余孤儿。
    const nc = account.cred || {};
    const newAid = String(nc.accountId || "");
    const newSubs = (Array.isArray(nc.subAccounts) ? nc.subAccounts : [])
      .map(function (x) { return String((x && x.subOpenId) || ""); });
    const sameUc = function (a) {
      const c = (a && a.cred) || {};
      if (String(a.uid) === String(account.uid)) return true;
      if (c.passportKey && String(c.passportKey) === String(account.uid)) return true;
      const aid = String(c.accountId || a.uid || "");
      if (aid && (aid === newAid || newSubs.indexOf(aid) >= 0)) return true;
      return (Array.isArray(c.subAccounts) ? c.subAccounts : []).some(function (x) {
        return String((x && x.subOpenId) || "") === newAid && !!newAid;
      });
    };
    const matches = list.filter(sameUc);
    if (matches.length) {
      found = matches.filter(function (a) { return a.id === id; })[0] || matches[0];
      const keepCred = found.cred || {};
      ["serviceTicket", "refreshToken"].forEach(function (f) {
        if (!account.cred[f] && keepCred[f]) account.cred[f] = keepCred[f];
      });
      if ((!account.cred.subAccounts || !account.cred.subAccounts.length) &&
          Array.isArray(keepCred.subAccounts)) {
        account.cred.subAccounts = keepCred.subAccounts;
      }
      list = list.filter(function (a) { return a === found || !sameUc(a); });
      state.accounts[channelId] = list;
      found.uid = String(account.uid);
      found.id = id;
    }
  }
  if (found) {
    found.nick = account.nick || found.nick;
    found.cred = account.cred;
    found.updatedAt = nowMs();
  } else {
    found = { id: id, uid: String(account.uid), nick: account.nick || "",
      cred: account.cred, updatedAt: nowMs() };
    list.push(found);
  }
  // 刚登录保存的凭证视为有效，清掉旧的过期标记
  found.verifyStatus = "valid";
  found.verifyAt = nowMs();
  state.selected[channelId] = id;
  return found;
}

function selectedAccount(state, channelId) {
  const list = state.accounts[channelId] || [];
  if (!list.length) return null;
  const sel = state.selected[channelId];
  for (let i = 0; i < list.length; i++) if (list[i].id === sel) return list[i];
  return list[0];
}

function accountSummary(state, channelId) {
  const sel = selectedAccount(state, channelId);
  return (state.accounts[channelId] || []).map(function (a) {
    const cred = a.cred || {};
    return { id: a.id, uid: a.uid, nick: a.nick, updatedAt: a.updatedAt,
      selected: !!sel && sel.id === a.id,
      verifyStatus: a.verifyStatus || "", verifyAt: a.verifyAt || 0,
      entry: cred.entry || "",
      subOpenId: cred.subOpenId || (channelId === "uc_platform" ? (cred.accountId || "") : ""),
      subAccounts: Array.isArray(cred.subAccounts) ? cred.subAccounts.map(function (s) {
        return { subOpenId: String(s.subOpenId || ""), nickName: String(s.nickName || s.nick || "") };
      }).filter(function (s) { return !!s.subOpenId; }) : [] };
  });
}

/* ================= uni_sauth 改写引擎 + MPay 扫码桥 =================
   只做光遇 ma75。MPay 侧把渠道账号伪装成网易扫码登录下发给客户端，
   随后 uni_sauth 阶段再把声明换成真实渠道凭证。结构不符一律透传。 */

function parseUrl(url) {
  const m = String(url).match(/^(https?):\/\/([^\/:?#]+)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/);
  if (!m) return null;
  return { scheme: m[1], host: m[2], port: m[3] || "", path: m[4] || "/",
    query: m[5] ? m[5].slice(1) : "", rawQuery: m[5] || "" };
}

function headerGet(headers, name) {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const k in headers) if (k.toLowerCase() === lower) return headers[k];
  return undefined;
}
function headerSet(headers, name, value) {
  const lower = name.toLowerCase();
  for (const k in headers) if (k.toLowerCase() === lower) { headers[k] = value; return; }
  headers[name] = value;
}
function headerDelete(headers, name) {
  const lower = name.toLowerCase();
  for (const k in headers) if (k.toLowerCase() === lower) delete headers[k];
}
function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function respStatus(resp) {
  if (!resp) return 0;
  if (resp.status !== undefined && resp.status !== null) return Number(resp.status);
  if (resp.statusCode !== undefined && resp.statusCode !== null) return Number(resp.statusCode);
  return 0;
}
function rememberQrOn(state) {
  return !!(state && state.settings && state.settings.rememberQr);
}

/* 诊断：合并记录各阶段命中情况。写独立诊断槽，不进主状态，
   避免游戏每秒 query 的诊断写入与面板登录/切换并发覆盖账号状态。 */
function readMpayDiag() {
  try {
    const raw = $persistentStore.read(DIAG_KEY);
    const parsed = raw ? safeJson(raw, null) : null;
    return isPlainObject(parsed) ? parsed : null;
  } catch (e) { return null; }
}
function recordMpayDiag(state, patch) {
  const prev = readMpayDiag() || {};
  const next = {};
  for (const k in prev) next[k] = prev[k];
  for (const k in patch) next[k] = patch[k];
  next.at = nowMs();
  try { $persistentStore.write(JSON.stringify(next), DIAG_KEY); } catch (e) { /* ignore */ }
  return next;
}
/* 桥未就绪原因（不含凭证）：供面板诊断定位秒登未触发环节。 */
function bridgeReason(state) {
  const mode = state.activeMode || "ios";
  if (mode === "ios" || mode === "official") return "activeMode=" + mode + "（官服模式）";
  if (!CHANNELS[mode]) return "渠道未配置：" + mode;
  const account = selectedAccount(state, mode);
  if (!account) return "渠道 " + mode + " 无已保存账号";
  if (!account.cred || !Object.keys(account.cred).length) {
    return "渠道 " + mode + " 账号凭证为空";
  }
  return "";
}

/* 签名单一形态：HMAC-SHA256(key, method+path+(?query)+body+suffix)，
   suffix 在 ts 与 nonce 都存在时为 "\n"+ts+"\n"+nonce，缺失时为空串。 */
function signMessage(method, path, query, body, headers) {
  const ts = headerGet(headers, "X-Gas-Timestamp");
  const nonce = headerGet(headers, "X-Gas-Nonce");
  const suffix = (ts !== undefined && ts !== "" && nonce !== undefined && nonce !== "")
    ? "\n" + ts + "\n" + nonce : "";
  return method + path + (query ? "?" + query : "") + body + suffix;
}
function verifySign(method, path, query, body, headers) {
  const sign = headerGet(headers, "X-Client-Sign");
  if (!sign) return false;
  return hmacSha256Hex(SIGN_KEY, signMessage(method, path, query, body, headers)) ===
    String(sign).toLowerCase();
}
function resign(method, path, query, body, headers) {
  // 改写发生在渠道 prepare 等异步等待之后（ProxyPin 串行队列更慢），
  // 游戏原始 X-Gas-Timestamp 到达服务器时可能已过期，服务端按时间
  // 偏差拒绝并弹「请检查本地时间设置或网络环境」。重签前把时间戳
  // 刷新为当前时间（保持原秒/毫秒格式），签名算法不变。
  const oldTs = headerGet(headers, "X-Gas-Timestamp");
  if (oldTs !== undefined && /^\d+$/.test(String(oldTs))) {
    const now = nowMs();
    headerSet(headers, "X-Gas-Timestamp",
      String(String(oldTs).length >= 12 ? now : Math.floor(now / 1000)));
  }
  headerSet(headers, "X-Client-Sign",
    hmacSha256Hex(SIGN_KEY, signMessage(method, path, query, body, headers)));
}

/* plan 改 FIFO 队列（r4 间歇修复）：游戏可能连发/重试两次 uni_sauth，
   单槽 plan 会被第二次改写覆盖，第一次响应回填串话、第二次无 plan；
   透传也不再清 plan，避免误杀仍在等响应的已改写请求。 */
function readPlans() {
  try {
    const raw = $persistentStore.read(PLAN_KEY);
    if (!raw) return [];
    const parsed = safeJson(raw, null);
    if (Array.isArray(parsed)) return parsed;
    if (isPlainObject(parsed) && Array.isArray(parsed.plans)) return parsed.plans;
    if (isPlainObject(parsed) && parsed.payload) return [parsed]; // 旧单槽格式
    return [];
  } catch (e) { return []; }
}
function savePlan(plan) {
  try {
    const now = nowMs();
    const plans = readPlans().filter(function (x) {
      return x && Math.abs(now - Number(x.at || 0)) <= 30000;
    });
    plans.push(plan);
    while (plans.length > 4) plans.shift();
    $persistentStore.write(JSON.stringify({ plans: plans }), PLAN_KEY);
  } catch (e) { /* ignore */ }
}
function clearPlan() {
  try { $persistentStore.write("", PLAN_KEY); } catch (e) { /* ignore */ }
}
function takePlan() {
  try {
    const plans = readPlans();
    let plan = null;
    while (plans.length) {
      const cand = plans.shift();
      if (cand && Math.abs(nowMs() - Number(cand.at || 0)) <= 30000) {
        plan = cand; break;
      }
    }
    $persistentStore.write(plans.length
      ? JSON.stringify({ plans: plans }) : "", PLAN_KEY);
    return plan;
  } catch (e) { return null; }
}

function finishPassthrough(state, mode, reason) {
  recordMpayDiag(state, { uniSauthResult: "passthrough",
    uniSauthReason: String(reason || ""), uniSauthMode: mode });
  // 不清 plan 队列：已改写请求可能仍在等响应回填（r4）
  state.lastRewrite = { at: nowMs(), mode: mode, result: "passthrough", reason: reason };
  saveState(state);
  $done({});
}

/* 桥就绪：当前为渠道模式且该渠道有已保存的选中账号。 */
function bridgeReady(state) {
  const mode = state.activeMode || "ios";
  if (mode === "ios" || mode === "official") return false;
  if (!CHANNELS[mode]) return false;
  const account = selectedAccount(state, mode);
  return !!(account && account.cred && Object.keys(account.cred).length);
}
function bridgeNick(state) {
  const mode = state.activeMode || "ios";
  const account = selectedAccount(state, mode);
  if (account && account.nick) return String(account.nick);
  for (let i = 0; i < CHANNEL_META.length; i++) {
    if (CHANNEL_META[i].id === mode) return CHANNEL_META[i].name;
  }
  return "渠道服账号";
}
/* 桥接身份自研生成并持久化复用：16 位纯数字 uid + 固定 token。 */
function ensureBridgeIdentity(state) {
  const cur = state.bridgeIdentity;
  if (isPlainObject(cur) && /^\d{16}$/.test(String(cur.uid || "")) &&
      typeof cur.token === "string" && cur.token) {
    return { uid: String(cur.uid), token: cur.token };
  }
  let uid = String(1 + Math.floor(Math.random() * 9));
  for (let i = 0; i < 15; i++) uid += String(Math.floor(Math.random() * 10));
  const identity = { uid: uid, token: "sky-bridge-" + randHex(32) };
  state.bridgeIdentity = identity;
  return identity;
}
function buildBridgeUser(state) {
  const identity = ensureBridgeIdentity(state);
  const nick = bridgeNick(state);
  const user = {
    id: identity.uid,
    token: identity.token,
    login_type: 1,
    login_channel: "netease",
    account: "netease_channel_bridge",
    client_username: nick,
    display_username: nick,
    nickname: nick,
    avatar: "",
    bind_user_id: "",
    client_data: b64encode(JSON.stringify({ display_username: nick })),
    need_aas: 0,
    need_mask: 0,
    realname_status: 2,
    realname_verify_status: 2,
    verify_status: 0,
    mobile_bind_status: 0,
    related_login_status: 0,
    detect_is_new_user: false,
    is_new: false
  };
  return { user: user, ext_info: {} };
}


/* ================= 预热缓存（r6 同步路径） =================
   r5 实测：ProxyPin JS 环境里 setTimeout 竞速未生效，uni_sauth 在
   onRequest 内 await 渠道 prepare（网络续期）仍挂满 30 秒被杀。
   r6 换思路：prepare 提前在面板/MPay 阶段后台预热，结果缓存到
   PREPARED_KEY；uni_sauth 只读缓存同步改写，绝不在该请求里 await
   网络。缓存缺失/过期则快速透传并触发后台预热，不挂起。 */
var PREPARED_TTL_MS = 180000;
var PREPARED_FRESH_MS = 60000;

function readPreparedCache() {
  try {
    const raw = $persistentStore.read(PREPARED_KEY);
    if (!raw) return null;
    const obj = safeJson(raw, null);
    if (!isPlainObject(obj) || !isPlainObject(obj.session)) return null;
    if (!obj.session.uid || !obj.session.session) return null;
    return obj;
  } catch (e) { return null; }
}
function writePreparedCache(mode, account, session) {
  try {
    const clean = {
      uid: String(session.uid), session: String(session.session),
      loginChannel: session.loginChannel || mode,
      appChannel: session.appChannel || session.loginChannel || mode,
      sdkVersion: session.sdkVersion || "",
      extraReq: isPlainObject(session.extraReq) ? session.extraReq : {},
      extraSeed: isPlainObject(session.extraSeed) ? session.extraSeed : {},
      strictUrlEncodeValues: !!session.strictUrlEncodeValues,
      escapeSlash: !!session.escapeSlash
    };
    $persistentStore.write(JSON.stringify({
      mode: mode, accountId: account && account.id ? String(account.id) : "",
      at: nowMs(), expiresAt: nowMs() + PREPARED_TTL_MS, session: clean
    }), PREPARED_KEY);
  } catch (e) { /* 缓存失败不阻断 */ }
}
function preparedCacheFor(state, mode, account) {
  const cache = readPreparedCache();
  if (!cache || cache.mode !== mode) return null;
  if (account && cache.accountId && cache.accountId !== String(account.id)) {
    return null;
  }
  if (nowMs() > Number(cache.expiresAt || 0)) return null;
  return cache;
}
/* 预热（仅 ProxyPin）：在面板/MPay 请求内完成 prepare 后再 $done。
   ProxyPin context.session 是 JSON 快照、脚本正常返回后整表写回，
   后台完成再改 session 不会同步到下一请求；全局变量在 runtime 池
   （4 个实例、每请求整脚本重新 evaluate）间也不可靠。所以预热
   必须在触发请求的生命周期内完成，缓存随 session 写回 + 文件落盘，
   uni_sauth 才能同步命中。其余平台不改变原异步 prepare 行为。
   done(ok) 必回调一次；缓存新鲜/无账号/非 ProxyPin 时同步回调。 */
function maybeWarmup(state, reason, done) {
  const finish = function (ok) { if (done) done(!!ok); };
  try {
    if (PLATFORM_ID !== "proxypin") { finish(false); return false; }
    const mode = state.activeMode || "ios";
    if (mode === "ios" || mode === "official" || !CHANNELS[mode]) {
      finish(false); return false;
    }
    const account = selectedAccount(state, mode);
    if (!account || !account.cred || !Object.keys(account.cred).length) {
      finish(false); return false;
    }
    const cache = preparedCacheFor(state, mode, account);
    if (cache && nowMs() - Number(cache.at || 0) < PREPARED_FRESH_MS) {
      finish(true); return false;
    }
    recordMpayDiag(state, { warmupStage: "started",
      warmupReason: String(reason || "") });
    const ctx = makeCtx(state);
    let called = false;
    const cb = function (err, session) {
      if (called) return;
      called = true;
      if (err || !session) {
        recordDiag(state, mode, false, (err && err.stage) || "warmup",
          (err && err.message) || "预热失败");
        recordMpayDiag(state, { warmupStage: "failed" });
        saveState(state);
        finish(false);
        return;
      }
      writePreparedCache(mode, account, session);
      recordDiag(state, mode, true, "warmup", "会话已预热缓存");
      recordMpayDiag(state, { warmupStage: "ready" });
      saveState(state);
      finish(true);
    };
    try { CHANNELS[mode].prepare(ctx, account, cb); }
    catch (e) {
      cb({ stage: "warmup", message: String(e && e.message || e) }, null);
    }
    return true;
  } catch (e) { finish(false); return false; }
}

/* ---------------- uni_sauth request ---------------- */

function handleUniSauthRequest(req, urlInfo, pathGameId) {
  const state = loadState();
  const mode = state.activeMode || "ios";
  const method = (req.method || "POST").toUpperCase();
  const bodyText = req.body || "";
  const body = safeJson(bodyText, null);
  if (pathGameId !== GAME_ID) { $done({}); return; } // 非 ma75 不动 plan
  if (method !== "POST" || !isPlainObject(body) ||
      String(body.gameid) !== GAME_ID) {
    recordMpayDiag(state, { stage: "uni_sauth_request", gameId: pathGameId || "",
      uniSauthSign: "skipped" });
    finishPassthrough(state, mode, "请求形态不符");
    return;
  }
  if (!verifySign(method, urlInfo.path, urlInfo.query, bodyText, req.headers)) {
    // 原签名复算不过：宁可透传登官服，不可改坏请求
    recordMpayDiag(state, { stage: "uni_sauth_request", gameId: GAME_ID,
      uniSauthSign: "fail" });
    finishPassthrough(state, mode, "原签名校验未通过");
    return;
  }
  const gasTs = Number(headerGet(req.headers, "X-Gas-Timestamp") || 0);
  const prevDiag = readMpayDiag() || {};
  recordMpayDiag(state, { stage: "uni_sauth_request", gameId: GAME_ID,
    uniSauthCount: Number(prevDiag.uniSauthCount || 0) + 1,
    uniSauthSign: "ok", uniSauthMode: mode, uniSauthResult: "hit",
    uniSauthTsAgeSec: gasTs > 0
      ? Math.round(nowMs() / 1000 - (gasTs >= 1e12 ? gasTs / 1000 : gasTs))
      : null });

  const applyRewrite = function (mutate, planExtra) {
    mutate(body);
    let newBody = JSON.stringify(body);
    if (planExtra && planExtra.escapeSlash) newBody = newBody.replace(/\//g, "\\/");
    const headers = {};
    for (const k in req.headers) headers[k] = req.headers[k];
    resign(method, urlInfo.path, urlInfo.query, newBody, headers);
    if (headerGet(headers, "Content-Length") !== undefined) {
      headerSet(headers, "Content-Length", String(utf8Bytes(newBody).length));
    }
    const plan = { at: nowMs(), gameId: GAME_ID, mode: mode, uid: String(body.sdkuid || ""),
      sessionToken: String(body.sessionid || ""),
      payload: safeJson(JSON.stringify(body), {}) };
    if (planExtra) for (const k in planExtra) plan[k] = planExtra[k];
    savePlan(plan);
    state.lastRewrite = { at: nowMs(), mode: mode, result: "rewritten", reason: "" };
    recordMpayDiag(state, { uniSauthResult: "rewritten", uniSauthMode: mode,
      uniSauthReason: "" });
    saveState(state);
    $done({ url: req.url, method: method, headers: headers, body: newBody });
  };

  const applySessionRewrite = function (session) {
    const loginCh = session.loginChannel || mode;
    const appCh = session.appChannel || loginCh;
    applyRewrite(function (b) {
      b.platform = "ad";
      b.login_channel = loginCh;
      b.app_channel = appCh;
      b.source_app_channel = appCh;
      b.source_platform = "ad";
      b.sdkuid = String(session.uid);
      b.sessionid = String(session.session);
      if (session.sdkVersion) b.sdk_version = session.sdkVersion;
      else delete b.sdk_version;
      if (session.extraReq) {
        for (const k in session.extraReq) b[k] = session.extraReq[k];
      }
      delete b.channel_gameid;
      if (typeof b.sdk_ext_info === "string" && b.sdk_ext_info) {
        const ext = safeJson(b.sdk_ext_info, null);
        if (isPlainObject(ext)) {
          ext.app_channel = appCh;
          ext.cp = "a";
          b.sdk_ext_info = JSON.stringify(ext);
        } else {
          delete b.sdk_ext_info;
        }
      }
    }, { kind: "channel", channel: loginCh, appChannel: appCh,
      uid: String(session.uid), sessionToken: String(session.session),
      extraSeed: session.extraSeed || {},
      strictUrlEncodeValues: !!session.strictUrlEncodeValues,
      escapeSlash: !!session.escapeSlash });
  };

  // 真扫码捕获（exchange 阶段写入，30 秒有效）
  const recentQrCh = isPlainObject(state.lastQrChannel) &&
    (!state.lastQrChannel.gameId || state.lastQrChannel.gameId === GAME_ID) &&
    nowMs() - Number(state.lastQrChannel.createdAt || 0) < 30000
    ? String(state.lastQrChannel.channel || "") : "";
  const recentQrSauth = isPlainObject(state.lastQrSauth) &&
    isPlainObject(state.lastQrSauth.sauth) &&
    (!state.lastQrSauth.gameId || state.lastQrSauth.gameId === GAME_ID) &&
    nowMs() - Number(state.lastQrSauth.createdAt || 0) < 30000
    ? state.lastQrSauth : null;
  const isScannedThirdParty = mode === "official" &&
    (!!recentQrSauth || (body.platform === "ios" && !!body.login_channel &&
      body.login_channel !== "netease"));
  // stale channel 修复：官服真扫网易码但残留第三方 login_channel
  if ((mode === "official" || mode === "ios") && !isScannedThirdParty &&
      recentQrCh === "netease" && body.login_channel !== "netease") {
    body.login_channel = "netease";
    body.app_channel = "app_store";
    body.source_app_channel = "app_store";
    if (mode === "ios") {
      const fixedBody = JSON.stringify(body);
      const headers = {};
      for (const k in req.headers) headers[k] = req.headers[k];
      resign(method, urlInfo.path, urlInfo.query, fixedBody, headers);
      if (headerGet(headers, "Content-Length") !== undefined) {
        headerSet(headers, "Content-Length", String(utf8Bytes(fixedBody).length));
      }
      clearPlan();
      $done({ headers: headers, body: fixedBody });
      return;
    }
  }

  if (mode === "ios") {
    if (recentQrSauth) { state.lastQrSauth = null; saveState(state); }
    finishPassthrough(state, mode, "iOS 官服透传");
    return;
  }

  if (mode === "official" && isScannedThirdParty) {
    // official 真扫第三方渠道：用 exchange 捕获的 SAUTH 构造会话改写
    const sq = recentQrSauth ? recentQrSauth.sauth : null;
    const ch = String((recentQrSauth && recentQrSauth.channel) ||
      (sq && sq.login_channel) || body.login_channel || "");
    if (recentQrSauth) { state.lastQrSauth = null; saveState(state); }
    const skipKeys = { gameid:1, platform:1, login_channel:1, app_channel:1,
      source_app_channel:1, source_platform:1, sdkuid:1, sessionid:1,
      sdk_version:1, udid:1, sdk_udid:1, deviceid:1, ip:1, hostid:1,
      sdklog:1, client_login_sn:1, aim_info:1, sdk_ext_info:1,
      channel_gameid:1, username:1 };
    const extraReq = {}, extraSeed = {};
    if (sq) for (const ek in sq) {
      if (skipKeys[ek] || sq[ek] === undefined || sq[ek] === null) continue;
      extraReq[ek] = sq[ek];
      if (ek !== "is_unisdk_guest") extraSeed[ek] = sq[ek];
    }
    let sess = String((sq && sq.sessionid) || body.sessionid || "");
    if (!sq && sess.length >= 16) {
      const dec = b64decode(sess);
      if (dec && /^[\x20-\x7e]+$/.test(dec)) sess = dec;
    }
    const loginCh = String((sq && sq.login_channel) || ch);
    const appCh = String((sq && sq.app_channel) || loginCh);
    const uid = String((sq && sq.sdkuid) || body.sdkuid || "");
    const ver = String((sq && sq.sdk_version) || body.sdk_version || "");
    applyRewrite(function (b) {
      b.platform = "ad"; b.login_channel = loginCh; b.app_channel = appCh;
      b.source_app_channel = appCh; b.source_platform = "ad";
      b.sdkuid = uid; b.sessionid = sess;
      if (ver) b.sdk_version = ver; else delete b.sdk_version;
      for (const k in extraReq) b[k] = extraReq[k];
      delete b.channel_gameid;
      if (typeof b.sdk_ext_info === "string" && b.sdk_ext_info) {
        const ext = safeJson(b.sdk_ext_info, null);
        if (isPlainObject(ext)) { ext.app_channel = appCh; ext.cp = "a";
          b.sdk_ext_info = JSON.stringify(ext); }
        else delete b.sdk_ext_info;
      }
    }, { kind: "channel", channel: loginCh, appChannel: appCh, uid: uid,
      sessionToken: sess, extraSeed: extraSeed,
      strictUrlEncodeValues: loginCh === "huawei",
      escapeSlash: loginCh !== "huawei" && loginCh !== "honor_sdk" });
    return;
  }

  if (mode === "official") {
    if (body.platform !== "ios" || body.login_channel !== "netease") {
      finishPassthrough(state, mode, "安卓官服条件不符透传");
      return;
    }
    applyRewrite(function (b) { b.platform = "ad"; },
      { kind: "official", channel: "netease", appChannel: "netease",
        extraSeed: {}, strictUrlEncodeValues: false });
    return;
  }

  const adapter = CHANNELS[mode];
  const account = selectedAccount(state, mode);
  if (!adapter || !account) {
    recordDiag(state, mode, false, "prepare", adapter ? "未保存账号" : "未知渠道");
    finishPassthrough(state, mode, "渠道未就绪");
    return;
  }
  if (PLATFORM_ID === "proxypin") {
    // r6 同步路径：只读预热缓存同步改写，绝不在 uni_sauth 里 await
    // 网络续期（r5 实测定时器竞速在 ProxyPin 环境未生效，仍挂满
    // 30 秒）。缓存缺失/过期快速透传并触发后台预热，下一次登录
    // （或先开面板预热）即可命中。
    const cache = preparedCacheFor(state, mode, account);
    if (cache) {
      recordDiag(state, mode, true, "prepare", "命中预热缓存同步改写");
      recordMpayDiag(state, { uniSauthPrepareMs: 0,
        uniSauthPrepareAttempts: 0, warmupStage: "hit" });
      applySessionRewrite(cache.session);
      return;
    }
    recordDiag(state, mode, false, "warmup",
      "预热缓存缺失/过期，快速透传；请先开面板预热或重进游戏触发 MPay 预热");
    recordMpayDiag(state, { warmupStage: "miss" });
    finishPassthrough(state, mode, "预热缓存缺失，请先开面板预热后重试");
    return;
  }
  const ctx = makeCtx(state);
  let prepareDone = false;
  let prepareAttempts = 0;
  const prepareStartedAt = nowMs();
  // r5：prepare 总预算。ProxyPin onRequest 有 30 秒硬上限，实测 prepare
  // 异步链偶发不 resolve 时整条 uni_sauth 被杀（status=-1/30025ms）；
  // 预算内未完成就快速透传放行，绝不挂满。重试只在快速失败时进行，
  // 与总预算协调，避免 r4 重试把等待叠到 60 秒。三平台规则 timeout=20，
  // 预算 15 秒同样留余量。
  const prepareBudgetMs = PLATFORM_ID === "proxypin" ? 9000 : 15000;
  let prepareTimer = null;
  const prepareCb = function (err, session) {
    if (prepareDone) return;
    if ((err || !session) && prepareAttempts < 2 &&
        nowMs() - prepareStartedAt < prepareBudgetMs / 2) {
      // 间歇修复（r4）：渠道续期偶发网络失败时原样透传桥身份请求必被
      // 服务端拒绝并弹通用失败；先自动重试一次 prepare 再决定透传。
      recordDiag(state, mode, false, (err && err.stage) || "prepare",
        ((err && err.message) || "准备会话失败") + "，自动重试");
      runPrepare();
      return;
    }
    prepareDone = true;
    if (prepareTimer && typeof clearTimeout === "function") {
      clearTimeout(prepareTimer);
    }
    recordMpayDiag(state, { uniSauthPrepareMs: nowMs() - prepareStartedAt,
      uniSauthPrepareAttempts: prepareAttempts });
    if (err || !session) {
      recordDiag(state, mode, false, (err && err.stage) || "prepare",
        (err && err.message) || "准备会话失败");
      finishPassthrough(state, mode, "渠道会话准备失败");
      return;
    }
    recordDiag(state, mode, true, "prepare", "会话已准备");
    writePreparedCache(mode, account, session);
    applySessionRewrite(session);
  };
  const runPrepare = function () {
    prepareAttempts++;
    try { adapter.prepare(ctx, account, prepareCb); }
    catch (e) { prepareCb({ stage: "prepare", message: String(e && e.message || e) }, null); }
  };
  if (typeof setTimeout === "function") {
    prepareTimer = setTimeout(function () {
      if (prepareDone) return;
      prepareDone = true;
      recordDiag(state, mode, false, "prepare",
        "prepare 超过总预算 " + prepareBudgetMs + "ms 未完成，快速透传");
      recordMpayDiag(state, { uniSauthPrepareMs: nowMs() - prepareStartedAt,
        uniSauthPrepareAttempts: prepareAttempts,
        uniSauthPrepareTimeout: true });
      finishPassthrough(state, mode, "渠道会话准备超时");
    }, prepareBudgetMs);
  }
  runPrepare();
}

/* ---------------- uni_sauth response 回填 ---------------- */

/* 非严格形态：整串只编码 query 不允许的字节，保留 & = @ / 等分隔符。 */
function encodeQueryAllowed(str) {
  const bytes = utf8Bytes(String(str));
  const allowed = "-_.~!$&'()*+,;=:@/?";
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const ch = String.fromCharCode(b);
    const ok = (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a) ||
      (b >= 0x30 && b <= 0x39) || allowed.indexOf(ch) >= 0;
    out += ok ? ch : "%" + (b < 16 ? "0" : "") + b.toString(16).toUpperCase();
  }
  return out;
}
function buildSauthStr(seedObj, username, strictValues) {
  const map = {};
  for (const k in seedObj) map[k] = seedObj[k];
  if (typeof username === "string") map.username = username;
  const parts = [];
  for (const k in map) {
    const v = map[k] === undefined || map[k] === null ? "" : String(map[k]);
    parts.push(k + "=" + (strictValues ? strictEncode(v) : v));
  }
  const joined = parts.join("&");
  return strictValues ? joined : encodeQueryAllowed(joined);
}

function handleUniSauthResponse(req, resp, pathGameId) {
  if (pathGameId && pathGameId !== GAME_ID) { $done({}); return; }
  const plan = takePlan();
  if (plan && plan.gameId && plan.gameId !== GAME_ID) { $done({}); return; }
  const status = respStatus(resp);
  if (!plan || !isPlainObject(plan.payload) || !resp || !resp.body) {
    $done({}); return;
  }
  const state = loadState();
  const fail = function (reason) {
    recordMpayDiag(state, { stage: "uni_sauth_response", httpStatus: status,
      gameId: GAME_ID, uniSauthBackfill: reason });
    saveState(state);
    $done({});
  };
  if (status !== 200) { fail("http_not_200"); return; }
  const body = safeJson(resp.body, null);
  if (!isPlainObject(body) || (body.code !== 200 && body.code !== "200") ||
      typeof body.unisdk_login_json !== "string") { fail("code_not_200"); return; }
  const loginJson = safeJson(b64decode(body.unisdk_login_json), null);
  if (!isPlainObject(loginJson)) { fail("login_json_invalid"); return; }
  let props = loginJson.props;
  let propsWasString = false;
  if (typeof props === "string") { props = safeJson(props, null); propsWasString = true; }
  if (props === undefined || props === null) props = {};
  if (!isPlainObject(props)) { fail("props_invalid"); return; }

  if (plan.kind === "official") {
    // ma75 原版 official 只回填 SAUTH_JSON，且 sdkuid 须与 plan 一致
    if (String(loginJson.sdkuid || "") !== String(plan.uid || "")) {
      fail("official_uid_mismatch"); return;
    }
    const seed = {};
    for (const k in plan.payload) seed[k] = plan.payload[k];
    delete seed.hostid; delete seed.sdklog;
    for (const k in props) if (k.toUpperCase() === "SAUTH_JSON") delete props[k];
    props.SAUTH_JSON = JSON.stringify(seed);
    loginJson.props = propsWasString ? JSON.stringify(props) : props;
    body.unisdk_login_json = b64encode(JSON.stringify(loginJson));
    recordMpayDiag(state, { stage: "uni_sauth_response", httpStatus: status,
      gameId: GAME_ID, uniSauthBackfill: "official_ok" });
    saveState(state);
    $done({ body: JSON.stringify(body) });
    return;
  }
  const seedObj = {};
  for (const k in plan.payload) seedObj[k] = plan.payload[k];
  seedObj.sdk_udid = String(plan.payload.udid || "");
  const extraSeed = isPlainObject(plan.extraSeed) ? plan.extraSeed : {};
  for (const k in extraSeed) seedObj[k] = extraSeed[k];
  delete seedObj.hostid;
  delete seedObj.sdklog;

  const loginCh = plan.channel || "netease";
  const appCh = plan.appChannel || loginCh;
  const finalUid = String(loginJson.sdkuid || plan.uid || "");
  const username = typeof loginJson.username === "string" ? loginJson.username : "";
  const backfill = {
    SAUTH_JSON: JSON.stringify(seedObj),
    SAUTH_STR: buildSauthStr(seedObj, username, !!plan.strictUrlEncodeValues),
    LOGIN_CHANNEL: loginCh,
    APP_CHANNEL: appCh,
    SOURCE_APP_CHANNEL: appCh,
    SOURCE_PLATFORM: "ad",
    UID: finalUid,
    UIN: finalUid,
    CHANNEL_UID: finalUid,
    SDK_CHANNEL_ID: loginCh,
    SESSION: String(plan.sessionToken || ""),
    EXT_ACCESS_TOKEN: "",
    EXT_ACCOUNT_ID: ""
  };
  if (username) backfill.FULL_UIN = username;
  // ma75 不回填 PLATFORM / PAY_CHANNEL；先删同名大小写变体旧键再写入
  for (const k in props) {
    if (Object.prototype.hasOwnProperty.call(backfill, k.toUpperCase())) delete props[k];
  }
  for (const k in backfill) props[k] = backfill[k];
  loginJson.props = propsWasString ? JSON.stringify(props) : props;
  body.unisdk_login_json = b64encode(JSON.stringify(loginJson));
  recordMpayDiag(state, { stage: "uni_sauth_response", httpStatus: status,
    gameId: GAME_ID, uniSauthBackfill: "ok" });
  saveState(state);
  $done({ body: JSON.stringify(body) });
}

/* ---------------- MPay 扫码桥 ---------------- */

var BRIDGE_CODE_PREFIX = "netease_qr_bridge_";
var MPAY_QR_CV = "c3.15.0";

/* jf_game_id / game_id 形态 xxx-ma75 取最后段。 */
function shortGameId(raw) {
  const s = String(raw || "");
  const idx = s.lastIndexOf("-");
  return idx >= 0 ? s.slice(idx + 1) : s;
}
function queryParam(urlInfo, key) {
  const q = parseQuery(urlInfo.query);
  return q[key] !== undefined ? String(q[key]) : "";
}
function mpayGameId(urlInfo) {
  return shortGameId(queryParam(urlInfo, "jf_game_id") ||
    queryParam(urlInfo, "game_id"));
}

function handleMpayLoginMethodsResponse(req, resp, rawGameId) {
  const state = loadState();
  const gameId = shortGameId(rawGameId);
  const status = respStatus(resp);
  const ready = bridgeReady(state);
  recordMpayDiag(state, { stage: "login_methods", httpStatus: status,
    gameId: gameId, bridgeReady: ready });
  if (gameId !== GAME_ID || status !== 200 || !resp || !resp.body) {
    saveState(state); $done({}); return;
  }
  const data = safeJson(resp.body, null);
  if (!isPlainObject(data)) { saveState(state); $done({}); return; }
  const entry = {
    type: 17,
    name: ready ? "渠道服秒登(扫码)" : "扫码登录",
    login_url: "",
    icon_url: "",
    icon_url_large: "",
    text_color: "",
    hot: true
  };
  if (!Array.isArray(data.entrance) || data.entrance.length === 0 ||
      !Array.isArray(data.entrance[0])) {
    data.entrance = [[entry]];
  } else {
    for (let i = 0; i < data.entrance.length; i++) {
      if (Array.isArray(data.entrance[i])) {
        data.entrance[i] = data.entrance[i].filter(function (item) {
          return !(isPlainObject(item) && Number(item.type) === 17);
        });
      }
    }
    if (ready) data.entrance[0].unshift(entry);
    else data.entrance[0].push(entry);
  }
  // ma75 例外：不设置 select_platform / qrcode_select_platform / select_platforms
  saveState(state);
  if (ready) {
    maybeWarmup(state, "login_methods", function () {
      saveState(state);
      $done({ body: JSON.stringify(data) });
    });
    return;
  }
  $done({ body: JSON.stringify(data) });
}

function handleMpayConfigResponse(req, resp, rawGameId) {
  const state = loadState();
  const gameId = shortGameId(rawGameId);
  const status = respStatus(resp);
  recordMpayDiag(state, { stage: "config", httpStatus: status,
    gameId: gameId, bridgeReady: bridgeReady(state) });
  if (gameId !== GAME_ID || status !== 200 || !resp || !resp.body) {
    saveState(state); $done({}); return;
  }
  const data = safeJson(resp.body, null);
  const cfg = isPlainObject(data) && isPlainObject(data.game) ? data.game.config : null;
  if (!isPlainObject(cfg)) { saveState(state); $done({}); return; }
  const remember = rememberQrOn(state);
  cfg.qrcode_login_allow_third_party_channel = true;
  if (remember) cfg.web_token_persist = true;
  const modules = cfg.modules;
  if (isPlainObject(modules)) {
    if (isPlainObject(modules.login)) {
      modules.login.select_platform = true;
      modules.login.qrcode_select_platform = true;
    }
    let qr = null;
    if (isPlainObject(modules["login.qrcode"])) qr = modules["login.qrcode"];
    else if (isPlainObject(modules.login) && isPlainObject(modules.login.qrcode)) {
      qr = modules.login.qrcode;
    }
    if (qr) {
      qr.enabled = true;
      qr.allow_mobile = 1;
      qr.allow_third_party_channel = true;
      qr.allow_scan_mobile_qrcode = true;
      qr.only_allow_ios_scan = false;
      if (remember) {
        qr.web_token_persist = 1;
        qr.web_token_persist_3party = 1;
      }
    }
  }
  saveState(state);
  if (bridgeReady(state)) {
    maybeWarmup(state, "config", function () {
      saveState(state);
      $done({ body: JSON.stringify(data) });
    });
    return;
  }
  $done({ body: JSON.stringify(data) });
}

function handleMpayCreateLoginRequest(req, urlInfo) {
  const state = loadState();
  const gameId = mpayGameId(urlInfo);
  const cvBefore = queryParam(urlInfo, "cv");
  if (gameId && gameId !== GAME_ID) {
    recordMpayDiag(state, { stage: "create_login_request", gameId: gameId,
      cvBefore: cvBefore, cvAfter: cvBefore, uuidArmed: false });
    saveState(state); $done({}); return;
  }
  recordMpayDiag(state, { stage: "create_login_request", gameId: gameId,
    cvBefore: cvBefore, cvAfter: MPAY_QR_CV, bridgeReady: bridgeReady(state) });
  saveState(state);
  if (cvBefore === MPAY_QR_CV) { $done({}); return; }
  const base = req.url.split("?")[0];
  const parts = urlInfo.query ? urlInfo.query.split("&").filter(Boolean) : [];
  let replaced = false;
  for (let i = 0; i < parts.length; i++) {
    const eq = parts[i].indexOf("=");
    const k = eq >= 0 ? parts[i].slice(0, eq) : parts[i];
    if (k === "cv") { parts[i] = "cv=" + strictEncode(MPAY_QR_CV); replaced = true; }
  }
  if (!replaced) parts.push("cv=" + strictEncode(MPAY_QR_CV));
  $done({ url: base + "?" + parts.join("&") });
}

function handleMpayCreateLoginResponse(req, resp, urlInfo) {
  const state = loadState();
  const gameId = mpayGameId(urlInfo);
  const status = respStatus(resp);
  const ready = bridgeReady(state);
  if (gameId !== GAME_ID || status !== 200 || !resp || !resp.body) {
    recordMpayDiag(state, { stage: "create_login_response", httpStatus: status,
      gameId: gameId, bridgeReady: ready, uuidArmed: false });
    saveState(state); $done({}); return;
  }
  const obj = safeJson(resp.body, null);
  if (!isPlainObject(obj) || typeof obj.uuid !== "string" || !obj.uuid) {
    recordMpayDiag(state, { stage: "create_login_response", httpStatus: status,
      gameId: gameId, bridgeReady: ready, uuidArmed: false });
    saveState(state); $done({}); return;
  }
  if (!ready) {
    state.pendingBridgeQr = null;
    recordMpayDiag(state, { stage: "create_login_response", httpStatus: status,
      gameId: gameId, bridgeReady: false, uuidArmed: false });
    saveState(state); $done({}); return;
  }
  state.pendingBridgeQr = { uuid: obj.uuid, gameId: gameId,
    mode: state.activeMode, createdAt: nowMs() };
  obj.query_interval = 1;
  obj.scanner_guide_text = "正在自动注入安卓渠道服 (" + state.activeMode +
    ")，无需扫码...";
  recordMpayDiag(state, { stage: "create_login_response", httpStatus: status,
    gameId: gameId, bridgeReady: true, uuidArmed: true, queryConfirmed: false,
    reason: "" });
  saveState(state);
  maybeWarmup(state, "create_login", function () {
    saveState(state);
    $done({ body: JSON.stringify(obj) });
  });
}

function handleMpayQrQueryResponse(req, resp, urlInfo) {
  const state = loadState();
  const status = respStatus(resp);
  const uuid = queryParam(urlInfo, "uuid");
  const pending = isPlainObject(state.pendingBridgeQr) ? state.pendingBridgeQr : null;
  const ready = bridgeReady(state);
  let reason = "";
  if (!pending) reason = "pending 未武装（create_login 时桥未就绪或已被清除）";
  else if (!uuid || pending.uuid !== uuid) reason = "query uuid 与武装 uuid 不一致";
  else if (pending.gameId !== GAME_ID) reason = "pending gameId 不符";
  else if (nowMs() - Number(pending.createdAt || 0) >= 120000) {
    reason = "pending 超 120 秒窗口";
  } else if (!ready) reason = bridgeReason(state);
  else if (status !== 200 || !resp || !resp.body) reason = "HTTP " + status;
  if (reason) {
    recordMpayDiag(state, { stage: "qrcode_query", httpStatus: status,
      gameId: pending ? String(pending.gameId || "") : "",
      bridgeReady: ready, uuidArmed: !!pending, queryConfirmed: false,
      reason: reason });
    $done({}); return;
  }
  const obj = safeJson(resp.body, null);
  if (!isPlainObject(obj)) {
    recordMpayDiag(state, { stage: "qrcode_query", httpStatus: status,
      gameId: GAME_ID, bridgeReady: ready, uuidArmed: true,
      queryConfirmed: false, reason: "query 响应非 JSON 对象" });
    $done({}); return;
  }
  delete obj.code;
  delete obj.reason;
  const qr = isPlainObject(obj.qrcode) ? obj.qrcode : {};
  qr.status = 2;
  qr.uuid = uuid;
  qr.valid = 1;
  obj.qrcode = qr;
  obj.login_info = { login_channel: "netease", code: BRIDGE_CODE_PREFIX + uuid };
  pending.confirmedAt = nowMs();
  state.pendingBridgeQr = pending;
  recordMpayDiag(state, { stage: "qrcode_query", httpStatus: status,
    gameId: GAME_ID, bridgeReady: true, uuidArmed: true, queryConfirmed: true,
    reason: "" });
  saveState(state);
  maybeWarmup(state, "qrcode_query", function () {
    saveState(state);
    $done({ body: JSON.stringify(obj) });
  });
}

/* SAUTH_JSON 柔性解码：对象 / JSON 串 / 带引号 / URL 编码 / base64 变体。 */
function decodeSauthJsonFlexible(raw) {
  if (isPlainObject(raw)) return raw;
  if (typeof raw !== "string" || !raw) return null;
  let cur = raw.trim();
  for (let i = 0; i < 4; i++) {
    const parsed = safeJson(cur, null);
    if (isPlainObject(parsed)) return parsed;
    if (typeof parsed === "string") { cur = parsed.trim(); continue; }
    let next = "";
    try { next = decodeURIComponent(cur); } catch (e) { next = ""; }
    if (next && next !== cur) { cur = next.trim(); continue; }
    const dec = b64decode(cur);
    if (dec && dec !== cur) { cur = dec.trim(); continue; }
    break;
  }
  return null;
}

function handleMpayExchangeRequest(req, urlInfo) {
  const state = loadState();
  const hit = String(req.url || "").indexOf(BRIDGE_CODE_PREFIX) >= 0 ||
    String(req.body || "").indexOf(BRIDGE_CODE_PREFIX) >= 0;
  try {
    $persistentStore.write(hit ? JSON.stringify({ at: nowMs(), plain: true }) : "",
      EXCH_KEY);
  } catch (e) { /* ignore */ }
  recordMpayDiag(state, { stage: "exchange_token_request",
    gameId: mpayGameId(urlInfo), exchangeVia: hit ? "plain" : "none" });
  $done({});
}

function handleMpayExchangeResponse(req, resp, urlInfo) {
  const state = loadState();
  const status = respStatus(resp);
  const reqGameId = mpayGameId(urlInfo);
  let mark = null;
  try {
    const rawMark = $persistentStore.read(EXCH_KEY);
    $persistentStore.write("", EXCH_KEY);
    mark = rawMark ? safeJson(rawMark, null) : null;
  } catch (e) { mark = null; }
  if (!isPlainObject(mark)) mark = null;
  const plainFromMark = !!mark && !!mark.plain &&
    Math.abs(nowMs() - Number(mark.at || 0)) <= 15000;
  const hasPlain = plainFromMark ||
    String(req.url || "").indexOf(BRIDGE_CODE_PREFIX) >= 0 ||
    String(req.body || "").indexOf(BRIDGE_CODE_PREFIX) >= 0;
  const pending = isPlainObject(state.pendingBridgeQr) ? state.pendingBridgeQr : null;
  const hasConfirmed = !!pending && Number(pending.confirmedAt || 0) > 0 &&
    nowMs() - Number(pending.confirmedAt) <= 15000 &&
    pending.gameId === GAME_ID;
  const gameOk = !reqGameId || reqGameId === GAME_ID;
  const ready = bridgeReady(state);
  if ((!hasPlain && !hasConfirmed) || !gameOk || !ready) {
    // 真扫码：捕获 login_channel 与第三方 SAUTH_JSON，供 uni_sauth 阶段使用；
    // qrRemember 开时回填 is_remember（ext_info + pc_ext_info）
    let modifiedBody = null;
    if (status === 200 && resp && resp.body) {
      const obj = safeJson(resp.body, null);
      const u = isPlainObject(obj) && isPlainObject(obj.user) ? obj.user : null;
      const ch = u ? String(u.login_channel || "") : "";
      if (ch) {
        state.lastQrChannel = { gameId: reqGameId || GAME_ID, channel: ch,
          createdAt: nowMs() };
        if (ch === "netease") state.lastQrSauth = null;
      }
      if (ch && ch !== "netease" && state.activeMode !== "ios") {
        const pcExt = isPlainObject(u.pc_ext_info) ? u.pc_ext_info : {};
        const topExt = isPlainObject(obj.ext_info) ? obj.ext_info : {};
        let rawExtra = pcExt.extra_unisdk_data || topExt.extra_unisdk_data || "";
        if (typeof rawExtra === "string" && rawExtra) {
          const parsedExtra = safeJson(rawExtra, null);
          if (parsedExtra) rawExtra = parsedExtra;
        }
        const sauthObj = isPlainObject(rawExtra)
          ? decodeSauthJsonFlexible(rawExtra.SAUTH_JSON) : null;
        if (sauthObj) {
          state.lastQrSauth = { gameId: reqGameId || GAME_ID, channel: ch,
            sauth: sauthObj, createdAt: nowMs() };
        }
      }
      if (u && rememberQrOn(state)) {
        if (!isPlainObject(obj.ext_info)) obj.ext_info = {};
        obj.ext_info.is_remember = true;
        if (isPlainObject(u.pc_ext_info)) u.pc_ext_info.is_remember = true;
        modifiedBody = JSON.stringify(obj);
      }
    }
    recordMpayDiag(state, { stage: "exchange_token_response", httpStatus: status,
      gameId: reqGameId || GAME_ID, bridgeReady: ready, exchangeVia: "none" });
    saveState(state);
    if (modifiedBody !== null) $done({ body: modifiedBody });
    else $done({});
    return;
  }
  const via = hasPlain ? "plain" : "confirmed";
  state.pendingBridgeQr = null;
  const payload = buildBridgeUser(state);
  const headers = {};
  const src = (resp && resp.headers) || {};
  for (const k in src) {
    const lower = k.toLowerCase();
    if (lower === "content-length" || lower === "content-encoding" ||
        lower === "transfer-encoding" || lower === "connection" ||
        lower === "x-uni-encryption") continue;
    headers[k] = src[k];
  }
  headerDelete(headers, "Content-Type");
  headerDelete(headers, "Cache-Control");
  headers["Content-Type"] = "application/json; charset=utf-8";
  headers["Cache-Control"] = "no-store";
  recordMpayDiag(state, { stage: "exchange_token_response", httpStatus: status,
    gameId: GAME_ID, bridgeReady: true, exchangeVia: via });
  saveState(state);
  maybeWarmup(state, "exchange", function () {
    saveState(state);
    $done({ status: 200, headers: headers, body: JSON.stringify(payload) });
  });
}

/* users/* 其余接口：请求侧本地应答桥接用户（exchange_token 已在分发层排除）。 */
function handleMpayUsersRequest(req, urlInfo) {
  const state = loadState();
  const identity = isPlainObject(state.bridgeIdentity) ? state.bridgeIdentity : null;
  let hit = false;
  if (identity && identity.uid && identity.token) {
    const pathQuery = urlInfo.path + "?" + (urlInfo.query || "");
    if (pathQuery.indexOf(String(identity.uid)) >= 0 ||
        String(req.body || "").indexOf(String(identity.uid)) >= 0 ||
        String(req.body || "").indexOf(String(identity.token)) >= 0) hit = true;
  }
  recordMpayDiag(state, { stage: "users_request", gameId: mpayGameId(urlInfo) || GAME_ID,
    bridgeUserHit: hit });
  if (!hit) { saveState(state); $done({}); return; }
  const bridge = buildBridgeUser(state);
  let payload;
  if (/realname|aas|anti/i.test(urlInfo.path)) {
    payload = { code: 0, status: 2, realname_status: 2, need_aas: 0,
      verify_status: 0, user: bridge.user };
  } else {
    payload = bridge;
  }
  saveState(state);
  doneLocalResponse(200,
    { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store" },
    JSON.stringify(payload));
}
// Sky Multi-Channel Login — 渠道适配器 A（华为 / 荣耀 / vivo / B站 / 4399）
// 净室编写：依据 SPEC.md 第 11 节核对的协议事实，用自研代码结构实现。
//
// 统一接口（回调风格，见任务约定）：
//   start(ctx, params, done)    done(err, {kind, qrText, url, session, message})
//   poll(ctx, session, done)    done(err, {status:"waiting"|"done"|"expired",
//                                          account:{uid, nick, cred}, message})
//   prepare(ctx, account, done) done(err, {uid, session, loginChannel, appChannel,
//                                          sdkVersion, extraReq, extraSeed, escapeSlash})
// err 为结构化对象 {stage, message, status, code} 或 null。
// account.cred 为长期凭证；prepare 可就地更新 account.cred（续期回存），核心层负责持久化。
//
// 网页回调类渠道（vivo / 4399）：start 给出跳转 URL，核心层 response 规则
// 捕获回调后把结果写入 session.captured 再调 poll：
//   vivo : session.captured = { cookie: "<Cookie 串>", openid }
//   4399 : session.captured = { uid, state, access_token, refresh_token, nick? }

"use strict";

// ---------- 通用小工具（前缀 _ca 避免与核心层 / 其他片段重名） ----------

function _caErr(stage, message, status, code) {
  return {
    stage: stage || "unknown",
    message: message || "未知错误",
    status: typeof status === "number" ? status : null,
    code: code === undefined || code === null ? null : String(code),
  };
}

// 在对象（含一层嵌套 data/result）里按候选字段名依次取值，防御响应结构未知。
function _caPick(obj, names) {
  if (!obj || typeof obj !== "object") return undefined;
  var pools = [obj, obj.data, obj.result, obj.body];
  for (var i = 0; i < pools.length; i++) {
    var p = pools[i];
    if (!p || typeof p !== "object") continue;
    for (var j = 0; j < names.length; j++) {
      if (p[names[j]] !== undefined && p[names[j]] !== null && p[names[j]] !== "") {
        return p[names[j]];
      }
    }
  }
  return undefined;
}

function _caStr(v) {
  return v === undefined || v === null ? "" : String(v);
}

// 统一 HTTP 调用：网络错误 / 非 JSON 时不抛异常，回调 (err, res)，res.json 可能为 null。
function _caHttp(ctx, channelId, stage, method, url, opts, cb) {
  opts = opts || {};
  ctx.http(method, url, opts, function (err, res) {
    if (err) {
      var e = _caErr(stage, "网络请求失败: " + _caStr(err && err.message || err), null, null);
      ctx.logDiag(channelId, stage, false, e.message);
      cb(e, null);
      return;
    }
    res = res || {};
    if (!res.json && typeof res.body === "string" && res.body) {
      try { res.json = JSON.parse(res.body); } catch (ignore) { res.json = null; }
    }
    cb(null, res);
  });
}

// 从响应头里取 Set-Cookie 并合并进已有 Cookie 串。
function _caSplitSetCookie(raw) {
  const text = _caStr(raw);
  const parts = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== ",") continue;
    const rest = text.slice(i + 1);
    // expires 日期里的逗号后面是日期，不符合 name=；多条 Cookie 合并时符合。
    if (/^\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+=/.test(rest)) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map(function (x) { return x.trim(); }).filter(Boolean);
}

function _caMergeSetCookie(oldCookie, headers) {
  if (!headers) return oldCookie || "";
  var raw = null;
  if (Array.isArray(headers)) {
    raw = [];
    headers.forEach(function (h) {
      if (h && typeof h === "object") {
        var k = _caStr(h.name || h.key).toLowerCase();
        if (k === "set-cookie") raw.push(_caStr(h.value));
      }
    });
    if (!raw.length) raw = null;
  } else if (typeof headers === "object") {
    Object.keys(headers).forEach(function (k) {
      if (k.toLowerCase() === "set-cookie") raw = headers[k];
    });
  }
  if (!raw) return oldCookie || "";
  var jar = {};
  _caStr(oldCookie).split(";").forEach(function (pair) {
    var i = pair.indexOf("=");
    if (i > 0) jar[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
  });
  (Array.isArray(raw) ? raw : [raw]).forEach(function (line) {
    _caSplitSetCookie(line).forEach(function (one) {
      var first = one.split(";")[0];
      var i = first.indexOf("=");
      if (i > 0) jar[first.slice(0, i).trim()] = first.slice(i + 1).trim();
    });
  });
  return Object.keys(jar).filter(function (k) { return jar[k] !== ""; })
    .map(function (k) { return k + "=" + jar[k]; }).join("; ");
}

// 设备指纹：不存在时生成并写入 ctx.device(channelId)（核心层持久化），之后复用不重置。
function _caDevice(ctx, channelId, extra) {
  var dev = ctx.device(channelId) || {};
  if (!dev.deviceId) dev.deviceId = ctx.uuid();
  if (!dev.deviceUuid) dev.deviceUuid = dev.deviceId;
  if (!dev.udid) dev.udid = ctx.md5(dev.deviceId + ":" + channelId);
  if (extra) {
    Object.keys(extra).forEach(function (k) {
      if (dev[k] === undefined) dev[k] = extra[k];
    });
  }
  return dev;
}

function _caPrepareOut(id, sdkVersion, uid, session, extraReq, extraSeed, escapeSlash) {
  return {
    uid: _caStr(uid),
    session: _caStr(session),
    loginChannel: id,
    // SPEC 4.2：渠道模式下 login_channel / app_channel / source_* 均为渠道 id。
    appChannel: id,
    sdkVersion: sdkVersion,
    extraReq: extraReq || {},
    extraSeed: extraSeed || {},
    escapeSlash: !!escapeSlash,
  };
}

// =====================================================================
// 华为 huawei（SPEC 6.2）— 协议事实已核对（2026-12-28），自研实现
// =====================================================================

var _HW = {
  appId: "100685413",
  cpId: "900086000000106632",
  packageName: "com.netease.sky.huawei",
  sdkVersion: "6.1.0.301",
  accountVer: "53000",
  qrHost: "https://id1.cloud.huawei.com",
  asHost: "https://setting1.hicloud.com",
  oauthHost: "https://oauth-login.platform.hicloud.com",
  gameApi: "https://jgw-drcn.jos.dbankcloud.cn/gameservice/api/gbClientApi",
  ua: "com.huawei.hwid/5.3.0.312 (Linux; Android 12; SM-G9910) RestClient/5.3.0.312",
};

function _hwDevice(ctx) {
  var dev = _caDevice(ctx, "huawei", {});
  if (!dev.deviceUuid || dev.deviceUuid === dev.deviceId) dev.deviceUuid = ctx.uuid();
  if (!dev.hwDeviceId || dev.hwDeviceId.length !== 64) dev.hwDeviceId = ctx.rand(64);
  dev.brand = "HUAWEI";
  dev.manufacturer = "HUAWEI";
  dev.phoneType = "ALN-AL00";
  dev.androidVersion = "12";
  dev.deviceIdType = 4;
  return dev;
}

function _hwCtrId(ctx) {
  return String(ctx.now()) + ctx.rand(19).replace(/[a-f]/g, function (c) {
    return String(c.charCodeAt(0) % 10);
  });
}

function _hwAccountPost(ctx, stage, url, body, ctype, cookie, cb) {
  var headers = {
    "Content-Type": ctype,
    "Authorization": String(ctx.now()),
    "User-Agent": _HW.ua,
  };
  if (cookie) headers.Cookie = cookie;
  _caHttp(ctx, "huawei", stage, "POST", url + "&ctrID=" + _hwCtrId(ctx), {
    headers: headers, body: body,
  }, function (err, res) {
    if (err) { cb(err, null); return; }
    res.cookie = _caMergeSetCookie(cookie || "", res.headers);
    cb(null, res);
  });
}

function _hwXmlTag(xml, tag) {
  var m = String(xml || "").match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">"));
  if (!m) return "";
  return m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function _hwXmlEsc(s) {
  return _caStr(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// serviceToken 静默换 accessToken（silent_token）；force 忽略缓存。
function _hwAccessToken(ctx, account, force, done) {
  var cred = account.cred || (account.cred = {});
  var now = ctx.now();
  if (!force && cred.accessToken && cred.accessExpireAt && cred.accessExpireAt - 60000 > now) {
    done(null, cred.accessToken);
    return;
  }
  var st = _caStr(cred.serviceToken);
  if (st.length < 20) {
    done(_caErr("huawei.accessToken", "缺少 serviceToken，请重新扫码/网页登录"), null);
    return;
  }
  var dev = _hwDevice(ctx);
  var transformed = st.slice(0, 20) + ctx.sha256(st + ":" + _HW.packageName);
  var url = _HW.oauthHost + "/oauth2/v3/silent_token?client_id=" + _HW.appId +
    "&sdkVersion=61400300&ctrID=" + _hwCtrId(ctx);
  _caHttp(ctx, "huawei", "huawei.accessToken", "POST", url, {
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": String(ctx.now()),
      "User-Agent": _HW.ua,
    },
    form: {
      grant_type: "service_token",
      service_token: transformed,
      scope: "openid",
      device_type: "6",
      package_name: _HW.packageName,
      siteId: "1",
      device_id: dev.deviceUuid,
      need_code: "true",
      client_id: _HW.appId,
    },
  }, function (err, res) {
    if (err) { done(err, null); return; }
    var j = res.json || {};
    if (!j.access_token || j.error) {
      ctx.logDiag("huawei", "huawei.accessToken", false,
        "status=" + res.status + " error=" + _caStr(j.error));
      done(_caErr("huawei.accessToken",
        "accessToken 换取失败，serviceToken 可能已失效，请重新登录",
        res.status, j.error), null);
      return;
    }
    cred.accessToken = _caStr(j.access_token);
    if (j.open_id) cred.openId = _caStr(j.open_id);
    var expireIn = Number(j.expire_in || j.expires_in || 3600);
    cred.accessExpireAt = ctx.now() + expireIn * 1000;
    ctx.logDiag("huawei", "huawei.accessToken", true, "expire_in=" + expireIn);
    done(null, cred.accessToken);
  });
}

// accessToken 换 gameAuthSign；rtnCode=2 时强制刷新 accessToken 重试一次。
function _hwGameAuth(ctx, account, retried, done) {
  _hwAccessToken(ctx, account, retried, function (err, accessToken) {
    if (err) { done(err, null); return; }
    var dev = _hwDevice(ctx);
    _caHttp(ctx, "huawei", "huawei.gameAuthSign", "POST", _HW.gameApi, {
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": "com.huawei.hms.game/6.14.0.300 (Linux; Android 12; " +
          dev.phoneType + ") RestClient/7.0.6.300",
      },
      form: {
        hmsSdkVersionCode: 60100302,
        hmsSdkVersionName: "6.1.0.302",
        hmsApkVersionName: "6.14.0.302",
        hmsApkVersionCode: 61400302,
        kitver: 61400300,
        thirdAppVersion: "1.5.99",
        clientPackage: "com.huawei.gamebox",
        locale: "zh_CN",
        timeZone: "Asia/Shanghai",
        serviceType: 47,
        odm: 0,
        countryCode: "CN",
        deviceId: dev.hwDeviceId,
        deviceIdType: dev.deviceIdType,
        brand: dev.brand,
        manufacturer: dev.manufacturer,
        phoneType: dev.phoneType,
        androidVersion: dev.androidVersion,
        method: "client.hms.gs.getGameAuthSign",
        appId: _HW.appId,
        cpId: _HW.cpId,
        gamePackage: _HW.packageName,
        idType: 2,
        gamePopTime: 0,
        extraBody: "json=" + JSON.stringify({ appId: _HW.appId }),
        accessToken: accessToken,
      },
    }, function (herr, res) {
      if (herr) { done(herr, null); return; }
      var j = res.json || {};
      if (!retried && (String(j.rtnCode) !== "0" || !j.playerId ||
          !j.gameAuthSign || !j.ts)) {
        // 缓存 accessToken 可能已被服务端提前失效（不只 rtnCode=2）：
        // 强制刷新后重试一次，避免间歇 prepare 失败透传（r4）。
        ctx.logDiag("huawei", "huawei.gameAuthSign", false,
          "rtnCode=" + _caStr(j.rtnCode) + "，刷新重试");
        account.cred.accessToken = "";
        account.cred.accessExpireAt = 0;
        _hwGameAuth(ctx, account, true, done);
        return;
      }
      if (String(j.rtnCode) !== "0" || !j.playerId || !j.gameAuthSign || !j.ts) {
        ctx.logDiag("huawei", "huawei.gameAuthSign", false,
          "status=" + res.status + " rtnCode=" + _caStr(j.rtnCode));
        done(_caErr("huawei.gameAuthSign", "gameAuthSign 请求失败",
          res.status, j.rtnCode), null);
        return;
      }
      done(null, {
        playerId: _caStr(j.playerId),
        gameAuthSign: _caStr(j.gameAuthSign),
        ts: j.ts,
        playerLevel: j.playerLevel === undefined ? "1" : _caStr(j.playerLevel),
      });
    });
  });
}

var _huawei = {
  id: "huawei",
  name: "华为",
  sdkVersion: _HW.sdkVersion,
  loginKind: "qr",
  tested: true,

  // 申请二维码：响应 qrToken/content/qrCode；content 同时是本机网页登录地址。
  start: function (ctx, params, done) {
    _hwDevice(ctx);
    var url = _HW.qrHost + "/DimensionalCode/getqrInfo?Version=" + _HW.accountVer +
      "&cVersion=HwID_5.3.0.312&blackScreen=0&appBrand=HUAWEI";
    var body = "version=53000&appID=com.huawei.hwid&loginChannel=7000700" +
      "&reqClientType=701&confirmFlag=1&lang=zh_CN";
    _hwAccountPost(ctx, "huawei.qrCreate", url, body,
      "application/x-www-form-urlencoded; charset=UTF-8", "", function (err, res) {
        if (err) { done(err, null); return; }
        var j = res.json || {};
        if (!j.qrToken || !j.content) {
          ctx.logDiag("huawei", "huawei.qrCreate", false, "status=" + res.status);
          done(_caErr("huawei.qrCreate",
            "华为二维码获取失败（HTTP " + res.status + "），稍后重试", res.status), null);
          return;
        }
        ctx.logDiag("huawei", "huawei.qrCreate", true, "二维码已生成");
        done(null, {
          kind: "qr",
          qrText: _caStr(j.content),
          url: _caStr(j.content),
          session: {
            qrToken: _caStr(j.qrToken),
            qrCode: _caStr(j.qrCode),
            cookie: res.cookie || "",
            createdAt: ctx.now(),
          },
          message: "任意手机扫码，或点「网页登录」登录华为账号；" +
            "登录后切回本页前台等待确认，不要关闭本页",
        });
      });
  },

  // 轮询 async：响应出现 userID 即已确认，再 XML 换 serviceToken。
  poll: function (ctx, session, done) {
    session = session || {};
    if (!session.qrToken) {
      done(null, { status: "expired", message: "二维码会话不存在，请重新添加账号" });
      return;
    }
    var url = _HW.qrHost + "/DimensionalCode/async?Version=" + _HW.accountVer +
      "&cVersion=HwID_5.3.0.312&blackScreen=0&appBrand=HUAWEI";
    _hwAccountPost(ctx, "huawei.qrPoll", url,
      "qrToken=" + encodeURIComponent(session.qrToken),
      "application/x-www-form-urlencoded; charset=UTF-8",
      session.cookie || "", function (err, res) {
        if (err) { done(err, null); return; }
        var scan = res.json || {};
        if (!scan.userID) {
          done(null, {
            status: "waiting",
            message: "等待扫码确认",
            session: Object.assign({}, session, { cookie: res.cookie || "" }),
          });
          return;
        }
        var dev = _hwDevice(ctx);
        var xml = '<?xml version="1.0" encoding="UTF-8"?><LoginByQrCodeReq>' +
          "<version>" + _HW.accountVer + "</version>" +
          "<accountType>" + _hwXmlEsc(scan.accountType || "0") + "</accountType>" +
          "<userAccount>" + _hwXmlEsc(scan.userAccount || "") + "</userAccount>" +
          "<userID>" + _hwXmlEsc(scan.userID) + "</userID>" +
          "<qrCode>" + _hwXmlEsc(session.qrCode || "") + "</qrCode>" +
          "<qrSiteID>" + _hwXmlEsc(scan.siteID || "1") + "</qrSiteID>" +
          "<code>" + _hwXmlEsc(scan.code || "") + "</code>" +
          "<appID>com.huawei.hwid</appID>" +
          "<reqClientType>7</reqClientType><loginChannel>7000000</loginChannel>" +
          "<osVersion>12</osVersion><plmn></plmn>" +
          "<uuid>" + _hwXmlEsc(dev.deviceUuid) + "</uuid>" +
          "<languageCode>zh_CN</languageCode><deviceSecure>0</deviceSecure>" +
          "<mainAcctLogin>1</mainAcctLogin><clientID></clientID><riskToken></riskToken>" +
          "<deviceInfo><deviceID>" + _hwXmlEsc(dev.deviceUuid) + "</deviceID>" +
          "<deviceType>6</deviceType><terminalType>Android</terminalType></deviceInfo>" +
          "<loginType>1</loginType></LoginByQrCodeReq>";
        var exUrl = _HW.asHost + "/AccountServer/IDM/loginByQrCode?Version=" +
          _HW.accountVer + "&cVersion=HwID_5.3.0.312&blackScreen=0&appBrand=HUAWEI";
        _hwAccountPost(ctx, "huawei.serviceToken", exUrl, xml,
          "text/html; charset=UTF-8", res.cookie || "", function (err2, res2) {
            if (err2) { done(err2, null); return; }
            var st = _hwXmlTag(res2.body, "serviceToken");
            if (!st) {
              ctx.logDiag("huawei", "huawei.serviceToken", false,
                "status=" + res2.status);
              done(_caErr("huawei.serviceToken",
                "换取 serviceToken 失败，请重新扫码", res2.status), null);
              return;
            }
            var nick = _hwXmlTag(res2.body, "nickName") ||
              _caStr(scan.userAccount || scan.userID);
            ctx.logDiag("huawei", "huawei.login", true, "serviceToken 已保存");
            done(null, {
              status: "done",
              account: {
                uid: _caStr(scan.userID),
                nick: nick,
                cred: {
                  serviceToken: st,
                  userId: _caStr(scan.userID),
                  nick: nick,
                  accessToken: "",
                  accessExpireAt: 0,
                },
              },
              message: "华为登录成功",
            });
          });
      });
  },

  prepare: function (ctx, account, done) {
    if (!account || !account.cred || !account.cred.serviceToken) {
      done(_caErr("huawei.prepare", "未保存华为凭证，请先登录"), null);
      return;
    }
    _hwGameAuth(ctx, account, false, function (err, ga) {
      if (err) { done(err, null); return; }
      ctx.logDiag("huawei", "huawei.prepare", true, "playerId 已取得");
      var realname = JSON.stringify({ realname_type: 0, duration: 0 });
      var extraReq = {
        is_unisdk_guest: 0,
        anonymous: "",
        get_access_token: "1",
        extra_data: ga.playerLevel,
        timestamp: _caStr(ga.ts),
        realname: realname,
      };
      var extraSeed = {
        anonymous: "",
        get_access_token: "1",
        extra_data: ga.playerLevel,
        timestamp: _caStr(ga.ts),
        realname: realname,
      };
      var out = _caPrepareOut("huawei", _HW.sdkVersion, ga.playerId,
        ga.gameAuthSign, extraReq, extraSeed);
      out.strictUrlEncodeValues = true;
      done(null, out);
    });
  },
};

// =====================================================================
// 荣耀 honor_sdk（SPEC 6.3 / 11.2）— 协议事实已核对，自研实现
// =====================================================================

var _HONOR = {
  appId: "104450825",
  packageName: "com.netease.sky.honor",
  sdkVersion: "2.0.17.301",
  accountApp: "com.hihonor.id",
  accountVer: "9.0.2.351",
  ifaceVer: "60101",
  gameCenterApi: "https://gamecenter-api-drcn.hispace.hihonorcloud.com",
  apkVer: 20014303,
  apkVerName: "2.0.14.301",
  coreVer: "80014303",
  areaId: "1",
  chId: "HONOR_01",
  amsPkg: "com.hihonor.gameassistant.gameservice",
  sites: {
    "1": ["hnid-drcn.cloud.hihonor.com", "hnid-drcn.platform.hihonorcloud.com", "login.platform.hihonorcloud.com"],
    "5": ["hnid-dra.cloud.hihonor.com", "hnid-dra.platform.hihonorcloud.com", "hnoauth-login-dra.cloud.hihonor.com"],
    "7": ["hnid-dre.cloud.hihonor.com", "hnid-dre.platform.hihonorcloud.com", "hnoauth-login-dre.cloud.hihonor.com"],
    "8": ["hnid-drru.cloud.hihonor.com", "hnid-drru.platform.hihonorcloud.com", "hnoauth-login-drru.cloud.hihonor.com"]
  }
};

function _honorDevice(ctx) {
  var dev = ctx.device("honor_sdk") || {};
  if (!dev.accountDeviceId) dev.accountDeviceId = ctx.uuid();
  if (!dev.gameDeviceId || dev.gameDeviceId.length !== 64) dev.gameDeviceId = ctx.rand(64);
  dev.brand = "HONOR";
  dev.manufacturer = "HONOR";
  dev.phoneType = "PGT-AN10";
  dev.androidVersion = "13";
  return dev;
}

function _honorSite(siteId) {
  return _HONOR.sites[_caStr(siteId)] || _HONOR.sites["1"];
}

function _honorCtrId(ctx) {
  return String(ctx.now()) + ctx.rand(19).replace(/[a-f]/g, function (c) {
    return String(c.charCodeAt(0) % 10);
  });
}

function _honorAccountUrl(ctx, host, path, withClientId) {
  var q = {
    Version: _HONOR.ifaceVer,
    cVersion: "HiHonorID_" + _HONOR.accountVer,
    blackScreen: "0",
    appBrand: "HONOR",
    ctrID: _honorCtrId(ctx)
  };
  if (withClientId) q.client_id = _HONOR.appId;
  return "https://" + host + path + "?" + ctx.qs(q);
}

function _honorAccountPost(ctx, stage, url, body, ctype, cookie, headerOverride, cb) {
  var dev = _honorDevice(ctx);
  var headers = {
    "Content-Type": ctype,
    "x-apk-version": _HONOR.accountVer,
    PKG: _HONOR.accountApp,
    UUID: dev.accountDeviceId,
    Authorization: String(ctx.now())
  };
  if (headerOverride) {
    Object.keys(headerOverride).forEach(function (k) {
      if (headerOverride[k] === null) delete headers[k];
      else headers[k] = headerOverride[k];
    });
  }
  if (cookie) headers.Cookie = cookie;
  _caHttp(ctx, "honor_sdk", stage, "POST", url, {
    headers: headers,
    body: body,
    autoRedirect: false,
    autoCookie: false
  }, function (err, res) {
    if (err) { cb(err, null); return; }
    res.cookie = _caMergeSetCookie(cookie || "", res.headers);
    cb(null, res);
  });
}

function _honorXmlEsc(s) {
  return _caStr(s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function _honorXmlTag(xml, tag) {
  var m = String(xml || "").match(new RegExp("<" + tag + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + tag + ">", "i"));
  if (!m) return "";
  return m[1].trim().replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function _honorTInfo(ctx, openId, accessToken) {
  var dev = _honorDevice(ctx);
  return {
    openId: openId || "",
    accessToken: accessToken || "",
    randomId: dev.gameDeviceId,
    chId: _HONOR.chId,
    pName: _HONOR.packageName,
    apkVer: _HONOR.apkVer,
    apkVerName: _HONOR.apkVerName,
    hman: dev.brand,
    htype: dev.phoneType,
    osVer: dev.androidVersion,
    language: "zh_CN"
  };
}

function _honorGamePost(ctx, stage, path, body, cb) {
  var dev = _honorDevice(ctx);
  _caHttp(ctx, "honor_sdk", stage, "POST", _HONOR.gameCenterApi + path, {
    headers: {
      "Content-Type": "application/json",
      apkVer: String(_HONOR.apkVer),
      "core-version": _HONOR.coreVer,
      "Area-Id": _HONOR.areaId,
      "sdk-version": _HONOR.coreVer,
      "x-uuid": dev.gameDeviceId
    },
    body: JSON.stringify(body),
    autoRedirect: false,
    autoCookie: false
  }, cb);
}

function _honorParseUnion(j) {
  if (!j || typeof j !== "object") return null;
  if (j.errorCode !== undefined && j.errorCode !== null && String(j.errorCode) !== "0") return null;
  var wrap = (j.loginData && typeof j.loginData === "object") ? j.loginData :
    ((j.data && typeof j.data === "object") ? j.data : {});
  if (wrap.errorCode !== undefined && wrap.errorCode !== null && String(wrap.errorCode) !== "0") return null;
  var data = (wrap.data && typeof wrap.data === "object") ? wrap.data : wrap;
  var union = data.unionToken;
  if (!union || typeof union !== "object" || !union.openId || !union.token) return null;
  return {
    unionToken: union,
    displayName: _caStr(data.displayName)
  };
}

function _honorApplyUnion(ctx, account, parsed, diag) {
  var cred = account.cred || (account.cred = {});
  cred.unionToken = parsed.unionToken;
  if (parsed.displayName) cred.nick = parsed.displayName;
  cred.updatedAt = ctx.now();
  ctx.logDiag("honor_sdk", "honor.prepare", true, diag);
  var realname = JSON.stringify({ realname_type: 0, duration: 0 });
  return _caPrepareOut("honor_sdk", _HONOR.sdkVersion,
    parsed.unionToken.openId, parsed.unionToken.token,
    { is_unisdk_guest: 0, get_access_token: "1", realname: realname },
    { realname: realname }, false);
}

function _honorConfigLogin(ctx, account, cb) {
  var cred = account.cred || {};
  var union = cred.unionToken || {};
  if (!union.openId || !union.token) {
    cb(_caErr("honor.configLogin", "无已保存 unionToken"), null);
    return;
  }
  _honorGamePost(ctx, "honor.configLogin", "/game/union/sdk/v1/aggregate/configLogin", {
    amsPackageName: _HONOR.amsPkg,
    appVersionCode: 0,
    realNameAuthMode: 0,
    scene: 0,
    trackingStr: "",
    tInfo: _honorTInfo(ctx, _caStr(union.openId), _caStr(union.token))
  }, function (err, res) {
    if (err) { cb(err, null); return; }
    var parsed = _honorParseUnion(res.json || {});
    if (!parsed) {
      cb(_caErr("honor.configLogin", "configLogin 未返回新 unionToken", res.status), null);
      return;
    }
    cb(null, parsed);
  });
}

function _honorAggregate(ctx, account, cb, opts) {
  opts = opts || {};
  var cred = account.cred || (account.cred = {});
  var st = _caStr(cred.serviceToken);
  if (st.length < 20) {
    cb(_caErr("honor.oauthCode", "serviceToken 缺失或过短，请重新登录"), null);
    return;
  }
  var dev = _honorDevice(ctx);
  var siteId = _caStr(cred.siteId || "1");
  var url = _honorAccountUrl(ctx, _honorSite(siteId)[2], "/oauth2/v3/silent_token", true);
  var transformed = st.slice(0, 20) + ctx.sha256(st + ":" + _HONOR.packageName);
  var silentForm = {
    grant_type: "service_token",
    service_token: transformed,
    scope: "openid",
    device_type: "6",
    package_name: _HONOR.packageName,
    siteId: siteId,
    device_id: dev.accountDeviceId,
    need_code: "true",
    app_version: "",
    client_id: _HONOR.appId
  };
  // 只有用户在面板点「确认授权」后才带授权标志；续期路径永不自动授权
  if (opts.grantPermission) silentForm.isPermissionGranted = "1";
  _honorAccountPost(ctx, "honor.oauthCode", url, ctx.qs(silentForm),
    "application/x-www-form-urlencoded; charset=UTF-8", "", {
    PKG: _HONOR.packageName,
    APPID: _HONOR.appId,
    UID: _caStr(cred.userId),
    Authorization: null
  }, function (err, res) {
    if (err) { cb(err, null); return; }
    var code = _caStr((res.json || {}).code);
    if (!code) {
      var errCode = _caStr((res.json || {}).error);
      var subErr = _caStr((res.json || {}).sub_error);
      var oauthErr = _caErr("honor.oauthCode",
        "OAuth code 换取失败，serviceToken 可能已失效", res.status,
        errCode || subErr);
      // 1301 = 账号尚未授权此游戏，可由用户确认授权后重试
      if (errCode === "1301" || subErr === "1301") oauthErr.needGrant = true;
      cb(oauthErr, null);
      return;
    }
    _honorGamePost(ctx, "honor.aggregate", "/game/union/sdk/v1/aggregate/login", {
      amsPackageName: _HONOR.amsPkg,
      appId: _HONOR.appId,
      oauthCode: code,
      realNameAuthMode: 0,
      scene: 0,
      trackingStr: "",
      tInfo: _honorTInfo(ctx, "", "")
    }, function (err2, res2) {
      if (err2) { cb(err2, null); return; }
      var parsed = _honorParseUnion(res2.json || {});
      if (!parsed) {
        cb(_caErr("honor.aggregate", "聚合登录未返回 unionToken", res2.status), null);
        return;
      }
      cb(null, parsed);
    });
  });
}

var _honor = {
  id: "honor_sdk",
  name: "荣耀",
  sdkVersion: _HONOR.sdkVersion,
  loginKind: "qr",
  tested: false,

  start: function (ctx, params, done) {
    _honorDevice(ctx);
    var url = _honorAccountUrl(ctx, _honorSite("1")[0], "/DimensionalCode/getqrInfo", false);
    _honorAccountPost(ctx, "honor.qrCreate", url, ctx.qs({
      version: _HONOR.ifaceVer,
      appID: _HONOR.accountApp,
      loginChannel: "7000700",
      reqClientType: "701",
      confirmFlag: "1",
      lang: "zh_CN"
    }), "application/x-www-form-urlencoded; charset=UTF-8", "", null, function (err, res) {
      if (err) { done(err, null); return; }
      var j = res.json || {};
      var content = _caStr(j.content);
      var qrToken = _caStr(j.qrToken);
      var q = {};
      var qi = content.indexOf("?");
      if (qi >= 0) q = ctx.parseQuery(content.slice(qi + 1).split("#")[0]);
      var qrCode = _caStr(q.qRCode || j.qrCode);
      var qrSiteID = _caStr(q.qrSiteID || "1");
      if (!content || !qrToken || !qrCode) {
        ctx.logDiag("honor_sdk", "honor.qrCreate", false, "status=" + res.status);
        done(_caErr("honor.qrCreate", "荣耀二维码获取失败（HTTP " + res.status + "），稍后重试", res.status), null);
        return;
      }
      ctx.logDiag("honor_sdk", "honor.qrCreate", true, "二维码已生成");
      done(null, {
        kind: "qr",
        qrText: content,
        url: content,
        session: {
          qrToken: qrToken,
          qrCode: qrCode,
          qrSiteID: qrSiteID,
          cookie: res.cookie || "",
          createdAt: ctx.now()
        },
        message: "任意手机扫码，或点「网页登录」登录荣耀账号；登录后切回本页前台等待确认，不要关闭本页"
      });
    });
  },

  poll: function (ctx, session, done) {
    session = session || {};
    // 未授权暂存阶段：凭证只存服务端 pendingLogin（5 分钟），
    // 面板点「确认授权」(confirm=1) 才带授权标志重试；失败保留暂存可重试，
    // 关弹窗走 /api/login/cancel 清暂存，过期自动失效。
    if (session.stage === "grant") {
      var grantSession = {
        stage: "grant",
        grantCred: session.grantCred || null,
        grantUid: _caStr(session.grantUid),
        grantNick: _caStr(session.grantNick),
        grantAt: Number(session.grantAt || 0)
      };
      if (!grantSession.grantCred ||
          ctx.now() - grantSession.grantAt > 300000) {
        done(null, { status: "expired", message: "授权已过期，请重新扫码" });
        return;
      }
      if (!session.confirm) {
        done(null, { status: "need_grant",
          message: "该账号尚未授权此游戏，请确认未登错账号或选错渠道后点「确认授权」",
          session: grantSession });
        return;
      }
      var grantAccount = {
        uid: grantSession.grantUid,
        nick: grantSession.grantNick,
        cred: grantSession.grantCred
      };
      _honorAggregate(ctx, grantAccount, function (gerr, parsed) {
        if (gerr) {
          done(null, { status: "need_grant",
            message: "荣耀授权失败，可重试：" + _caStr(gerr.message),
            session: grantSession });
          return;
        }
        _honorApplyUnion(ctx, grantAccount, parsed, "确认授权后聚合成功");
        grantAccount.nick = grantAccount.cred.nick || grantSession.grantNick;
        ctx.logDiag("honor_sdk", "honor.login", true, "授权后 unionToken 已保存");
        done(null, { status: "done", account: grantAccount, message: "荣耀登录成功" });
      }, { grantPermission: true });
      return;
    }
    if (!session.qrToken) {
      done(null, { status: "expired", message: "二维码会话不存在，请重新添加账号" });
      return;
    }
    var qrSiteID = _caStr(session.qrSiteID || "1");
    var url = _honorAccountUrl(ctx, _honorSite(qrSiteID)[0], "/DimensionalCode/async", false);
    _honorAccountPost(ctx, "honor.qrPoll", url, ctx.qs({ qrToken: session.qrToken }),
      "application/x-www-form-urlencoded; charset=UTF-8", session.cookie || "", null,
      function (err, res) {
        if (err) { done(err, null); return; }
        var scan = res.json || {};
        var resultCode = scan.resultCode === undefined ? "0" : String(scan.resultCode);
        var nextSession = Object.assign({}, session, { cookie: res.cookie || "" });
        if (resultCode === "103000201") {
          done(null, { status: "expired", message: "荣耀二维码已过期，请重新添加账号" });
          return;
        }
        if (resultCode === "103000202") {
          done(null, { status: "waiting", message: "已扫码，请在荣耀账号页面确认", session: nextSession });
          return;
        }
        if (resultCode !== "0" || !scan.userID || !scan.code) {
          done(null, { status: "waiting", message: "等待扫码确认", session: nextSession });
          return;
        }
        var site = _caStr(scan.siteID || "1");
        var dev = _honorDevice(ctx);
        var xml = '<?xml version="1.0" encoding="UTF-8"?><LoginByQrCodeReq>' +
          "<version>" + _HONOR.ifaceVer + "</version>" +
          "<accountType>" + _honorXmlEsc(scan.accountType || "0") + "</accountType>" +
          "<userAccount>" + _honorXmlEsc(scan.userAccount || "") + "</userAccount>" +
          "<userID>" + _honorXmlEsc(scan.userID) + "</userID>" +
          "<qrCode>" + _honorXmlEsc(session.qrCode || "") + "</qrCode>" +
          "<qrSiteID>" + _honorXmlEsc(qrSiteID) + "</qrSiteID>" +
          "<code>" + _honorXmlEsc(scan.code) + "</code>" +
          "<appID>" + _HONOR.accountApp + "</appID>" +
          "<reqClientType>7</reqClientType><loginChannel>7000000</loginChannel>" +
          "<osVersion>" + dev.androidVersion + "</osVersion><plmn></plmn>" +
          "<uuid>" + _honorXmlEsc(dev.accountDeviceId) + "</uuid>" +
          "<languageCode>zh_CN</languageCode><deviceSecure>0</deviceSecure>" +
          "<mainAcctLogin>1</mainAcctLogin><clientID></clientID>" +
          "<riskToken>" + _honorXmlEsc(scan.riskToken || "") + "</riskToken>" +
          "<deviceInfo><deviceID>" + _honorXmlEsc(dev.accountDeviceId) + "</deviceID>" +
          "<deviceType>6</deviceType><terminalType>Android</terminalType></deviceInfo>" +
          "<loginType>1</loginType></LoginByQrCodeReq>";
        var exUrl = _honorAccountUrl(ctx, _honorSite(site)[1], "/AccountServer/IDM/loginByQrCode", false);
        _honorAccountPost(ctx, "honor.serviceToken", exUrl, xml,
          "text/html; charset=UTF-8", res.cookie || "", null, function (err2, res2) {
            if (err2) { done(err2, null); return; }
            var st = _honorXmlTag(res2.body, "serviceToken");
            if (!st) {
              done(_caErr("honor.serviceToken", "换取 serviceToken 失败，请重新扫码", res2.status), null);
              return;
            }
            var userId = _honorXmlTag(res2.body, "userID") || _caStr(scan.userID);
            var nick = _honorXmlTag(res2.body, "nickName") || _caStr(scan.userAccount || userId);
            var account = {
              uid: userId,
              nick: nick,
              cred: {
                serviceToken: st,
                siteId: site,
                userId: userId,
                nick: nick,
                unionToken: null,
                updatedAt: ctx.now()
              }
            };
            _honorAggregate(ctx, account, function (aerr, parsed) {
              if (aerr && aerr.needGrant) {
                done(null, { status: "need_grant",
                  message: "该账号尚未授权此游戏，请确认未登错账号或选错渠道后点「确认授权」",
                  session: { stage: "grant", grantCred: account.cred,
                    grantUid: userId, grantNick: nick, grantAt: ctx.now() } });
                return;
              }
              if (aerr) { done(aerr, null); return; }
              _honorApplyUnion(ctx, account, parsed, "登录聚合成功");
              account.nick = account.cred.nick || nick;
              ctx.logDiag("honor_sdk", "honor.login", true, "unionToken 已保存");
              done(null, { status: "done", account: account, message: "荣耀登录成功" });
            });
          });
      });
  },

  prepare: function (ctx, account, done) {
    if (!account || !account.cred || (!account.cred.unionToken && !account.cred.serviceToken)) {
      done(_caErr("honor.prepare", "未保存荣耀凭证，请先登录"), null);
      return;
    }
    var cred = account.cred;
    var cached = function () {
      if (cred.unionToken && cred.unionToken.openId && cred.unionToken.token) {
        done(null, _honorApplyUnion(ctx, account,
          { unionToken: cred.unionToken, displayName: "" }, "续期失败，沿用缓存 unionToken"));
        return true;
      }
      return false;
    };
    var aggregate = function () {
      _honorAggregate(ctx, account, function (err, parsed) {
        if (err) {
          if (!cached()) done(err, null);
          return;
        }
        done(null, _honorApplyUnion(ctx, account, parsed, "serviceToken 聚合续期成功"));
      });
    };
    if (cred.unionToken && cred.unionToken.openId && cred.unionToken.token) {
      _honorConfigLogin(ctx, account, function (err, parsed) {
        if (!err && parsed) {
          done(null, _honorApplyUnion(ctx, account, parsed, "configLogin 续期成功"));
          return;
        }
        if (cred.serviceToken) aggregate();
        else if (!cached()) done(err, null);
      });
    } else {
      aggregate();
    }
  }
};

// =====================================================================
// vivo nearme_vivo（SPEC 6.4 / 11.3）— 扫码 / 网页授权 + 小号选择
// 扫码走 passport.vivo.com.cn 的 safe 信封（同步原版 v2.1.x 机制）：
// 参数串 AES-128-CBC（固定 IV）加密为 hex，随机 AES 密钥经 vivo
// RSA 公钥 PKCS#1 v1.5 加密为 base64；响应 enc:<hex> 同密钥解密。
// 加密原语复用九游的 chB_aes*/chB_rsa*/chB_parseSpki（函数声明提升，
// 调用时已定义）。成功后 cookie jar 走既有 union 拉小号/选小号保存，
// union 拉不到时先走 authorize 兜底再重试。MITM 域名不新增。

var _VIVO = {
  packageName: "com.netease.sky.vivo",
  sdkVersion: "4.7.2.0",
  loginUrl: "https://passport.vivo.com.cn/#/login?client_id=67&redirect_uri=" +
    "https%3A%2F%2Fjoint.vivo.com.cn%2Fgame-subaccount-login%3Ffrom%3Dlogin&cha=1",
  passportBase: "https://passport.vivo.com.cn",
  authorizeUrl: "https://passport.vivo.com.cn/v3/web/login/authorize" +
    "?client_id=67&redirect_uri=" +
    encodeURIComponent("https://joint.vivo.com.cn/game-subaccount-login?from=login"),
  qrRsaSpki: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAgF21fulwAZs3l6ru8M2f" +
    "LPDO9Y4+0zOF0Dblz7nOmrGYGDIpcPwegNYLvpQrcFq2YjfCzVF+n1xd+k8hiYxd" +
    "wggp9oiB9UCN4MLr+qOZXtWKxBJDQAOn3w+tu0SwGwKsONI+CDGtF5l5yfjAunTY" +
    "wLduc3aqZjPmo2UXbGdGqrGbxPS5lY3/kZykce+i+txO7vYfJevHYyg5eaOGfpjN" +
    "8/666L60mv+Xpqd272c3VcbjbYW5ZJCljhZnHR+cPeAyn6P5encb0afQhoyz0LnA" +
    "RiRP51C9Nv4avG/RbGgD2o4asbaEXJ6zPgDxRE4e34EkhGM46XcmmJeQSA54LSJ4" +
    "3QIDAQAB",
  qrAesIv: "16-Bytes--String",
  unionGetUrl: "https://joint.vivo.com.cn/h5/union/get",
  unionUseUrl: "https://joint.vivo.com.cn/h5/union/use",
  ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/105.0.0.0 Safari/537.36 Edg/105.0.1343.27"
};

var _vivoQrPubCache = null;
function _vivoQrPub() {
  if (!_vivoQrPubCache) _vivoQrPubCache = chB_parseSpki(_VIVO.qrRsaSpki);
  return _vivoQrPubCache;
}

function _vivoEncodeParams(obj) {
  return Object.keys(obj || {}).map(function (k) {
    var v = obj[k];
    return k + "=" + encodeURIComponent(
      v === null || v === undefined ? "" : String(v));
  }).join("&");
}

/* safe 信封 POST：cb(err, {data, cookie, status})，cookie 为合并后 jar 串。 */
function _vivoSafePost(ctx, stage, path, params, cookie, cb) {
  var ts = ctx.now();
  var full = {};
  Object.keys(params || {}).forEach(function (k) { full[k] = params[k]; });
  full.countryCode = "CN";
  full.deviceType = "pc";
  full.timeStamp = ts;
  full.nounce = ctx.md5(String(ts) + Math.floor(1000 * Math.random()));
  full.locale = "zh_CN";
  full.authcookie = 1;
  full.e = 3;
  full.msminv = "26060500";
  var aesKey, iv, body;
  try {
    aesKey = chB_utf8Encode(ctx.rand(16));
    iv = chB_utf8Encode(_VIVO.qrAesIv);
    var pub = _vivoQrPub();
    var encData = chB_bytesToHex(chB_aesEncryptCbc(aesKey, iv,
      chB_utf8Encode(_vivoEncodeParams(full))));
    var encKey = chB_b64Encode(chB_rsaPkcs1Encrypt(aesKey,
      pub.modulusHex, pub.exponentHex, { modulusBytes: pub.modulusBytes }));
    body = _vivoEncodeParams({ encData: encData, encKey: encKey, encVer: "1_1_2" });
  } catch (e) {
    cb(_caErr(stage, "vivo 扫码请求加密失败：" + _caStr(e && e.message || e)), null);
    return;
  }
  var headers = {
    "Content-Type": "application/x-www-form-urlencoded",
    Origin: _VIVO.passportBase,
    Referer: _VIVO.passportBase + "/",
    "X-Requested-With": "XMLHttpRequest",
    "User-Agent": _VIVO.ua
  };
  if (cookie) headers.Cookie = cookie;
  _caHttp(ctx, "nearme_vivo", stage, "POST", _VIVO.passportBase + path, {
    headers: headers, body: body, autoRedirect: false, autoCookie: false
  }, function (err, res) {
    if (err) { cb(err, null); return; }
    var freshCookie = _caMergeSetCookie(cookie || "", res.headers);
    var raw = _caStr(res.body).trim();
    var data = null;
    try {
      if (raw.indexOf("enc:") === 0) {
        data = JSON.parse(chB_utf8Decode(
          chB_aesDecryptCbc(aesKey, iv, chB_hexToBytes(raw.slice(4)))));
      } else if (raw.charAt(0) === "{") {
        data = JSON.parse(raw);
      }
    } catch (e2) { data = null; }
    if (!data || typeof data !== "object") {
      var bad = _caErr(stage, "vivo 扫码响应无法解析", res.status);
      bad.cookie = freshCookie;
      cb(bad, null);
      return;
    }
    cb(null, { data: data, cookie: freshCookie, status: res.status });
  });
}

function _vivoUnionGet(ctx, cookie, cb) {
  _caHttp(ctx, "nearme_vivo", "vivo.unionGet", "GET",
    _VIVO.unionGetUrl + "?gamePackage=" + encodeURIComponent(_VIVO.packageName), {
      headers: { Cookie: cookie || "", "User-Agent": _VIVO.ua },
      autoRedirect: false,
      autoCookie: false
    }, function (err, res) {
      if (err) { cb(err, null); return; }
      var freshCookie = _caMergeSetCookie(cookie || "", res.headers);
      var j = res.json || {};
      if (j.code !== 0 || !j.data || typeof j.data !== "object") {
        var e = _caErr("vivo.unionGet",
          _caStr(j.msg) || "未获取到 vivo 小号列表，Cookie 可能已失效", res.status, j.code);
        e.cookie = freshCookie;
        cb(e, null);
        return;
      }
      var subs = (Array.isArray(j.data.subAccounts) ? j.data.subAccounts : []).map(function (it) {
        it = it || {};
        return {
          subOpenId: _caStr(it.subOpenId),
          nickName: _caStr(it.nickName || "默认帐号")
        };
      }).filter(function (it) { return !!it.subOpenId; });
      cb(null, {
        cookie: freshCookie,
        openId: _caStr(j.data.openId),
        nickName: _caStr(j.data.nickName),
        subAccounts: subs,
        status: res.status
      });
    });
}

function _vivoUnionUse(ctx, cookie, subOpenId, cb) {
  _caHttp(ctx, "nearme_vivo", "vivo.unionUse", "POST", _VIVO.unionUseUrl, {
    headers: {
      Cookie: cookie || "",
      "User-Agent": _VIVO.ua,
      "Content-Type": "application/x-www-form-urlencoded"
    },
    form: {
      noLoading: "true",
      subOpenId: subOpenId,
      gamePackage: _VIVO.packageName
    },
    autoRedirect: false,
    autoCookie: false
  }, function (err, res) {
    if (err) { cb(err, null); return; }
    var freshCookie = _caMergeSetCookie(cookie || "", res.headers);
    var j = res.json || {};
    if (j.code !== 0 || !j.data) {
      var e = _caErr("vivo.unionUse",
        _caStr(j.msg) || "openToken 换取失败，Cookie 可能已过期，请重新网页登录",
        res.status, j.code);
      e.cookie = freshCookie;
      cb(e, null);
      return;
    }
    cb(null, { cookie: freshCookie, openToken: _caStr(j.data), status: res.status });
  });
}

function _vivoDelay(ms, cb) {
  if (typeof setTimeout === "function") setTimeout(cb, ms);
  else cb();
}

/* union 拉小号（失败重试一次）→ 选小号（指定 > 上次 > 第一个）→
   union/use 换 openToken（失败重试一次）→ 保存凭证。网页与扫码共用。 */
function _vivoFinishWithInfo(ctx, session, info, freshCookie, capturedOpenId, done) {
  var chosen = null;
  if (session.selectedSubOpenId) {
    info.subAccounts.forEach(function (s) {
      if (s.subOpenId === _caStr(session.selectedSubOpenId)) chosen = s;
    });
    if (!chosen) {
      done(null, {
        status: "waiting",
        message: "请选择要登录的 vivo 小号",
        subAccounts: info.subAccounts.map(function (s) {
          return { subOpenId: s.subOpenId, nick: s.nickName };
        }),
        session: Object.assign({}, session, { cookie: freshCookie })
      });
      return;
    }
  }
  var openId = info.openId || capturedOpenId;
  if (!chosen && ctx.state && ctx.state.accounts) {
    var existing = ctx.state.accounts.nearme_vivo || [];
    for (var i = 0; i < existing.length && !chosen; i++) {
      var oldCred = existing[i].cred || {};
      if (oldCred.openId && (oldCred.openId === info.openId ||
          oldCred.openId === capturedOpenId)) {
        info.subAccounts.forEach(function (s) {
          if (s.subOpenId === _caStr(oldCred.subOpenId)) chosen = s;
        });
      }
    }
  }
  if (!chosen) chosen = info.subAccounts[0];
  var nickBase = info.nickName || _caStr(session.nickName);
  var nick = (nickBase ? nickBase + "-" : "") + chosen.nickName;
  var finish = function (useCookie, openToken) {
    ctx.logDiag("nearme_vivo", "vivo.login", true,
      openToken ? "小号与 openToken 已保存" : "小号已保存，openToken 待 prepare 换取");
    done(null, {
      status: "done",
      account: {
        uid: openId,
        nick: nick,
        cred: {
          openId: openId,
          nick: nick,
          subOpenId: chosen.subOpenId,
          openToken: openToken || "",
          subAccounts: info.subAccounts,
          cookie: useCookie,
          updatedAt: ctx.now()
        }
      },
      message: "vivo 登录成功"
    });
  };
  _vivoUnionUse(ctx, freshCookie, chosen.subOpenId, function (uerr, used) {
    if (!uerr && used) { finish(used.cookie, used.openToken); return; }
    var retryCookie = (uerr && uerr.cookie) || freshCookie;
    _vivoDelay(300, function () {
      _vivoUnionUse(ctx, retryCookie, chosen.subOpenId, function (uerr2, used2) {
        if (!uerr2 && used2) finish(used2.cookie, used2.openToken);
        else finish((uerr2 && uerr2.cookie) || retryCookie, "");
      });
    });
  });
}

function _vivoFinishFromCookie(ctx, session, cookie, capturedOpenId, done) {
  var attempts = 0;
  var tryGet = function (currentCookie) {
    attempts++;
    _vivoUnionGet(ctx, currentCookie, function (err, info) {
      var freshCookie = (info && info.cookie) || (err && err.cookie) || currentCookie;
      if ((err || !info.subAccounts.length) && attempts < 2) {
        _vivoDelay(500, function () { tryGet(freshCookie); });
        return;
      }
      if (err) { done(err, null); return; }
      if (!info.subAccounts.length) {
        done(_caErr("vivo.unionGet", "vivo 小号列表为空，请确认已登录游戏小号", info.status), null);
        return;
      }
      _vivoFinishWithInfo(ctx, session, info, freshCookie, capturedOpenId, done);
    });
  };
  tryGet(cookie);
}

var _vivo = {
  id: "nearme_vivo",
  name: "vivo",
  sdkVersion: _VIVO.sdkVersion,
  loginKind: "qr",
  tested: false,

  start: function (ctx, params, done) {
    params = params || {};
    if (params.method === "web") {
      done(null, {
        kind: "web",
        qrText: "",
        url: _VIVO.loginUrl,
        urlLabel: "网页登录",
        urlSamePage: true,
        session: { createdAt: ctx.now() },
        message: "点「网页登录」登录 vivo 账号；成功后切回本页前台等待确认，不要关闭本页"
      });
      return;
    }
    _vivoSafePost(ctx, "vivo.qrCreate", "/pass/QRCode/login/generateQRCode",
      { QRCodeScene: "pcLogin" }, "", function (err, res) {
        var d = (!err && res && res.data) || {};
        if (err || Number(d.code) !== 0 || !d.data || !d.data.scanCodeNum) {
          ctx.logDiag("nearme_vivo", "vivo.qrCreate", false,
            err ? _caStr(err.message) : "code=" + _caStr(d.code));
          // 二维码申请失败不堵死：回落网页登录副入口（同页跳转）
          done(null, {
            kind: "web",
            qrText: "",
            url: _VIVO.loginUrl,
            urlLabel: "网页登录",
            urlSamePage: true,
            session: { createdAt: ctx.now() },
            message: "vivo 二维码获取失败" +
              (d.msg ? "：" + _caStr(d.msg) : "") + "，可点「网页登录」"
          });
          return;
        }
        ctx.logDiag("nearme_vivo", "vivo.qrCreate", true, "二维码已生成");
        done(null, {
          kind: "qr",
          qrText: _caStr(d.data.scanCodeNum),
          url: _VIVO.loginUrl,
          urlLabel: "网页登录",
          urlSamePage: true,
          session: {
            scanCodeNum: _caStr(d.data.scanCodeNum),
            stage: "scan",
            cookie: res.cookie || "",
            nickName: "",
            openId: "",
            createdAt: ctx.now()
          },
          message: "请打开「设置」>「vivo账号」扫码登录，或点「网页登录」；保持本页在前台等待确认"
        });
      });
  },

  poll: function (ctx, session, done) {
    session = session || {};
    if (!session.scanCodeNum) {
      // 网页登录：等回调捕获 cookie 后走 union
      var captured = session.captured || {};
      var cookie = captured.cookie || session.cookie || "";
      var capturedOpenId = _caStr(captured.openid || captured.openId || session.openid || "");
      if (!cookie && !capturedOpenId) {
        done(null, { status: "waiting", message: "等待 vivo 网页登录完成", session: session });
        return;
      }
      _vivoFinishFromCookie(ctx, session, cookie, capturedOpenId, done);
      return;
    }
    if (session.stage !== "confirm") {
      _vivoSafePost(ctx, "vivo.qrPoll", "/pass/QRCode/login/checkQRCodeState",
        { scanCodeNum: session.scanCodeNum }, session.cookie || "",
        function (err, res) {
          if (err) { done(err, null); return; }
          var d = res.data || {};
          var code = d.code === undefined ? -1 : Number(d.code);
          var next = Object.assign({}, session, { cookie: res.cookie || session.cookie || "" });
          if (code === 15015) {
            done(null, { status: "waiting", message: "等待扫码确认", session: next });
            return;
          }
          if (code === 15016) {
            done(null, { status: "expired", message: "二维码已过期，请重新生成" });
            return;
          }
          if (code === 0) {
            next.stage = "confirm";
            if (d.data && d.data.nickName) next.nickName = _caStr(d.data.nickName);
            if (d.data && d.data.openid) next.openId = _caStr(d.data.openid);
            done(null, { status: "waiting", message: "已扫码，请在手机上确认", session: next });
            return;
          }
          done(null, { status: "expired",
            message: "vivo 扫码状态查询失败：" + (_caStr(d.msg) || ("code=" + code)) + "，请重新生成" });
        });
      return;
    }
    _vivoSafePost(ctx, "vivo.qrConfirm", "/pass/QRCode/login/checkUserConfirm",
      { scanCodeNum: session.scanCodeNum, rememberMe: true, clientId: "67" },
      session.cookie || "", function (err, res) {
        if (err) { done(err, null); return; }
        var d = res.data || {};
        var code = d.code === undefined ? -1 : Number(d.code);
        var jar = res.cookie || session.cookie || "";
        if (code === 15021) {
          done(null, { status: "waiting", message: "已扫码，请在手机上确认",
            session: Object.assign({}, session, { cookie: jar }) });
          return;
        }
        if (code === 15016 || code === 15022) {
          done(null, { status: "expired",
            message: code === 15022 ? "已在手机端取消登录，请重新生成二维码"
              : "二维码已过期，请重新生成" });
          return;
        }
        if (code !== 0) {
          done(null, { status: "expired",
            message: "vivo 扫码确认失败：" + (_caStr(d.msg) || ("code=" + code)) + "，请重新生成" });
          return;
        }
        var authOpenId = _caStr(session.openId) ||
          _caStr(d.data && d.data.openid);
        var qrSession = Object.assign({}, session, { cookie: jar });
        _vivoUnionGet(ctx, jar, function (uerr, info) {
          var fresh = (info && info.cookie) || (uerr && uerr.cookie) || jar;
          if (!uerr && info && info.subAccounts.length) {
            _vivoFinishWithInfo(ctx, qrSession, info, fresh, authOpenId, done);
            return;
          }
          // authorize 兜底：带扫码 cookie 走一遍授权跳转，再重试 union
          _caHttp(ctx, "nearme_vivo", "vivo.authorize", "GET", _VIVO.authorizeUrl, {
            headers: {
              Cookie: fresh,
              Referer: _VIVO.passportBase + "/",
              "User-Agent": _VIVO.ua
            },
            autoRedirect: false, autoCookie: false
          }, function (aerr, ares) {
            var jar2 = fresh;
            if (!aerr && ares) {
              jar2 = _caMergeSetCookie(fresh, ares.headers);
              var loc = "";
              Object.keys(ares.headers || {}).forEach(function (k) {
                if (k.toLowerCase() === "location") loc = _caStr(ares.headers[k]);
              });
              var qi = loc.indexOf("?");
              if (qi >= 0) {
                var q = ctx.parseQuery(loc.slice(qi + 1).split("#")[0]);
                if (q.openid) authOpenId = _caStr(q.openid);
              }
            }
            _vivoFinishFromCookie(ctx, qrSession, jar2, authOpenId, done);
          });
        });
      });
  },

  selectSubAccount: function (ctx, account, subOpenId, done) {
    var cred = account && account.cred;
    if (!cred || !cred.cookie) {
      done(_caErr("vivo.selectSub", "未保存 vivo 凭证，请先网页登录"), null);
      return;
    }
    var chosen = null;
    (cred.subAccounts || []).forEach(function (s) {
      if (_caStr(s.subOpenId) === _caStr(subOpenId)) chosen = s;
    });
    if (!chosen) {
      done(_caErr("vivo.selectSub", "所选小号不在已保存列表中，请重新网页登录"), null);
      return;
    }
    _vivoUnionUse(ctx, cred.cookie, chosen.subOpenId, function (err, used) {
      cred.subOpenId = chosen.subOpenId;
      var mainNick = _caStr(cred.nick).split("-")[0];
      cred.nick = mainNick + "-" + _caStr(chosen.nickName || "默认帐号");
      if (cred.openId) account.uid = cred.openId;
      account.nick = cred.nick;
      if (!err && used) {
        cred.cookie = used.cookie;
        cred.openToken = used.openToken;
      }
      cred.updatedAt = ctx.now();
      done(null, { ok: true, subOpenId: chosen.subOpenId, nick: cred.nick });
    });
  },

  prepare: function (ctx, account, done) {
    if (!account || !account.cred || !account.cred.subOpenId) {
      done(_caErr("vivo.prepare", "未保存 vivo 凭证，请先网页登录"), null);
      return;
    }
    if (!account.cred.cookie && account.cred.openToken) {
      var cred0 = account.cred;
      var realname0 = JSON.stringify({ realname_type: 0, age: 22 });
      ctx.logDiag("nearme_vivo", "vivo.prepare", true, "Cookie 为空，沿用缓存 openToken");
      done(null, _caPrepareOut("nearme_vivo", _VIVO.sdkVersion, cred0.subOpenId,
        cred0.openToken,
        { is_unisdk_guest: 0, get_access_token: "1", realname: realname0 },
        { realname: realname0 }, true));
      return;
    }
    var cred = account.cred;
    var out = function (openToken, diag) {
      ctx.logDiag("nearme_vivo", "vivo.prepare", true, diag);
      var realname = JSON.stringify({ realname_type: 0, age: 22 });
      done(null, _caPrepareOut("nearme_vivo", _VIVO.sdkVersion, cred.subOpenId, openToken,
        { is_unisdk_guest: 0, get_access_token: "1", realname: realname },
        { realname: realname }, true));
    };
    var useSub = function () {
      _vivoUnionUse(ctx, cred.cookie, cred.subOpenId, function (err, used) {
        if (!err && used) {
          cred.cookie = used.cookie;
          cred.openToken = used.openToken;
          cred.updatedAt = ctx.now();
          out(used.openToken, "openToken 已刷新，Cookie 已回存");
          return;
        }
        if (err && err.cookie) cred.cookie = err.cookie;
        if (cred.openToken) out(cred.openToken, "union/use 失败，沿用缓存 openToken");
        else done(err, null);
      });
    };
    // 刷新验证时先同步小号列表（失败不阻断 union/use）
    if (cred.forceRefresh && cred.cookie) {
      _vivoUnionGet(ctx, cred.cookie, function (gerr, info) {
        if (!gerr && info && info.subAccounts.length) {
          cred.cookie = info.cookie || cred.cookie;
          cred.subAccounts = info.subAccounts;
          var still = info.subAccounts.filter(function (x) {
            return x.subOpenId === _caStr(cred.subOpenId);
          })[0];
          var chosenSub = still || info.subAccounts[0];
          cred.subOpenId = chosenSub.subOpenId;
          var baseNick = info.nickName || _caStr(cred.nick).split("-")[0];
          cred.nick = (baseNick ? baseNick + "-" : "") + chosenSub.nickName;
          account.nick = cred.nick;
        } else if (gerr && gerr.cookie) {
          cred.cookie = gerr.cookie;
        }
        useSub();
      });
    } else {
      useSub();
    }
  }
};

// =====================================================================
// B站 bilibili_sdk（SPEC 6.5 / 11.4）— 扫码登录，协议事实已核对
// =====================================================================

var _BILI = {
  gameId: "833",
  appKey: "h9Ejat5tFh81cq8",
  sdkVersion: "5.9.6",
  qrGenerateUrl: "https://wpg-api.biligame.com/api/pcg/qrcode/login/generate",
  qrPollUrl: "https://wpg-api.biligame.com/api/pcg/qrcode/login/status/poll",
  autoLoginUrl: "https://wpg-api.biligame.com/api/pcg/auto.login",
};

function _strictEncode(s) {
  return encodeURIComponent(_caStr(s)).replace(/[!\'()*]/g, function (c) {
    return "%" + c.charCodeAt(0).toString(16).toUpperCase();
  });
}

function _strictForm(params) {
  return Object.keys(params).map(function (k) {
    return _strictEncode(k) + "=" + _strictEncode(params[k]);
  }).join("&");
}

// 签名：参数按名升序，只拼值（空值保留、贡献为空），末尾加 app_key 做 MD5。
function _biliSigned(ctx, params) {
  var keys = Object.keys(params).filter(function (k) {
    return k !== "sign" && params[k] !== undefined && params[k] !== null;
  }).sort();
  var joined = keys.map(function (k) { return _caStr(params[k]); }).join("");
  var out = Object.assign({}, params);
  out.sign = ctx.md5(joined + _BILI.appKey);
  return out;
}

function _biliPost(ctx, stage, url, params, cb) {
  _caHttp(ctx, "bilibili_sdk", stage, "POST", url, {
    autoRedirect: false, autoCookie: false,
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: _strictForm(_biliSigned(ctx, params)),
  }, cb);
}

var _bilibili = {
  id: "bilibili_sdk",
  name: "B站",
  sdkVersion: _BILI.sdkVersion,
  loginKind: "qr",
  tested: false,

  start: function (ctx, params, done) {
    _biliPost(ctx, "bili.qrGenerate", _BILI.qrGenerateUrl, {
      game_id: _BILI.gameId,
      timestamp: String(Math.floor(ctx.now() / 1000)),
    }, function (err, res) {
      if (err) { done(err, null); return; }
      var j = res.json || {};
      if (j.code !== 0 || !j.ticket) {
        ctx.logDiag("bilibili_sdk", "bili.qrGenerate", false,
          "status=" + res.status + " code=" + _caStr(j.code));
        done(_caErr("bili.qrGenerate", "B站二维码申请失败", res.status, j.code), null);
        return;
      }
      var base = _caStr(j.redirect_url) || "https://game.bilibili.com/sdk/scanH5/";
      var qrText = base + (base.indexOf("?") >= 0 ? "&" : "?") +
        "ticket=" + _strictEncode(j.ticket) +
        "&fromNative=false&id=" + _strictEncode(j.game_base_id);
      ctx.logDiag("bilibili_sdk", "bili.qrGenerate", true, "二维码已生成");
      done(null, {
        kind: "qr",
        qrText: qrText,
        url: "",
        session: { ticket: _caStr(j.ticket), createdAt: ctx.now() },
        message: "请用 B站 App 扫码确认，保持本页在前台等待",
      });
    });
  },

  poll: function (ctx, session, done) {
    session = session || {};
    if (!session.ticket) {
      done(null, { status: "expired", message: "二维码会话不存在，请重新添加账号" });
      return;
    }
    _biliPost(ctx, "bili.qrPoll", _BILI.qrPollUrl, {
      game_id: _BILI.gameId,
      is_gov_ver: "1",
      merchant_id: "",
      ticket: session.ticket,
      timestamp: String(Math.floor(ctx.now() / 1000)),
      zone_id: "",
    }, function (err, res) {
      if (err) { done(err, null); return; }
      var j = res.json || {};
      if (j.code !== 0 || !j.access_key || !j.uid) {
        done(null, { status: "waiting", message: "等待 B站 App 扫码确认" });
        return;
      }
      var nick = _caStr(j.uname) || _caStr(j.uid);
      ctx.logDiag("bilibili_sdk", "bili.login", true, "access_key 已保存");
      done(null, {
        status: "done",
        account: {
          uid: _caStr(j.uid),
          nick: nick,
          cred: {
            uid: _caStr(j.uid),
            accessKey: _caStr(j.access_key),
            nick: nick,
            expires: Number(j.expires) || Math.floor(ctx.now() / 1000) + 30 * 86400,
          },
        },
        message: "B站登录成功",
      });
    });
  },

  // auto.login 续期：参数走查询串、空请求体；失败沿用已存凭证。
  prepare: function (ctx, account, done) {
    if (!account || !account.cred || !account.cred.accessKey || !account.cred.uid) {
      done(_caErr("bili.prepare", "未保存 B站凭证，请先扫码登录"), null);
      return;
    }
    var cred = account.cred;
    var out = function (diag) {
      ctx.logDiag("bilibili_sdk", "bili.prepare", true, diag);
      var realname = JSON.stringify({ realname_type: 0, age: 22 });
      var o = _caPrepareOut("bilibili_sdk", _BILI.sdkVersion, cred.uid,
        cred.accessKey,
        { is_unisdk_guest: 0, get_access_token: "1", realname: realname },
        { realname: realname });
      o.escapeSlash = true;
      done(null, o);
    };
    var params = _biliSigned(ctx, {
      access_key: cred.accessKey,
      game_id: _BILI.gameId,
      is_gov_ver: "1",
    });
    _caHttp(ctx, "bilibili_sdk", "bili.autoLogin", "POST",
      _BILI.autoLoginUrl + "?" + _strictForm(params), { body: "", autoRedirect: false, autoCookie: false },
      function (err, res) {
        if (err) { out("auto.login 网络失败，沿用已存凭证"); return; }
        var j = (res && res.json) || {};
        if (j.code === 0 && j.uid) {
          cred.uid = _caStr(j.uid);
          if (j.access_key) cred.accessKey = _caStr(j.access_key);
          if (j.uname) cred.nick = _caStr(j.uname);
          cred.updatedAt = ctx.now();
          out("auto.login 续期成功");
        } else {
          out("auto.login 未成功，沿用已存凭证");
        }
      });
  },
};

// =====================================================================
// 4399 4399com（SPEC 6.6 / 11.5）— OAuth 登录页 + 回调捕获，协议已核对
// =====================================================================

var _M4399 = {
  gameKey: "114816",
  packageName: "com.netease.sky.m4399",
  sdkVersion: "3.16.0",
  gameVersion: "0.14.0",
  gameVersionCode: 140,
  oauthUrl: "https://m.4399api.com/openapiv2/oauth.html",
  refreshUrl: "https://m.4399api.com/openapiv2/oauth-getinfobyrefresh.html",
  androidUA: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36",
};

function _m4399Udid(ctx) {
  var dev = _caDevice(ctx, "4399com", {});
  if (!dev.m4399Udid || dev.m4399Udid.length !== 62) {
    var d = new Date(ctx.now());
    var pad = function (n) { return ("0" + n).slice(-2); };
    var stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) +
      pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
    var prefix = stamp + ctx.md5(ctx.rand(32)) + "00";
    dev.m4399Udid = prefix + ctx.md5("cn.m4399.uuid" + prefix).slice(0, 14);
  }
  if (!dev.m4399DeviceId) dev.m4399DeviceId = "pc-idv-login";
  return dev;
}

function _m4399DeviceJson(ctx, uid) {
  var dev = _m4399Udid(ctx);
  return JSON.stringify({
    DEVICE_IDENTIFIER: dev.m4399DeviceId,
    PLATFORM_TYPE: "android",
    SDK_VERSION: _M4399.sdkVersion,
    GAME_KEY: _M4399.gameKey,
    GAME_VERSION: _M4399.gameVersion,
    GAME_VERSION_CODE: _M4399.gameVersionCode,
    BID: _M4399.packageName,
    RUNTIME: "android",
    CANAL_IDENTIFIER: "4399com",
    UDID: dev.m4399Udid,
    DEBUG: "false",
    VIP_INFO: "",
    TEAM: 0,
    UID: uid || "",
    SCREEN_RESOLUTION: "1080*1920",
    DEVICE_MODEL: "Pixel 7",
    SYSTEM_VERSION: "13",
    NETWORK_TYPE: "wifi",
  });
}

function _m4399Post(ctx, stage, url, uid, biz, cb) {
  var parts = ["device=" + _strictEncode(_m4399DeviceJson(ctx, uid))];
  Object.keys(biz).forEach(function (k) {
    parts.push(_strictEncode(k) + "=" + _strictEncode(biz[k]));
  });
  _caHttp(ctx, "4399com", stage, "POST", url, {
    autoRedirect: false, autoCookie: false,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "User-Agent": _M4399.androidUA,
    },
    body: parts.join("&"),
  }, cb);
}

function _m4399Ok(j) {
  return j && (String(j.code) === "100" || String(j.code) === "200") &&
    j.result && typeof j.result === "object" && j.result.uid && j.result.state;
}

var _m4399 = {
  id: "4399com",
  name: "4399",
  sdkVersion: _M4399.sdkVersion,
  loginKind: "oauth",
  tested: false,

  // 先 POST oauth.html 换服务端 login_url，再引导浏览器打开。
  start: function (ctx, params, done) {
    _m4399Post(ctx, "4399.oauth", _M4399.oauthUrl, "", { top_bar: "1" },
      function (err, res) {
        if (err) { done(err, null); return; }
        var j = res.json || {};
        var loginUrl = j.result && (j.result.login_url || j.result.login_url_backup);
        if (String(j.code) !== "607" || !loginUrl) {
          ctx.logDiag("4399com", "4399.oauth", false,
            "status=" + res.status + " code=" + _caStr(j.code));
          done(_caErr("4399.oauth", "4399 登录页获取失败", res.status, j.code), null);
          return;
        }
        ctx.logDiag("4399com", "4399.oauth", true, "login_url 已取得");
        done(null, {
          kind: "oauth",
          qrText: "",
          url: _caStr(loginUrl),
          session: { createdAt: ctx.now() },
          message: "在官方页面登录 4399 账号，成功后切回本页等待确认，不要关闭本页",
        });
      });
  },

  // 回调捕获：uid/state/access_token/nick 在响应 JSON result 内，
  // refresh_token 在回调 URL 查询串（核心层写入 session.captured）。
  poll: function (ctx, session, done) {
    session = session || {};
    var cap = session.captured || {};
    if (!cap.uid || !cap.state) {
      done(null, { status: "waiting", message: "等待 4399 网页授权完成" });
      return;
    }
    var oldCred = {};
    ((ctx.state.accounts || {})["4399com"] || []).forEach(function (a) {
      if (String(a.uid) === _caStr(cap.uid)) oldCred = a.cred || {};
    });
    var cred = {
      uid: _caStr(cap.uid),
      state: _caStr(cap.state),
      accessToken: _caStr(cap.access_token || cap.accessToken) || _caStr(oldCred.accessToken),
      refreshToken: _caStr(cap.refresh_token || cap.refreshToken) || _caStr(oldCred.refreshToken),
      nick: _caStr(cap.nick || cap.username || cap.uid),
      updatedAt: ctx.now(),
    };
    ctx.logDiag("4399com", "4399.login", true, "OAuth 凭证已保存");
    done(null, {
      status: "done",
      account: { uid: cred.uid, nick: cred.nick, cred: cred },
      message: "4399 登录成功",
    });
  },

  // 续期顺序：refresh_token → state；双路失败沿用缓存 state。
  prepare: function (ctx, account, done) {
    if (!account || !account.cred || !account.cred.uid || !account.cred.state) {
      done(_caErr("4399.prepare", "未保存 4399 凭证，请先 OAuth 登录"), null);
      return;
    }
    var cred = account.cred;
    var out = function (diag) {
      ctx.logDiag("4399com", "4399.prepare", true, diag);
      var realname = JSON.stringify({ realname_type: 0, age: 22 });
      var o = _caPrepareOut("4399com", _M4399.sdkVersion, cred.uid, cred.state,
        { is_unisdk_guest: 0, get_access_token: "1", realname: realname },
        { realname: realname });
      o.escapeSlash = true;
      done(null, o);
    };
    var byState = function () {
      _m4399Post(ctx, "4399.refreshByState", _M4399.oauthUrl, "",
        { state: cred.state, source: "4399", refresh: "1" },
        function (err, res) {
          var j = (!err && res && res.json) || {};
          if (_m4399Ok(j)) {
            cred.uid = _caStr(j.result.uid);
            cred.state = _caStr(j.result.state);
            out("state 续期成功");
          } else {
            out("续期未成功，沿用缓存 state");
          }
        });
    };
    if (!cred.refreshToken) { byState(); return; }
    _m4399Post(ctx, "4399.refresh", _M4399.refreshUrl, cred.uid,
      { refresh_token: cred.refreshToken, source: "4399", cloud_ext: "" },
      function (err, res) {
        var j = (!err && res && res.json) || {};
        if (_m4399Ok(j)) {
          cred.uid = _caStr(j.result.uid);
          cred.state = _caStr(j.result.state);
          if (j.result.access_token) cred.accessToken = _caStr(j.result.access_token);
          out("refresh_token 续期成功");
        } else {
          byState();
        }
      });
  },
};

// ---------- 导出 ----------

var CHANNELS_A = {
  huawei: _huawei,
  honor_sdk: _honor,
  nearme_vivo: _vivo,
  bilibili_sdk: _bilibili,
  "4399com": _m4399,
};
if (typeof module !== "undefined") module.exports = CHANNELS_A;
// Sky Multi-Channel Login — 渠道适配器 B（应用宝 myapp / 九游 uc_platform / 233乐园 m233）
// 净室重写：依据 SPEC.md 第 11 节核对的协议事实，用自研代码结构实现；
// 内部辅助函数统一加 chB_ 前缀，避免与核心层及其他片段重名。
// 安全约定：日志/诊断只记阶段、状态码、渠道错误码，永不记录 token、验证码、手机号全文。

// ---------------------------------------------------------------------------
// 通用小工具
// ---------------------------------------------------------------------------

// 结构化错误：{stage, message, status, code}，与核心层约定一致，不抛裸异常给核心层。
function chB_err(stage, message, status, code) {
  return {
    stage: stage || "unknown",
    message: message || "未知错误",
    status: (typeof status === "number" ? status : 0),
    code: (code === undefined || code === null ? "" : String(code))
  };
}

function chB_isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }
function chB_str(v) { return (v === undefined || v === null) ? "" : String(v); }

// 按别名顺序从对象里取第一个非空字段（渠道响应字段名未逐一真机确认时用，见各处 TODO）。
function chB_pick(obj, keys) {
  if (!chB_isObj(obj)) return "";
  for (var i = 0; i < keys.length; i++) {
    var v = obj[keys[i]];
    if (v !== undefined && v !== null && v !== "") return v;
  }
  return "";
}

function chB_now(ctx) {
  try { if (ctx && typeof ctx.now === "function") return ctx.now(); } catch (e) { /* 落到 Date.now */ }
  return Date.now();
}

// ctx.rand(n) 约定返回 n 位十六进制字符串；做长度兜底，避免核心层实现差异。
function chB_randHex(ctx, n) {
  var out = "";
  try { if (ctx && typeof ctx.rand === "function") out = chB_str(ctx.rand(n)); } catch (e) { out = ""; }
  out = out.replace(/[^0-9a-fA-F]/g, "").toLowerCase();
  while (out.length < n) {
    out += Math.floor(Math.random() * 0xffffffff).toString(16);
  }
  return out.slice(0, n);
}

function chB_uuid(ctx) {
  try { if (ctx && typeof ctx.uuid === "function") { var u = chB_str(ctx.uuid()); if (u) return u; } } catch (e) { /* 兜底 */ }
  var h = chB_randHex(ctx, 32);
  return h.slice(0, 8) + "-" + h.slice(8, 12) + "-4" + h.slice(13, 16) + "-a" + h.slice(17, 20) + "-" + h.slice(20, 32);
}

// 设备指纹：ctx.device(channelId) 返回持久化对象，可读写；首次生成后复用，避免每次新设备触发风控。
function chB_device(ctx, channelId) {
  var d = null;
  try { if (ctx && typeof ctx.device === "function") d = ctx.device(channelId); } catch (e) { d = null; }
  if (!chB_isObj(d)) d = {};
  if (!d.deviceId) d.deviceId = chB_uuid(ctx);
  if (!d.createdAt) d.createdAt = chB_now(ctx);
  return d;
}

function chB_diag(ctx, channelId, stage, ok, detail) {
  try {
    if (ctx && typeof ctx.logDiag === "function") ctx.logDiag(channelId, stage, !!ok, detail || "");
  } catch (e) { /* 诊断失败不影响主流程 */ }
}

// done 只调用一次的包装，防止多条回调路径重复触发。
function chB_once(done) {
  var called = false;
  return function (err, result) {
    if (called) return;
    called = true;
    if (typeof done === "function") done(err, result);
  };
}

function chB_qs(obj) {
  var parts = [];
  if (!chB_isObj(obj)) return "";
  for (var k in obj) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
    var v = obj[k];
    if (v === undefined || v === null) continue;
    parts.push(encodeURIComponent(k) + "=" + encodeURIComponent(String(v)));
  }
  return parts.join("&");
}

function chB_parseQuery(str) {
  var out = {};
  var s = chB_str(str);
  var q = s.indexOf("?");
  if (q >= 0) s = s.slice(q + 1);
  var hash = s.indexOf("#");
  if (hash >= 0) s = s.slice(0, hash);
  if (!s) return out;
  var pairs = s.split("&");
  for (var i = 0; i < pairs.length; i++) {
    if (!pairs[i]) continue;
    var eq = pairs[i].indexOf("=");
    var k = eq >= 0 ? pairs[i].slice(0, eq) : pairs[i];
    var v = eq >= 0 ? pairs[i].slice(eq + 1) : "";
    try { out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " ")); }
    catch (e) { out[k] = v; }
  }
  return out;
}

// 过期时间归一化：渠道可能给毫秒时间戳 / 秒时间戳 / 有效秒数，统一成毫秒时间戳；无法判断返回 0。
function chB_expireAt(ctx, value) {
  var n = Number(value);
  if (!n || !isFinite(n) || n <= 0) return 0;
  if (n > 1e12) return n;              // 毫秒时间戳
  if (n > 1e9) return n * 1000;        // 秒时间戳
  return chB_now(ctx) + n * 1000;      // 有效秒数
}

// ---------------------------------------------------------------------------
// HTTP 封装（走核心层 ctx.http）
// opts 透传 {headers, body, form, json, timeout}；opts.allowStatus 为真时非 2xx 也回调成功（重定向链等场景）。
// ---------------------------------------------------------------------------
function chB_http(ctx, channelId, stage, method, url, opts, cb) {
  opts = opts || {};
  var allowStatus = !!opts.allowStatus;
  var sendOpts = {};
  if (opts.headers) sendOpts.headers = opts.headers;
  if (opts.body !== undefined) sendOpts.body = opts.body;
  if (opts.form !== undefined) sendOpts.form = opts.form;
  if (opts.json !== undefined) sendOpts.json = opts.json;
  sendOpts.timeout = opts.timeout || 15;
  if (opts.autoRedirect !== undefined) sendOpts.autoRedirect = opts.autoRedirect;
  if (opts.autoCookie !== undefined) sendOpts.autoCookie = opts.autoCookie;
  if (!ctx || typeof ctx.http !== "function") {
    cb(chB_err(stage, "核心层 ctx.http 不可用", 0, "no_http"));
    return;
  }
  ctx.http(method, url, sendOpts, function (err, res) {
    if (err) {
      var e1 = chB_err(stage, "网络请求失败：" + chB_str(err.message || err), err.status || 0, err.code || "network");
      chB_diag(ctx, channelId, stage, false, "status=" + e1.status + " code=" + e1.code);
      cb(e1);
      return;
    }
    res = res || {};
    var status = (typeof res.status === "number") ? res.status : 0;
    if (!allowStatus && status >= 400) {
      var j = chB_jsonOf(res);
      var code = chB_pick(j, ["code", "errcode", "error_code", "ret", "rtnCode"]);
      var msg = chB_pick(j, ["message", "msg", "error_description", "error"]) || ("HTTP " + status);
      var e2 = chB_err(stage, chB_str(msg), status, code || ("http_" + status));
      chB_diag(ctx, channelId, stage, false, "status=" + status + " code=" + e2.code);
      cb(e2, res);
      return;
    }
    cb(null, res);
  });
}

function chB_jsonOf(res) {
  if (!res) return null;
  if (chB_isObj(res.json) || Array.isArray(res.json)) return res.json;
  if (typeof res.body === "string" && res.body) {
    try { return JSON.parse(res.body); } catch (e) { return null; }
  }
  if (chB_isObj(res.body)) return res.body;
  return null;
}

// 从响应头里收集 Cookie（set-cookie 可能是字符串或数组），合并进 jar 对象。
function chB_splitSetCookie(raw) {
  var text = chB_str(raw);
  var parts = [];
  var start = 0;
  for (var i = 0; i < text.length; i++) {
    if (text[i] !== ",") continue;
    if (/^\s*[A-Za-z0-9!#$%&'*+.^_`|~-]+=/.test(text.slice(i + 1))) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map(function (x) { return x.trim(); }).filter(Boolean);
}

function chB_collectCookies(res, jar) {
  jar = jar || {};
  if (!res || !chB_isObj(res.headers)) return jar;
  var raw = null;
  for (var k in res.headers) {
    if (Object.prototype.hasOwnProperty.call(res.headers, k) && k.toLowerCase() === "set-cookie") raw = res.headers[k];
  }
  if (!raw) return jar;
  var list = Array.isArray(raw) ? raw : [raw];
  for (var i = 0; i < list.length; i++) {
    var ones = chB_splitSetCookie(list[i]);
    for (var j = 0; j < ones.length; j++) {
      var first = ones[j].split(";")[0];
      var eq = first.indexOf("=");
      if (eq > 0) {
        var cval = first.slice(eq + 1).trim();
        if (cval) jar[first.slice(0, eq).trim()] = cval;
      }
    }
  }
  return jar;
}

function chB_headerGet(headers, name) {
  if (!chB_isObj(headers)) return "";
  var lower = name.toLowerCase();
  for (var k in headers) {
    if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === lower) {
      return chB_str(headers[k]);
    }
  }
  return "";
}

function chB_cookieHeader(jar) {
  var parts = [];
  if (chB_isObj(jar)) {
    for (var k in jar) {
      if (Object.prototype.hasOwnProperty.call(jar, k) && jar[k] !== "") parts.push(k + "=" + jar[k]);
    }
  }
  return parts.join("; ");
}

// 通用安卓 UA（仅作兜底；各渠道已按协议事实使用各自 UA）。
var chB_UA_ANDROID = "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";

// ---------------------------------------------------------------------------
// 字节 / 编码工具（加密层与九游信封用；自带实现，不依赖 ctx 的 b64 约定）
// ---------------------------------------------------------------------------
function chB_utf8Encode(str) {
  var s = chB_str(str);
  var out = [];
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) {
      out.push(c);
    } else if (c < 0x800) {
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      var c2 = s.charCodeAt(i + 1);
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        i++;
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
  }
  return new Uint8Array(out);
}

function chB_utf8Decode(bytes) {
  var b = chB_toBytes(bytes);
  var out = "";
  var i = 0;
  while (i < b.length) {
    var c = b[i];
    if (c < 0x80) {
      out += String.fromCharCode(c); i += 1;
    } else if ((c & 0xe0) === 0xc0 && i + 1 < b.length) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (b[i + 1] & 0x3f)); i += 2;
    } else if ((c & 0xf0) === 0xe0 && i + 2 < b.length) {
      out += String.fromCharCode(((c & 0x0f) << 12) | ((b[i + 1] & 0x3f) << 6) | (b[i + 2] & 0x3f)); i += 3;
    } else if ((c & 0xf8) === 0xf0 && i + 3 < b.length) {
      var cp = ((c & 0x07) << 18) | ((b[i + 1] & 0x3f) << 12) | ((b[i + 2] & 0x3f) << 6) | (b[i + 3] & 0x3f);
      cp -= 0x10000;
      out += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff)); i += 4;
    } else {
      out += "\ufffd"; i += 1;
    }
  }
  return out;
}

// 输入统一成 Uint8Array：接受 Uint8Array / number[] / string(UTF-8)。
function chB_toBytes(v) {
  if (v instanceof Uint8Array) return new Uint8Array(v);
  if (Array.isArray(v)) {
    var out = new Uint8Array(v.length);
    for (var i = 0; i < v.length; i++) out[i] = Number(v[i]) & 0xff;
    return out;
  }
  if (typeof v === "string") return chB_utf8Encode(v);
  if (v && typeof v === "object" && typeof v.length === "number") {
    var o2 = new Uint8Array(v.length);
    for (var j = 0; j < v.length; j++) o2[j] = Number(v[j]) & 0xff;
    return o2;
  }
  throw new Error("chB_toBytes: 不支持的输入类型");
}

function chB_hexToBytes(hex) {
  var s = chB_str(hex).replace(/^0x/i, "").replace(/\s+/g, "");
  if (s.length % 2 === 1) s = "0" + s;
  var out = new Uint8Array(s.length / 2);
  for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16) & 0xff;
  return out;
}

function chB_bytesToHex(bytes) {
  var b = chB_toBytes(bytes);
  var out = "";
  for (var i = 0; i < b.length; i++) out += (b[i] < 16 ? "0" : "") + b[i].toString(16);
  return out;
}

var chB_B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function chB_b64Encode(bytes) {
  var b = chB_toBytes(bytes);
  var out = "";
  for (var i = 0; i < b.length; i += 3) {
    var a = b[i], c = i + 1 < b.length ? b[i + 1] : 0, d = i + 2 < b.length ? b[i + 2] : 0;
    out += chB_B64[a >> 2];
    out += chB_B64[((a & 3) << 4) | (c >> 4)];
    out += i + 1 < b.length ? chB_B64[((c & 15) << 2) | (d >> 6)] : "=";
    out += i + 2 < b.length ? chB_B64[d & 63] : "=";
  }
  return out;
}

function chB_b64Decode(str) {
  var s = chB_str(str).replace(/[^A-Za-z0-9+/=]/g, "");
  var out = [];
  for (var i = 0; i < s.length; i += 4) {
    var a = chB_B64.indexOf(s[i]);
    var c = chB_B64.indexOf(s[i + 1]);
    var d = s[i + 2] === "=" || s[i + 2] === undefined ? -1 : chB_B64.indexOf(s[i + 2]);
    var e = s[i + 3] === "=" || s[i + 3] === undefined ? -1 : chB_B64.indexOf(s[i + 3]);
    if (a < 0 || c < 0) break;
    out.push(((a << 2) | (c >> 4)) & 0xff);
    if (d >= 0) out.push((((c & 15) << 4) | (d >> 2)) & 0xff);
    if (e >= 0) out.push((((d & 3) << 6) | e) & 0xff);
  }
  return new Uint8Array(out);
}

function chB_randomByte() {
  try {
    var g = (typeof globalThis !== "undefined") ? globalThis : null;
    if (g && g.crypto && typeof g.crypto.getRandomValues === "function") {
      var buf = new Uint8Array(1);
      g.crypto.getRandomValues(buf);
      return buf[0];
    }
  } catch (e) { /* 落到 Math.random */ }
  return Math.floor(Math.random() * 256) & 0xff;
}

// ---------------------------------------------------------------------------
// AES（纯 JS，支持 128/192/256 位密钥；九游用 AES-128-CBC + PKCS#7 填充）
// S 盒由 GF(2^8) 求逆 + 仿射变换现场生成，不抄表。
// aesEncryptCbc(key, iv, plain) / aesDecryptCbc(key, iv, cipher)：
//   key/iv/plain/cipher 接受 Uint8Array | number[] | string(UTF-8)；返回 Uint8Array。
//   加密自动加 PKCS#7 填充；解密校验并去除填充，填充非法时抛 Error。
// ---------------------------------------------------------------------------
function chB_gfMul(a, b) {
  var p = 0;
  for (var i = 0; i < 8; i++) {
    if (b & 1) p ^= a;
    var hi = a & 0x80;
    a = (a << 1) & 0xff;
    if (hi) a ^= 0x1b;
    b >>= 1;
  }
  return p;
}

var chB_aesTables = null;
function chB_aesInit() {
  if (chB_aesTables) return chB_aesTables;
  var sbox = new Uint8Array(256);
  var invSbox = new Uint8Array(256);
  for (var i = 0; i < 256; i++) {
    var inv = 0;
    if (i !== 0) {
      // GF(2^8) 中 a^254 即逆元
      var result = 1, base = i, exp = 254;
      while (exp > 0) {
        if (exp & 1) result = chB_gfMul(result, base);
        base = chB_gfMul(base, base);
        exp >>= 1;
      }
      inv = result;
    }
    var s = inv;
    for (var r = 1; r <= 4; r++) s ^= ((inv << r) | (inv >> (8 - r))) & 0xff;
    s = (s ^ 0x63) & 0xff;
    sbox[i] = s;
    invSbox[s] = i;
  }
  chB_aesTables = { sbox: sbox, invSbox: invSbox };
  return chB_aesTables;
}

function chB_aesExpandKey(key) {
  var t = chB_aesInit();
  var Nk = key.length / 4;
  if (Nk !== 4 && Nk !== 6 && Nk !== 8) throw new Error("AES 密钥长度必须是 16/24/32 字节");
  var Nr = Nk + 6;
  var w = new Uint8Array(16 * (Nr + 1));
  w.set(key);
  var rcon = 1;
  for (var i = Nk; i < 4 * (Nr + 1); i++) {
    var a = w[(i - 1) * 4], b = w[(i - 1) * 4 + 1], c = w[(i - 1) * 4 + 2], d = w[(i - 1) * 4 + 3];
    if (i % Nk === 0) {
      var na = t.sbox[b] ^ rcon, nb = t.sbox[c], nc = t.sbox[d], nd = t.sbox[a];
      a = na; b = nb; c = nc; d = nd;
      rcon = chB_gfMul(rcon, 2);
    } else if (Nk > 6 && i % Nk === 4) {
      a = t.sbox[a]; b = t.sbox[b]; c = t.sbox[c]; d = t.sbox[d];
    }
    w[i * 4] = w[(i - Nk) * 4] ^ a;
    w[i * 4 + 1] = w[(i - Nk) * 4 + 1] ^ b;
    w[i * 4 + 2] = w[(i - Nk) * 4 + 2] ^ c;
    w[i * 4 + 3] = w[(i - Nk) * 4 + 3] ^ d;
  }
  return { roundKeys: w, Nr: Nr };
}

function chB_aesAddRoundKey(state, roundKeys, round) {
  for (var i = 0; i < 16; i++) state[i] ^= roundKeys[round * 16 + i];
}

function chB_aesEncryptBlock(block, expanded) {
  var t = chB_aesInit();
  var s = new Uint8Array(block);
  var Nr = expanded.Nr, rk = expanded.roundKeys;
  var i, r, c;
  chB_aesAddRoundKey(s, rk, 0);
  for (var round = 1; round <= Nr; round++) {
    for (i = 0; i < 16; i++) s[i] = t.sbox[s[i]];                    // SubBytes
    var shifted = new Uint8Array(16);                                 // ShiftRows（状态按列主序）
    for (r = 0; r < 4; r++) {
      for (c = 0; c < 4; c++) shifted[r + 4 * c] = s[r + 4 * ((c + r) % 4)];
    }
    s = shifted;
    if (round < Nr) {                                                 // MixColumns（末轮跳过）
      for (c = 0; c < 4; c++) {
        var a0 = s[4 * c], a1 = s[4 * c + 1], a2 = s[4 * c + 2], a3 = s[4 * c + 3];
        s[4 * c]     = chB_gfMul(a0, 2) ^ chB_gfMul(a1, 3) ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ chB_gfMul(a1, 2) ^ chB_gfMul(a2, 3) ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ chB_gfMul(a2, 2) ^ chB_gfMul(a3, 3);
        s[4 * c + 3] = chB_gfMul(a0, 3) ^ a1 ^ a2 ^ chB_gfMul(a3, 2);
      }
    }
    chB_aesAddRoundKey(s, rk, round);
  }
  return s;
}

function chB_aesDecryptBlock(block, expanded) {
  var t = chB_aesInit();
  var s = new Uint8Array(block);
  var Nr = expanded.Nr, rk = expanded.roundKeys;
  var i, r, c;
  chB_aesAddRoundKey(s, rk, Nr);
  for (var round = Nr - 1; round >= 0; round--) {
    var unshifted = new Uint8Array(16);                               // InvShiftRows
    for (r = 0; r < 4; r++) {
      for (c = 0; c < 4; c++) unshifted[r + 4 * c] = s[r + 4 * ((c - r + 4) % 4)];
    }
    s = unshifted;
    for (i = 0; i < 16; i++) s[i] = t.invSbox[s[i]];                  // InvSubBytes
    chB_aesAddRoundKey(s, rk, round);
    if (round > 0) {                                                  // InvMixColumns
      for (c = 0; c < 4; c++) {
        var a0 = s[4 * c], a1 = s[4 * c + 1], a2 = s[4 * c + 2], a3 = s[4 * c + 3];
        s[4 * c]     = chB_gfMul(a0, 14) ^ chB_gfMul(a1, 11) ^ chB_gfMul(a2, 13) ^ chB_gfMul(a3, 9);
        s[4 * c + 1] = chB_gfMul(a0, 9) ^ chB_gfMul(a1, 14) ^ chB_gfMul(a2, 11) ^ chB_gfMul(a3, 13);
        s[4 * c + 2] = chB_gfMul(a0, 13) ^ chB_gfMul(a1, 9) ^ chB_gfMul(a2, 14) ^ chB_gfMul(a3, 11);
        s[4 * c + 3] = chB_gfMul(a0, 11) ^ chB_gfMul(a1, 13) ^ chB_gfMul(a2, 9) ^ chB_gfMul(a3, 14);
      }
    }
  }
  return s;
}

function chB_aesEncryptCbc(key, iv, plain) {
  var k = chB_toBytes(key);
  var v = chB_toBytes(iv);
  var p = chB_toBytes(plain);
  if (v.length !== 16) throw new Error("AES-CBC 的 IV 必须是 16 字节");
  var expanded = chB_aesExpandKey(k);
  var pad = 16 - (p.length % 16);
  var padded = new Uint8Array(p.length + pad);
  padded.set(p);
  for (var i = p.length; i < padded.length; i++) padded[i] = pad;
  var out = new Uint8Array(padded.length);
  var prev = new Uint8Array(v);
  for (var off = 0; off < padded.length; off += 16) {
    var block = new Uint8Array(16);
    for (var j = 0; j < 16; j++) block[j] = padded[off + j] ^ prev[j];
    var enc = chB_aesEncryptBlock(block, expanded);
    out.set(enc, off);
    prev = enc;
  }
  return out;
}

function chB_aesDecryptCbc(key, iv, cipher) {
  var k = chB_toBytes(key);
  var v = chB_toBytes(iv);
  var c = chB_toBytes(cipher);
  if (v.length !== 16) throw new Error("AES-CBC 的 IV 必须是 16 字节");
  if (c.length === 0 || c.length % 16 !== 0) throw new Error("AES-CBC 密文长度必须是 16 的倍数");
  var expanded = chB_aesExpandKey(k);
  var out = new Uint8Array(c.length);
  var prev = new Uint8Array(v);
  for (var off = 0; off < c.length; off += 16) {
    var block = c.slice(off, off + 16);
    var dec = chB_aesDecryptBlock(block, expanded);
    for (var j = 0; j < 16; j++) out[off + j] = dec[j] ^ prev[j];
    prev = block;
  }
  var pad = out[out.length - 1];
  if (pad < 1 || pad > 16 || pad > out.length) throw new Error("AES-CBC PKCS#7 填充非法");
  for (var i = out.length - pad; i < out.length; i++) {
    if (out[i] !== pad) throw new Error("AES-CBC PKCS#7 填充非法");
  }
  return out.slice(0, out.length - pad);
}

function chB_aesEncryptEcb(key, plain) {
  var expanded = chB_aesExpandKey(chB_toBytes(key));
  var p = chB_toBytes(plain);
  var pad = 16 - (p.length % 16);
  var padded = new Uint8Array(p.length + pad);
  padded.set(p);
  for (var i = p.length; i < padded.length; i++) padded[i] = pad;
  var out = new Uint8Array(padded.length);
  for (var off = 0; off < padded.length; off += 16) {
    out.set(chB_aesEncryptBlock(padded.slice(off, off + 16), expanded), off);
  }
  return out;
}

function chB_aesDecryptEcb(key, cipher) {
  var expanded = chB_aesExpandKey(chB_toBytes(key));
  var c = chB_toBytes(cipher);
  if (c.length === 0 || c.length % 16 !== 0) throw new Error("AES-ECB 密文长度必须是 16 的倍数");
  var out = new Uint8Array(c.length);
  for (var off = 0; off < c.length; off += 16) {
    out.set(chB_aesDecryptBlock(c.slice(off, off + 16), expanded), off);
  }
  var pad = out[out.length - 1];
  if (pad < 1 || pad > 16 || pad > out.length) throw new Error("AES-ECB PKCS#7 填充非法");
  for (var i = out.length - pad; i < out.length; i++) {
    if (out[i] !== pad) throw new Error("AES-ECB PKCS#7 填充非法");
  }
  return out.slice(0, out.length - pad);
}

// ---------------------------------------------------------------------------
// RSA PKCS#1 v1.5 公钥加密（BigInt 模幂）
// rsaPkcs1Encrypt(message, modulus, exponent[, opts]) -> Uint8Array（长度 = 模数字节数）
//   message：Uint8Array | number[] | string(UTF-8)
//   modulus / exponent：BigInt | 十六进制字符串（可带 0x）| Uint8Array/number[]（大端）| number
//   opts.modulusBytes：强制模数字节数（默认按模数位长推导）；opts.rng：() => 0-255，测试时注入确定性随机源
//   填充：0x00 || 0x02 || PS(>=8 字节非零随机) || 0x00 || M；消息过长抛 Error。
// ---------------------------------------------------------------------------
function chB_toBigInt(v) {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return BigInt(v);
  if (typeof v === "string") {
    var s = v.trim();
    if (!s) throw new Error("RSA 参数为空");
    return BigInt(/^0x/i.test(s) ? s : "0x" + s.replace(/\s+/g, ""));
  }
  var bytes = chB_toBytes(v);
  var n = 0n;
  for (var i = 0; i < bytes.length; i++) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

function chB_bigIntToBytes(n, length) {
  var out = new Uint8Array(length);
  var v = n;
  for (var i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  if (v !== 0n) throw new Error("RSA 结果超出模数字节数");
  return out;
}

function chB_modPow(base, exp, mod) {
  if (mod === 1n) return 0n;
  var result = 1n;
  var b = base % mod;
  var e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

function chB_rsaPkcs1Encrypt(message, modulus, exponent, opts) {
  opts = opts || {};
  var m = chB_toBytes(message);
  var n = chB_toBigInt(modulus);
  var e = chB_toBigInt(exponent);
  if (n <= 0n || e <= 0n) throw new Error("RSA 模数/指数非法");
  var k = opts.modulusBytes || Math.ceil(n.toString(2).length / 8);
  if (m.length > k - 11) throw new Error("RSA 消息过长：模数 " + k + " 字节最多加密 " + (k - 11) + " 字节");
  var psLen = k - m.length - 3;
  var em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  for (var i = 0; i < psLen; i++) {
    var byte = 0;
    var guard = 0;
    while (byte === 0 && guard < 1000) {
      byte = (typeof opts.rng === "function" ? Number(opts.rng()) : chB_randomByte()) & 0xff;
      guard++;
    }
    if (byte === 0) throw new Error("RSA 填充随机源异常");
    em[2 + i] = byte;
  }
  em[2 + psLen] = 0x00;
  em.set(m, 3 + psLen);
  var c = chB_modPow(chB_toBigInt(em), e, n);
  return chB_bigIntToBytes(c, k);
}

// ---------------------------------------------------------------------------
// 渠道常量（协议事实见 SPEC 11.6–11.8）
// ---------------------------------------------------------------------------

var chB_MYAPP = {
  id: "myapp",
  sdkVersion: "2.2.2",
  wxAppId: "wx365db603f56bf4da",
  offerId: "1109425751",
  appChannel: "myapp"
};

var chB_UC = {
  id: "uc_platform",
  sdkVersion: "9.7.12.0",
  gameId: 918836,
  appId: "17",
  clientSdkVersion: "9.8.1.4",
  versionName: "0.16.5",
  versionCode: 412659,
  host: "sdk.9game.cn",
  smsHost: "sdk-account.9game.cn",
  initialRsaVer: 1,
  initialRsaPubKeyB64: "MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBAKjnX9Dkb4gVT2PbXg9QLPUSmoOQndKra4wfGwub16R/zjdqLJgDo6DisetD4diIw/1gjdSU+6nCEaiK+5a9F/8CAwEAAQ=="
};

var chB_M233 = {
  id: "m233",
  sdkVersion: "3.2.22",
  mpgSdkVersion: "30222",
  appKey: "168061442297",
  cpId: "168061",
  loginChannel: "233leyuan",
  appChannel: "allysdk.233leyuan",
  packageName: "com.netease.sky.meta",
  versionName: "0.17.0",
  versionCode: "431999",
  captchaBizCode: "ly_login_1wd65k6j"
};

function chB_randomBytes(ctx, n) {
  var out = new Uint8Array(n);
  try {
    var g = (typeof globalThis !== "undefined") ? globalThis : null;
    if (g && g.crypto && typeof g.crypto.getRandomValues === "function") {
      g.crypto.getRandomValues(out);
      return out;
    }
  } catch (e) { /* 落到 randHex */ }
  var hex = chB_randHex(ctx, n * 2);
  for (var i = 0; i < n; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16) & 0xff;
  return out;
}

// ---------------------------------------------------------------------------
// 应用宝辅助
// ---------------------------------------------------------------------------

var chB_UA_IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

function chB_myappSig(ctx) {
  var ts = String(chB_now(ctx));
  return { ts: ts, sig: ctx.md5(ts + "5C2F##3[6$^(68#%#D3E96;]35q#FB46") };
}

function chB_myappYsdkGet(ctx, stage, path, params, cb) {
  var url = "https://ysdk.qq.com" + path + "?" + chB_qs(params);
  chB_http(ctx, "myapp", stage, "GET", url, {
    allowStatus: true,
    autoRedirect: false,
    autoCookie: false
  }, function (err, res) {
    if (err) { cb(err, null, res); return; }
    var j = chB_jsonOf(res);
    if (!chB_isObj(j)) {
      cb(chB_err(stage, "YSDK 响应不是 JSON", res.status || 0, "bad_json"), null, res);
      return;
    }
    if (res.status !== 200 || Number(j.ret) !== 0) {
      chB_diag(ctx, "myapp", stage, false, "status=" + res.status + " ret=" + chB_str(j.ret));
      cb(chB_err(stage, chB_str(j.msg || j.message) || "YSDK 返回错误",
        res.status || 0, j.ret), j, res);
      return;
    }
    cb(null, j, res);
  });
}

function chB_myappCredFrom(data, entry) {
  data = chB_isObj(data) ? data : {};
  var expire = chB_pick(data, ["atk_expire", "expiresIn", "expires_in", "expire"]);
  return {
    entry: entry,
    openid: chB_str(chB_pick(data, ["openid", "openID", "open_id", "uid"])),
    atk: chB_str(chB_pick(data, ["atk", "accessToken", "access_token", "openkey"])),
    rtk: chB_str(chB_pick(data, ["rtk", "refreshToken", "refresh_token"])),
    pf: chB_str(data.pf),
    pfkey: chB_str(chB_pick(data, ["pfkey", "pfKey", "pf_key"])),
    atkExpire: expire === "" ? 0 : Number(expire)
  };
}

function chB_myappWxNick(ctx, cred, cb) {
  if (!cred.openid || !cred.atk) { cb(""); return; }
  var url = "https://api.weixin.qq.com/sns/userinfo?" +
    chB_qs({ access_token: cred.atk, openid: cred.openid });
  chB_http(ctx, "myapp", "wx_userinfo", "GET", url, {
    allowStatus: true, autoRedirect: false, autoCookie: false
  }, function (err, res) {
    if (err) { cb(""); return; }
    var j = chB_jsonOf(res) || {};
    cb(chB_str(j.nickname));
  });
}

function chB_myappQqNick(ctx, cred, fallback, cb) {
  if (!cred.openid || !cred.atk) { cb(fallback || ""); return; }
  var url = "https://graph.qq.com/user/get_user_info?" + chB_qs({
    access_token: cred.atk,
    oauth_consumer_key: chB_MYAPP.offerId,
    openid: cred.openid
  });
  chB_http(ctx, "myapp", "qq_userinfo", "GET", url, {
    allowStatus: true, autoRedirect: false, autoCookie: false
  }, function (err, res) {
    if (err) { cb(fallback || ""); return; }
    var j = chB_jsonOf(res) || {};
    cb(chB_str(j.nickname) || fallback || "");
  });
}

function chB_qqHash33(s) {
  var e = 0;
  var text = chB_str(s);
  for (var i = 0; i < text.length; i++) e = (e + (e << 5) + text.charCodeAt(i)) | 0;
  return e & 0x7fffffff;
}

function chB_resolveUrl(base, loc) {
  loc = chB_str(loc).trim();
  if (!loc) return "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(loc)) return loc;
  var m = chB_str(base).match(/^(https?:\/\/[^\/]+)(\/[^?#]*)?/i);
  if (!m) return loc;
  if (loc.indexOf("//") === 0) return m[1].split(":")[0] + ":" + loc;
  if (loc.charAt(0) === "/") return m[1] + loc;
  var path = m[2] || "/";
  return m[1] + path.slice(0, path.lastIndexOf("/") + 1) + loc;
}

function chB_htmlDecode(s) {
  return chB_str(s).replace(/&amp;/g, "&").replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

function chB_decodeJsEscapes(s) {
  return chB_str(s)
    .replace(/\\x([0-9a-fA-F]{2})/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/\\u([0-9a-fA-F]{4})/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/\\\//g, "/").replace(/\\'/g, "'").replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function chB_qqAuthResult(text) {
  var s = chB_decodeJsEscapes(text).replace(/&amp;/g, "&");
  var auth = s.match(/(?:auth|https?):\/\/[^\s"'<>]*tauth\.qq\.com[^\s"'<>]*[?&]code=[^\s"'<>]+/i);
  if (auth) {
    var q = chB_parseQuery(auth[0]);
    if (q.code) return { kind: "code", code: q.code, pf: q.pf || "", pfkey: q.pfkey || "" };
  }
  var proxy = s.match(/https?:\/\/imgcache\.qq\.com\/open\/connect\/widget\/mobile\/login\/proxy\.htm#[^\s"'<>]*/i);
  if (proxy) {
    var frag = proxy[0].split("#")[1] || "";
    var f = chB_parseQuery(frag);
    if (f.access_token && f.openid) {
      return {
        kind: "implicit",
        accessToken: f.access_token,
        openid: f.openid,
        payToken: f.pay_token || "",
        expiresIn: Number(f.expires_in || 7200),
        pf: f.pf || "",
        pfkey: f.pfkey || ""
      };
    }
  }
  return null;
}

function chB_qqParseForm(html, baseUrl) {
  var body = chB_str(html);
  var fm = null;
  var formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  var cand;
  while ((cand = formRe.exec(body)) !== null) {
    if (/authorize/i.test(cand[1] || "")) { fm = cand; break; }
    if (!fm) fm = cand;
  }
  if (!fm) return null;
  var attrs = fm[1] || "";
  var actionM = attrs.match(/action\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  var methodM = attrs.match(/method\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  var fields = {};
  var inputRe = /<input\b([^>]*)>/gi;
  var im;
  while ((im = inputRe.exec(fm[2])) !== null) {
    var ia = im[1] || "";
    var nameM = ia.match(/name\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!nameM) continue;
    var valueM = ia.match(/value\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    fields[chB_htmlDecode(nameM[1] || nameM[2] || nameM[3] || "")] =
      chB_htmlDecode(valueM ? (valueM[1] || valueM[2] || valueM[3] || "") : "");
  }
  return {
    action: chB_resolveUrl(baseUrl, chB_htmlDecode(actionM ? (actionM[1] || actionM[2] || actionM[3] || "") : baseUrl)),
    method: chB_str(methodM ? (methodM[1] || methodM[2] || methodM[3] || "GET") : "GET").toUpperCase(),
    fields: fields
  };
}

function chB_qqGraphAuthorize(ctx, session, jar, cb) {
  var pSkey = jar.p_skey || jar.skey || "";
  if (!pSkey) {
    cb(chB_err("qq_authorize", "QQ 授权链未拿到 code，且无 p_skey 可兜底", 0, "no_code"));
    return;
  }
  var fields = {
    response_type: "code",
    client_id: chB_MYAPP.offerId,
    redirect_uri: "auth://tauth.qq.com/",
    scope: "all",
    state: "",
    switch: "",
    from_ptlogin: "1",
    src: "1",
    update_auth: "1",
    g_tk: String(chB_qqHash33(pSkey) === 0 ? 5381 : (function () {
      var e = 5381;
      for (var i = 0; i < pSkey.length; i++) e = (e + (e << 5) + pSkey.charCodeAt(i)) | 0;
      return e & 0x7fffffff;
    })()),
    auth_time: String(chB_now(ctx)),
    ui: chB_uuid(ctx)
  };
  chB_http(ctx, "myapp", "qq_graph_authorize", "POST",
    "https://graph.qq.com/oauth2.0/authorize", {
      allowStatus: true,
      autoRedirect: false,
      autoCookie: false,
      headers: {
        "User-Agent": chB_UA_IPHONE,
        Referer: session.mAuthUrl || "https://openmobile.qq.com/",
        Cookie: chB_cookieHeader(jar),
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: chB_qs(fields)
    }, function (err, res) {
      if (err) {
        if (jar.p_skey || jar.skey) { chB_qqGraphAuthorize(ctx, session, jar, cb); return; }
        cb(err); return;
      }
      jar = chB_collectCookies(res, jar);
      session.cookies = jar;
      var loc = chB_headerGet(res.headers, "location");
      var result = chB_qqAuthResult(loc) || chB_qqAuthResult(res.body);
      if (result) { cb(null, result, jar); return; }
      cb(chB_err("qq_authorize", "QQ graph authorize 兜底未拿到 code", res.status || 0, "no_code"));
    });
}

function chB_qqFollowAuth(ctx, session, startUrl, jar, cb) {
  var hops = 0;
  function step(url, referer) {
    var direct = chB_qqAuthResult(url);
    if (direct) { cb(null, direct, jar); return; }
    if (!/^https?:\/\//i.test(url)) { chB_qqGraphAuthorize(ctx, session, jar, cb); return; }
    if ((jar.p_skey || jar.skey) && /^https?:\/\/connect\.qq\.com(?:\/|$|\?)/i.test(url)) {
      chB_qqGraphAuthorize(ctx, session, jar, cb); return;
    }
    if (hops >= 6) { chB_qqGraphAuthorize(ctx, session, jar, cb); return; }
    hops++;
    chB_http(ctx, "myapp", "qq_authorize", "GET", url, {
      allowStatus: true,
      autoRedirect: false,
      autoCookie: false,
      headers: {
        "User-Agent": chB_UA_IPHONE,
        Referer: referer || session.xloginUrl || "",
        Cookie: chB_cookieHeader(jar)
      }
    }, function (err, res) {
      if (err) { cb(err); return; }
      jar = chB_collectCookies(res, jar);
      session.cookies = jar;
      var loc = chB_headerGet(res.headers, "location");
      if (loc) {
        var next = chB_resolveUrl(url, loc);
        var found = chB_qqAuthResult(next);
        if (found) { cb(null, found, jar); return; }
        step(next, url);
        return;
      }
      var body = chB_str(res.body);
      var foundBody = chB_qqAuthResult(body);
      if (foundBody) { cb(null, foundBody, jar); return; }
      var decodedBody = chB_decodeJsEscapes(body).replace(/&amp;/g, "&");
      var jump = decodedBody.match(/(?:window\.|top\.|self\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i) ||
        decodedBody.match(/location\.replace\(\s*["']([^"']+)["']\s*\)/i) ||
        decodedBody.match(/<meta[^>]+http-equiv\s*=\s*["']refresh["'][^>]*content\s*=\s*["'][^"']*?url=([^"'\s>]+)/i);
      if (jump) {
        var jumpUrl = chB_resolveUrl(url, jump[1]);
        if (jumpUrl !== url) { step(jumpUrl, url); return; }
      }
      var form = chB_qqParseForm(body, url);
      if (form && /authorize/i.test(form.action)) {
        if (!form.fields.g_tk && (jar.p_skey || jar.skey)) {
          var key = jar.p_skey || jar.skey;
          var gtk = 5381;
          for (var i = 0; i < key.length; i++) gtk = (gtk + (gtk << 5) + key.charCodeAt(i)) | 0;
          form.fields.g_tk = String(gtk & 0x7fffffff);
        }
        if (form.method === "POST") {
          chB_http(ctx, "myapp", "qq_authorize_form", "POST", form.action, {
            allowStatus: true,
            autoRedirect: false,
            autoCookie: false,
            headers: {
              "User-Agent": chB_UA_IPHONE,
              Referer: url,
              Cookie: chB_cookieHeader(jar),
              "Content-Type": "application/x-www-form-urlencoded"
            },
            body: chB_qs(form.fields)
          }, function (ferr, fres) {
            if (ferr) { cb(ferr); return; }
            jar = chB_collectCookies(fres, jar);
            session.cookies = jar;
            var floc = chB_headerGet(fres.headers, "location");
            var ffound = chB_qqAuthResult(floc) || chB_qqAuthResult(fres.body);
            if (ffound) { cb(null, ffound, jar); return; }
            if (floc) { step(chB_resolveUrl(form.action, floc), form.action); return; }
            chB_qqGraphAuthorize(ctx, session, jar, cb);
          });
          return;
        }
        step(form.action + (form.action.indexOf("?") >= 0 ? "&" : "?") + chB_qs(form.fields), url);
        return;
      }
      chB_qqGraphAuthorize(ctx, session, jar, cb);
    });
  }
  step(startUrl, session.xloginUrl || "");
}

function chB_myappPrepareResult(ctx, account, cred) {
  var isWx = cred.entry !== "qq";
  var extraData = {
    login_type: isWx ? 8 : 2,
    session_id: isWx ? "hy_gameid" : "openid",
    session_type: isWx ? "wc_actoken" : "kp_actoken",
    openid: cred.openid,
    openkey: cred.atk,
    pf: cred.pf || "",
    pfkey: cred.pfkey || "",
    zoneid: "1"
  };
  var extraDataStr = JSON.stringify(extraData);
  var realname = JSON.stringify({ realname_type: 0, age: 22 });
  chB_diag(ctx, "myapp", "prepare", true, "entry=" + (isWx ? "wechat" : "qq"));
  return {
    uid: cred.openid,
    session: cred.atk,
    loginChannel: "myapp",
    appChannel: chB_MYAPP.appChannel,
    sdkVersion: chB_MYAPP.sdkVersion,
    extraReq: {
      is_unisdk_guest: 0,
      get_access_token: "1",
      extra_data: extraDataStr,
      realname: realname
    },
    extraSeed: { extra_data: extraDataStr, realname: realname },
    escapeSlash: true,
    diag: { entry: isWx ? "wechat" : "qq" }
  };
}

// ---------------------------------------------------------------------------
// 九游辅助
// ---------------------------------------------------------------------------

function chB_ucDevice(ctx) {
  var d = chB_device(ctx, "uc_platform");
  if (!d.androidId || d.androidId.length !== 16) d.androidId = chB_randHex(ctx, 16);
  if (!d.utdid || d.utdid.length !== 24) d.utdid = chB_randHex(ctx, 24);
  if (!d.csid) d.csid = chB_uuid(ctx);
  if (!d.firstInstallTime) d.firstInstallTime = chB_now(ctx);
  if (!d.rsaVer) d.rsaVer = chB_UC.initialRsaVer;
  if (!d.rsaPubKeyB64) d.rsaPubKeyB64 = chB_UC.initialRsaPubKeyB64;
  if (d.werewolf === undefined) d.werewolf = "";
  if (d.si === undefined) d.si = "";
  return d;
}

function chB_derRead(bytes, offset) {
  if (offset >= bytes.length) throw new Error("DER 截断");
  var tag = bytes[offset++];
  if (offset >= bytes.length) throw new Error("DER 截断");
  var lenByte = bytes[offset++];
  var len;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    var n = lenByte & 0x7f;
    if (n === 0 || n > 4 || offset + n > bytes.length) throw new Error("DER 长度非法");
    len = 0;
    for (var i = 0; i < n; i++) len = (len << 8) | bytes[offset++];
  }
  if (offset + len > bytes.length) throw new Error("DER 长度越界");
  return { tag: tag, start: offset, end: offset + len, next: offset + len };
}

function chB_parseSpki(b64) {
  var der = chB_b64Decode(chB_str(b64));
  var outer = chB_derRead(der, 0);
  if (outer.tag !== 0x30) throw new Error("SPKI 外层不是 SEQUENCE");
  var alg = chB_derRead(der, outer.start);
  if (alg.tag !== 0x30) throw new Error("SPKI 算法段非法");
  var bits = chB_derRead(der, alg.next);
  if (bits.tag !== 0x03 || bits.start >= bits.end || der[bits.start] !== 0) {
    throw new Error("SPKI BIT STRING 非法");
  }
  var inner = chB_derRead(der, bits.start + 1);
  if (inner.tag !== 0x30) throw new Error("RSA 公钥段非法");
  var mod = chB_derRead(der, inner.start);
  var exp = chB_derRead(der, mod.next);
  if (mod.tag !== 0x02 || exp.tag !== 0x02) throw new Error("RSA 整数段非法");
  var modulus = der.slice(mod.start, mod.end);
  var exponent = der.slice(exp.start, exp.end);
  while (modulus.length > 1 && modulus[0] === 0) modulus = modulus.slice(1);
  while (exponent.length > 1 && exponent[0] === 0) exponent = exponent.slice(1);
  if (!modulus.length || !exponent.length) throw new Error("RSA 公钥为空");
  return {
    modulusHex: chB_bytesToHex(modulus),
    exponentHex: chB_bytesToHex(exponent),
    modulusBytes: modulus.length
  };
}

function chB_ucPlain(ctx, device, service, data) {
  var md5u = function (s) { return ctx.md5(s).toUpperCase(); };
  var emptyMd5 = md5u("ffffffffffffffff"); // 原版 sola/mikasa 取值
  var ex = [
    "werewolf:" + chB_str(device.werewolf),
    "orient:L",
    "sola:" + emptyMd5,
    "csid:" + device.csid,
    "netType:-2",
    "bssid:02:00:00:00:00:00",
    "utdid:" + device.utdid,
    "net_id:-1",
    "imsi:",
    "osId:" + device.androidId,
    "resY:1080",
    "resX:1920",
    "ssid:<unknown ssid>",
    "mac:",
    "kaisa:" + md5u(device.csid),
    "ackerman:" + md5u(device.androidId),
    "imei:",
    "mikasa:" + emptyMd5,
    "model:Pixel 6",
    "mobi:",
    "net:wifi",
    "uya:" + md5u(device.utdid),
    "oaId:null"
  ].join("|");
  return {
    id: chB_now(ctx),
    service: service,
    data: data || {},
    game: {
      cpId: 0,
      gameId: chB_UC.gameId,
      channelId: "",
      serverId: 0,
      serverName: "",
      roleId: "",
      roleName: "",
      roleLevel: "",
      zoneId: "",
      zoneName: "",
      apkChannelId: "",
      versionCode: chB_UC.versionCode,
      versionName: chB_UC.versionName,
      brandId: "JY",
      firstInstallTime: device.firstInstallTime,
      packType: "net",
      sign: "",
      runtimeType: ""
    },
    client: {
      ex: ex,
      fr: "API Level-33 - Google Pixel 6-13",
      os: "android",
      si: chB_str(device.si),
      ve: chB_UC.clientSdkVersion,
      mve: chB_UC.clientSdkVersion,
      appId: chB_UC.appId,
      apiLevel: 33,
      ssid: "<unknown ssid>"
    }
  };
}

function chB_ucCallRaw(ctx, service, data, cb) {
  var device = chB_ucDevice(ctx);
  var host = service.indexOf("unifiedAccount.") === 0 ? chB_UC.smsHost : chB_UC.host;
  var envelope;
  var aesKey;
  var iv;
  try {
    var pub = chB_parseSpki(device.rsaPubKeyB64);
    aesKey = chB_randomBytes(ctx, 16);
    iv = chB_randomBytes(ctx, 16);
    var plain = chB_utf8Encode(JSON.stringify(chB_ucPlain(ctx, device, service, data)));
    var cipher = chB_aesEncryptCbc(aesKey, iv, plain);
    envelope = {
      k: chB_b64Encode(chB_rsaPkcs1Encrypt(aesKey, pub.modulusHex, pub.exponentHex,
        { modulusBytes: pub.modulusBytes })),
      i: chB_b64Encode(chB_rsaPkcs1Encrypt(iv, pub.modulusHex, pub.exponentHex,
        { modulusBytes: pub.modulusBytes })),
      d: chB_b64Encode(cipher),
      v: Number(device.rsaVer || chB_UC.initialRsaVer)
    };
  } catch (e) {
    cb(chB_err("uc_crypto", "九游请求加密失败：" + chB_str(e && e.message || e), 0, "encrypt_fail"));
    return;
  }
  var url = "http://" + host + "/ng/client/" + service + "?ver=0&df=adat&os=android";
  chB_http(ctx, "uc_platform", "uc_" + service, "POST", url, {
    allowStatus: true,
    autoRedirect: false,
    autoCookie: false,
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "okhttp/${project.version}",
      Host: host
    },
    body: JSON.stringify(envelope)
  }, function (err, res) {
    if (err) { cb(err); return; }
    var outer = chB_jsonOf(res);
    if (!chB_isObj(outer)) {
      cb(chB_err("uc_" + service, "九游响应不是 JSON", res.status || 0, "bad_json"));
      return;
    }
    if (!outer.d) {
      cb(null, {
        state: { code: outer.c === undefined ? 0 : outer.c, msg: "" },
        data: {},
        httpStatus: res.status || 0
      });
      return;
    }
    try {
      var plainBytes = chB_aesDecryptCbc(aesKey, iv, chB_b64Decode(chB_str(outer.d)));
      var biz = JSON.parse(chB_utf8Decode(plainBytes));
      if (!chB_isObj(biz)) throw new Error("业务响应不是对象");
      if (!chB_isObj(biz.state)) biz.state = { code: outer.c || 0, msg: "" };
      if (!chB_isObj(biz.data)) biz.data = {};
      biz.httpStatus = res.status || 0;
      cb(null, biz);
    } catch (e2) {
      cb(chB_err("uc_" + service, "九游响应解密失败：" + chB_str(e2 && e2.message || e2),
        res.status || 0, "decrypt_fail"));
    }
  });
}

function chB_ucEnsureInit(ctx, force, cb) {
  var device = chB_ucDevice(ctx);
  if (device.si && !force) { cb(null, device); return; }
  chB_ucCallRaw(ctx, "system.getSecurityKey", {}, function (err, biz) {
    if (!err && biz && Number(biz.state.code) === 1) {
      var data = biz.data || {};
      var securityKey = chB_str(data.securityKey);
      var sep = securityKey.indexOf("|");
      if (sep > 0) {
        var ver = Number(securityKey.slice(0, sep));
        var pubB64 = securityKey.slice(sep + 1);
        try {
          chB_parseSpki(pubB64);
          if (ver > 0) { device.rsaVer = ver; device.rsaPubKeyB64 = pubB64; }
        } catch (e) { /* 公钥不可解析则保留旧值 */ }
      }
      var werewolf = chB_str(data.device || data.crcCode);
      if (werewolf) device.werewolf = werewolf;
    }
    chB_ucCallRaw(ctx, "si.apply", {}, function (err2, biz2) {
      // 原版：si.apply 失败不硬拦截，带空 si 继续业务请求
      if (!err2 && biz2 && Number(biz2.state.code) === 1 && biz2.data.si) {
        device.si = chB_str(biz2.data.si);
        chB_diag(ctx, "uc_platform", "uc_init", true, "si_ready");
      } else {
        chB_diag(ctx, "uc_platform", "uc_init", false, "si_apply_failed_continue");
      }
      cb(null, device);
    });
  });
}

function chB_ucCall(ctx, service, data, cb) {
  chB_ucEnsureInit(ctx, false, function (err) {
    if (err) { cb(err); return; }
    chB_ucCallRaw(ctx, service, data, cb);
  });
}

function chB_ucCredFrom(ctx, data, prev) {
  data = chB_isObj(data) ? data : {};
  prev = chB_isObj(prev) ? prev : {};
  var timeout = Number(data.timeout || 86400);
  if (!timeout || timeout <= 0) timeout = 86400;
  var mobile = chB_str(data.mobile) || prev.mobile || prev.phone || "";
  return {
    sid: chB_str(data.sid) || prev.sid || "",
    refreshToken: chB_str(data.refreshToken) || prev.refreshToken || "",
    accountId: chB_str(data.accountId || data.ucid) || prev.accountId || "",
    passportKey: chB_str(data.passportKey) || prev.passportKey || mobile ||
      chB_str(data.localId) || chB_str(data.accountId || data.ucid) ||
      prev.accountId || "",
    mobile: mobile,
    phone: mobile,
    serviceTicket: chB_str(data.serviceTicket) || prev.serviceTicket || "",
    subAccounts: Array.isArray(data.subAccounts) ? data.subAccounts
      : (Array.isArray(prev.subAccounts) ? prev.subAccounts : []),
    sidExpiresAt: data.sid ? chB_now(ctx) + timeout * 1000 : (prev.sidExpiresAt || 0),
    nick: chB_str(data.mobile || data.nickName || data.userName || data.accountId) || prev.nick || ""
  };
}

/* 小号标签：备注/描述/子描述/角色信息/别名去重取前两段（协议事实）。 */
function chB_ucAidLabel(a, idx) {
  if (!chB_isObj(a)) return "小号 " + ((idx || 0) + 1);
  var rolePart = "";
  if (typeof a.accountRoleInfo === "string" &&
      a.accountRoleInfo.trim().charAt(0) === "{") {
    try {
      var ri = JSON.parse(a.accountRoleInfo);
      var rParts = [ri.zoneName, ri.roleName,
        ri.roleLevel ? ("Lv." + ri.roleLevel) : ""].filter(Boolean);
      if (rParts.length) rolePart = rParts.join(" ");
    } catch (e) { /* ignore */ }
  }
  var parts = [];
  [a.accountRemark, a.description, a.subDescription, rolePart, a.accountAlias]
    .forEach(function (v) {
      var t = chB_str(v).trim();
      if (t && parts.indexOf(t) < 0) parts.push(t);
    });
  if (!parts.length) return chB_str(a.accountId) || ("小号 " + ((idx || 0) + 1));
  return parts.slice(0, 2).join(" · ");
}

function chB_ucNormalizeAids(rawList) {
  var out = [], seen = {};
  (Array.isArray(rawList) ? rawList : []).forEach(function (a) {
    var id = chB_str(a && a.accountId).trim();
    if (!id || seen[id]) return;
    seen[id] = true;
    out.push({ subOpenId: id, nickName: chB_ucAidLabel(a, out.length) });
  });
  return out;
}

/* 分页拉全量小号：先 loginAccountSwitch，再 pageQueryGameAccount
   第 1 页兜底，之后按 totalCount 翻页（每页 10、最多 5 页）。
   任一步失败保留已拿到的数据，不阻断登录。 */
function chB_ucFetchAllSubs(ctx, serviceTicket, initialList, initialTotal, cb) {
  var st = chB_str(serviceTicket).trim();
  var allRaw = Array.isArray(initialList) ? initialList.slice() : [];
  var total = Number(initialTotal || 0);
  if (!st) { cb(chB_ucNormalizeAids(allRaw)); return; }
  var pageFrom = function (page) {
    if (page > 5 || !(total > allRaw.length ||
        (total === 0 && allRaw.length >= (page - 1) * 10))) {
      cb(chB_ucNormalizeAids(allRaw));
      return;
    }
    chB_ucCall(ctx, "unifiedAccount.pageQueryGameAccount",
      { serviceTicket: st, page: page, size: 10 }, function (err, biz) {
        if (err || Number(biz.state.code) !== 1 || !chB_isObj(biz.data)) {
          cb(chB_ucNormalizeAids(allRaw));
          return;
        }
        var more = Array.isArray(biz.data.accountList) ? biz.data.accountList : [];
        if (biz.data.totalCount) total = Number(biz.data.totalCount);
        if (!more.length) { cb(chB_ucNormalizeAids(allRaw)); return; }
        allRaw = allRaw.concat(more);
        if (more.length < 10) { cb(chB_ucNormalizeAids(allRaw)); return; }
        pageFrom(page + 1);
      });
  };
  var firstPage = function () {
    if (allRaw.length) { pageFrom(2); return; }
    chB_ucCall(ctx, "unifiedAccount.pageQueryGameAccount",
      { serviceTicket: st, page: 1, size: 10 }, function (err, biz) {
        if (!err && Number(biz.state.code) === 1 && chB_isObj(biz.data)) {
          if (Array.isArray(biz.data.accountList)) {
            allRaw = biz.data.accountList.slice();
          }
          total = Number(biz.data.totalCount || allRaw.length);
        }
        pageFrom(2);
      });
  };
  if (allRaw.length) { pageFrom(2); return; }
  chB_ucCall(ctx, "unifiedAccount.loginAccountSwitch",
    { serviceTicket: st }, function (err, biz) {
      if (!err && Number(biz.state.code) === 1 && chB_isObj(biz.data)) {
        if (Array.isArray(biz.data.accountList)) {
          allRaw = biz.data.accountList.slice();
        }
        total = Number(biz.data.totalCount || allRaw.length);
      }
      firstPage();
    });
}

function chB_ucLoginByTicket(ctx, serviceTicket, accountId, refreshToken, cb) {
  var req = {
    clusterCode: "",
    serviceTicket: chB_str(serviceTicket),
    accountId: chB_str(accountId),
    silent: false
  };
  if (refreshToken) req.refreshToken = chB_str(refreshToken);
  chB_ucCall(ctx, "unifiedAccount.loginByServiceTicket", req, cb);
}

// ---------------------------------------------------------------------------
// 233乐园辅助
// ---------------------------------------------------------------------------

function chB_m233Device(ctx) {
  var device = chB_device(ctx, "m233");
  if (!device.onlyId || device.onlyId.length !== 16) device.onlyId = chB_randHex(ctx, 16);
  if (!device.udid) device.udid = chB_uuid(ctx);
  if (!device.imei) {
    var digits = chB_randHex(ctx, 13).replace(/[a-f]/g, function (c) {
      return String(c.charCodeAt(0) % 10);
    });
    device.imei = "86" + digits;
  }
  device.model = "ALN-AL00";
  device.brand = "huawei";
  return device;
}

function chB_m233Keys(device) {
  var onlyId = chB_str(device.onlyId);
  var even = "";
  var odd = "";
  for (var i = 0; i < onlyId.length; i++) {
    if (i % 2 === 0) even += onlyId[i];
    else odd += onlyId[i];
  }
  var enc = (even + "0000000000000000").slice(0, 16);
  var dec = (odd.split("").reverse().join("") + "0000000000000000").slice(0, 16);
  return { enc: chB_utf8Encode(enc), dec: chB_utf8Encode(dec) };
}

function chB_m233Decode(ctx, device, res, stage, cb, plainOnly) {
  var ctype = chB_headerGet(res.headers, "content-type").toLowerCase();
  var ed = chB_headerGet(res.headers, "ed-version").toUpperCase();
  var body = chB_str(res.body);
  var encrypted = !plainOnly && (ed === "AO" || ctype.indexOf("text/plain") === 0 ||
    (body && body.trim().charAt(0) !== "{"));
  var j = null;
  try {
    if (encrypted && body) {
      var keys = chB_m233Keys(device);
      var plain = chB_aesDecryptEcb(keys.dec, chB_b64Decode(body.trim()));
      j = JSON.parse(chB_utf8Decode(plain));
    } else {
      j = chB_jsonOf(res);
    }
  } catch (e) {
    j = chB_jsonOf(res); // 解密失败回退明文 JSON（原版行为）
    if (!chB_isObj(j)) {
      cb(chB_err(stage, "233 响应解密/解析失败：" + chB_str(e && e.message || e),
        res.status || 0, "decode_fail"));
      return;
    }
  }
  if (!chB_isObj(j)) {
    cb(chB_err(stage, "233 响应不是 JSON", res.status || 0, "bad_json"));
    return;
  }
  j.httpStatus = res.status || 0;
  cb(null, j);
}

function chB_m233AppHeaders(device, encrypted, extra) {
  var headers = {
    uuid: "",
    onlyId: device.onlyId,
    appVersionCode: "4918769",
    channelId: "official",
    apkChannelId: "official",
    iosAndroid: "a",
    selfPackageName: "com.meta.box",
    supportAbi: "2",
    appAbi: "2",
    deviceBrand: device.brand,
    deviceModel: device.model,
    systemVersion: "13",
    systemVersionCode: "33",
    Accept: "application/json",
    "Content-Type": encrypted ? "text/plain" : "application/json; charset=UTF-8"
  };
  if (encrypted) headers["Ed-Version"] = "AO";
  if (extra) Object.keys(extra).forEach(function (k) { headers[k] = extra[k]; });
  return headers;
}

function chB_m233AppCall(ctx, stage, path, bodyObj, encrypted, extraHeaders, cb) {
  var device = chB_m233Device(ctx);
  var body;
  try {
    body = encrypted
      ? chB_b64Encode(chB_aesEncryptEcb(chB_m233Keys(device).enc,
          chB_utf8Encode(JSON.stringify(bodyObj || {}))))
      : JSON.stringify(bodyObj || {});
  } catch (e) {
    cb(chB_err(stage, "233 请求加密失败：" + chB_str(e && e.message || e), 0, "encrypt_fail"));
    return;
  }
  chB_http(ctx, "m233", stage, "POST", "https://api.233lyly.com" + path, {
    allowStatus: true,
    autoRedirect: false,
    autoCookie: false,
    headers: chB_m233AppHeaders(device, encrypted, extraHeaders),
    body: body
  }, function (err, res) {
    if (err) { cb(err); return; }
    chB_m233Decode(ctx, device, res, stage, cb);
  });
}

function chB_m233CombineCall(ctx, stage, path, bodyObj, extraHeaders, cb) {
  var device = chB_m233Device(ctx);
  var body;
  try {
    body = chB_b64Encode(chB_aesEncryptEcb(chB_m233Keys(device).enc,
      chB_utf8Encode(JSON.stringify(bodyObj || {}))));
  } catch (e) {
    cb(chB_err(stage, "233 请求加密失败：" + chB_str(e && e.message || e), 0, "encrypt_fail"));
    return;
  }
  var headers = {
    appKey: chB_M233.appKey,
    cpId: chB_M233.cpId,
    gamePackageName: chB_M233.packageName,
    selfPackageName: "com.meta.box",
    appVersionCode: "0",
    gameVersionCode: chB_M233.versionCode,
    sdkVersion: chB_M233.mpgSdkVersion,
    onlyId: device.onlyId,
    env: "system",
    metapaychannel: "",
    "Content-Type": "text/plain",
    "Ed-Version": "AO"
  };
  if (extraHeaders) Object.keys(extraHeaders).forEach(function (k) { headers[k] = extraHeaders[k]; });
  chB_http(ctx, "m233", stage, "POST", "https://combine.233lyly.com" + path, {
    allowStatus: true,
    autoRedirect: false,
    autoCookie: false,
    headers: headers,
    body: body
  }, function (err, res) {
    if (err) { cb(err); return; }
    chB_m233Decode(ctx, device, res, stage, cb);
  });
}

function chB_m233SsoCall(ctx, stage, path, bodyObj, cb) {
  var device = chB_m233Device(ctx);
  chB_http(ctx, "m233", stage, "POST", "https://sso.233lyly.com" + path, {
    allowStatus: true,
    autoRedirect: false,
    autoCookie: false,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      appKey: chB_M233.appKey
    },
    body: JSON.stringify(bodyObj || {})
  }, function (err, res) {
    if (err) { cb(err); return; }
    chB_m233Decode(ctx, device, res, stage, cb, true);
  });
}

function chB_m233BizError(stage, biz, fallback) {
  return chB_err(stage, chB_str(biz && (biz.message || biz.msg)) || fallback,
    (biz && biz.httpStatus) || 0, biz && biz.code);
}

function chB_m233TokensFrom(ctx, data, prev) {
  data = chB_isObj(data) ? data : {};
  prev = chB_isObj(prev) ? prev : {};
  var expire = data.accessTokenExpire;
  var expireMs = 0;
  if (expire !== undefined && expire !== null && expire !== "") {
    var n = Number(expire);
    expireMs = n < 1e12 ? n * 1000 : n;
  }
  return {
    accessToken: chB_str(data.accessToken) || prev.accessToken || "",
    refreshToken: chB_str(data.refreshToken) || prev.refreshToken || "",
    accessTokenExpiresAt: expireMs || prev.accessTokenExpiresAt || 0
  };
}

function chB_m233ApplyCombine(cred, data) {
  data = chB_isObj(data) ? data : {};
  var info = chB_isObj(data.myInfo) ? data.myInfo : {};
  var uuid = chB_str(info.uuid || data.uuid);
  var sessionId = chB_str(info.sessionId);
  if (!uuid || !sessionId) return false;
  cred.uuid = uuid;
  cred.sessionId = sessionId;
  if (data.combineToken) cred.combineToken = chB_str(data.combineToken);
  if (info.nickname) cred.nick = chB_str(info.nickname);
  if (info.bindIdCard !== undefined) cred.bindIdCard = !!info.bindIdCard;
  if (info.age !== undefined && info.age !== null && info.age !== "") cred.age = Number(info.age);
  return true;
}

function chB_m233ExchangeGame(ctx, cred, cb) {
  if (!cred.accessToken) {
    cb(chB_err("m233_exchange", "缺少 233 accessToken，无法换游戏会话", 0, "no_access_token"));
    return;
  }
  chB_m233SsoCall(ctx, "m233_sso_check", "/sso/sdk/empower/v2/check", {
    selfPkgName: chB_M233.packageName,
    biz: "game"
  }, function (err, biz) {
    if (err) { cb(err); return; }
    var tempToken = biz.data && chB_str(biz.data.tempToken);
    if (Number(biz.code) !== 200 || !tempToken) {
      cb(chB_m233BizError("m233_sso_check", biz, "233 SSO check 未返回 tempToken"));
      return;
    }
    chB_m233SsoCall(ctx, "m233_sso_token", "/sso/sdk/empower/v2/auth/token", {
      tempToken: tempToken,
      userAuthToken: cred.accessToken,
      permissionList: ["user_info"]
    }, function (err2, biz2) {
      if (err2) { cb(err2); return; }
      var authToken = biz2.data && chB_str(biz2.data.authToken);
      if (Number(biz2.code) !== 200 || !authToken) {
        cb(chB_m233BizError("m233_sso_token", biz2, "233 SSO auth/token 未返回 authToken"));
        return;
      }
      chB_m233CombineCall(ctx, "m233_combine_sso", "/combine/auth/v2/account/sso/check",
        { authToken: authToken }, null, function (err3, biz3) {
          if (err3) { cb(err3); return; }
          if (Number(biz3.code) !== 200 || !chB_m233ApplyCombine(cred, biz3.data)) {
            cb(chB_m233BizError("m233_combine_sso", biz3, "233 游戏会话字段不完整"));
            return;
          }
          chB_diag(ctx, "m233", "m233_exchange", true, "game_session_ready");
          cb(null, cred);
        });
    });
  });
}

function chB_m233RenewTokens(ctx, cred, cb) {
  chB_m233AppCall(ctx, "m233_renew", "/auth/v1/double/token/renew", {
    accessToken: cred.accessToken || "",
    refreshToken: cred.refreshToken || ""
  }, false, { isAuthorizable: "false" }, function (err, biz) {
    if (err) { cb(err); return; }
    var tokens = chB_m233TokensFrom(ctx, biz.data, cred);
    var freshToken = biz.data && chB_str(biz.data.accessToken);
    if (Number(biz.code) !== 200 || !freshToken) {
      cb(chB_m233BizError("m233_renew", biz, "233 双 Token 续期失败"));
      return;
    }
    cred.accessToken = tokens.accessToken;
    cred.refreshToken = tokens.refreshToken;
    cred.accessTokenExpiresAt = tokens.accessTokenExpiresAt;
    cb(null, cred);
  });
}

function chB_m233CombineCheck(ctx, cred, cb) {
  var attempt = function (extra, retryWithSession) {
    chB_m233CombineCall(ctx, "m233_combine_check", "/combine/auth/v2/account/check",
      {}, extra, function (err, biz) {
        if (!err && Number(biz.code) === 200 && chB_m233ApplyCombine(cred, biz.data)) {
          cb(null, cred);
          return;
        }
        if (retryWithSession && cred.sessionId) {
          attempt({ uuid: cred.uuid, sessionId: cred.sessionId }, false);
          return;
        }
        cb(err || chB_m233BizError("m233_combine_check", biz, "233 combine 续期失败"));
      });
  };
  if (cred.combineToken) {
    attempt({ uuid: cred.uuid, Authorization: cred.combineToken }, true);
  } else {
    attempt({ uuid: cred.uuid, sessionId: cred.sessionId }, false);
  }
}

function chB_pngSize(b64, fallbackW, fallbackH) {
  try {
    var bytes = chB_b64Decode(chB_str(b64).slice(0, 64));
    if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
      var w = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
      var h = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
      if (w > 0 && h > 0) return { width: w, height: h };
    }
  } catch (e) { /* 用兜底尺寸 */ }
  return { width: fallbackW, height: fallbackH };
}

// ---------------------------------------------------------------------------
// 渠道适配器（统一接口见 SPEC 2.1；回调签名见文件头任务约定）
// ---------------------------------------------------------------------------
var CHANNELS_B = {

  // ============================ 应用宝 myapp（微信 / QQ 双入口） ============================
  myapp: {
    id: "myapp",
    name: "应用宝（微信/QQ）",
    sdkVersion: chB_MYAPP.sdkVersion,
    loginKind: "qr",
    tested: false,

    start: function (ctx, params, done) {
      done = chB_once(done);
      params = chB_isObj(params) ? params : {};
      if (params.entry === "qq") this._startQq(ctx, params, done);
      else this._startWechat(ctx, params, done);
    },

    _startWechat: function (ctx, params, done) {
      var sign = chB_myappSig(ctx);
      chB_myappYsdkGet(ctx, "wx_scan_code_login", "/auth/wx_scan_code_login", {
        noncestr: "netease-all-" + sign.ts,
        scope: "snsapi_userinfo,snsapi_friend,snsapi_message",
        wx_appid: chB_MYAPP.wxAppId,
        loginplatform: "2",
        sig: sign.sig,
        appid: chB_MYAPP.wxAppId,
        timestamp: sign.ts
      }, function (err, data) {
        if (err) { done(err); return; }
        var fields = {};
        Object.keys(data).forEach(function (k) {
          if (k !== "ret" && k !== "msg") fields[k] = data[k];
        });
        var url = "https://open.weixin.qq.com/connect/sdk/qrconnect?" + chB_qs(fields);
        chB_http(ctx, "myapp", "wx_qrconnect", "GET", url, {
          allowStatus: true, autoRedirect: false, autoCookie: false
        }, function (err2, res) {
          if (err2) { done(err2); return; }
          var j = chB_jsonOf(res) || {};
          var uuid = chB_str(j.uuid);
          var qrB64 = j.qrcode && chB_str(j.qrcode.qrcodebase64);
          if (!uuid || !qrB64) {
            done(chB_err("wx_qrconnect", "微信 qrconnect 未返回二维码", res.status || 0, "no_qrcode"));
            return;
          }
          chB_diag(ctx, "myapp", "wx_start", true, "qrcode_ready");
          done(null, {
            kind: "qr",
            qrText: "",
            qrImage: "data:image/png;base64," + qrB64,
            url: "",
            session: {
              entry: "wechat",
              uuid: uuid,
              ts: sign.ts,
              sig: sign.sig,
              createdAt: chB_now(ctx)
            },
            message: "请用微信扫码确认登录；保持本页在前台等待，不要切到后台"
          });
        });
      });
    },

    _startQq: function (ctx, params, done) {
      // 按原版构造：redirect_uri 不编码
      var mAuthUrl = "https://openmobile.qq.com/oauth2.0/m_authorize?client_id=" +
        encodeURIComponent(chB_MYAPP.offerId) +
        "&scope=all&redirect_uri=auth://tauth.qq.com/&style=qr&response_type=code";
      chB_http(ctx, "myapp", "qq_m_authorize", "GET", mAuthUrl, {
        allowStatus: true,
        autoRedirect: false,
        autoCookie: false,
        headers: { "User-Agent": chB_UA_IPHONE }
      }, function (err, res) {
        if (err) { done(err); return; }
        var jar = chB_collectCookies(res, {});
        var loc = chB_headerGet(res.headers, "location");
        var xloginUrl = "";
        if (loc && loc.indexOf("xlogin") >= 0) xloginUrl = chB_resolveUrl(mAuthUrl, loc);
        if (!xloginUrl) {
          // var src 是 JS 转义字符串（\x3A\x2F...），必须先解 JS 转义再解 HTML 实体
          var m = chB_str(res.body).match(/var\s+src\s*=\s*["']([^"']+)["']/i);
          if (m) xloginUrl = chB_htmlDecode(chB_decodeJsEscapes(m[1]));
        }
        if (!xloginUrl || xloginUrl.indexOf("?") < 0) {
          done(chB_err("qq_m_authorize",
            "QQ 授权入口未返回 xlogin 地址（HTTP " + (res.status || 0) + "）",
            res.status || 0, "no_xlogin"));
          return;
        }
        chB_http(ctx, "myapp", "qq_xlogin", "GET", xloginUrl, {
          allowStatus: true,
          autoRedirect: false,
          autoCookie: false,
          headers: {
            "User-Agent": chB_UA_IPHONE,
            Referer: mAuthUrl,
            Cookie: chB_cookieHeader(jar)
          }
        }, function (err2, res2) {
          if (err2) { done(err2); return; }
          jar = chB_collectCookies(res2, jar);
          var vm = chB_str(res2.body).match(/ptui_version\s*=\s*encodeURIComponent\(\s*["']([^"']+)["']\s*\)/i);
          var jsVer = vm ? vm[1] : "";
          var qrUrl = "https://ssl.ptlogin2.qq.com/ptqrshow?" + chB_qs({
            s: "8",
            e: "0",
            appid: "716027609",
            type: "1",
            t: String(Math.random()),
            u1: "http://connect.qq.com",
            daid: "381",
            pt_3rd_aid: chB_MYAPP.offerId
          });
          chB_http(ctx, "myapp", "qq_ptqrshow", "GET", qrUrl, {
            allowStatus: true,
            autoRedirect: false,
            autoCookie: false,
            headers: {
              "User-Agent": chB_UA_IPHONE,
              Referer: xloginUrl,
              Cookie: chB_cookieHeader(jar)
            }
          }, function (err3, res3) {
            if (err3) { done(err3); return; }
            jar = chB_collectCookies(res3, jar);
            var body3 = chB_str(res3.body);
            var qm = body3.match(/ptui_qrcode_CB\s*\(\s*(\{[\s\S]*?\})\s*\)/i);
            var qrJson = {};
            if (qm) { try { qrJson = JSON.parse(qm[1]); } catch (e) { qrJson = {}; } }
            var qrcode = chB_str(qrJson.qrcode);
            if (!qrcode || !jar.qrsig) {
              var why = !qrcode && !jar.qrsig ? "未拿到二维码内容和 qrsig"
                : (!qrcode ? "未拿到二维码内容" : "未拿到 qrsig");
              var em = chB_str(qrJson.em);
              done(chB_err("qq_ptqrshow",
                "QQ 二维码获取失败：" + why + "（HTTP " + (res3.status || 0) +
                (em ? "，" + em : "") + "）",
                res3.status || 0, !qrcode ? "no_qrcode" : "no_qrsig"));
              return;
            }
            var qi = xloginUrl.indexOf("?");
            chB_diag(ctx, "myapp", "qq_start", true, "qrcode_ready");
            done(null, {
              kind: "qr",
              qrText: qrcode,
              url: "wtloginmqq3://ptlogin/qlogin?qrcode=" + encodeURIComponent(qrcode),
              urlLabel: "网页登录（一键授权）",
              session: {
                entry: "qq",
                cookies: jar,
                xloginUrl: xloginUrl,
                xloginQuery: qi >= 0 ? xloginUrl.slice(qi + 1).split("#")[0] : "",
                mAuthUrl: mAuthUrl,
                jsVer: jsVer,
                createdAt: chB_now(ctx)
              },
              message: "请用 QQ 扫码确认，或点「网页登录（一键授权）」在本机 QQ 完成授权；授权后切回本页前台等待"
            });
          });
        });
      });
    },

    poll: function (ctx, session, done) {
      done = chB_once(done);
      if (!chB_isObj(session) || !session.entry) {
        done(chB_err("myapp_poll", "登录会话缺失，请重新发起扫码", 0, "bad_session"));
        return;
      }
      if (session.entry === "qq") this._pollQq(ctx, session, done);
      else this._pollWechat(ctx, session, done);
    },

    _pollWechat: function (ctx, session, done) {
      if (!session.uuid || !session.ts || !session.sig) {
        done(chB_err("wx_poll", "微信扫码会话不完整，请重新发起", 0, "bad_session"));
        return;
      }
      var url = "https://long.open.weixin.qq.com/connect/l/qrconnect?" + chB_qs({
        f: "json",
        uuid: session.uuid
      });
      chB_http(ctx, "myapp", "wx_poll", "GET", url, {
        allowStatus: true,
        autoRedirect: false,
        autoCookie: false,
        timeout: 30
      }, function (err, res) {
        if (err) { done(err); return; }
        var j = chB_jsonOf(res) || {};
        var errcode = Number(j.wx_errcode);
        var code = chB_str(j.wx_code);
        if (errcode === 403) {
          done(null, { status: "expired", message: "已在微信取消登录，请重新发起" });
          return;
        }
        if (errcode === 402) {
          done(null, { status: "expired", message: "微信二维码已过期，请重新发起" });
          return;
        }
        if (!code) {
          done(null, {
            status: "waiting",
            message: errcode === 404 ? "已扫码，请在微信里确认" : "等待微信扫码",
            session: session
          });
          return;
        }
        chB_myappYsdkGet(ctx, "wx_verify_code", "/auth/wx_verify_code", {
          channel: "00000000",
          code: code,
          offerid: chB_MYAPP.offerId,
          platform: "desktop_m_wechat",
          client_hope_switch: "1",
          wx_appid: chB_MYAPP.wxAppId,
          version: chB_MYAPP.sdkVersion,
          sig: session.sig,
          anti_hope_switch: "1",
          appid: chB_MYAPP.wxAppId,
          timestamp: session.ts
        }, function (err2, data) {
          if (err2) { done(err2); return; }
          var raw = chB_myappCredFrom(data, "wechat");
          if (!raw.openid || !raw.atk) {
            done(chB_err("wx_verify_code", "微信登录响应缺少 openid/atk", 0, "incomplete_cred"));
            return;
          }
          var issuedAt = Math.floor(chB_now(ctx) / 1000);
          var cred = {
            entry: "wechat",
            openid: raw.openid,
            atk: raw.atk,
            rtk: raw.rtk,
            pf: raw.pf,
            pfkey: raw.pfkey,
            atkExpire: raw.atkExpire || 7200,
            issuedAt: issuedAt,
            atkExpiresAt: (issuedAt + (raw.atkExpire || 7200)) * 1000
          };
          chB_myappWxNick(ctx, cred, function (nick) {
            chB_diag(ctx, "myapp", "wx_login", true, "cred_saved");
            done(null, {
              status: "done",
              account: { uid: cred.openid, nick: nick || "微信账号", cred: cred },
              message: "微信登录成功"
            });
          });
        });
      });
    },

    _pollQq: function (ctx, session, done) {
      var jar = chB_isObj(session.cookies) ? session.cookies : {};
      if (!jar.qrsig) {
        done(chB_err("qq_poll", "QQ 扫码会话缺少 qrsig，请重新发起", 0, "bad_session"));
        return;
      }
      var params = {
        u1: "http://connect.qq.com",
        from_ui: "1",
        type: "1",
        ptlang: "2052",
        ptqrtoken: String(chB_qqHash33(jar.qrsig)),
        daid: "381",
        aid: "716027609",
        pt_3rd_aid: chB_MYAPP.offerId,
        pt_openlogin_data: chB_str(session.xloginQuery) + "&pt_flex=1",
        device: "2",
        ptopt: "1",
        pt_uistyle: "35"
      };
      if (session.jsVer) params.jsver = session.jsVer;
      params.r = String(Math.random());
      var url = "https://ssl.ptlogin2.qq.com/ptqrlogin?" + chB_qs(params);
      chB_http(ctx, "myapp", "qq_poll", "GET", url, {
        allowStatus: true,
        autoRedirect: false,
        autoCookie: false,
        headers: {
          "User-Agent": chB_UA_IPHONE,
          Referer: session.xloginUrl || "",
          Cookie: chB_cookieHeader(jar)
        }
      }, function (err, res) {
        if (err) { done(err); return; }
        jar = chB_collectCookies(res, jar);
        session.cookies = jar;
        var body = chB_str(res.body);
        var args = [];
        var am = body.match(/ptuiCB\s*\(([\s\S]*?)\)\s*;?/);
        if (am) {
          var re = /'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)"/g;
          var m;
          while ((m = re.exec(am[1])) !== null) {
            args.push(chB_decodeJsEscapes(m[1] !== undefined ? m[1] : m[2]));
          }
        }
        if (!args.length) {
          done(null, { status: "waiting",
            message: "等待 QQ 扫码（轮询响应暂无法解析，继续等待）", session: session });
          return;
        }
        var state = args[0];
        var nickHint = args[5] || "";
        if (state === "66" || state === "67") {
          done(null, {
            status: "waiting",
            message: state === "67" ? "已扫码，请在 QQ 里确认" : "等待 QQ 扫码",
            session: session
          });
          return;
        }
        if (state === "65" || state === "68") {
          done(null, { status: "expired", message: "QQ 二维码已过期，请重新发起" });
          return;
        }
        if (state !== "0" || !args[2]) {
          done(chB_err("qq_poll", "QQ 轮询返回状态 " + state +
            (args[4] ? "：" + args[4] : ""), res.status || 0, state));
          return;
        }
        chB_qqFollowAuth(ctx, session, args[2], jar, function (err2, auth, jar2) {
          if (err2) { done(err2); return; }
          session.cookies = jar2;
          var finishWithCred = function (cred) {
            chB_myappQqNick(ctx, cred, nickHint, function (nick) {
              chB_diag(ctx, "myapp", "qq_login", true, "cred_saved");
              done(null, {
                status: "done",
                account: { uid: cred.openid, nick: nick || "QQ账号", cred: cred },
                message: "QQ 登录成功"
              });
            });
          };
          if (auth.kind === "code") {
            var reqBody = JSON.stringify({ appID: chB_MYAPP.offerId, loginCode: auth.code });
            var sec = String(Math.floor(chB_now(ctx) / 1000));
            var plain = "POST\n/cmd/QQCodeLogin\njson\nysdk\n" + sec + "\n" + reqBody;
            var digestHex = ctx.hmacSha256("yyb@cloud_game:CQ8FA#", plain);
            var digest = chB_b64Encode(chB_hexToBytes(digestHex));
            chB_http(ctx, "myapp", "qq_code_login", "POST",
              "https://ysdk.qq.com/cmd/QQCodeLogin?", {
                allowStatus: true,
                autoRedirect: false,
                autoCookie: false,
                headers: {
                  "Content-Type": "json",
                  "Auth-Secret-ID": "ysdk",
                  "Auth-Request-Time": sec,
                  "Auth-Secret-Digest": digest
                },
                body: reqBody
              }, function (err3, res3) {
                if (err3) { done(err3); return; }
                var j = chB_jsonOf(res3) || {};
                var data = chB_isObj(j.data) ? j.data : {};
                if (Number(j.code) !== 0 || Number(data.ret) !== 0) {
                  done(chB_err("qq_code_login", "QQ code 换取凭证失败",
                    res3.status || 0, data.ret !== undefined ? data.ret : j.code));
                  return;
                }
                var raw = chB_myappCredFrom(data, "qq");
                if (!raw.openid || !raw.atk) {
                  done(chB_err("qq_code_login", "QQ 登录响应缺少 openid/atk", 0, "incomplete_cred"));
                  return;
                }
                var issuedAt = Math.floor(chB_now(ctx) / 1000);
                var expire = raw.atkExpire || 5184000;
                finishWithCred({
                  entry: "qq",
                  openid: raw.openid,
                  atk: raw.atk,
                  rtk: raw.rtk,
                  pf: auth.pf || raw.pf,
                  pfkey: auth.pfkey || raw.pfkey,
                  atkExpire: expire,
                  issuedAt: issuedAt,
                  atkExpiresAt: (issuedAt + expire) * 1000
                });
              });
            return;
          }
          var sign = chB_myappSig(ctx);
          chB_myappYsdkGet(ctx, "qq_verify_login", "/auth/qq_verify_login", {
            channel: "00000000",
            offerid: chB_MYAPP.offerId,
            atk: auth.accessToken,
            ptk: auth.payToken || "",
            openid: auth.openid,
            loginType: "0",
            loginplatform: "0",
            platform: "desktop_m_qq",
            isCheckATK: "1",
            isCheckPTK: "1",
            version: chB_MYAPP.sdkVersion,
            sig: sign.sig,
            timestamp: sign.ts,
            appid: chB_MYAPP.offerId,
            client_hope_switch: "1",
            anti_hope_switch: "1",
            visitor_switch: "-1",
            regChannel: ""
          }, function (err4, data4) {
            if (err4) { done(err4); return; }
            var raw4 = chB_myappCredFrom(data4, "qq");
            var issuedAt4 = Math.floor(chB_now(ctx) / 1000);
            var expire4 = raw4.atkExpire || auth.expiresIn || 5184000;
            finishWithCred({
              entry: "qq",
              openid: raw4.openid || auth.openid,
              atk: raw4.atk || auth.accessToken,
              rtk: raw4.rtk,
              pf: raw4.pf || auth.pf || "",
              pfkey: raw4.pfkey || auth.pfkey || "",
              atkExpire: expire4,
              issuedAt: issuedAt4,
              atkExpiresAt: (issuedAt4 + expire4) * 1000
            });
          });
        });
      });
    },

    prepare: function (ctx, account, done) {
      done = chB_once(done);
      var cred = account && chB_isObj(account.cred) ? account.cred : null;
      if (!cred || !cred.openid || !cred.atk) {
        done(chB_err("myapp_prepare", "应用宝凭证缺失，请重新扫码登录", 0, "no_cred"));
        return;
      }
      var isWx = cred.entry !== "qq";
      if (!isWx) {
        if (!cred.forceRefresh) {
          done(null, chB_myappPrepareResult(ctx, account, cred));
          return;
        }
        var infoUrl = "https://graph.qq.com/user/get_user_info?" + chB_qs({
          access_token: cred.atk, oauth_consumer_key: chB_MYAPP.offerId,
          openid: cred.openid });
        chB_http(ctx, "myapp", "qq_verify", "GET", infoUrl, {
          allowStatus: true, autoRedirect: false, autoCookie: false
        }, function (err, res) {
          cred.forceRefresh = false;
          if (err) {
            done(chB_err("qq_verify", "网络请求失败", 0, "network"), null);
            return;
          }
          var j = chB_jsonOf(res) || {};
          var out = chB_myappPrepareResult(ctx, account, cred);
          out.liveVerified = Number(j.ret) === 0;
          chB_diag(ctx, "myapp", "qq_verify", out.liveVerified,
            "ret=" + chB_str(j.ret));
          done(null, out);
        });
        return;
      }
      var nowSec = Math.floor(chB_now(ctx) / 1000);
      var issuedAt = Number(cred.issuedAt || 0);
      var atkExpire = Number(cred.atkExpire || 7200);
      var valid = issuedAt && issuedAt + atkExpire > nowSec + 120;
      if (valid && !cred.forceRefresh) {
        done(null, chB_myappPrepareResult(ctx, account, cred));
        return;
      }
      if (!cred.rtk) {
        if (cred.forceRefresh) {
          var authUrl = "https://api.weixin.qq.com/sns/auth?" + chB_qs({
            access_token: cred.atk,
            openid: cred.openid
          });
          chB_http(ctx, "myapp", "wx_auth", "GET", authUrl, {
            allowStatus: true, autoRedirect: false, autoCookie: false
          }, function (err, res) {
            var j = (!err && chB_jsonOf(res)) || {};
            chB_diag(ctx, "myapp", "wx_auth", Number(j.errcode) === 0,
              "errcode=" + chB_str(j.errcode));
            cred.forceRefresh = false;
            var wxOut = chB_myappPrepareResult(ctx, account, cred);
            wxOut.liveVerified = !err && Number(j.errcode) === 0;
            done(null, wxOut);
          });
          return;
        }
        done(null, chB_myappPrepareResult(ctx, account, cred));
        return;
      }
      var url = "https://api.weixin.qq.com/sns/oauth2/refresh_token?" + chB_qs({
        appid: chB_MYAPP.wxAppId,
        grant_type: "refresh_token",
        refresh_token: cred.rtk
      });
      chB_http(ctx, "myapp", "wx_refresh", "GET", url, {
        allowStatus: true, autoRedirect: false, autoCookie: false
      }, function (err, res) {
        if (!err) {
          var j = chB_jsonOf(res) || {};
          if (!j.errcode && j.access_token && j.refresh_token) {
            cred.atk = chB_str(j.access_token);
            cred.rtk = chB_str(j.refresh_token);
            if (j.openid) cred.openid = chB_str(j.openid);
            cred.atkExpire = Number(j.expires_in || 7200);
            cred.issuedAt = Math.floor(chB_now(ctx) / 1000);
            cred.atkExpiresAt = (cred.issuedAt + cred.atkExpire) * 1000;
            account.cred = cred;
            chB_diag(ctx, "myapp", "wx_refresh", true, "atk_refreshed");
          } else {
            chB_diag(ctx, "myapp", "wx_refresh", false,
              "errcode=" + chB_str(j.errcode) + "，沿用缓存 atk");
          }
        }
        cred.forceRefresh = false;
        var wxOut2 = chB_myappPrepareResult(ctx, account, cred);
        wxOut2.liveVerified = !err && !!(chB_jsonOf(res) || {}).access_token &&
          !(chB_jsonOf(res) || {}).errcode;
        done(null, wxOut2);
      });
    }
  },

  // ============================ 九游 UC uc_platform（短信验证码） ============================
  uc_platform: {
    id: "uc_platform",
    name: "九游UC",
    sdkVersion: chB_UC.sdkVersion,
    loginKind: "sms",
    tested: false,

    start: function (ctx, params, done) {
      done = chB_once(done);
      params = chB_isObj(params) ? params : {};
      var step = params.step || (params.smsCode ? "login" : "send");
      var phone = chB_str(params.phone ||
        (chB_isObj(params.session) ? params.session.phone : "")).trim();
      if (!phone) {
        done(chB_err("uc_start", "请输入手机号", 0, "bad_phone"));
        return;
      }
      if (step === "send") this._sendSms(ctx, phone, done, params.countryCode);
      else this._loginBySms(ctx, phone, params, done);
    },

    _sendSms: function (ctx, phone, done, countryCode) {
      var device = chB_ucDevice(ctx);
      var hadSi = !!device.si;
      var attempt = function (retried) {
        chB_ucCall(ctx, "unifiedAccount.sendSmsCode", {
          mobile: phone,
          countryCode: chB_str(countryCode || "86")
        }, function (err, biz) {
          if (!err && Number(biz.state.code) === 1) {
            chB_diag(ctx, "uc_platform", "uc_send_sms", true, "sms_sent");
            done(null, {
              kind: "sms",
              session: { phone: phone, sentAt: chB_now(ctx) },
              message: "短信验证码已发送，请输入后点登录"
            });
            return;
          }
          if (!retried && !err && (hadSi || device.si)) { // 网络/解密失败不重发，避免双发验证码
            device.rsaVer = chB_UC.initialRsaVer;
            device.rsaPubKeyB64 = chB_UC.initialRsaPubKeyB64;
            device.si = "";
            chB_ucEnsureInit(ctx, true, function (initErr) {
              if (initErr) { done(initErr); return; }
              attempt(true);
            });
            return;
          }
          if (err) { done(err); return; }
          done(chB_err("uc_send_sms", chB_str(biz.state.msg) || "九游短信发送失败",
            biz.httpStatus || 0, biz.state.code));
        });
      };
      attempt(false);
    },

    _loginBySms: function (ctx, phone, params, done) {
      var session = chB_isObj(params.session) ? params.session : {};
      var smsCode = chB_str(params.smsCode || session.smsCode).trim();
      if (!smsCode) {
        done(chB_err("uc_login", "请输入短信验证码", 0, "no_sms_code"));
        return;
      }
      var countryCode = chB_str(params.countryCode || "86");
      var finishLogin = function (biz, st214, mob214, preSubs) {
        var data = chB_isObj(biz.data) ? biz.data : {};
        var aid = chB_str(data.accountId || data.ucid).trim();
        if (!chB_str(data.sid) || !aid) {
          done(chB_err("uc_login", "九游登录响应缺少 sid/accountId", 0, "incomplete_cred"));
          return;
        }
        var savedSt = chB_str(data.serviceTicket || st214).trim();
        var mob = chB_str(data.mobile || mob214 || phone).trim();
        var passportKey = mob || chB_str(data.localId) || aid;
        var buildCred = function (subs) {
          if (preSubs && preSubs.length > subs.length) subs = preSubs;
          if (!subs.length && chB_isObj(data.accountInfo) &&
              data.accountInfo.accountId) {
            subs = chB_ucNormalizeAids([data.accountInfo]);
          }
          if (!subs.length) {
            subs = [{ subOpenId: aid, nickName: aid }];
          }
          var cur = subs.filter(function (x) { return x.subOpenId === aid; })[0];
          var subLabel = cur ? cur.nickName
            : (chB_isObj(data.accountInfo)
              ? chB_ucAidLabel(data.accountInfo, 0) : "");
          var baseNick = mob || chB_str(data.nickName || data.userName || aid);
          var cred = chB_ucCredFrom(ctx, data, null);
          cred.accountId = aid;
          cred.passportKey = passportKey;
          cred.mobile = mob;
          cred.phone = mob || phone;
          cred.serviceTicket = savedSt;
          cred.subAccounts = subs;
          cred.nick = subLabel && subLabel !== baseNick
            ? (baseNick + "-" + subLabel) : baseNick;
          chB_diag(ctx, "uc_platform", "uc_login", true,
            "cred_saved subs=" + subs.length);
          done(null, {
            kind: "sms",
            status: "done",
            account: { uid: passportKey, nick: cred.nick || "九游账号", cred: cred },
            message: subs.length > 1
              ? ("九游登录成功，共 " + subs.length + " 个小号，可在面板切换")
              : "九游登录成功"
          });
        };
        if (savedSt) chB_ucFetchAllSubs(ctx, savedSt, null, 0, buildCred);
        else buildCred([]);
      };
      var attempt = function (extra, st214, mob214, preSubs) {
        var bizParams = {
          mobile: phone,
          countryCode: countryCode,
          smsCode: smsCode,
          loginType: 1
        };
        if (extra) {
          bizParams.serviceTicket = extra.serviceTicket;
          bizParams.accountId = extra.accountId;
        }
        chB_ucCall(ctx, "unifiedAccount.loginBySmsCode", bizParams,
          function (err, biz) {
            if (err) { done(err); return; }
            var code = Number(biz.state.code);
            if (code === 214 && !extra) {
              // 服务端要求选号：拉全量小号后自动选（上次小号优先）
              var d214 = chB_isObj(biz.data) ? biz.data : {};
              var ticket = chB_str(d214.serviceTicket);
              var mob = chB_str(d214.mobile || phone);
              var rawList = Array.isArray(d214.accountList)
                ? d214.accountList : [];
              chB_ucFetchAllSubs(ctx, ticket, rawList, d214.totalCount,
                function (subs) {
                  if (!subs.length) {
                    done(chB_err("uc_login", "未获取到可用的九游小号列表",
                      biz.httpStatus || 0, 214));
                    return;
                  }
                  var prev = null;
                  ((ctx.state && ctx.state.accounts &&
                    ctx.state.accounts.uc_platform) || []).forEach(function (a) {
                    var c = (a && a.cred) || {};
                    if (String(c.passportKey || c.phone || c.mobile || "") === mob ||
                        String(c.passportKey || c.phone || c.mobile || "") === phone ||
                        subs.some(function (x) {
                          return x.subOpenId === chB_str(c.accountId);
                        })) prev = c;
                  });
                  var target = (prev && subs.filter(function (x) {
                    return x.subOpenId === chB_str(prev.accountId);
                  })[0]) || subs[0];
                  attempt({ serviceTicket: ticket, accountId: target.subOpenId },
                    ticket, mob, subs);
                });
              return;
            }
            if (code !== 1) {
              done(chB_err("uc_login", chB_str(biz.state.msg) || "九游登录失败",
                biz.httpStatus || 0, biz.state.code));
              return;
            }
            finishLogin(biz, st214 || "", mob214 || phone, preSubs || []);
          });
      };
      // 兼容旧面板选号参数：带 serviceTicket+accountId 直接完成登录
      var legacyTicket = chB_str(params.serviceTicket || session.serviceTicket);
      var legacyAid = chB_str(params.accountId);
      if (legacyTicket && legacyAid) {
        var pending = Array.isArray(session.pendingAccounts)
          ? session.pendingAccounts.map(function (a) {
              return { subOpenId: chB_str(a.accountId || a.subOpenId),
                nickName: chB_str(a.nick || a.nickName) };
            }).filter(function (a) { return !!a.subOpenId; })
          : [];
        attempt({ serviceTicket: legacyTicket, accountId: legacyAid },
          legacyTicket, phone, pending);
      } else {
        attempt(null, "", phone, []);
      }
    },

    poll: function (ctx, session, done) {
      done = chB_once(done);
      if (chB_isObj(session) && chB_isObj(session.account)) {
        done(null, { status: "done", account: session.account, message: "九游登录成功" });
        return;
      }
      done(null, { status: "waiting", message: "请在面板输入手机号与短信验证码登录", session: session });
    },

    selectSubAccount: function (ctx, account, subOpenId, done) {
      done = chB_once(done);
      var cred = account && chB_isObj(account.cred) ? account.cred : null;
      var target = chB_str(subOpenId).trim();
      if (!cred || !target) {
        done(chB_err("uc_sub", "参数无效", 0, "bad_params"));
        return;
      }
      if (!cred.serviceTicket) {
        done(chB_err("uc_sub",
          "当前账号缺少 serviceTicket，请重新短信登录一次以启用切小号",
          0, "no_service_ticket"));
        return;
      }
      chB_ucLoginByTicket(ctx, cred.serviceTicket, target,
        cred.refreshToken || "", function (err, biz) {
          if (err) { done(err); return; }
          var data = chB_isObj(biz.data) ? biz.data : {};
          if (Number(biz.state.code) !== 1 || !data.sid) {
            done(chB_err("uc_sub",
              chB_str(biz.state.msg) || ("切小号失败 code=" + biz.state.code),
              biz.httpStatus || 0, biz.state.code));
            return;
          }
          var aid = chB_str(data.accountId || data.ucid || target).trim();
          var found = (cred.subAccounts || []).filter(function (x) {
            return x.subOpenId === aid || x.subOpenId === target;
          })[0];
          var baseNick = chB_str(cred.mobile || cred.phone || data.mobile ||
            cred.passportKey).trim();
          var subLabel = found ? found.nickName
            : (chB_isObj(data.accountInfo)
              ? chB_ucAidLabel(data.accountInfo, 0) : aid);
          var renewed = chB_ucCredFrom(ctx, data, cred);
          cred.sid = renewed.sid;
          cred.accountId = aid;
          cred.refreshToken = renewed.refreshToken;
          cred.serviceTicket = renewed.serviceTicket;
          cred.sidExpiresAt = renewed.sidExpiresAt;
          if (!cred.passportKey) {
            cred.passportKey = baseNick || chB_str(account.uid) || aid;
          }
          if (!cred.mobile && baseNick) cred.mobile = baseNick;
          if (!cred.phone && cred.mobile) cred.phone = cred.mobile;
          cred.nick = baseNick && baseNick !== subLabel
            ? (baseNick + "-" + subLabel) : subLabel;
          account.nick = cred.nick;
          account.uid = cred.passportKey;
          chB_diag(ctx, "uc_platform", "uc_sub", true, "sub_switched");
          done(null, { ok: true, subOpenId: aid, nick: cred.nick });
        });
    },

    prepare: function (ctx, account, done) {
      done = chB_once(done);
      var cred = account && chB_isObj(account.cred) ? account.cred : null;
      if (!cred || (!cred.sid && !cred.refreshToken && !cred.serviceTicket)) {
        done(chB_err("uc_prepare", "九游凭证缺失，请重新短信登录", 0, "no_cred"));
        return;
      }
      var self = this;
      var force = !!cred.forceRefresh;
      var needRefresh = force || !cred.sid || !cred.accountId ||
        !cred.sidExpiresAt || chB_now(ctx) >= cred.sidExpiresAt - 300 * 1000;
      if (!needRefresh) {
        done(null, self._prepareResult(ctx, cred, false));
        return;
      }
      var lastErr = null;
      var finishRefreshed = function () {
        cred.forceRefresh = false;
        account.cred = cred;
        if (force && cred.serviceTicket) {
          // 刷新验证时同步小号列表，失败不影响续期结果
          chB_ucFetchAllSubs(ctx, cred.serviceTicket, null, 0, function (subs) {
            if (subs.length) {
              if (!subs.some(function (x) {
                  return x.subOpenId === chB_str(cred.accountId);
                }) && cred.accountId) {
                var old = (cred.subAccounts || []).filter(function (x) {
                  return x.subOpenId === chB_str(cred.accountId);
                })[0];
                subs.push(old || { subOpenId: chB_str(cred.accountId),
                  nickName: chB_str(cred.accountId) });
              }
              cred.subAccounts = subs;
            }
            chB_diag(ctx, "uc_platform", "uc_refresh", true, "sid_refreshed");
            done(null, self._prepareResult(ctx, cred, true));
          });
          return;
        }
        chB_diag(ctx, "uc_platform", "uc_refresh", true, "sid_refreshed");
        done(null, self._prepareResult(ctx, cred, true));
      };
      var applyRenewed = function (data) {
        var renewed = chB_ucCredFrom(ctx, data, cred);
        cred.sid = renewed.sid;
        cred.refreshToken = renewed.refreshToken;
        cred.accountId = renewed.accountId;
        cred.serviceTicket = renewed.serviceTicket;
        cred.sidExpiresAt = renewed.sidExpiresAt;
        if (!cred.passportKey && renewed.passportKey) {
          cred.passportKey = renewed.passportKey;
        }
        if (!cred.mobile && renewed.mobile) cred.mobile = renewed.mobile;
        if (!cred.phone && cred.mobile) cred.phone = cred.mobile;
      };
      var failAll = function () {
        cred.forceRefresh = false;
        if (cred.sid && cred.accountId) {
          chB_diag(ctx, "uc_platform", "uc_refresh", false, "续期失败，沿用缓存 sid");
          done(null, self._prepareResult(ctx, cred, false));
          return;
        }
        if (lastErr) { done(lastErr); return; }
        done(chB_err("uc_refresh", "九游续期失败，请重新短信登录", 0, "refresh_fail"));
      };
      // 两级续期：refreshLogin → loginByServiceTicket
      var byTicket = function () {
        if (!cred.serviceTicket || !cred.accountId) { failAll(); return; }
        chB_ucLoginByTicket(ctx, cred.serviceTicket, cred.accountId,
          cred.refreshToken || "", function (err, biz) {
            if (!err && Number(biz.state.code) === 1 && biz.data.sid) {
              applyRenewed(biz.data);
              finishRefreshed();
              return;
            }
            if (err) lastErr = err;
            else lastErr = chB_err("uc_refresh",
              chB_str(biz.state.msg) || "九游 serviceTicket 续期失败",
              biz.httpStatus || 0, biz.state.code);
            failAll();
          });
      };
      if (cred.sid && cred.refreshToken) {
        chB_ucCall(ctx, "ucid.user.refreshLogin", {
          sid: cred.sid,
          refreshToken: cred.refreshToken
        }, function (err, biz) {
          if (!err && Number(biz.state.code) === 1 && biz.data.sid) {
            applyRenewed(biz.data);
            finishRefreshed();
            return;
          }
          if (err) lastErr = err;
          else lastErr = chB_err("uc_refresh",
            chB_str(biz.state.msg) || "九游续期失败",
            biz.httpStatus || 0, biz.state.code);
          byTicket();
        });
      } else {
        byTicket();
      }
    },

    _prepareResult: function (ctx, cred, refreshed) {
      var realname = JSON.stringify({ realname_type: 0, age: 22 });
      chB_diag(ctx, "uc_platform", "prepare", true, "refreshed=" + !!refreshed);
      return {
        uid: cred.accountId,
        session: cred.sid,
        loginChannel: "uc_platform",
        appChannel: "uc_platform",
        sdkVersion: chB_UC.sdkVersion,
        extraReq: {
          is_unisdk_guest: 0,
          get_access_token: "1",
          realname: realname
        },
        extraSeed: { realname: realname },
        escapeSlash: true,
        diag: { refreshed: !!refreshed, sidExpiresAt: cred.sidExpiresAt || 0 }
      };
    }
  },

  // ============================ 233乐园 m233（滑块验证码 + 短信 + 双 Token） ============================
  m233: {
    id: "m233",
    name: "233乐园",
    sdkVersion: chB_M233.sdkVersion,
    loginKind: "sms",
    tested: false,

    start: function (ctx, params, done) {
      done = chB_once(done);
      params = chB_isObj(params) ? params : {};
      chB_m233Device(ctx);
      var step = params.step || (params.smsCode ? "login" : (params.phone ? "send" : "captcha"));
      if (step === "captcha") this._createCaptcha(ctx, params, done);
      else if (step === "send") this._sendSms(ctx, params, done);
      else this._loginBySms(ctx, params, done);
    },

    _createCaptcha: function (ctx, params, done) {
      var phone = chB_str(params.phone).trim();
      chB_m233AppCall(ctx, "m233_captcha_create", "/verification/captcha/create", {
        bizCode: chB_M233.captchaBizCode,
        type: "blockPuzzle"
      }, true, null, function (err, biz) {
        if (err) { done(err); return; }
        var data = chB_isObj(biz.data) ? biz.data : {};
        var token = chB_str(data.token);
        var background = chB_str(data.image);
        var slider = data.param && chB_str(data.param.blockImage);
        if (Number(biz.code) !== 200 || !token || !background) {
          done(chB_m233BizError("m233_captcha_create", biz, "233 滑块出图失败"));
          return;
        }
        var bgSize = chB_pngSize(background, 310, 155);
        var sliderSize = chB_pngSize(slider, 47, 155);
        chB_diag(ctx, "m233", "m233_captcha_create", true, "captcha_ready");
        done(null, {
          kind: "sms",
          status: "captcha_required",
          captcha: {
            id: token,
            token: token,
            type: "blockPuzzle",
            background: background,
            slider: slider,
            width: bgSize.width,
            height: bgSize.height,
            sliderWidth: sliderSize.width,
            sliderHeight: sliderSize.height
          },
          session: { phone: phone, captchaToken: token, createdAt: chB_now(ctx) },
          message: "请拖动滑块对齐缺口，再点确认发送"
        });
      });
    },

    _sendSms: function (ctx, params, done) {
      var self = this;
      var session = chB_isObj(params.session) ? params.session : {};
      var phone = chB_str(params.phone || session.phone).trim();
      if (!/^1\d{10}$/.test(phone)) {
        done(chB_err("m233_send", "请输入正确的 11 位手机号", 0, "bad_phone"));
        return;
      }
      var sendWithToken = function (verificationToken) {
        var body = { phoneNumber: phone };
        if (verificationToken) body.verificationToken = verificationToken;
        chB_m233AppCall(ctx, "m233_send_sms", "/auth/v1/sms/phone/login/with/length",
          body, false, null, function (err, biz) {
            if (err) { done(err); return; }
            if (Number(biz.code) === 151000) {
              self._createCaptcha(ctx, { phone: phone }, done);
              return;
            }
            var data = chB_isObj(biz.data) ? biz.data : null;
            if (!data || Number(biz.code) !== 200 || data.success === false) {
              done(chB_m233BizError("m233_send_sms", biz, "233 短信发送失败"));
              return;
            }
            var length = Number(data.length || 6);
            chB_diag(ctx, "m233", "m233_send_sms", true, "sms_sent");
            done(null, {
              kind: "sms",
              session: { phone: phone, sentAt: chB_now(ctx), smsLength: length },
              message: "短信验证码已发送（" + length + " 位），请输入后点登录"
            });
          });
      };
      if (params.verificationToken) {
        sendWithToken(chB_str(params.verificationToken));
        return;
      }
      var captchaToken = chB_str(params.captchaToken || params.captchaId || session.captchaToken);
      var hasRatio = params.captchaRatio !== undefined && params.captchaRatio !== null;
      var hasX = params.captchaX !== undefined && params.captchaX !== null;
      if (!captchaToken || (!hasRatio && !hasX)) {
        sendWithToken("");
        return;
      }
      var x;
      if (hasRatio) {
        var bgW = Number(params.captchaWidth || 310);
        var sliderW = Number(params.captchaSliderWidth || 47);
        x = Math.round((bgW - sliderW) * Number(params.captchaRatio) * 10) / 10;
      } else {
        x = Math.round(Number(params.captchaX) * 10) / 10;
      }
      if (!isFinite(x) || x < 5) {
        done(chB_err("m233_captcha_verify", "请先拖动滑块对齐缺口，再点确认发送", 0, "captcha_x"));
        return;
      }
      chB_m233AppCall(ctx, "m233_captcha_verify", "/verification/captcha/verify", {
        token: captchaToken,
        points: "{\"x\":" + (isFinite(x) && x > 0 ? x.toFixed(1) : "0.0") + ",\"y\":5.0}"
      }, true, null, function (err, biz) {
        if (err) { done(err); return; }
        var verificationToken = biz.data && chB_str(biz.data.verificationToken);
        if (Number(biz.code) !== 200 || !verificationToken) {
          done(chB_m233BizError("m233_captcha_verify", biz, "滑块校验未通过，请重新拖动"));
          return;
        }
        sendWithToken(verificationToken);
      });
    },

    _loginBySms: function (ctx, params, done) {
      var session = chB_isObj(params.session) ? params.session : {};
      var phone = chB_str(params.phone || session.phone).trim();
      var smsCode = chB_str(params.smsCode).trim();
      if (!/^1\d{10}$/.test(phone) || !smsCode) {
        done(chB_err("m233_login", "请输入手机号与短信验证码", 0, "no_phone_or_code"));
        return;
      }
      chB_m233AppCall(ctx, "m233_login", "/auth/v1/phone/login", {
        phone: phone,
        phoneCode: smsCode,
        enableDoubleToken: true
      }, false, null, function (err, biz) {
        if (err) { done(err); return; }
        var data = chB_isObj(biz.data) ? biz.data : {};
        var tokens = chB_m233TokensFrom(ctx, data, null);
        if (Number(biz.code) !== 200 || !tokens.accessToken) {
          done(chB_m233BizError("m233_login", biz, "233 登录失败"));
          return;
        }
        var info = chB_isObj(data.myInfo) ? data.myInfo : {};
        var cred = {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: tokens.accessTokenExpiresAt,
          uuid: "",
          sessionId: "",
          combineToken: "",
          nick: chB_str(info.nickname),
          phone: phone
        };
        chB_m233ExchangeGame(ctx, cred, function (exErr) {
          if (exErr) { done(exErr); return; }
          chB_diag(ctx, "m233", "m233_login", true, "game_session_ready");
          done(null, {
            kind: "sms",
            status: "done",
            account: {
              uid: cred.uuid,
              nick: cred.nick || "233账号",
              cred: cred
            },
            message: "233 登录成功"
          });
        });
      });
    },

    poll: function (ctx, session, done) {
      done = chB_once(done);
      if (chB_isObj(session) && chB_isObj(session.account)) {
        done(null, { status: "done", account: session.account, message: "233 登录成功" });
        return;
      }
      done(null, {
        status: "waiting",
        message: "请在面板完成滑块验证后用短信验证码登录",
        session: session
      });
    },

    prepare: function (ctx, account, done) {
      done = chB_once(done);
      var cred = account && chB_isObj(account.cred) ? account.cred : null;
      if (!cred || (!cred.accessToken && !cred.refreshToken && !cred.sessionId && !cred.combineToken)) {
        done(chB_err("m233_prepare", "233 凭证缺失，请重新登录", 0, "no_cred"));
        return;
      }
      var self = this;
      var finishOk = function (refreshed) {
        cred.forceRefresh = false;
        account.cred = cred;
        done(null, self._prepareResult(ctx, cred, refreshed));
      };
      var cached = function () {
        if (cred.uuid && cred.sessionId) {
          chB_diag(ctx, "m233", "prepare", false, "续期失败，沿用缓存会话");
          finishOk(false);
          return true;
        }
        return false;
      };
      var appPath = function () {
        var renewed = false;
        var aggregate = function () {
          chB_m233ExchangeGame(ctx, cred, function (err) {
            if (!err) { finishOk(true); return; }
            if (!renewed && cred.refreshToken) {
              renewed = true;
              chB_m233RenewTokens(ctx, cred, function (rerr) {
                if (rerr) {
                  if (!cached()) done(rerr);
                  return;
                }
                aggregate();
              });
              return;
            }
            if (!cached()) done(err);
          });
        };
        var needRenew = cred.refreshToken &&
          (!cred.accessToken ||
            (cred.accessTokenExpiresAt &&
              cred.accessTokenExpiresAt - chB_now(ctx) <= 300 * 1000));
        if (needRenew) {
          renewed = true;
          chB_m233RenewTokens(ctx, cred, function (err) {
            if (err) {
              if (cred.accessToken) aggregate();
              else if (!cached()) done(err);
              return;
            }
            aggregate();
          });
        } else if (cred.accessToken) {
          aggregate();
        } else if (!cached()) {
          done(chB_err("m233_prepare", "233 accessToken 已过期且无 refreshToken，请重新登录",
            0, "no_refresh_token"));
        }
      };
      if (cred.uuid && (cred.combineToken || cred.sessionId)) {
        chB_m233CombineCheck(ctx, cred, function (err) {
          if (!err) { finishOk(true); return; }
          appPath();
        });
      } else {
        appPath();
      }
    },

    _prepareResult: function (ctx, cred, refreshed) {
      var age = Number(cred.age || 22);
      var realname = JSON.stringify({ realname_type: 0, age: age });
      chB_diag(ctx, "m233", "prepare", true, "refreshed=" + !!refreshed);
      return {
        uid: cred.uuid,
        session: cred.sessionId,
        loginChannel: chB_M233.loginChannel,
        appChannel: chB_M233.appChannel,
        sdkVersion: chB_M233.sdkVersion,
        extraReq: {
          is_unisdk_guest: 0,
          get_access_token: "1",
          realname: realname
        },
        extraSeed: { realname: realname },
        escapeSlash: true,
        diag: { refreshed: !!refreshed }
      };
    }
  }
};

// 供九游与独立测试使用的加密工具（实现见文件前部 chB_aes*/chB_rsa*）。
var CRYPTO_B = {
  aesEncryptCbc: chB_aesEncryptCbc,
  aesDecryptCbc: chB_aesDecryptCbc,
  aesEncryptEcb: chB_aesEncryptEcb,
  aesDecryptEcb: chB_aesDecryptEcb,
  rsaPkcs1Encrypt: chB_rsaPkcs1Encrypt
};

if (typeof module !== "undefined") module.exports = { CHANNELS_B, CRYPTO_B };

// ---------------------------------------------------------------------------
// 加密工具独立测试说明（Node 环境，不依赖核心层 ctx）
// ---------------------------------------------------------------------------
// const { CRYPTO_B } = require("./channels-b.js");
// const crypto = require("crypto");
//
// // 1) AES-128-CBC 已知向量（NIST SP 800-38A F.2.1，首块；本实现带 PKCS#7 填充故密文多一块）
// const key = Buffer.from("2b7e151628aed2a6abf7158809cf4f3c", "hex");
// const iv  = Buffer.from("000102030405060708090a0b0c0d0e0f", "hex");
// const pt  = Buffer.from("6bc1bee22e409f96e93d7e117393172a", "hex");
// const ct  = CRYPTO_B.aesEncryptCbc(key, iv, pt);
// console.assert(Buffer.from(ct.slice(0, 16)).toString("hex") === "7649abac8119b246cee98e9b12e9197d");
// console.assert(Buffer.from(CRYPTO_B.aesDecryptCbc(key, iv, ct)).equals(pt));
// // 字符串入参（UTF-8）往返：
// const ct2 = CRYPTO_B.aesEncryptCbc(key, iv, "九游短信登录测试");
// console.assert(Buffer.from(CRYPTO_B.aesDecryptCbc(key, iv, ct2)).toString("utf8") === "九游短信登录测试");
//
// // 2) RSA PKCS#1 v1.5：用 Node 生成测试密钥对，导出 JWK 的 n/e（Base64URL）转十六进制后加密，
// //    再用 Node 私钥解密验证填充与明文一致。
// const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
// const jwk = publicKey.export({ format: "jwk" });
// const nHex = Buffer.from(jwk.n, "base64url").toString("hex");
// const eHex = Buffer.from(jwk.e, "base64url").toString("hex");
// const msg = Buffer.from("0123456789abcdef", "hex"); // 模拟九游 16 字节 AES 密钥
// const enc = CRYPTO_B.rsaPkcs1Encrypt(msg, nHex, eHex);
// const dec = crypto.privateDecrypt(
//   { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(enc));
// console.assert(dec.equals(msg));

/* ================= 渠道注册表合并与回调捕获胶水 ================= */

var CHANNELS = {};
(function registerChannels() {
  const groups = [CHANNELS_A, CHANNELS_B];
  groups.forEach(function (group) {
    for (const id in group) CHANNELS[id] = group[id];
  });

  /* 4399 / vivo 网页回调：response 规则捕获后先存入 state.pendingCapture，
     面板 poll 时注入 session.captured 交给适配器完成登录（见 channels-a 约定）。 */
  const captureDefs = {
    "4399com": function (req, resp) {
      const info = parseUrl(req.url);
      const q = parseQuery(info ? info.query : "");
      const j = safeJson(resp && resp.body ? resp.body : "", null);
      if (!j || (String(j.code) !== "100" && String(j.code) !== "200") ||
          !j.result || !j.result.uid || !j.result.state) return null;
      return { uid: String(j.result.uid), state: String(j.result.state),
        access_token: j.result.access_token || "",
        refresh_token: q.refresh_token || "",
        nick: j.result.nick || j.result.username || "" };
    },
    nearme_vivo: function (req, resp) {
      const info = parseUrl(req.url);
      if (!info || info.host !== "joint.vivo.com.cn" ||
          info.path !== "/game-subaccount-login") return null;
      const q = parseQuery(info.query || "");
      if (!q.openid) return null;
      const reqCookie = headerGet(req.headers || {}, "cookie") || "";
      const cookie = _caMergeSetCookie(reqCookie, (resp && resp.headers) || {});
      return { cookie: cookie, openid: String(q.openid),
        retry: Number(q._vretry || 0) || 0 };
    }
  };

  Object.keys(captureDefs).forEach(function (channelId) {
    const adapter = CHANNELS[channelId];
    if (!adapter) return;
    adapter.captureCallback = function (ctx, req, resp, done) {
      const captured = captureDefs[channelId](req, resp);
      if (!captured) {
        done({ stage: "callback", message: "回调未捕获到登录结果" }, null);
        return;
      }
      if (!ctx.state.pendingCapture) ctx.state.pendingCapture = {};
      ctx.state.pendingCapture[channelId] = { at: nowMs(), data: captured };
      // 直接尝试完成登录；需要用户选小号等中间态时只存捕获结果等面板 poll
      adapter.poll(ctx, { captured: captured }, function (err, result) {
        if (!err && result && result.status === "done" && result.account) {
          ctx.state.pendingCapture[channelId] = { at: nowMs(), done: true,
            accountUid: String(result.account.uid || "") };
          done(null, result.account);
        } else {
          done({ stage: "callback", message: "已捕获回调，等待面板确认",
            captured: captured,
            detail: err ? (err.message || "") : "" }, null);
        }
      });
    };
    const origPoll = adapter.poll;
    adapter.poll = function (ctx, session, done) {
      session = session || {};
      const pending = ctx.state.pendingCapture &&
        ctx.state.pendingCapture[channelId];
      if (pending && pending.done && nowMs() - pending.at < 600000) {
        delete ctx.state.pendingCapture[channelId];
        const sel = selectedAccount(ctx.state, channelId);
        done(null, { status: "done",
          account: sel ? { uid: sel.uid, nick: sel.nick, cred: sel.cred } : null,
          message: "登录成功" });
        return;
      }
      if (!session.captured && pending && pending.data &&
          nowMs() - pending.at < 600000) {
        session.captured = pending.data;
      }
      origPoll(ctx, session, function (err, result) {
        if (!err && result && result.status === "done" &&
            ctx.state.pendingCapture) {
          delete ctx.state.pendingCapture[channelId];
        }
        done(err, result);
      });
    };
  });
})();
/* 二维码生成（自研：字节模式、纠错等级 L、版本 1-14，容量上限 458 字节） */
var QR_JS_LINES = ["'use strict';", "", "/* 自研 QR 编码器：字节模式、纠错等级 L、版本 1-14（容量上限 458 字节）。", "   华为等渠道的 content URL 较长，低纠错等级换取容量，扫码距离近可接受。 */", "const RS_BLOCKS_L = [", "  null,", "  [[1, 26, 19]],", "  [[1, 44, 34]],", "  [[1, 70, 55]],", "  [[1, 100, 80]],", "  [[1, 134, 108]],", "  [[2, 86, 68]],", "  [[2, 98, 78]],", "  [[2, 121, 97]],", "  [[2, 146, 116]],", "  [[2, 86, 68], [2, 87, 69]],", "  [[4, 101, 81]],", "  [[2, 116, 92], [2, 117, 93]],", "  [[4, 133, 107]],", "  [[3, 145, 115], [1, 146, 116]]", "];", "const QR_MAX_VERSION = 14;", "", "const GF_EXP = new Uint8Array(512);", "const GF_LOG = new Uint8Array(256);", "(function initGaloisField() {", "  let x = 1;", "  for (let i = 0; i < 255; i++) {", "    GF_EXP[i] = x;", "    GF_LOG[x] = i;", "    x <<= 1;", "    if (x & 0x100) x ^= 0x11d;", "  }", "  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];", "})();", "", "function utf8Bytes(text) {", "  text = String(text);", "  if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));", "  const encoded = unescape(encodeURIComponent(text));", "  const bytes = [];", "  for (let i = 0; i < encoded.length; i++) bytes.push(encoded.charCodeAt(i));", "  return bytes;", "}", "", "function qrDataCapacity(version) {", "  return RS_BLOCKS_L[version].reduce((sum, block) => sum + block[0] * block[2], 0);", "}", "", "/* 字节模式长度字段：版本 1-9 为 8 位，10-26 为 16 位。 */", "function qrCountBits(version) {", "  return version >= 10 ? 16 : 8;", "}", "", "function chooseVersion(bytes) {", "  for (let version = 1; version <= QR_MAX_VERSION; version++) {", "    const need = 4 + qrCountBits(version) + bytes.length * 8;", "    if (need <= qrDataCapacity(version) * 8) return version;", "  }", "  throw new Error('QR content is too long for supported versions (1-14, L)');", "}", "", "function makeDataCodewords(bytes, version, dataCapacity) {", "  const bits = [];", "  const pushBits = (value, count) => {", "    for (let i = count - 1; i >= 0; i--) bits.push((value >>> i) & 1);", "  };", "  pushBits(0x4, 4);", "  pushBits(bytes.length, qrCountBits(version));", "  for (const byte of bytes) pushBits(byte, 8);", "  const capacityBits = dataCapacity * 8;", "  if (bits.length > capacityBits) throw new Error('QR content is too long');", "  for (let i = 0; i < Math.min(4, capacityBits - bits.length); i++) bits.push(0);", "  while (bits.length % 8) bits.push(0);", "  const codewords = [];", "  for (let i = 0; i < bits.length; i += 8) {", "    let value = 0;", "    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j];", "    codewords.push(value);", "  }", "  let pad = 0;", "  while (codewords.length < dataCapacity) codewords.push((pad++ & 1) ? 0x11 : 0xec);", "  return codewords;", "}", "", "function multiplyPolynomial(poly, root) {", "  const result = new Uint8Array(poly.length + 1);", "  for (let i = 0; i < poly.length; i++) {", "    result[i] ^= poly[i];", "    result[i + 1] ^= GF_EXP[GF_LOG[poly[i]] + GF_LOG[root]];", "  }", "  return Array.from(result);", "}", "", "function errorCorrection(data, count) {", "  let generator = [1];", "  for (let i = 0; i < count; i++) generator = multiplyPolynomial(generator, GF_EXP[i]);", "  const remainder = data.slice().concat(new Array(count).fill(0));", "  for (let i = 0; i < data.length; i++) {", "    const factor = remainder[i];", "    if (!factor) continue;", "    const log = GF_LOG[factor];", "    for (let j = 0; j < generator.length; j++) remainder[i + j] ^= GF_EXP[log + GF_LOG[generator[j]]];", "  }", "  return remainder.slice(data.length);", "}", "", "function splitBlocks(data, version) {", "  const blocks = [];", "  let offset = 0;", "  for (const [count, total, dataCount] of RS_BLOCKS_L[version]) {", "    for (let i = 0; i < count; i++) {", "      const blockData = data.slice(offset, offset + dataCount);", "      offset += dataCount;", "      blocks.push({ data: blockData, ecc: errorCorrection(blockData, total - dataCount) });", "    }", "  }", "  return blocks;", "}", "", "function interleave(blocks) {", "  const result = [];", "  const maxData = Math.max(...blocks.map(block => block.data.length));", "  for (let i = 0; i < maxData; i++) for (const block of blocks) if (i < block.data.length) result.push(block.data[i]);", "  const maxEcc = Math.max(...blocks.map(block => block.ecc.length));", "  for (let i = 0; i < maxEcc; i++) for (const block of blocks) if (i < block.ecc.length) result.push(block.ecc[i]);", "  return result;", "}", "", "function maskBit(mask, row, col) {", "  switch (mask) {", "    case 0: return (row + col) % 2 === 0;", "    case 1: return row % 2 === 0;", "    case 2: return col % 3 === 0;", "    case 3: return (row + col) % 3 === 0;", "    case 4: return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;", "    case 5: return (row * col) % 2 + (row * col) % 3 === 0;", "    case 6: return ((row * col) % 2 + (row * col) % 3) % 2 === 0;", "    case 7: return ((row * col) % 3 + (row + col) % 2) % 2 === 0;", "    default: return false;", "  }", "}", "", "/* 格式信息：纠错等级 L 的指示位为 01。 */", "function formatBits(mask) {", "  const data = (0b01 << 3) | mask;", "  let value = data << 10;", "  const generator = 0x537;", "  for (let bit = 14; bit >= 10; bit--) {", "    if (((value >>> bit) & 1) !== 0) value ^= generator << (bit - 10);", "  }", "  return ((data << 10) | value) ^ 0x5412;", "}", "", "/* 版本信息（版本 >= 7）：6 位版本号 + 12 位 BCH 校验。 */", "function versionBits(version) {", "  let value = version << 12;", "  const generator = 0x1f25;", "  for (let bit = 17; bit >= 12; bit--) {", "    if (((value >>> bit) & 1) !== 0) value ^= generator << (bit - 12);", "  }", "  return (version << 12) | value;", "}", "", "function alignmentPositions(version) {", "  if (version === 2) return [6, 18];", "  const count = Math.floor(version / 7) + 2;", "  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;", "  const result = [6];", "  for (let value = version * 4 + 10; result.length < count; value -= step) result.splice(1, 0, value);", "  return result;", "}", "", "function buildMatrix(version, codewords, mask) {", "  const size = version * 4 + 17;", "  const matrix = Array.from({ length: size }, () => Array(size).fill(null));", "  const set = (row, col, value) => {", "    if (row >= 0 && row < size && col >= 0 && col < size) matrix[row][col] = !!value;", "  };", "  const finder = (row, col) => {", "    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) {", "      const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;", "      const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 ||", "        (r >= 2 && r <= 4 && c >= 2 && c <= 4));", "      set(row + r, col + c, dark);", "    }", "  };", "  finder(0, 0); finder(size - 7, 0); finder(0, size - 7);", "  // 对齐图案先于时序线绘制：版本 >= 7 时中间图案中心落在时序线上，", "  // 若先画时序线会被误判为已占用而跳过。落在定位图案区内的中心跳过。", "  if (version > 1) {", "    const positions = alignmentPositions(version);", "    for (const row of positions) for (const col of positions) {", "      const inFinderZone = (row <= 8 && col <= 8) ||", "        (row <= 8 && col >= size - 9) || (row >= size - 9 && col <= 8);", "      if (inFinderZone) continue;", "      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {", "        set(row + r, col + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);", "      }", "    }", "  }", "  for (let i = 8; i < size - 8; i++) {", "    if (matrix[6][i] === null) set(6, i, i % 2 === 0);", "    if (matrix[i][6] === null) set(i, 6, i % 2 === 0);", "  }", "  // 预留格式信息区（先填 false，下方写入真实格式位）", "  for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {", "    if (matrix[r][c] === null) matrix[r][c] = false;", "  }", "  for (let r = 0; r < 8; r++) for (let c = size - 8; c < size; c++) {", "    if (matrix[r][c] === null) matrix[r][c] = false;", "  }", "  for (let r = size - 8; r < size; r++) for (let c = 0; c < 8; c++) {", "    if (matrix[r][c] === null) matrix[r][c] = false;", "  }", "  // 版本信息区（版本 >= 7）：左下 6x3 与右上 3x6 两处镜像", "  if (version >= 7) {", "    const info = versionBits(version);", "    for (let i = 0; i < 18; i++) {", "      const bit = ((info >>> i) & 1) !== 0;", "      set(Math.floor(i / 3), (i % 3) + size - 11, bit);", "      set((i % 3) + size - 11, Math.floor(i / 3), bit);", "    }", "  }", "  const format = formatBits(mask);", "  for (let i = 0; i < 15; i++) {", "    const bit = ((format >>> i) & 1) !== 0;", "    // 第一份：绕左上定位图案", "    if (i < 6) set(i, 8, bit);", "    else if (i === 6) set(7, 8, bit);", "    else if (i === 7) set(8, 8, bit);", "    else if (i === 8) set(8, 7, bit);", "    else set(8, 14 - i, bit);", "    // 第二份：右上横排 + 左下竖排", "    if (i < 8) set(8, size - 1 - i, bit);", "    else set(size - 15 + i, 8, bit);", "  }", "  set(size - 8, 8, true); // 固定暗模块", "  const dataBits = [];", "  for (const byte of codewords) {", "    for (let bit = 7; bit >= 0; bit--) dataBits.push(((byte >>> bit) & 1) !== 0);", "  }", "  let bitIndex = 0, upward = true, col = size - 1;", "  while (col > 0) {", "    if (col === 6) col--;", "    for (let step = 0; step < size; step++) {", "      const row = upward ? size - 1 - step : step;", "      for (let delta = 0; delta < 2; delta++) {", "        const currentCol = col - delta;", "        if (matrix[row][currentCol] !== null) continue;", "        const bit = bitIndex < dataBits.length ? dataBits[bitIndex++] : false;", "        set(row, currentCol, bit ^ maskBit(mask, row, currentCol));", "      }", "    }", "    upward = !upward; col -= 2;", "  }", "  return matrix.map(row => row.map(Boolean));", "}", "", "function penalty(matrix) {", "  const size = matrix.length;", "  let score = 0;", "  const addLine = line => {", "    let run = 1;", "    for (let i = 1; i < line.length; i++) {", "      if (line[i] === line[i - 1]) run++;", "      else { if (run >= 5) score += run - 2; run = 1; }", "    }", "    if (run >= 5) score += run - 2;", "  };", "  for (let r = 0; r < size; r++) addLine(matrix[r]);", "  for (let c = 0; c < size; c++) addLine(matrix.map(row => row[c]));", "  for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++) {", "    if (matrix[r][c] === matrix[r + 1][c] && matrix[r][c] === matrix[r][c + 1] &&", "        matrix[r][c] === matrix[r + 1][c + 1]) score += 3;", "  }", "  return score;", "}", "", "function qrMatrix(text) {", "  const bytes = utf8Bytes(text);", "  const version = chooseVersion(bytes);", "  const data = makeDataCodewords(bytes, version, qrDataCapacity(version));", "  const codewords = interleave(splitBlocks(data, version));", "  let best = null;", "  for (let mask = 0; mask < 8; mask++) {", "    const matrix = buildMatrix(version, codewords, mask);", "    const score = penalty(matrix);", "    if (!best || score < best.score) best = { matrix, score };", "  }", "  return best.matrix;", "}", "", "function qrSvg(text, size) {", "  const matrix = qrMatrix(text);", "  const moduleSize = Number(size);", "  if (!Number.isFinite(moduleSize) || moduleSize <= 0) {", "    throw new Error('size must be a positive number');", "  }", "  const quiet = 4;", "  const count = matrix.length + quiet * 2;", "  const cells = [];", "  for (let row = 0; row < matrix.length; row++) {", "    for (let col = 0; col < matrix.length; col++) {", "      if (matrix[row][col]) {", "        cells.push('<rect x=\"' + (col + quiet) + '\" y=\"' + (row + quiet) +", "          '\" width=\"1\" height=\"1\"/>');", "      }", "    }", "  }", "  return '<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"' + moduleSize +", "    '\" height=\"' + moduleSize + '\" viewBox=\"0 0 ' + count + ' ' + count +", "    '\" shape-rendering=\"crispEdges\"><rect width=\"100%\" height=\"100%\" fill=\"#fff\"/>' +", "    '<g fill=\"#000\">' + cells.join('') + '</g></svg>';", "}", "", ""];

/* ================= 控制台面板 HTML =================
   纯黑底、深灰卡、白字灰字、绿色强调、紧凑排版（与 AI余额小组件同风格）。
   用字符串数组拼接生成，避免模板字面量转义吞掉页面 JS 的反斜杠。 */

function renderPanelHtml() {
  const lines = [
'<!DOCTYPE html>',
'<html lang="zh-CN"><head><meta charset="utf-8">',
'<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
'<meta name="apple-mobile-web-app-capable" content="yes">',
'<meta name="mobile-web-app-capable" content="yes">',
'<meta name="apple-mobile-web-app-title" content="Sky Multi-Channel Login">',
'<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">',
'<meta name="theme-color" content="#000000">',
'<link rel="apple-touch-icon" sizes="180x180" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAADu0lEQVR42u3dwWGcQBBFQYLYCByYsnVcOAEd7JXZ6f6/Di8BKI0Qmmmu67puKSgXQUBLQEtAS0ALaAloCWgJaAloAS0BLQEtAS0BLaAloCWgJaBn9Hq9Hsv1BXotXsiBrgAMONDxiOEGOhYx3EBHQwa7EHQD5HLYIIMNNMhgAw0y2EAXQf71++uvA7sAdDriJ2EDDfJRyGCHgob5/8MGGubjkKFeDNqq7BEkBjTMUMeAhhnqGNAwnwW9CDXMqZhLUcOcjLkQNcxAR6GGOR1zGWqYGzA/AXooapiBjkINcwPmItQZmE/f2HbQg1DvBT3lRm/BDPRQzNNuONCjUO/BPPHGb8L8CdADUMP8EwBAj0M9H/RkCNtAF6zSML8LYSPmglUa5ndBAD0S9UzQG1AADXTs2wOgx6C2OgMNtNUZ5qmorc5AA211BnoqaqCBBhpmoKeiBhpooKM2IMEchRpooIFet3FfX6POYAKtGMxAC+jToNPP5gE9FvWssQTw2VoKtIw9eBJ0y4wLuEeiBlpRs6b3j/XSXthAKwr2eNBNgw81EvXMkbiQ9KAGWlGoK0BD3YO6BjTUHajHgm7+1IPGoJ7/jRQ48lFXgYYa6DjQUGejrgQNNdBxoKEGOg401Hmo60FDDXQcaKiBjgMNNdBxoMEGOhI01EBboQW0Z2gBDTPQQMMMtP8UCmh7OWQvh912AhpmoIGG2YkVZwoFtFPfcurbXA6FzuUwOUkmJ8Fsth3QMn3UfGiZD22Cv8on+AMNMtAw10EGWlGQV4H2JVmIfRoZ6HjAdaCByoAaCfod1OD1gH7QHdBAAw001H2g/xU1dB2gHzYHNNBAP4IaunzUH/AGNNBAQw30RMxAAw30o6ihywT9QWezQEMN9BrQVulO1B82Ng801ECvAZ2ySm/+oQvGPBf0ZDDbf4sADfW3EIAeh/kc6G2ok571gzHvAH0STtofr+Gr81nQk1Gnvo0Jx3we9LSDAOlnIcMxzwA94VBtyyyRcMy7Qf8EVetgdqAXoT5ZO+hBjq4b6g7UBZjngd6M2mw6oKFeDHqoneuGOh91CebZoLeiNtMZaKhh7gENNcxxoKE+C3qRk+uGOhN1IeZ9oKGGOQ70Vtjln1sD2moNcx1oqOsfMfJAN8MGORh00269wvfLnaATYBccZAUabJCBBrsJchfoZthl9/i6GwMZaLBBBhpuiIGGG2Kg84G7D0CvRe76Ai0BLaAloCWgJaAFtAS0BLQEtAS0gJaAloCWgJaAFtAS0NKE/gA+5J+AeC1QxAAAAABJRU5ErkJggg==">',
'<link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAADu0lEQVR42u3dwWGcQBBFQYLYCByYsnVcOAEd7JXZ6f6/Di8BKI0Qmmmu67puKSgXQUBLQEtAS0ALaAloCWgJaAloAS0BLQEtAS0BLaAloCWgJaBn9Hq9Hsv1BXotXsiBrgAMONDxiOEGOhYx3EBHQwa7EHQD5HLYIIMNNMhgAw0y2EAXQf71++uvA7sAdDriJ2EDDfJRyGCHgob5/8MGGubjkKFeDNqq7BEkBjTMUMeAhhnqGNAwnwW9CDXMqZhLUcOcjLkQNcxAR6GGOR1zGWqYGzA/AXooapiBjkINcwPmItQZmE/f2HbQg1DvBT3lRm/BDPRQzNNuONCjUO/BPPHGb8L8CdADUMP8EwBAj0M9H/RkCNtAF6zSML8LYSPmglUa5ndBAD0S9UzQG1AADXTs2wOgx6C2OgMNtNUZ5qmorc5AA211BnoqaqCBBhpmoKeiBhpooKM2IMEchRpooIFet3FfX6POYAKtGMxAC+jToNPP5gE9FvWssQTw2VoKtIw9eBJ0y4wLuEeiBlpRs6b3j/XSXthAKwr2eNBNgw81EvXMkbiQ9KAGWlGoK0BD3YO6BjTUHajHgm7+1IPGoJ7/jRQ48lFXgYYa6DjQUGejrgQNNdBxoKEGOg401Hmo60FDDXQcaKiBjgMNNdBxoMEGOhI01EBboQW0Z2gBDTPQQMMMtP8UCmh7OWQvh912AhpmoIGG2YkVZwoFtFPfcurbXA6FzuUwOUkmJ8Fsth3QMn3UfGiZD22Cv8on+AMNMtAw10EGWlGQV4H2JVmIfRoZ6HjAdaCByoAaCfod1OD1gH7QHdBAAw001H2g/xU1dB2gHzYHNNBAP4IaunzUH/AGNNBAQw30RMxAAw30o6ihywT9QWezQEMN9BrQVulO1B82Ng801ECvAZ2ySm/+oQvGPBf0ZDDbf4sADfW3EIAeh/kc6G2ok571gzHvAH0STtofr+Gr81nQk1Gnvo0Jx3we9LSDAOlnIcMxzwA94VBtyyyRcMy7Qf8EVetgdqAXoT5ZO+hBjq4b6g7UBZjngd6M2mw6oKFeDHqoneuGOh91CebZoLeiNtMZaKhh7gENNcxxoKE+C3qRk+uGOhN1IeZ9oKGGOQ70Vtjln1sD2moNcx1oqOsfMfJAN8MGORh00269wvfLnaATYBccZAUabJCBBrsJchfoZthl9/i6GwMZaLBBBhpuiIGGG2Kg84G7D0CvRe76Ai0BLaAloCWgJaAFtAS0BLQEtAS0gJaAloCWgJaAFtAS0NKE/gA+5J+AeC1QxAAAAABJRU5ErkJggg==">',
'<title>Sky Multi-Channel Login</title>',
'<style>',
':root{color-scheme:dark;--bg:#000;--card:#141414;--soft:#1a1a1a;--text:#f5f5f5;',
'--muted:#8a8a8a;--accent:#22c55e;--accent-bg:rgba(34,197,94,.12);--danger:#f87171;',
'--border:#262626}',
'*{box-sizing:border-box;margin:0;padding:0}',
'body{background:var(--bg);color:var(--text);font:14px/1.45 -apple-system,system-ui,sans-serif;',
'padding:calc(14px + env(safe-area-inset-top)) calc(12px + env(safe-area-inset-right))',
'calc(36px + env(safe-area-inset-bottom)) calc(12px + env(safe-area-inset-left));',
'max-width:560px;margin:0 auto}',
'h1{font-size:18px;font-weight:600}',
'.sub{color:var(--muted);font-size:12px;margin:2px 0 12px}',
'.card{background:var(--card);border:1px solid var(--border);border-radius:12px;',
'padding:10px 12px;margin-bottom:8px}',
'.card h2{font-size:12px;color:var(--muted);font-weight:500;margin-bottom:8px}',
'.status{display:flex;align-items:center;gap:8px}',
'.dot{width:8px;height:8px;border-radius:50%;background:var(--accent);flex:none}',
'.status .grow{flex:1;min-width:0}',
'.status .big{font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.meta{color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.topbar{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}',
'a.ghbtn{background:var(--accent-bg);color:var(--accent);text-decoration:none;',
'border-radius:999px;padding:5px 12px;font-size:13px;font-weight:600;flex:none;margin-top:2px}',
'.gamerow{display:flex;gap:8px;margin:2px 0 10px}',
'.gamepill{background:var(--accent);color:#04150a;font-weight:600;border-radius:999px;',
'padding:6px 14px;font-size:14px;display:inline-flex;align-items:center;gap:7px}',
'.gbadge{background:rgba(0,0,0,.22);color:#04150a;border-radius:999px;',
'padding:1px 8px;font-size:11px;font-weight:600}',
'.officialgrid{display:grid;grid-template-columns:1fr 1fr;gap:8px}',
'.offcell{background:var(--soft);border:1px solid var(--border);color:var(--text);',
'border-radius:10px;padding:11px 12px;font-size:14px;cursor:pointer;',
'display:flex;align-items:center;justify-content:space-between}',
'.offcell .sw{color:var(--muted);font-size:12px}',
'.offcell.on{border-color:var(--accent);background:var(--accent-bg);color:var(--accent);font-weight:600}',
'.offcell.on .sw{color:var(--accent)}',
'.curbar{display:flex;align-items:center;justify-content:space-between;gap:8px;',
'background:var(--accent-bg);border-radius:9px;padding:9px 12px;margin-top:8px}',
'.curbar .curtext{color:var(--accent);font-size:14px;font-weight:600;',
'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.viewlink{background:none;border:none;color:var(--accent);font-size:13px;cursor:pointer;flex:none}',
'.switchrow{display:flex;align-items:center;gap:8px;padding:10px 0 2px;',
'margin-top:10px;border-top:1px solid var(--border)}',
'.toggle{width:50px;height:30px;border-radius:999px;border:1px solid var(--border);',
'background:#2a2a2a;position:relative;cursor:pointer;flex:none;padding:0}',
'.toggle .knob{position:absolute;top:2px;left:2px;width:24px;height:24px;',
'border-radius:50%;background:#d4d4d4;transition:left .15s}',
'.toggle.on{background:var(--accent);border-color:var(--accent)}',
'.toggle.on .knob{left:22px;background:#fff}',
'.sectitle{font-size:15px;font-weight:600;margin-bottom:10px}',
'.accthead{display:flex;align-items:center;gap:8px;margin-top:12px;',
'padding-top:12px;border-top:1px solid var(--border)}',
'.acctitle{flex:1;min-width:0;font-size:15px;font-weight:600;',
'white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'button.btn.icon{padding:5px 9px;font-size:15px;line-height:1}',
'.acctrow{display:flex;gap:8px;margin-top:10px}',
'.loginmethods{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:10px}',
'.selhint{margin-top:10px;padding:9px 12px;border-radius:9px;background:var(--accent-bg);color:var(--accent);font-size:13px;font-weight:600}',
'select.acctsel{flex:1;min-width:0;background:var(--accent-bg);',
'border:1px solid var(--accent);color:var(--accent);border-radius:10px;',
'padding:10px 12px;font-size:14px;appearance:none;-webkit-appearance:none}',
'button.btn.del{padding:5px 13px;font-size:15px}',
'.foot a{color:var(--accent);text-decoration:none}',
'.foot button{background:none;border:0;color:var(--accent);font:inherit;cursor:pointer;padding:0}',
'.tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}',
'.tile{background:var(--soft);border:1px solid var(--border);color:var(--text);',
'border-radius:10px;padding:12px 2px 10px;font-size:15px;cursor:pointer;text-align:center}',
'.tile.on{border-color:var(--accent);background:var(--accent-bg);color:var(--accent);font-weight:600}',
'.tile .tmeta{display:block;font-size:11px;color:var(--muted);margin-top:3px;font-weight:400}',
'.tile.on .tmeta{color:var(--accent)}',
'.row{display:flex;align-items:center;gap:6px;padding:6px 0;border-top:1px solid var(--border)}',
'.row:first-of-type{border-top:none}',
'.grow{flex:1;min-width:0}',
'.name{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.badge{font-size:11px;border-radius:4px;padding:1px 6px;background:var(--soft);color:var(--muted);flex:none}',
'.badge.ok{background:var(--accent-bg);color:var(--accent)}',
'.badge.warn{background:rgba(245,158,11,.14);color:#f59e0b}',
'button.btn{background:var(--soft);border:1px solid var(--border);color:var(--text);',
'border-radius:8px;padding:5px 10px;font-size:13px;cursor:pointer;flex:none}',
'button.btn.primary{background:var(--accent);border-color:var(--accent);color:#04150a;font-weight:600}',
'button.btn.danger{color:var(--danger)}',
'button.btn:disabled{opacity:.45}',
'input{background:var(--soft);border:1px solid var(--border);color:var(--text);',
'border-radius:8px;padding:7px 10px;font-size:14px;width:100%}',
'.form{display:grid;gap:8px;margin-top:8px}',
'.form .inline{display:flex;gap:8px}.form .inline input{flex:1}',
'#qrbox{background:#fff;border-radius:10px;padding:14px;text-align:center;display:none;margin-top:10px}',
'#qrbox .qrtext{color:#111;font-size:12px;word-break:break-all;font-family:ui-monospace,monospace}',
'#qrbox img{width:220px;height:220px;max-width:100%}',
'.captcha{position:relative;background:#fff;border-radius:10px;overflow:hidden;margin-top:8px}',
'.captcha img.bg{display:block;width:100%}',
'.captcha img.piece{position:absolute;top:0;height:100%;pointer-events:none}',
'.subrow{display:flex;gap:6px;flex-wrap:wrap;padding:0 0 8px}',
'input[type=range]{padding:0}',
'#loginmsg{color:var(--muted);font-size:13px;margin-top:8px;white-space:pre-wrap}',
'.diag{font-family:ui-monospace,monospace;font-size:11px;color:var(--muted);',
'white-space:pre-wrap;word-break:break-all}',
'.switch{display:flex;align-items:center;justify-content:space-between;padding:2px 0;font-size:14px}',
'.foot{color:var(--muted);font-size:12px;text-align:center;margin-top:14px}',
'#toast{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);background:#222;',
'color:var(--text);border:1px solid var(--border);border-radius:999px;padding:7px 16px;',
'font-size:13px;display:none;z-index:9}',
'.badge.expired{background:rgba(248,113,113,.14);color:var(--danger)}',
'.launch{display:flex;align-items:center;gap:8px;margin-top:8px;padding-top:8px;',
'border-top:1px solid var(--border)}',
'a.openapp{background:var(--accent);color:#04150a;font-weight:600;text-decoration:none;',
'border-radius:8px;padding:5px 12px;font-size:13px;flex:none}',
'.qrhead{display:flex;align-items:center;justify-content:space-between;color:#111;',
'font-size:13px;font-weight:600;margin-bottom:8px}',
'#qrbox button.qrclose{background:#f0f0f0;border-color:#ddd;color:#111}',
'#qrbox details.qrfold{margin-top:8px;text-align:left}',
'#qrbox details.qrfold summary{color:#666;font-size:12px;cursor:pointer;text-align:center}',
'.diagdetails summary{color:var(--muted);font-size:12px;cursor:pointer;padding:2px 0}',
'.diagdetails .diag{margin-top:6px}',
'</style></head><body>',
"<div class=\"topbar\"><div><h1>Sky Multi-Channel Login</h1>",
"<div class=\"sub\">光·遇多渠道登入器</div></div>",
"<a class=\"ghbtn\" href=\"https://github.com/BeiSuYe/sky-multi-channel-login\" target=\"_blank\" rel=\"noopener\">GitHub ↗</a></div>",
"<div class=\"gamerow\"><span class=\"gamepill\">光·遇<span class=\"gbadge\" id=\"gameBadge\" style=\"display:none\"></span></span></div>",
"<div class=\"card\"><div class=\"officialgrid\">",
"<button class=\"offcell\" id=\"offIos\" data-official=\"ios\"><span>官服 iOS</span><span class=\"sw\">切换</span></button>",
"<button class=\"offcell\" id=\"offAndroid\" data-official=\"official\"><span>官服安卓</span><span class=\"sw\">切换</span></button></div>",
"<div class=\"curbar\"><span class=\"curtext\" id=\"curmode\">加载中</span>",
"<button class=\"viewlink\" id=\"viewBtn\">查看</button></div>",
"<div class=\"switchrow\"><div class=\"grow\"><div>记住扫码账号</div>",
"<div class=\"meta\">通用扫码登录免重复扫码</div></div>",
"<button class=\"toggle\" id=\"rememberBtn\" aria-label=\"记住扫码账号\"><span class=\"knob\"></span></button></div>",
"<div class=\"launch\"><div class=\"grow\">启动 光·遇</div>",
'<a class="openapp" href="' + APP_SCHEME + '://">打开游戏 ↗</a></div></div>',
"<div class=\"card\" id=\"channelCard\"><div class=\"sectitle\">第三方安卓渠道</div>",
"<div class=\"tiles\" id=\"tiles\"></div>",
"<div class=\"accthead\"><div class=\"acctitle\" id=\"acctitle\">华为渠道服</div>",
"<button class=\"btn icon\" id=\"verifyBtn\" title=\"检测续期\">↻</button>",
"<button class=\"btn primary\" id=\"addBtn\">+ 添加账号</button></div>",
"<div id=\"channels\"></div>",
"<div id=\"loginarea\"></div><div id=\"qrbox\">",
"<div class=\"qrhead\"><span>扫码登录</span><button class=\"btn qrclose\" id=\"qrClose\">关闭</button></div>",
"<div id=\"qrsvg\"></div><div class=\"qrtext\" id=\"qrtext\"></div>",
"<details class=\"qrfold\" id=\"qrfold\" style=\"display:none\"><summary>二维码原文</summary>",
"<div class=\"qrtext\" id=\"qrraw\"></div></details></div>",
"<div id=\"loginmsg\"></div></div>",
"<div class=\"card\"><h2>自检诊断</h2><details class=\"diagdetails\"><summary>展开诊断详情</summary>",
"<div class=\"diag\" id=\"diag\">加载中</div></details>",
"<div style=\"margin-top:8px\"><button class=\"btn\" id=\"copyDiag\">复制诊断</button> ",
"<button class=\"btn\" id=\"refreshBtn\">刷新</button></div></div>",
'<div class="foot">切换账号或模式后，需在游戏内重新登录或重开游戏才会生效<br>',
'Sky Multi-Channel Login v' + VERSION + ' · 凭证只保存在本机<br>',
'<a href="https://beisuye.github.io/sky-multi-channel-login/README.md" target="_blank" rel="noopener">查看更新</a> · <button type="button" id="checkUpdateBtn">检查更新</button></div>',
'<div id="toast"></div>',
'<script>',
'var PREFIX=location.pathname;',
'while(PREFIX.length>1&&PREFIX.charAt(PREFIX.length-1)==="/")PREFIX=PREFIX.slice(0,-1);',
'if(PREFIX==="/")PREFIX="";',
'var state=null,pollTimer=null,loginChannel=null,loginEntry=null,loginSession=null,loginMethod=null,viewChannel=null,viewPicked=false;',
'var pollSeq=0,pollAbort=null,pollWanted=false,pollInFlight=false,lastResumeAt=0;',
'var APP_SCHEME="' + APP_SCHEME + '";',
'function $(id){return document.getElementById(id)}',
'function toast(t){var el=$("toast");el.textContent=t;el.style.display="block";',
'setTimeout(function(){el.style.display="none"},2200)}',
'function api(path,body,signal){',
'var opt={method:body?"POST":"GET",headers:{"Content-Type":"application/json"}};',
'if(body)opt.body=JSON.stringify(body);',
'if(signal)opt.signal=signal;',
'return fetch(PREFIX+path,opt).then(function(r){return r.json()})}',
'function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;")',
'.replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}',
'function fmtTime(ts){if(!ts)return "无";var d=new Date(ts);',
'return (d.getMonth()+1)+"/"+d.getDate()+" "+d.getHours()+":"+',
'("0"+d.getMinutes()).slice(-2)}',
'function chan(id){return state.channels.filter(function(c){return c.id===id})[0]}',
'function yn(v){return v===undefined||v===null?"-":(v?"是":"否")}',
'var TILES=[["4399com","4399"],["bilibili_sdk","B站"],["huawei","华为"],',
'["honor_sdk","荣耀"],["nearme_vivo","VIVO"],["myapp","微信","wechat"],',
'["myapp","QQ","qq"],["uc_platform","九游"],["m233","233乐园"]];',
'var viewEntry=null;',
'function tileAccounts(c,entry){if(!entry)return c.accounts;',
'return c.accounts.filter(function(a){return a.entry===entry})}',
'function chanLabel(id,entry){for(var i=0;i<TILES.length;i++)',
'if(TILES[i][0]===id&&(!entry||TILES[i][2]===entry))return TILES[i][1];',
'var c=chan(id);return c?c.name:id}',
'var LOGIN_METHODS={huawei:[["qr","二维码登录"],["web","网页登录"]],',
'honor_sdk:[["qr","二维码登录"],["web","网页登录"]],',
'bilibili_sdk:[["qr","二维码登录"]],nearme_vivo:[["qr","二维码登录"],["web","网页登录"]],',
'"4399com":[["web","网页登录"]],uc_platform:[["sms","网页短信登录"]],',
'm233:[["sms","网页短信登录（滑块验证）"]],',
'"myapp:wechat":[["qr","微信二维码登录"]],',
'"myapp:qq":[["qr","QQ二维码登录"],["app","网页登录（一键授权）"]]};',
'var LOGIN_NOTES={bilibili_sdk:"B站游戏渠道凭证只能扫码换取，官方无可用的网页账号登录",',
'"myapp:wechat":"微信无账号密码网页登录，官方扫码页即二维码，只能扫码"};',
'function loginNoteFor(id,entry){return LOGIN_NOTES[id+(entry?":"+entry:"")]||LOGIN_NOTES[id]||""}',
'function loginMethodsFor(id,entry){return LOGIN_METHODS[id+(entry?":"+entry:"")]||LOGIN_METHODS[id]||[]}',
'function clearLoginState(){stopPoll();if(loginChannel)api("/api/login/cancel",{channel:loginChannel}).catch(function(){});loginChannel=null;loginEntry=null;loginSession=null;loginMethod=null;',
'$("qrbox").style.display="none";$("qrsvg").innerHTML="";$("qrtext").textContent="";',
'$("qrraw").textContent="";$("qrfold").style.display="none";showLogin("");loginMsg("")}',
'function render(){',
'if(!state)return;',
'var cur=chan(state.activeMode);',
'var isChannel=cur&&cur.kind==="channel";',
'if(!viewChannel||!chan(viewChannel)){viewChannel=isChannel?cur.id:"huawei";viewEntry=null}',
'var sel=isChannel?cur.accounts.filter(function(a){return a.selected})[0]:null;',
'var curEntry=sel?sel.entry:null;',
'if(viewChannel==="myapp"&&!viewEntry)viewEntry=(state.activeMode==="myapp"&&curEntry)?curEntry:"wechat";',
'var badge=$("gameBadge");',
'badge.textContent=isChannel?chanLabel(cur.id,curEntry):"官服";',
'badge.style.display="";',
'var viewChan=chan(viewChannel);',
'var viewAccts=viewChan?tileAccounts(viewChan,viewEntry):[];',
'var viewSel=viewAccts.filter(function(a){return a.selected})[0]||viewAccts[0]||null;',
'var viewActive=!!viewSel&&state.activeMode===viewChannel&&viewSel.selected&&(!viewEntry||viewSel.entry===viewEntry);',
'if(viewPicked&&viewChan&&viewChan.kind==="channel"){',
'$("curmode").textContent=viewActive?("当前生效："+chanLabel(viewChannel,viewEntry)+"渠道 · "+(viewSel.nick||viewSel.uid)):',
'viewAccts.length?("当前选择 "+chanLabel(viewChannel,viewEntry)+"渠道 · "+(viewSel.nick||viewSel.uid)):',
'("当前选择 "+chanLabel(viewChannel,viewEntry)+"渠道 · 未绑定账户，请先绑定")}',
'else $("curmode").textContent="当前生效："+(isChannel?chanLabel(cur.id,curEntry):',
'(cur?cur.name:state.activeMode))+(sel?" · "+(sel.nick||sel.uid):"");',
'$("offIos").className="offcell"+(state.activeMode==="ios"&&!viewPicked?" on":"");',
'$("offAndroid").className="offcell"+(state.activeMode==="official"&&!viewPicked?" on":"");',
'$("tiles").innerHTML=TILES.map(function(t){',
'var c=chan(t[0]);if(!c)return "";',
'var accts=tileAccounts(c,t[2]);',
'var active=state.activeMode===t[0]&&(!t[2]||curEntry===t[2]);',
'var view=viewChannel===t[0]&&(!t[2]||viewEntry===t[2]);',
'var expired=accts.some(function(a){return a.verifyStatus==="expired"});',
'var act=accts.filter(function(a){return a.selected})[0];',
'var sub=active?("生效中"+(act&&(act.nick||act.uid)?" · "+(act.nick||act.uid):"")):',
'expired?"已过期":accts.length>1?(accts.length+"个账号"):accts.length?',
'(accts[0].nick||accts[0].uid||"已登录"):("未登录"+(c.tested?"":" · 未实测"));',
'return "<button class=\\"tile"+((view&&(viewPicked||active))?" on":"")+"\\" data-tile=\\""+t[0]+"\\""+',
'(t[2]?" data-entry=\\""+t[2]+"\\"":"")+">"+esc(t[1])+',
'"<span class=\\"tmeta\\""+(expired?" style=\\"color:var(--danger)\\"":"")+">"+esc(sub)+"</span></button>"}).join("");',
'var vc=chan(viewChannel);',
'var vaccts=tileAccounts(vc,viewEntry);',
'$("acctitle").textContent=chanLabel(viewChannel,viewEntry)+"渠道服"+(vc.tested?"":"（未实测）");',
'var vsel=vaccts.filter(function(a){return a.selected})[0]||vaccts[0]||null;',
'$("verifyBtn").disabled=!vsel;',
'var html="";',
'if(vaccts.length){',
'html+="<div class=\\"acctrow\\"><select class=\\"acctsel\\" id=\\"acctSel\\">"+',
'vaccts.map(function(a){var active=vc.id===state.activeMode&&a.selected;',
'return "<option value=\\""+esc(a.id)+"\\""+(vsel&&a.id===vsel.id?" selected":"")+">"+',
'esc(a.nick||a.uid)+(active?" (生效中)":"")+"</option>"}).join("")+"</select>"+',
'"<button class=\\"btn del\\" id=\\"delBtn\\" title=\\"删除账号\\">×</button></div>";',
'if(vsel){var vbadge=vsel.verifyStatus==="expired"?',
'"<span class=\\"badge expired\\">已过期</span>":vsel.verifyStatus==="network_error"?',
'"<span class=\\"badge warn\\">网络异常</span>":vsel.verifyStatus==="valid"?',
'"<span class=\\"badge ok\\">有效</span>":"";',
'html+="<div class=\\"row\\"><div class=\\"grow meta\\">"+esc(vsel.uid)+" · "+fmtTime(vsel.updatedAt)+',
'(vsel.verifyAt?" · 检测 "+fmtTime(vsel.verifyAt):"")+"</div>"+vbadge+"</div>";',
'if(vsel.subAccounts&&vsel.subAccounts.length>1){',
'if(viewChannel==="uc_platform"){',
'html+="<div class=\\"subrow\\"><select class=\\"acctsel\\" id=\\"subSel\\">"+',
'vsel.subAccounts.map(function(x){return "<option value=\\""+esc(x.subOpenId)+"\\""+(x.subOpenId===vsel.subOpenId?" selected":"")+">小号："+esc(x.nickName||x.subOpenId)+"</option>"}).join("")+"</select></div>"}',
'else{html+="<div class=\\"subrow\\"><span class=\\"meta\\">小号</span>"+',
'vsel.subAccounts.map(function(x){return "<button class=\\"btn"+',
'(x.subOpenId===vsel.subOpenId?" primary":"")+"\\" data-subselect=\\""+esc(x.subOpenId)+"\\">"+',
'esc(x.nickName||x.subOpenId)+"</button>"}).join("")+"</div>"}}}}',
'else html="<div class=\\"selhint\\">当前选择 "+esc(chanLabel(viewChannel,viewEntry))+" 渠道，请添加账号</div>";',
'var methods=loginMethodsFor(viewChannel,viewEntry);',
'if(methods.length)html+="<div class=\\"loginmethods\\"><span class=\\"meta\\">登录方式</span>"+',
'methods.map(function(mm){return "<button class=\\"btn\\" data-loginmethod=\\""+mm[0]+"\\">"+esc(mm[1])+"</button>"}).join("")+"</div>";',
'var lnote=loginNoteFor(viewChannel,viewEntry);',
'if(lnote)html+="<div class=\\"meta\\">"+esc(lnote)+"</div>";',
'$("channels").innerHTML=html;',
'$("rememberBtn").className="toggle"+(state.settings.rememberQr?" on":"");',
'var lines=["版本 "+state.version+" ("+(state.build||"旧脚本无构建标识")+") · 模式 "+state.activeMode+" · 平台 "+(state.platform||"-")];',
'if(state.bridge)lines.push("桥就绪 "+yn(state.bridge.ready)+" · 生效账号 "+yn(state.bridge.hasAccount)+" · pending 武装 "+yn(state.bridge.pendingArmed)+(state.bridge.reason?" · "+state.bridge.reason:""));',
'if(state.lastRewrite)lines.push("最近改写 "+fmtTime(state.lastRewrite.at)+" "+',
'state.lastRewrite.mode+" "+state.lastRewrite.result+" "+(state.lastRewrite.reason||""));',
'state.channels.forEach(function(c){if(c.diag)lines.push(c.name+" "+fmtTime(c.diag.at)+" "+',
'(c.diag.ok?"OK":"失败")+" "+c.diag.stage+" "+c.diag.detail)});',
'var md=state.lastMpayDiag;',
'if(md){lines.push("MPay 阶段 "+(md.stage||"-")+" · "+fmtTime(md.at)+',
'(md.httpStatus?" · HTTP "+md.httpStatus:"")+" · 桥就绪 "+yn(md.bridgeReady));',
'lines.push("cv "+(md.cvBefore||"-")+" → "+(md.cvAfter||"-")+" · uuid 武装 "+yn(md.uuidArmed)+',
'" · query 确认 "+yn(md.queryConfirmed));',
'lines.push("exchange "+(md.exchangeVia||"-")+" · uni_sauth 签名 "+(md.uniSauthSign||"-")+',
'(md.uniSauthBackfill?" · 回填 "+md.uniSauthBackfill:""));',
'if(md.reason)lines.push("未确认原因："+md.reason);',
'if(md.uniSauthResult)lines.push("uni_sauth "+md.uniSauthResult+" · 模式 "+(md.uniSauthMode||"-")+(md.uniSauthReason?" · "+md.uniSauthReason:"")+(md.uniSauthTsAgeSec!=null?" · 时间戳年龄 "+md.uniSauthTsAgeSec+"s":"")+(md.uniSauthCount?" · 第"+md.uniSauthCount+"次":"")+(md.uniSauthPrepareMs!=null?" · prepare "+md.uniSauthPrepareMs+"ms/"+(md.uniSauthPrepareAttempts||1)+"次尝试":"")+(md.warmupStage?" · 预热 "+md.warmupStage:""));',
'if(md.ppStore||md.ppAdapterError||md.ppCoreError||md.ppCoreTimeout)lines.push("ProxyPin 存储 "+(md.ppStore||"-")+(md.ppStoreError?" ("+md.ppStoreError+")":"")+(md.ppStoreFlushError?" · 落盘失败 "+md.ppStoreFlushError:"")+(md.ppAdapterError?" · 适配层异常 "+md.ppAdapterError:"")+(md.ppCoreError?" · 核心异常 "+md.ppCoreError:"")+(md.ppCoreTimeout?" · 核心超时 "+md.ppCoreTimeout:""))}',
'$("diag").textContent=lines.join("\\n");',
'bind()}',
'function setMode(mode){api("/api/mode",{mode:mode})',
'.then(function(r){state=r;render();toast("已切换模式")})}',
'var enablingKey=null;',
'function enableAccount(channel,id){',
'var key=channel+":"+id;',
'if(enablingKey===key)return;',
'enablingKey=key;',
'api("/api/account/select",{channel:channel,id:id})',
'.then(function(r){enablingKey=null;',
'if(r&&r.ok===false){if(r.payload)state=r.payload;render();',
'toast(r.error||"启用失败");return}',
'state=r;render();toast("已启用")})',
'.catch(function(){enablingKey=null;render();toast("启用失败，确认代理已开启后重试")})}',
'function accountIsActive(channel,id){',
'if(state.activeMode!==channel)return false;',
'var c=chan(channel);if(!c)return false;',
'return c.accounts.some(function(a){return a.id===id&&a.selected})}',
'function bind(){',
'document.querySelectorAll("[data-official]").forEach(function(el){',
'el.onclick=function(){viewPicked=false;clearLoginState();',
'setMode(el.getAttribute("data-official"))}});',
'document.querySelectorAll("[data-tile]").forEach(function(el){',
'el.onclick=function(){var nextChannel=el.getAttribute("data-tile");',
'var nextEntry=el.getAttribute("data-entry");',
'if(nextChannel!==viewChannel||nextEntry!==viewEntry||loginChannel!==nextChannel)clearLoginState();',
'viewChannel=nextChannel;viewEntry=nextEntry;viewPicked=true;',
'var c=chan(viewChannel);',
'var accts=c?tileAccounts(c,viewEntry):[];',
'if(accts.length){',
'var pick=accts.filter(function(a){return a.selected})[0]||accts[0];',
'if(!accountIsActive(viewChannel,pick.id)){',
'render();enableAccount(viewChannel,pick.id);return}}',
'render()}});',
'var acctSel=$("acctSel");',
'if(acctSel){',
'acctSel.onchange=function(){enableAccount(viewChannel,acctSel.value)};',
'var enableFromSelect=function(){',
'if(acctSel.value&&!accountIsActive(viewChannel,acctSel.value))',
'enableAccount(viewChannel,acctSel.value)};',
'acctSel.onclick=enableFromSelect;',
'acctSel.onfocus=enableFromSelect};',
'var delBtn=$("delBtn");',
'if(delBtn)delBtn.onclick=function(){',
'if(!confirm("删除这个账号的本地凭证？"))return;',
'api("/api/account/delete",{channel:viewChannel,id:$("acctSel").value})',
'.then(function(r){state=r;render();toast("已删除")})};',
'document.querySelectorAll("[data-subselect]").forEach(function(el){',
'el.onclick=function(){el.disabled=true;api("/api/account/subselect",{channel:viewChannel,',
'subOpenId:el.getAttribute("data-subselect")}).then(function(r){if(r.payload)state=r.payload;render();',
'toast(r.ok?"小号已切换":(r.error||"切换失败"))})}});',
'var subSel=$("subSel");',
'if(subSel)subSel.onchange=function(){subSel.disabled=true;toast("正在切换九游小号…");',
'api("/api/uc_sub",{channel:"uc_platform",subOpenId:subSel.value,sub:subSel.value})',
'.then(function(r){if(r.payload)state=r.payload;render();toast(r.ok?"已切换九游小号":(r.error||"切换失败"))})',
'.catch(function(){render();toast("切换失败，确认代理已开启后重试")})};',
'document.querySelectorAll("[data-loginmethod]").forEach(function(el){',
'el.onclick=function(){startLogin(viewChannel,viewEntry,el.getAttribute("data-loginmethod"))}})}',
'function stopPoll(){pollWanted=false;pollSeq++;pollInFlight=false;',
'if(pollTimer){clearTimeout(pollTimer);pollTimer=null}',
'if(pollAbort){try{pollAbort.abort()}catch(e){}pollAbort=null}}',
'function schedulePoll(delay){if(!pollWanted)return;',
'if(pollTimer)clearTimeout(pollTimer);pollTimer=setTimeout(pollOnce,delay)}',
'function pollOnce(){',
'if(!pollWanted||!loginChannel)return;',
'var channel=loginChannel;var seq=++pollSeq;pollInFlight=true;',
'var ctrl=null,tm=null;',
'if(typeof AbortController!=="undefined"){ctrl=new AbortController();pollAbort=ctrl;',
'tm=setTimeout(function(){try{ctrl.abort()}catch(e){}},10000)}',
'api("/api/login/poll",{channel:channel,session:loginSession},ctrl?ctrl.signal:undefined)',
'.then(function(pr){',
'if(tm)clearTimeout(tm);',
'if(seq!==pollSeq||channel!==loginChannel||channel!==viewChannel)return;',
'pollInFlight=false;pollAbort=null;',
'if(pr.session)loginSession=pr.session;',
'if(pr.status==="done"||pr.status==="need_grant"||pr.captcha||pr.accounts){stopPoll();handleLoginResult(channel,pr)}',
'else if(pr.status==="expired"){stopPoll();loginMsg(pr.message||"二维码已过期，重新添加账号")}',
'else if(!pr.ok&&(pr.code==="network"||pr.code==="http")){loginMsg("网络波动，继续等待确认…");schedulePoll(2500)}',
'else if(!pr.ok){stopPoll();handleLoginResult(channel,pr)}',
'else{if(pr.message)loginMsg(pr.message);schedulePoll(1800)}})',
'.catch(function(){if(tm)clearTimeout(tm);',
'if(seq!==pollSeq||!pollWanted)return;pollInFlight=false;pollAbort=null;schedulePoll(2500)})}',
'function resumeQrPoll(){',
'if(!pollWanted||!loginChannel||document.hidden)return;',
'var now=Date.now();if(now-lastResumeAt<300)return;lastResumeAt=now;',
'if(pollTimer){clearTimeout(pollTimer);pollTimer=null}',
'if(pollAbort){try{pollAbort.abort()}catch(e){}pollAbort=null}',
'pollSeq++;pollInFlight=false;pollOnce()}',
'document.addEventListener("visibilitychange",function(){if(!document.hidden)resumeQrPoll()});',
'window.addEventListener("pageshow",resumeQrPoll);',
'window.addEventListener("focus",resumeQrPoll);',
'function showLogin(html){$("loginarea").innerHTML=html}',
'function loginMsg(t){$("loginmsg").textContent=t||""}',
'function startLogin(channel,entry,method){',
'stopPoll();loginChannel=channel;loginEntry=entry||null;loginSession=null;loginMethod=method||null;viewChannel=channel;viewPicked=true;',
'$("qrbox").style.display="none";$("qrfold").style.display="none";showLogin("");',
'loginMsg("正在发起登录…");',
'var ch=chan(channel);',
'if(ch&&!ch.tested)loginMsg("该渠道未实测（无测试账号），流程可能走不通。正在发起…");',
'if(channel==="myapp"&&entry){doStart(channel,{entry:entry});return}',
'if(channel==="myapp"){',
'showLogin("<div class=\\"form\\"><div class=\\"inline\\">"+',
'"<button class=\\"btn primary\\" id=\\"wxBtn\\">微信扫码</button>"+',
'"<button class=\\"btn\\" id=\\"qqBtn\\">QQ扫码</button></div></div>");',
'$("wxBtn").onclick=function(){doStart(channel,{entry:"wechat"})};',
'$("qqBtn").onclick=function(){doStart(channel,{entry:"qq"})};',
'loginMsg("选择微信或 QQ 扫码");return}',
'if(ch&&(ch.loginKind==="sms")){',
'showLogin("<div class=\\"form\\">"+',
'"<div class=\\"inline\\"><input id=\\"phone\\" placeholder=\\"手机号\\" inputmode=\\"tel\\">"+',
'"<button class=\\"btn\\" id=\\"sendBtn\\">发验证码</button></div>"+',
'"<div class=\\"inline\\"><input id=\\"smscode\\" placeholder=\\"短信验证码\\" inputmode=\\"numeric\\">"+',
'"<button class=\\"btn primary\\" id=\\"smsLoginBtn\\">登录</button></div></div>");',
'$("sendBtn").onclick=function(){doStart(channel,{step:"send",phone:$("phone").value})};',
'$("smsLoginBtn").onclick=function(){doStart(channel,{step:"login",',
'phone:$("phone").value,smsCode:$("smscode").value,session:loginSession})};',
'loginMsg("输入手机号获取验证码");return}',
'doStart(channel,{})}',
'function doStart(channel,params){',
'params.channel=channel;if(loginMethod&&!params.method)params.method=loginMethod;',
'api("/api/login/start",params).then(function(r){',
'if(channel!==loginChannel||channel!==viewChannel)return;',
'handleLoginResult(channel,r)})',
'.catch(function(){loginMsg("请求失败，确认代理已开启后重试")})}',
'function imgSrc(v){v=String(v||"");if(!v)return "";',
'return v.indexOf("data:")===0||v.indexOf("http")===0?v:"data:image/png;base64,"+v}',
'function showCaptcha(channel,r){',
'var c=r.captcha;var phone=(loginSession&&loginSession.phone)||"";',
'var bgW=c.width||310,pieceW=c.sliderWidth||47;',
'showLogin("<div class=\\"form\\"><div class=\\"inline\\">"+',
'"<input id=\\"phone\\" placeholder=\\"手机号\\" inputmode=\\"tel\\" value=\\""+esc(phone)+"\\">"+',
'"</div><div class=\\"captcha\\" id=\\"captchaBox\\">"+',
'"<img class=\\"bg\\" src=\\""+esc(imgSrc(c.background))+"\\">"+',
'(c.slider?"<img class=\\"piece\\" id=\\"captchaPiece\\" src=\\""+esc(imgSrc(c.slider))+"\\">":"")+',
'"</div><input type=\\"range\\" id=\\"captchaRange\\" min=\\"0\\" max=\\"1000\\" value=\\"0\\">"+',
'"<button class=\\"btn primary\\" id=\\"captchaBtn\\">确认滑块并发送验证码</button>"+',
'"<div class=\\"inline\\"><input id=\\"smscode\\" placeholder=\\"短信验证码\\" inputmode=\\"numeric\\">"+',
'"<button class=\\"btn primary\\" id=\\"smsLoginBtn\\">登录</button></div></div>");',
'var range=$("captchaRange"),piece=$("captchaPiece"),box=$("captchaBox");',
'function place(){if(!piece)return;var max=Math.max(0,box.clientWidth-piece.clientWidth);',
'piece.style.left=(max*Number(range.value)/1000)+"px"}',
'range.oninput=place;setTimeout(place,50);',
'$("captchaBtn").onclick=function(){doStart(channel,{step:"send",phone:$("phone").value,',
'session:loginSession,captchaToken:c.token||c.id,captchaRatio:Number(range.value)/1000,',
'captchaWidth:bgW,captchaSliderWidth:pieceW})};',
'$("smsLoginBtn").onclick=function(){doStart(channel,{step:"login",phone:$("phone").value,',
'smsCode:$("smscode").value,session:loginSession})};',
'loginMsg(r.message||"拖动滑块对齐缺口，再点确认发送")}',
'function handleLoginResult(channel,r){',
'if(!r.ok){loginMsg("登录失败："+(r.error||"未知错误"));return}',
'if(r.status==="done"){stopPoll();state=r.payload;render();',
'$("qrbox").style.display="none";',
'showLogin("<div class=\\"form\\"><a class=\\"openapp\\" style=\\"text-align:center;padding:8px 0\\" href=\\""+APP_SCHEME+"://\\">打开游戏</a></div>");',
'loginMsg("账号已保存，切到游戏点渠道服秒登");toast("登录成功");return}',
'if(r.session)loginSession=r.session;',
'if(r.status==="need_grant"){stopPoll();$("qrbox").style.display="none";',
'showLogin("<div class=\\"form\\"><button class=\\"btn primary\\" id=\\"grantBtn\\" style=\\"width:100%\\">确认授权</button></div>");',
'loginMsg(r.message||"该账号尚未授权此游戏，请确认后点「确认授权」");',
'$("grantBtn").onclick=function(){var gb=$("grantBtn");gb.disabled=true;loginMsg("正在授权登录…");',
'api("/api/login/poll",{channel:channel,session:loginSession,confirm:1})',
'.then(function(pr){if(channel!==loginChannel)return;handleLoginResult(channel,pr)})',
'.catch(function(){gb.disabled=false;loginMsg("授权请求失败，可重试")})};return}',
'if(r.captcha){stopPoll();showCaptcha(channel,r);return}',
'if(r.accounts&&r.accounts.length){stopPoll();',
'showLogin("<div class=\\"form\\">"+r.accounts.map(function(a,i){',
'return "<button class=\\"btn\\" data-account=\\""+i+"\\">"+esc(a.nick||a.accountId)+"</button>"}).join("")+"</div>");',
'document.querySelectorAll("[data-account]").forEach(function(el){',
'el.onclick=function(){var a=r.accounts[Number(el.getAttribute("data-account"))];',
'doStart(channel,{step:"login",phone:loginSession.phone,smsCode:loginSession.smsCode,',
'session:loginSession,accountId:a.accountId})}});',
'loginMsg(r.message||"请选择账号");return}',
'var wantQr=!loginMethod||loginMethod==="qr";',
'var wantUrl=!loginMethod||loginMethod==="web"||loginMethod==="app";',
'if(r.qrImage){',
'if(wantQr){$("qrbox").style.display="block";$("qrtext").textContent="";',
'$("qrfold").style.display="none";',
'$("qrsvg").innerHTML="<img alt=\\"登录二维码\\" src=\\""+esc(r.qrImage)+"\\">"}',
'else $("qrbox").style.display="none";',
'loginMsg(r.message||"用对应 App 扫码确认。保持本页在前台等待，不要切到后台。")}',
'else if(r.qrText){var qrOk=false;',
'if(wantQr){$("qrbox").style.display="block";$("qrtext").textContent="";',
'$("qrfold").style.display="none";$("qrraw").textContent="";',
'try{$("qrsvg").innerHTML=qrSvg(r.qrText,220);qrOk=true}catch(e){$("qrsvg").innerHTML="";',
'$("qrtext").textContent=r.url?"二维码生成失败，请用下方网页登录":"二维码生成失败，请重新添加账号";',
'$("qrraw").textContent=r.qrText;$("qrfold").style.display="block"}}',
'else $("qrbox").style.display="none";',
'if(r.url&&(wantUrl||!qrOk||r.urlSamePage))showLogin("<div class=\\"form\\"><a href=\\""+esc(r.url)+"\\""+((r.url.indexOf("http")===0&&!r.urlSamePage)?" target=\\"_blank\\"":"")+">"+',
'"<button class=\\"btn"+(wantUrl?" primary":"")+"\\" style=\\"width:100%\\">"+esc(r.urlLabel||"网页登录")+"</button></a></div>");',
'loginMsg(loginMethod==="web"||loginMethod==="app"?"点下方按钮完成登录，完成后切回本页前台等待确认，不要关闭本页":',
'loginMethod==="qr"?(r.message||"用对应 App 扫码确认。保持本页在前台等待，不要切到后台。"):',
'$("qrraw").textContent?"二维码没生成出来，可展开原文复制，或用网页登录。保持本页在前台等待。":',
'(r.message||"用对应 App 扫码确认。保持本页在前台等待，不要切到后台。"))}',
'else if(r.url){showLogin("<div class=\\"form\\"><a href=\\""+esc(r.url)+"\\">"+',
'"<button class=\\"btn primary\\" style=\\"width:100%\\">"+esc(r.urlLabel||"网页登录")+"</button></a></div>");',
'loginMsg(r.message||"点下方按钮在官方页面登录，完成后自动回到本页。")}',
'else loginMsg(r.message||"等待确认…");',
'if(r.subAccounts&&r.subAccounts.length){',
'showLogin("<div class=\\"form\\">"+r.subAccounts.map(function(s,i){',
'return "<button class=\\"btn\\" data-sub=\\""+i+"\\">"+esc(s.nick||s.subOpenId)+"</button>"}).join("")+"</div>");',
'document.querySelectorAll("[data-sub]").forEach(function(el){',
'el.onclick=function(){var s=r.subAccounts[Number(el.getAttribute("data-sub"))];',
'loginSession=Object.assign({},loginSession,{selectedSubOpenId:s.subOpenId});',
'api("/api/login/poll",{channel:channel,session:loginSession})',
'.then(function(pr){handleLoginResult(channel,pr)})}})}',
'stopPoll();',
'var ch=chan(channel);',
'if(ch&&ch.loginKind==="sms")return;',
'pollWanted=true;schedulePoll(1800)}',
'$("viewBtn").onclick=function(){$("channelCard").scrollIntoView({behavior:"smooth"})};',
'$("addBtn").onclick=function(){startLogin(viewChannel,viewEntry)};',
'$("verifyBtn").onclick=function(){var vc=chan(viewChannel);',
'var accts=tileAccounts(vc,viewEntry);',
'var a=accts.filter(function(x){return x.selected})[0]||accts[0];if(!a)return;',
'var btn=$("verifyBtn");btn.disabled=true;',
'api("/api/account/verify",{channel:viewChannel,id:a.id})',
'.then(function(r){if(r.payload)state=r.payload;render();',
'toast(r.verifyStatus==="valid"?(r.message||"凭证有效"):r.verifyStatus==="expired"?"凭证已过期，请重新登录":',
'r.verifyStatus==="network_error"?"网络异常，稍后重试":(r.error||"检测失败"))})};',
'$("qrClose").onclick=function(){stopPoll();',
'if(loginChannel)api("/api/login/cancel",{channel:loginChannel}).catch(function(){});',
'$("qrbox").style.display="none";showLogin("");',
'loginMsg("已关闭二维码")};',
'$("rememberBtn").onclick=function(){',
'api("/api/settings",{rememberQr:!state.settings.rememberQr})',
'.then(function(r){state=r;render()})};',
'$("refreshBtn").onclick=function(){load()};',
'$("copyDiag").onclick=function(){',
'var t=$("diag").textContent;',
'if(navigator.clipboard)navigator.clipboard.writeText(t).then(function(){toast("已复制")});',
'else toast("当前浏览器不支持复制")};',
'var checkingUpdate=false;',
'function cmpVer(a,b){var pa=String(a||"").split("."),pb=String(b||"").split(".");',
'for(var i=0;i<Math.max(pa.length,pb.length);i++){',
'var d=(parseInt(pa[i],10)||0)-(parseInt(pb[i],10)||0);if(d)return d}return 0}',
'function checkUpdate(){if(checkingUpdate)return;checkingUpdate=true;',
'var btn=$("checkUpdateBtn");if(btn){btn.disabled=true;btn.textContent="检查中…"}',
'toast("正在检查更新…");',
'var ctrl=null,tm=null;',
'if(typeof AbortController!=="undefined"){ctrl=new AbortController();',
'tm=setTimeout(function(){try{ctrl.abort()}catch(e){}},8000)}',
'fetch("https://beisuye.github.io/sky-multi-channel-login/version.json?_="+Date.now(),',
'{cache:"no-store",headers:{"Cache-Control":"no-cache"},signal:ctrl?ctrl.signal:undefined})',
'.then(function(r){if(!r.ok)throw new Error("http "+r.status);return r.json()})',
'.then(function(info){',
'var latest=info&&info.version?String(info.version):"";',
'var cur=state&&state.version?String(state.version):"";',
'if(!latest||!cur){toast("检查失败，请稍后重试");return}',
'if(cmpVer(latest,cur)>0)toast("发现新版本 v"+latest+(info.summary?"："+info.summary:""));',
'else toast("已是最新版本 v"+cur)})',
'.catch(function(){toast("检查失败，请稍后重试")})',
'.then(function(){if(tm)clearTimeout(tm);checkingUpdate=false;',
'if(btn){btn.disabled=false;btn.textContent="检查更新"}})}',
'$("checkUpdateBtn").onclick=checkUpdate;',
'function load(){api("/api/status").then(function(r){state=r;render()})',
'.catch(function(){$("diag").textContent="加载失败，确认代理已开启"})}',
'load();',
'</script></body></html>'
  ];
  const scriptClose = lines.pop();
  return lines.concat(QR_JS_LINES, [scriptClose]).join("\n");
}

/* ================= 控制台面板 API ================= */

function jsonResponse(status, obj) {
  doneLocalResponse(status,
    { "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store" },
    JSON.stringify(obj));
}

function statusPayload(state) {
  const channels = CHANNEL_META.map(function (meta) {
    const adapter = CHANNELS[meta.id];
    return {
      id: meta.id, name: meta.name, kind: meta.kind,
      loginKind: adapter ? adapter.loginKind : null,
      tested: adapter ? !!adapter.tested : true,
      accounts: meta.kind === "channel" ? accountSummary(state, meta.id) : [],
      diag: state.diag[meta.id] || null
    };
  });
  const activeAccount = (state.activeMode !== "ios" &&
    state.activeMode !== "official")
    ? selectedAccount(state, state.activeMode) : null;
  return {
    ok: true, version: VERSION, build: BUILD, platform: PLATFORM_ID,
    activeMode: state.activeMode,
    channels: channels, lastRewrite: state.lastRewrite,
    lastMpayDiag: readMpayDiag(),
    bridge: { ready: bridgeReady(state), activeMode: state.activeMode,
      hasAccount: !!activeAccount, reason: bridgeReason(state),
      pendingArmed: isPlainObject(state.pendingBridgeQr) },
    settings: state.settings
  };
}

/* 检测结果三态分类：网络类错误不算过期，其余 prepare 失败按凭证失效处理。 */
function classifyVerifyError(err) {
  const code = String((err && err.code) || "");
  const message = String((err && err.message) || "");
  const status = Number((err && err.status) || 0);
  if (code === "network" || code === "no_http" || code === "bad_json" ||
      status >= 500 || message.indexOf("网络请求失败") >= 0) {
    return "network_error";
  }
  return "expired";
}

function handlePanelApi(req, urlInfo, apiPath) {
  const state = loadState();
  const method = (req.method || "GET").toUpperCase();
  const params = method === "GET" ? parseQuery(urlInfo.query)
    : (safeJson(req.body || "{}", {}) || {});

  if (apiPath === "/api/status") {
    maybeWarmup(state, "panel_status", function () {
      jsonResponse(200, statusPayload(state));
    });
    return;
  }

  if (apiPath === "/api/mode") {
    const mode = String(params.mode || "");
    const valid = CHANNEL_META.some(function (m) { return m.id === mode; });
    if (!valid) { jsonResponse(400, { ok: false, error: "未知模式" }); return; }
    state.activeMode = mode;
    if ((mode === "ios" || mode === "official") &&
        isPlainObject(state.pendingBridgeQr)) {
      state.pendingBridgeQr = null;
    }
    saveState(state);
    // 切模式不发系统通知，只保留登录成功通知
    maybeWarmup(state, "panel_mode", function () {
      jsonResponse(200, statusPayload(state));
    });
    return;
  }

  if (apiPath === "/api/settings") {
    if (params.rememberQr !== undefined) state.settings.rememberQr = !!params.rememberQr;
    saveState(state);
    jsonResponse(200, statusPayload(state));
    return;
  }

  if (apiPath === "/api/login/start" || apiPath === "/api/login/poll") {
    const channelId = String(params.channel || "");
    const adapter = CHANNELS[channelId];
    if (!adapter) { jsonResponse(400, { ok: false, error: "未知渠道" }); return; }
    const ctx = makeCtx(state);
    const finish = function (err, result) {
      saveState(state);
      if (err) {
        recordDiag(state, channelId, false, err.stage || "login", err.message || "");
        saveState(state);
        jsonResponse(200, { ok: false, error: err.message || "登录失败",
          stage: err.stage || "", code: err.code || "" });
        return;
      }
      result = result || {};
      if (channelId !== "huawei") {
        if (!state.pendingLogin) state.pendingLogin = {};
        if (result.session) state.pendingLogin[channelId] = result.session;
        if (result.status === "done" || result.status === "expired") {
          delete state.pendingLogin[channelId];
        }
      }
      saveState(state);
      if (result.status === "done" && result.account) {
        const saved = upsertAccount(state, channelId, result.account);
        state.activeMode = channelId;
        recordDiag(state, channelId, true, "login", "账号已保存");
        saveState(state);
        notify("Sky Multi-Channel Login",
          "已保存" + adapter.name + "账号" + (saved.nick ? "：" + saved.nick : ""));
        maybeWarmup(state, "panel_login_done", function () {
          jsonResponse(200, { ok: true, status: "done",
            account: { uid: saved.uid, nick: saved.nick },
            payload: statusPayload(state) });
        });
        return;
      }
      jsonResponse(200, { ok: true, kind: result.kind || adapter.loginKind,
        status: result.status || "waiting", qrText: result.qrText || "",
        qrImage: result.qrImage || "",
        url: result.url || "", urlLabel: result.urlLabel || "",
        urlSamePage: !!result.urlSamePage,
        captcha: result.captcha || null,
        session: channelId === "huawei" ? (result.session || null)
          : (result.session ? { pending: true,
              phone: result.session.phone || "",
              smsCode: result.session.smsCode || "" } : null),
        message: result.message || "",
        accounts: result.accounts || null,
        subAccounts: result.subAccounts || null });
    };
    try {
      if (apiPath === "/api/login/start") {
        // 短信类 start 的 session 参数同样合并服务端 pending
        if (channelId !== "huawei" && state.pendingLogin &&
            state.pendingLogin[channelId]) {
          params.session = Object.assign({}, state.pendingLogin[channelId],
            params.session || {});
        }
        adapter.start(ctx, params, finish);
      } else {
        let sess = params.session || {};
        if (channelId !== "huawei" && state.pendingLogin &&
            state.pendingLogin[channelId]) {
          sess = Object.assign({}, state.pendingLogin[channelId], sess);
          delete sess.pending;
        }
        if (params.confirm) sess.confirm = 1;
        adapter.poll(ctx, sess, finish);
      }
    } catch (e) {
      finish({ stage: "login", message: String(e && e.message || e) }, null);
    }
    return;
  }

  if (apiPath === "/api/login/cancel") {
    // 关弹窗清服务端暂存（含荣耀未授权 grant 凭证）
    const channelId = String(params.channel || "");
    if (state.pendingLogin && channelId) delete state.pendingLogin[channelId];
    saveState(state);
    jsonResponse(200, { ok: true });
    return;
  }

  if (apiPath === "/api/account/select" || apiPath === "/api/account/delete") {
    const channelId = String(params.channel || "");
    const id = String(params.id || "");
    if (apiPath === "/api/account/select") {
      const exists = (state.accounts[channelId] || [])
        .some(function (a) { return a.id === id; });
      if (!exists) {
        jsonResponse(200, { ok: false, error: "账号不存在，请重新登录",
          payload: statusPayload(state) });
        return;
      }
      state.selected[channelId] = id;
      state.activeMode = channelId;
      state.pendingBridgeQr = null;
    } else {
      state.accounts[channelId] = (state.accounts[channelId] || [])
        .filter(function (a) { return a.id !== id; });
      if (state.selected[channelId] === id) {
        const rest = state.accounts[channelId];
        state.selected[channelId] = rest.length ? rest[0].id : undefined;
      }
      if (isPlainObject(state.pendingBridgeQr) &&
          state.pendingBridgeQr.mode === channelId) {
        state.pendingBridgeQr = null;
      }
      if (!state.accounts[channelId].length && state.activeMode === channelId) {
        state.activeMode = "ios";
      }
    }
    saveState(state);
    maybeWarmup(state, "panel_select", function () {
      jsonResponse(200, statusPayload(state));
    });
    return;
  }

  if (apiPath === "/api/account/subselect" || apiPath === "/api/uc_sub") {
    const channelId = String(params.channel ||
      (apiPath === "/api/uc_sub" ? "uc_platform" : ""));
    const adapter = CHANNELS[channelId];
    const account = selectedAccount(state, channelId);
    if (!adapter || !account || typeof adapter.selectSubAccount !== "function") {
      jsonResponse(200, { ok: false, error: "该渠道不支持切换小号" });
      return;
    }
    const ctx = makeCtx(state);
    try {
      adapter.selectSubAccount(ctx, account,
        String(params.subOpenId || params.sub || ""),
        function (err, result) {
          if (err) {
            recordDiag(state, channelId, false, err.stage || "subselect", err.message || "");
            saveState(state);
            jsonResponse(200, { ok: false, error: err.message || "切换小号失败",
              payload: statusPayload(state) });
            return;
          }
          account.updatedAt = nowMs();
          // vivo 小号切换后 uid 变化，账号 id 随之更新并保持选中。
          const oldId = account.id;
          account.id = accountId(channelId, account.uid);
          if (state.selected[channelId] === oldId) state.selected[channelId] = account.id;
          recordDiag(state, channelId, true, "subselect", "小号已切换");
          saveState(state);
          try { $persistentStore.write("", PREPARED_KEY); } catch (e) {}
          maybeWarmup(state, "panel_subselect", function () {
            jsonResponse(200, { ok: true, message: "小号已切换",
              payload: statusPayload(state) });
          });
        });
    } catch (e) {
      jsonResponse(200, { ok: false, error: String(e && e.message || e) });
    }
    return;
  }

  if (apiPath === "/api/account/verify") {
    const channelId = String(params.channel || "");
    const adapter = CHANNELS[channelId];
    const list = state.accounts[channelId] || [];
    let account = null;
    if (params.id) {
      for (let i = 0; i < list.length; i++) {
        if (list[i].id === String(params.id)) account = list[i];
      }
    } else {
      account = selectedAccount(state, channelId);
    }
    if (!adapter || !account) {
      jsonResponse(200, { ok: false, error: "没有可检测的账号",
        payload: statusPayload(state) });
      return;
    }
    const ctx = makeCtx(state);
    if (account.cred) account.cred.forceRefresh = true;
    const finishVerify = function (verifyStatus, error) {
      account.verifyStatus = verifyStatus;
      account.verifyAt = nowMs();
      recordDiag(state, channelId, verifyStatus === "valid", "verify",
        verifyStatus === "valid" ? "凭证有效，已续期" : (error || "检测失败"));
      saveState(state);
      const subCount = account.cred && Array.isArray(account.cred.subAccounts)
        ? account.cred.subAccounts.length : 0;
      jsonResponse(200, { ok: verifyStatus === "valid",
        verifyStatus: verifyStatus, accountId: account.id,
        message: verifyStatus === "valid"
          ? (subCount > 0 ? ("凭证有效，已同步 " + subCount + " 个小号")
            : "凭证有效") : "",
        error: error || "", payload: statusPayload(state) });
    };
    try {
      adapter.prepare(ctx, account, function (err, session) {
        if (account.cred) delete account.cred.forceRefresh;
        if (err || !session) {
          finishVerify(classifyVerifyError(err),
            (err && err.message) || "检测失败，可能需要重新登录");
          return;
        }
        // 缓存兜底不算有效：prepare 诊断为沿用缓存/未成功，或 diag.refreshed=false
        const detail = String((state.diag[channelId] || {}).detail || "");
        const cached = /沿用缓存|沿用已存|未成功|续期失败/.test(detail) ||
          (session.diag && session.diag.refreshed === false) ||
          session.liveVerified === false;
        if (cached) {
          const net = /网络/.test(detail);
          finishVerify(net ? "network_error" : "expired",
            net ? "网络异常，稍后重试" : "凭证可能已过期，请重新登录");
          return;
        }
        account.updatedAt = nowMs();
        writePreparedCache(channelId, account, session);
        finishVerify("valid", "");
      });
    } catch (e) {
      if (account.cred) delete account.cred.forceRefresh;
      finishVerify(classifyVerifyError(e), String(e && e.message || e));
    }
    return;
  }

  if (apiPath === "/api/diag") {
    jsonResponse(200, { ok: true, version: VERSION, activeMode: state.activeMode,
      diag: state.diag, lastRewrite: state.lastRewrite });
    return;
  }

  jsonResponse(404, { ok: false, error: "未知接口" });
}

/* 渠道网页回调捕获（4399 / vivo）：response 规则命中时把结果存入状态，
   面板轮询 /api/status 即可看到账号。适配器可提供 captureCallback(ctx, req, resp, done)。 */
function htmlEscape(s) {
  return String(s === undefined || s === null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function handleChannelCallback(channelId, req, resp) {
  const state = loadState();
  const adapter = CHANNELS[channelId];
  if (!adapter || typeof adapter.captureCallback !== "function") { $done({}); return; }
  const ctx = makeCtx(state);
  try {
    adapter.captureCallback(ctx, req, resp, function (err, account) {
      if (!err && account) {
        upsertAccount(state, channelId, account);
        state.activeMode = channelId;
        recordDiag(state, channelId, true, "login", "回调捕获账号已保存");
        notify("Sky Multi-Channel Login", adapter.name + "账号已保存");
        saveState(state);
        doneLocalResponse(200,
          { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">" +
            "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">" +
            "<meta http-equiv=\"refresh\" content=\"1.2;url=https://beisuye.github.io/sky-multi-channel-login/\">" +
            "<title>登录成功</title></head>" +
            "<body style=\"background:#000;color:#f5f5f5;font-family:-apple-system,sans-serif;padding:24px\">" +
            "<h2>" + htmlEscape(adapter.name) + " 登录成功</h2>" +
            "<p style=\"color:#8a8a8a\">账号已保存，正在回控制台…</p>" +
            "<p><a style=\"color:#22c55e\" href=\"https://beisuye.github.io/sky-multi-channel-login/\">打开控制台</a></p>" +
            "</body></html>");
        return;
      }
      if (err) {
        recordDiag(state, channelId, false, err.stage || "callback",
          err.detail || err.message || "");
      }
      saveState(state);
      if (channelId === "nearme_vivo" && err && err.captured) {
        const retry = Number(err.captured.retry || 0) || 0;
        if (retry < 2) {
          let nextUrl = String(req.url);
          if (/[?&]_vretry=[^&]*/.test(nextUrl)) {
            nextUrl = nextUrl.replace(/([?&]_vretry=)[^&]*/,
              "$1" + (retry + 1));
          } else {
            nextUrl += (nextUrl.indexOf("?") >= 0 ? "&" : "?") +
              "_vretry=" + (retry + 1);
          }
          doneLocalResponse(200,
            { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
            "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">" +
              "<meta http-equiv=\"refresh\" content=\"0.9;url=" + htmlEscape(nextUrl) + "\">" +
              "<title>正在确认 vivo 登录</title></head>" +
              "<body style=\"background:#000;color:#f5f5f5;font-family:-apple-system,sans-serif;padding:24px\">" +
              "<p>正在确认 vivo 登录，请稍候…</p></body></html>");
          return;
        }
        doneLocalResponse(200,
          { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
          "<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">" +
            "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
            "<title>vivo 登录未确认</title></head>" +
            "<body style=\"background:#000;color:#f5f5f5;font-family:-apple-system,sans-serif;padding:24px\">" +
            "<h2>vivo 登录未确认</h2><p style=\"color:#8a8a8a\">" +
            htmlEscape(err.detail || "小号列表获取失败") +
            "</p><p><a style=\"color:#22c55e\" href=\"https://beisuye.github.io/sky-multi-channel-login/\">回控制台重试</a></p>" +
            "</body></html>");
        return;
      }
      $done({});
    });
  } catch (e) { $done({}); }
}

/* ================= ProxyPin 适配层 =================
   ProxyPin 脚本 API 与三平台不同：onRequest(context, request) /
   onResponse(context, request, response) 返回修改后的对象，请求阶段
   不能直接本地应答；无 $persistentStore/$httpClient/$done，有 fetch、
   File、getApplicationSupportDirectory 与 context.session。
   适配办法：把核心逻辑原样跑在垫片上——
   - 存储：context.session 内的同步缓存 + 应用支持目录 JSON 文件落盘，
     每次调用前加载、调用后回写，凭证只存本机 ProxyPin 沙盒；
   - HTTP：fetch 垫成 $httpClient 回调形态（旁路头不外发）；
   - 本地应答（面板/API/users）：请求阶段暂存结果并把请求体中和为 {}，
     放行到真实上游（面板入口为 github.io，有真实上游），
     响应阶段再整体替换为暂存的本地响应；
   - 核心调用串行排队，避免并发请求共用 $request/$done 全局互相串扰。 */
var PP_CACHE = null;
var PP_DIRTY = false;
var PP_QUEUE = Promise.resolve();
var PP_STORE_FILE = "sky_multi_channel_login_store.json";

/* 适配层诊断出口：异常/存储结果写入与面板共用的诊断槽（DIAG_KEY），
   面板自检可见；同时 console.log 供 ProxyPin 日志查看。不含凭据。 */
function ppDiag(patch) {
  try {
    if (!PP_CACHE) PP_CACHE = {};
    const prev = safeJson(PP_CACHE[DIAG_KEY] || "null", null) || {};
    for (const k in patch) prev[k] = patch[k];
    prev.at = nowMs();
    PP_CACHE[DIAG_KEY] = JSON.stringify(prev);
    PP_DIRTY = true;
    if (typeof console !== "undefined" && console.log) {
      console.log("[sky-login] " + JSON.stringify(patch));
    }
  } catch (e) { /* 诊断失败不阻断流量 */ }
}
function ppErrText(e) {
  return String((e && e.message) || e || "unknown").slice(0, 200);
}

function ppSession(ctx) {
  if (!ctx.session || typeof ctx.session !== "object") ctx.session = {};
  return ctx.session;
}

async function ppStorePath() {
  const dir = await getApplicationSupportDirectory();
  return String(dir).replace(/[\\/]+$/, "") + "/" + PP_STORE_FILE;
}

async function ppLoad(ctx) {
  const session = ppSession(ctx);
  if (!session.__skyStore || typeof session.__skyStore !== "object") {
    session.__skyStore = {};
  }
  PP_CACHE = session.__skyStore;
  if (session.__skyStoreLoaded) return;
  session.__skyStoreLoaded = true;
  try {
    const f = File(await ppStorePath());
    const exists = typeof f.exists === "function" ? await f.exists() : false;
    if (exists) {
      const raw = await f.readAsString();
      const obj = safeJson(raw, null);
      if (obj && typeof obj === "object") {
        for (const k in obj) {
          if (PP_CACHE[k] === undefined) PP_CACHE[k] = obj[k];
        }
        ppDiag({ ppStore: "loaded", ppStoreKeys: Object.keys(obj).length });
      } else {
        ppDiag({ ppStore: "parse_failed" });
      }
    } else {
      ppDiag({ ppStore: "no_file" });
    }
  } catch (e) {
    // 首次运行无文件属正常，但要留痕，避免存储故障被静默吞掉
    ppDiag({ ppStore: "load_error", ppStoreError: ppErrText(e) });
  }
}

async function ppFlush() {
  if (!PP_CACHE) return;
  try {
    const f = File(await ppStorePath());
    const exists = typeof f.exists === "function" ? await f.exists() : false;
    if (!PP_DIRTY && exists) return;
    PP_DIRTY = false;
    if (!exists && typeof f.create === "function") await f.create(true, false);
    await f.writeAsString(JSON.stringify(PP_CACHE), false);
  } catch (e) {
    // 落盘失败时 session 缓存仍在、重启后需重新登录；留痕供面板诊断
    PP_DIRTY = true;
    ppDiag({ ppStoreFlushError: ppErrText(e) });
  }
}

function ppFetchHeaders(hdrObj) {
  const out = {};
  if (!hdrObj) return out;
  if (typeof hdrObj.entries === "function") {
    try {
      const entries = hdrObj.entries();
      if (Array.isArray(entries)) {
        for (const pair of entries) {
          if (!Array.isArray(pair) || pair.length < 2) continue;
          const k = String(pair[0]).toLowerCase();
          const v = String(pair[1]);
          if (k === "set-cookie") {
            if (!Array.isArray(out[k])) out[k] = [];
            out[k].push(v);
          } else {
            out[k] = out[k] ? out[k] + ", " + v : v;
          }
        }
        if (Object.keys(out).length > 0) return out;
      }
    } catch (e) { /* 回退普通对象遍历 */ }
  }
  for (const k in hdrObj) {
    if (typeof hdrObj[k] === "function") continue;
    out[k] = hdrObj[k];
  }
  return out;
}

function ppHttp(method) {
  return function (req, cb) {
    const headers = {};
    const src = (req && req.headers) || {};
    for (const k in src) {
      headers[k] = src[k];
    }
    const opts = { method: method, headers: headers };
    if (method !== "GET" && method !== "HEAD" &&
        req && typeof req.body === "string") {
      opts.body = req.body;
    }
    if (req && req["auto-redirect"] === false) opts.redirect = "manual";
    // r5：单次 fetch 上限 12 秒（原默认 15、个别长轮询 30），且响应体
    // 读取也纳入同一超时竞速——此前 resp.text() 在竞速外 await，
    // fetch 已返回但 body 不 resolve 时同样能挂满 ProxyPin 30 秒。
    const timeoutMs = Math.min(12000,
      Math.max(1, Number(req && req.timeout) || 15) * 1000);
    let timer = null;
    let cbDone = false;
    const doneOnce = function (err, resp, text) {
      if (cbDone) return;
      cbDone = true;
      if (timer && typeof clearTimeout === "function") clearTimeout(timer);
      cb(err, resp, text);
    };
    const timeout = new Promise(function (_, reject) {
      if (typeof setTimeout === "function") {
        timer = setTimeout(function () {
          reject(new Error("fetch timeout"));
        }, timeoutMs);
      }
    });
    const fetchAll = (async function () {
      const resp = await fetch(String(req.url), opts);
      let text = "";
      try {
        if (resp && typeof resp.text === "function") {
          const t = await resp.text();
          if (typeof t === "string") text = t;
        }
      } catch (e) { /* ignore */ }
      return { resp: resp, text: text };
    })();
    Promise.race([fetchAll, timeout])
      .then(function (out) {
        doneOnce(null, {
          status: out.resp && out.resp.status !== undefined
            ? Number(out.resp.status) : 200,
          headers: ppFetchHeaders(out.resp && out.resp.headers),
          body: out.text
        }, out.text);
      })
      .catch(function (err) {
        doneOnce(String((err && err.message) || err), null, null);
      });
  };
}

if (PLATFORM_ID === "proxypin") {
  globalThis.$persistentStore = {
    read: function (key) {
      return PP_CACHE && PP_CACHE[key] !== undefined ? PP_CACHE[key] : null;
    },
    write: function (value, key) {
      if (!PP_CACHE) PP_CACHE = {};
      PP_CACHE[key] = String(value);
      PP_DIRTY = true;
      return true;
    }
  };
  globalThis.$notification = { post: function () {} };
  globalThis.$httpClient = {
    get: ppHttp("GET"), post: ppHttp("POST"),
    put: ppHttp("PUT"), delete: ppHttp("DELETE")
  };
}

/* r5：给存储读写等适配层异步操作加超时竞速，File API 偶发不 resolve
   时不拖住整条请求；超时后按无存储/未落盘继续，诊断留痕。 */
function ppWithTimeout(promise, ms, label) {
  if (typeof setTimeout !== "function") return promise;
  let timer = null;
  const timeout = new Promise(function (resolve) {
    timer = setTimeout(function () {
      ppDiag({ ppAdapterTimeout: label });
      resolve(undefined);
    }, ms);
  });
  return Promise.race([promise, timeout]).then(function (v) {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
    return v;
  }, function (e) {
    if (timer && typeof clearTimeout === "function") clearTimeout(timer);
    throw e;
  });
}

function ppRunCore(phase, reqObj, respObj, budgetMs) {
  // r5：预算从入队起算（含排队等待）。此前核心超时 30 秒与 ProxyPin
  // 硬上限同值竞速、且排队时间不计入，连发 uni_sauth 全部挂满
  // 30 秒被杀（实测 4 条 status=-1/约 30025ms）。现在单项到点即
  // 放行原请求并释放队列，后续请求不被前序堵住。
  const budget = Math.max(500, Number(budgetMs) || 10000);
  const deadline = nowMs() + budget;
  const run = function () {
    return new Promise(function (resolve) {
      let settled = false;
      const finish = function (result) {
        if (!settled) { settled = true; resolve(result || {}); }
      };
      const remaining = deadline - nowMs();
      if (remaining <= 0) {
        ppDiag({ ppQueueTimeout: phase, ppQueueWaitMs: budget });
        finish({});
        return;
      }
      globalThis.$request = reqObj;
      if (respObj) globalThis.$response = respObj;
      else delete globalThis.$response;
      globalThis.$script = { type: phase };
      // 超时释放队列后，旧核心的异步链可能迟到调用 $done；只认当前
      // 这一代的 $done，防串扰下一条请求的结果。
      const doneFn = function (result) {
        if (globalThis.$done === doneFn) finish(result);
      };
      globalThis.$done = doneFn;
      if (typeof setTimeout === "function") {
        setTimeout(function () {
          if (!settled) ppDiag({ ppCoreTimeout: phase, ppCoreBudgetMs: budget });
          finish({});
        }, remaining);
      }
      try { main(); } catch (e) {
        ppDiag({ ppCoreError: phase + ": " + ppErrText(e) });
        finish({});
      }
    });
  };
  const result = PP_QUEUE.then(run, run);
  PP_QUEUE = result.then(function () {}, function () {});
  return result;
}

function ppBudgetFor(request, phase) {
  const path = String((request && request.path) || "");
  if (/\/sdk\/uni_sauth$/.test(path)) return 10000;
  if (phase === "response") return 15000;
  if (path.indexOf("/sky-multi-channel-login") === 0) return 25000;
  return 15000;
}

function ppRequestUrl(request) {
  if (typeof request.url === "string" &&
      /^https?:\/\//i.test(request.url)) return request.url;
  let url = "https://" + String(request.host || "") +
    String(request.path || "/");
  const queries = request.queries;
  if (queries && typeof queries === "object") {
    const parts = [];
    for (const k in queries) {
      parts.push(encodeURIComponent(k) + "=" +
        encodeURIComponent(String(queries[k])));
    }
    if (parts.length > 0) url += "?" + parts.join("&");
  }
  return url;
}

function ppSetBody(obj, body) {
  obj.body = body;
  // ProxyPin request/response 带 rawBody 原始字节；改写 body 时必须同步，
  // 否则上游可能仍按原始字节发送（改写未真正发出/签名对不上）。
  try { obj.rawBody = utf8Bytes(body); } catch (e) { /* 忽略 */ }
}

function ppApplyRequestResult(context, request, result) {
  if (!result || typeof result !== "object") return request;
  if (result.response && typeof result.response === "object") {
    // 本地应答：暂存，响应阶段替换；请求体中和后放行真实上游
    const local = {
      status: Number(result.response.status) || 200,
      headers: result.response.headers || {},
      body: result.response.body === undefined || result.response.body === null
        ? "" : String(result.response.body),
      path: String(request.path || "")
    };
    const key = ppLocalKey(request);
    context.__skyLocalKey = key;
    const sess = ppSession(context);
    if (!sess.__skyLocalMap) sess.__skyLocalMap = {};
    if (!sess.__skyLocalMap[key]) sess.__skyLocalMap[key] = [];
    sess.__skyLocalMap[key].push(local);
    if (String(request.method || "").toUpperCase() === "POST") {
      ppSetBody(request, "{}");
      if (!request.headers || typeof request.headers !== "object") {
        request.headers = {};
      }
      for (const k in request.headers) {
        if (/^(content-type|content-length|content-encoding)$/i.test(k)) {
          delete request.headers[k];
        }
      }
      request.headers["Content-Type"] = "application/json; charset=utf-8";
      request.headers["Content-Length"] = "2";
    }
    return request;
  }
  if (typeof result.url === "string") {
    const info = parseUrl(result.url);
    if (info) {
      request.path = info.path;
      const queries = {};
      if (info.query) {
        for (const pair of info.query.split("&")) {
          if (!pair) continue;
          const eq = pair.indexOf("=");
          const rawK = eq >= 0 ? pair.slice(0, eq) : pair;
          const rawV = eq >= 0 ? pair.slice(eq + 1) : "";
          try {
            queries[decodeURIComponent(rawK)] =
              decodeURIComponent(rawV.replace(/\+/g, " "));
          } catch (e) { queries[rawK] = rawV; }
        }
      }
      request.queries = queries;
    }
  }
  if (result.method) {
    try { request.method = String(result.method); } catch (e) { /* ignore */ }
  }
  if (result.headers && typeof result.headers === "object") {
    request.headers = result.headers;
  }
  if (typeof result.body === "string") {
    ppSetBody(request, result.body);
    if (request.headers && typeof request.headers === "object") {
      for (const k in request.headers) {
        if (/^content-length$/i.test(k)) {
          request.headers[k] = String(utf8Bytes(result.body).length);
        }
      }
    }
  }
  return request;
}

function ppApplyResponseResult(response, result) {
  if (!result || typeof result !== "object") return response;
  if (result.status !== undefined) {
    response.statusCode = Number(result.status) || 200;
  }
  if (result.headers && typeof result.headers === "object") {
    response.headers = result.headers;
  }
  if (typeof result.body === "string") {
    ppSetBody(response, result.body);
    if (!response.headers || typeof response.headers !== "object") {
      response.headers = {};
    }
    for (const k in response.headers) {
      if (/^(content-length|content-encoding|transfer-encoding)$/i.test(k)) {
        delete response.headers[k];
      }
    }
    response.headers["Content-Length"] =
      String(utf8Bytes(result.body).length);
  }
  return response;
}

/* 非目标流量直通（1.8.0 断网修复）：ProxyPin 是全设备代理，脚本规则
   一旦匹配过宽、或适配层对每个请求都串行排队跑核心逻辑，就会拖住
   所有 App 的网络。适配层入口先做目标判定：只有面板、uni_sauth、
   MPay 扫码桥、4399/vivo 回调这几类与三平台 11 条规则等价的请求
   才进入核心；其余请求零处理、原样返回，不读存储、不进队列。
   判定口径与 main() 分发一致，配置文件的 url 匹配只作第一道收窄，
   这里是第二道防线（用户手填过宽规则时也不拖网）。 */
function ppIsTargetRequest(request) {
  try {
    if (!request || typeof request !== "object") return false;
    const hdr = request.headers || {};
    for (const k in hdr) {
      if (k.toLowerCase() === "x-sky-login-bypass" &&
          String(hdr[k]) === "1") return false;
    }
    const info = parseUrl(ppRequestUrl(request));
    if (!info) return false;
    const host = info.host, path = info.path;
    if (host === "beisuye.github.io") {
      return path === "/sky-multi-channel-login" ||
        path === "/sky-multi-channel-login/" ||
        path.indexOf("/sky-multi-channel-login/api/") === 0;
    }
    if ((host === "mgbsdk.matrix.netease.com" ||
         /^mgb-[a-z0-9_]+\.unisdk\.netease\.com$/.test(host)) &&
        /^\/[a-z0-9_]+\/sdk\/uni_sauth$/.test(path)) return true;
    if (host === "service.mkey.163.com") {
      return /^\/mpay\/games\/[^/]+\/(login_methods|config)$/.test(path) ||
        path === "/mpay/api/qrcode/create_login" ||
        path === "/mpay/api/qrcode/query" ||
        path.indexOf("/mpay/api/users/") === 0;
    }
    if (host === "m.4399api.com" &&
        path === "/openapi/oauth-callback.html") return true;
    if (host === "joint.vivo.com.cn" &&
        path === "/game-subaccount-login") return true;
    return false;
  } catch (e) { return false; }
}

function ppLocalKey(request) {
  return String(request.method || "GET").toUpperCase() + " " +
    ppRequestUrl(request);
}


/* r6 同步直通：uni_sauth 不进串行队列、不 await
   存储加载与落盘。r5 实测 ProxyPin 环境定时器竞速未生效，任何 await
   （队列前序、File 读写、prepare 网络）都可能把请求挂满 30 秒。
   同步核心直接跑 main() 并捕获 $done；未同步完成的按透传处理，
   迟到 $done 按代际隔离。落盘改为后台 fire-and-forget。 */
function ppEnsureCacheSync(context) {
  try {
    const session = ppSession(context);
    if (session.__skyStore && typeof session.__skyStore === "object") {
      PP_CACHE = session.__skyStore;
      if (!session.__skyStoreLoaded) {
        // 后台加载文件合并进 session 缓存，不阻塞当前请求；
        // __skyStoreLoaded 由 ppLoad 自己置位，防重复加载
        ppLoad(context).catch(function () {});
      }
      return;
    }
    session.__skyStore = {};
    PP_CACHE = session.__skyStore;
    ppLoad(context).catch(function () {});
  } catch (e) { if (!PP_CACHE) PP_CACHE = {}; }
}
function ppFlushBackground() {
  try {
    const r = ppFlush();
    if (r && typeof r.catch === "function") r.catch(function () {});
  } catch (e) { /* ignore */ }
}
function ppRunCoreSync(phase, reqObj, respObj) {
  const prevReq = globalThis.$request;
  const prevResp = globalThis.$response;
  const prevScript = globalThis.$script;
  const prevDone = globalThis.$done;
  let result = null;
  let doneCalled = false;
  const doneFn = function (r) {
    if (globalThis.$done !== doneFn) return;
    if (!doneCalled) { doneCalled = true; result = r || {}; }
  };
  globalThis.$request = reqObj;
  if (respObj) globalThis.$response = respObj;
  else delete globalThis.$response;
  globalThis.$script = { type: phase };
  globalThis.$done = doneFn;
  try { main(); } catch (e) {
    ppDiag({ ppCoreError: phase + ": " + ppErrText(e) });
  } finally {
    // 恢复全局，避免串扰仍在异步等待的队列核心（登录/检测）
    if (prevReq === undefined) delete globalThis.$request;
    else globalThis.$request = prevReq;
    if (prevResp === undefined) delete globalThis.$response;
    else globalThis.$response = prevResp;
    if (prevScript === undefined) delete globalThis.$script;
    else globalThis.$script = prevScript;
    if (prevDone === undefined) delete globalThis.$done;
    else globalThis.$done = prevDone;
  }
  if (!doneCalled) {
    ppDiag({ ppSyncNotDone: phase });
    return {};
  }
  return result || {};
}
function ppIsSyncTarget(request, phase) {
  // 只有 uni_sauth 同步直通；面板/MPay 需在请求内完成预热 prepare
  // 后再返回（session 写回才包含预热缓存），走串行队列异步路径。
  try {
    return /\/sdk\/uni_sauth$/.test(String((request && request.path) || ""));
  } catch (e) { return false; }
}

async function ppOnRequest(context, request) {
  if (!ppIsTargetRequest(request)) return request;
  if (ppIsSyncTarget(request, "request")) {
    ppEnsureCacheSync(context);
    const syncReq = {
      url: ppRequestUrl(request),
      method: String(request.method || "GET"),
      headers: request.headers || {},
      body: typeof request.body === "string" ? request.body : ""
    };
    const syncResult = ppRunCoreSync("request", syncReq, null);
    ppApplyRequestResult(context, request, syncResult);
    ppFlushBackground();
    return request;
  }
  const startedAt = nowMs();
  const budget = ppBudgetFor(request, "request");
  await ppWithTimeout(ppLoad(context), 2000, "load");
  const reqObj = {
    url: ppRequestUrl(request),
    method: String(request.method || "GET"),
    headers: request.headers || {},
    body: typeof request.body === "string" ? request.body : ""
  };
  const result = await ppRunCore("request", reqObj, null,
    Math.max(500, budget - (nowMs() - startedAt) - 1000));
  ppApplyRequestResult(context, request, result);
  await ppWithTimeout(ppFlush(), 1000, "flush");
  return request;
}

async function ppOnResponse(context, request, response) {
  if (!ppIsTargetRequest(request)) return response;
  if (ppIsSyncTarget(request, "response")) {
    ppEnsureCacheSync(context);
    const sess = ppSession(context);
    const lkey = (context && context.__skyLocalKey) || ppLocalKey(request);
    const lqueue = sess.__skyLocalMap && sess.__skyLocalMap[lkey];
    const local = lqueue && lqueue.length ? lqueue.shift() : null;
    if (local) {
      ppApplyResponseResult(response, local);
      ppFlushBackground();
      return response;
    }
    const syncReq = {
      url: ppRequestUrl(request),
      method: String(request.method || "GET"),
      headers: request.headers || {},
      body: typeof request.body === "string" ? request.body : ""
    };
    const syncResp = {
      status: Number(response.statusCode) || 0,
      headers: response.headers || {},
      body: typeof response.body === "string" ? response.body : ""
    };
    const syncResult = ppRunCoreSync("response", syncReq, syncResp);
    ppApplyResponseResult(response, syncResult);
    ppFlushBackground();
    return response;
  }
  const startedAt = nowMs();
  const budget = ppBudgetFor(request, "response");
  await ppWithTimeout(ppLoad(context), 2000, "load");
  const session = ppSession(context);
  const key = (context && context.__skyLocalKey) || ppLocalKey(request);
  const queue = session.__skyLocalMap && session.__skyLocalMap[key];
  const local = queue && queue.length ? queue.shift() : null;
  if (local) {
    ppApplyResponseResult(response, local);
    await ppWithTimeout(ppFlush(), 1000, "flush");
    return response;
  }
  const reqObj = {
    url: ppRequestUrl(request),
    method: String(request.method || "GET"),
    headers: request.headers || {},
    body: typeof request.body === "string" ? request.body : ""
  };
  const respObj = {
    status: Number(response.statusCode) || 0,
    headers: response.headers || {},
    body: typeof response.body === "string" ? response.body : ""
  };
  const result = await ppRunCore("response", reqObj, respObj,
    Math.max(500, budget - (nowMs() - startedAt) - 1000));
  ppApplyResponseResult(response, result);
  await ppWithTimeout(ppFlush(), 1000, "flush");
  return response;
}

/* 异常一律放行原请求/响应，绝不因脚本错误中断流量
   （ProxyPin 约定 onRequest 返回 None 即中断请求）。 */
async function onRequest(context, request) {
  try { return await ppOnRequest(context, request); }
  catch (e) {
    // 放行原请求保网络，但异常必须留痕：未改写的 uni_sauth 原样
    // 放行会被服务端校验拒绝，面板 diag 要能看到原因
    ppDiag({ ppAdapterError: "request: " + ppErrText(e) });
    ppFlushBackground();
    return request;
  }
}

async function onResponse(context, request, response) {
  try { return await ppOnResponse(context, request, response); }
  catch (e) {
    ppDiag({ ppAdapterError: "response: " + ppErrText(e) });
    ppFlushBackground();
    return response;
  }
}

/* ================= 入口分发 ================= */

function isPanelRequest(urlInfo) {
  if (!urlInfo) return false;
  // 面板唯一入口 github.io，只认面板根路径与 /api/ 前缀；同域静态
  // 文件（脚本/规则/README 等更新下载）直接放行，避免自动拉取被
  // 面板规则拦截替换。mgbsdk 域名只作游戏登录拦截，不再是面板入口。
  if (urlInfo.host !== "beisuye.github.io") return false;
  return PANEL_PATHS.some(function (p) {
    return urlInfo.path === p || urlInfo.path === p + "/" ||
      urlInfo.path.indexOf(p + "/api/") === 0;
  });
}

function panelApiPath(urlInfo) {
  let path = urlInfo.path;
  for (let i = 0; i < PANEL_PATHS.length; i++) {
    if (path.indexOf(PANEL_PATHS[i]) === 0) { path = path.slice(PANEL_PATHS[i].length); break; }
  }
  if (path === "" ) path = "/";
  return path;
}

function main() {
  const req = typeof $request !== "undefined" ? $request : null;
  const resp = typeof $response !== "undefined" ? $response : null;
  const scriptType = (typeof $script !== "undefined" && $script && $script.type) ||
    (resp ? "response" : "request");
  CURRENT_PHASE = scriptType === "response" ? "response" : "request";
  if (!req || !req.url) { $done({}); return; }
  // 脚本自己 $httpClient 发出的旁路请求直接放行，防重入
  if (headerGet(req.headers, "X-Sky-Login-Bypass") === "1") { $done({}); return; }
  const urlInfo = parseUrl(req.url);
  if (!urlInfo) { $done({}); return; }
  const path = urlInfo.path;

  // 控制台面板与 API（request 阶段本地生成响应）
  if (isPanelRequest(urlInfo)) {
    const apiPath = panelApiPath(urlInfo);
    if (apiPath.indexOf("/api/") === 0) { handlePanelApi(req, urlInfo, apiPath); return; }
    doneLocalResponse(200,
      { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      renderPanelHtml());
    return;
  }

  // uni_sauth（覆写层前缀匹配，脚本内精确校验 gameid=ma75）
  const sauthMatch = path.match(/^\/([a-z0-9_]+)\/sdk\/uni_sauth$/);
  if (sauthMatch &&
      (urlInfo.host === "mgbsdk.matrix.netease.com" ||
       /^mgb-[a-z0-9_]+\.unisdk\.netease\.com$/.test(urlInfo.host))) {
    if (scriptType === "response") handleUniSauthResponse(req, resp, sauthMatch[1]);
    else handleUniSauthRequest(req, urlInfo, sauthMatch[1]);
    return;
  }

  // MPay 扫码桥（脚本内精确分发）
  if (urlInfo.host === "service.mkey.163.com") {
    let m = path.match(/^\/mpay\/games\/([^\/]+)\/login_methods$/);
    if (m) {
      if (scriptType === "response") handleMpayLoginMethodsResponse(req, resp, m[1]);
      else $done({});
      return;
    }
    m = path.match(/^\/mpay\/games\/([^\/]+)\/config$/);
    if (m) {
      if (scriptType === "response") handleMpayConfigResponse(req, resp, m[1]);
      else $done({});
      return;
    }
    if (path === "/mpay/api/qrcode/create_login") {
      if (scriptType === "response") handleMpayCreateLoginResponse(req, resp, urlInfo);
      else handleMpayCreateLoginRequest(req, urlInfo);
      return;
    }
    if (path === "/mpay/api/qrcode/query") {
      if (scriptType === "response") handleMpayQrQueryResponse(req, resp, urlInfo);
      else $done({});
      return;
    }
    if (path === "/mpay/api/users/login/qrcode/exchange_token") {
      if (scriptType === "response") handleMpayExchangeResponse(req, resp, urlInfo);
      else handleMpayExchangeRequest(req, urlInfo);
      return;
    }
    if (path.indexOf("/mpay/api/users/") === 0) {
      if (scriptType === "request") handleMpayUsersRequest(req, urlInfo);
      else $done({});
      return;
    }
    $done({});
    return;
  }

  // 渠道回调捕获
  if (scriptType === "response" && urlInfo.host === "m.4399api.com" &&
      path === "/openapi/oauth-callback.html") {
    handleChannelCallback("4399com", req, resp); return;
  }
  if (scriptType === "response" && urlInfo.host === "joint.vivo.com.cn" &&
      path === "/game-subaccount-login") {
    handleChannelCallback("nearme_vivo", req, resp); return;
  }

  $done({});
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    VERSION: VERSION, PLATFORM_ID: PLATFORM_ID, CHANNELS: CHANNELS,
    CHANNEL_META: CHANNEL_META,
    renderPanelHtml: renderPanelHtml, main: main,
    _internals: { sha256Hex: sha256Hex, hmacSha256Hex: hmacSha256Hex,
      md5Hex: md5Hex, b64encode: b64encode, b64decode: b64decode,
      verifySign: verifySign, loadState: loadState, parseUrl: parseUrl }
  };
} else if (PLATFORM_ID !== "proxypin") {
  main();
}
