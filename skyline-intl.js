// SkyLine International — Loon script (fresh rewrite, 2027-01-01)
// 国际服光遇私服接入：把国际服官方域名请求整体重定向到私服域名 skyline.skin，
// 路径、查询串、请求体与业务请求头原样保留，登录走私服账号体系。
// 不做任何网易渠道接管（无 uni_sauth / MPay 伪造）。

var PRIVATE_ORIGIN = "https://skyline.skin";
var PRIVATE_HOST = "skyline.skin";
var STATE_KEY = "skyline_intl_state";

// 国际服官方域名（已核实：客户端二进制字符串模板 + 公开子域名记录 + 服务端日志路径）
// live      主接口 /account/* /service/*
// live.ws   WebSocket /account/ws
// skynet    旧主接口入口（http://skynet.radiance.thatgamecompany.com/）
// *.support 客服 /admin/players/player/%s/change/
var OFFICIAL_HOST_RE =
  /^(live|live\.ws|skynet|[a-z0-9-]+\.support)\.radiance\.thatgamecompany\.com$/i;

function parseUrl(url) {
  var m = String(url || "").match(
    /^(https?):\/\/([^\/:?#]+)(?::(\d+))?([^?#]*)(\?[^#]*)?(#.*)?$/i
  );
  if (!m) return null;
  return {
    scheme: m[1].toLowerCase(),
    host: m[2].toLowerCase(),
    path: m[4] || "/",
    query: m[5] || ""
  };
}

function loadState() {
  try {
    var raw = $persistentStore.read(STATE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return { count: 0, lastAt: 0, lastPath: "", hosts: {} };
}

function saveState(s) {
  try {
    $persistentStore.write(JSON.stringify(s), STATE_KEY);
  } catch (e) {}
}

// 状态自检页：代理开启且插件启用时，浏览器打开
// https://beisuye.github.io/sky-multi-channel-login/skyline-intl-check
// 显示最近一次重定向记录，确认脚本在工作。代理未开时该地址只是占位页。
function handleCheckPage() {
  var s = loadState();
  var last = s.lastAt ? new Date(s.lastAt).toLocaleString() : "暂无";
  var hosts = Object.keys(s.hosts || {})
    .map(function (h) { return h + " × " + s.hosts[h]; })
    .join("<br>") || "暂无";
  var html =
    "<!DOCTYPE html><html lang=\"zh\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<title>SkyLine 国际服私服</title><style>" +
    "body{background:#000;color:#fff;font-family:-apple-system,sans-serif;" +
    "margin:0;padding:24px}h1{font-size:20px}.card{background:#141414;" +
    "border:1px solid #2a2a2a;border-radius:12px;padding:16px;margin:12px 0}" +
    ".g{color:#2ee66b}.dim{color:#999}code{font-family:ui-monospace,monospace}" +
    "</style></head><body><h1>SkyLine 国际服私服</h1>" +
    "<div class=\"card\">插件状态：<span class=\"g\">已启用，脚本在工作</span><br>" +
    "私服地址：<code>" + PRIVATE_ORIGIN + "</code><br>" +
    "累计重定向：<code>" + s.count + "</code> 次<br>" +
    "最近一次：<code>" + last + "</code><br>" +
    "最近路径：<code>" + String(s.lastPath || "-").replace(/</g, "&lt;") +
    "</code></div>" +
    "<div class=\"card\">命中域名<br><code>" + hosts + "</code></div>" +
    "<p class=\"dim\">打开国际服光遇即可登录私服。关闭本插件即恢复官方服。</p>" +
    "</body></html>";
  $done({
    response: {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      },
      body: html
    }
  });
}

function handleRedirect(req, info) {
  var headers = {};
  var src = req.headers || {};
  for (var k in src) {
    var lk = k.toLowerCase();
    // Host / :authority 必须去掉，由 Loon 按新 URL 重建；
    // 其余头（含 Authorization、Content-Type、Upgrade 等）原样保留。
    if (lk === "host" || lk === ":authority") continue;
    headers[k] = src[k];
  }
  headers["Host"] = PRIVATE_HOST;

  var target = PRIVATE_ORIGIN + info.path + info.query;

  var s = loadState();
  s.count = (s.count || 0) + 1;
  s.lastAt = Date.now();
  s.lastPath = req.method + " " + info.path;
  s.hosts = s.hosts || {};
  s.hosts[info.host] = (s.hosts[info.host] || 0) + 1;
  saveState(s);

  console.log(
    "[SkyLine Intl] " + req.method + " " + info.host + info.path +
    " -> " + target
  );
  // 只改 URL 与 Host，请求体由 Loon 原样带过去。
  $done({ url: target, headers: headers });
}

(function main() {
  try {
    var req = typeof $request !== "undefined" ? $request : null;
    if (!req || !req.url) { $done({}); return; }
    var info = parseUrl(req.url);
    if (!info) { $done({}); return; }

    if (
      info.host === "beisuye.github.io" &&
      info.path === "/sky-multi-channel-login/skyline-intl-check"
    ) {
      handleCheckPage();
      return;
    }

    if (OFFICIAL_HOST_RE.test(info.host)) {
      handleRedirect(req, info);
      return;
    }

    $done({});
  } catch (e) {
    console.log("[SkyLine Intl] error: " + e);
    $done({});
  }
})();
