/* Node mock 测试：模拟 Stash 全局对象，覆盖面板、状态、官服透传/改写、
   各渠道登录启动、uni_sauth 改写与透传兜底、响应回填、MPay 扫码桥。
   运行：node tests/run.js */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

const SCRIPT = fs.readFileSync(
  path.join(__dirname, "..", "sky-multi-channel-login.js"), "utf8");
const SIGN_KEY = "lM8jwFDFbrbKABNJr3IAKZHyavfDQfHu";

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log("  ok - " + name); }
  else { failed++; console.log("  FAIL - " + name + (extra ? " :: " + extra : "")); }
}

/* 通用成功响应：字段超集，满足各适配器的 pick 逻辑（mock 层验证流程走通，
   不代表真实接口字段已验证）。 */
function supersetBody(url) {
  const data = {
    qrText: "https://example.invalid/qr", qrCode: "qr", qrcode: "qr",
    url: "https://example.invalid/auth", authUrl: "https://example.invalid/auth",
    sessionId: "sess-1", qrSessionId: "sess-1", ticket: "ticket-1",
    code: "code-1", status: "confirmed", state: "state-1",
    serviceToken: "st-1", userId: "user-1", uid: "uid-1", openId: "openid-1",
    openid: "openid-1", nickName: "测试昵称", nickname: "测试昵称",
    accessToken: "at-1", access_token: "at-1", access_key: "ak-1",
    refresh_token: "rt-1", refreshToken: "rt-1", expire_in: 3600,
    expires_in: 3600, playerId: "player-1", gameAuthSign: "sign-1",
    rtnCode: 0, ts: 1234567890, realname: 1,
    unionToken: { openId: "openid-1", token: "ut-1" },
    token: "tok-1", sid: "sid-1", accountId: "acc-1",
    uuid: "uuid-1", session_id: "sess-1", combineToken: "ct-1",
    verificationToken: "vt-1", captchaId: "cap-1",
    list: [{ subOpenId: "sub-1", nickName: "小号1" }],
    subAccounts: [{ subOpenId: "sub-1", nickName: "小号1" }],
    openToken: "ot-1", pf: "pf-1", pfkey: "pfkey-1",
    atk: "atk-1", rtk: "rtk-1"
  };
  const merged = Object.assign({}, data, { data: data, code: 0, ret: 0,
    message: "ok", msg: "ok" });
  // B站轮询等场景需要 status 字段时由上层 handler 覆盖
  return JSON.stringify(merged);
}

function runScenario(opts) {
  return new Promise((resolve) => {
    const store = opts.sharedStore || Object.assign({}, opts.store || {});
    const httpHandler = opts.http || ((url) => ({
      status: 200, headers: {}, body: supersetBody(url) }));
    const sandbox = {
      console, setTimeout, clearTimeout,
      $persistentStore: {
        read: (k) => (k in store ? store[k] : null),
        write: (v, k) => { store[k] = v; }
      },
      $notification: { post: () => {} },
      $httpClient: {
        get: (req, cb) => {
          const r = httpHandler(req.url, "GET", req);
          cb(null, { status: r.status, headers: r.headers || {} }, r.body);
        },
        post: (req, cb) => {
          const r = httpHandler(req.url, "POST", req);
          cb(null, { status: r.status, headers: r.headers || {} }, r.body);
        }
      },
      $request: opts.request,
      $response: opts.response,
      // 平台环境：loon 带 $argument+$loon 且 $script 无 type；
      // shadowrocket 带 $argument；stash 带 $script.type
      $argument: opts.platform === "loon" ? "platform=loon"
        : opts.platform === "shadowrocket" ? "platform=shadowrocket"
        : undefined,
      $loon: opts.platform === "loon" ? "iPhone16,1 iOS18 Loon3.5" : undefined,
      $script: opts.platform
        ? { name: "sky-multi-channel-login", startTime: new Date() }
        : { type: opts.response ? "response" : "request" },
      $done: (result) => resolve({ result, store })
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SCRIPT, sandbox, { filename: "sky-multi-channel-login.js" });
  });
}

function seedState(patch) {
  const base = { version: 1, activeMode: "ios", accounts: {}, selected: {},
    devices: {}, diag: {}, lastRewrite: null, settings: { rememberQr: true } };
  Object.assign(base, patch || {});
  return { sky_multi_channel_login: JSON.stringify(base) };
}

function uniSauthRequest(bodyObj, opts) {
  opts = opts || {};
  const body = JSON.stringify(bodyObj);
  const ts = "1700000000", nonce = "nonce123";
  const query = opts.query ? "?" + opts.query : "";
  const suffix = opts.omitTsNonce ? "" : "\n" + ts + "\n" + nonce;
  const msg = "POST" + "/ma75/sdk/uni_sauth" + query + body + suffix;
  const sign = opts.sign ||
    crypto.createHmac("sha256", SIGN_KEY).update(msg).digest("hex");
  const headers = { "X-Client-Sign": sign, "Content-Type": "application/json" };
  if (!opts.omitTsNonce) {
    headers["X-Gas-Timestamp"] = ts;
    headers["X-Gas-Nonce"] = nonce;
  }
  return {
    url: "https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth" + query,
    method: "POST",
    headers,
    body
  };
}
const baseBody = { gameid: "ma75", platform: "ios", login_channel: "netease",
  app_channel: "app_store", source_app_channel: "app_store",
  source_platform: "ios", sdkuid: "netease-uid", sessionid: "netease-session",
  sdk_version: "1.0", username: "tester" };

function panelRequest(path, body) {
  return { url: "https://beisuye.github.io/sky-multi-channel-login" + path,
    method: "POST", headers: {}, body: JSON.stringify(body || {}) };
}
async function panelApi(path, body, opts) {
  opts = opts || {};
  const requests = [];
  const handler = opts.http || (() => ({ status: 200, headers: {}, body: "{}" }));
  const { result, store } = await runScenario({
    store: opts.store,
    request: panelRequest(path, body),
    http: (url, method, req) => {
      requests.push({ url, method, req });
      return handler(url, method, req);
    }
  });
  let payload = {};
  try { payload = JSON.parse(result.response.body); } catch (e) { /* ignore */ }
  return { payload, store, requests, result };
}
function jsonRes(obj, headers) {
  return { status: 200, headers: headers || {}, body: JSON.stringify(obj) };
}
function formOf(req) {
  return Object.fromEntries(new URLSearchParams(req.body || ""));
}
function pngB64(width, height) {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b.toString("base64");
}

/* 九游 mock 服务端：用测试 RSA 私钥解信封，再用同一 AES 密钥/IV 加密响应。 */
const ucKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 512 });
const ucSpkiB64 = ucKeyPair.publicKey.export({ type: "spki", format: "der" }).toString("base64");
function ucMock(services, seen) {
  return (url, method, req) => {
    const envelope = JSON.parse(req.body);
    const aesKey = crypto.privateDecrypt(
      { key: ucKeyPair.privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(envelope.k, "base64"));
    const iv = crypto.privateDecrypt(
      { key: ucKeyPair.privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(envelope.i, "base64"));
    const decipher = crypto.createDecipheriv("aes-128-cbc", aesKey, iv);
    const plain = JSON.parse(Buffer.concat([
      decipher.update(Buffer.from(envelope.d, "base64")), decipher.final()
    ]).toString("utf8"));
    seen.push({ url, envelope, plain, headers: req.headers });
    const biz = services[plain.service] ? services[plain.service](plain) :
      { state: { code: 1, msg: "ok" }, data: {} };
    const cipher = crypto.createCipheriv("aes-128-cbc", aesKey, iv);
    const d = Buffer.concat([cipher.update(JSON.stringify(biz), "utf8"), cipher.final()])
      .toString("base64");
    return jsonRes({ c: biz.state.code, d });
  };
}
function ucSeedStore() {
  return seedState({ devices: { uc_platform: {
    androidId: "0123456789abcdef", utdid: "0123456789abcdef01234567",
    csid: "11111111-2222-4333-8444-555555555555", firstInstallTime: 1700000000000,
    rsaVer: 1, rsaPubKeyB64: ucSpkiB64, werewolf: "", si: ""
  } } });
}

/* 233 mock：onlyId 固定，按协议派生加/解密键。 */
const M233_ONLY_ID = "0123456789abcdef";
function m233Keys() {
  let even = "", odd = "";
  for (let i = 0; i < M233_ONLY_ID.length; i++) {
    if (i % 2 === 0) even += M233_ONLY_ID[i]; else odd += M233_ONLY_ID[i];
  }
  return {
    enc: Buffer.from((even + "0000000000000000").slice(0, 16), "utf8"),
    dec: Buffer.from((odd.split("").reverse().join("") + "0000000000000000").slice(0, 16), "utf8")
  };
}
function m233DecryptRequest(body) {
  const decipher = crypto.createDecipheriv("aes-128-ecb", m233Keys().enc, null);
  return JSON.parse(Buffer.concat([
    decipher.update(Buffer.from(body, "base64")), decipher.final()
  ]).toString("utf8"));
}
function m233EncryptedRes(obj) {
  const cipher = crypto.createCipheriv("aes-128-ecb", m233Keys().dec, null);
  const body = Buffer.concat([cipher.update(JSON.stringify(obj), "utf8"), cipher.final()])
    .toString("base64");
  return { status: 200, headers: { "Ed-Version": "AO", "Content-Type": "text/plain" }, body };
}
function m233SeedStore(extra) {
  return seedState(Object.assign({
    devices: { m233: { onlyId: M233_ONLY_ID } }
  }, extra || {}));
}

(async function main() {
  console.log("== 加密工具向量 ==");
  // 通过面板脚本内部函数不可见，改用已知向量对脚本行为间接验证：
  // uni_sauth 签名校验通过即证明 HMAC-SHA256 实现正确（见下方改写测试）。

  console.log("== 面板首页 ==");
  {
    const { result } = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/", method: "GET", headers: {} } });
    const html = result.response && result.response.body || "";
    check("返回 200 HTML", result.response && result.response.status === 200 &&
      html.indexOf("<title>Sky Multi-Channel Login</title>") >= 0);
    check("暗色风格变量", html.indexOf("--bg:#000") >= 0 &&
      html.indexOf("--accent:#22c55e") >= 0);
    check("原版排版结构（无渠道服 seg）", html.indexOf('class="tiles"') >= 0 &&
      html.indexOf("第三方安卓渠道") >= 0 &&
      html.indexOf("当前生效") >= 0 &&
      html.indexOf("记住扫码账号") >= 0 &&
      html.indexOf("通用扫码登录免重复扫码") >= 0 &&
      html.indexOf("自检诊断") >= 0 && html.indexOf("自检修复向导") < 0 &&
      html.indexOf("data-seg") < 0 && html.indexOf('class="seg"') < 0);
    check("官服切换格与六游戏 tabs", html.indexOf("官服 iOS") >= 0 &&
      html.indexOf("官服安卓") >= 0 &&
      html.indexOf('data-official="ios"') >= 0 &&
      html.indexOf('data-official="official"') >= 0 &&
      html.indexOf('id="gameTabs"') >= 0 &&
      html.indexOf('class=\\"gamepill') >= 0 &&
      html.indexOf("data-game") >= 0);
    check("游戏栏上下两栏每行三个不横滑、窄屏名防溢出",
      html.indexOf(".gamerow{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px") >= 0 &&
      html.indexOf("overflow-x:auto") < 0 &&
      html.indexOf(".gamerow::-webkit-scrollbar") < 0 &&
      html.indexOf(".gname{overflow:hidden;text-overflow:ellipsis") >= 0 &&
      html.indexOf('class=\\"gname\\"') >= 0);
    check("右上角 GitHub 指向公开仓库且无 Bilibili 链接",
      html.indexOf('href="https://github.com/BeiSuYe/sky-multi-channel-login"') >= 0 &&
      html.indexOf("sky-multi-channel-login-private") < 0 &&
      html.indexOf("查看更新") >= 0 &&
      html.indexOf("bilibili.com") < 0 &&
      html.indexOf("Naptila/netease-android") < 0);
    check("瓷砖顺序照原版（4399/B站/华为/荣耀/VIVO/微信/QQ/九游/233）", (() => {
      const order = ['"4399com","4399"', '"bilibili_sdk","B站"', '"huawei","华为"',
        '"honor_sdk","荣耀"', '"nearme_vivo","VIVO"', '"myapp","微信","wechat"',
        '"myapp","QQ","qq"', '"uc_platform","九游"', '"m233","233乐园"'];
      const idx = order.map(x => html.indexOf(x));
      return idx.every((v, i) => v >= 0 && (i === 0 || v > idx[i - 1]));
    })());
    check("账号行启用与删除按钮（启用在×左边）",
      html.indexOf('data-enable=\\""+esc(a.id)') >= 0 &&
      html.indexOf('data-del=\\""+esc(a.id)') >= 0 &&
      html.indexOf('data-enable') < html.indexOf('data-del') &&
      html.indexOf('id=\\"acctSel\\"') < 0 &&
      html.indexOf("生效中") >= 0 &&
      html.indexOf('id="verifyBtn"') >= 0 &&
      html.indexOf('id="addBtn"') >= 0);
    const m = html.match(/<script>([\s\S]*)<\/script>/);
    let parseOk = false;
    try { new vm.Script(m[1]); parseOk = true; } catch (e) { parseOk = false; }
    check("面板页面 JS 可解析", parseOk);
    const qrSandbox = {};
    vm.createContext(qrSandbox);
    vm.runInContext(m[1].slice(m[1].indexOf("const RS_BLOCKS_L")), qrSandbox);
    const svg = qrSandbox.qrSvg("https://example.invalid/qr", 220);
    check("面板二维码 SVG 生成", svg.indexOf("<svg") === 0 &&
      svg.indexOf("<rect") > 0);
    // 长 URL 二维码：150/250/400/458 字节均生成成功，模块数随版本增长
    const qrCases = [[150, 53], [250, 65], [400, 77], [458, 81]];
    let qrLongOk = true, qrDetail = "";
    for (const [len, viewBox] of qrCases) {
      const text = ("https://example.invalid/hw-login?token=" +
        "a".repeat(len)).slice(0, len);
      try {
        const out = qrSandbox.qrSvg(text, 220);
        const vb = Number((out.match(/viewBox="0 0 (\d+)/) || [])[1]);
        if (vb !== viewBox || out.indexOf("<rect") < 0) {
          qrLongOk = false; qrDetail = len + "字节 viewBox=" + vb;
        }
      } catch (e) { qrLongOk = false; qrDetail = len + "字节抛错 " + e.message; }
    }
    check("二维码长 URL 生成（150/250/400/458 字节）", qrLongOk, qrDetail);
    let qrOverThrew = false;
    try { qrSandbox.qrSvg("a".repeat(459), 220); } catch (e) { qrOverThrew = true; }
    check("二维码超 458 字节明确抛错", qrOverThrew);
    check("打开游戏按钮与 scheme（按当前游戏动态）",
      html.indexOf('id="launchLabel"') >= 0 &&
      html.indexOf("打开游戏") >= 0 &&
      html.indexOf('id="openApp"') >= 0 &&
      html.indexOf('href="com.netease.mpay.2jfepsztqu7vc0fg://"') >= 0 &&
      html.indexOf('state.game.appScheme+"://"') >= 0);
    check("二维码关闭按钮与原文折叠兜底", html.indexOf('id="qrClose"') >= 0 &&
      html.indexOf('id="qrfold"') >= 0 &&
      html.indexOf("二维码生成失败，请用网页登录") >= 0 &&
      html.indexOf('$("qrtext").textContent=r.qrText') < 0);
    check("tile 点击只选中查看、不直接切换生效",
      html.indexOf('var nextChannel=el.getAttribute("data-tile");') >= 0 &&
      html.indexOf("viewChannel=nextChannel;viewEntry=nextEntry;viewPicked=true;viewAccountId=null;") >= 0 &&
      html.indexOf("enableAccount(viewChannel,pick.id)") < 0 &&
      html.indexOf('data-tile");setMode') < 0);
    check("瓷砖高亮跟随点选渠道、生效未选中不高亮、官服格选渠道时不高亮",
      html.indexOf('class=\\"tile"+((view&&(viewPicked||active))?" on":"")') >= 0 &&
      html.indexOf('(active?" on":"")+(view?" view":"")') < 0 &&
      html.indexOf('$("offIos").className="offcell"+(state.activeMode==="ios"?" on":"")') >= 0 &&
      html.indexOf('$("offAndroid").className="offcell"+(state.activeMode==="official"?" on":"")') >= 0 &&
      html.indexOf(".tile.view") < 0);
    check("未登录渠道提示当前选择请添加账号、有账号不显示",
      html.indexOf("当前选择 ") >= 0 &&
      html.indexOf(" 渠道，请添加账号") >= 0 &&
      html.indexOf('class=\\"selhint\\"') >= 0 &&
      html.indexOf("else html=") >= 0 &&
      html.indexOf("未保存账号，点右上角添加") < 0);
    check("顶部生效名恒跟随启用账号、不跟随查看渠道",
      html.indexOf('$("curmode").textContent="当前生效："+(isChannel?chanLabel(cur.id,curEntry)+"渠道":') >= 0 &&
      html.indexOf('sel?" · "+(sel.nick||sel.uid)') >= 0 &&
      html.indexOf("viewPicked&&viewChan") < 0 &&
      html.indexOf("viewPicked=false;clearLoginState();") >= 0);
    check("切渠道清登录会话二维码与官方页链接、异步结果防串渠道",
      html.indexOf("function clearLoginState(){stopPoll();") >= 0 &&
      html.indexOf('api("/api/login/cancel",{channel:loginChannel})') >= 0 &&
      html.indexOf('$("qrsvg").innerHTML="";$("qrtext").textContent="";') >= 0 &&
      html.indexOf('showLogin("");loginMsg("")') >= 0 &&
      html.indexOf("if(nextChannel!==viewChannel||nextEntry!==viewEntry||loginChannel!==nextChannel)clearLoginState();") >= 0 &&
      (html.match(/channel!==loginChannel/g) || []).length >= 2);
    check("各渠道登录方式入口随渠道切换",
      html.indexOf('huawei:[["qr","二维码登录"],["web","网页登录"]]') >= 0 &&
      html.indexOf('honor_sdk:[["qr","二维码登录"],["web","网页登录"]]') >= 0 &&
      html.indexOf('bilibili_sdk:[["qr","二维码登录"]]') >= 0 &&
      html.indexOf('nearme_vivo:[["qr","二维码登录"],["web","网页登录"]]') >= 0 &&
      html.indexOf('"4399com":[["web","网页登录"]]') >= 0 &&
      html.indexOf('uc_platform:[["sms","网页短信登录"]]') >= 0 &&
      html.indexOf('m233:[["sms","网页短信登录（滑块验证）"]]') >= 0 &&
      html.indexOf('"myapp:wechat":[["qr","微信二维码登录"]]') >= 0 &&
      html.indexOf('"myapp:qq":[["qr","QQ二维码登录"],["app","网页登录（一键授权）"]]') >= 0 &&
      html.indexOf("data-loginmethod") >= 0 &&
      html.indexOf("loginMethodsFor(viewChannel,viewEntry)") >= 0 &&
      html.indexOf('startLogin(viewChannel,viewEntry,el.getAttribute("data-loginmethod"))') >= 0);
    check("二维码等待态网页登录按钮在二维码正下方、B站微信单扫码有说明",
      html.indexOf('var wantQr=!loginMethod||loginMethod==="qr";') >= 0 &&
      html.indexOf('var wantUrl=!loginMethod||loginMethod==="web"||loginMethod==="app";') >= 0 &&
      html.indexOf("if(r.url)showLogin(") >= 0 &&
      html.indexOf('id="qrbox"') < html.indexOf('id="loginarea"') &&
      html.indexOf("function startLogin(channel,entry,method){") >= 0 &&
      html.indexOf("loginMethod=method||null") >= 0 &&
      html.indexOf("B站游戏渠道凭证只能扫码换取，官方无可用的网页账号登录") >= 0 &&
      html.indexOf("微信无账号密码网页登录，官方扫码页即二维码，只能扫码") >= 0 &&
      html.indexOf("loginNoteFor(viewChannel,viewEntry)") >= 0 &&
      html.indexOf('bilibili_sdk:[["qr","二维码登录"],["web"') < 0 &&
      html.indexOf('"myapp:wechat":[["qr","微信二维码登录"],["web"') < 0);
    check("多账号瓷砖副标显示账号数与生效昵称",
      html.indexOf('accts.length+"个账号"') >= 0 &&
      html.indexOf('"生效中"+(act') >= 0);
    check("点账号行只查看、点启用才生效且失败有提示",
      html.indexOf('document.querySelectorAll("[data-acctrow]")') >= 0 &&
      html.indexOf('viewAccountId=el.getAttribute("data-acctrow");render()') >= 0 &&
      html.indexOf('document.querySelectorAll("[data-enable]")') >= 0 &&
      html.indexOf("enableAccount(viewChannel,id)") >= 0 &&
      html.indexOf("acctSel.onclick") < 0 &&
      html.indexOf(".acctitem.on{border-color:var(--accent);background:var(--accent-bg)}") >= 0 &&
      html.indexOf("button.btn.enablebtn.on{background:#232323") >= 0 &&
      html.indexOf("button.btn.enablebtn{padding:5px 13px;background:var(--accent)") >= 0 &&
      html.indexOf('active?"已启用":"启用"') >= 0 &&
      html.indexOf('toast(r.error||"启用失败")') >= 0 &&
      html.indexOf('toast("启用失败，确认代理已开启后重试")') >= 0);
    // 假 DOM 实跑面板脚本：点瓷砖/账号行不生效，点启用才生效
    {
      const panelJs = html.match(/<script>([\s\S]*)<\/script>/)[1];
      const server = {
        version: "1.9.0", build: "1.9.0-r3", platform: "stash",
        activeGame: "ma75", activeMode: "ios",
        game: { id: "ma75", name: "光·遇", appScheme: "scheme-ma75" },
        games: [{ id: "ma75", name: "光·遇" }, { id: "g66", name: "明日之后" }],
        settings: { rememberQr: true }, bridge: null,
        channels: [
          { id: "ios", name: "官服 iOS", kind: "official", tested: true, accounts: [] },
          { id: "official", name: "官服安卓", kind: "official", tested: true, accounts: [] },
          { id: "huawei", name: "华为", kind: "channel", tested: true, accounts: [
            { id: "huawei:u1", uid: "u1", nick: "号一", selected: true, updatedAt: 1 },
            { id: "huawei:u2", uid: "u2", nick: "号二", selected: false, updatedAt: 2 }] },
          { id: "honor_sdk", name: "荣耀", kind: "channel", tested: false, accounts: [
            { id: "honor_sdk:u3", uid: "u3", nick: "荣耀号", selected: true, updatedAt: 3 }] }
        ]
      };
      const calls = [];
      const els = {};
      const mkEl = () => ({ style: {}, className: "", textContent: "",
        innerHTML: "", disabled: false, href: "", onclick: null,
        scrollIntoView() {} });
      let bound = {};
      const documentStub = {
        hidden: false,
        addEventListener() {},
        getElementById(id) { return els[id] || (els[id] = mkEl()); },
        querySelectorAll(sel) {
          const attr = sel.replace(/^\[|\]$/g, "");
          const src = ["gameTabs", "tiles", "channels"]
            .map(id => (els[id] && els[id].innerHTML) || "").join("\n");
          const out = [];
          for (const tag of src.match(/<[^>]+>/g) || []) {
            const m = tag.match(new RegExp(attr + '="([^"]*)"'));
            if (!m) continue;
            const entry = tag.match(/data-entry="([^"]*)"/);
            const el = mkEl();
            el.getAttribute = (n) => n === attr ? m[1]
              : n === "data-entry" ? (entry ? entry[1] : null) : null;
            out.push(el);
          }
          bound[attr] = out;
          return out;
        }
      };
      const sandbox = {
        console, setTimeout, clearTimeout, AbortController,
        location: { pathname: "/sky-multi-channel-login/" },
        document: documentStub,
        window: { addEventListener() {} },
        navigator: {},
        confirm: () => true,
        fetch(url, opt) {
          const body = opt && opt.body ? JSON.parse(opt.body) : {};
          calls.push({ url, body });
          if (url.includes("/api/account/select")) {
            server.activeMode = body.channel;
            for (const c of server.channels)
              for (const a of c.accounts)
                a.selected = c.id === body.channel && a.id === body.id;
          }
          const payload = JSON.parse(JSON.stringify(server));
          return Promise.resolve({ ok: true, json: () => Promise.resolve(payload) });
        }
      };
      sandbox.globalThis = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(panelJs, sandbox);
      const tick = () => new Promise(r => setTimeout(r, 10));
      await tick();
      const selects = () => calls.filter(c => c.url.includes("/api/account/select")).length;
      const find = (attr, val) =>
        (bound[attr] || []).filter(e => e.getAttribute(attr) === val)[0];
      check("面板初始顶部显示官服生效", els.curmode.textContent.includes("官服 iOS"));
      find("data-tile", "huawei").onclick();
      await tick();
      check("点渠道瓷砖只查看不生效",
        selects() === 0 && els.curmode.textContent.includes("官服 iOS") &&
        els.channels.innerHTML.includes("号一") &&
        els.channels.innerHTML.includes("号二"));
      find("data-acctrow", "huawei:u2").onclick({ target: {} });
      await tick();
      check("点账号行只查看不生效",
        selects() === 0 && els.curmode.textContent.includes("官服 iOS"));
      find("data-enable", "huawei:u2").onclick();
      await tick();
      const rowsHtml = els.channels.innerHTML;
      check("点启用才生效、行高亮按钮变暗已启用、顶部名跟随",
        selects() === 1 &&
        els.curmode.textContent.includes("华为渠道 · 号二") &&
        /acctitem on view" data-acctrow="huawei:u2"/.test(rowsHtml) &&
        /enablebtn on" data-enable="huawei:u2" disabled>已启用</.test(rowsHtml) &&
        /enablebtn" data-enable="huawei:u1">启用</.test(rowsHtml) &&
        !/acctitem on[^"]*" data-acctrow="huawei:u1"/.test(rowsHtml) &&
        !/enablebtn on" data-enable="huawei:u1"/.test(rowsHtml));
      find("data-enable", "huawei:u2").onclick();
      await tick();
      check("点已启用按钮不重复触发启用", selects() === 1);
      find("data-tile", "honor_sdk").onclick();
      await tick();
      check("启用后点其他渠道瓷砖不改变生效账号",
        selects() === 1 && els.curmode.textContent.includes("华为渠道 · 号二"));
      find("data-tile", "huawei").onclick();
      await tick();
      find("data-enable", "huawei:u1").onclick();
      await tick();
      check("多账号点哪个启用生效哪个",
        selects() === 2 &&
        els.curmode.textContent.includes("华为渠道 · 号一") &&
        /enablebtn on" data-enable="huawei:u1" disabled>已启用</.test(els.channels.innerHTML) &&
        /enablebtn" data-enable="huawei:u2">启用</.test(els.channels.innerHTML) &&
        !/enablebtn on" data-enable="huawei:u2"/.test(els.channels.innerHTML));
    }
    check("页脚生效说明与诊断折叠",
      html.indexOf("需在游戏内重新登录或重开游戏才会生效") >= 0 &&
      html.indexOf('class="diagdetails"') >= 0 &&
      html.indexOf("uuid 武装") >= 0 && html.indexOf("query 确认") >= 0 &&
      html.indexOf("uni_sauth 签名") >= 0);
    check("网页打开方式照原版：vivo/4399 同页、华为荣耀新标签、QQ scheme 同页",
      html.indexOf("else if(r.url){showLogin(") >= 0 &&
      html.indexOf("点按钮在官方页面登录，完成后自动回到本页") >= 0 &&
      html.indexOf('((r.url.indexOf("http")===0&&!r.urlSamePage)?" target=\\"_blank\\"":"")') >= 0 &&
      html.indexOf("urlSamePage") >= 0);
    check("添加账号按钮与登录入口文案",
      html.indexOf("+ 添加账号") >= 0 && html.indexOf("微信扫码") >= 0 &&
      html.indexOf("QQ扫码") >= 0 && html.indexOf("发验证码") >= 0);
    check("切模式无系统通知、登录成功通知保留",
      SCRIPT.indexOf("当前模式：") < 0 &&
      SCRIPT.indexOf('"已保存" + adapter.name') >= 0);
  }
  {
    // 1.6.8 退路入口已删：mgbsdk 面板路径与 .com 入口不再返回面板
    for (const u of ["https://mgbsdk.matrix.netease.com/sky-multi-channel-login",
        "https://mgbsdk.matrix.netease.com/netease-panel",
        "https://mgbsdk.matrix.netease.com/sky-multi-channel-login/api/status",
        "https://sky-multi-channel-login.com/",
        "https://sky-multi-channel-login.com/api/status"]) {
      const { result } = await runScenario({ request: {
        url: u, method: "GET", headers: {} } });
      check("退路入口不再匹配面板 " + u,
        Object.keys(result).length === 0);
    }
  }

  console.log("== 状态接口 ==");
  {
    const { result } = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/api/status",
      method: "GET", headers: {} } });
    const payload = JSON.parse(result.response.body);
    check("状态 ok 且含 10 个模式", payload.ok && payload.channels.length === 10);
    check("渠道 tested 内部字段（华为已真机跑通，面板不显示）", payload.channels
      .filter(c => c.kind === "channel" && c.id !== "huawei")
      .every(c => c.tested === false) &&
      payload.channels.find(c => c.id === "huawei").tested === true);
    check("不回传 token", result.response.body.indexOf("serviceToken") < 0);
  }

  console.log("== 模式切换 ==");
  {
    const { result, store } = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/api/mode", method: "POST",
      headers: {}, body: JSON.stringify({ mode: "huawei" }) } });
    const payload = JSON.parse(result.response.body);
    check("切换到华为", payload.activeMode === "huawei");
    check("状态已持久化",
      JSON.parse(store.sky_multi_channel_login).activeMode === "huawei");
  }

  console.log("== uni_sauth 官服 ==");
  {
    const { result } = await runScenario({
      store: seedState({ activeMode: "ios" }),
      request: uniSauthRequest(Object.assign({}, baseBody,
        { login_channel: "huawei", app_channel: "huawei" })) });
    check("iOS 官服纯透传（残留渠道声明也不改）", !result.body && !result.headers);
  }
  {
    const { result, store } = await runScenario({
      store: seedState({ activeMode: "official" }),
      request: uniSauthRequest(baseBody) });
    const body = JSON.parse(result.body);
    check("安卓官服只改 platform", body.platform === "ad" &&
      body.app_channel === "app_store" &&
      body.source_app_channel === "app_store" &&
      body.source_platform === "ios" && body.login_channel === "netease");
    const ts = result.headers["X-Gas-Timestamp"];
    const nonce = result.headers["X-Gas-Nonce"];
    const expect = crypto.createHmac("sha256", SIGN_KEY)
      .update("POST/ma75/sdk/uni_sauth" + result.body + "\n" + ts + "\n" + nonce)
      .digest("hex");
    check("改写后签名复算正确", result.headers["X-Client-Sign"] === expect);
    check("改写后 X-Gas-Timestamp 保留原值（对齐原版）",
      ts === "1700000000");
    check("无 Content-Length 时不新增（原版）", !("Content-Length" in result.headers));

    // official 响应回填（渠道 netease，ma75 不回填 PLATFORM/PAY_CHANNEL）
    const loginJson = Buffer.from(JSON.stringify({
      sdkuid: "netease-uid", username: "official@163.com",
      props: { login_channel: "stale", PLATFORM: "ios" } })).toString("base64");
    const r2 = await runScenario({ store,
      request: uniSauthRequest(baseBody),
      response: { status: 200, headers: { "Content-Length": "1" },
        body: JSON.stringify({ code: 200, unisdk_login_json: loginJson }) } });
    check("uni_sauth response 只回 body", Object.keys(r2.result).join() === "body");
    const decoded = JSON.parse(Buffer.from(
      JSON.parse(r2.result.body).unisdk_login_json, "base64").toString());
    const seed = JSON.parse(decoded.props.SAUTH_JSON);
    check("official 只回填 SAUTH_JSON（原版）",
      decoded.props.login_channel === "stale" && decoded.props.PLATFORM === "ios" &&
      !("LOGIN_CHANNEL" in decoded.props) && !("SAUTH_STR" in decoded.props) &&
      !("FULL_UIN" in decoded.props));
    check("official SAUTH_JSON 无 sdk_udid/hostid/sdklog",
      seed.platform === "ad" && !("sdk_udid" in seed) &&
      !("hostid" in seed) && !("sdklog" in seed));
  }
  {
    const { result } = await runScenario({
      store: seedState({ activeMode: "official" }),
      request: uniSauthRequest(Object.assign({}, baseBody,
        { login_channel: "huawei" })) });
    check("official 真扫第三方 payload 改写渠道声明", !!result.body &&
      JSON.parse(result.body).login_channel === "huawei" &&
      JSON.parse(result.body).platform === "ad");
  }
  {
    const { result } = await runScenario({
      store: seedState({ activeMode: "official" }),
      request: uniSauthRequest(baseBody, { sign: "deadbeef" }) });
    check("原签名不符透传兜底", !result.body);
  }
  {
    // 带 ?query 的单一签名形态 + ts/nonce 缺失后缀为空串
    const { result } = await runScenario({
      store: seedState({ activeMode: "official" }),
      request: uniSauthRequest(baseBody, { query: "a=1&b=2", omitTsNonce: true }) });
    check("query 签名形态与缺 ts/nonce 校验通过",
      !!result.body && JSON.parse(result.body).platform === "ad");
  }

  console.log("== uni_sauth 渠道改写（华为全链） ==");
  {
    const store = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1", nick: "华为昵称",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:user-1" } });
    const hwBody = Object.assign({}, baseBody, {
      udid: "udid-1", channel_gameid: "cg-1", hostid: "host-1", sdklog: "log-1",
      sdk_ext_info: JSON.stringify({ app_channel: "app_store", cp: "i", keep: 1 }) });
    const { result, store: after } = await runScenario({
      store, request: uniSauthRequest(hwBody) });
    const body = JSON.parse(result.body || "{}");
    const ext = JSON.parse(body.sdk_ext_info || "{}");
    check("华为声明改写", body.platform === "ad" &&
      body.login_channel === "huawei" && body.app_channel === "huawei" &&
      body.source_app_channel === "huawei" && body.source_platform === "ad" &&
      body.sdkuid === "player-1" && body.sessionid === "sign-1",
      JSON.stringify(body));
    check("渠道模式删 channel_gameid 并改 sdk_ext_info",
      !("channel_gameid" in body) && ext.app_channel === "huawei" &&
      ext.cp === "a" && ext.keep === 1);
    check("无 Content-Length 时不新增（华为）", !("Content-Length" in result.headers));
    const plan = (JSON.parse(after.sky_multi_channel_login_plan_ma75 || "{}").plans || [])[0] || {};
    check("plan 携带完整改写后 payload",
      plan.payload && plan.payload.login_channel === "huawei" &&
      plan.payload.sdkuid === "player-1" && plan.strictUrlEncodeValues === true);

    // 响应回填：props 含大小写变体旧键
    const loginJson = Buffer.from(JSON.stringify({
      sdkuid: "player-1", username: "hw-user@example.com",
      props: { Login_Channel: "stale", session: "stale", PLATFORM: "ios" }
    })).toString("base64");
    const r2 = await runScenario({ store: after,
      request: uniSauthRequest(hwBody),
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 200, unisdk_login_json: loginJson }) } });
    const decoded = JSON.parse(Buffer.from(
      JSON.parse(r2.result.body).unisdk_login_json, "base64").toString());
    const props = decoded.props;
    const seed = JSON.parse(props.SAUTH_JSON);
    check("华为 props 回填", props.LOGIN_CHANNEL === "huawei" &&
      props.APP_CHANNEL === "huawei" && props.SOURCE_APP_CHANNEL === "huawei" &&
      props.SOURCE_PLATFORM === "ad" && props.UID === "player-1" &&
      props.UIN === "player-1" && props.CHANNEL_UID === "player-1" &&
      props.SDK_CHANNEL_ID === "huawei" && props.SESSION === "sign-1" &&
      props.EXT_ACCESS_TOKEN === "" && props.EXT_ACCOUNT_ID === "" &&
      props.FULL_UIN === "hw-user@example.com" &&
      !("Login_Channel" in props) && !("session" in props) &&
      props.PLATFORM === "ios" && !("PAY_CHANNEL" in props));
    check("华为 SAUTH_JSON seed 构成", seed.platform === "ad" &&
      seed.login_channel === "huawei" && seed.sdk_udid === "udid-1" &&
      typeof seed.realname === "string" &&
      !("hostid" in seed) && !("sdklog" in seed) &&
      !("channel_gameid" in seed));
    check("华为 SAUTH_STR 严格编码且 username 换响应值",
      props.SAUTH_STR.includes("username=hw-user%40example.com") &&
      props.SAUTH_STR.includes("realname=%7B") &&
      props.SAUTH_STR.includes("sdk_udid=udid-1") &&
      !props.SAUTH_STR.includes("hostid="));
    const diag = JSON.parse(r2.store.sky_multi_channel_login_diag);
    check("诊断记录 uni_sauth 签名与回填",
      diag.uniSauthSign === "ok" && diag.uniSauthBackfill === "ok" &&
      diag.httpStatus === 200 && diag.gameId === "ma75");
  }
  {
    // r4 间歇修复1：华为续期首次失败自动重试 prepare，不透传桥身份请求
    const store = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1", nick: "测试",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:user-1" } });
    let silentCalls = 0;
    const { result, store: after } = await runScenario({
      store, request: uniSauthRequest(baseBody),
      http: (url) => {
        if (url.includes("silent_token")) {
          silentCalls++;
          if (silentCalls === 1) return { status: 500, headers: {},
            body: JSON.stringify({ error: "transient" }) };
        }
        return { status: 200, headers: {}, body: supersetBody(url) };
      } });
    check("华为 prepare 失败不整轮重试透传（对齐原版）",
      silentCalls === 1 && !result.body);
    const diag = JSON.parse(after.sky_multi_channel_login_diag);
    check("诊断记录 prepare 尝试次数与 uni_sauth 次数",
      diag.uniSauthPrepareAttempts === 1 && diag.uniSauthCount === 1 &&
      typeof diag.uniSauthPrepareMs === "number");
  }
  {
    // r4 间歇修复2：连发两次 uni_sauth，plan FIFO 不串话；透传不清 plan
    const store = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1", nick: "测试",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:user-1" } });
    let signCalls = 0;
    const http = (url) => {
      const body = JSON.parse(supersetBody(url));
      if (url.includes("gbClientApi")) {
        signCalls++;
        body.gameAuthSign = "sign-" + signCalls;
        body.playerId = "player-" + signCalls;
      }
      return { status: 200, headers: {}, body: JSON.stringify(body) };
    };
    const shared = Object.assign({}, store);
    await runScenario({ sharedStore: shared,
      request: uniSauthRequest(baseBody), http });
    await runScenario({ sharedStore: shared,
      request: uniSauthRequest(baseBody), http });
    const plans = JSON.parse(shared.sky_multi_channel_login_plan_ma75).plans;
    check("两次改写 plan 队列保留两条", plans.length === 2 &&
      plans[0].sessionToken === "sign-1" && plans[1].sessionToken === "sign-2");
    await runScenario({ sharedStore: shared,
      request: uniSauthRequest(baseBody, { sign: "deadbeef" }), http });
    check("透传不清 plan 队列",
      JSON.parse(shared.sky_multi_channel_login_plan_ma75).plans.length === 2);
    const mkResp = (uid) => ({ status: 200, headers: {},
      body: JSON.stringify({ code: 200, unisdk_login_json: Buffer.from(
        JSON.stringify({ sdkuid: uid, username: "u@x", props: {} })
      ).toString("base64") }) });
    const r1 = await runScenario({ sharedStore: shared,
      request: uniSauthRequest(baseBody), response: mkResp("player-1"), http });
    const p1 = JSON.parse(Buffer.from(JSON.parse(r1.result.body)
      .unisdk_login_json, "base64").toString()).props;
    const r2 = await runScenario({ sharedStore: shared,
      request: uniSauthRequest(baseBody), response: mkResp("player-2"), http });
    const p2 = JSON.parse(Buffer.from(JSON.parse(r2.result.body)
      .unisdk_login_json, "base64").toString()).props;
    check("两次响应按 FIFO 回填各自 SESSION 不串话",
      p1.SESSION === "sign-1" && p2.SESSION === "sign-2");
  }
  {
    // sdk_ext_info 解析失败删整字段；响应 code 非 200 不回填
    const store = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1", nick: "测试",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:user-1" } });
    const badExt = Object.assign({}, baseBody, { sdk_ext_info: "{not-json" });
    const { result, store: after } = await runScenario({
      store, request: uniSauthRequest(badExt) });
    check("sdk_ext_info 解析失败删字段",
      !("sdk_ext_info" in JSON.parse(result.body || "{}")));
    const loginJson = Buffer.from(JSON.stringify({
      sdkuid: "player-1", props: {} })).toString("base64");
    const r2 = await runScenario({ store: after,
      request: uniSauthRequest(badExt),
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 500, unisdk_login_json: loginJson }) } });
    check("响应 code 非 200 透传不回填", !r2.result.body);
  }
  {
    const { result } = await runScenario({
      store: seedState({ activeMode: "huawei" }),
      request: uniSauthRequest(baseBody) });
    check("渠道无账号透传兜底", !result.body);
  }

  console.log("== 各渠道登录启动与完成（渠道定制 mock） ==");
  // 华为
  {
    const http = (url) => {
      if (url.includes("/DimensionalCode/getqrInfo")) return jsonRes({
        qrToken: "hw-qr-token", content: "https://example.invalid/hw-login", qrCode: "hw-qr" },
        { "Set-Cookie": "hw=1; Path=/" });
      if (url.includes("/DimensionalCode/async")) return jsonRes({
        resultCode: "0", userID: "hw-user", userAccount: "hw@example.invalid",
        accountType: "0", siteID: "1", code: "hw-code" });
      if (url.includes("/loginByQrCode")) return { status: 200, headers: {},
        body: "<LoginByQrCodeResp><serviceToken>hw-service-token-1234567890</serviceToken>" +
          "<nickName>华为测试</nickName></LoginByQrCodeResp>" };
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "huawei" }, { http });
    check("华为 start 返回二维码与网页登录 URL", started.payload.ok &&
      started.payload.qrText === "https://example.invalid/hw-login" &&
      started.payload.url === started.payload.qrText);
    const polled = await panelApi("/api/login/poll",
      { channel: "huawei", session: started.payload.session },
      { http, store: started.store });
    check("华为 poll 保存账号", polled.payload.ok && polled.payload.status === "done");
  }
  // 荣耀
  {
    const http = (url, method, req) => {
      if (url.includes("hnid-drcn.cloud.hihonor.com/DimensionalCode/getqrInfo")) return jsonRes({
        qrToken: "honor-qr-token",
        content: "https://example.invalid/honor?qRCode=honor-qr&qrSiteID=1" },
        { "Set-Cookie": "honor=1; Path=/" });
      if (url.includes("/DimensionalCode/async")) return jsonRes({
        resultCode: "0", userID: "honor-user", userAccount: "honor@example.invalid",
        accountType: "0", siteID: "1", code: "honor-code", riskToken: "risk-1" });
      if (url.includes("/loginByQrCode")) return { status: 200, headers: {},
        body: "<Resp><serviceToken>honor-service-token-1234567890</serviceToken>" +
          "<userID>honor-user</userID><nickName>荣耀测试</nickName></Resp>" };
      if (url.includes("/oauth2/v3/silent_token")) {
        const form = formOf(req);
        const expect = "honor-service-token-".slice(0, 20) +
          crypto.createHash("sha256")
            .update("honor-service-token-1234567890:com.netease.sky.honor").digest("hex");
        check("荣耀 silent_token 变换正确", form.service_token === expect &&
          form.client_id === "104450825" && req.headers.Authorization === undefined);
        return jsonRes({ code: "honor-oauth-code" });
      }
      if (url.includes("/aggregate/login")) return jsonRes({
        errorCode: 0,
        loginData: { errorCode: 0, data: {
          unionToken: { openId: "honor-open", token: "honor-union-token" },
          displayName: "荣耀聚合昵称" } } });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "honor_sdk" }, { http });
    check("荣耀 start 返回二维码与网页登录 URL", started.payload.ok &&
      started.payload.qrText.includes("qRCode=honor-qr") &&
      started.payload.session.pending === true &&
      JSON.parse(started.store.sky_multi_channel_login)
        .pendingLogin.honor_sdk.qrCode === "honor-qr");
    const polled = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: started.payload.session },
      { http, store: started.store });
    const saved = JSON.parse(polled.store.sky_multi_channel_login)
      .accounts.honor_sdk[0];
    check("荣耀 poll 聚合登录并保存 unionToken", polled.payload.status === "done" &&
      saved.cred.unionToken.openId === "honor-open" && saved.nick === "荣耀聚合昵称");
  }
  // v2.1.6 同步：华为扫码状态 + 完成标记 60 秒重复 poll
  {
    let scanCode = "103000202";
    const http = (url) => {
      if (url.includes("/DimensionalCode/getqrInfo")) return jsonRes({
        qrToken: "hw-qr-token2", content: "https://example.invalid/hw2", qrCode: "hw-qr2" });
      if (url.includes("/DimensionalCode/async")) return jsonRes({ resultCode: scanCode });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "huawei" }, { http });
    const scanned = await panelApi("/api/login/poll",
      { channel: "huawei", session: started.payload.session },
      { http, store: started.store });
    check("华为已扫码状态 103000202", scanned.payload.status === "waiting" &&
      scanned.payload.message.includes("已扫码"));
    scanCode = "103000201";
    const expired = await panelApi("/api/login/poll",
      { channel: "huawei", session: started.payload.session },
      { http, store: scanned.store });
    check("华为二维码过期状态 103000201", expired.payload.status === "expired");
  }
  {
    const http = (url) => {
      if (url.includes("/DimensionalCode/getqrInfo")) return jsonRes({
        qrToken: "hw-qr-token3", content: "https://example.invalid/hw3", qrCode: "hw-qr3" });
      if (url.includes("/DimensionalCode/async")) return jsonRes({
        resultCode: "0", userID: "hw-user3", userAccount: "hw3@example.invalid",
        accountType: "0", siteID: "1", code: "hw-code3" });
      if (url.includes("/loginByQrCode")) return { status: 200, headers: {},
        body: "<LoginByQrCodeResp><serviceToken>hw-service-token-0987654321</serviceToken>" +
          "<nickName>华为测试三</nickName></LoginByQrCodeResp>" };
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "huawei" }, { http });
    const polled = await panelApi("/api/login/poll",
      { channel: "huawei", session: started.payload.session },
      { http, store: started.store });
    const again = await panelApi("/api/login/poll",
      { channel: "huawei", session: started.payload.session },
      { http: () => { throw new Error("done-cache 不应再发网络请求"); },
        store: polled.store });
    check("华为完成标记 60 秒内重复 poll 直接 done",
      polled.payload.status === "done" && again.payload.status === "done" &&
      again.payload.account.nick === "华为测试三" && !!again.payload.payload);
  }
  // vivo
  {
    const started = await panelApi("/api/login/start", { channel: "nearme_vivo" });
    check("vivo start 返回官方登录 URL", started.payload.ok &&
      started.payload.url ===
        "https://passport.vivo.com.cn/#/login?client_id=67&redirect_uri=" +
        "https%3A%2F%2Fjoint.vivo.com.cn%2Fgame-subaccount-login%3Ffrom%3Dlogin&cha=1");
    const http = (url, method, req) => {
      if (url.includes("/h5/union/get")) {
        check("vivo union/get 带 gamePackage", url.includes("gamePackage=com.netease.sky.vivo"));
        return jsonRes({ code: 0, data: { openId: "vivo-main", nickName: "主号",
          subAccounts: [{ subOpenId: "vivo-sub-1", nickName: "小号1" },
            { subOpenId: "vivo-sub-2", nickName: "小号2" }] } },
          { "Set-Cookie": "vivo=2; Path=/" });
      }
      if (url.includes("/h5/union/use")) {
        const form = formOf(req);
        check("vivo union/use 参数", form.noLoading === "true" &&
          form.gamePackage === "com.netease.sky.vivo" && !!form.subOpenId);
        return jsonRes({ code: 0, data: "vivo-open-token-" + form.subOpenId });
      }
      return jsonRes({});
    };
    const polled = await panelApi("/api/login/poll", {
      channel: "nearme_vivo",
      session: { captured: { cookie: "vivo=1", openid: "vivo-main" } }
    }, { http, store: started.store });
    const saved = JSON.parse(polled.store.sky_multi_channel_login)
      .accounts.nearme_vivo[0];
    check("vivo poll 保存小号与 openToken", polled.payload.status === "done" &&
      saved.cred.subOpenId === "vivo-sub-1" &&
      saved.cred.openToken === "vivo-open-token-vivo-sub-1" &&
      saved.cred.subAccounts.length === 2);
    const switched = await panelApi("/api/account/subselect",
      { channel: "nearme_vivo", subOpenId: "vivo-sub-2" },
      { http, store: polled.store });
    const afterSwitch = JSON.parse(switched.store.sky_multi_channel_login)
      .accounts.nearme_vivo[0];
    check("vivo 面板切换小号", switched.payload.ok &&
      afterSwitch.cred.subOpenId === "vivo-sub-2" && afterSwitch.uid === "vivo-main");
  }
  // B站
  {
    const http = (url) => {
      if (url.includes("/qrcode/login/generate")) return jsonRes({
        code: 0, ticket: "bili-ticket", redirect_url: "https://example.invalid/bili",
        game_base_id: "833" });
      if (url.includes("/qrcode/login/status/poll")) return jsonRes({
        code: 0, uid: "bili-uid", access_key: "bili-access", uname: "B站测试" });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "bilibili_sdk" }, { http });
    check("B站 start 返回拼装二维码", started.payload.ok &&
      started.payload.qrText.includes("ticket=bili-ticket") &&
      started.payload.qrText.includes("fromNative=false&id=833"));
    const polled = await panelApi("/api/login/poll",
      { channel: "bilibili_sdk", session: started.payload.session },
      { http, store: started.store });
    check("B站 poll 保存账号", polled.payload.status === "done");
  }
  // 4399
  {
    const http = (url) => {
      if (url.includes("openapiv2/oauth.html")) return jsonRes({
        code: "607", result: { login_url: "https://example.invalid/4399-login" } });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "4399com" }, { http });
    check("4399 start 返回登录 URL", started.payload.ok &&
      started.payload.url === "https://example.invalid/4399-login");
    const polled = await panelApi("/api/login/poll", {
      channel: "4399com",
      session: { captured: { uid: "4399-uid", state: "4399-state",
        access_token: "4399-access", refresh_token: "4399-refresh", nick: "4399测试" } }
    }, { http, store: started.store });
    check("4399 回调 poll 保存账号", polled.payload.status === "done");
  }
  // 应用宝微信
  {
    const http = (url) => {
      if (url.includes("ysdk.qq.com/auth/wx_scan_code_login")) {
        const q = Object.fromEntries(new URL(url).searchParams);
        check("微信 YSDK 申请带 sig/timestamp", !!q.sig && !!q.timestamp &&
          q.loginplatform === "2" && !q.offerid);
        return jsonRes({ ret: 0, msg: "ok", appid: "wx365db603f56bf4da",
          bundleid: "com.netease.sky", scope: "snsapi_userinfo", state: "wx-state" });
      }
      if (url.includes("open.weixin.qq.com/connect/sdk/qrconnect")) return jsonRes({
        uuid: "wx-uuid", qrcode: { qrcodebase64: pngB64(200, 200) } });
      if (url.includes("long.open.weixin.qq.com")) return jsonRes({
        wx_errcode: 405, wx_code: "wx-code" });
      if (url.includes("ysdk.qq.com/auth/wx_verify_code")) return jsonRes({
        ret: 0, openid: "wx-open", atk: "wx-atk", rtk: "wx-rtk",
        pf: "wx-pf", pfKey: "wx-pfkey", atk_expire: 7200 });
      if (url.includes("api.weixin.qq.com/sns/userinfo")) return jsonRes({ nickname: "微信测试" });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start",
      { channel: "myapp", entry: "wechat" }, { http });
    check("微信 start 返回二维码图片", started.payload.ok &&
      started.payload.qrImage.startsWith("data:image/png;base64,"));
    const polled = await panelApi("/api/login/poll",
      { channel: "myapp", session: started.payload.session },
      { http, store: started.store });
    const saved = JSON.parse(polled.store.sky_multi_channel_login).accounts.myapp[0];
    check("微信 poll 保存 pfKey 凭证", polled.payload.status === "done" &&
      saved.cred.pfkey === "wx-pfkey" && saved.nick === "微信测试");
  }
  // 应用宝 QQ
  {
    const http = (url, method, req) => {
      if (url.includes("openmobile.qq.com/oauth2.0/m_authorize")) return {
        status: 200, headers: { "Set-Cookie": "m=1; Path=/" },
        body: "var src = 'https\\x3A\\x2F\\x2Fxui.ptlogin2.qq.com\\x2Fcgi-bin\\x2Fxlogin\\x3Fappid\\x3D716027609\\x26pt_3rd_aid\\x3D1109425751';" };
      if (url.includes("xui.ptlogin2.qq.com")) return { status: 200, headers: {},
        body: "ptui_version=encodeURIComponent(\"22081214\")" };
      if (url.includes("ssl.ptlogin2.qq.com/ptqrshow")) return { status: 200,
        headers: { "Set-Cookie": "qrsig=qq-sig; Path=/" },
        body: 'ptui_qrcode_CB({"em":"","qrcode":"https://example.invalid/qq-qr"})' };
      if (url.includes("ssl.ptlogin2.qq.com/ptqrlogin")) return { status: 200, headers: {},
        body: "ptuiCB('0','0','https://example.invalid/jump','','登录成功','QQ昵称')" };
      if (url === "https://example.invalid/jump") return { status: 302, body: "",
        headers: { Location: "auth://tauth.qq.com/?code=qq-code&pf=qq-pf&pfkey=qq-pfkey" } };
      if (url.includes("ysdk.qq.com/cmd/QQCodeLogin")) {
        const sec = req.headers["Auth-Request-Time"];
        const plain = "POST\n/cmd/QQCodeLogin\njson\nysdk\n" + sec + "\n" + req.body;
        const expect = crypto.createHmac("sha256", "yyb@cloud_game:CQ8FA#")
          .update(plain).digest("base64");
        check("QQCodeLogin 签名头正确", req.headers["Auth-Secret-Digest"] === expect &&
          req.headers["Content-Type"] === "json");
        return jsonRes({ code: 0, data: { ret: 0, openID: "qq-open",
          accessToken: "qq-atk", refreshToken: "qq-rtk", expiresIn: 5184000 } });
      }
      if (url.includes("graph.qq.com/user/get_user_info")) return jsonRes({ nickname: "QQ测试" });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start",
      { channel: "myapp", entry: "qq" }, { http });
    check("QQ start 返回二维码与一键授权（var src JS 转义已解）", started.payload.ok &&
      started.payload.qrText === "https://example.invalid/qq-qr" &&
      started.payload.url === "wtloginmqq3://ptlogin/qlogin?qrcode=" +
        encodeURIComponent("https://example.invalid/qq-qr") &&
      JSON.parse(started.store.sky_multi_channel_login)
        .pendingLogin.myapp.xloginUrl ===
        "https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=716027609&pt_3rd_aid=1109425751");
    const polled = await panelApi("/api/login/poll",
      { channel: "myapp", session: started.payload.session },
      { http, store: started.store });
    const saved = JSON.parse(polled.store.sky_multi_channel_login).accounts.myapp[0];
    check("QQ poll 保存账号与 pf/pfkey", polled.payload.status === "done" &&
      saved.cred.openid === "qq-open" && saved.cred.pfkey === "qq-pfkey");
  }
  // 应用宝 QQ 失败分支：ptqrshow 无 qrsig 时错误细化
  {
    const http = (url) => {
      if (url.includes("openmobile.qq.com/oauth2.0/m_authorize")) return {
        status: 200, headers: {},
        body: "var src = 'https\\x3A\\x2F\\x2Fxui.ptlogin2.qq.com\\x2Fcgi-bin\\x2Fxlogin\\x3Fappid\\x3D716027609';" };
      if (url.includes("xui.ptlogin2.qq.com")) return { status: 200, headers: {}, body: "" };
      if (url.includes("ssl.ptlogin2.qq.com/ptqrshow")) return { status: 200, headers: {},
        body: 'ptui_qrcode_CB({"em":"系统繁忙","qrcode":"https://example.invalid/qq-qr"})' };
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start",
      { channel: "myapp", entry: "qq" }, { http });
    check("QQ 无 qrsig 错误细化含原因与 HTTP",
      !started.payload.ok && started.payload.error.includes("未拿到 qrsig") &&
      started.payload.error.includes("HTTP 200"));
  }
  // 九游
  {
    const seen = [];
    const http = ucMock({
      "system.getSecurityKey": () => ({ state: { code: 1, msg: "ok" },
        data: { securityKey: "1|" + ucSpkiB64, device: "werewolf-1" } }),
      "si.apply": () => ({ state: { code: 1, msg: "ok" }, data: { si: "si-1" } }),
      "unifiedAccount.sendSmsCode": (plain) => {
        check("九游发短信字段", plain.data.mobile === "13800000000" &&
          plain.data.countryCode === "86" && plain.game.gameId === 918836 &&
          plain.client.si === "si-1");
        return { state: { code: 1, msg: "ok" }, data: {} };
      },
      "unifiedAccount.loginBySmsCode": (plain) => {
        if (!plain.data.accountId) return { state: { code: 214, msg: "multi" },
          data: { serviceTicket: "ticket-1", mobile: "13800000000",
            accountList: [{ accountId: "uc-1", description: "九游一" },
              { accountId: "uc-2", accountRemark: "九游二" }] } };
        check("九游多账号回提字段", plain.data.serviceTicket === "ticket-1" &&
          plain.data.loginType === 1);
        return { state: { code: 1, msg: "ok" }, data: {
          sid: "uc-sid", accountId: plain.data.accountId,
          refreshToken: "uc-refresh", timeout: 3600, mobile: "13800000000" } };
      }
    }, seen);
    const sent = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "send", phone: "13800000000" },
      { http, store: ucSeedStore() });
    check("九游 start 发短信成功", sent.payload.ok && sent.payload.kind === "sms");
    check("九游信封形态", seen.length >= 3 && seen.every(x =>
      x.envelope.k && x.envelope.i && x.envelope.d && x.envelope.v === 1 &&
      x.url.includes("?ver=0&df=adat&os=android")));
    const logged = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "login", phone: "13800000000", smsCode: "123456" },
      { http, store: sent.store });
    const ucSaved = JSON.parse(logged.store.sky_multi_channel_login)
      .accounts.uc_platform[0];
    check("九游 214 自动选号登录保存（主键 passportKey）",
      logged.payload.status === "done" && ucSaved.uid === "13800000000" &&
      ucSaved.id === "uc_platform:13800000000" &&
      ucSaved.cred.accountId === "uc-1" &&
      ucSaved.cred.serviceTicket === "ticket-1" &&
      ucSaved.cred.subAccounts.length === 2);
  }
  // 233乐园
  {
    const seen = [];
    const http = (url, method, req) => {
      seen.push({ url, req });
      if (url.includes("/verification/captcha/create")) {
        const plain = m233DecryptRequest(req.body);
        check("233 滑块出图字段", plain.bizCode === "ly_login_1wd65k6j" &&
          plain.type === "blockPuzzle" && req.headers["Ed-Version"] === "AO");
        return m233EncryptedRes({ code: 200, message: "ok", data: {
          token: "cap-token", image: pngB64(310, 155),
          param: { blockImage: pngB64(47, 155) } } });
      }
      if (url.includes("/verification/captcha/verify")) {
        const plain = m233DecryptRequest(req.body);
        const points = JSON.parse(plain.points);
        check("233 滑块校验坐标", plain.token === "cap-token" &&
          points.x === 131.5 && points.y === 5);
        return m233EncryptedRes({ code: 200, data: { verificationToken: "verify-token" } });
      }
      if (url.includes("/auth/v1/sms/phone/login/with/length")) {
        const body = JSON.parse(req.body);
        if (!body.verificationToken) return jsonRes({ code: 151000, message: "need captcha", data: {} });
        check("233 发短信字段", body.phoneNumber === "13800000000" &&
          body.verificationToken === "verify-token");
        return jsonRes({ code: 200, data: { success: true, length: 6 } });
      }
      if (url.includes("/auth/v1/phone/login")) {
        const body = JSON.parse(req.body);
        check("233 登录字段", body.phoneCode === "123456" && body.enableDoubleToken === true);
        return jsonRes({ code: 200, data: {
          accessToken: "233-access", refreshToken: "233-refresh",
          accessTokenExpire: Math.floor(Date.now() / 1000) + 3600,
          myInfo: { nickname: "233测试" } } });
      }
      if (url.includes("sso.233lyly.com/sso/sdk/empower/v2/check")) {
        check("233 SSO check 头与体", req.headers.appKey === "168061442297" &&
          JSON.parse(req.body).selfPkgName === "com.netease.sky.meta");
        return jsonRes({ code: 200, data: { tempToken: "temp-token" } });
      }
      if (url.includes("sso.233lyly.com/sso/sdk/empower/v2/auth/token")) {
        const body = JSON.parse(req.body);
        check("233 SSO auth/token 字段", body.tempToken === "temp-token" &&
          body.userAuthToken === "233-access");
        return jsonRes({ code: 200, data: { authToken: "auth-token" } });
      }
      if (url.includes("combine.233lyly.com/combine/auth/v2/account/sso/check")) {
        const plain = m233DecryptRequest(req.body);
        check("233 combine sso/check 加密体", plain.authToken === "auth-token" &&
          req.headers.appKey === "168061442297");
        return m233EncryptedRes({ code: 200, data: {
          combineToken: "combine-token",
          myInfo: { uuid: "233-uuid", sessionId: "233-session",
            nickname: "233聚合昵称", bindIdCard: true, age: 20 } } });
      }
      return jsonRes({ code: 200, data: {} });
    };
    const captcha = await panelApi("/api/login/start",
      { channel: "m233", step: "send", phone: "13800000000" },
      { http, store: m233SeedStore() });
    check("233 start 需要滑块时返回滑块图", captcha.payload.ok &&
      captcha.payload.status === "captcha_required" &&
      !!captcha.payload.captcha.background && !!captcha.payload.captcha.slider);
    const sent = await panelApi("/api/login/start", {
      channel: "m233", step: "send", phone: "13800000000",
      session: captcha.payload.session, captchaToken: captcha.payload.captcha.token,
      captchaRatio: 0.5, captchaWidth: 310, captchaSliderWidth: 47
    }, { http, store: captcha.store });
    check("233 滑块校验后发短信", sent.payload.ok &&
      sent.payload.message.includes("短信验证码已发送"));
    const logged = await panelApi("/api/login/start", {
      channel: "m233", step: "login", phone: "13800000000",
      smsCode: "123456", session: sent.payload.session
    }, { http, store: sent.store });
    const saved = JSON.parse(logged.store.sky_multi_channel_login).accounts.m233[0];
    check("233 登录聚合保存游戏会话", logged.payload.status === "done" &&
      saved.cred.uuid === "233-uuid" && saved.cred.sessionId === "233-session" &&
      saved.cred.age === 20);
  }

  console.log("== 各渠道 prepare / 续期 ==");
  {
    const store = seedState({ activeMode: "honor_sdk",
      accounts: { honor_sdk: [{ id: "honor_sdk:u1", uid: "u1", nick: "荣耀",
        cred: { serviceToken: "honor-service-token-1234567890", siteId: "1",
          userId: "u1", unionToken: { openId: "old-open", token: "old/token" } },
        updatedAt: 1 }] },
      selected: { honor_sdk: "honor_sdk:u1" } });
    const http = (url) => {
      if (url.includes("/aggregate/configLogin")) return jsonRes({ errorCode: 0,
        data: { unionToken: { openId: "new-open", token: "new/token" } } });
      return jsonRes({});
    };
    const verified = await panelApi("/api/account/verify",
      { channel: "honor_sdk" }, { http, store });
    check("荣耀 prepare configLogin 续期", verified.payload.ok);
  }
  {
    const store = seedState({ activeMode: "nearme_vivo",
      accounts: { nearme_vivo: [{ id: "nearme_vivo:sub1", uid: "sub1", nick: "vivo",
        cred: { openId: "main", subOpenId: "sub1", openToken: "cached",
          cookie: "vivo=1", subAccounts: [{ subOpenId: "sub1", nickName: "小号" }] },
        updatedAt: 1 }] },
      selected: { nearme_vivo: "nearme_vivo:sub1" } });
    const { result } = await runScenario({ store,
      request: uniSauthRequest(baseBody),
      http: (url) => url.includes("/h5/union/use")
        ? jsonRes({ code: 0, data: "vivo/token" }) : jsonRes({}) });
    const body = JSON.parse(result.body || "{}");
    check("vivo uni_sauth 改写与斜杠转义", body.login_channel === "nearme_vivo" &&
      body.sdkuid === "sub1" && body.sessionid === "vivo/token" &&
      result.body.includes("vivo\\/token"));
  }
  {
    const base = JSON.parse(ucSeedStore().sky_multi_channel_login);
    base.activeMode = "uc_platform";
    base.accounts = { uc_platform: [{ id: "uc_platform:uc-1", uid: "uc-1",
      nick: "九游", cred: { sid: "old-sid", refreshToken: "uc-refresh",
        accountId: "uc-1", sidExpiresAt: Date.now() - 1000 }, updatedAt: 1 }] };
    base.selected = { uc_platform: "uc_platform:uc-1" };
    base.devices.uc_platform.si = "si-1";
    const seen = [];
    const http = ucMock({
      "ucid.user.refreshLogin": (plain) => {
        check("九游 refreshLogin 只有 sid/refreshToken",
          Object.keys(plain.data).sort().join(",") === "refreshToken,sid");
        return { state: { code: 1, msg: "ok" }, data: {
          sid: "new-sid", accountId: "uc-1", refreshToken: "new-refresh", timeout: 3600 } };
      }
    }, seen);
    const verified = await panelApi("/api/account/verify",
      { channel: "uc_platform" },
      { http, store: { sky_multi_channel_login: JSON.stringify(base) } });
    check("九游 prepare 续期", verified.payload.ok);
  }
  {
    const store = m233SeedStore({ activeMode: "m233",
      accounts: { m233: [{ id: "m233:uuid1", uid: "uuid1", nick: "233",
        cred: { accessToken: "access", refreshToken: "refresh",
          accessTokenExpiresAt: Date.now() + 3600000, uuid: "uuid1",
          sessionId: "old-session", combineToken: "combine", age: 20 },
        updatedAt: 1 }] },
      selected: { m233: "m233:uuid1" } });
    const http = (url, method, req) => {
      if (url.includes("/combine/auth/v2/account/check")) {
        check("233 combine check 带 Authorization", req.headers.Authorization === "combine" &&
          req.headers.uuid === "uuid1");
        return m233EncryptedRes({ code: 200, data: {
          combineToken: "combine-2",
          myInfo: { uuid: "uuid1", sessionId: "new-session", age: 20 } } });
      }
      return jsonRes({ code: 200, data: {} });
    };
    const verified = await panelApi("/api/account/verify",
      { channel: "m233" }, { http, store });
    check("233 prepare combine 续期", verified.payload.ok);
  }
  {
    const store = seedState({ activeMode: "myapp",
      accounts: { myapp: [{ id: "myapp:wx-open", uid: "wx-open", nick: "微信",
        cred: { entry: "wechat", openid: "wx-open", atk: "old-atk", rtk: "old-rtk",
          pf: "pf", pfkey: "pfkey", atkExpire: 7200,
          issuedAt: Math.floor(Date.now() / 1000) - 8000 }, updatedAt: 1 }] },
      selected: { myapp: "myapp:wx-open" } });
    const http = (url) => {
      if (url.includes("sns/oauth2/refresh_token")) return jsonRes({
        access_token: "new-atk", refresh_token: "new-rtk",
        openid: "wx-open", expires_in: 7200 });
      return jsonRes({});
    };
    const verified = await panelApi("/api/account/verify",
      { channel: "myapp" }, { http, store });
    const saved = JSON.parse(verified.store.sky_multi_channel_login).accounts.myapp[0];
    check("微信 prepare rtk 续期", verified.payload.ok && saved.cred.atk === "new-atk");
  }

  console.log("== MPay 扫码桥 ==");
  const bridgeStore = (patch) => seedState(Object.assign({
    activeMode: "huawei",
    accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1", nick: "华为昵称",
      cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
    selected: { huawei: "huawei:user-1" }
  }, patch || {}));
  const mpayReq = (path, body) => ({
    url: "https://service.mkey.163.com" + path, method: "POST",
    headers: {}, body: body === undefined ? "{}" : body });
  const mpayResp = (obj, headers) => ({
    status: 200, headers: headers || {}, body: JSON.stringify(obj) });
  const stateOf = (store) => JSON.parse(store.sky_multi_channel_login);

  // login_methods 注入：桥就绪置顶、剔除旧 type17、不设 select_platform 组开关
  {
    const { result, store } = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/games/xxx-ma75/login_methods"),
      response: mpayResp({ entrance: [[{ type: 17, name: "旧" }, { type: 1 }],
        [{ type: 17, name: "旧2" }]] }) });
    const data = JSON.parse(result.body);
    check("login_methods 桥就绪注入置顶", data.entrance[0][0].type === 17 &&
      data.entrance[0][0].name === "渠道服秒登(扫码)" &&
      data.entrance[0][0].hot === true && data.entrance[0][1].type === 1 &&
      data.entrance[1].length === 0);
    check("login_methods 不设 select_platform 组开关",
      !("select_platform" in data) && !("qrcode_select_platform" in data));
    check("MPay response 只回 body", Object.keys(result).join() === "body");
    check("诊断记录 login_methods",
      JSON.parse(store.sky_multi_channel_login_diag).stage === "login_methods" &&
      JSON.parse(store.sky_multi_channel_login_diag).bridgeReady === true);
  }
  // login_methods 桥未就绪：末尾追加普通扫码入口；entrance 缺失建 [[entry]]
  {
    const { result } = await runScenario({
      store: seedState({ activeMode: "ios" }),
      request: mpayReq("/mpay/games/ma75/login_methods"),
      response: mpayResp({ entrance: [[{ type: 1 }]] }) });
    const data = JSON.parse(result.body);
    check("login_methods 未就绪末尾追加", data.entrance[0][1].type === 17 &&
      data.entrance[0][1].name === "扫码登录");
    const r2 = await runScenario({
      store: seedState({ activeMode: "official" }),
      request: mpayReq("/mpay/games/ma75/login_methods"),
      response: mpayResp({}) });
    const d2 = JSON.parse(r2.result.body);
    check("login_methods entrance 缺失建组",
      Array.isArray(d2.entrance) && d2.entrance[0][0].type === 17);
  }
  // config 开关（含 rememberQr 字段）与结构不符透传
  {
    const cfgBody = { game: { config: { modules: {
      login: { qrcode: {} } } } } };
    const { result } = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/games/ma75/config"),
      response: mpayResp(cfgBody) });
    const cfg = JSON.parse(result.body).game.config;
    const qr = cfg.modules.login.qrcode;
    check("config 开关全开", cfg.qrcode_login_allow_third_party_channel === true &&
      cfg.modules.login.select_platform === true &&
      cfg.modules.login.qrcode_select_platform === true &&
      qr.enabled === true && qr.allow_mobile === 1 &&
      qr.allow_third_party_channel === true &&
      qr.allow_scan_mobile_qrcode === true && qr.only_allow_ios_scan === false);
    check("config rememberQr 字段", cfg.web_token_persist === true &&
      qr.web_token_persist === 1 && qr.web_token_persist_3party === 1);
    const r2 = await runScenario({
      store: seedState({ activeMode: "ios", settings: { rememberQr: false } }),
      request: mpayReq("/mpay/games/ma75/config"),
      response: mpayResp({ game: { config: { modules: {
        login: {}, "login.qrcode": {} } } } }) });
    const cfg2 = JSON.parse(r2.result.body).game.config;
    check("config 不分模式且 login.qrcode 键形态",
      cfg2.modules["login.qrcode"].enabled === true &&
      !("web_token_persist" in cfg2) &&
      !("web_token_persist" in cfg2.modules["login.qrcode"]));
    const r3 = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/games/ma75/config"),
      response: mpayResp({ game: {} }) });
    check("config 结构不符透传", !r3.result.body);
  }
  // create_login request cv 改写 / 非 ma75 透传
  {
    const { result, store } = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=xxx-ma75&cv=c1.0&x=1") });
    check("create_login cv 强制改写", result.url.includes("cv=c3.15.0") &&
      result.url.includes("jf_game_id=xxx-ma75") && result.url.includes("x=1"));
    const diag = JSON.parse(store.sky_multi_channel_login_diag);
    check("诊断记录 cv 改前改后", diag.cvBefore === "c1.0" &&
      diag.cvAfter === "c3.15.0" && diag.gameId === "ma75");
    const r2 = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/api/qrcode/create_login?game_id=ma75") });
    check("create_login 缺 cv 时追加", r2.result.url.includes("cv=c3.15.0"));
    const r3 = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=xxx-abc123&cv=c1.0") });
    check("create_login 未配置游戏通用扫码改 cv", !!r3.result.url && r3.result.url.includes("cv=c3.15.0"));
  }
  // create_login response 武装 pending / 未就绪清除
  let armedStore;
  {
    const { result, store } = await runScenario({
      store: bridgeStore(),
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75&cv=c3.15.0"),
      response: mpayResp({ uuid: "uuid-abc", query_interval: 5 }) });
    armedStore = store;
    const pending = stateOf(store).pendingBridgeQr;
    check("create_login 武装 pending 并改 query_interval",
      JSON.parse(result.body).query_interval === 1 &&
      pending.uuid === "uuid-abc" && pending.gameId === "ma75" &&
      pending.mode === "huawei" && pending.createdAt > 0);
    check("诊断记录 uuid 武装",
      JSON.parse(store.sky_multi_channel_login_diag).uuidArmed === true);
    const r2 = await runScenario({
      store: seedState({ activeMode: "ios",
        pendingBridgeQr: { uuid: "old", gameId: "ma75", mode: "huawei",
          createdAt: Date.now() } }),
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75"),
      response: mpayResp({ uuid: "uuid-new" }) });
    check("create_login 桥未就绪清 pending 且透传",
      !r2.result.body && stateOf(r2.store).pendingBridgeQr === null);
  }
  // qrcode/query 伪造结构与窗口
  let confirmedStore;
  {
    const { result, store } = await runScenario({
      store: armedStore,
      request: mpayReq("/mpay/api/qrcode/query?uuid=uuid-abc"),
      response: mpayResp({ code: 1, reason: "waiting", qrcode: { status: 0 } }) });
    confirmedStore = store;
    const data = JSON.parse(result.body);
    check("query 伪造已确认结构", !("code" in data) && !("reason" in data) &&
      data.qrcode.status === 2 && data.qrcode.uuid === "uuid-abc" &&
      data.qrcode.valid === 1 &&
      data.login_info.login_channel === "netease" &&
      data.login_info.code === "netease_qr_bridge_uuid-abc");
    check("query 写 confirmedAt 与诊断",
      stateOf(store).pendingBridgeQr.confirmedAt > 0 &&
      JSON.parse(store.sky_multi_channel_login_diag).queryConfirmed === true);
    const mismatch = await runScenario({
      store: armedStore,
      request: mpayReq("/mpay/api/qrcode/query?uuid=other"),
      response: mpayResp({ qrcode: { status: 0 } }) });
    check("query uuid 不一致透传", !mismatch.result.body);
    const expiredState = stateOf(armedStore);
    expiredState.pendingBridgeQr.createdAt = Date.now() - 121000;
    const expired = await runScenario({
      store: { sky_multi_channel_login: JSON.stringify(expiredState) },
      request: mpayReq("/mpay/api/qrcode/query?uuid=uuid-abc"),
      response: mpayResp({ qrcode: { status: 0 } }) });
    check("query 超 120 秒窗口透传", !expired.result.body);
  }
  // exchange_token：confirmed 窗口整包替换 + 头处理 + 身份持久化复用
  let bridgeIdentity;
  {
    const { result, store } = await runScenario({
      store: confirmedStore,
      request: mpayReq("/mpay/api/users/login/qrcode/exchange_token?jf_game_id=ma75",
        JSON.stringify({ code: "netease_qr_bridge_uuid-abc" })),
      response: mpayResp({ user: { id: "real" } },
        { "Content-Length": "99", "Content-Encoding": "gzip",
          "Transfer-Encoding": "chunked", Connection: "keep-alive",
          "x-uni-encryption": "1", "Content-Type": "text/plain" }) });
    const data = JSON.parse(result.body);
    bridgeIdentity = stateOf(store).bridgeIdentity;
    check("exchange 整包替换桥接用户", result.status === 200 &&
      /^\d{16}$/.test(data.user.id) && !!data.user.token &&
      data.user.login_type === 1 && data.user.login_channel === "netease" &&
      data.user.nickname === "华为昵称" &&
      data.user.client_username === "华为昵称" &&
      data.user.display_username === "华为昵称" &&
      data.user.need_aas === 0 && data.user.realname_status === 2 &&
      data.user.realname_verify_status === 2 && data.user.verify_status === 0 &&
      data.user.detect_is_new_user === false && data.user.is_new === false &&
      JSON.parse(Buffer.from(data.user.client_data, "base64").toString())
        .display_username === "华为昵称");
    check("桥假用户 ext_info 恒空（原版）", JSON.stringify(data.ext_info) === "{}");
    check("exchange 剥 hop/加密头并设 JSON/no-store",
      !("Content-Length" in result.headers) &&
      !("Content-Encoding" in result.headers) &&
      !("Transfer-Encoding" in result.headers) &&
      !("Connection" in result.headers) &&
      !("x-uni-encryption" in result.headers) &&
      result.headers["Content-Type"].includes("application/json") &&
      result.headers["Cache-Control"] === "no-store");
    check("exchange 身份持久化且 pending 清除",
      bridgeIdentity.uid === data.user.id &&
      bridgeIdentity.token === data.user.token &&
      stateOf(store).pendingBridgeQr === null &&
      JSON.parse(store.sky_multi_channel_login_diag).exchangeVia === "plain");

    // 再次 exchange（请求侧标记路径）复用同一身份
    const mark = await runScenario({
      store,
      request: mpayReq("/mpay/api/users/login/qrcode/exchange_token",
        "code=netease_qr_bridge_uuid-abc") });
    check("exchange request 写 15 秒标记",
      !!mark.store.sky_multi_channel_login_bridge_exch);
    const again = await runScenario({
      store: mark.store,
      request: mpayReq("/mpay/api/users/login/qrcode/exchange_token", "{}"),
      response: mpayResp({}) });
    const data2 = JSON.parse(again.result.body);
    check("exchange 标记命中且身份复用", data2.user.id === bridgeIdentity.uid &&
      data2.user.token === bridgeIdentity.token);
    const real = await runScenario({
      store: again.store,
      request: mpayReq("/mpay/api/users/login/qrcode/exchange_token",
        JSON.stringify({ code: "real-code" })),
      response: mpayResp({ user: { id: "real" } }) });
    check("exchange 真实响应回填 is_remember 且保留真实用户",
      JSON.parse(real.result.body).user.id === "real" &&
      JSON.parse(real.result.body).ext_info.is_remember === true);
  }
  // exchange 仅 confirmed 窗口（请求体不含桥 code）
  {
    const { result, store } = await runScenario({
      store: confirmedStore,
      request: mpayReq("/mpay/api/users/login/qrcode/exchange_token", "{}"),
      response: mpayResp({}) });
    check("exchange confirmed 窗口命中", !!result.body &&
      JSON.parse(store.sky_multi_channel_login_diag).exchangeVia === "confirmed");
  }
  // users/* 本地应答
  {
    const store = bridgeStore({ bridgeIdentity });
    const byPath = await runScenario({ store,
      request: mpayReq("/mpay/api/users/" + bridgeIdentity.uid + "/info") });
    const payload = JSON.parse(byPath.result.response.body);
    check("users 路径含桥 uid 本地应答",
      byPath.result.response.status === 200 &&
      payload.user.id === bridgeIdentity.uid &&
      payload.user.login_channel === "netease");
    const byToken = await runScenario({ store,
      request: mpayReq("/mpay/api/users/info",
        JSON.stringify({ token: bridgeIdentity.token })) });
    check("users 请求体含桥 token 本地应答",
      JSON.parse(byToken.result.response.body).user.token === bridgeIdentity.token);
    const realname = await runScenario({ store,
      request: mpayReq("/mpay/api/users/" + bridgeIdentity.uid + "/realname_status") });
    const rn = JSON.parse(realname.result.response.body);
    check("users realname 应答结构", rn.code === 0 && rn.status === 2 &&
      rn.realname_status === 2 && rn.need_aas === 0 && rn.verify_status === 0 &&
      rn.user.id === bridgeIdentity.uid);
    const miss = await runScenario({ store,
      request: mpayReq("/mpay/api/users/123456/info") });
    check("users 非桥请求透传", !miss.result.response && !miss.result.body);
    const exch = await runScenario({ store,
      request: mpayReq("/mpay/api/users/login/qrcode/exchange_token",
        JSON.stringify({ uid: bridgeIdentity.uid })) });
    check("users 本地应答排除 exchange_token", !exch.result.response);
  }
  // r2 打开游戏自动秒登：固定桥接身份跨重导入/换平台识别 +
  // 已启用时首个 uni_sauth（无二维码请求在前）即注入
  {
    // 状态里没有桥接身份（删规则重导入/换平台/从原版切来），
    // 游戏本地存的固定身份 users/* 自动鉴权仍被识别
    const fresh = await runScenario({ store: bridgeStore(),
      request: mpayReq("/mpay/api/users/9900112233445566/info?jf_game_id=ma75") });
    const freshPayload = JSON.parse(fresh.result.response.body);
    check("r2 固定桥接身份无状态也识别自动鉴权",
      fresh.result.response.status === 200 &&
      freshPayload.user.id === "9900112233445566" &&
      freshPayload.user.nickname === "华为昵称" &&
      JSON.parse(fresh.store.sky_multi_channel_login_diag).bridgeUserHit === true);
    // 旧随机身份（r1 及以前下发、游戏本地已存）继续识别并迁移
    const legacy = { uid: "1234567890123456", token: "sky-bridge-abcdef" };
    const legacyHit = await runScenario({
      store: bridgeStore({ bridgeIdentity: legacy }),
      request: mpayReq("/mpay/api/users/" + legacy.uid + "/info?jf_game_id=ma75") });
    const legacyState = stateOf(legacyHit.store);
    check("r2 旧随机桥接身份识别并迁移到固定身份",
      legacyHit.result.response.status === 200 &&
      JSON.parse(legacyHit.result.response.body).user.id === "9900112233445566" &&
      legacyState.bridgeIdentity.uid === "9900112233445566" &&
      legacyState.bridgeIdentityLegacy.uid === legacy.uid);
    // 状态已丢失但游戏请求体带旧 token 前缀，仍识别
    const prefixHit = await runScenario({ store: bridgeStore(),
      request: mpayReq("/mpay/api/users/info?jf_game_id=ma75",
        JSON.stringify({ token: "sky-bridge-0123456789abcdef" })) });
    check("r2 旧桥 token 前缀识别自动鉴权",
      prefixHit.result.response.status === 200 &&
      JSON.parse(prefixHit.result.response.body).user.id === "9900112233445566");
    // users 按请求 jf_game_id 解析游戏，不串面板当前游戏
    const crossGame = await runScenario({
      store: bridgeStore({ activeGame: "g66" }),
      request: mpayReq("/mpay/api/users/9900112233445566/info?jf_game_id=ma75") });
    check("r2 users 按 jf_game_id 解析不串游戏",
      JSON.parse(crossGame.result.response.body).user.nickname === "华为昵称" &&
      JSON.parse(crossGame.store.sky_multi_channel_login_diag).gameId === "ma75");
    // 首个 uni_sauth 自动注入：已启用华为、无 pendingBridgeQr、
    // 无任何二维码请求在前，打开游戏的自动鉴权请求直接改写
    const auto = await runScenario({ store: bridgeStore(),
      request: uniSauthRequest(Object.assign({}, baseBody, {
        sdkuid: "9900112233445566", sessionid: "bridge-session" })) });
    const autoBody = JSON.parse(auto.result.body || "{}");
    const autoDiag = JSON.parse(auto.store.sky_multi_channel_login_diag);
    check("r2 已启用首个 uni_sauth 无二维码在前即自动注入",
      autoBody.login_channel === "huawei" && autoBody.platform === "ad" &&
      autoBody.sdkuid === "player-1" &&
      autoDiag.uniSauthResult === "rewritten" &&
      autoDiag.uniSauthVia === "auto_first" &&
      autoDiag.uniSauthMode === "huawei");
    // 未启用（iOS 官服）首个 uni_sauth 不误注入渠道
    const iosFirst = await runScenario({
      store: seedState({ activeMode: "ios",
        accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1",
          nick: "华为昵称", cred: { serviceToken: "st-12345678901234567890" },
          updatedAt: 1 }] },
        selected: { huawei: "huawei:user-1" } }),
      request: uniSauthRequest(baseBody) });
    check("r2 未启用官服首个 uni_sauth 不误注入",
      !iosFirst.result.body &&
      JSON.parse(iosFirst.store.sky_multi_channel_login_diag)
        .uniSauthResult === "passthrough");
    // 多游戏隔离：只有 g66 启用华为、ma75 为 iOS 时，ma75 首个
    // uni_sauth 不被 g66 的启用状态误注入
    const isolated = await runScenario({
      store: seedState({ activeMode: "ios", activeGame: "g66",
        games: { g66: { activeMode: "huawei",
          accounts: { huawei: [{ id: "huawei:user-1", uid: "user-1",
            nick: "华为昵称",
            cred: { serviceToken: "st-12345678901234567890" },
            updatedAt: 1 }] },
          selected: { huawei: "huawei:user-1" } } } }),
      request: uniSauthRequest(baseBody) });
    check("r2 多游戏启用状态隔离不串注入", !isolated.result.body);
  }
  // statusPayload 下发 lastMpayDiag
  {
    const diagStore = bridgeStore();
    diagStore.sky_multi_channel_login_diag =
      JSON.stringify({ stage: "config", httpStatus: 200 });
    const { payload } = await panelApi("/api/status", {}, { store: diagStore });
    check("status 下发 lastMpayDiag",
      payload.lastMpayDiag && payload.lastMpayDiag.stage === "config");
  }

  console.log("== 面板补齐：rememberQr / 删空回落 / 按账号检测 ==");
  {
    const fresh = await panelApi("/api/status", {});
    check("rememberQr 默认关", fresh.payload.settings.rememberQr === false);
    const storedOn = await panelApi("/api/status", {}, { store: seedState() });
    check("rememberQr 已存开不被覆盖",
      storedOn.payload.settings.rememberQr === true);
    const storedEmpty = await panelApi("/api/status", {},
      { store: seedState({ settings: {} }) });
    check("rememberQr 缺失字段补默认关",
      storedEmpty.payload.settings.rememberQr === false);
  }
  {
    const store = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:u1", uid: "u1", nick: "华为",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }],
        honor_sdk: [{ id: "honor_sdk:u2", uid: "u2", nick: "荣耀",
          cred: {}, updatedAt: 1 }] },
      selected: { huawei: "huawei:u1", honor_sdk: "honor_sdk:u2" } });
    const delOther = await panelApi("/api/account/delete",
      { channel: "honor_sdk", id: "honor_sdk:u2" }, { store });
    check("删空非生效渠道不影响 activeMode",
      delOther.payload.activeMode === "huawei");
    const delActive = await panelApi("/api/account/delete",
      { channel: "huawei", id: "huawei:u1" }, { store: delOther.store });
    check("删空生效渠道回落 ios", delActive.payload.activeMode === "ios" &&
      JSON.parse(delActive.store.sky_multi_channel_login).activeMode === "ios");
  }
  {
    const store = seedState({ activeMode: "huawei",
      accounts: { huawei: [
        { id: "huawei:u1", uid: "u1", nick: "一号",
          cred: { serviceToken: "st-11111111111111111111" }, updatedAt: 1 },
        { id: "huawei:u2", uid: "u2", nick: "二号",
          cred: { serviceToken: "st-22222222222222222222" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:u1" } });
    const http = (url) => ({ status: 200, headers: {}, body: supersetBody(url) });
    const verified = await panelApi("/api/account/verify",
      { channel: "huawei", id: "huawei:u2" }, { http, store });
    const saved = JSON.parse(verified.store.sky_multi_channel_login)
      .accounts.huawei;
    const summary = verified.payload.payload.channels
      .filter(c => c.id === "huawei")[0].accounts;
    check("检测按账号 id 只检测该账号", verified.payload.ok &&
      verified.payload.verifyStatus === "valid" &&
      verified.payload.accountId === "huawei:u2" &&
      saved[1].verifyStatus === "valid" && saved[1].verifyAt > 0 &&
      !saved[0].verifyStatus &&
      summary[1].verifyStatus === "valid" && summary[0].verifyStatus === "");
  }
  {
    const store = seedState({ activeMode: "bilibili_sdk",
      accounts: { bilibili_sdk: [{ id: "bilibili_sdk:u1", uid: "u1",
        nick: "B站", cred: {}, updatedAt: 1 }] },
      selected: { bilibili_sdk: "bilibili_sdk:u1" } });
    const expired = await panelApi("/api/account/verify",
      { channel: "bilibili_sdk", id: "bilibili_sdk:u1" }, { store });
    const saved = JSON.parse(expired.store.sky_multi_channel_login)
      .accounts.bilibili_sdk[0];
    check("检测凭证失效回显 expired 并持久化", !expired.payload.ok &&
      expired.payload.verifyStatus === "expired" &&
      saved.verifyStatus === "expired" && saved.verifyAt > 0);
    const netStore = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:u1", uid: "u1", nick: "华为",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:u1" } });
    const net = await panelApi("/api/account/verify",
      { channel: "huawei", id: "huawei:u1" },
      { store: netStore, http: () => { throw new Error("网络请求失败: timeout"); } });
    check("检测网络错误回显 network_error", !net.payload.ok &&
      net.payload.verifyStatus === "network_error" &&
      JSON.parse(net.store.sky_multi_channel_login)
        .accounts.huawei[0].verifyStatus === "network_error");
  }


  console.log("== 1.3.0 原版对齐回归：并发保存 / 原子启用 / 诊断原因 ==");
  {
    // 并发：游戏 query 实例先 load（旧快照），面板登录保存后 query 才 save，
    // 合并式保存不得回滚刚保存的账号与 activeMode。
    const stale = seedState({ activeMode: "ios" });
    const loginSaved = JSON.parse(stale.sky_multi_channel_login);
    loginSaved.activeMode = "huawei";
    loginSaved.accounts = { huawei: [{ id: "huawei:u1", uid: "u1", nick: "华为",
      cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 2 }] };
    loginSaved.selected = { huawei: "huawei:u1" };
    // 用同一 store 对象模拟两个实例共享持久化：query handler 在 http 侧无回调，
    // 这里直接验证合并语义：先以旧快照跑 config（写 diag+save），
    // 但 store 已被登录保存更新时，旧实例 save 不得覆盖 accounts/activeMode。
    const shared = { sky_multi_channel_login: JSON.stringify(loginSaved) };
    const cfg = await runScenario({ store: shared,
      request: mpayReq("/mpay/games/ma75/config"),
      response: mpayResp({ game: { config: { modules: { login: {} } } } }) });
    const afterCfg = stateOf(cfg.store);
    check("并发 save 不覆盖账号与 activeMode",
      afterCfg.activeMode === "huawei" &&
      afterCfg.accounts.huawei.length === 1 &&
      afterCfg.selected.huawei === "huawei:u1");
    // status 桥诊断
    const st = await panelApi("/api/status", {}, { store: cfg.store });
    check("status 下发桥就绪诊断", st.payload.bridge.ready === true &&
      st.payload.bridge.hasAccount === true && st.payload.bridge.reason === "");
    const stIos = await panelApi("/api/status", {},
      { store: seedState({ activeMode: "ios" }) });
    check("status 桥未就绪原因", stIos.payload.bridge.ready === false &&
      stIos.payload.bridge.reason.includes("官服"));
  }
  {
    // select 原子启用：同请求设 activeMode 并清 pending，不丢凭证
    const store = seedState({ activeMode: "ios",
      accounts: { huawei: [{ id: "huawei:u1", uid: "u1", nick: "华为",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: {},
      pendingBridgeQr: { uuid: "old", gameId: "ma75", mode: "huawei",
        createdAt: Date.now() } });
    const sel = await panelApi("/api/account/select",
      { channel: "huawei", id: "huawei:u1" }, { store });
    const savedSel = stateOf(sel.store);
    check("select 原子启用并清 pending",
      sel.payload.activeMode === "huawei" &&
      savedSel.pendingBridgeQr === null &&
      savedSel.accounts.huawei[0].cred.serviceToken ===
        "st-12345678901234567890" &&
      sel.payload.bridge.ready === true);
    const bad = await panelApi("/api/account/select",
      { channel: "huawei", id: "huawei:nope" }, { store: sel.store });
    check("select 不存在账号拒绝且不改模式",
      bad.payload.ok === false && stateOf(bad.store).activeMode === "huawei");
    // 多账号：同渠道两个账号并存，点选第二个启用且不丢第一个
    const multi = seedState({ activeMode: "official",
      accounts: { huawei: [
        { id: "huawei:u1", uid: "u1", nick: "号一",
          cred: { serviceToken: "st-11111111111111111111" }, updatedAt: 1 },
        { id: "huawei:u2", uid: "u2", nick: "号二",
          cred: { serviceToken: "st-22222222222222222222" }, updatedAt: 2 }] },
      selected: { huawei: "huawei:u1" } });
    const sel2 = await panelApi("/api/account/select",
      { channel: "huawei", id: "huawei:u2" }, { store: multi });
    const hw = sel2.payload.channels.filter(c => c.id === "huawei")[0];
    check("多账号点选启用第二个且两账号并存",
      sel2.payload.activeMode === "huawei" && hw.accounts.length === 2 &&
      hw.accounts.filter(a => a.selected)[0].id === "huawei:u2" &&
      stateOf(sel2.store).accounts.huawei.length === 2);
    // 切官服清 pending
    const armed = await runScenario({ store: sel.store,
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75"),
      response: mpayResp({ uuid: "uuid-x" }) });
    check("create_login 武装且带 scanner 提示",
      stateOf(armed.store).pendingBridgeQr.uuid === "uuid-x" &&
      JSON.parse(armed.result.body).scanner_guide_text.includes("huawei"));
    const toIos = await panelApi("/api/mode", { mode: "ios" },
      { store: armed.store });
    check("切官服清 pending", stateOf(toIos.store).pendingBridgeQr === null);
    // query 未武装原因进诊断槽且不写主状态账号
    const q = await runScenario({ store: toIos.store,
      request: mpayReq("/mpay/api/qrcode/query?uuid=uuid-x"),
      response: mpayResp({ qrcode: { status: 0 } }) });
    const qdiag = JSON.parse(q.store.sky_multi_channel_login_diag);
    check("query 未确认原因可诊断", !q.result.body &&
      qdiag.queryConfirmed === false && qdiag.reason.includes("pending") &&
      stateOf(q.store).accounts.huawei.length === 1);
    // 全链：重新启用 -> create -> query 确认
    const reSel = await panelApi("/api/account/select",
      { channel: "huawei", id: "huawei:u1" }, { store: q.store });
    const created = await runScenario({ store: reSel.store,
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75&cv=i5.19.2") });
    check("全链 create cv 改写", created.result.url.includes("cv=c3.15.0"));
    const armed2 = await runScenario({ store: created.store,
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75"),
      response: mpayResp({ uuid: "uuid-y", query_interval: 5 }) });
    const queried = await runScenario({ store: armed2.store,
      request: mpayReq("/mpay/api/qrcode/query?uuid=uuid-y"),
      response: mpayResp({ qrcode: { status: 0, uuid: "uuid-y" } }) });
    check("全链 create→query 确认",
      JSON.parse(queried.result.body).qrcode.status === 2 &&
      JSON.parse(queried.store.sky_multi_channel_login_diag)
        .queryConfirmed === true);
  }


  {
    // 真并发：verify 异步等待期间另一实例保存了荣耀账号并切换生效，
    // verify 的旧快照 save 不得回滚荣耀账号与 activeMode。
    const shared = seedState({ activeMode: "huawei",
      accounts: { huawei: [{ id: "huawei:u1", uid: "u1", nick: "华为",
        cred: { serviceToken: "st-12345678901234567890" }, updatedAt: 1 }] },
      selected: { huawei: "huawei:u1" } });
    const http = (url) => {
      const cur = JSON.parse(shared.sky_multi_channel_login);
      cur.activeMode = "honor_sdk";
      cur.accounts.honor_sdk = [{ id: "honor_sdk:u2", uid: "u2", nick: "荣耀",
        cred: { unionToken: "ut" }, updatedAt: 2 }];
      cur.selected.honor_sdk = "honor_sdk:u2";
      shared.sky_multi_channel_login = JSON.stringify(cur);
      return { status: 200, headers: {}, body: supersetBody(url) };
    };
    const { result, store } = await runScenario({ sharedStore: shared, http,
      request: panelRequest("/api/account/verify",
        { channel: "huawei", id: "huawei:u1" }) });
    const after = stateOf(store);
    check("真并发旧快照不回滚新账号与模式",
      after.activeMode === "honor_sdk" &&
      after.accounts.honor_sdk.length === 1 &&
      after.accounts.huawei.length === 1 &&
      after.selected.honor_sdk === "honor_sdk:u2");
  }


  console.log("== 1.4.0 全渠道原版对照回归 ==");
  {
    // PWA / 主屏幕
    const { result } = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/?x=1", method: "GET", headers: {} } });
    const html = result.response.body;
    check("PWA 主屏幕 meta 与图标", html.includes("apple-mobile-web-app-capable") &&
      html.includes('apple-mobile-web-app-title" content="Sky Multi-Channel Login"') &&
      html.includes('theme-color" content="#000000"') &&
      html.includes("viewport-fit=cover") &&
      html.includes("apple-touch-icon") && html.includes("data:image/png;base64,") &&
      html.includes("env(safe-area-inset-top)"));
    check("面板轮询链式防重入（仅九游验证浮层用 setInterval）",
      html.includes("pollOnce") &&
      (html.match(/setInterval/g) || []).length === 1 &&
      html.includes("ucRecheckTimer=setInterval"));
  }
  {
    // stale channel 修复：ios 真扫网易码残留 huawei
    const store = seedState({ activeMode: "ios",
      lastQrChannel: { gameId: "ma75", channel: "netease", createdAt: Date.now() } });
    const { result } = await runScenario({ store,
      request: uniSauthRequest(Object.assign({}, baseBody,
        { login_channel: "huawei", app_channel: "huawei",
          source_app_channel: "huawei" })) });
    const b = JSON.parse(result.body || "{}");
    check("ios stale channel 修复且 platform 不动",
      b.login_channel === "netease" && b.app_channel === "app_store" &&
      b.platform === "ios" && b.sdkuid === "netease-uid");
  }
  {
    // 真扫第三方：exchange 捕获 SAUTH -> official uni_sauth 用捕获会话
    const sauth = { login_channel: "huawei", app_channel: "huawei",
      sdkuid: "hw-uid", sessionid: "hw-sess", sdk_version: "6.1.0.301",
      is_unisdk_guest: 0, realname: '{"realname_type":0,"age":22}' };
    const store = seedState({ activeMode: "official" });
    const ex = await runScenario({ store,
      request: { url: "https://service.mkey.163.com/mpay/api/users/login/qrcode/exchange_token?jf_game_id=ma75",
        method: "POST", headers: {}, body: "{}" },
      response: { status: 200, headers: {}, body: JSON.stringify({
        user: { id: "x", login_channel: "huawei",
          pc_ext_info: { extra_unisdk_data: JSON.stringify(
            { SAUTH_JSON: JSON.stringify(sauth) }) } },
        ext_info: {} }) } });
    check("exchange 真扫捕获 + is_remember 回填",
      JSON.parse(ex.result.body).ext_info.is_remember === true &&
      JSON.parse(ex.store.sky_multi_channel_login).lastQrSauth.channel === "huawei");
    const uni = await runScenario({ store: ex.store,
      request: uniSauthRequest(baseBody) });
    const b = JSON.parse(uni.result.body || "{}");
    check("official 真扫第三方用捕获 SAUTH 改写",
      b.login_channel === "huawei" && b.sdkuid === "hw-uid" &&
      b.sessionid === "hw-sess" && b.platform === "ad" &&
      b.sdk_version === "6.1.0.301");
    check("捕获 SAUTH 用后清除",
      !JSON.parse(uni.store.sky_multi_channel_login).lastQrSauth);
  }
  {
    // verify 假阳性：B站 auto.login 失败沿用缓存不算有效
    const store = seedState({ activeMode: "bilibili_sdk",
      accounts: { bilibili_sdk: [{ id: "bilibili_sdk:u1", uid: "u1", nick: "B",
        cred: { uid: "u1", accessKey: "ak" }, updatedAt: 1 }] },
      selected: { bilibili_sdk: "bilibili_sdk:u1" } });
    const v = await panelApi("/api/account/verify", { channel: "bilibili_sdk" },
      { store, http: () => jsonRes({ code: -1 }) });
    check("verify 缓存兜底判 expired 不假阳性",
      v.payload.verifyStatus === "expired");
  }
  {
    // 荣耀 errorCode:null 不当错误
    const http = (url) => {
      if (url.includes("hnid-drcn.cloud.hihonor.com/DimensionalCode/getqrInfo"))
        return jsonRes({ qrToken: "t",
          content: "https://example.invalid/h?qRCode=hq&qrSiteID=1" });
      if (url.includes("/DimensionalCode/async")) return jsonRes({
        resultCode: "0", userID: "hu", userAccount: "h@x.invalid",
        accountType: "0", siteID: "1", code: "hc", riskToken: "r" });
      if (url.includes("/loginByQrCode")) return { status: 200, headers: {},
        body: "<Resp><serviceToken>honor-service-token-1234567890</serviceToken>" +
          "<userID>hu</userID></Resp>" };
      if (url.includes("/oauth2/v3/silent_token")) return jsonRes({ code: "oc" });
      if (url.includes("/aggregate/login")) return jsonRes({
        errorCode: null, loginData: { errorCode: null, data: {
          unionToken: { openId: "ho", token: "ht" }, displayName: "荣" } } });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start", { channel: "honor_sdk" }, { http });
    const polled = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: started.payload.session },
      { http, store: started.store });
    check("荣耀 errorCode null 正常登录", polled.payload.status === "done");
  }
  {
    // vivo 存量迁移 + 应用宝 id entry 迁移
    const store = seedState({ activeMode: "nearme_vivo",
      accounts: { nearme_vivo: [
        { id: "nearme_vivo:sub1", uid: "sub1", nick: "v",
          cred: { openId: "main", subOpenId: "sub1" }, updatedAt: 2 },
        { id: "nearme_vivo:main", uid: "main", nick: "v旧",
          cred: { openId: "main", subOpenId: "sub0" }, updatedAt: 1 }],
        myapp: [{ id: "myapp:oid", uid: "oid", nick: "q",
          cred: { entry: "qq", openid: "oid" }, updatedAt: 1 }] },
      selected: { nearme_vivo: "nearme_vivo:sub1", myapp: "myapp:oid" } });
    const st = await panelApi("/api/status", {}, { store });
    const saved = JSON.parse(st.store.sky_multi_channel_login);
    // status 不落盘迁移结果时以 payload 账号 id 为准
    const vivoCh = st.payload.channels.find(c => c.id === "nearme_vivo");
    const myCh = st.payload.channels.find(c => c.id === "myapp");
    check("vivo 存量 id 合并迁移", vivoCh.accounts.length === 1 &&
      vivoCh.accounts[0].uid === "main");
    check("应用宝 id 带 entry 迁移", myCh.accounts[0].id === "myapp:qq:oid");
  }
  {
    // 4399 回调成功页 + done 标记 + 旧凭证保留
    const store = seedState({ activeMode: "4399com",
      accounts: { "4399com": [{ id: "4399com:u9", uid: "u9", nick: "旧",
        cred: { uid: "u9", accessToken: "old-at", refreshToken: "old-rt" },
        updatedAt: 1 }] },
      selected: { "4399com": "4399com:u9" } });
    const cb = await runScenario({ store,
      request: { url: "https://m.4399api.com/openapi/oauth-callback.html",
        method: "GET", headers: {} },
      response: { status: 200, headers: {}, body: JSON.stringify({
        code: "100", result: { uid: "u9", state: "s1" } }) } });
    const after = JSON.parse(cb.store.sky_multi_channel_login);
    check("4399 回调成功页自动回控制台（response 阶段形态）",
      cb.result.status === 200 && !cb.result.response &&
      cb.result.body.includes("beisuye.github.io/sky-multi-channel-login/") &&
      cb.result.body.includes("refresh") &&
      Number(cb.result.headers["Content-Length"]) ===
        Buffer.byteLength(cb.result.body));
    check("4399 缺 token 保留旧凭证",
      after.accounts["4399com"][0].cred.accessToken === "old-at");
    const polled = await panelApi("/api/login/poll",
      { channel: "4399com", session: {} }, { store: cb.store });
    check("回调 done 标记 poll 返回 done", polled.payload.status === "done");
  }
  {
    // 233 明文回退：combine check 返回明文 JSON 也能续期
    const store = m233SeedStore({ activeMode: "m233",
      accounts: { m233: [{ id: "m233:uuid1", uid: "uuid1", nick: "233",
        cred: { accessToken: "access", refreshToken: "refresh",
          accessTokenExpiresAt: Date.now() + 3600000, uuid: "uuid1",
          sessionId: "old", combineToken: "combine", age: 20 }, updatedAt: 1 }] },
      selected: { m233: "m233:uuid1" } });
    const http = (url) => url.includes("/combine/auth/v2/account/check")
      ? { status: 200, headers: { "Ed-Version": "ao",
            "Content-Type": "text/plain; charset=utf-8" },
          body: JSON.stringify({ code: 200, data: { combineToken: "c2",
            myInfo: { uuid: "uuid1", sessionId: "new", age: 20 } } }) }
      : jsonRes({ code: 200, data: {} });
    const v = await panelApi("/api/account/verify", { channel: "m233" },
      { http, store });
    check("233 解密失败明文回退续期", v.payload.ok);
  }
  {
    // 九游 si.apply 失败降级：发短信仍继续
    const seen = [];
    const http = ucMock({
      "si.apply": () => ({ state: { code: 0, msg: "si fail" }, data: {} }),
      "unifiedAccount.sendSmsCode": () => ({ state: { code: 1, msg: "ok" }, data: {} })
    }, seen);
    const started = await panelApi("/api/login/start",
      { channel: "uc_platform", phone: "13800000000" },
      { http, store: ucSeedStore() });
    check("九游 si 失败带空 si 继续发短信", started.payload.ok &&
      started.payload.kind === "sms");
  }
  {
    // 覆写规则覆盖检查
    const ov = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.stoverride"), "utf8");
    const matches = [...ov.matchAll(/- match: (.+)/g)].map(m => m[1]);
    const names = [...ov.matchAll(/name: (\S+)/g)].map(m => m[1]);
    check("覆写 17 条规则 name 全为 provider 名且无 per-rule script",
      matches.length === 17 &&
      names.filter(n => n === "sky-multi-channel-login").length >= 17 &&
      !/^\s{6}script:/m.test(ov));
    check("覆写版本 1.12.0-r1、同域脚本地址带 ?v=1.12.0-r1 防缓存、interval 3600 与面板 query 入口",
      ov.includes("version: 1.12.0-r1") &&
      ov.includes("url: https://beisuye.github.io/sky-multi-channel-login/sky-multi-channel-login.js?v=1.12.0-r1") &&
      !ov.includes("raw.githubusercontent") &&
      ov.includes("interval: 3600") && !ov.includes("interval: 21600") &&
      !ov.includes("muse.ai") && ov.includes("(?:/?(?:\\?.*)?|/(?:api|kuaishou/callback)/.*)?$") &&
      !ov.includes("sky-multi-channel-login.com") && !ov.includes("netease-panel") &&
      !ov.includes("axing" + "817") &&
      ov.includes("require-body: false"));
    const mitm = ov.split("mitm:")[1].split("force-http-engine:")[0];
    check("MITM 11 域名含 heytap 四域与快手、无已删 .com 入口",
      (mitm.match(/- /g) || []).length === 11 &&
      mitm.includes("mgbsdk.matrix.netease.com") &&
      !mitm.includes("sky-multi-channel-login.com") &&
      mitm.includes("beisuye.github.io") &&
      ["muc.heytap.com","safe.heytap.com","id.heytap.com","titan.heytap.com","open.kuaishou.com"]
        .every(h => mitm.includes(h)));
    // 1.12.0-r1：tun loopback 只进 Stash 覆写，Loon/小火箭/ProxyPin 不加
    const pluginTxt = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.plugin"), "utf8");
    const sgmodTxt = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.sgmodule"), "utf8");
    const ppTxt = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.proxypin.json"), "utf8");
    check("Stash 覆写含 tun loopback-address 10.7.0.1、Loon/小火箭/ProxyPin 不含",
      /^tun:\n  loopback-address:\n    - 10\.7\.0\.1$/m.test(ov) &&
      (ov.match(/loopback-address/g) || []).length === 1 &&
      !pluginTxt.includes("loopback") && !pluginTxt.includes("10.7.0.1") &&
      !sgmodTxt.includes("loopback") && !sgmodTxt.includes("10.7.0.1") &&
      !ppTxt.includes("loopback-address") && !ppTxt.includes("10.7.0.1"));
  }
  {
    // 面板与更新同域：面板正则只认根路径与 /api/，静态文件不拦截
    const ov = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.stoverride"), "utf8");
    const pat = [...ov.matchAll(/- match: (.+)/g)].map(m => m[1].trim())[0];
    const re = new RegExp(pat);
    const base = "https://beisuye.github.io/sky-multi-channel-login";
    check("面板正则匹配面板与 api、不匹配同域静态文件",
      re.test(base) && re.test(base + "/") && re.test(base + "/?x=1") &&
      re.test(base + "/api/status") &&
      !re.test("https://mgbsdk.matrix.netease.com/netease-panel") &&
      !re.test("https://mgbsdk.matrix.netease.com/sky-multi-channel-login") &&
      !re.test("https://mgbsdk.matrix.netease.com/sky-multi-channel-login/api/status") &&
      !re.test("https://sky-multi-channel-login.com/") &&
      !re.test("https://sky-multi-channel-login.com/api/status") &&
      !re.test(base + "/sky-multi-channel-login.js") &&
      !re.test(base + "/sky-multi-channel-login.js?v=1.12.0") &&
      !re.test(base + "/sky-multi-channel-login.stoverride") &&
      !re.test(base + "/sky-multi-channel-login.plugin") &&
      !re.test(base + "/sky-multi-channel-login.sgmodule") &&
      !re.test(base + "/README.md") && !re.test(base + "/index.html"));
    // 脚本内判定双保险：旧规则误送静态文件进来也直接放行
    const dl = await runScenario({ request: {
      url: base + "/sky-multi-channel-login.js?v=1.12.0", method: "GET", headers: {} } });
    check("同域带 ?v= 脚本下载请求脚本内放行",
      Object.keys(dl.result).length === 0);
    check("带 ?v=1.12.0-r1 脚本地址面板正则与 isPanelRequest 均不拦截",
      !re.test(base + "/sky-multi-channel-login.js?v=1.12.0") &&
      Object.keys(dl.result).length === 0 &&
      SCRIPT.includes('var VERSION = "1.12.0"') &&
      !SCRIPT.includes("axing" + "817") && !SCRIPT.includes("AXING" + "817"));
    const panel = await runScenario({ request: {
      url: base + "/", method: "GET", headers: {} } });
    check("同域面板根路径仍本地应答",
      panel.result.response && panel.result.response.status === 200 &&
      panel.result.response.body.includes("Sky Multi-Channel Login"));
  }
  {
    // 渠道瓷砖副标：无账号只显示「未登录」（1.9.0-r3 去掉未实测标记）
    check("渠道瓷砖无账号副标未登录",
      SCRIPT.includes('(accts[0].nick||accts[0].uid||"已登录"):"未登录"') &&
      SCRIPT.includes('active?("生效中"+(act'));
    // 面板可见文案不得再出现未实测（瓷砖/账号区标题/登录提示全清；
    // tested 字段保留仅作内部状态，去掉标记不等于已实测）
    check("面板无未实测文案（1.9.0-r3）",
      !SCRIPT.includes("未实测") &&
      SCRIPT.includes('chanLabel(viewChannel,viewEntry)+"渠道服"'));
  }
  {
    // QQ JS 转义解码存在且 ptuiCB 双引号形态
    check("QQ ptuiCB 转义解码", SCRIPT.includes("chB_decodeJsEscapes") &&
      SCRIPT.includes("\\\\x") && SCRIPT.includes("\\\\u"));
  }


  {
    // 三平台（Loon / Shadowrocket）环境：面板、状态、华为秒登武装链、规则文件
    for (const platform of ["loon", "shadowrocket"]) {
      const label = platform === "loon" ? "Loon" : "小火箭";
      const panel = await runScenario({ platform,
        request: { url: "https://beisuye.github.io/sky-multi-channel-login/",
          method: "GET", headers: {} } });
      const html = panel.result.response && panel.result.response.body;
      check(label + " 面板本地应答形态与 Content-Length",
        panel.result.response.status === 200 && !!html &&
        html.includes("Sky Multi-Channel Login") &&
        Number(panel.result.response.headers["Content-Length"]) ===
          Buffer.byteLength(html));
      const scriptMatch = html.match(/<script>([\s\S]*)<\/script>/);
      let panelJsOk = false;
      try { new vm.Script(scriptMatch[1]); panelJsOk = true; } catch (e) {}
      check(label + " 面板 JS 可解析", panelJsOk);

      const st = await runScenario({ platform, store: bridgeStore(),
        request: panelRequest("/api/status", {}) });
      const payload = JSON.parse(st.result.response.body);
      check(label + " 状态接口平台标识与桥就绪",
        payload.ok && payload.platform === platform &&
        payload.bridge.ready === true);

      // 华为秒登武装链：create_login response 武装 -> query 伪造确认
      const created = await runScenario({ platform, store: bridgeStore(),
        request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75&cv=c3.15.0"),
        response: mpayResp({ uuid: "uuid-" + platform, query_interval: 5 }) });
      const pending = stateOf(created.store).pendingBridgeQr;
      check(label + " create_login 武装 pending",
        !!pending && pending.uuid === "uuid-" + platform &&
        pending.mode === "huawei");
      const queried = await runScenario({ platform, store: created.store,
        request: mpayReq("/mpay/api/qrcode/query?uuid=uuid-" + platform),
        response: mpayResp({ qrcode: { status: 0 } }) });
      const qdata = JSON.parse(queried.result.body);
      check(label + " query 伪造确认",
        qdata.qrcode.status === 2 && qdata.qrcode.valid === 1 &&
        qdata.login_info.code === "netease_qr_bridge_uuid-" + platform);

      // $httpClient timeout 单位：Loon 毫秒 / 小火箭秒（经华为登录启动触发）
      const seen = [];
      await runScenario({ platform,
        request: panelRequest("/api/login/start", { channel: "huawei" }),
        http: (url, method, req) => { seen.push(req);
          return { status: 200, headers: {}, body: supersetBody(url) }; } });
      check(label + " httpClient timeout 单位",
        seen.length > 0 && seen.every(r => platform === "loon"
          ? r.timeout >= 1000 : r.timeout <= 60),
        JSON.stringify(seen.map(r => r.timeout)));

      // 旁路头请求直接放行防重入
      const bypass = await runScenario({ platform, store: bridgeStore(),
        request: { url: "https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth",
          method: "POST", headers: { "X-Sky-Login-Bypass": "1" },
          body: "{}" } });
      check(label + " 旁路头放行", Object.keys(bypass.result).length === 0);
    }
    // 插件/模块规则与 Stash 覆写一一对应
    const plugin = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.plugin"), "utf8");
    const sgmod = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.sgmodule"), "utf8");
    const ov2 = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.stoverride"), "utf8");
    const ovMatches = [...ov2.matchAll(/- match: (.+)/g)].map(m => m[1].trim());
    const pluginRules = plugin.split("\n").filter(l => l.startsWith("http-"));
    const srRules = sgmod.split("\n").filter(l => l.startsWith("sky-"));
    check("Loon 插件 17 条规则与覆写对应、script-path 全带 ?v=1.12.0-r1",
      pluginRules.length === 17 &&
      ovMatches.every(pat => plugin.includes(pat.replace(/\//g, "\\/"))) &&
      plugin.includes('argument="platform=loon"') &&
      (plugin.match(/script-path=https:\/\/beisuye\.github\.io\/sky-multi-channel-login\/sky-multi-channel-login\.js\?v=1\.12\.0-r1/g) || []).length === 17 && !plugin.includes("axing" + "817") && !plugin.includes('muse.ai') && !plugin.includes('raw.githubusercontent'));
    check("小火箭模块 17 条规则与覆写对应、script-path 全带 ?v=1.12.0-r1",
      srRules.length === 17 &&
      ovMatches.every(pat => sgmod.includes("pattern=" + pat + ",")) &&
      sgmod.includes("argument=platform=shadowrocket") &&
      (sgmod.match(/script-path=https:\/\/beisuye\.github\.io\/sky-multi-channel-login\/sky-multi-channel-login\.js\?v=1\.12\.0-r1/g) || []).length === 17 && !sgmod.includes("axing" + "817") && !sgmod.includes('muse.ai') && !sgmod.includes('raw.githubusercontent'));
    const hosts11 = [
      "mgbsdk.matrix.netease.com", "beisuye.github.io",
      "mgb-g37.unisdk.netease.com",
      "service.mkey.163.com", "m.4399api.com", "joint.vivo.com.cn",
      "muc.heytap.com", "safe.heytap.com", "id.heytap.com",
      "titan.heytap.com", "open.kuaishou.com"];
    check("两平台 MITM 11 域名一致且无已删 .com 入口",
      hosts11.every(h => plugin.includes(h) && sgmod.includes(h)) &&
      !plugin.includes("sky-multi-channel-login.com") &&
      !sgmod.includes("sky-multi-channel-login.com") &&
      !plugin.includes("netease-panel") && !sgmod.includes("netease-panel") &&
      sgmod.includes("hostname = %APPEND%"));
  }

  {
    // ProxyPin 环境：onRequest/onResponse + File 落盘 + fetch 垫片
    const ppFiles = new Map();
    const makePpSandbox = (opts = {}) => {
      const sandbox = {
        console,
        // r5 超时测试用缩放定时器：脚本内 9-10 秒预算压缩到约 100ms
        // r6：noTimers 模拟 ProxyPin 环境定时器不触发
        setTimeout: opts.noTimers
          ? () => 0
          : opts.timerScale
          ? (fn, ms, ...a) => setTimeout(fn, Math.max(1, ms / opts.timerScale), ...a)
          : setTimeout,
        clearTimeout,
        File: (path) => ({
          exists: async () => ppFiles.has(path),
          existsSync: async () => ppFiles.has(path),
          create: async () => { if (!ppFiles.has(path)) ppFiles.set(path, ""); },
          createSync: async () => { if (!ppFiles.has(path)) ppFiles.set(path, ""); },
          readAsString: async () => ppFiles.get(path) || "",
          readAsStringSync: async () => ppFiles.get(path) || "",
          writeAsString: async (text) => { ppFiles.set(path, String(text)); },
          writeAsStringSync: async (text) => { ppFiles.set(path, String(text)); }
        }),
        getApplicationSupportDirectory: async () => "/app-support",
        fetch: opts.fetch || (async (url) => ({
          status: 200,
          headers: {},
          text: async () => supersetBody(String(url))
        }))
      };
      sandbox.globalThis = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(SCRIPT, sandbox,
        { filename: "sky-multi-channel-login.js" });
      return sandbox;
    };
    const pp = makePpSandbox();
    check("ProxyPin onRequest/onResponse 已注册",
      typeof pp.onRequest === "function" &&
      typeof pp.onResponse === "function");
    const ppCtx = { session: {} };
    // 面板 GET：请求放行上游，响应阶段替换为本地 HTML
    const panelReq = { method: "GET", host: "beisuye.github.io",
      path: "/sky-multi-channel-login", queries: {}, headers: {}, body: "" };
    await pp.onRequest(ppCtx, panelReq);
    const panelResp = { statusCode: 404, headers: {}, body: "not found" };
    await pp.onResponse(ppCtx, panelReq, panelResp);
    check("ProxyPin 面板本地应答替换上游响应",
      panelResp.statusCode === 200 &&
      panelResp.body.includes("Sky Multi-Channel Login") &&
      Number(panelResp.headers["Content-Length"]) ===
        Buffer.byteLength(panelResp.body));
    // 面板 API POST：请求体中和，响应阶段返回状态 JSON 且平台标识正确
    const statusReq = { method: "POST", host: "beisuye.github.io",
      path: "/sky-multi-channel-login/api/status", queries: {},
      headers: { "Content-Type": "application/json" }, body: "{}" };
    await pp.onRequest(ppCtx, statusReq);
    const statusResp = { statusCode: 404, headers: {}, body: "not found" };
    await pp.onResponse(ppCtx, statusReq, statusResp);
    const statusPayload = JSON.parse(statusResp.body);
    check("ProxyPin 状态接口平台标识",
      statusPayload.ok && statusPayload.platform === "proxypin" &&
      statusPayload.build === "1.12.0-r1");
    const settingsReq = { method: "POST", host: "beisuye.github.io",
      path: "/sky-multi-channel-login/api/settings", queries: {},
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rememberQr: false }) };
    await pp.onRequest(ppCtx, settingsReq);
    const settingsResp = { statusCode: 404, headers: {}, body: "not found" };
    await pp.onResponse(ppCtx, settingsReq, settingsResp);
    check("ProxyPin session 单键字符串存储（对齐原版）",
      typeof ppCtx.session.sky_multi_channel_login_store === "string" &&
      ppCtx.session.sky_multi_channel_login_store.includes(
        "sky_multi_channel_login"));
    check("ProxyPin 状态已落盘文件",
      [...ppFiles.values()].some((v) =>
        v.includes("sky_multi_channel_login")));
    // 华为秒登武装链：预置桥就绪状态文件，create_login 武装 -> query 确认
    ppFiles.clear();
    ppFiles.set("/app-support/sky_multi_channel_login_store.json",
      JSON.stringify(bridgeStore()));
    const pp2 = makePpSandbox();
    const ppCtx2 = { session: {} };
    const createReq = { method: "POST", host: "service.mkey.163.com",
      path: "/mpay/api/qrcode/create_login",
      queries: { jf_game_id: "ma75", cv: "c3.15.0" }, headers: {}, body: "{}" };
    await pp2.onRequest(ppCtx2, createReq);
    const createResp = { statusCode: 200, headers: {},
      body: JSON.stringify({ uuid: "uuid-proxypin", query_interval: 5 }) };
    await pp2.onResponse(ppCtx2, createReq, createResp);
    const queryReq = { method: "POST", host: "service.mkey.163.com",
      path: "/mpay/api/qrcode/query",
      queries: { uuid: "uuid-proxypin" }, headers: {}, body: "{}" };
    await pp2.onRequest(ppCtx2, queryReq);
    const queryResp = { statusCode: 200, headers: {},
      body: JSON.stringify({ qrcode: { status: 0 } }) };
    await pp2.onResponse(ppCtx2, queryReq, queryResp);
    const ppQuery = JSON.parse(queryResp.body);
    check("ProxyPin 华为 query 伪造确认",
      ppQuery.qrcode && ppQuery.qrcode.status === 2);
    // ProxyPin 配置单条宽正则（原版形态）+ 非目标直通 + 异常放行
    const ppCfg = JSON.parse(fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.proxypin.json"), "utf8"));
    const ppRule = Array.isArray(ppCfg) ? ppCfg[0] : ppCfg;
    check("ProxyPin 配置单条宽正则无全匹配、纯内嵌无 remoteUrl 且为新版",
      ppRule && ppRule.enabled === true &&
      typeof ppRule.url === "string" && !ppRule.url.includes(",") &&
      ppRule.url.startsWith("^(?:https://") &&
      ppRule.url.includes("mikasa\\.ackerman/login/onRecheckSuccess") &&
      ppRule.url.includes("beisuye\\.github\\.io/sky-multi-channel-login") &&
      ppRule.url.includes("service\\.mkey\\.163\\.com") &&
      new RegExp(ppRule.url.replace(/\*/g, ".*")).test(
        "https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth") &&
      !new RegExp(ppRule.url.replace(/\*/g, ".*")).test(
        "https://beisuye.github.io/sky-multi-channel-login/sky-multi-channel-login.js") &&
      !("remoteUrl" in ppRule) && ppRule.name.includes("1.12.0-r1") &&
      ppRule.script === SCRIPT && ppRule.script.includes('var VERSION = "1.12.0"') &&
      ppRule.script.includes('var BUILD = "1.12.0-r1"') && ppRule.name.includes("1.12.0-r1"));
    const ppRe = new RegExp(ppRule.url.replace(/\*/g, ".*"));
    check("ProxyPin 单条宽正则目标覆盖全且非目标不匹配",
      ["https://beisuye.github.io/sky-multi-channel-login",
       "https://beisuye.github.io/sky-multi-channel-login/",
       "https://beisuye.github.io/sky-multi-channel-login/api/status",
       "https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth",
       "https://mgb-g37.unisdk.netease.com/ma75/sdk/uni_sauth",
       "https://service.mkey.163.com/mpay/games/ma75/login_methods",
       "https://service.mkey.163.com/mpay/games/ma75/config",
       "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/uid123/info",
       "https://service.mkey.163.com/mpay/api/qrcode/create_login",
       "https://service.mkey.163.com/mpay/api/qrcode/query",
       "https://service.mkey.163.com/mpay/api/users/login/qrcode/exchange_token",
       "https://m.4399api.com/openapi/oauth-callback.html",
       "https://joint.vivo.com.cn/game-subaccount-login",
       "https://muc.heytap.com/__oppo_bridge/complete",
       "https://muc.heytap.com/account-external-sdk/login",
       "https://safe.heytap.com/x",
       "https://open.kuaishou.com/oauth2/authorize",
       "https://open.kuaishou.com/oauth2/web/api/grant",
       "https://beisuye.github.io/sky-multi-channel-login/kuaishou/callback/u5?code=x",
       "https://beisuye.github.io/sky-multi-channel-login/?game=g66",
       "http://mikasa.ackerman/login/onRecheckSuccess?auth_code=x"]
        .every(u => ppRe.test(u)) &&
      ["https://example.com/api/data",
       "https://beisuye.github.io/sky-multi-channel-login/sky-multi-channel-login.js",
       "https://mgbsdk.matrix.netease.com/netease-panel"]
        .every(u => !ppRe.test(u)));
    const ppFilesBefore = ppFiles.size;
    const otherReq = { method: "POST", host: "example.com",
      path: "/api/data", queries: { a: "1" },
      headers: { "Content-Type": "application/json" },
      body: "{\"x\":1}" };
    const otherReqCopy = JSON.stringify(otherReq);
    const otherOut = await pp.onRequest({ session: {} }, otherReq);
    const otherResp = { statusCode: 201, headers: { "X-A": "b" },
      body: "hello" };
    const otherRespOut = await pp.onResponse({ session: {} },
      otherReq, otherResp);
    check("ProxyPin 非目标流量直通（请求/响应原样、不落盘）",
      otherOut === otherReq && JSON.stringify(otherReq) === otherReqCopy &&
      otherRespOut === otherResp && otherResp.statusCode === 201 &&
      otherResp.body === "hello" && ppFiles.size === ppFilesBefore);
    const dlReq = { method: "GET", host: "beisuye.github.io",
      path: "/sky-multi-channel-login/sky-multi-channel-login.js",
      queries: { v: "1.8.0" }, headers: {}, body: "" };
    check("ProxyPin 同域静态文件直通不拦截",
      (await pp.onRequest({ session: {} }, dlReq)) === dlReq &&
      dlReq.body === "");
    // r3：改写 body 必须同步 rawBody，否则 ProxyPin 可能发原始字节
    const rwReq = { method: "POST", host: "beisuye.github.io",
      path: "/sky-multi-channel-login/api/status", queries: {},
      headers: { "Content-Type": "application/json" }, body: "{\"a\":1}",
      rawBody: [123, 34, 97, 34, 58, 49, 125] };
    await pp.onRequest(ppCtx, rwReq);
    check("ProxyPin 本地应答中和请求体不改 rawBody（对齐原版）",
      rwReq.body === "{}" &&
      Buffer.from(rwReq.rawBody).toString() === "{\"a\":1}");
    const rwResp = { statusCode: 404, headers: {}, body: "not found",
      rawBody: [110, 111, 116] };
    await pp.onResponse(ppCtx, rwReq, rwResp);
    check("ProxyPin 本地应答替换响应不改 rawBody（对齐原版）",
      Buffer.from(rwResp.rawBody).toString() === "not");
    // 对齐原版：uni_sauth 请求阶段 await prepare 现场改写，
    // rawBody 同步 + 时间戳刷新；fetch 为 fetchDirect 形态
    ppFiles.clear();
    ppFiles.set("/app-support/sky_multi_channel_login_store.json",
      JSON.stringify(bridgeStore()));
    const ppFetchSeen = [];
    const pp3 = makePpSandbox({
      fetch: (url, opts) => {
        ppFetchSeen.push({ url: String(url), opts });
        return Promise.resolve({ status: 200, headers: {},
          text: async () => supersetBody(String(url)) });
      }
    });
    const sauthReq = uniSauthRequest(baseBody);
    const pp3Ctx = { session: {} };
    const ppSauthReq = { method: "POST", host: "mgbsdk.matrix.netease.com",
      path: "/ma75/sdk/uni_sauth", queries: {},
      headers: Object.assign({}, sauthReq.headers),
      body: sauthReq.body,
      rawBody: Array.from(Buffer.from(sauthReq.body)) };
    await pp3.onRequest(pp3Ctx, ppSauthReq);
    check("ProxyPin uni_sauth 现场 prepare 改写且时间戳保留原值",
      JSON.parse(ppSauthReq.body).login_channel === "huawei" &&
      ppSauthReq.headers["X-Gas-Timestamp"] === "1700000000");
    check("ProxyPin fetchDirect 形态（无 redirect/signal、字符串 body、删 hop 头）",
      ppFetchSeen.length > 0 && ppFetchSeen.every(x =>
        !("redirect" in x.opts) && !("signal" in x.opts) &&
        (x.opts.body === undefined || typeof x.opts.body === "string") &&
        !Object.keys(x.opts.headers).some(k =>
          /^(content-length|connection|host)$/i.test(k))));
    check("ProxyPin 异常输入放行不中断",
      (await pp.onRequest(null, null)) === null &&
      (await pp.onResponse(null, null, otherResp)) === otherResp);
    // 面板检测预热缓存后，prepare 网络失败退回缓存改写（原版退缓存）
    await new Promise(r => setTimeout(r, 100));
    ppFiles.clear();
    ppFiles.set("/app-support/sky_multi_channel_login_store.json",
      JSON.stringify(bridgeStore()));
    let ppWarmFetchFail = false;
    const ppWarm = makePpSandbox({
      fetch: (url) => ppWarmFetchFail
        ? Promise.reject(new Error("network down"))
        : Promise.resolve({ status: 200, headers: {},
            text: async () => supersetBody(String(url)) })
    });
    const ppWarmCtx = { session: {} };
    const ppVerifyReq = { method: "POST", host: "beisuye.github.io",
      path: "/sky-multi-channel-login/api/account/verify", queries: {},
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "huawei" }) };
    await ppWarm.onRequest(ppWarmCtx, ppVerifyReq);
    const ppVerifyResp = { statusCode: 404, headers: {}, body: "not found" };
    await ppWarm.onResponse(ppWarmCtx, ppVerifyReq, ppVerifyResp);
    ppWarmFetchFail = true;
    const ppWarmSauthReq = { method: "POST",
      host: "mgbsdk.matrix.netease.com",
      path: "/ma75/sdk/uni_sauth", queries: {},
      headers: Object.assign({}, sauthReq.headers),
      body: sauthReq.body,
      rawBody: Array.from(Buffer.from(sauthReq.body)) };
    await ppWarm.onRequest(ppWarmCtx, ppWarmSauthReq);
    check("ProxyPin 检测预热后 prepare 失败退回缓存改写",
      JSON.parse(ppVerifyResp.body).ok === true &&
      JSON.parse(ppWarmSauthReq.body).login_channel === "huawei");
  }


  console.log("== 1.7.0 同步原版 v2.1.3 ==");
  const stateOf2 = (store) => JSON.parse(store.sky_multi_channel_login);
  // vivo 扫码信封 + 两段状态机 + authorize 兜底
  {
    const seen = [];
    let stateCalls = 0, confirmCalls = 0, unionCalls = 0;
    const http = (url, method, req) => {
      seen.push({ url, method, req });
      if (url.includes("/pass/QRCode/login/generateQRCode")) return jsonRes(
        { code: 0, data: { scanCodeNum: "scan-123" } },
        { "Set-Cookie": "vck=1; Path=/" });
      if (url.includes("/pass/QRCode/login/checkQRCodeState")) {
        stateCalls++;
        if (stateCalls === 1) return jsonRes({ code: 15015, msg: "waiting" });
        return jsonRes({ code: 0, data: { nickName: "vivo昵称", openid: "vivo-open" } });
      }
      if (url.includes("/pass/QRCode/login/checkUserConfirm")) {
        confirmCalls++;
        if (confirmCalls === 1) return jsonRes({ code: 15021, msg: "confirm" });
        return jsonRes({ code: 0, data: { openid: "vivo-open" } },
          { "Set-Cookie": "authck=2; Path=/" });
      }
      if (url.includes("joint.vivo.com.cn/h5/union/get")) {
        unionCalls++;
        if (unionCalls === 1) return jsonRes({ code: 9, msg: "no" });
        return jsonRes({ code: 0, data: { openId: "vivo-open", nickName: "vivo昵称",
          subAccounts: [{ subOpenId: "vsub-1", nickName: "小号一" },
            { subOpenId: "vsub-2", nickName: "小号二" }] } });
      }
      if (url.includes("/v3/web/login/authorize")) return { status: 302,
        headers: { Location: "https://joint.vivo.com.cn/game-subaccount-login?openid=vivo-open",
          "Set-Cookie": "authz=3; Path=/" }, body: "" };
      if (url.includes("joint.vivo.com.cn/h5/union/use")) return jsonRes(
        { code: 0, data: "vivo-open-token" });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start",
      { channel: "nearme_vivo", method: "qr" }, { http });
    const env = formOf(seen[0].req);
    check("vivo 扫码信封形态（encData hex/encKey RSA/encVer/头）",
      /^[0-9a-f]+$/.test(env.encData) && env.encData.length % 32 === 0 &&
      Buffer.from(env.encKey, "base64").length === 256 &&
      env.encVer === "1_1_2" &&
      seen[0].req.headers.Origin === "https://passport.vivo.com.cn" &&
      seen[0].req.headers["X-Requested-With"] === "XMLHttpRequest");
    check("vivo 二维码内容为 scanCodeNum 原串 + 网页副入口同页",
      started.payload.qrText === "scan-123" &&
      started.payload.url.includes("passport.vivo.com.cn") &&
      started.payload.urlLabel === "网页登录" &&
      started.payload.urlSamePage === true &&
      started.payload.message.includes("vivo账号"));
    let cur = await panelApi("/api/login/poll",
      { channel: "nearme_vivo", session: started.payload.session },
      { http, store: started.store });
    check("vivo 15015 等待扫码", cur.payload.status === "waiting");
    cur = await panelApi("/api/login/poll",
      { channel: "nearme_vivo", session: cur.payload.session },
      { http, store: cur.store });
    check("vivo 扫码成功转确认段", cur.payload.status === "waiting" &&
      cur.payload.message.includes("已扫码") &&
      stateOf2(cur.store).pendingLogin.nearme_vivo.stage === "confirm");
    cur = await panelApi("/api/login/poll",
      { channel: "nearme_vivo", session: cur.payload.session },
      { http, store: cur.store });
    check("vivo 15021 等待手机确认", cur.payload.status === "waiting");
    cur = await panelApi("/api/login/poll",
      { channel: "nearme_vivo", session: cur.payload.session },
      { http, store: cur.store });
    const vivoSaved = stateOf2(cur.store).accounts.nearme_vivo[0];
    check("vivo 确认成功 authorize 兜底后 union 保存小号",
      cur.payload.status === "done" && vivoSaved.uid === "vivo-open" &&
      vivoSaved.cred.subAccounts.length === 2 &&
      vivoSaved.cred.openToken === "vivo-open-token" &&
      vivoSaved.cred.cookie.includes("authz=3") &&
      seen.some(x => x.url.includes("/v3/web/login/authorize")));
    // 网页方式不申请二维码
    const webSeen = [];
    const web = await panelApi("/api/login/start",
      { channel: "nearme_vivo", method: "web" },
      { http: (url, method, req) => { webSeen.push(url); return jsonRes({}); } });
    check("vivo 网页登录同页副入口且不申请二维码",
      web.payload.urlSamePage === true && !web.payload.qrText &&
      webSeen.length === 0);
    // 过期 / 取消码
    for (const [code, stage, label] of [[15016, "scan", "15016 过期"],
        [15022, "confirm", "15022 取消"]]) {
      const h2 = (url) => {
        if (url.includes("generateQRCode")) return jsonRes(
          { code: 0, data: { scanCodeNum: "scan-x" } });
        if (url.includes("checkQRCodeState")) return jsonRes(
          stage === "scan" ? { code } : { code: 0, data: {} });
        if (url.includes("checkUserConfirm")) return jsonRes({ code });
        return jsonRes({});
      };
      let r = await panelApi("/api/login/start",
        { channel: "nearme_vivo", method: "qr" }, { http: h2 });
      r = await panelApi("/api/login/poll",
        { channel: "nearme_vivo", session: r.payload.session },
        { http: h2, store: r.store });
      if (stage === "confirm") r = await panelApi("/api/login/poll",
        { channel: "nearme_vivo", session: r.payload.session },
        { http: h2, store: r.store });
      check("vivo " + label + " 返回 expired", r.payload.status === "expired");
    }
    // 二维码申请失败回落网页
    const fail = await panelApi("/api/login/start",
      { channel: "nearme_vivo", method: "qr" },
      { http: () => jsonRes({ code: 500, msg: "busy" }) });
    check("vivo 二维码申请失败回落网页登录",
      fail.payload.ok && !fail.payload.qrText &&
      fail.payload.url.includes("passport.vivo.com.cn") &&
      fail.payload.message.includes("网页登录"));
  }
  // 九游：214 上次小号优先 + 分页、切号、两级续期、迁移合并
  {
    const seen = [];
    const page1 = Array.from({ length: 10 }, (_, i) =>
      ({ accountId: "uc-" + (i + 1), description: "号" + (i + 1) }));
    const http = ucMock({
      "system.getSecurityKey": () => ({ state: { code: 1 }, data: {} }),
      "si.apply": () => ({ state: { code: 1 }, data: { si: "si-1" } }),
      "unifiedAccount.loginBySmsCode": (plain) => {
        if (!plain.data.accountId) return { state: { code: 214 },
          data: { serviceTicket: "ticket-214", mobile: "13800000000",
            accountList: page1, totalCount: 12 } };
        return { state: { code: 1 }, data: { sid: "sid-9",
          accountId: plain.data.accountId, refreshToken: "rt-9",
          serviceTicket: "ticket-2", timeout: 3600, mobile: "13800000000" } };
      },
      "unifiedAccount.loginAccountSwitch": () => ({ state: { code: 1 },
        data: { accountList: page1, totalCount: 12 } }),
      "unifiedAccount.pageQueryGameAccount": (plain) => ({ state: { code: 1 },
        data: { accountList: [{ accountId: "uc-11", description: "号11" },
          { accountId: "uc-9x", accountRemark: "上次号" }], totalCount: 12 } })
    }, seen);
    const seed = ucSeedStore();
    const seedObj = JSON.parse(seed.sky_multi_channel_login);
    seedObj.accounts = { uc_platform: [{ id: "uc_platform:13800000000",
      uid: "13800000000", nick: "旧",
      cred: { passportKey: "13800000000", accountId: "uc-9x", sid: "old",
        subAccounts: [{ subOpenId: "uc-9x", nickName: "上次号" }] },
      updatedAt: 1 }] };
    seedObj.selected = { uc_platform: "uc_platform:13800000000" };
    seed.sky_multi_channel_login = JSON.stringify(seedObj);
    const logged = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "login", phone: "13800000000", smsCode: "123456" },
      { http, store: seed });
    const saved = stateOf2(logged.store).accounts.uc_platform;
    const loginCalls = seen.filter(x =>
      x.plain.service === "unifiedAccount.loginBySmsCode");
    check("九游 214 分页拉全量且上次小号优先",
      logged.payload.status === "done" && saved.length === 1 &&
      saved[0].cred.accountId === "uc-9x" &&
      saved[0].cred.subAccounts.length === 12 &&
      loginCalls[1].plain.data.accountId === "uc-9x" &&
      seen.some(x => x.plain.service ===
        "unifiedAccount.pageQueryGameAccount" && x.plain.data.page === 2));
  }
  {
    const seen = [];
    const http = ucMock({
      "system.getSecurityKey": () => ({ state: { code: 1 }, data: {} }),
      "si.apply": () => ({ state: { code: 1 }, data: { si: "si-1" } }),
      "unifiedAccount.loginByServiceTicket": (plain) => ({ state: { code: 1 },
        data: { sid: "sid-sub", accountId: plain.data.accountId,
          refreshToken: "rt-sub", serviceTicket: "ticket-3", timeout: 3600 } })
    }, seen);
    const seed = ucSeedStore();
    const o = JSON.parse(seed.sky_multi_channel_login);
    o.activeMode = "uc_platform";
    o.accounts = { uc_platform: [{ id: "uc_platform:13800000000",
      uid: "13800000000", nick: "13800000000-号一",
      cred: { passportKey: "13800000000", mobile: "13800000000",
        accountId: "uc-1", sid: "sid-1", refreshToken: "rt-1",
        serviceTicket: "ticket-1",
        subAccounts: [{ subOpenId: "uc-1", nickName: "号一" },
          { subOpenId: "uc-2", nickName: "号二" }] }, updatedAt: 1 }] };
    o.selected = { uc_platform: "uc_platform:13800000000" };
    seed.sky_multi_channel_login = JSON.stringify(o);
    const switched = await panelApi("/api/uc_sub",
      { sub: "uc-2" }, { http, store: seed });
    const saved = stateOf2(switched.store).accounts.uc_platform[0];
    check("九游 /api/uc_sub 切小号且主键不变",
      switched.payload.ok && saved.uid === "13800000000" &&
      saved.cred.accountId === "uc-2" && saved.cred.sid === "sid-sub" &&
      saved.cred.serviceTicket === "ticket-3" &&
      saved.nick.includes("号二") &&
      seen.some(x => x.plain.service ===
        "unifiedAccount.loginByServiceTicket" &&
        x.plain.data.silent === false));
    const noTicket = JSON.parse(JSON.stringify(o));
    delete noTicket.accounts.uc_platform[0].cred.serviceTicket;
    const seed2 = ucSeedStore();
    const o2 = JSON.parse(seed2.sky_multi_channel_login);
    Object.assign(o2, noTicket);
    seed2.sky_multi_channel_login = JSON.stringify(o2);
    const denied = await panelApi("/api/uc_sub",
      { subOpenId: "uc-2" }, { http, store: seed2 });
    check("九游缺 serviceTicket 切号提示重新登录",
      !denied.payload.ok && denied.payload.error.includes("serviceTicket"));
  }
  {
    // 两级续期：refreshLogin 失败 -> loginByServiceTicket；验证同步小号
    const seen = [];
    const http = ucMock({
      "system.getSecurityKey": () => ({ state: { code: 1 }, data: {} }),
      "si.apply": () => ({ state: { code: 1 }, data: { si: "si-1" } }),
      "ucid.user.refreshLogin": () => ({ state: { code: 0, msg: "rt dead" }, data: {} }),
      "unifiedAccount.loginByServiceTicket": () => ({ state: { code: 1 },
        data: { sid: "sid-renewed", accountId: "uc-1", refreshToken: "rt-2",
          serviceTicket: "ticket-9", timeout: 3600 } }),
      "unifiedAccount.loginAccountSwitch": () => ({ state: { code: 1 },
        data: { accountList: [{ accountId: "uc-1", description: "号一" },
          { accountId: "uc-2", description: "号二" },
          { accountId: "uc-3", description: "号三" }], totalCount: 3 } })
    }, seen);
    const seed = ucSeedStore();
    const o = JSON.parse(seed.sky_multi_channel_login);
    o.activeMode = "uc_platform";
    o.accounts = { uc_platform: [{ id: "uc_platform:13800000000",
      uid: "13800000000", nick: "九游",
      cred: { passportKey: "13800000000", accountId: "uc-1", sid: "sid-old",
        refreshToken: "rt-1", serviceTicket: "ticket-1",
        sidExpiresAt: Date.now() + 3600000,
        subAccounts: [{ subOpenId: "uc-1", nickName: "号一" }] },
      updatedAt: 1 }] };
    o.selected = { uc_platform: "uc_platform:13800000000" };
    seed.sky_multi_channel_login = JSON.stringify(o);
    const verified = await panelApi("/api/account/verify",
      { channel: "uc_platform" }, { http, store: seed });
    const saved = stateOf2(verified.store).accounts.uc_platform[0];
    check("九游两级续期 + 刷新验证同步小号列表",
      verified.payload.ok && verified.payload.message.includes("已同步 3 个小号") &&
      saved.cred.sid === "sid-renewed" && saved.cred.subAccounts.length === 3 &&
      seen.filter(x => x.plain.service === "ucid.user.refreshLogin").length === 1 &&
      seen.filter(x => x.plain.service ===
        "unifiedAccount.loginByServiceTicket").length === 1);
  }
  {
    // 旧条目迁移合并：同手机号两条 + 无手机号孤儿并入
    const store = seedState({ activeMode: "uc_platform",
      accounts: { uc_platform: [
        { id: "uc_platform:uc-1", uid: "uc-1", nick: "旧一",
          cred: { accountId: "uc-1", phone: "13800000000", sid: "s1",
            subAccounts: [{ subOpenId: "uc-1", nickName: "号一" },
              { subOpenId: "uc-2", nickName: "号二" }] }, updatedAt: 1 },
        { id: "uc_platform:uc-2", uid: "uc-2", nick: "旧二",
          cred: { accountId: "uc-2", phone: "13800000000", sid: "s2",
            serviceTicket: "ticket-old",
            subAccounts: [{ subOpenId: "uc-2", nickName: "号二" }] },
          updatedAt: 2 },
        { id: "uc_platform:uc-orphan", uid: "uc-orphan", nick: "孤儿",
          cred: { accountId: "uc-2" }, updatedAt: 3 }
      ] },
      selected: { uc_platform: "uc_platform:uc-1" } });
    const st = await panelApi("/api/status", {}, { store });
    const ucCh = st.payload.channels.find(c => c.id === "uc_platform");
    check("九游旧条目合并补齐 passportKey 不留孤儿",
      ucCh.accounts.length === 1 &&
      ucCh.accounts[0].uid === "13800000000" &&
      ucCh.accounts[0].id === "uc_platform:13800000000" &&
      ucCh.accounts[0].selected === true &&
      ucCh.accounts[0].subAccounts.length === 2 &&
      ucCh.accounts[0].subOpenId === "uc-1");
  }
  // 荣耀 need_grant 全链
  {
    let silentCalls = 0;
    const silentForms = [];
    const http = (url, method, req) => {
      if (url.includes("/DimensionalCode/getqrInfo")) return jsonRes({
        qrToken: "honor-qr-token",
        content: "https://example.invalid/honor?qRCode=honor-qr&qrSiteID=1" });
      if (url.includes("/DimensionalCode/async")) return jsonRes({
        resultCode: "0", userID: "honor-user", userAccount: "h@example.invalid",
        accountType: "0", siteID: "1", code: "honor-code", riskToken: "risk-1" });
      if (url.includes("/loginByQrCode")) return { status: 200, headers: {},
        body: "<Resp><serviceToken>honor-service-token-1234567890</serviceToken>" +
          "<userID>honor-user</userID><nickName>荣耀测试</nickName></Resp>" };
      if (url.includes("/oauth2/v3/silent_token")) {
        silentCalls++;
        silentForms.push(formOf(req));
        if (silentCalls === 1) return jsonRes({ error: "1301" });
        if (silentCalls === 2) return jsonRes({ error: "9999" });
        return jsonRes({ code: "honor-oauth-code" });
      }
      if (url.includes("/aggregate/login")) return jsonRes({
        errorCode: 0, loginData: { errorCode: 0, data: {
          unionToken: { openId: "honor-open", token: "honor-union-token" },
          displayName: "荣耀聚合昵称" } } });
      return jsonRes({});
    };
    const started = await panelApi("/api/login/start",
      { channel: "honor_sdk" }, { http });
    let cur = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: started.payload.session },
      { http, store: started.store });
    check("荣耀 1301 返回 need_grant 且暂存不回传面板",
      cur.payload.status === "need_grant" &&
      !JSON.stringify(cur.payload).includes("honor-service-token") &&
      !!stateOf2(cur.store).pendingLogin.honor_sdk.grantCred &&
      silentForms[0].isPermissionGranted === undefined);
    cur = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: cur.payload.session, confirm: 1 },
      { http, store: cur.store });
    check("荣耀确认授权失败保留 need_grant 可重试",
      cur.payload.status === "need_grant" &&
      silentForms[1].isPermissionGranted === "1" &&
      !!stateOf2(cur.store).pendingLogin.honor_sdk.grantCred);
    cur = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: cur.payload.session, confirm: 1 },
      { http, store: cur.store });
    check("荣耀确认授权重试成功保存账号",
      cur.payload.status === "done" &&
      stateOf2(cur.store).accounts.honor_sdk[0].cred.unionToken.openId ===
        "honor-open");
    // 关弹窗清暂存 + 过期
    const started2 = await panelApi("/api/login/start",
      { channel: "honor_sdk" }, { http: (url, method, req) => {
        if (url.includes("/oauth2/v3/silent_token")) return jsonRes({ error: "1301" });
        return http(url, method, req);
      } });
    let cur2 = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: started2.payload.session },
      { http: (url, method, req) => {
        if (url.includes("/oauth2/v3/silent_token")) return jsonRes({ error: "1301" });
        return http(url, method, req);
      }, store: started2.store });
    const cancelled = await panelApi("/api/login/cancel",
      { channel: "honor_sdk" }, { store: cur2.store });
    check("关弹窗清荣耀授权暂存",
      cancelled.payload.ok &&
      !stateOf2(cancelled.store).pendingLogin.honor_sdk);
    const expiredStore = seedState({ pendingLogin: { honor_sdk: {
      stage: "grant", grantCred: { serviceToken: "x".repeat(30), siteId: "1",
        userId: "u", nick: "n", unionToken: null },
      grantUid: "u", grantNick: "n", grantAt: Date.now() - 301000 } } });
    const expired = await panelApi("/api/login/poll",
      { channel: "honor_sdk", session: { pending: true }, confirm: 1 },
      { store: expiredStore });
    check("荣耀授权暂存超 5 分钟过期", expired.payload.status === "expired");
    // 续期不自动授权
    const forms = [];
    const prepStore = seedState({ activeMode: "honor_sdk",
      accounts: { honor_sdk: [{ id: "honor_sdk:u1", uid: "u1", nick: "荣耀",
        cred: { serviceToken: "honor-service-token-1234567890", siteId: "1",
          userId: "u1", unionToken: null }, updatedAt: 1 }] },
      selected: { honor_sdk: "honor_sdk:u1" } });
    const verified = await panelApi("/api/account/verify",
      { channel: "honor_sdk" }, { store: prepStore, http: (url, method, req) => {
        if (url.includes("/oauth2/v3/silent_token")) {
          forms.push(formOf(req));
          return jsonRes({ error: "1301" });
        }
        return jsonRes({});
      } });
    check("荣耀续期不自动授权（无 isPermissionGranted）",
      !verified.payload.ok && forms.length === 1 &&
      forms[0].isPermissionGranted === undefined);
  }
  // 面板：轮询恢复 / 检查更新 / 文案 / 下拉 / 授权按钮 + 生成页解析
  {
    const { result } = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/",
      method: "GET", headers: {} } });
    const html = result.response.body;
    let panelJsOk = false;
    try {
      new vm.Script(html.match(/<script>([\s\S]*)<\/script>/)[1]);
      panelJsOk = true;
    } catch (e) {}
    check("1.7.0 生成页 JS 可解析", panelJsOk);
    check("切回标签页恢复轮询（事件/节流/超时/序号/取消）",
      html.includes('document.addEventListener("visibilitychange"') &&
      html.includes('window.addEventListener("pageshow",resumeQrPoll)') &&
      html.includes('window.addEventListener("focus",resumeQrPoll)') &&
      html.includes("now-lastResumeAt<300") &&
      html.includes("AbortController") && html.includes("isLong?18000:10000") &&
      html.includes("seq!==pollSeq") &&
      html.includes("pollAbort.abort()") &&
      html.includes("schedulePoll(isLong?600:1800)") &&
      html.includes("isLong?18000:10000") &&
      html.includes("now-pollStartedAt<12000"));
    check("手动检查更新只查自研 version.json 三种结果",
      html.includes('id="checkUpdateBtn"') && html.includes("检查更新") &&
      html.includes("https://beisuye.github.io/sky-multi-channel-login/version.json?_=") &&
      html.includes('cache:"no-store"') && html.includes("},8000)") &&
      html.includes("已是最新版本") && html.includes("发现新版本") &&
      html.includes("检查失败") &&
      !SCRIPT.includes("dl.naptila") &&
      !SCRIPT.includes("raw.githubusercontent.com/Naptila"));
    check("九游小号下拉 + 荣耀确认授权按钮 + 文案弱化品牌",
      html.includes('id=\\"subSel\\"') && html.includes("/api/uc_sub") &&
      html.includes("小号：") && html.includes("grantBtn") &&
      html.includes("确认授权") && html.includes("confirm:1") &&
      SCRIPT.includes("任意手机扫码") &&
      !SCRIPT.includes("用华为手机扫码") &&
      !SCRIPT.includes("用荣耀手机扫码"));
    const vinfo = JSON.parse(fs.readFileSync(
      path.join(__dirname, "..", "version.json"), "utf8"));
    const readme = fs.readFileSync(
      path.join(__dirname, "..", "README.md"), "utf8");
    const spec = fs.readFileSync(
      path.join(__dirname, "..", "SPEC.md"), "utf8");
    check("version.json 与脚本/规则/README/SPEC 一致性",
      vinfo.version === "1.12.0" && !!vinfo.summary &&
      Array.isArray(vinfo.changelog) && vinfo.changelog.length >= 5 &&
      SCRIPT.includes('var VERSION = "1.12.0"') &&
      SCRIPT.includes('var BUILD = "1.12.0-r1"') &&
      vinfo.summary.includes("1.12.0-r1") && vinfo.summary.includes("loopback") &&
      readme.includes("当前版本 **1.12.0**") && readme.includes("1.10.0-r1") &&
      spec.includes("29. Stash tun loopback") && spec.includes("28. 同步原版 v2.2.1") && spec.includes("643eafc") &&
      spec.includes("26.6 1.10.0-r1") && readme.includes("1.10.0") &&
      spec.includes("1.10.0") && spec.includes("6bc16d6") &&
      readme.includes("同步原版 Naptila/netease-android v2.1.3") &&
      spec.includes("同步原版 v2.1.3（1.7.0）") &&
      spec.includes("893d785"));
    const vreq = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/version.json",
      method: "GET", headers: {} } });
    check("version.json 静态文件不被面板拦截",
      Object.keys(vreq.result).length === 0);
  }


  console.log("== 1.10.0 多游戏与 v2.2.0 同步 ==");
  {
    const matrix = {
      ma75: ["ios","official","huawei","honor_sdk","nearme_vivo","bilibili_sdk","4399com","uc_platform","m233","myapp"],
      g66: ["ios","official","huawei","honor_sdk","nearme_vivo","oppo","4399com","uc_platform","myapp"],
      h55: ["ios","official","huawei","honor_sdk","nearme_vivo","oppo","bilibili_sdk","4399com","uc_platform","myapp"],
      g37: ["ios","official","huawei","honor_sdk","nearme_vivo","oppo","bilibili_sdk","4399com","myapp"],
      u5: ["ios","official","huawei","honor_sdk","nearme_vivo","oppo","4399com","kuaishou_new","m233","myapp"],
      ma78: ["ios","official","huawei","honor_sdk","nearme_vivo","uc_platform"]
    };
    let matrixOk = true, gamesOk = true;
    for (const gid of Object.keys(matrix)) {
      const st = await panelApi("/api/status", { game: gid }, { store: seedState() });
      const ids = (st.payload.channels || []).map(c => c.id);
      if (JSON.stringify(ids) !== JSON.stringify(matrix[gid])) matrixOk = false;
      if (!st.payload.games || st.payload.games.length !== 6 ||
          st.payload.activeGame !== gid || !st.payload.game.appScheme) gamesOk = false;
    }
    check("六游戏渠道矩阵与原版一致", matrixOk);
    check("status 返回六游戏列表与当前游戏 scheme", gamesOk);
    const ma75 = await panelApi("/api/status", { game: "ma75" }, { store: seedState() });
    const ma75ids = ma75.payload.channels.map(c => c.id);
    check("光遇无 OPPO/快手假入口", !ma75ids.includes("oppo") && !ma75ids.includes("kuaishou_new"));
    const badMode = await panelApi("/api/mode", { game: "ma75", mode: "oppo" }, { store: seedState() });
    check("跨游戏渠道模式被拒绝", badMode.payload.ok === false);
    const badLogin = await panelApi("/api/login/start", { game: "g66", channel: "kuaishou_new" }, { store: seedState() });
    check("快手只挂蛋仔派对、跨游戏登录被拒绝", badLogin.payload.ok === false);
    // per-game 状态隔离：g66 切 oppo 不影响 ma75
    const switched = await panelApi("/api/mode", { game: "g66", mode: "oppo" }, { store: seedState() });
    const back = await panelApi("/api/status", { game: "ma75" }, { store: switched.store });
    const g66st = await panelApi("/api/status", { game: "g66" }, { store: switched.store });
    check("per-game 模式隔离不串游戏", switched.payload.ok &&
      g66st.payload.activeMode === "oppo" && back.payload.activeMode === "ios");
    const ks = await panelApi("/api/login/start", { game: "u5", channel: "kuaishou_new" }, { store: seedState() });
    check("快手 start 返回授权 URL", ks.payload.ok && typeof ks.payload.url === "string" &&
      ks.payload.url.includes("open.kuaishou.com"), JSON.stringify(ks.payload).slice(0,200));
    const panel = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/", method: "GET", headers: {} } });
    const html = panel.result.response.body;
    check("面板关键元素齐全（tabs/记住扫码/打开游戏/检查更新/自检/ProxyPin提示）",
      html.includes('id="gameTabs"') && html.includes("记住扫码账号") &&
      html.includes('id="openApp"') && html.includes('id="checkUpdateBtn"') &&
      html.includes("自检诊断") && !html.includes("自检修复向导") && html.includes("ProxyPin 使用顺序") &&
      html.includes("--accent:#22c55e"));
  }


  console.log("== 1.10.0 v2.2.0 四项 ==");
  {
    const jwt = (exp) => {
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return b64({ alg: "none" }) + "." + b64({ exp }) + ".sig";
    };
    const exchReq = { url: "https://service.mkey.163.com/mpay/api/users/login/qrcode/exchange_token?jf_game_id=ma75",
      method: "POST", headers: {}, body: "{}" };
    const exchResp = (uid) => ({ status: 200, headers: {}, body: JSON.stringify({
      user: { id: uid, login_channel: "huawei", pc_ext_info: {
        extra_unisdk_data: JSON.stringify({ SAUTH_JSON: JSON.stringify({
          sdkuid: uid, login_channel: "huawei", app_channel: "huawei",
          sessionid: "sess-" + uid, sdk_version: "6.1.0.301",
          access_token: "at-" + uid }) }) } },
      ext_info: {} }) });
    // 记住开启 + iOS 模式扫第三方也保存，展示名/ login_type 同步
    const saved1 = await runScenario({
      store: seedState({ activeMode: "ios" }),
      request: exchReq, response: exchResp("uid123456") });
    const st1 = JSON.parse(saved1.store.sky_multi_channel_login);
    const rec1 = st1.savedQrUsers && st1.savedQrUsers.uid123456;
    const modBody = JSON.parse(saved1.result.body || "{}");
    check("第三方扫码持久化保存（iOS模式+记住开启）",
      !!rec1 && rec1.channel === "huawei" &&
      rec1.qrUser.display_username === "华为扫码(3456)" &&
      rec1.qrUser.login_type === 17 &&
      st1.savedQrSauth.uid === "uid123456" &&
      modBody.user.login_type === 17 &&
      modBody.user.display_username === "华为扫码(3456)" &&
      modBody.ext_info.is_remember === true);
    // 上限 10：预置 10 个旧记录，新增后删最旧
    const olds = {};
    for (let i = 0; i < 10; i++) {
      olds["old" + i] = { gameId: "ma75", channel: "huawei", uid: "old" + i,
        sauth: { sdkuid: "old" + i }, qrUser: {}, createdAt: 1000 + i };
    }
    const saved2 = await runScenario({
      store: seedState({ activeMode: "official", savedQrUsers: olds }),
      request: exchReq, response: exchResp("newuid9999") });
    const st2 = JSON.parse(saved2.store.sky_multi_channel_login);
    check("持久化单游戏上限 10 个删最旧",
      Object.keys(st2.savedQrUsers).length === 10 &&
      !st2.savedQrUsers.old0 && !!st2.savedQrUsers.newuid9999 &&
      !!st2.savedQrUsers.old9);
    // 重开本地应答：official 命中、渠道模式不注入、logout/user_center
    const recSeed = { gameId: "ma75", channel: "huawei", uid: "uid123456",
      sauth: { sdkuid: "uid123456", login_channel: "huawei",
        app_channel: "huawei", sessionid: "sess1", sdk_version: "6" },
      qrUser: { login_type: 17, display_username: "华为扫码(3456)" },
      qrExtInfo: { is_remember: true }, createdAt: Date.now() };
    const guReq = (sub) => ({ method: "GET", headers: {},
      url: "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/uid123456" + sub });
    const gu1 = await runScenario({
      store: seedState({ activeMode: "official",
        savedQrUsers: { uid123456: recSeed }, savedQrSauth: recSeed }),
      request: guReq("/info") });
    const gu1Body = JSON.parse(gu1.result.response.body);
    const gu2 = await runScenario({
      store: seedState({ activeMode: "huawei",
        savedQrUsers: { uid123456: recSeed } }),
      request: guReq("/info") });
    const gu3 = await runScenario({
      store: seedState({ activeMode: "official",
        savedQrUsers: { uid123456: recSeed } }),
      request: guReq("/logout") });
    const gu4 = await runScenario({
      store: seedState({ activeMode: "official",
        savedQrUsers: { uid123456: recSeed } }),
      request: guReq("/user_center") });
    check("记住扫码重开本地应答与模式门控",
      gu1Body.user.display_username === "华为扫码(3456)" &&
      gu1Body.ext_info.is_remember === true &&
      // 渠道模式无已保存渠道账号（桥未就绪）仍透传，不误应答
      Object.keys(gu2.result).length === 0 &&
      JSON.parse(gu3.result.response.body).code === 0 &&
      JSON.parse(gu4.result.response.body).user.login_type === 17);
    // uni_sauth 保存注入 + 临近过期续期 + 成功回存 refresh_token
    const nowSec = Math.floor(Date.now() / 1000);
    const recExp = Object.assign({}, recSeed, {
      refreshToken: jwt(nowSec + 86400 * 20),
      sauth: Object.assign({}, recSeed.sauth,
        { access_token: jwt(nowSec - 3600) }) });
    const shared = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: recExp }, savedQrSauth: recExp });
    let refreshSeen = null;
    const uniReq = uniSauthRequest(Object.assign({}, baseBody,
      { sdkuid: "uid123456" }));
    const uni1 = await runScenario({ sharedStore: shared, request: uniReq,
      http: (url, method, req) => {
        refreshSeen = { url, body: req.body };
        return jsonRes({ code: 200, access_token: "new-access-token" });
      } });
    const uni1Body = JSON.parse(uni1.result.body || "{}");
    check("保存扫码 uni_sauth 注入并临近过期自动续期",
      uni1Body.login_channel === "huawei" &&
      uni1Body.sdkuid === "uid123456" &&
      uni1Body.access_token === "new-access-token" &&
      refreshSeen && refreshSeen.url.includes("/ma75/sdk/iam/oauth2/refresh"));
    const loginJson = Buffer.from(JSON.stringify({
      sdkuid: "uid123456", username: "tester",
      oauth2: { refresh_token: "rt-rolled" }, props: {} })).toString("base64");
    await runScenario({ sharedStore: shared, request: uniReq,
      response: { status: 200, headers: {}, body: JSON.stringify(
        { code: 200, unisdk_login_json: loginJson }) } });
    const stAfter = JSON.parse(shared.sky_multi_channel_login);
    check("登录成功回存滚动 refresh_token",
      stAfter.savedQrUsers.uid123456.refreshToken === "rt-rolled" &&
      stAfter.savedQrUsers.uid123456.sauth.access_token === "new-access-token");
    // 401 清失效记录
    const shared401 = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: recSeed }, savedQrSauth: recSeed });
    await runScenario({ sharedStore: shared401, request: uniReq });
    await runScenario({ sharedStore: shared401, request: uniReq,
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 401 }) } });
    const st401 = JSON.parse(shared401.sky_multi_channel_login);
    check("uni_sauth 401 清失效保存记录",
      !st401.savedQrUsers.uid123456 && !st401.savedQrSauth);
    // 面板记住开关显隐（渠道模式隐藏）
    const panel = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/",
      method: "GET", headers: {} } });
    const phtml = panel.result.response.body;
    check("切第三方渠道隐藏记住开关、两栏与启用语义不回退",
      phtml.includes('id="rememberRow"') &&
      phtml.includes('$("rememberRow").style.display=isChannel?"none":""') &&
      phtml.includes("grid-template-columns:repeat(3,minmax(0,1fr))") &&
      phtml.includes("data-enable") && !phtml.includes("未实测"));
  }
  {
    // OPPO 风控：need_captcha -> need_verify -> judge -> 无 idToken 换票
    const seen = [];
    let gameLoginCalls = 0;
    const oppoHttp = (url, method, req) => {
      seen.push(url);
      if (url.includes("generate-qrcode")) {
        return jsonRes({ code: 200, data: { qid: "qid1",
          qrcodeUrl: "https://example.invalid/qr.png" } });
      }
      if (url.includes("check-qrcode")) {
        return jsonRes({ code: 200, data: { qrCodeStatus: "CONFIRMED" } });
      }
      if (url.includes("/identity/v1/authn/check")) {
        // 解信封看 captchaCode 是否带上
        const storeRaw = oppoStore.sky_multi_channel_login;
        const sess = JSON.parse(storeRaw).pendingLogin["g66:oppo"];
        const payload = JSON.parse(req.body);
        const enc = Buffer.from(payload.split(".")[2], "base64");
        const decipher = crypto.createDecipheriv("aes-128-ctr",
          Buffer.from(sess.aesKey, "utf8"), Buffer.from(sess.aesIv, "utf8"));
        const plain = JSON.parse(Buffer.concat(
          [decipher.update(enc), decipher.final()]).toString("utf8"));
        seen.push("checkPlain:" + JSON.stringify(plain));
        if (!plain.captchaCode) return jsonRes({ code: 101001, data: {} });
        return jsonRes({ code: 200, data: { processToken: "pt1" } });
      }
      if (url.includes("/identity/v1/authn/validate")) {
        return jsonRes({ code: 200,
          data: { verificationUrl: "https://id.heytap.com/x" } });
      }
      if (url.includes("/completion/v1/redirect-judge")) {
        return jsonRes({ code: 200, data: { ticket: "ticket2" } });
      }
      if (url.includes("/identity/v1/authn/login")) {
        return jsonRes({ code: 200, data: { ssoid: "sso1",
          userName: "OPPO号",
          secondaryTokenMap: { "com.heytap.htms": "sec-old" } } });
      }
      if (url.includes("/api/token/refresh")) {
        return jsonRes({ success: true, data: {
          secondaryTokenMap: { "com.heytap.htms": "sec-new" } } });
      }
      if (url.includes("/gamesdk/v2/user/login")) {
        gameLoginCalls++;
        if (gameLoginCalls === 1) {
          return jsonRes({ code: "500", msg: "expired" });
        }
        return jsonRes({ code: "200", ticket: "gticket",
          userDto: { userName: "OPPO号", age: 22 },
          gameAccounts: [{ id: "ga1", accountName: "GU1" }] });
      }
      if (url.includes("account-latest-role")) {
        return jsonRes({ code: "200", accountMsgDtoList: [
          { accountId: "ga1", accountName: "GU1", roleName: "角色",
            loginTime: 5 }] });
      }
      return jsonRes({ code: 200, data: {} });
    };
    const oppoStore = seedState({ activeGame: "g66" });
    const start = await panelApi("/api/login/start",
      { game: "g66", channel: "oppo", method: "qr" },
      { store: oppoStore, http: oppoHttp });
    Object.assign(oppoStore, start.store);
    const poll1 = await panelApi("/api/login/poll",
      { game: "g66", channel: "oppo" },
      { store: oppoStore, http: oppoHttp });
    Object.assign(oppoStore, poll1.store);
    check("OPPO check 风控回 need_captcha 滑块参数",
      start.payload.ok && poll1.payload.status === "need_captcha" &&
      poll1.payload.captchaAppId === "4060aaa7cc8011b8664cb83cf655c3c0" &&
      poll1.payload.captchaDomain.includes("captcha-sec.heytapmobi.com"),
      JSON.stringify(poll1.payload).slice(0, 200));
    const poll2 = await panelApi("/api/login/poll",
      { game: "g66", channel: "oppo", captcha: "captcha-code-1" },
      { store: oppoStore, http: oppoHttp });
    Object.assign(oppoStore, poll2.store);
    check("OPPO 滑块通过后 validate 二次校验回 need_verify",
      poll2.payload.status === "need_verify" &&
      poll2.payload.verifyUrl.includes("identify-engine-web") &&
      poll2.payload.verifyUrl.includes("processToken=pt1") &&
      seen.some(x => x.includes('"captchaCode":"captcha-code-1"')),
      JSON.stringify(poll2.payload).slice(0, 200));
    const poll3 = await panelApi("/api/login/poll",
      { game: "g66", channel: "oppo", verifyTicket: "vticket",
        processToken: "pt1" },
      { store: oppoStore, http: oppoHttp });
    const oppoState = JSON.parse(poll3.store.sky_multi_channel_login);
    const oppoAcct = oppoState.games.g66.accounts.oppo[0];
    check("OPPO 二次校验完成无 idToken 靠 refresh 换票保存",
      poll3.payload.status === "done" && !!oppoAcct &&
      oppoAcct.cred.authorized === false &&
      oppoAcct.cred.chosenAccountId === "ga1" &&
      seen.some(x => x.includes("redirect-judge")) &&
      seen.some(x => x.includes("/api/token/refresh")),
      JSON.stringify(poll3.payload).slice(0, 200));
    const panel = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/",
      method: "GET", headers: {} } });
    const phtml = panel.result.response.body;
    check("面板 OPPO 滑块与二次校验 UI 齐全",
      phtml.includes("showOppoCaptcha") && phtml.includes("openOppoVerify") &&
      phtml.includes("dx-captcha/index.js") &&
      phtml.includes("identify$$channel_loaded$$") &&
      phtml.includes("need_captcha") && phtml.includes("need_verify"));
  }
  {
    // 明日之后九游参数 + vivo 同步 + prepare channel 输出
    check("明日之后九游与 vivo 参数同步",
      SCRIPT.includes("uc_game_id: 833255") &&
      SCRIPT.includes('app_channel: "allysdk.uc_platform"') &&
      SCRIPT.includes('package_name: "com.netease.mrzh.vivo", sdk_version: "4.9.1.0"'));
    const g66Body = { gameid: "g66", platform: "ios",
      login_channel: "netease", app_channel: "app_store",
      source_app_channel: "app_store", source_platform: "ios",
      sdkuid: "x", sessionid: "y", sdk_version: "1.0" };
    const g66Json = JSON.stringify(g66Body);
    const g66Sign = crypto.createHmac("sha256",
      "-BQb6RCHHhYI1ADS6pJigOehE-sITVya")
      .update("POST/g66/sdk/uni_sauth" + g66Json + "\n1700000000\nnonce123")
      .digest("hex");
    const g66Store = seedState({ activeGame: "g66", games: { g66: {
      activeMode: "uc_platform",
      accounts: { uc_platform: [{ id: "uc_platform:phone1", uid: "phone1",
        nick: "九游号", cred: { sid: "sid1", accountId: "aid1",
          sidExpiresAt: Date.now() + 3600000 } }] },
      selected: { uc_platform: "uc_platform:phone1" } } } });
    const g66Uni = await runScenario({ store: g66Store, request: {
      url: "https://mgbsdk.matrix.netease.com/g66/sdk/uni_sauth",
      method: "POST",
      headers: { "X-Client-Sign": g66Sign,
        "X-Gas-Timestamp": "1700000000", "X-Gas-Nonce": "nonce123" },
      body: g66Json } });
    const g66Out = JSON.parse(g66Uni.result.body || "{}");
    check("明日之后九游 prepare 输出 login/app channel 与 sdk 版本",
      g66Out.login_channel === "uc_platform" &&
      g66Out.app_channel === "allysdk.uc_platform" &&
      g66Out.sdk_version === "9.7.8.0" && g66Out.sdkuid === "aid1",
      JSON.stringify(g66Out).slice(0, 200));
    // 九游风控提示（发短信 112 / 登录 213）
    const seenSms = [];
    const sms = await panelApi("/api/login/start",
      { game: "g66", channel: "uc_platform", step: "send",
        phone: "13800000000" },
      { store: ucSeedStore(), http: ucMock({
        "unifiedAccount.sendSmsCode": () =>
          ({ state: { code: 112, msg: "risk" }, data: {} }) }, seenSms) });
    check("九游发短信风控明确提示不重发",
      !sms.payload.ok && sms.payload.error.includes("九游安全风控(code=112)") &&
      seenSms.filter(x => x.plain.service ===
        "unifiedAccount.sendSmsCode").length === 1,
      JSON.stringify(sms.payload).slice(0, 200));
    const seenLogin = [];
    const ucLogin = await panelApi("/api/login/start",
      { game: "g66", channel: "uc_platform", step: "login",
        phone: "13800000000", smsCode: "123456" },
      { store: ucSeedStore(), http: ucMock({
        "unifiedAccount.loginBySmsCode": () =>
          ({ state: { code: 213, msg: "risk" }, data: {} }) }, seenLogin) });
    check("九游登录风控明确提示",
      !ucLogin.payload.ok &&
      ucLogin.payload.error.includes("九游安全风控(code=213)"),
      JSON.stringify(ucLogin.payload).slice(0, 200));
  }
  {
    // 华为/荣耀扫码超时状态同步：申请重试一次、长轮询超时等待
    let hwCreate = 0;
    const hwHttp = (url) => {
      if (url.includes("getqrInfo")) {
        hwCreate++;
        if (hwCreate === 1) throw new Error("timeout");
        return jsonRes({ qrToken: "hwtok", content: "https://example.invalid/hw",
          qrCode: "hwqr" });
      }
      if (url.includes("/DimensionalCode/async")) throw new Error("timeout");
      return jsonRes({});
    };
    const hwStart = await panelApi("/api/login/start",
      { channel: "huawei", method: "qr" },
      { store: seedState(), http: hwHttp });
    const hwPoll = await panelApi("/api/login/poll",
      { channel: "huawei", session: hwStart.payload.session },
      { store: hwStart.store, http: hwHttp });
    check("华为二维码申请重试一次且长轮询超时保持等待",
      hwStart.payload.ok && hwCreate === 2 &&
      hwPoll.payload.status === "waiting",
      JSON.stringify(hwPoll.payload).slice(0, 200));
    let honorCreate = 0;
    const honorHttp = (url) => {
      if (url.includes("getqrInfo")) {
        honorCreate++;
        if (honorCreate === 1) throw new Error("timeout");
        return jsonRes({ qrToken: "hotok",
          content: "https://example.invalid/ho?qRCode=hoqr&qrSiteID=1" });
      }
      if (url.includes("/DimensionalCode/async")) throw new Error("timeout");
      return jsonRes({});
    };
    const hoStart = await panelApi("/api/login/start",
      { channel: "honor_sdk", method: "qr" },
      { store: seedState(), http: honorHttp });
    const hoPoll = await panelApi("/api/login/poll",
      { channel: "honor_sdk" },
      { store: hoStart.store, http: honorHttp });
    check("荣耀二维码申请重试一次且长轮询超时保持等待",
      hoStart.payload.ok && honorCreate === 2 &&
      hoPoll.payload.status === "waiting",
      JSON.stringify(hoPoll.payload).slice(0, 200));
    const panel = await runScenario({ request: {
      url: "https://beisuye.github.io/sky-multi-channel-login/",
      method: "GET", headers: {} } });
    const phtml = panel.result.response.body;
    check("面板长轮询 18s 中止与发起登录 18s 中止、API 异常抛错",
      phtml.includes("isLong?18000:10000") &&
      phtml.includes("startAbort") && phtml.includes("},18000)") &&
      phtml.includes('throw new Error("HTTP "+r.status)'));
  }

  console.log("== 1.10.0-r1 打开游戏自动秒登回归 ==");
  {
    const hwAcct = { huawei: [{ id: "huawei:user-1", uid: "user-1",
      nick: "华为昵称", cred: { serviceToken: "st-12345678901234567890" },
      updatedAt: 1 }] };
    const gu = (uid, sub) => ({ method: "GET", headers: {},
      url: "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/" +
        uid + (sub || "/info") });
    // 渠道模式桥就绪：桥 uid 本地校验应答，不透传真实服务器
    const bridgeGu = await runScenario({
      store: seedState({ activeMode: "huawei", accounts: hwAcct,
        selected: { huawei: "huawei:user-1" } }),
      request: gu("9900112233445566") });
    const bridgeGuBody = JSON.parse(bridgeGu.result.response.body);
    const bridgeGuDiag = JSON.parse(
      bridgeGu.store.sky_multi_channel_login_diag);
    check("r1 渠道模式桥 uid 本地账号校验应答桥用户",
      bridgeGu.result.response.status === 200 &&
      bridgeGuBody.user.id === "9900112233445566" &&
      bridgeGuBody.user.nickname === "华为昵称" &&
      bridgeGuDiag.gameUserAction === "bridge_local" &&
      bridgeGuDiag.gameUserUidKind === "bridge" &&
      bridgeGuDiag.bridgeReady === true);
    // 保存扫码 uid + 渠道模式桥就绪：同样本地应答桥用户
    const recR1 = { gameId: "ma75", channel: "huawei", uid: "uid123456",
      sauth: { sdkuid: "uid123456", login_channel: "huawei",
        app_channel: "huawei", sessionid: "sess1", sdk_version: "6" },
      qrUser: { login_type: 17, display_username: "华为扫码(3456)" },
      qrExtInfo: { is_remember: true }, createdAt: Date.now() };
    const savedGu = await runScenario({
      store: seedState({ activeMode: "huawei", accounts: hwAcct,
        selected: { huawei: "huawei:user-1" },
        savedQrUsers: { uid123456: recR1 }, savedQrSauth: recR1 }),
      request: gu("uid123456") });
    check("r1 渠道模式保存 uid 本地校验应答桥用户",
      JSON.parse(savedGu.result.response.body).user.id ===
        "9900112233445566" &&
      JSON.parse(savedGu.store.sky_multi_channel_login_diag)
        .gameUserUidKind === "saved");
    // 真实账号 uid 透传且诊断留痕
    const otherGu = await runScenario({
      store: seedState({ activeMode: "huawei", accounts: hwAcct,
        selected: { huawei: "huawei:user-1" } }),
      request: gu("realuser999") });
    const otherDiag = JSON.parse(otherGu.store.sky_multi_channel_login_diag);
    check("r1 真实账号 uid 透传且诊断留痕",
      Object.keys(otherGu.result).length === 0 &&
      otherDiag.gameUserAction === "passthrough" &&
      otherDiag.gameUserUidKind === "other");
    // 官服安卓+记住：桥 uid 校验应答最近保存账号
    const offBridgeGu = await runScenario({
      store: seedState({ activeMode: "official",
        savedQrUsers: { uid123456: recR1 }, savedQrSauth: recR1 }),
      request: gu("9900112233445566") });
    check("r1 官服安卓桥 uid 校验应答保存账号",
      JSON.parse(offBridgeGu.result.response.body)
        .user.display_username === "华为扫码(3456)" &&
      JSON.parse(offBridgeGu.store.sky_multi_channel_login_diag)
        .gameUserAction === "saved_local");
    // api/users 桥未就绪（iOS 官服）不无条件应答桥用户
    const iosUsers = await runScenario({
      store: seedState({ activeMode: "ios", accounts: hwAcct,
        selected: { huawei: "huawei:user-1" } }),
      request: { method: "GET", headers: {},
        url: "https://service.mkey.163.com/mpay/api/users/9900112233445566/info?jf_game_id=ma75" } });
    const iosUsersDiag = JSON.parse(
      iosUsers.store.sky_multi_channel_login_diag);
    check("r1 api/users 桥未就绪透传并记录原因",
      Object.keys(iosUsers.result).length === 0 &&
      iosUsersDiag.bridgeUserHit === true &&
      iosUsersDiag.gameUserAction === "passthrough" &&
      /activeMode=ios/.test(iosUsersDiag.reason || ""));
    // api/users 桥身份在请求头里也识别（渠道模式）
    const hdrUsers = await runScenario({
      store: seedState({ activeMode: "huawei", accounts: hwAcct,
        selected: { huawei: "huawei:user-1" } }),
      request: { method: "GET",
        headers: { "X-Mpay-Token": "9900112233445566" },
        url: "https://service.mkey.163.com/mpay/api/users/info?jf_game_id=ma75" } });
    check("r1 api/users 请求头桥身份识别本地应答",
      JSON.parse(hdrUsers.result.response.body).user.id ===
        "9900112233445566");
    // 官服安卓 uni_sauth sdkuid 为桥 uid 时注入最近保存记录
    const offUni = await runScenario({
      store: seedState({ activeMode: "official",
        savedQrUsers: { uid123456: recR1 }, savedQrSauth: recR1 }),
      request: uniSauthRequest(Object.assign({}, baseBody,
        { sdkuid: "9900112233445566" })) });
    const offUniBody = JSON.parse(offUni.result.body || "{}");
    check("r1 官服安卓桥 uid 首请求注入保存扫码",
      offUniBody.login_channel === "huawei" &&
      offUniBody.sdkuid === "uid123456" &&
      offUniBody.sessionid === "sess1");
    // 选二维码路径：login_methods 桥入口置顶 + create 武装 +
    // query 确认 + exchange 虚拟用户全链（共享 store 串联）
    const chainStore = seedState({ activeMode: "huawei",
      accounts: hwAcct, selected: { huawei: "huawei:user-1" } });
    const lm = await runScenario({ sharedStore: chainStore,
      request: { method: "GET", headers: {},
        url: "https://service.mkey.163.com/mpay/games/ma75/login_methods" },
      response: { status: 200, headers: {}, body: JSON.stringify({
        entrance: [[{ type: 1, name: "官服" }]] }) } });
    const lmBody = JSON.parse(lm.result.body);
    const create = await runScenario({ sharedStore: chainStore,
      request: { method: "POST", headers: {}, body: "{}",
        url: "https://service.mkey.163.com/mpay/api/qrcode/create_login?jf_game_id=ma75&cv=c3.15.0" },
      response: { status: 200, headers: {},
        body: JSON.stringify({ uuid: "uuid-r1", query_interval: 5 }) } });
    const query = await runScenario({ sharedStore: chainStore,
      request: { method: "GET", headers: {},
        url: "https://service.mkey.163.com/mpay/api/qrcode/query?uuid=uuid-r1" },
      response: { status: 200, headers: {},
        body: JSON.stringify({ qrcode: { status: 0 } }) } });
    const exch = await runScenario({ sharedStore: chainStore,
      request: { method: "POST", headers: {},
        body: "code=netease_qr_bridge_uuid-r1",
        url: "https://service.mkey.163.com/mpay/api/users/login/qrcode/exchange_token?jf_game_id=ma75" },
      response: { status: 200, headers: {}, body: "{}" } });
    check("r1 选二维码全链 login_methods/create/query/exchange",
      lmBody.entrance[0][0].type === 17 &&
      lmBody.entrance[0][0].name.includes("秒登") &&
      JSON.parse(create.result.body).scanner_guide_text.includes("自动注入") &&
      JSON.parse(query.result.body).qrcode.status === 2 &&
      JSON.parse(exch.result.body).user.id === "9900112233445566");
    // game-user 规则不要求 body（GET 校验）
    const pluginR1 = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.plugin"), "utf8");
    const sgR1 = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.sgmodule"), "utf8");
    const ovR1 = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.stoverride"), "utf8");
    const guPluginLine = pluginR1.split("\n")
      .filter(l => l.includes("sky-mpay-game-user"))[0] || "";
    const guSgLine = sgR1.split("\n")
      .filter(l => l.startsWith("sky-mpay-game-user"))[0] || "";
    check("game-user 规则不要求 body 且查询串 1.12.0-r1",
      !guPluginLine.includes("requires-body") &&
      guSgLine.includes("requires-body=0") &&
      ovR1.includes("?v=1.12.0-r1") &&
      SCRIPT.includes('var BUILD = "1.12.0-r1"') &&
      SCRIPT.includes("本地账号校验"));
  }


  console.log("== 1.10.0-r2 Loon 未进脚本续查 ==");
  {
    // Loon 16 条 pattern 逐条匹配真实请求形态样本
    const pluginR2 = fs.readFileSync(path.join(__dirname, "..",
      "sky-multi-channel-login.plugin"), "utf8");
    const ruleLines = pluginR2.split("\n").filter(l => l.startsWith("http-"));
    const pats = ruleLines.map(l => {
      const m = l.match(/^http-(?:request|response) (\S+) script-path=/);
      return { line: l, re: m ? new RegExp(m[1]) : null };
    });
    const samples = [
      "https://beisuye.github.io/sky-multi-channel-login/",
      "https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth",
      "https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth",
      "https://service.mkey.163.com/mpay/games/ma75/login_methods?jf_game_id=ma75",
      "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/9900112233445566/info?jf_game_id=ma75",
      "https://service.mkey.163.com/mpay/api/qrcode/create_login?jf_game_id=ma75&cv=c3.15.0",
      "https://service.mkey.163.com/mpay/api/qrcode/query?uuid=uuid-r2",
      "https://service.mkey.163.com/mpay/api/users/login/qrcode/exchange_token?jf_game_id=ma75",
      "https://service.mkey.163.com/mpay/api/users/login/qrcode/exchange_token?jf_game_id=ma75",
      "https://service.mkey.163.com/mpay/api/users/9900112233445566/info?jf_game_id=ma75",
      "https://m.4399api.com/openapi/oauth-callback.html?code=x",
      "https://joint.vivo.com.cn/game-subaccount-login?x=1",
      "https://muc.heytap.com/__oppo_bridge/callback",
      "https://muc.heytap.com/oauth2/authorize?x=1",
      "https://id.heytap.com/oauth2/authorize?x=1",
      "https://open.kuaishou.com/oauth2/authorize?x=1",
      "http://mikasa.ackerman/login/onRecheckSuccess?auth_code=x"
    ];
    check("Loon 17 条 pattern 匹配真实请求形态且 MITM 覆盖游戏域",
      pats.length === 17 && samples.length === 17 &&
      pats.every((x, i) => x.re && x.re.test(samples[i])) &&
      pluginR2.includes("service.mkey.163.com") &&
      pluginR2.includes("mgbsdk.matrix.netease.com") &&
      (pluginR2.match(/\?v=1\.12\.0/g) || []).length === 17);
    // devices 子路径/尾斜杠形态也本地应答桥 uid，真实 uid 仍透传
    const hwAcct2 = { huawei: [{ id: "huawei:user-1", uid: "user-1",
      nick: "华为昵称", cred: { serviceToken: "st-12345678901234567890" },
      updatedAt: 1 }] };
    const guSub = await runScenario({ platform: "loon",
      store: seedState({ activeMode: "huawei", accounts: hwAcct2,
        selected: { huawei: "huawei:user-1" } }),
      request: { method: "GET", headers: {},
        url: "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/9900112233445566/profile/extra?jf_game_id=ma75" } });
    const guTrail = await runScenario({ platform: "loon",
      store: seedState({ activeMode: "huawei", accounts: hwAcct2,
        selected: { huawei: "huawei:user-1" } }),
      request: { method: "GET", headers: {},
        url: "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/9900112233445566/?jf_game_id=ma75" } });
    check("r2 devices 子路径与尾斜杠桥 uid 本地应答",
      JSON.parse(guSub.result.response.body).user.id === "9900112233445566" &&
      JSON.parse(guTrail.result.response.body).user.id === "9900112233445566");
    // pending 武装链：自动链不武装，create_login 后武装，query 确认
    const chain2 = seedState({ activeMode: "huawei", accounts: hwAcct2,
      selected: { huawei: "huawei:user-1" } });
    await runScenario({ platform: "loon", sharedStore: chain2,
      request: { method: "GET", headers: {},
        url: "https://service.mkey.163.com/mpay/games/ma75/devices/dev1/users/9900112233445566/info" } });
    const pendingBefore = stateOf(chain2).pendingBridgeQr;
    await runScenario({ platform: "loon", sharedStore: chain2,
      request: mpayReq("/mpay/api/qrcode/create_login?jf_game_id=ma75&cv=c3.15.0"),
      response: mpayResp({ uuid: "uuid-r2", query_interval: 5 }) });
    const pendingAfter = stateOf(chain2).pendingBridgeQr;
    check("r2 pending 自动链不武装、create_login 后武装",
      !pendingBefore && !!pendingAfter && pendingAfter.uuid === "uuid-r2" &&
      SCRIPT.includes("自动秒登不依赖 pending") &&
      SCRIPT.includes("MPay 最近命中已超过 10 分钟"));
  }


  console.log("== 1.11.0-r2 打开游戏跟随/撤向导/诊断自动脱敏 ==");
  {
    // 六游戏 scheme 与原版 v2.2.0 app_scheme 一致（含第一个与第六个）
    const schemes = {
      ma75: "com.netease.mpay.2jfepsztqu7vc0fg",
      g66: "com.netease.mpay.rkga1gfecirghixi",
      h55: "com.netease.id5",
      g37: "com.netease.onmyoji",
      u5: "com.netease.mpay.kkgdif1xbdak0jbe",
      ma78: "com.netease.mpay.ju9uxziadyhvbotf"
    };
    let schemeOk = true;
    for (const gid of Object.keys(schemes)) {
      const st = await runScenario({
        store: seedState({ activeGame: gid }),
        request: { method: "GET", headers: {},
          url: "https://beisuye.github.io/sky-multi-channel-login/api/status?game=" + gid } });
      const payload = JSON.parse(st.result.response.body);
      if (!payload.game || payload.game.appScheme !== schemes[gid] ||
          "expectedRules" in payload || "mitmHosts" in payload ||
          "platformLabel" in payload || "activeCredential" in payload)
        schemeOk = false;
    }
    check("六游戏 appScheme 照原版含光·遇与实况足球、向导字段已撤", schemeOk);
    check("打开按钮跟随文案与无 scheme 不假按钮",
      SCRIPT.includes('oa.textContent="打开"+state.game.name+" ↗"') &&
      SCRIPT.includes("无可靠打开方式") &&
      SCRIPT.includes("该游戏无可靠打开 scheme，请手动打开游戏") &&
      SCRIPT.includes('id=\\"openNote\\"') &&
      !SCRIPT.includes('href=\\""+APP_SCHEME+"://\\"">打开游戏</a>'));
    // 假 DOM 实跑：切游戏打开按钮跟随、无向导、诊断自动脱敏复制
    const panelRes = await runScenario({ request: { method: "GET", headers: {},
      url: "https://beisuye.github.io/sky-multi-channel-login/" } });
    const html111 = panelRes.result.response.body;
    const panelJs111 = html111.match(/<script>([\s\S]*)<\/script>/)[1];
    const names111 = { ma75: "光·遇", g66: "明日之后", h55: "第五人格",
      g37: "阴阳师", u5: "蛋仔派对", ma78: "实况足球" };
    const server111 = {
      version: "1.11.0", build: "1.11.0-r4", platform: "loon",
      activeGame: "ma75", activeMode: "huawei",
      game: { id: "ma75", name: "光·遇", appScheme: schemes.ma75 },
      games: Object.keys(schemes).map(id => ({ id, name: names111[id] })),
      settings: { rememberQr: true },
      bridge: { ready: false, hasAccount: false, pendingArmed: false,
        reason: "测试桥未就绪" },
      lastRewrite: { at: Date.now() - 3600000, mode: "huawei",
        result: "rewritten", reason: "" },
      lastMpayDiag: { stage: "users_request", at: Date.now() - 3600000,
        bridgeReady: false },
      channels: [
        { id: "ios", name: "官服 iOS", kind: "official", accounts: [] },
        { id: "official", name: "官服安卓", kind: "official", accounts: [] },
        { id: "huawei", name: "华为", kind: "channel",
          diag: { at: Date.now(), ok: false, stage: "prepare",
            detail: "uid=123456789012 phone 13800138000 " +
              "token=SECRETTOKEN123456 session=SESSIONCOOKIE123 " +
              "cookie=abc123456789 access_token=ATSECRET123456789 " +
              "refresh_token=RTSECRET123456789 " +
              "uuid=123e4567-e89b-12d3-a456-426614174000 " +
              "url https://x.invalid/cb?token=URLSECRET123&uid=999988887777 " +
              "Bearer BEARERSECRET123456 long ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789" },
          accounts: [
          { id: "huawei:u1", uid: "13800138000", nick: "号一",
            selected: true, updatedAt: 1, verifyStatus: "expired" }] }
      ]
    };
    const els111 = {};
    const mkEl111 = () => ({ style: {}, className: "", textContent: "",
      innerHTML: "", disabled: false, href: "", value: "", onclick: null,
      scrollIntoView() {}, select() {},
      removeAttribute(n) { if (n === "href") this.href = ""; } });
    let bound111 = {};
    const doc111 = {
      hidden: false, addEventListener() {},
      getElementById(id) { return els111[id] || (els111[id] = mkEl111()); },
      querySelectorAll(sel) {
        const attr = sel.replace(/^\[|\]$/g, "");
        const src = ["gameTabs", "tiles", "channels"]
          .map(id => (els111[id] && els111[id].innerHTML) || "").join("\n");
        const out = [];
        for (const tag of src.match(/<[^>]+>/g) || []) {
          const m = tag.match(new RegExp(attr + '="([^"]*)"'));
          if (!m) continue;
          const entry = tag.match(/data-entry="([^"]*)"/);
          const el = mkEl111();
          el.getAttribute = (n) => n === attr ? m[1]
            : n === "data-entry" ? (entry ? entry[1] : null) : null;
          out.push(el);
        }
        bound111[attr] = out;
        return out;
      }
    };
    let copied111 = "";
    const sandbox111 = {
      console, setTimeout, clearTimeout, AbortController,
      location: { pathname: "/sky-multi-channel-login/" },
      document: doc111,
      window: { addEventListener() {} },
      navigator: { clipboard: { writeText(t) {
        copied111 = t; return Promise.resolve(); } } },
      confirm: () => true,
      fetch(url, opt) {
        const body = opt && opt.body ? JSON.parse(opt.body) : {};
        if (url.includes("/api/game") && schemes[body.game]) {
          server111.activeGame = body.game;
          server111.game = { id: body.game, name: names111[body.game],
            appScheme: schemes[body.game] };
        }
        const payload = JSON.parse(JSON.stringify(server111));
        return Promise.resolve({ ok: true,
          json: () => Promise.resolve(payload) });
      }
    };
    sandbox111.globalThis = sandbox111;
    vm.createContext(sandbox111);
    vm.runInContext(panelJs111, sandbox111);
    const tick111 = () => new Promise(r => setTimeout(r, 10));
    await tick111();
    check("打开按钮初始为光·遇 scheme 与文案",
      els111.openApp.href === schemes.ma75 + "://" &&
      els111.openApp.textContent === "打开光·遇 ↗" &&
      els111.launchLabel.textContent === "启动 光·遇");
    check("面板无自检修复向导入口与代码、诊断详情保留",
      !html111.includes("自检修复向导") && !html111.includes('id="wizard"') &&
      !SCRIPT.includes("buildWizard") && !SCRIPT.includes("renderWizard") &&
      !SCRIPT.includes("platformFix") && !SCRIPT.includes("向导") &&
      html111.includes("自检诊断") && html111.includes("展开诊断详情"));
    // 切到第六个实况足球
    const find111 = (attr, val) =>
      (bound111[attr] || []).filter(e => e.getAttribute(attr) === val)[0];
    find111("data-game", "ma78").onclick();
    await tick111();
    check("切到实况足球打开按钮跟随第六个游戏",
      els111.openApp.href === schemes.ma78 + "://" &&
      els111.openApp.textContent === "打开实况足球 ↗" &&
      els111.launchLabel.textContent === "启动 实况足球" &&
      els111.openNote.textContent.includes("实况足球"));
    find111("data-game", "ma75").onclick();
    await tick111();
    check("切回光·遇打开按钮跟随第一个游戏",
      els111.openApp.href === schemes.ma75 + "://" &&
      els111.openApp.textContent === "打开光·遇 ↗");
    // 诊断详情自动生成即脱敏：无预览入口，展示与复制均不含敏感原文
    const secrets111 = ["123456789012", "13800138000", "SECRETTOKEN123456",
      "SESSIONCOOKIE123", "abc123456789", "ATSECRET123456789",
      "RTSECRET123456789", "123e4567-e89b-12d3-a456-426614174000",
      "URLSECRET123", "999988887777", "BEARERSECRET123456",
      "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"];
    check("面板无预览脱敏诊断/预览页入口、无向导、打开按钮保留",
      !SCRIPT.includes("预览") && !SCRIPT.includes("diagPreview") &&
      !SCRIPT.includes("previewDiag") && !html111.includes("预览") &&
      !html111.includes("自检修复向导") && html111.includes("复制诊断详情") &&
      html111.includes('id="openApp"') &&
      SCRIPT.includes('var BUILD = "1.12.0-r1"'));
    const diag111 = els111.diag.textContent;
    els111.copyDiag.onclick();
    await tick111();
    check("诊断详情自动生成脱敏且复制同为脱敏文本",
      diag111.length > 0 && diag111.includes("****") &&
      secrets111.every(x => !diag111.includes(x)) &&
      copied111.length > 0 && copied111 === diag111 &&
      secrets111.every(x => !copied111.includes(x)) &&
      !copied111.includes("[向导]"));
  }


  console.log("== 1.11.0-r4 登录浮层弹窗 ==");
  {
    const panelRes3 = await runScenario({ request: { method: "GET", headers: {},
      url: "https://beisuye.github.io/sky-multi-channel-login/" } });
    const html3 = panelRes3.result.response.body;
    const modalAt = html3.indexOf('id="loginModal"');
    check("登录区在浮层内、渠道卡下方无展开区",
      modalAt > html3.indexOf('id="channels"') &&
      html3.indexOf('id="loginarea"') > modalAt &&
      html3.indexOf('id="qrbox"') > modalAt &&
      html3.indexOf('id="qrbox"') < html3.indexOf('id="loginarea"') &&
      html3.indexOf('id="loginarea"') < html3.indexOf('id="loginmsg"') &&
      html3.indexOf('id="loginmsg"') > modalAt &&
      html3.indexOf('id="qrClose"') > modalAt &&
      html3.indexOf("自检诊断") > modalAt &&
      html3.includes(".loginmodal{position:fixed;inset:0") &&
      html3.includes("max-width:380px") &&
      SCRIPT.includes('var BUILD = "1.12.0-r1"'));
    const panelJs3 = html3.match(/<script>([\s\S]*)<\/script>/)[1];
    const server3 = {
      version: "1.11.0", build: "1.11.0-r4", platform: "loon",
      activeGame: "ma75", activeMode: "huawei",
      game: { id: "ma75", name: "光·遇",
        appScheme: "com.netease.mpay.2jfepsztqu7vc0fg" },
      games: [{ id: "ma75", name: "光·遇" }],
      settings: { rememberQr: true },
      bridge: { ready: true, hasAccount: true, pendingArmed: false },
      channels: [
        { id: "ios", name: "官服 iOS", kind: "official", accounts: [] },
        { id: "official", name: "官服安卓", kind: "official", accounts: [] },
        { id: "huawei", name: "华为", kind: "channel", accounts: [
          { id: "huawei:u1", uid: "u1", nick: "号一", selected: true,
            updatedAt: 1 }] }
      ]
    };
    const els3 = {};
    const mkEl3 = () => ({ style: {}, className: "", textContent: "",
      innerHTML: "", disabled: false, href: "", value: "", onclick: null,
      scrollIntoView() {}, removeAttribute(n) { if (n === "href") this.href = ""; } });
    let bound3 = {};
    const doc3 = {
      hidden: false, addEventListener() {},
      getElementById(id) { return els3[id] || (els3[id] = mkEl3()); },
      querySelectorAll(sel) {
        const attr = sel.replace(/^\[|\]$/g, "");
        const src = ["gameTabs", "tiles", "channels", "loginarea"]
          .map(id => (els3[id] && els3[id].innerHTML) || "").join("\n");
        const out = [];
        for (const tag of src.match(/<[^>]+>/g) || []) {
          const m = tag.match(new RegExp(attr + '="([^"]*)"'));
          if (!m) continue;
          const entry = tag.match(/data-entry="([^"]*)"/);
          const el = mkEl3();
          el.getAttribute = (n) => n === attr ? m[1]
            : n === "data-entry" ? (entry ? entry[1] : null) : null;
          out.push(el);
        }
        bound3[attr] = out;
        return out;
      }
    };
    const calls3 = [];
    let nextStart3 = null;
    const sandbox3 = {
      console, setTimeout, clearTimeout, AbortController,
      location: { pathname: "/sky-multi-channel-login/" },
      document: doc3,
      window: { addEventListener() {} },
      navigator: { clipboard: { writeText() { return Promise.resolve(); } } },
      confirm: () => true,
      fetch(url, opt) {
        const body = opt && opt.body ? JSON.parse(opt.body) : {};
        calls3.push({ url, body });
        let payload;
        if (url.includes("/api/login/start")) payload = nextStart3;
        else if (url.includes("/api/login/cancel")) payload = { ok: true };
        else if (url.includes("/api/login/poll"))
          payload = { ok: true, status: "waiting", message: "等待确认" };
        else payload = JSON.parse(JSON.stringify(server3));
        return Promise.resolve({ ok: true, status: 200,
          json: () => Promise.resolve(JSON.parse(JSON.stringify(payload))) });
      }
    };
    sandbox3.globalThis = sandbox3;
    vm.createContext(sandbox3);
    vm.runInContext(panelJs3, sandbox3);
    const tick3 = () => new Promise(r => setTimeout(r, 10));
    await tick3();
    const methodBtn3 = (v) => (bound3["data-loginmethod"] || [])
      .filter(e => e.getAttribute("data-loginmethod") === v)[0];
    const startCount3 = () =>
      calls3.filter(c => c.url.includes("/api/login/start")).length;
    const cancelCount3 = () =>
      calls3.filter(c => c.url.includes("/api/login/cancel")).length;
    const pollCount3 = () =>
      calls3.filter(c => c.url.includes("/api/login/poll")).length;
    // 点二维码登录：浮层出现、二维码在浮层内
    nextStart3 = { ok: true, status: "waiting",
      qrText: "https://example.invalid/qr1",
      url: "https://example.invalid/web", urlLabel: "网页登录",
      message: "用华为 App 扫码确认", session: { id: "s1" } };
    methodBtn3("qr").onclick();
    await tick3();
    check("点登录浮层出现且二维码在浮层内",
      els3.loginModal.style.display === "flex" &&
      els3.loginModal.className.includes("open") &&
      els3.loginModalTitle.textContent === "华为登录" &&
      els3.qrbox.style.display === "block" &&
      els3.qrsvg.innerHTML.includes("<svg") &&
      els3.loginmsg.textContent.includes("扫码"));
    check("浮层内二维码在上、网页登录按钮正下方",
      html3.indexOf('id="qrbox"') < html3.indexOf('id="loginarea"') &&
      els3.loginarea.innerHTML.includes("网页登录") &&
      els3.loginarea.innerHTML.includes("https://example.invalid/web") &&
      html3.includes('id="qrClose">关闭</button>'));
    // 关闭：停轮询、清会话、浮层隐藏、内容清空
    els3.qrClose.onclick();
    await tick3();
    const pollsAfterClose3 = pollCount3();
    await new Promise(r => setTimeout(r, 60));
    check("关闭浮层停轮询清会话且不残留二维码",
      els3.loginModal.style.display === "none" &&
      cancelCount3() === 1 &&
      calls3.filter(c => c.url.includes("/api/login/cancel"))[0]
        .body.channel === "huawei" &&
      els3.qrsvg.innerHTML === "" && els3.loginarea.innerHTML === "" &&
      els3.loginmsg.textContent === "" && pollCount3() === pollsAfterClose3);
    // 重开：重新发起、旧二维码不残留
    nextStart3 = { ok: true, status: "waiting",
      qrText: "https://example.invalid/qr2", message: "重新扫码",
      session: { id: "s2" } };
    const startsBefore3 = startCount3();
    methodBtn3("qr").onclick();
    await tick3();
    check("关闭后重开浮层重新发起登录",
      startCount3() === startsBefore3 + 1 &&
      els3.loginModal.style.display === "flex" &&
      els3.qrsvg.innerHTML.includes("<svg") &&
      els3.loginmsg.textContent === "重新扫码");
    // 点遮罩关闭走同一清理
    els3.loginModal.onclick({ target: els3.loginModal });
    await tick3();
    check("点遮罩关闭浮层同样停轮询清会话",
      els3.loginModal.style.display === "none" && cancelCount3() === 2 &&
      els3.qrsvg.innerHTML === "");
    // 网页登录：浮层内显示网页登录按钮、无二维码展开
    nextStart3 = { ok: true, status: "waiting",
      qrText: "https://example.invalid/qr3",
      url: "https://example.invalid/web", urlLabel: "网页登录",
      message: "点按钮完成登录", session: { id: "s3" } };
    methodBtn3("web").onclick();
    await tick3();
    check("网页登录在浮层内显示按钮",
      els3.loginModal.style.display === "flex" &&
      els3.qrbox.style.display === "none" &&
      els3.loginarea.innerHTML.includes("网页登录") &&
      els3.loginarea.innerHTML.includes("https://example.invalid/web"));
    els3.qrClose.onclick();
    await tick3();
    // 成功态：浮层内显示打开游戏、账号区刷新
    nextStart3 = { ok: true, status: "done",
      payload: JSON.parse(JSON.stringify(server3)) };
    methodBtn3("qr").onclick();
    await tick3();
    check("登录成功浮层内显示成功态与打开游戏",
      els3.loginModal.style.display === "flex" &&
      els3.loginarea.innerHTML.includes("打开光·遇") &&
      els3.loginmsg.textContent.includes("账号已保存") &&
      els3.qrbox.style.display === "none");
    els3.qrClose.onclick();
    await tick3();
    check("成功后关闭浮层恢复面板",
      els3.loginModal.style.display === "none" &&
      els3.loginarea.innerHTML === "");
  }


  console.log("== 1.12.0 v2.2.1 九游二次验证 + 扫码缓存续期重放 ==");
  {
    // ---- 九游二次验证：发短信风控 -> 浮层数据 -> 回调 -> 轮询 -> 带 authCode 重走
    const seenUc = [];
    let ucSendCount = 0;
    const ucHttp = ucMock({
      "system.getSecurityKey": () => ({ state: { code: 1, msg: "ok" },
        data: { securityKey: "1|" + ucSpkiB64, device: "werewolf-1" } }),
      "si.apply": () => ({ state: { code: 1, msg: "ok" }, data: { si: "si-1" } }),
      "unifiedAccount.sendSmsCode": (plain) => {
        ucSendCount++;
        if (plain.data.authCode === "AC-OK")
          return { state: { code: 1, msg: "ok" }, data: {} };
        return { state: { code: 112, msg: "risk" }, data: {
          authUrl: "https://uc.example.invalid/verify?x=1&redirect_uri=https%3A%2F%2Fold.example.invalid%2Fcb" } };
      },
      "unifiedAccount.loginBySmsCode": (plain) => {
        if (plain.data.authCode !== "AC-LOGIN")
          return { state: { code: 213, msg: "risk" }, data: {
            auth_url: "https://uc.example.invalid/verify2" } };
        return { state: { code: 1, msg: "ok" }, data: {
          sid: "uc-sid", accountId: "uc-1", refreshToken: "uc-refresh",
          timeout: 3600, mobile: "13800000000" } };
      }
    }, seenUc);
    const ucRisk = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "send", phone: "13800000000" },
      { http: ucHttp, store: ucSeedStore() });
    const ucStore1 = JSON.parse(ucRisk.store.sky_multi_channel_login);
    check("九游发短信风控回 need_recheck 与改指回调的验证地址",
      ucRisk.payload.ok && ucRisk.payload.status === "need_recheck" &&
      ucRisk.payload.needRecheck === true &&
      ucRisk.payload.recheckAction === "send_sms" &&
      !!ucRisk.payload.rid &&
      ucRisk.payload.authUrl.includes("redirect_uri=" +
        encodeURIComponent("http://mikasa.ackerman/login/onRecheckSuccess")) &&
      !ucRisk.payload.authUrl.includes("old.example.invalid") &&
      ucRisk.payload.session.phone === "13800000000" &&
      ucStore1.pendingUcRecheck &&
      ucStore1.pendingUcRecheck.rid === ucRisk.payload.rid);
    // 回调拦截：auth_code 存 pending，回调页 postMessage 双通道
    const cbShared = ucRisk.store;
    const cbRes = await runScenario({ sharedStore: cbShared,
      request: { method: "GET", headers: {},
        url: "http://mikasa.ackerman/login/onRecheckSuccess?auth_code=AC-OK" } });
    check("九游验证回调本地应答并存 auth_code",
      cbRes.result.response && cbRes.result.response.status === 200 &&
      cbRes.result.response.body.includes("uc_recheck_ok") &&
      cbRes.result.response.body.includes("AC-OK") &&
      JSON.parse(cbShared.sky_multi_channel_login)
        .pendingUcRecheck.authCode === "AC-OK");
    const pollWrong = await panelApi("/api/uc/recheck_poll",
      { rid: "wrong-rid" }, { store: cbShared });
    const pollRight = await panelApi("/api/uc/recheck_poll",
      { rid: ucRisk.payload.rid }, { store: pollWrong.store });
    const pollAgain = await panelApi("/api/uc/recheck_poll",
      { rid: ucRisk.payload.rid }, { store: pollRight.store });
    check("recheck_poll rid 校验与一次性消费",
      pollWrong.payload.done === false &&
      pollRight.payload.done === true &&
      pollRight.payload.authCode === "AC-OK" &&
      pollAgain.payload.done === false);
    const ucResent = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "send", phone: "13800000000",
        authCode: "AC-OK" },
      { http: ucHttp, store: pollAgain.store });
    const sendPlains = seenUc.filter(x =>
      x.plain.service === "unifiedAccount.sendSmsCode")
      .map(x => x.plain.data);
    check("验证后带 authCode 重走发短信成功",
      ucResent.payload.ok && ucResent.payload.kind === "sms" &&
      sendPlains.length === 2 && !sendPlains[0].authCode &&
      sendPlains[1].authCode === "AC-OK" && ucSendCount === 2);
    // 登录风控 -> need_recheck(login) -> 带 authCode 登录成功
    const ucLoginRisk = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "login", phone: "13800000000",
        smsCode: "123456" },
      { http: ucHttp, store: ucResent.store });
    check("九游登录风控回 need_recheck(login) 带短信码续走信息",
      ucLoginRisk.payload.status === "need_recheck" &&
      ucLoginRisk.payload.recheckAction === "login" &&
      ucLoginRisk.payload.authUrl.includes("redirect_uri=") &&
      ucLoginRisk.payload.session.smsCode === "123456");
    const ucLogged = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "login", phone: "13800000000",
        smsCode: "123456", authCode: "AC-LOGIN" },
      { http: ucHttp, store: ucLoginRisk.store });
    check("验证后带 authCode 重走登录成功保存",
      ucLogged.payload.status === "done" &&
      JSON.parse(ucLogged.store.sky_multi_channel_login)
        .accounts.uc_platform.length === 1);
    // 风控无验证地址仍明确报错
    const ucNoUrl = await panelApi("/api/login/start",
      { channel: "uc_platform", step: "send", phone: "13800000000" },
      { http: ucMock({
          "system.getSecurityKey": () => ({ state: { code: 1, msg: "ok" },
            data: { securityKey: "1|" + ucSpkiB64, device: "w" } }),
          "si.apply": () => ({ state: { code: 1, msg: "ok" },
            data: { si: "si-1" } }),
          "unifiedAccount.sendSmsCode": () =>
            ({ state: { code: 113, msg: "risk" }, data: {} })
        }, []),
        store: ucSeedStore() });
    check("九游风控无验证地址明确报错不弹浮层",
      !ucNoUrl.payload.ok &&
      ucNoUrl.payload.error.includes("未返回验证地址"));
    // 关登录浮层清 pendingUcRecheck（cancel 接口）
    const cancelStore = seedState({ pendingUcRecheck:
      { rid: "r1", authCode: "x", createdAt: Date.now() } });
    const cancelled = await panelApi("/api/login/cancel",
      { channel: "uc_platform" }, { store: cancelStore });
    check("关闭登录清九游验证暂存",
      JSON.parse(cancelled.store.sky_multi_channel_login)
        .pendingUcRecheck === null);
    // 面板浮层与关闭清理衔接（静态）
    const panel112 = await runScenario({ request: { method: "GET",
      headers: {},
      url: "https://beisuye.github.io/sky-multi-channel-login/" } });
    const html112 = panel112.result.response.body;
    check("面板九游验证浮层层级/双通道/关闭清理衔接",
      html112.includes("openUcRecheck") &&
      html112.includes("closeUcRecheckOverlay") &&
      html112.includes("九游安全验证") &&
      html112.includes("z-index:2147483647") &&
      html112.includes("/api/uc/recheck_poll") &&
      html112.includes("uc_recheck_ok") &&
      html112.includes("已取消九游安全验证") &&
      html112.includes('closeUcRecheckOverlay();oppoStepBusy=false') &&
      html112.indexOf('id="qrbox"') < html112.indexOf('id="loginarea"'));
  }
  {
    // ---- 扫码缓存 401 续期重放
    const jwt112 = (exp) => {
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
      return b64({ alg: "none" }) + "." + b64({ exp }) + ".sig";
    };
    const now112 = Math.floor(Date.now() / 1000);
    const mkRec = (accessExp) => ({ gameId: "ma75", channel: "huawei",
      uid: "uid123456",
      refreshToken: jwt112(now112 + 86400 * 20),
      sauth: { sdkuid: "uid123456", login_channel: "huawei",
        app_channel: "huawei", sessionid: "sess1", sdk_version: "6",
        access_token: jwt112(accessExp) },
      qrUser: { login_type: 17, display_username: "华为扫码(3456)" },
      qrExtInfo: { is_remember: true }, createdAt: Date.now() });
    const uniReq112 = uniSauthRequest(Object.assign({}, baseBody,
      { sdkuid: "uid123456" }));
    const loginJson112 = (oauth2) => Buffer.from(JSON.stringify({
      sdkuid: "uid123456", username: "tester", oauth2: oauth2 || {},
      props: {} })).toString("base64");
    // 401 -> 续期 -> 重放成功替换响应、保留记录、oauth2 同步
    const shared112 = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: mkRec(now112 + 86400 * 10) },
      savedQrSauth: mkRec(now112 + 86400 * 10) });
    await runScenario({ sharedStore: shared112, request: uniReq112 });
    const replayTok = jwt112(now112 + 86400);
    const oauthTok = jwt112(now112 + 90000);
    let replaySeen = null, refreshSeen112 = null;
    const resp112 = await runScenario({ sharedStore: shared112,
      request: uniReq112,
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 401 }) },
      http: (url, method, req) => {
        if (url.includes("/iam/oauth2/refresh")) {
          refreshSeen112 = req;
          return jsonRes({ code: 200, access_token: replayTok });
        }
        replaySeen = { url, req };
        return jsonRes({ code: 200, unisdk_login_json: loginJson112(
          { refresh_token: "rt-112", access_token: oauthTok }) });
      } });
    const st112 = JSON.parse(shared112.sky_multi_channel_login);
    const out112 = JSON.parse(resp112.result.body || "{}");
    const decoded112 = JSON.parse(Buffer.from(
      out112.unisdk_login_json || "", "base64").toString() || "{}");
    const seed112 = JSON.parse(decoded112.props.SAUTH_JSON || "{}");
    const replayBody = JSON.parse(replaySeen.req.body);
    const replaySign = crypto.createHmac("sha256", SIGN_KEY).update(
      "POST/ma75/sdk/uni_sauth" + replaySeen.req.body + "\n" +
      replaySeen.req.headers["X-Gas-Timestamp"] + "\n" +
      replaySeen.req.headers["X-Gas-Nonce"]).digest("hex");
    check("扫码缓存 401 续期重放成功替换响应并保留记录",
      out112.code === 200 && !!st112.savedQrUsers.uid123456 &&
      st112.savedQrUsers.uid123456.refreshToken === "rt-112" &&
      st112.savedQrUsers.uid123456.sauth.access_token === oauthTok &&
      seed112.access_token === replayTok &&
      replayBody.access_token === replayTok &&
      replayBody.login_channel === "huawei" &&
      replaySeen.req.headers["X-Netease-Bypass"] === "1" &&
      refreshSeen112.headers["X-Netease-Bypass"] === "1" &&
      replaySeen.req.headers["X-Client-Sign"] === replaySign &&
      (shared112.sky_multi_channel_login_diag || "")
        .includes('"uniSauthBackfill":"ok"'),
      JSON.stringify({ code: out112.code,
        rec: !!st112.savedQrUsers.uid123456,
        rt: st112.savedQrUsers.uid123456 &&
          st112.savedQrUsers.uid123456.refreshToken,
        at: st112.savedQrUsers.uid123456 &&
          st112.savedQrUsers.uid123456.sauth.access_token === oauthTok,
        seedAt: seed112.access_token === replayTok,
        replayAt: replayBody.access_token === replayTok,
        ch: replayBody.login_channel,
        bypass: replaySeen.req.headers["X-Netease-Bypass"],
        refBypass: refreshSeen112.headers["X-Netease-Bypass"],
        sign: replaySeen.req.headers["X-Client-Sign"] === replaySign,
        diag: shared112.sky_multi_channel_login_diag }));
    // 重放仍 401 -> 清理
    const shared112b = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: mkRec(now112 + 86400 * 10) },
      savedQrSauth: mkRec(now112 + 86400 * 10) });
    await runScenario({ sharedStore: shared112b, request: uniReq112 });
    await runScenario({ sharedStore: shared112b, request: uniReq112,
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 401 }) },
      http: (url) => url.includes("/iam/oauth2/refresh")
        ? jsonRes({ code: 200, access_token: replayTok })
        : jsonRes({ code: 401 }) });
    check("重放仍 401 清理保存记录",
      !JSON.parse(shared112b.sky_multi_channel_login)
        .savedQrUsers.uid123456);
    // 续期被明确拒绝 -> 清理且不重放
    const shared112c = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: mkRec(now112 + 86400 * 10) },
      savedQrSauth: mkRec(now112 + 86400 * 10) });
    await runScenario({ sharedStore: shared112c, request: uniReq112 });
    let replayCallsC = 0;
    await runScenario({ sharedStore: shared112c, request: uniReq112,
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 401 }) },
      http: (url) => {
        if (url.includes("/iam/oauth2/refresh"))
          return { status: 401, headers: {},
            body: JSON.stringify({ code: 401 }) };
        replayCallsC++;
        return jsonRes({ code: 200 });
      } });
    check("续期被拒清理记录且不重放",
      replayCallsC === 0 &&
      !JSON.parse(shared112c.sky_multi_channel_login)
        .savedQrUsers.uid123456);
    // 续期不确定失败（500）-> 保留记录防误清理
    const shared112d = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: mkRec(now112 + 86400 * 10) },
      savedQrSauth: mkRec(now112 + 86400 * 10) });
    await runScenario({ sharedStore: shared112d, request: uniReq112 });
    await runScenario({ sharedStore: shared112d, request: uniReq112,
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 401 }) },
      http: () => ({ status: 500, headers: {},
        body: JSON.stringify({ code: 500 }) }) });
    check("续期不确定失败保留保存记录",
      !!JSON.parse(shared112d.sky_multi_channel_login)
        .savedQrUsers.uid123456);
    // 请求阶段预刷新被拒 -> 响应 401 直接清理，不二次续期
    const shared112e = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: mkRec(now112 + 3600) },
      savedQrSauth: mkRec(now112 + 3600) });
    let refreshCallsE = 0;
    const httpE = () => { refreshCallsE++;
      return { status: 403, headers: {},
        body: JSON.stringify({ code: 403 }) }; };
    await runScenario({ sharedStore: shared112e, request: uniReq112,
      http: httpE });
    await runScenario({ sharedStore: shared112e, request: uniReq112,
      response: { status: 200, headers: {},
        body: JSON.stringify({ code: 401 }) }, http: httpE });
    check("预刷新被拒后 401 清理且不二次续期",
      refreshCallsE === 1 &&
      !JSON.parse(shared112e.sky_multi_channel_login)
        .savedQrUsers.uid123456);
    // oauth2 access 更旧不覆盖、refresh 仍滚动
    const shared112f = seedState({ activeMode: "official",
      savedQrUsers: { uid123456: mkRec(now112 + 86400 * 10) },
      savedQrSauth: mkRec(now112 + 86400 * 10) });
    await runScenario({ sharedStore: shared112f, request: uniReq112 });
    await runScenario({ sharedStore: shared112f, request: uniReq112,
      response: { status: 200, headers: {}, body: JSON.stringify({
        code: 200, unisdk_login_json: loginJson112(
          { refresh_token: "rt-old-at",
            access_token: jwt112(now112 + 3600) }) }) } });
    const st112f = JSON.parse(shared112f.sky_multi_channel_login);
    check("oauth2 同步旧 access 不覆盖、refresh 滚动",
      st112f.savedQrUsers.uid123456.refreshToken === "rt-old-at" &&
      st112f.savedQrUsers.uid123456.sauth.access_token ===
        jwt112(now112 + 86400 * 10));
    // 华为已通路径回归：官服改写保留原始 gas 时间戳、签名复算
    const hw112 = await runScenario({
      store: seedState({ activeMode: "official" }),
      request: uniSauthRequest(baseBody) });
    check("华为已通路径回归（原始时间戳与签名不回退）",
      hw112.result.headers["X-Gas-Timestamp"] === "1700000000" &&
      hw112.result.headers["X-Gas-Nonce"] === "nonce123" &&
      SCRIPT.includes("固定桥接身份") &&
      SCRIPT.includes("session-first"));
  }

  console.log("\n通过 " + passed + " / " + (passed + failed));
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
