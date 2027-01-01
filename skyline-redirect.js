// SkyLine Redirect for Loon
// 把光·遇官方域名请求改写到自部署 SkyLine 服务器（无域名方案，测试版）
var TARGET = "http://47.86.33.154:25565";

try {
  var url = $request.url;
  var m = url.match(/^https?:\/\/[^\/]+(\/.*)?$/);
  var path = (m && m[1]) ? m[1] : "/";
  var headers = {};
  var src = $request.headers || {};
  for (var k in src) {
    var lk = k.toLowerCase();
    if (lk === "host" || lk === ":authority") continue;
    headers[k] = src[k];
  }
  headers["Host"] = "47.86.33.154:25565";
  console.log("[SkyLine Redirect] " + $request.method + " " + url + " -> " + TARGET + path);
  $done({ url: TARGET + path, headers: headers });
} catch (e) {
  console.log("[SkyLine Redirect] error: " + e);
  $done({});
}
