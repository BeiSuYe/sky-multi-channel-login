# Sky Multi-Channel Login 机制拆解与架构规格

> 网易多游戏多渠道登入器（自研净室重写版）规格书
> 当前发布版本：1.12.0，构建标识 1.12.0-r1（以仓库根目录 `version.json` 为准；脚本 `VERSION`、三平台规则文件版本与脚本 URL 查询串、README 版本行与更新记录须同值。版本号只在大改动时升级，小修改不升版；本文档修订本身不升版本号）
> 形态：Stash（.stoverride）/ Loon（.plugin）/ Shadowrocket（.sgmodule）/ ProxyPin（.proxypin.json）四平台共用同一份脚本 `sky-multi-channel-login.js`，核心登录逻辑不分叉，平台差异收敛在脚本适配层；控制台唯一入口 https://beisuye.github.io/sky-multi-channel-login/ ；不越狱、不改 IPA、不重签名。
> 托管：公开仓库 `BeiSuYe/sky-multi-channel-login` 与 GitHub Pages 同域托管面板 `index.html`、脚本、三平台规则文件与 `version.json`；私有备份仓库同步备份，不作为对外分发入口。用户导入一次后经订阅刷新自动拉取脚本更新，面板「检查更新」为手动触发（见 3.3、8.3、20.6）。

## 0. 文档定位与净室原则

- 本项目做六款网易游戏的全渠道登录：光·遇 `ma75`、明日之后 `g66`、第五人格 `h55`、阴阳师 `g37`、蛋仔派对 `u5`、实况足球 `ma78`（1.9.0 起；此前只做光遇）。各游戏渠道只挂对应游戏，光遇无 OPPO/快手。
- 实现方式为**净室重写**：只学习既有方案（Naptila/netease-android，GPL-3.0）所揭示的机制与接口协议事实（域名、路径、字段名、参数值、流程顺序），代码、文案、界面结构全部自行编写，不复制其代码片段与配置对象。
- 本文档记录的是协议事实与自研架构设计，是后续开发的规格依据。凡未在真机上验证过的细节，一律标注「待真机验证」，不得当作已确认事实对外宣称。
- 渠道标识参数（app_id、包名、game_key 等）是各渠道 SDK 的公开协议参数，属于事实信息，记录在第 6 节各渠道小节中。

## 1. 机制总览：为什么这件事能成立

iOS 版《光·遇》客户端内置网易 UniSDK 登录组件。登录时客户端向网易服务器发一个统一的鉴权请求（uni_sauth），请求体里声明了「我是谁」：平台（platform）、登录渠道（login_channel）、应用渠道（app_channel）、渠道账号 uid（sdkuid）、渠道会话凭证（sessionid）等。服务器按这些字段去对应渠道校验凭证，校验通过就下发游戏登录态。

关键点：**服务器信任请求体里声明的渠道身份，只要 sessionid 是该渠道真实有效的凭证**。iOS 客户端本身只会生成 iOS 官服的声明，但只要在流量经过本机代理时把声明改写成「安卓平台 + 某渠道 + 该渠道真实 uid/session」，服务器就会按渠道服放行。游戏数据、角色、充值归属全部落在渠道账号上，与用安卓渠道包登录一致。

因此整套方案拆成三件事：

1. **拿到渠道凭证**：在控制台里完成各渠道的官方登录流程（扫码、网页授权、短信验证码等），把长期凭证（refresh_token、serviceToken、Cookie 等）保存在本机。
2. **登录时现换会话**：游戏发起 uni_sauth 前，脚本用长期凭证向渠道官方接口换取当前有效的 uid + session。
3. **改写鉴权请求与响应**：把 uni_sauth 请求体改写为渠道声明并重算签名；响应回来后再把登录态里的渠道属性回填一致，避免客户端二次校验发现不一致。

不越狱、不改 IPA、不重签名；代价是游玩期间必须保持所选平台的代理工具（Stash / Loon / Shadowrocket 三者只启用一个）开启，二次鉴权、重连登录都要经过改写；且渠道服模式下无法用 App Store 内购充值（见 9.4）。

## 2. 总体架构

自研版采用「一个核心 + 多个渠道适配器」的结构，单文件脚本内分层组织：

```
┌─────────────────────────────────────────────────────┐
│ 入口分发层（按 URL 路由）                             │
│  控制台面板 / 面板 API / uni_sauth / MPay 扫码桥 /   │
│  渠道回调捕获（4399、vivo 等网页回调）                │
├─────────────────────────────────────────────────────┤
│ 核心层                                               │
│  状态存储 · uni_sauth 改写引擎 · MPay 扫码桥 ·       │
│  面板渲染 · 自检诊断 · 通用工具（签名/编码/HTTP）     │
├─────────────────────────────────────────────────────┤
│ 渠道适配器层（每渠道一个模块，统一接口）               │
│  官服 · 华为 · 荣耀 · vivo · B站 · 4399 ·           │
│  九游UC · 233乐园 · 应用宝(微信/QQ)                  │
└─────────────────────────────────────────────────────┘
```

### 2.1 渠道适配器统一接口

每个渠道模块对外只暴露三个能力，核心层不感知渠道细节：

| 能力 | 输入 | 输出 |
| --- | --- | --- |
| 发起登录 | 无（或手机号等表单参数） | 二维码内容 / 跳转 URL / 短信已发送状态 |
| 轮询/完成登录 | 登录会话标识 | 长期凭证 + 账号摘要（uid、昵称） |
| 准备游戏会话 | 已保存的长期凭证 | `{ channel, uid, session, sdkVersion, extraReq, extraSeed, diag }` |

其中 `extraReq` 是要并入 uni_sauth 请求体的渠道特有字段，`extraSeed` 是响应回填时要写入登录态的字段，`diag` 是诊断标记（缓存命中 / 续期成功 / 续期失败原因），供自检页展示。任一能力失败时返回结构化错误（阶段、状态码、渠道错误码），不抛裸异常、不静默吞掉。

### 2.2 控制台面板

- 面板入口为 GitHub Pages 固定地址 `https://beisuye.github.io/sky-multi-channel-login/`：代理工具开启且规则启用时，脚本拦截该入口并本地生成面板 HTML 应答，数据经同域名下 `/api/...` 面板 API 与脚本通信，脚本再读写本地状态或直连渠道官方接口；代理未开启时该入口只是 GitHub Pages 占位页，不得在其中输入任何账号信息。
- 面板功能：当前模式显示与切换、各渠道账号列表（添加/选择/移除/检测续期）、扫码与网页登录入口、短信登录表单、自检诊断页、版本与更新提示。
- 面板 API 只返回账号摘要（昵称、uid、渠道、过期时间、诊断状态），**永不返回 token 原文**。
- 视觉沿用既定风格：纯黑底、深灰卡、白字灰字、绿色强调、原版紧凑排版；二维码区域保留白底以便扫码。
- 面板前端 JS 由脚本模板生成，注意模板字面量转义：生成代码中的正则反斜杠会被吞，改版后必须提取页面 `<script>` 做解析校验，不能只对脚本本体跑语法检查。

### 2.3 本地凭证存储

- 状态保存在所选平台的脚本持久化存储中（Stash / Loon / Shadowrocket 各自独立、互不互通，换平台需在新平台重新登录各渠道账号），单个 JSON 对象，建议键名与现版区分（如 `sky_multi_channel_login`），避免与旧规则互相污染；如需迁移旧账号，另做一次性导入，不共用键名。是否迁移待用户确认（待真机验证：两覆写同开会重复拦截，迁移需在只开新版时读旧键，Stash 存储是否跨覆写共享待验证）。
- 状态结构（自研设计）：
  - `activeMode`：当前生效模式（ios / official / 各渠道 id）
  - `accounts[channelId]`：账号数组，每项含 `id`（由渠道+uid 派生）、`uid`、`nick`、`cred`（渠道长期凭证）、`updatedAt`
  - `selected[channelId]`：该渠道当前选中账号 id
  - `devices[channelId]`：渠道设备指纹（随机生成的 deviceId 等，生成后持久化复用，避免每次登录都是新设备触发风控）
  - `diag`：最近一次各渠道准备会话的诊断结果与时间
  - `settings`：记住扫码账号等开关
- 临时槽位：uni_sauth 请求改写与响应回填是两次独立脚本调用，中间状态（改写计划）存临时键，带时间戳，TTL 30 秒，响应侧消费后立即清除；超时或不匹配直接透传，不做任何改写。
- 凭证为明文 JSON（代理脚本无安全飞地可用，这是此类工具的固有形态），安全边界见第 9 节。

## 3. Stash 覆写构成

### 3.1 脚本规则

覆写通过 `http.script` 声明规则，全部指向同一脚本（`script-providers` 托管），按 URL 区分用途。自研版规则规划：

| # | 匹配目标 | 类型 | 用途 |
| --- | --- | --- | --- |
| 1 | 控制台域名（根路径与 `/api/...`） | request | 返回面板 HTML / 处理面板 API |
| 2 | 网易 uni_sauth（`mgbsdk.matrix.netease.com`、`mgb-*.unisdk.netease.com` 下 `/<gameid>/sdk/uni_sauth`） | request | 改写鉴权请求 |
| 3 | 同上 | response | 回填登录态渠道属性 |
| 4 | 网易 MPay 登录方式/配置接口（`service.mkey.163.com/mpay/games/<id>/login_methods`、`config`） | response | 注入「渠道服秒登」入口、放开第三方渠道扫码 |
| 5 | MPay 二维码创建/查询（`service.mkey.163.com/mpay/api/qrcode/create_login`、`query`） | request+response | 扫码桥：伪造已确认状态 |
| 6 | MPay 扫码换 token 与用户接口（`service.mkey.163.com/mpay/api/users/...`） | request+response | 扫码桥：下发桥接账号、捕获真实 sauth |
| 7 | 4399 OAuth 回调页（`m.4399api.com/openapi/oauth-callback.html`） | response | 捕获 4399 登录结果 |
| 8 | vivo 小号登录回调（`joint.vivo.com.cn/game-subaccount-login`） | response | 捕获 vivo Cookie 与小号列表 |

说明：

- 每条规则 `require-body: true`（面板 API 与 uni_sauth 都需要请求体）、`timeout: 20`（秒）、`max-size: 16777216`。
- 现版覆写另含 OPPO（heytap 四域名）与快手（open.kuaishou.com）规则，但光遇没有这两个渠道的配置，自研版**不纳入**，MITM 范围随之缩小。
- 规则正则里不要出现 `#`（部分代理软件解析问题），路径匹配用负向前瞻区分面板 API 子路径时注意 Stash 的正则引擎兼容性（待真机验证）。

### 3.2 MITM 与 force-http-engine 域名

两份列表保持一致，只列必需域名，不做全局解密：

- `beisuye.github.io`（控制台唯一入口；仅代理开启时是控制台，关闭后是 GitHub Pages 占位页，不得在其中填账号）
- `mgbsdk.matrix.netease.com`、`mgb-g37.unisdk.netease.com`（网易 UniSDK 鉴权；`mgb-*` 子域按游戏分配，光遇实际命中的子域待真机验证，现版列的是 g37）
- `service.mkey.163.com`（网易 MPay 扫码登录）
- `m.4399api.com`（4399 回调捕获）
- `joint.vivo.com.cn`（vivo 回调捕获）

渠道官方接口（华为、B站、九游、233、腾讯等）**不在** MITM 列表内：由脚本用 `$httpClient` 直连，不拦截、不解密用户与这些服务的正常流量。

1.6.8 起退路入口已删除：mgbsdk 面板路径、旧路径 `/netease-panel` 与 `.com` 入口均不再匹配面板，mgbsdk 域名只作游戏登录拦截。注意 `.local` 后缀域名在 iOS 上被当本地网络域名处理、请求不走代理拦截，已实测白屏，不要再用。

### 3.3 脚本托管与更新

- 脚本、三平台规则文件与 `version.json` 由 GitHub Pages 固定托管在 `https://beisuye.github.io/sky-multi-channel-login/` 下，与面板同域同目录；三份规则文件里的脚本地址均为固定地址并带版本查询串防缓存（如 `https://beisuye.github.io/sky-multi-channel-login/sky-multi-channel-login.js?v=1.7.0`），不使用占位符、不使用会过期的链接。
- 更新拉取：Stash 覆写 `interval: 3600`（1 小时）自动拉取脚本更新；Loon / Shadowrocket 靠插件/模块订阅刷新拉取。用户只需按 README 的同域链接导入一次，之后刷新订阅即可拉到新脚本；只有规则文件本身大改时才需重新导入。
- 版本检查：面板页脚「检查更新」手动触发，拉取同域 `version.json` 与当前脚本版本比较（强制绕缓存、8s 超时，三种提示：已是最新版本 / 发现新版本 / 检查失败），不自动检查、不后台轮询、不指向原版地址（细节见 20.6）。
- 导入方式：以可复制的同域 URL 手动粘贴导入最稳；`stash://` 一键安装链接在部分应用内唤不起 Stash，不要只给一键链接。

## 4. 核心机制一：uni_sauth 鉴权改写

### 4.1 请求形态

- 地址：`https://mgbsdk.matrix.netease.com/ma75/sdk/uni_sauth`（或 `mgb-<...>.unisdk.netease.com` 同路径），POST，JSON 请求体。
- 请求头含签名三件套：`X-Client-Sign`（HMAC-SHA256 十六进制）、`X-Gas-Timestamp`、`X-Gas-Nonce`。
- 签名算法（协议事实）：`HMAC-SHA256(sign_key, method + path + query + body + "\n" + timestamp + "\n" + nonce)`，其中 path 为 `/ma75/sdk/uni_sauth`，sign_key 为光遇的 UniSDK 签名密钥（见 6.1）。改写请求体后必须用同一算法重算 `X-Client-Sign`，时间戳与 nonce 沿用原值。
- 请求体关键字段：`gameid`、`platform`（ios/ad）、`login_channel`、`app_channel`、`source_app_channel`、`source_platform`、`sdkuid`、`sessionid`、`sdk_version`、`username`、`udid`、`deviceid` 等。

### 4.2 改写流程（request 阶段）

1. 校验：POST、JSON 体、`gameid` 与路径一致、原签名能用 sign_key 复算通过。任一不符直接透传（宁可登官服，不可改坏请求）。
2. 读当前模式：
   - `ios`（iOS 官服）：透传。仅当检测到上次渠道登录残留的 login_channel 时，把声明修正回 `netease`/`app_store` 并重算签名。
   - `official`（安卓官服）：`platform: ios → ad`，`app_channel`/`source_app_channel` 改为 `netease`，重算签名；uid/session 沿用客户端自己的网易账号凭证。
   - 渠道模式：调用对应适配器的「准备游戏会话」，拿到 uid/session/附加字段后改写：`platform: "ad"`、`login_channel`/`app_channel`/`source_*` 为渠道 id、`sdkuid` 为渠道 uid、`sessionid` 为渠道 session、`sdk_version` 为渠道 SDK 版本，并并入 `extraReq`；重算签名。
3. 适配器准备失败（凭证失效、接口异常）时**透传原请求**并记录诊断，游戏会按 iOS 官服登录或报错，用户回控制台看自检页定位，不静默卡死。
4. 改写成功后把计划（模式、uid、seed 字段、时间戳）写入临时槽位，供 response 阶段回填。

### 4.3 响应回填（response 阶段）

- uni_sauth 成功响应含 `unisdk_login_json`（Base64 编码的 JSON 登录态），内含 `sdkuid`、`username`、`props`（渠道属性集，可能是对象或 JSON 字符串）。
- 消费临时槽位，校验未超时、uid 与计划一致后，把 `props` 中的渠道属性回填为改写后的声明（`SAUTH_JSON` 种子、`PLATFORM`、`LOGIN_CHANNEL`、`APP_CHANNEL`、`PAY_CHANNEL` 等，视模式而定），重新 Base64 编码写回响应体。
- 目的：客户端后续二次鉴权、支付渠道判断、账号展示都读这份登录态，不回填会出现「登进去了但渠道显示不对/二次鉴权失败」。
- 各模式具体回填字段集待真机验证（以华为真机跑通为准，逐字段对照）。

### 4.4 字段编码注意

- 部分渠道 session 含 `/`、`@` 等字符，写入请求体与种子串时的转义规则因渠道而异（现版以 escapeSlash 等标记区分）。自研版在适配器输出中声明编码方式，核心层统一处理；每个渠道的正确编码待真机验证。
- 种子串（SAUTH_STR）是按固定字段顺序拼的 `k=v&...` 串，字段顺序与跳过字段集属于协议细节，待真机验证后固化进规格。

## 5. 核心机制二：MPay 扫码桥（渠道服秒登）

游戏登录页的「扫码登录」走网易 MPay（`service.mkey.163.com`）二维码流程。渠道模式下没有网易官服账号可扫，扫码桥的作用是让游戏以为扫码成功、拿到一个桥接身份，随后 uni_sauth 阶段再把真实渠道凭证换上：

1. 改写 MPay 登录方式/配置响应：在登录方式列表注入「渠道服秒登（扫码）」入口，放开第三方渠道扫码与平台选择开关。
2. 游戏创建二维码时记录待桥接状态；查询二维码状态时直接伪造「已确认」（status=2、valid=1），下发桥接 code。
3. 游戏用 code 换 token 时，下发一个本地构造的桥接账号（固定桥接 uid/token，login_channel 声明为 netease），同时捕获游戏随后发出的真实 sauth 种子。
4. 游戏拿桥接身份发 uni_sauth，核心层识别桥接标记，替换为当前渠道的真实 uid/session（即第 4 节流程）。
5. 官服模式下扫码桥自动禁用，恢复正常扫码；「记住扫码账号」开关对应 MPay 的 web_token_persist 配置。

桥接账号的具体字段、MPay 各接口的响应结构细节待真机验证（随华为链路一起验证，因为现版真机成功路径正是点「渠道服秒登」进入）。

## 6. 各渠道机制

通用约定：渠道 id 沿用 UniSDK 的 login_channel 取值；「准备会话」输出的 uid/session 最终填入 uni_sauth 的 `sdkuid`/`sessionid`。所有渠道登录均直连渠道官方接口，不经第三方服务器。

### 6.1 官服（iOS / 安卓）

- 光遇 UniSDK 标识：gameid `ma75`，sign_key `lM8jwFDFbrbKABNJr3IAKZHyavfDQfHu`，MPay app_scheme `com.netease.mpay.2jfepsztqu7vc0fg`。光遇客户端禁用平台选择（disable_select_platform），平台切换完全靠改写。
- iOS 官服：不改写，客户端原生登录（网易账号/Apple/手机号等），充值走 App Store。
- 安卓官服：只改平台声明（见 4.2），账号仍是用户自己的网易账号，登录方式走 MPay 扫码或账号密码；与 iOS 官服是同一账号体系但角色数据按平台区分（待真机验证光遇官服双平台数据互通情况）。
- 无需保存任何凭证；失效与风控与正常官服登录一致。

### 6.2 华为（huawei）

渠道标识：app_id `100685413`，cp_id `900086000000106632`，包名 `com.netease.sky.huawei`，渠道 SDK 版本 `6.1.0.301`。

登录流程（扫码/本机网页二选一，终点相同）：

1. 向华为账号服务申请二维码会话（`id1.cloud.huawei.com`），面板展示二维码；本机网页登录是把同一授权页在 Safari 打开，用户用华为账号登录确认。
2. 面板轮询确认状态（前台每约 1.8 秒一次；Safari 后台标签会暂停轮询，用户需切回控制台前台等待，这是已实测行为，面板需给出明确提示）。
3. 确认后向华为 AS 服务（`setting1.hicloud.com`）换取 **serviceToken**（长期凭证）与 userId、昵称，保存到本地。
4. 设备指纹：首次生成随机 device_uuid/deviceId 并持久化，请求伪装华为安卓设备（机型/Android 版本字段）；指纹变更可能触发华为风控，不要频繁重置。

准备会话：

1. 用 serviceToken 向 `oauth-login.platform.hicloud.com` 静默换 accessToken（约 1 小时有效，脚本按 expire_in 记录并提前 60 秒刷新）。
2. 用 accessToken 向华为游戏服务 `jgw-drcn.jos.dbankcloud.cn` 的 gbClientApi 请求 gameAuthSign（method `client.hms.gs.getGameAuthSign`，带 appId/cpId/包名/deviceId 等），得到 playerId、gameAuthSign、ts。
3. 输出 uid=playerId，session 为 gameAuthSign 相关串（具体拼接格式待真机验证），附加字段含 realname 等。
4. gameAuthSign 请求返回特定错误码（rtnCode=2）时强制刷新 accessToken 重试一次。

凭证与失效：serviceToken 有效期由华为服务器决定，脚本不记录；改密码、其他设备退出、触发风控、长期不用都可能失效。失效时先在控制台点检测（强制刷新）自愈，不行重新网页登录。**华为链路已在现版真机跑通**，自研版以复现此链路为渠道验收基准。

### 6.3 荣耀（honor_sdk）

渠道标识：app_id `104450825`，cp_id `109999802650`，包名 `com.netease.sky.honor`，渠道 SDK 版本 `2.0.17.301`；荣耀账号应用 `com.hihonor.id`。

登录流程：与华为同源（荣耀账号体系分家后的平行实现）：

1. 按区域站点（site）向荣耀账号服务申请二维码（国内站域名 `hnid-drcn.cloud.hihonor.com`、`hnid-drcn.platform.hihonorcloud.com`、`login.platform.hihonorcloud.com`；另有海外三站，光遇国服只用国内站，待真机验证）。
2. 扫码/本机网页确认后换 serviceToken 保存。
3. 准备会话两条续期路径：优先用已保存的 unionToken（openId+token）走 configLogin 续期；不行则用 serviceToken 换 OAuth code，再走聚合登录（aggregate login）换新 unionToken。游戏中心接口域名 `gamecenter-api-drcn.hispace.hihonorcloud.com`。
4. 输出 uid=unionToken.openId，session=unionToken.token。

失效与风控与华为类似；无荣耀测试账号时按 7.3 标注未实测。

### 6.4 vivo（nearme_vivo）

渠道标识：包名 `com.netease.sky.vivo`，渠道 SDK 版本 `4.7.2.0`。注意渠道 id 虽带 nearme 前缀，光遇只有 vivo 渠道，没有 OPPO 渠道。

登录流程（网页授权 + Cookie 捕获）：

1. 面板引导用户在 Safari 打开 vivo 账号登录页（`passport.vivo.com.cn`，client_id 与 redirect_uri 指向 `joint.vivo.com.cn/game-subaccount-login`）。
2. 登录成功跳转回调页时，脚本 response 规则捕获该页响应与 Set-Cookie，保存 Cookie。
3. 用 Cookie 向 `joint.vivo.com.cn/h5/union/get` 拉小号列表，用户在面板选择小号（subOpenId）。
4. 准备会话：用 Cookie 调 `joint.vivo.com.cn/h5/union/use` 启用所选小号，换 openToken；输出 uid=subOpenId，session=openToken。每次准备都刷新 Cookie 并回存。

失效：Cookie 过期或 vivo 账号在别处退出后需重新网页登录；小号列表为空/多小号选择交互待真机验证。

### 6.5 B站（bilibili_sdk）

渠道标识：bili_game_id `833`，app_key `h9Ejat5tFh81cq8`，渠道 SDK 版本 `5.9.6`。

登录流程（扫码）：

1. 向 `wpg-api.biligame.com/api/pcg/qrcode/login/generate` 申请二维码（参数带 game_id 等，请求需按 B站游戏 SDK 规则签名：参数排序拼接后加 app_key 做 MD5，签名细节待真机验证）。
2. 面板展示二维码，用户用 B站 App 扫码确认；轮询 `.../qrcode/login/status/poll` 拿到 uid、access_key、昵称保存。
3. 准备会话：调 `.../api/pcg/auto.login`（access_key + game_id + is_gov_ver=1，带签名）自动续期，响应可能下发新 access_key，须回存；输出 uid，session=access_key。

失效：access_key 被顶号/改密码后 auto.login 失败，需重新扫码。注意不要把 B站主站账号密码登录做进面板，扫码足够且不接触密码。

### 6.6 4399（4399com）

渠道标识：game_key `114816`，包名 `com.netease.sky.m4399`，渠道 SDK 版本 `3.16.0`，游戏版本字段 `0.14.0`/140（随渠道包更新，待真机验证是否需跟随）。

登录流程（Safari OAuth）：

1. 面板打开 4399 OAuth 授权页（`m.4399api.com/openapiv2/oauth.html`），用户在网页登录 4399 账号。
2. 授权回调到 `m.4399api.com/openapi/oauth-callback.html` 时，脚本 response 规则捕获结果，提取 uid、state、access_token、refresh_token 保存。
3. 设备参数：生成并持久化 udid 等设备字段，请求带安卓 UA。
4. 准备会话：优先用 refresh_token 调 `oauth-getinfobyrefresh.html` 续期；失败再用 state 调 oauth 接口带 refresh=1 续期；输出 uid，session=state。

失效：refresh_token 与 state 双失效时重新 OAuth。4399 账号体系有小号/子账号概念，光遇渠道是否涉及待真机验证。

### 6.7 九游 UC（uc_platform）

渠道标识：uc_game_id `918836`，渠道 SDK 版本 `9.7.12.0`，版本字段 `0.16.5`/412659；UC appId `17`，客户端 SDK 版本 `9.8.1.4`。

登录流程（控制台短信验证码，协议最重的一个渠道）：

1. 接口形态：POST 到 `sdk.9game.cn/ng/client/<service>`（短信相关服务在 `sdk-account.9game.cn`），**走 HTTP 明文通道但请求体加密**：随机 AES-128 密钥加密业务 JSON（CBC），AES 密钥用服务端 RSA 公钥（PKCS1 v1.5）加密后随请求发送；响应同理解密。脚本需自带 AES/RSA 实现（Stash 脚本环境无现成加密库，待验证可用 API）。
2. 初始化：先调初始化服务拿到服务端配置与设备标识（device 数据本地生成并持久化）。
3. 发短信：`unifiedAccount.sendSmsCode`（手机号+国家码）；登录：`unifiedAccount.loginBySmsCode`（手机号+验证码），可能返回多账号列表需用户选择（accountId）。
4. 保存 sid、refreshToken、accountId、sid 过期时间。
5. 准备会话：sid 临近过期（提前 300 秒）或强制检测时，调 `ucid.user.refreshLogin`（sid+refreshToken）续期；输出 uid=accountId，session=sid。

失效与风控：短信频控、异地登录验证、多账号选择是主要坑；HTTP 通道意味着链路上可见密文与元数据，面板需提示。加密参数（RSA 公钥、初始化流程）待真机验证，且公钥可能轮换，维护时重点盯。

### 6.8 233乐园（m233）

渠道标识：app_key `168061442297`，cp_id `168061`，login_channel `233leyuan`，app_channel `allysdk.233leyuan`，包名 `com.netease.sky.meta`，渠道 SDK 版本 `3.2.22`，MPG SDK 版本 `30222`。

登录流程（控制台短信 + 滑块验证码 + 双 Token）：

1. 滑块验证码：`api.233lyly.com/verification/captcha/create` 出图（blockPuzzle 类型，bizCode `ly_login_1wd65k6j`），用户在面板拖动滑块，`.../captcha/verify` 校验得 verificationToken。
2. 发短信：`api.233lyly.com/auth/v1/sms/phone/login/with/length`（带 verificationToken）；登录：`.../auth/v1/phone/login`（手机号+短信码），得到 App 双 Token（accessToken/refreshToken 及过期时间）。
3. 账号聚合层：`combine.233lyly.com` 的 account check/sso check 把 App 账号换成游戏侧 uuid/sessionId/combineToken；SSO 授权走 `sso.233lyly.com/sso/sdk/empower/v2/check` 与 `.../auth/token`。
4. 保存 uuid、sessionId、combineToken、双 Token、昵称、实名标记。
5. 准备会话：优先用 combineToken/sessionId 刷新账号；失败则用 refreshToken 调 `auth/v1/double/token/renew` 续双 Token 后再换游戏会话；输出 uid/session 的确切字段组合待真机验证。

失效与风控：滑块与短信双重频控；设备标识（onlyId 派生的加解密键）需持久化。233 是全渠道里最复杂的一个，排期留足真机调试轮次。

### 6.9 应用宝（myapp，微信 / QQ 双入口）

渠道标识：微信 wx_app_id `wx365db603f56bf4da`，offer_id `1109425751`，渠道 SDK 版本 `2.2.2`。微信与 QQ 共用渠道 id `myapp`，靠 extra_data 里的 login_type 区分（微信 8、QQ 2）。

微信流程（扫码）：

1. 经腾讯 YSDK（`ysdk.qq.com/auth/wx_scan_code_login`）申请扫码参数，再到微信开放平台 `open.weixin.qq.com/connect/sdk/qrconnect` 取二维码 uuid，面板展示。
2. 长轮询 `long.open.weixin.qq.com/connect/l/qrconnect` 等确认，拿到 code 后经 `ysdk.qq.com/auth/wx_verify_code` 换 openid、access_token（atk）、refresh_token（rtk）、pf/pfkey；昵称经 `api.weixin.qq.com/sns/userinfo`。
3. 准备会话：atk 约 2 小时有效，过期用 `api.weixin.qq.com/sns/oauth2/refresh_token` 续期；输出 uid=openid，session=atk，extra_data 含 login_type=8、session_type=wc_actoken、openid、openkey、pf、pfkey、zoneid=1。

QQ 流程（扫码/一键授权）：

1. 经 `openmobile.qq.com/oauth2.0/m_authorize`（client_id=offer_id）进入 QQ 互联授权，取二维码（`ssl.ptlogin2.qq.com/ptqrshow`），轮询 `ptqrlogin` 等确认，处理 ptui 回调与重定向链，最终在 `graph.qq.com/oauth2.0/authorize` 完成授权拿 code。
2. code 经 `ysdk.qq.com/cmd/QQCodeLogin` 换 openid/atk/pf/pfkey；或隐式授权经 `ysdk.qq.com/auth/qq_verify_login` 校验。昵称经 `graph.qq.com/user/get_user_info`。
3. 准备会话：QQ atk 无公开续期路径（待真机验证），失效重新扫码；extra_data 含 login_type=2、session_type=kp_actoken 等。

失效与风控：QQ 扫码链路长、重定向多，是全渠道里最易碎的流程；微信/QQ 账号在别处退出、改密码都会使 token 失效。YSDK 请求签名（sig 计算）细节待真机验证。

## 7. 一期全量范围、内部实现顺序与验收标准

用户已定：一期就要全量交付，不分三期。一期范围包含核心框架、iOS 官服、安卓官服，以及全部渠道：华为、荣耀、vivo、B站、4399、九游 UC、233乐园、应用宝（微信/QQ 双入口）。下面的顺序只是内部实现次序，不构成对外分期交付；全部渠道接入并通过各自验收（或按 7.3 标注未实测）后，一期才算完成。

### 7.1 内部实现顺序

1. **核心与官服双模式**：入口分发、状态存储、面板（模式切换/账号管理/自检页）、uni_sauth 改写引擎、MPay 扫码桥、iOS 官服透传与安卓官服平台改写、Stash 覆写骨架（MITM 先含网易域名与控制台域名，随渠道接入补 4399/vivo 回调域名）。
2. **华为**：有真机账号可全链路验证，作为渠道适配器接口与改写引擎的验收基准；华为跑通前不并行铺其他渠道，避免接口设计返工。
3. **其余渠道逐个接入**：建议次序为 B站、4399（扫码/OAuth，流程短）→ 荣耀、vivo（与华为同源/网页授权）→ 应用宝微信、QQ（YSDK 双入口）→ 九游 UC（加密层最重）→ 233乐园（滑块+双 Token 最复杂）。每个渠道接入时同步补面板登录 UI（扫码、OAuth 跳转、短信表单、滑块）与覆写规则，接入一个、mock 测一个、标注一个实测状态，不攒批。

### 7.2 验收标准

- 本地 mock：Node vm 模拟 Stash 全局对象（`$request`/`$response`/`$persistentStore`/`$httpClient`/`$done`），覆盖面板首页与状态 API、各渠道登录发起/轮询/续期/准备会话、uni_sauth 改写与签名复算、响应回填、透传兜底（签名不符/模式异常/凭证缺失）。九游加密层单独做向量测试（固定密钥加解密往返、RSA 填充格式）。
- 真机：华为网页登录保存账号 → 游戏内渠道服秒登成功 → 游玩二次鉴权正常；切 iOS 官服、安卓官服各登录一次；凭证检测续期可用；关 Stash 后控制台入口不可用属预期。其余有测试账号的渠道真机全链路（登录保存→秒登进游戏→检测续期）；QQ 扫码链路单独留调试轮次。
- 无测试账号的渠道按 7.3 标注未实测，只验到接口层，不阻塞一期交付，但不得宣称已实测。
- 与现版并行：新旧覆写不同时启用；一期验收通过前现版保留为备用。

### 7.3 无测试账号渠道的标注方式

- 面板渠道卡片状态徽标（历史口径，1.9.0-r3 起作废）：此前显示 `已实测` / `未实测（无测试账号）` / `接口异常` 且未实测渠道在添加账号前弹一次说明；塑 2026-12-30 要求「把未实测去掉」，r3 起面板不再显示任何未实测徽标/副标/标题后缀/登录提示（见 25.5），实测状态只保留在本文档与 README 的事实叙述中，去掉标记不等于已实测。
- 自检页对未实测渠道只报告「流程走通到哪一步」，不宣称可进游戏。
- 文档与更新日志同步标注真机验证状态；面板标记已按塑要求在 1.9.0-r3 摘掉，文档标注保留至拿到测试账号真机验证后更新。

## 8. 自检诊断与更新维护

### 8.1 自检/诊断设计

- 面板自检页逐项显示：Stash 覆写启用状态（脚本能感知到的部分）、当前模式、各渠道账号摘要与上次准备会话的 diag（缓存/续期成功/失败阶段+状态码+渠道错误码）、最近一次 uni_sauth 改写结果（时间、模式、成功/透传原因）、脚本版本。
- 诊断信息只含状态码、阶段名、错误码、时间，**不含 token、不含完整请求体**；一键复制诊断文本方便发给维护者排查。
- 每个适配器的失败都要落到结构化 diag，禁止静默失败；透传兜底必须记录原因。

### 8.2 更新维护流程

- 维护责任在我们自己：华为/网易/各渠道改接口、光遇大版本更新，都由我们修。
- 上游信号：定期看 Naptila/netease-android 的提交记录当变更信号——它改了某渠道，说明该渠道接口可能变了；我们只核对机制事实、用自己的代码修，不复制其代码。盯信号不等于跟随更新，不自动拉取上游或任何第三方远程代码；脚本自身的更新只从本项目 GitHub Pages 固定地址拉取（见 3.3）。
- 修复流程：自检页定位断点 → 本地 mock 复现 → 改适配器 → mock 回归 → 真机验证 → 提交公开仓库 `BeiSuYe/sky-multi-channel-login` 的 `main` 分支（GitHub Pages 自动部署面板、脚本、规则文件与 `version.json`）→ 同步私有备份仓库 → 更新本规格的待验证标注与 README 更新记录。推送后等 Pages 生效，再刷新订阅在真机验证。
- 版本管理：版本号只在大改动时升级，小修改不升版。升版时须同步：脚本 `VERSION`、`version.json`、三平台规则文件版本说明与脚本 URL 查询串、README 版本行与更新记录、本文件文首版本行，并跑发布一致性测试确认多处同值、规则文件指向固定地址、无占位符残留。面板显示当前版本；新版发布说明写清改了哪个渠道、是否需要重新登录。

### 8.3 托管与分发

- 公开仓库：`https://github.com/BeiSuYe/sky-multi-channel-login`，源码、SPEC、README 与更新记录均在此公开，后续更新的说明、版本记录与获取以该仓库为准；面板右上角 GitHub 链接与页脚「查看更新」分别指向该仓库与同域 `README.md`。
- GitHub Pages：`https://beisuye.github.io/sky-multi-channel-login/` 同域托管面板 `index.html`、脚本 `sky-multi-channel-login.js`、三平台规则文件（`.stoverride` / `.plugin` / `.sgmodule`）与 `version.json`。三平台导入链接、脚本地址与更新检查地址只认这一固定域名。
- 私有备份仓库只作同步备份，不作为对外分发或更新入口；任何对外链接只指向公开仓库与 Pages 固定地址。
- 分发红线不变：只从公开仓库与 Pages 固定地址获取规则与脚本，不导入来源不明的转发、打包或付费魔改文件（见 README 账号安全与防盗号建议）。

## 9. 安全边界

### 9.1 凭证存储

- 长期凭证（serviceToken、refresh_token、Cookie、access_key 等）以明文 JSON 存所选平台的本地持久化存储（三平台独立、不互通）；关代理工具、重启手机不消失，删账号/清脚本数据/卸载对应代理工具才清除。
- 面板 API 与自检页永不回传 token 原文；日志不记录 token 明文，只记状态码与长度级信息。
- **不要导出或分享**代理工具配置、规则/覆写备份、抓包记录、HAR、代理日志、本地存储备份，其中可能含节点、证书与全部渠道凭证。

### 9.2 MITM 范围

- 只解密第 3.2 节列出的域名，不是全局解密；但用户必须在本机生成并完全信任所选代理工具的 CA 根证书，脚本能读写命中域名的登录流量，这是方案固有前提，安装时必须明示。切勿信任他人分享配置里自带的证书。
- 控制台入口仅在代理工具开启且规则启用时是面板；关闭代理打开是 GitHub Pages 占位页，不要在其中输入任何账号密码。面板内所有登录都应跳转/扫码到渠道官方页面完成，面板本身不收集渠道密码（短信验证码除外，且只转发给渠道官方接口）。

### 9.3 账号风险

- 改写登录请求属于第三方工具行为，渠道与网易官方不保证不封号；设备指纹伪装、异地登录、频繁切换账号都会抬高风控概率。
- 降低风险的做法：设备指纹持久化复用、续期走官方静默接口、不高频轮询、失效时先检测续期再重新登录、不多开同账号。

### 9.4 充值限制

- 渠道服模式下游戏内充值走 App Store 内购，与渠道计费体系对不上，服务器会拦截，强行尝试可能扣款不到账。**不要在渠道服模式下用 App Store 充值**，也不要用代充。
- 正确方式：在安卓设备上用对应渠道包登录同一账号、用渠道支付充值，或走渠道官方直充入口（充前确认渠道与角色）；充完回 iPhone 继续玩，数据同一份。

## 10. 待真机验证清单

以下事项在真机调试时逐项确认并回填本文档：

1. 光遇 uni_sauth 实际命中的 `mgb-*` 子域（现版列 g37，是否准确、是否多子域）。
2. 华为 session 拼接格式与 extraReq/extraSeed 完整字段集；响应回填 props 的确切字段。
3. MPay 扫码桥各接口响应结构、桥接账号字段、login_methods/config 改写开关的最小集。
4. 种子串（SAUTH_STR）字段顺序、跳过字段集、各渠道转义规则（escapeSlash 等）。
5. 安卓官服与 iOS 官服光遇角色数据互通情况。
6. B站/4399 已按 11.4/11.5 实现，待真机登录与秒登；4399 游戏版本字段是否需跟随渠道包更新待观察。
7. 九游已按 11.6 实现信封/初始化/短信/续期，待真机短信登录与秒登；公钥轮换与短信频控待观察。
8. 233 已按 11.7 实现滑块/短信/聚合/续期，待真机拖动滑块、短信登录与秒登。
9. 荣耀/vivo 已按 11.2/11.3 实现，待真机扫码/网页登录、小号切换与秒登；vivo Cookie 有效期待观察。
10. 应用宝已按 11.8 实现微信/QQ 扫码与续期，待真机扫码与秒登；QQ 重定向链稳定性与 atk 失效表现待观察。
11. 新旧覆写状态迁移：Stash 持久化存储是否跨覆写共享、旧键可否被新脚本读取。
12. Stash 正则引擎对负向前瞻等语法的兼容性（面板 API 子路径区分）。

## 11. 协议事实核对记录（2026-12-28）

用户授权学习原版实现方法后，逐渠道核对协议事实并补记于此（只记事实，不含原版代码）。自研版 1.1.0 起按本节实现；仍需真机验证的项保留在第 10 节。

### 11.1 华为

- 二维码申请：POST `https://id1.cloud.huawei.com/DimensionalCode/getqrInfo?Version=53000&cVersion=HwID_5.3.0.312&blackScreen=0&appBrand=HUAWEI&ctrID=<毫秒时间戳+19位数字>`，form 体 `version=53000&appID=com.huawei.hwid&loginChannel=7000700&reqClientType=701&confirmFlag=1&lang=zh_CN`；请求头 `Authorization: <毫秒时间戳>`、UA `com.huawei.hwid/5.3.0.312 (Linux; Android 12; SM-G9910) RestClient/5.3.0.312`。响应 JSON 含 `qrToken`、`content`（二维码内容，同时是本机网页登录地址）、`qrCode`；需保存响应 Cookie 供轮询。
- 轮询：POST 同域名 `/DimensionalCode/async`（query 同上），form 体 `qrToken=<qrToken>`，带 Cookie。响应出现 `userID` 即已确认，字段含 `accountType`、`userAccount`、`siteID`、`code`；未确认时只有 `resultCode`。
- 换 serviceToken：POST `https://setting1.hicloud.com/AccountServer/IDM/loginByQrCode`（query 同上），XML 体 `LoginByQrCodeReq`，要素：version=53000、accountType/userAccount/userID/qrCode/qrSiteID/code（来自轮询响应）、appID=com.huawei.hwid、reqClientType=7、loginChannel=7000000、osVersion=12、uuid 与 deviceInfo.deviceID 为持久化 device_uuid、deviceType=6、terminalType=Android、loginType=1。响应 XML 含 `serviceToken`、`nickName`。
- 设备指纹：device_uuid（UUID）、deviceId（64 位十六进制）、deviceIdType=4、brand/manufacturer=HUAWEI、phoneType=ALN-AL00、androidVersion=12，持久化复用。
- 静默换 accessToken：POST `https://oauth-login.platform.hicloud.com/oauth2/v3/silent_token?client_id=<app_id>&sdkVersion=61400300&ctrID=<...>`，form 参数 `grant_type=service_token`、`service_token=<serviceToken 前20字符 + sha256(serviceToken + ":" + 包名)>`、`scope=openid`、`device_type=6`、`package_name`、`siteId=1`、`device_id=<device_uuid>`、`need_code=true`、`client_id=<app_id>`。响应 `access_token`、`open_id`、`expire_in`（约 3600 秒）。
- gameAuthSign：POST `https://jgw-drcn.jos.dbankcloud.cn/gameservice/api/gbClientApi`，form 参数含 HMS 版本组（hmsSdkVersionCode=60100302、hmsSdkVersionName=6.1.0.302、hmsApkVersionName=6.14.0.302、hmsApkVersionCode=61400302、kitver=61400300、thirdAppVersion=1.5.99、clientPackage=com.huawei.gamebox）、locale=zh_CN、timeZone=Asia/Shanghai、serviceType=47、odm=0、countryCode=CN、deviceId/deviceIdType/brand/manufacturer/phoneType/androidVersion、method=client.hms.gs.getGameAuthSign、appId、cpId、gamePackage、idType=2、gamePopTime=0、extraBody=`json={"appId":...}`、accessToken。成功判定 `rtnCode="0"` 且含 playerId/gameAuthSign/ts；`rtnCode="2"` 时强制刷新 accessToken 重试一次。
- prepare 输出：uid=playerId，session=gameAuthSign；extraReq 含 is_unisdk_guest=0、anonymous=""、get_access_token="1"、extra_data=playerLevel（缺省 "1"）、timestamp=ts、realname=`{"realname_type":0,"duration":0}`；extraSeed 同 extraReq 去掉 is_unisdk_guest。

### 11.2 荣耀

- 常量：app_id `104450825`、包名 `com.netease.sky.honor`、sdk_version `2.0.17.301`（仅 uni_sauth 声明）、账号应用 `com.hihonor.id` 9.0.2.351、接口版本 `60101`；cp_id 全流程不发送。游戏中心 `gamecenter-api-drcn.hispace.hihonorcloud.com`，apkVer `20014303` / `2.0.14.301`、coreVer `80014303`、areaId `1`、chId `HONOR_01`、ams 包 `com.hihonor.gameassistant.gameservice`。
- 站点三元组（二维码 / loginByQrCode / silent_token 主机）按 siteId 选择：1=`hnid-drcn.cloud.hihonor.com` / `hnid-drcn.platform.hihonorcloud.com` / `login.platform.hihonorcloud.com`；5、7、8 为海外站（dra/dre/drru），未知回退 1。
- 设备：accountDeviceId（UUID）、gameDeviceId（64 位十六进制）、brand/manufacturer=HONOR、phoneType=PGT-AN10、androidVersion=13，持久化复用。
- 账号类通用封装：POST，query `Version=60101&cVersion=HiHonorID_9.0.2.351&blackScreen=0&appBrand=HONOR&ctrID=<毫秒时间戳+19位数字>`（silent_token 另加 client_id）；头含 x-apk-version、PKG、UUID、Authorization=<毫秒时间戳>（silent_token 改 PKG 为游戏包名、加 APPID/UID、去掉 Authorization）；Cookie jar 随响应 Set-Cookie 合并；form 严格百分号编码；不自动重定向/Cookie。
- 二维码申请：POST 站点[0] `/DimensionalCode/getqrInfo`，form `version=60101&appID=com.hihonor.id&loginChannel=7000700&reqClientType=701&confirmFlag=1&lang=zh_CN`。响应 `content`（二维码文本且为本机网页登录 URL）、`qrToken`、可选 `qrCode`；从 content 的 query 解析 `qRCode`、`qrSiteID`（缺省 1），三者齐全才成功。
- 轮询：POST 站点[qrSiteID][0] `/DimensionalCode/async`，form 只有 `qrToken`，带 Cookie 并回存。`resultCode=103000201` 过期，`103000202` 已扫待确认，`0` 且 userID+code 非空为确认（另取 siteID/accountType/userAccount/riskToken），其余等待。
- 换 serviceToken：POST 站点[siteID][1] `/AccountServer/IDM/loginByQrCode`，Content-Type `text/html; charset=UTF-8`，XML 根 `LoginByQrCodeReq`：version=60101、accountType/userAccount/userID/qrCode/qrSiteID/code、appID=com.hihonor.id、reqClientType=7、loginChannel=7000000、osVersion=13、plmn 空、uuid=accountDeviceId、languageCode=zh_CN、deviceSecure=0、mainAcctLogin=1、clientID 空、riskToken、deviceInfo（deviceID=accountDeviceId、deviceType=6、terminalType=Android）、loginType=1。响应 XML 取 serviceToken（必需）、userID、nickName。
- silent_token 换 OAuth code：serviceToken 长度须 ≥20；发送值 = 前 20 字符 + sha256(serviceToken + ":" + 包名)。POST 站点[siteId][2] `/oauth2/v3/silent_token`，form：grant_type=service_token、service_token=变换值、scope=openid、device_type=6、package_name、siteId、device_id=accountDeviceId、need_code=true、app_version 空、client_id=app_id。响应只取 `code`。
- 聚合登录：POST 游戏中心 `/game/union/sdk/v1/aggregate/login`，JSON 头 apkVer/core-version/Area-Id/sdk-version(=coreVer)/x-uuid(=gameDeviceId)；体含 amsPackageName、appId（字符串）、oauthCode、realNameAuthMode=0、scene=0、trackingStr 空、tInfo（openId/accessToken 空、randomId=gameDeviceId、chId、pName、apkVer 数字、apkVerName、hman、htype、osVer、language=zh_CN）。响应兼容 loginData/data 与 data.data 双层嵌套，两层 errorCode 非 0 失败，数据层 unionToken.openId+token 齐全才成功，另取 displayName；unionToken 整体保存。登录时 silent/aggregate 任一失败整次报错不存凭证。
- configLogin 续期：POST `/game/union/sdk/v1/aggregate/configLogin`，体含 amsPackageName、appVersionCode=0、realNameAuthMode/scene/trackingStr、tInfo（openId/accessToken 填 unionToken），不带 appId/oauthCode；必须返回新 unionToken。
- prepare：先 configLogin，失败走 silent→aggregate，两路失败沿用旧 unionToken。uid=unionToken.openId，session=unionToken.token，escapeSlash=false；extraReq={is_unisdk_guest:0,get_access_token:"1",realname:'{"realname_type":0,"duration":0}'}，extraSeed 仅 realname。

### 11.3 vivo

- 常量：包名 `com.netease.sky.vivo`、sdk_version `4.7.2.0`；union 接口带固定桌面版 Edge UA；无设备字段。
- 登录页：`https://passport.vivo.com.cn/#/login?client_id=67&redirect_uri=https%3A%2F%2Fjoint.vivo.com.cn%2Fgame-subaccount-login%3Ffrom%3Dlogin&cha=1`（hash 路由，redirect_uri 解码为 `https://joint.vivo.com.cn/game-subaccount-login?from=login`）。
- 回调捕获：response 阶段严格匹配 `https://joint.vivo.com.cn/game-subaccount-login`（可选 query），query 须含 openid；Cookie 以请求头 Cookie 为底叠加响应 Set-Cookie。拉小号失败时 900ms 后给自身 URL 加/递增 `_vretry` 重载（上限 2），仍失败返回失败页。
- 小号列表：GET `https://joint.vivo.com.cn/h5/union/get?gamePackage=com.netease.sky.vivo`，头 Cookie+桌面 UA。响应 `{code,msg,data:{openId,nickName,subAccounts:[{subOpenId,nickName}]}}`，code===0（数字）且 data 为对象才成功；subOpenId 转字符串过滤空，nickName 缺省「默认帐号」；Set-Cookie 合并回存。回调内最多尝试 2 次（间隔 500ms）。
- 选号：优先沿用同 openId 旧凭证的 subOpenId，否则选第一个；登录不弹选择，事后在面板切换。凭证保存 openId、nick=主nick-小号nick、subOpenId、openToken、subAccounts、Cookie。
- 换 openToken：POST `https://joint.vivo.com.cn/h5/union/use`，form `noLoading=true&subOpenId=<小号>&gamePackage=com.netease.sky.vivo`，Content-Type 无 charset。响应 code===0 且 data 为真值，**data 本身即 openToken 字符串**。登录时预取一次，失败 300ms 后重试，仍失败也保存凭证（openToken 空）待 prepare 再换；面板切小号同样调此接口，无论成败保存新 subOpenId。
- prepare：每次调 union/use，成功更新 openToken/Cookie，失败沿用缓存 openToken，从未拿到才报错。uid=subOpenId，session=openToken，escapeSlash=true；extraReq/extraSeed 同 11.4（realname age=22）。

### 11.4 B站

- 签名：参数排除 sign 与 null/undefined（空串保留），按名升序只拼值（无名、无分隔），末尾加 app_key 后 MD5 小写，结果放 sign；表单严格百分号编码（额外编码 !'()*）。
- 二维码生成：POST `wpg-api.biligame.com/api/pcg/qrcode/login/generate`，参数 game_id=833、timestamp（秒）、sign。成功 code===0 且 ticket 非空；响应 ticket、redirect_url（缺省 https://game.bilibili.com/sdk/scanH5/）、game_base_id。二维码内容拼装：redirect_url + (?或&) + ticket=<严格编码> + &fromNative=false&id=<game_base_id>。
- 轮询：POST `.../qrcode/login/status/poll`，参数 game_id、is_gov_ver=1、merchant_id=""、ticket、timestamp、zone_id=""、sign。成功 code===0 且 access_key、uid 非空；保存 uid、accessKey、nick=uname、expires（缺失为当前秒+30天）。非成功一律等待中，不区分过期。
- auto.login：POST `.../api/pcg/auto.login?<参数>` 查询串、空体，参数 access_key、game_id、is_gov_ver=1、sign（无 timestamp）。成功 code===0 且 uid 非空才更新 uid/access_key/uname；失败沿用已存凭证。
- prepare：uid、session=accessKey、escapeSlash=true（整个 uni_sauth JSON 体中 / 转义为 \/ 后签名）；extraReq={is_unisdk_guest:0,get_access_token:"1",realname:'{"realname_type":0,"age":22}'}，extraSeed 仅 realname。

### 11.5 4399

- 无签名。三步均为 POST form（charset=UTF-8），UA `Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36`，体首项 device=<严格编码的设备 JSON>。
- device JSON 字段顺序：DEVICE_IDENTIFIER（持久化，默认 pc-idv-login）、PLATFORM_TYPE=android、SDK_VERSION=3.16.0、GAME_KEY=114816、GAME_VERSION=0.14.0、GAME_VERSION_CODE=140（数字）、BID=com.netease.sky.m4399、RUNTIME=android、CANAL_IDENTIFIER=4399com、UDID、DEBUG="false"、VIP_INFO=""、TEAM=0、UID（仅 refresh 步填 uid，其余空串）、SCREEN_RESOLUTION=1080*1920、DEVICE_MODEL=Pixel 7、SYSTEM_VERSION="13"、NETWORK_TYPE=wifi。
- UDID 62 字符：本地时间 YYYYMMDDHHmmss + md5(随机32位十六进制) + "00" 为 48 字符前缀，再接 md5("cn.m4399.uuid"+前缀) 前 14 位；持久化复用。
- 登录页：POST `m.4399api.com/openapiv2/oauth.html`，业务参数 top_bar=1；成功 code==="607" 且 result.login_url（或 login_url_backup）非空，浏览器打开该地址。
- 回调：`m.4399api.com/openapi/oauth-callback.html` 响应体 JSON，code 为 "100"/"200" 且 result.uid、result.state 非空为成功；uid/state/access_token/nick|username 在 result 内，refresh_token 在回调 URL 查询串。
- 续期：先 POST `openapiv2/oauth-getinfobyrefresh.html`（device.UID=uid，参数 refresh_token、source=4399、cloud_ext=""），成功更新 uid/state/access_token（不更新 refresh_token/nick）；再 POST `openapiv2/oauth.html`（device.UID=""，参数 state、source=4399、refresh="1"），成功只更新 uid/state。双路失败沿用缓存 state；prepare 前置要求 uid+state 齐全。无子账号概念。
- prepare 输出与 B站相同形态：session=state、escapeSlash=true、extraReq/extraSeed 同 11.4。

### 11.6 九游

- 常量：uc_game_id `918836`（数字）、sdk_version `9.7.12.0`、version_name `0.16.5`、version_code `412659`（数字）；UC appId `17`、客户端 SDK `9.8.1.4`。
- 设备指纹持久化：androidId（16 位十六进制）、utdid（24 位十六进制）、csid（UUID）、firstInstallTime（毫秒）、rsaVer（初始 1）、rsaPubKeyB64（初始公钥）、werewolf/si（初始空，初始化回填）。
- 加密信封（全部接口共用）：明文 JSON `{id:毫秒时间戳, service, data, game, client}`。game 含 cpId=0、gameId、channelId/serverId/serverName/roleId/roleName/roleLevel/zoneId/zoneName/apkChannelId、versionCode、versionName、brandId=JY、firstInstallTime、packType=net、sign 空、runtimeType 空。client.ex 为竖线拼接指纹串（werewolf/orient=L/sola=MD5空串大写/csid/netType=-2/bssid=02:00:00:00:00:00/utdid/net_id=-1/imsi 空/osId=androidId/resY=1080/resX=1920/ssid=<unknown ssid>/mac 空/kaisa=MD5(csid)大写/ackerman=MD5(androidId)大写/imei 空/mikasa=MD5空串大写/model=Pixel 6/mobi 空/net=wifi/uya=MD5(utdid)大写/oaId=null），另有 fr=`API Level-33 - Google Pixel 6-13`、os=android、si、ve/mve=9.8.1.4、appId=17、apiLevel=33、ssid。
- 加密：每请求随机 16 字节 AES 密钥 + 16 字节 IV，明文 AES-128-CBC+PKCS#7；密钥与 IV 分别用 RSA PKCS#1 v1.5 公钥加密。信封 `{k:b64(RSA(AES密钥)), i:b64(RSA(IV)), d:b64(AES密文), v:rsaVer}`。初始公钥为 SPKI DER Base64（512 位模数、指数 65537）：`MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBAKjnX9Dkb4gVT2PbXg9QLPUSmoOQndKra4wfGwub16R/zjdqLJgDo6DisetD4diIw/1gjdSU+6nCEaiK+5a9F/8CAwEAAQ==`，v=1；初始化可轮换。
- 请求：POST `http://<host>/ng/client/<service>?ver=0&df=adat&os=android`（必须 HTTP，HTTPS 会被重置）；头 Content-Type=application/x-www-form-urlencoded（体实际为信封 JSON）、User-Agent 为字面量 `okhttp/${project.version}`、Host=<host>；不自动重定向/Cookie。短信服务走 `sdk-account.9game.cn`，其余走 `sdk.9game.cn`。
- 响应：JSON `{c:外层码, d:b64密文}`，用本次请求同一 AES 密钥+IV 解密得 `{state:{code,msg}, data}`；成功一律 `state.code==1`；无 d 视为无业务数据。
- 初始化（si 已有则跳过）：先 `system.getSecurityKey`（data={}），成功且 `data.securityKey` 形如 `<版本号>|<SPKI Base64>` 且可解析时更新 rsaVer/rsaPubKeyB64，`data.device` 或 `data.crcCode` 存为 werewolf，此步失败不阻断；再 `si.apply`（data={}），成功存 `data.si`，此步失败不吞。
- 发短信：`unifiedAccount.sendSmsCode`，data={mobile, countryCode:"86"}。失败且此前已有 si 时，公钥/rsaVer 重置回初始、si 清空、强制重跑初始化后重试一次。
- 短信登录：`unifiedAccount.loginBySmsCode`，data={mobile, countryCode:"86", smsCode, loginType:1}，多账号二次提交再加 serviceTicket、accountId。`state.code==214` 为多账号，`data.accountList[]` 含 accountId/description/accountRemark，另有 data.serviceTicket；选定后以同一验证码回提。成功取 data.sid、data.accountId（或 ucid）、data.refreshToken、data.timeout（秒，缺省 86400），昵称取 mobile||nickName||userName||accountId；sid/accountId 缺一失败。
- prepare/续期：强制刷新、缺 sid/accountId 或距过期 ≤300 秒时调 `ucid.user.refreshLogin`（data 只有 sid、refreshToken），先跑初始化；成功更新 sid/accountId/refreshToken/过期。续期失败沿用缓存 sid+accountId。uid=accountId，session=sid，escapeSlash=true；extraReq/extraSeed 同 11.4。

### 11.7 233乐园

- 常量：app_key `168061442297`、cp_id `168061`、login_channel `233leyuan`、app_channel `allysdk.233leyuan`、包名 `com.netease.sky.meta`、version_name `0.17.0`、version_code `431999`、MPG SDK `30222`、sdk_version `3.2.22`。
- 设备持久化：udid（UUID）、imei（86+13 位数字）、onlyId（16 位十六进制）、model=ALN-AL00、brand=huawei；请求靠 onlyId，udid/imei 不进请求头。
- 加解密：AES-128-ECB+PKCS#7，密文 Base64 作请求体。加密密钥=onlyId 偶数下标字符拼串、不足 16 位右侧补 0 的 UTF-8 字节；解密密钥=奇数下标字符逆序、补 0 到 16 位。加密请求头带 `Ed-Version: AO`、Content-Type text/plain。响应头 Ed-Version=AO 或 Content-Type text/plain 或正文不以 `{` 开头时，Base64 解码后用解密密钥 ECB 解密。响应根 `{code,message,data}`，成功码只有 200。
- App 接口（`https://api.233lyly.com`）公共头：uuid 空、onlyId、appVersionCode=4918769、channelId/apkChannelId=official、iosAndroid=a、selfPackageName=com.meta.box、supportAbi/appAbi=2、deviceBrand/deviceModel、systemVersion=13、systemVersionCode=33、Accept=application/json；明文 Content-Type=application/json; charset=UTF-8，加密改为 text/plain+Ed-Version。appKey/cpId 不进 App 接口。
- Combine 接口（`https://combine.233lyly.com`）恒加密，头：appKey、cpId、gamePackageName=com.netease.sky.meta、selfPackageName=com.meta.box、appVersionCode=0、gameVersionCode=431999、sdkVersion=30222、onlyId、env=system、metapaychannel 空、Content-Type text/plain、Ed-Version AO；续期再加 uuid 与 Authorization 或 sessionId。
- 滑块出图：POST `/verification/captcha/create`，加密体 `{bizCode:"ly_login_1wd65k6j", type:"blockPuzzle"}`。响应 data={token, image:背景图 PNG Base64, param:{blockImage:滑块图 PNG Base64}}；宽高从 PNG 头解析，兜底背景 310×155、滑块 47×155。
- 滑块校验：POST `/verification/captcha/verify`，加密体 `{token, points:"{\"x\":<保留1位小数>,\"y\":5.0}"}`（points 为 JSON 字符串，y 固定 5.0；x 按 round((背景宽-滑块宽)*拖动比例*10)/10 换算）。成功 code=200 且 data.verificationToken 非空。滑块 x 必须由用户在面板拖动产生，无图像识别/轨迹模拟。
- 发短信：POST `/auth/v1/sms/phone/login/with/length`，明文体 `{phoneNumber, verificationToken?}`。可先不带 token 试发，code=151000 表示需要滑块（再走出图→拖动→校验→带 token 重发）。成功 code=200 且 data.success!==false；data.length 为验证码位数（4 或 6，缺省 6）。手机号须匹配 `^1\d{10}$`。
- 登录：POST `/auth/v1/phone/login`，明文体 `{phone, phoneCode, enableDoubleToken:true}`。响应 data={accessToken, refreshToken, accessTokenExpire（绝对过期时刻，<1e12 按秒、否则毫秒）, myInfo:{nickname,...}}。拿到 accessToken 后立即走聚合链，全部成功才算登录完成。
- 聚合链：① POST `https://sso.233lyly.com/sso/sdk/empower/v2/check`，明文 JSON，头仅 Content-Type/Accept/appKey，体 `{selfPkgName:"com.netease.sky.meta", biz:"game"}`，取 data.tempToken；② POST `.../empower/v2/auth/token`，体 `{tempToken, userAuthToken:accessToken, permissionList:["user_info"]}`，取 data.authToken；③ POST `https://combine.233lyly.com/combine/auth/v2/account/sso/check`，加密体 `{authToken}`+Combine 公共头，响应 data={combineToken, myInfo:{uuid, sessionId, nickname, bindIdCard, age}}（uuid 可回退 data.uuid，sessionId 只在 myInfo）；uuid/sessionId 缺一失败。
- 续双 Token：POST `/auth/v1/double/token/renew`，明文，App 公共头+`isAuthorizable:"false"`，体 `{accessToken, refreshToken}` 两者都带；响应新双 Token 与 accessTokenExpire。
- Combine 续期：POST `/combine/auth/v2/account/check`，加密体 `{}`，额外头 uuid+Authorization=<combineToken 原样，无 Bearer>；失败且有 sessionId 时改带 uuid+sessionId 头重试。响应解析同 sso/check，combineToken 缺失沿用旧值。
- prepare 顺序：有 uuid+(combineToken|sessionId) 时每次先调 account/check；失败走 App Token 路径（有 refreshToken 且无 accessToken 或距过期 ≤300 秒先续双 Token，再跑聚合链；聚合失败且本轮未续过 Token 时续 Token 后重试聚合一次）；全部失败沿用缓存 uuid+sessionId。uid=uuid，session=sessionId，escapeSlash=true；extraReq={is_unisdk_guest:0,get_access_token:"1",realname:'{"realname_type":0,"age":<myInfo.age或22>}' }，extraSeed 仅 realname；combineToken 只存本地不进 uni_sauth。

### 11.8 应用宝（微信/QQ）

- 常量：wx_app_id `wx365db603f56bf4da`、offer_id `1109425751`、sdk_version `2.2.2`；login_type 微信 8、QQ 2。YSDK 签名 `sig=MD5(毫秒时间戳字符串 + "5C2F##3[6$^(68#%#D3E96;]35q#FB46")` 小写十六进制；微信申请与校验共用同一 ts/sig，QQ 隐式校验用新 ts/sig。YSDK GET 不带特殊 UA/Content-Type。
- 微信申请：GET `https://ysdk.qq.com/auth/wx_scan_code_login?noncestr=netease-all-<ts>&scope=snsapi_userinfo,snsapi_friend,snsapi_message&wx_appid=<wx_app_id>&loginplatform=2&sig=<sig>&appid=<wx_app_id>&timestamp=<ts>`（无 offerid/state），HTTP 200 且 ret=0 成功。
- 微信取码：把申请响应删掉 ret/msg 后其余字段原样作查询串，GET `https://open.weixin.qq.com/connect/sdk/qrconnect?<字段>`，响应 JSON `{uuid, qrcode:{qrcodebase64}}`，二维码以 `data:image/png;base64,<qrcodebase64>` 图片展示；存 uuid+ts+sig。
- 微信轮询：GET `https://long.open.weixin.qq.com/connect/l/qrconnect?f=json&uuid=<uuid>`，响应 `{wx_errcode, wx_code}`：403 用户取消、402 过期、无 wx_code 时 404 已扫待确认、其余（含 408）等待；出现 wx_code 即授权成功。
- 微信校验：GET `https://ysdk.qq.com/auth/wx_verify_code?channel=00000000&code=<wx_code>&offerid=<offer_id>&platform=desktop_m_wechat&client_hope_switch=1&wx_appid=<wx_app_id>&version=2.2.2&sig=<原sig>&anti_hope_switch=1&appid=<wx_app_id>&timestamp=<原ts>`。成功 HTTP 200、ret=0 且有 openid/atk；凭证 openid/atk/rtk/atk_expire（秒，缺省 7200）/pf/pfKey（大写 K），另存签发时刻。昵称 GET `https://api.weixin.qq.com/sns/userinfo?access_token=<atk>&openid=<openid>` 取 nickname（非致命）。
- 微信续期：issuedAt+atkExpire>now+120 秒视为有效；失效且有 rtk 时 GET `https://api.weixin.qq.com/sns/oauth2/refresh_token?appid=<wx_app_id>&grant_type=refresh_token&refresh_token=<rtk>`，须同时有 access_token 与 refresh_token 且无 errcode 才更新 atk/rtk/openid/expires_in（缺省 7200）/签发时刻，pf/pfKey 不更新；续期失败沿用缓存 atk。强制检测且无 rtk 时 GET `https://api.weixin.qq.com/sns/auth?access_token=<atk>&openid=<openid>`，errcode=0 记有效（仅诊断）。
- QQ 全程 iPhone UA，关闭自动重定向与自动 Cookie，手动合并 Set-Cookie 并带 Referer 链。入口 GET `https://openmobile.qq.com/oauth2.0/m_authorize?client_id=<offer_id>&scope=all&redirect_uri=auth://tauth.qq.com/&style=qr&response_type=code`，从响应 Location（含 xlogin）或正文 `var src="..."` 取 xlogin URL 并保存其查询串；GET xlogin（Referer=m_authorize、带 Cookie），从正文提取 `ptui_version=encodeURIComponent("<jsVer>")`。
- QQ 出码：GET `https://ssl.ptlogin2.qq.com/ptqrshow?s=8&e=0&appid=716027609&type=1&t=<随机数>&u1=http%3A%2F%2Fconnect.qq.com&daid=381&pt_3rd_aid=<offer_id>`（Referer=xlogin、带 Cookie）。响应 JS 文本 `ptui_qrcode_CB({qrcode:"<二维码URL>"})`，须拿到 qrsig Cookie；二维码内容即该 URL，本机一键授权链接 `wtloginmqq3://ptlogin/qlogin?qrcode=<URL编码的二维码URL>`。存 qrsig、全部 Cookie、xloginUrl/查询串、mAuthUrl、jsVer。
- QQ 轮询：GET `https://ssl.ptlogin2.qq.com/ptqrlogin?u1=http%3A%2F%2Fconnect.qq.com&from_ui=1&type=1&ptlang=2052&ptqrtoken=<hash33(qrsig)>&daid=381&aid=716027609&pt_3rd_aid=<offer_id>&pt_openlogin_data=<URL编码(xlogin查询串+"&pt_flex=1")>&device=2&ptopt=1&pt_uistyle=35[&jsver=<jsVer>]&r=<随机数>`。hash33：逐字符 `e=(e+(e<<5)+charCode)|0`，结果 `&0x7fffffff`。响应 ptuiCB 参数 [0] 状态码（66 未扫、67 已扫、65/68 过期、0 成功）、[2] 成功跳转 URL、[4] 提示、[5] 昵称。
- QQ 重定向解析（最多 6 跳）：提取 code 流 `auth://tauth.qq.com/...?code=..&pf=..&pfkey=..` 或隐式流 `https://imgcache.qq.com/open/connect/widget/mobile/login/proxy.htm#access_token=..&openid=..&pay_token=..&expires_in=..`；每跳带 UA/Referer/Cookie 并合并 Cookie，处理 HTML location/meta refresh 与 authorize 表单 POST（缺 g_tk 且有 p_skey/skey 时补 g_tk，初值 5381 同 hash33）。链走完仍持有 p_skey/skey 时兜底 POST `https://graph.qq.com/oauth2.0/authorize`（表单 response_type=code、client_id=offer_id、redirect_uri=auth://tauth.qq.com/、scope=all、state 空、switch 空、from_ptlogin=1、src=1、update_auth=1、g_tk、auth_time 毫秒、ui=UUID，Referer=m_authorize），从 Location/正文提取 code/pf/pfkey。
- QQ code 换凭证：POST `https://ysdk.qq.com/cmd/QQCodeLogin?`（带尾随 ?），JSON 体 `{"appID":"<offer_id>","loginCode":"<code>"}`，头 Content-Type 为字面量 `json`、Auth-Secret-ID=ysdk、Auth-Request-Time=<秒时间戳>、Auth-Secret-Digest=Base64(HMAC-SHA256(密钥 `yyb@cloud_game:CQ8FA#`，明文 `POST\n/cmd/QQCodeLogin\njson\nysdk\n<秒时间戳>\n<请求体JSON>`))。成功外层 code=0 且 data.ret=0，凭证 data={openID, accessToken, refreshToken, expiresIn（缺省 5184000）}；pf/pfkey 用重定向里的值。
- QQ 隐式校验：GET `https://ysdk.qq.com/auth/qq_verify_login?channel=00000000&offerid=<offer_id>&atk=<access_token>&ptk=<pay_token>&openid=<openid>&loginType=0&loginplatform=0&platform=desktop_m_qq&isCheckATK=1&isCheckPTK=1&version=2.2.2&sig=<新sig>&timestamp=<新ts毫秒>&appid=<offer_id>&client_hope_switch=1&anti_hope_switch=1&visitor_switch=-1&regChannel=`，HTTP 200 且 ret=0 成功，凭证 openid/atk/rtk/atk_expire/pf/pfKey，缺省回退隐式流原值。昵称 GET `https://graph.qq.com/user/get_user_info?access_token=<atk>&oauth_consumer_key=<offer_id>&openid=<openid>` 取 nickname，失败用 ptuiCB 昵称。
- prepare：QQ 不做续期/过期拦截直接输出缓存凭证。微信/QQ 输出 uid=openid、session=atk、escapeSlash=true；extra_data JSON 字符串微信为 `{login_type:8, session_id:"hy_gameid", session_type:"wc_actoken", openid, openkey:atk, pf, pfkey, zoneid:"1"}`，QQ 为 `{login_type:2, session_id:"openid", session_type:"kp_actoken", ...}`（zoneid 为字符串）；extraReq={is_unisdk_guest:0,get_access_token:"1",extra_data,realname:'{"realname_type":0,"age":22}'}，extraSeed={extra_data,realname}。

## 12. 功能对照与 MPay 扫码桥协议事实（1.2.0 核对）

### 12.1 功能对照清单（原版 → 自研版 1.2.0）

| 功能 | 自研版状态 |
|---|---|
| 打开游戏按钮（app scheme 拉起） | 已补：状态卡内「启动光·遇 / 打开游戏」，普通 scheme 链接 |
| 二维码图片渲染 | 已修：自研 QR 编码器字节模式/纠错 L/版本 1–14，容量 458 字节；成功只显示白底码图，失败提示并折叠原文 |
| 本机网页登录 | 已有（华为/荣耀 content URL、QQ 一键授权 scheme） |
| 扫码轮询/关闭停轮询 | 已有，补关闭按钮 |
| 模式切换 | 已有；tile 点击只查看详情，切换走账号行按钮 |
| 账号切换/小号切换 | 已有 |
| 刷新检测凭证 | 已有；按账号 id 检测，结果持久化回显过期三态 |
| 删除账号 | 已有带确认；删空当前生效渠道回落 iOS 官服 |
| 记住扫码账号开关 | 已接通 MPay 改写（见 12.2），默认关 |
| 系统通知 | 登录成功通知保留；切模式不发 |
| 自检诊断 | 自研独有；含 lastMpayDiag 折叠展示 |
| 更新提示 | 不做（定版：不接上游更新源、不加 GitHub 查看/推广链接） |
| 其他游戏界面 | 不展示（定版），接口代码保留 |

### 12.2 MPay 扫码桥协议事实

- 域名只有 `service.mkey.163.com`。覆写层前缀匹配、脚本内精确分发；规则 name 必须等于 script-provider 名。
- login_methods：往顶层 `entrance` 二维数组注入 `{type:17, name, login_url/icon_url/icon_url_large/text_color:"", hot:true}`；桥就绪（模式非 ios/official 且有选中账号）时置顶且名为渠道服秒登，否则末尾。ma75 不设 select_platform 组开关（disable_select_platform）。
- config：改 `data.game.config`：`qrcode_login_allow_third_party_channel=true`、`modules.login.select_platform/qrcode_select_platform=true`、`modules["login.qrcode"]` 的 `enabled=true/allow_mobile=1/allow_third_party_channel=true/allow_scan_mobile_qrcode=true/only_allow_ios_scan=false`；记住扫码开启时加 `web_token_persist`、`web_token_persist_3party`。login_methods 与 config 不分模式始终处理。
- create_login：request 把 query `cv` 强制改 `c3.15.0`（iOS 原生 cv 不支持扫码方式，是「暂不支持该登录方式」主因之一）；game id 取 `jf_game_id`/`game_id` 最后段。response 含 uuid 且桥就绪时武装 pendingBridgeQr 并改 `query_interval=1`。
- qrcode/query：uuid 与 pending 一致、120 秒内、桥就绪才伪造：删顶层 code/reason，`qrcode{status:2,uuid,valid:1}`，`login_info{login_channel:"netease",code:"netease_qr_bridge_"+uuid}`，写 confirmedAt。
- exchange_token（users/login/qrcode/exchange_token）：request 含桥 code 写 15 秒 TTL 标记；response 命中桥 code 或 confirmed 后 15 秒窗口且桥就绪时整包替换 `{user,ext_info}`，user.id 为 16 位纯数字、login_type:1、login_channel:"netease"、昵称字段与 client_data base64、实名/绑定状态字段齐全；强制 200、剥 hop 头与 x-uni-encryption。记住扫码时 ext_info 写 is_remember。
- users/* 其余接口：request 本地应答（路径/query/体含桥 uid/token）；realname|aas|anti 路径应答实名结构。桥接身份为固定值（对齐原版 BRIDGE_UID/BRIDGE_TOKEN，1.9.0-r2 起；此前随机生成存本地状态，重导入/换平台后游戏本地旧身份不被识别、重开自动鉴权失败、首个 uni_sauth 不发出，须手动点二维码才注入——见 25.4）。旧随机身份迁移保留 bridgeIdentityLegacy 继续识别，旧 token 前缀 sky-bridge- 亦可识别；users/* 游戏 id 按请求 jf_game_id/game_id 解析。
- MPay response 只回 body 或剥 content-length/encoding 等 hop 头，避免长度过期截断。

### 12.3 uni_sauth 回填事实

- 签名 HMAC-SHA256(sign_key, method+path+"?"+query+body+"\n"+ts+"\n"+nonce)，改写后原 ts/nonce 重签并更新 Content-Length；原签名复算不过透传。
- 渠道模式删 channel_gameid，sdk_ext_info 内 app_channel 改渠道 id、cp 改 "a"（解析失败删字段）。official 仅 platform=ios 且 login_channel=netease 时只改 platform="ad"；ios 模式 ma75 纯透传。
- 响应校验 HTTP 200 且 code=200。seedObj=完整改写后 payload+sdk_udid+extraSeed，删 hostid/sdklog。props 删大小写变体旧键后回填 SAUTH_JSON=JSON.stringify(seedObj)、SAUTH_STR=全字段 k=v& 拼接（strict 渠道逐值严格编码、username 换响应值）、LOGIN/APP/SOURCE_APP_CHANNEL、SOURCE_PLATFORM="ad"、UID/UIN/CHANNEL_UID、SDK_CHANNEL_ID、SESSION、EXT_ACCESS_TOKEN/EXT_ACCOUNT_ID 空串、有 username 时 FULL_UIN。ma75 不回填 PLATFORM/PAY_CHANNEL。

## 13. 原版机制对齐（1.3.0）

真机抓包（2026-12-28）：login_methods 注入与 create_login cv 改写均生效，
qrcode/query 每秒轮询始终 status=0，脚本未伪造确认。逐函数对照原版后对齐：

| 机制 | 原版 | 自研版原实现 | 1.3.0 对齐 |
|---|---|---|---|
| 桥就绪判定 | activeMode 非官服 + 该游戏配此渠道 + 当前 cred 非空，不验有效性 | 模式非官服 + 账号列表非空 | 同原版：加渠道已配置与 cred 非空 |
| create_login 武装 | 200+uuid+桥就绪才武装并改 query_interval=1、写 scanner_guide_text；未就绪清 pending | 同条件但无 scanner 提示 | 补 scanner_guide_text，未就绪记原因 |
| query 确认 | uuid 一致+120 秒内+当刻桥就绪才伪造；未武装静默透传不写状态 | 同条件，但每秒写诊断并整包 saveState | 未确认不写主状态，只写独立诊断槽并记细分原因 |
| 账号启用 | select 校验存在、同请求设 activeMode 并清 pending | 只写 selected，前端两步 setMode | 原子化同原版，前端一步 |
| 切官服/删账号 | 切 ios/official 清 pending；删 pending 所属渠道清 pending | 从不清 pending | 同原版 |
| 登录保存 | 自动设 activeId 并切 activeMode 到该渠道 | 同 | 保持 |
| 状态保存 | 整包覆盖，但游戏侧未武装不写、瞬时标记独立槽 | 整包覆盖且每请求写诊断 | 合并式保存（顶层+渠道级子键，只写本次改动）；诊断与 exchange 标记独立槽；plan 按游戏分槽 |
| selected 失效 | activeId 自动修复为首个 | 桥回退首个但 UI 不显示生效 | UI selected 同步回退首个 |

根因判断：旧版每秒 query/login_methods/config 都整包 saveState，并发实例
（面板切换/登录异步保存与游戏请求）用旧快照互相回滚 accounts/activeMode/
pendingBridgeQr，表现为切换掉登录、重登后桥仍未就绪或 pending 被清。
1.3.0 以合并式保存+独立诊断槽消除回滚，面板自检新增桥就绪/生效账号/
pending 武装/未确认原因（不显示凭证）。

## 14. 全渠道原版对照对齐（1.4.0）

2026-12-28 用户反馈安卓官服点秒登后二维码弹窗一直等待扫码，并扩大范围：
全部登录机制逐项对照原版（移植版脚本）审计后对齐。原版官服机制要点：
安卓官服/iOS 官服模式下 MPay 扫码桥禁用（桥只服务渠道模式），官服靠
真扫码——游戏内扫网易官服码或第三方渠道码，exchange 真实响应被捕获
（login_channel 与第三方 SAUTH_JSON，30 秒窗口），uni_sauth 阶段据捕获
改写；无捕获时安卓官服只改 platform=ios→ad。等待扫码不自动确认是
官服模式的原版预期行为，不是武装失败；面板自检桥状态会显示官服原因。

| 渠道/机制 | 原版机制 | 自研原实现差异 | 1.4.0 对齐结果 |
|---|---|---|---|
| iOS 官服 | 桥禁用、透传；真扫网易码但残留第三方 login_channel 时 stale 修复并重签名；exchange 只记 channel 不捕获 sauth | 纯透传，无 stale 修复 | 补 stale 修复（只改三渠道字段）、清捕获 sauth 后透传 |
| 安卓官服 | 桥禁用靠真扫码；真扫第三方用捕获 SAUTH 构造会话（skip 表、extraReq/extraSeed 分流、is_unisdk_guest 只进 extraReq、escapeSlash 非华为/荣耀、strict 仅华为、base64 session 解包）；普通只改 platform；response 只回填 SAUTH_JSON 且 sdkuid 须一致、seed 删 hostid/sdklog 不加 sdk_udid | 与渠道走同一全量回填；无真扫捕获 | 全量对齐；official response 只回填 SAUTH_JSON |
| exchange/记住扫码 | 真实响应捕获 lastQrChannel/lastQrSauth（柔性解码）；qrRemember 开时真实响应回填 ext_info 与 pc_ext_info 的 is_remember；桥假用户 ext_info 恒 {} | 相反：真实不回填、假桥回填；无捕获 | 对齐原版 |
| MPay create_login | 所有游戏改 cv | 只认 ma75，gameId 缺失不改 | gameId 为空仍改 cv，显式非 ma75 透传 |
| users 本地应答 | token 只认 body | path/query/body 任一含 token 都命中 | 收窄为原版 |
| plan | 按游戏分键、校验 gameId 与绝对时间差 30 秒 | 非 ma75 清 plan、任意游戏消费、只查超时 | 对齐；非 ma75 不动 plan |
| 华为 | DimensionalCode 二维码/网页、async 轮询、XML loginByQrCode、silent_token、getGameAuthSign；uni huawei/6.1.0.301/strict | 主链已真机跑通 | 不动主链，回归保护；tested 标记改已测；XML 标签支持属性 |
| 荣耀 | 站点三元组、XML、silent_token 变换、aggregate/login、configLogin；errorCode 非 undefined/null/"0" 才拒绝 | errorCode:null 当错误；session 存前端 | 修 null 判断；session 服务端化（pendingLogin，不回传面板）；XML 属性 |
| vivo | 官方登录页、回调、小号；账号 id 由主 openId 派生，subOpenId 只是 cred 字段；回调重试只增删 _vretry | uid 以 subOpenId 为键产生重复；重试重编码查询串；回调后轮询等不到 done | uid 改主 openId+存量合并迁移；重试只动 _vretry；回调 done 标记+成功页自动回控制台 |
| B站 | 签名二维码轮询、auto.login 续期；HTTP 不跟随重定向/不自动 cookie | auto.login 跟随重定向；二维码 id 编码不严格 | autoRedirect/autoCookie 关；strict 编码；cred.updatedAt |
| 4399 | OAuth 回调、双路续期；重登缺 token 保留同 uid 旧值 | 缺 token 填空串整包覆盖；回调停在官方页、轮询等不到 done | 保留旧 access/refresh；done 标记+成功页回控制台；不跟随重定向 |
| 九游 | RSA/AES 信封、短信、214 多账号、refreshLogin；si.apply 失败带空 si 继续；发短信失败且已有 si 重置重试 | si 失败硬拦截；手机号硬编码大陆号；214 label 拼法不同；RSA ver/公钥非原子 | si 降级继续；countryCode 透传放宽号码；label 对齐；ver>0 原子替换 |
| 233乐园 | onlyId 派生密钥、AES-ECB、滑块、短信双 Token、SSO 聚合；解密失败回退明文、SSO 只明文、Ed 大小写不敏感；renew 须响应带新 accessToken；过期缺失不预续期；prepare 有 combineToken 即尝试 | 无明文回退；renew 用旧 token 假成功；prepare 门槛过严；points 格式 | 全部对齐；points {"x":12.0,"y":5.0} 形态 |
| 应用宝微信/QQ | 微信 wx_scan_code_login 签名、qrconnect 长轮询、rtk 续期；QQ ptqrshow/ptqrlogin、QQCodeLogin HMAC、graph get_user_info 验 ret；ptuiCB 解 JS 转义 | verify 假阳性；ptuiCB 不解 \x/\u 转义；微信/QQ 共用 id 可能碰撞；跟随链差异 | QQ/微信 liveVerified 真实判定；转义解码+单双引号；id 带 entry 并迁移；connect 提前 break、HTTP 异常兜底、表单只认 authorize |
| 凭证检测 verify | 要求真实续期成功 | prepare 缓存兜底也判 valid | 缓存兜底判 expired、网络判 network_error |
| 面板轮询 | pendingQr 存服务端、递归 setTimeout+防重入 | setInterval 无防重入、瞬时错误即停、session 存前端刷新即丢 | 链式 setTimeout 防重入、网络错误继续轮询；非华为 session 服务端化只回 pending 桩 |
| uni_sauth 细节 | Content-Length 仅原有才更新；sdk_ext_info 只处理字符串；无 sdkVersion 删键；prepare 抛错透传 | 恒写 Content-Length；对象形态也改；保留旧 sdk_version；同步抛错挂起 | 全部对齐；prepare try/catch+once 保护 |
| 状态保存 | 整包覆盖+独立槽 | 合并式保存（自研改进） | 保留合并式；诊断不回填主状态；settings/pendingLogin 纳入渠道级合并 |

无真机账号渠道（荣耀/vivo/B站/4399/九游/233/应用宝）文档仍标注未真机实测（面板标记 1.9.0-r3 起已去掉）；
华为秒登 1.3.0 已真机跑通，1.4.0 做回归保护未改其主链。

## 15. 覆写规则对照（1.4.0）

| 项 | 原版 Loon | 移植版 Stash | 自研版 | 对齐 |
|---|---|---|---|---|
| 规则数 | 17 | 17 | 12 | 缺 OPPO 3+快手 2：不在自研渠道范围，有意排除，desc 明示；只补规则不补 handler 等于扩大 MITM 面，不做 |
| timeout/max-size/interval | 20/无/无 | 20/16777216/86400 | 同移植版 | 一致 |
| 规则 name / per-rule script | — | provider 名 | sky-multi-channel-login、无 script: 字段 | 符合 Stash 要求 |
| 正则范围 | 前缀匹配 | 前缀匹配 | 前缀匹配+脚本内精确分发 | 面板入口补 query 支持 (?:[/?].*)?$；不扩大拦截面 |
| require-body | create_login request 不需 body | 全 true | create_login request 改 false | 对齐原版 |
| MITM/force-http-engine | 10 域名 | 11（含自定义入口） | 6 | 差 heytap 四域名+open.kuaishou.com，与排除渠道对应 |
| 脚本内分发 | 面板/uni_sauth/MPay/回调 | 同 | 同顺序，回调改精确路径匹配 | 对齐 |

tests 含规则覆盖检查：12 条规则、name 全为 provider 名、无 per-rule
script:、MITM 6 域名不含 heytap/kuaishou、版本 1.4.0。

## 16. 与原版关系与再分发（GPL-3.0）

本项目学习原版 Naptila/netease-android（渠道登录实现参考
KKeygen/idv-login）的实现机制后用自己的代码表达。原版为 GPL-3.0、
完全免费、禁止闭源倒卖：任何使用或修改其代码的衍生作品在分发时须
保留原始版权与协议声明，并同样以 GPL-3.0 完整开源对应源码。作者建议
自行 Fork 托管、核对 diff 后同步，勿用来源不明的二次修改版。
本仓库根目录附 GPL-3.0 LICENSE 全文；分发本项目（含二次改版）时须
遵守上述义务：保留版权与协议声明、GPL-3.0 开源对应源码、禁止闭源倒卖。
来源致谢：Naptila/netease-android、KKeygen/idv-login。

## 17. 主屏幕 Web App（1.4.0）

纯网页版，不做 TestFlight/IPA。面板含 apple-mobile-web-app-capable、
apple-mobile-web-app-title=Sky Multi-Channel Login、theme-color 黑色、
viewport-fit=cover 与安全区 padding、内嵌 PNG 图标（data URI）。
Safari 打开控制台后分享 → 添加到主屏幕，即可全屏打开；前提仍是所选平台代理工具开启且规则启用，关代理时图标打开的是 GitHub Pages 占位页，不要填账号。

## 18. 三平台分发（Stash / Loon / Shadowrocket，1.4.0）

一份脚本三平台共用（`sky-multi-channel-login.js`），核心登录逻辑不分叉，
差异收敛在脚本头部平台适配层：

| 项 | Stash | Loon | Shadowrocket（小火箭） |
|---|---|---|---|
| 分发文件 | `.stoverride` | `.plugin` | `.sgmodule` |
| 规则 | 11 条 script 规则（1.6.8 删退路面板规则） | 11 条 http-request/http-response，与覆写一一对应 | 11 条命名规则，与覆写一一对应 |
| MITM 域名 | 6（+force-http-engine 6） | 6 | 6（`%APPEND%`） |
| 平台识别 | 无 argument，默认 stash | 规则 `argument="platform=loon"`，`$loon` 全局兜底 | 规则 `argument=platform=shadowrocket` |
| `$httpClient` timeout | 秒 | **毫秒**（适配层 ×1000） | 秒 |
| 阶段判定 | `$script.type` | `$script` 无 type，回退「有 `$response` 即 response」 | 同 Loon |
| 本地应答 | request/response 均可 | request 用 `{response:{...}}`，response 须 `{status,headers,body}` | 同 Loon，且需显式 Content-Length（适配层统一补） |
| 脚本自请求防重入 | 旁路头 `X-Sky-Login-Bypass`（访问 MITM 域名时带，入口放行） | 同左 | 同左 |
| 凭证存储 | Stash 持久化 | Loon 持久化 | 小火箭持久化（三平台独立、不互通） |

三份规则文件里的脚本地址均为同域固定地址并带版本查询串（当前 `https://beisuye.github.io/sky-multi-channel-login/sky-multi-channel-login.js?v=1.7.0`），Stash 覆写、Loon 插件与 Shadowrocket 模块三处必须同源同值，升版时随版本号同步更新查询串，禁止手改单份；发布一致性测试校验三份规则与覆写同源（域名、路径、脚本 URL、MITM 域名）。三平台只启用一个，同时开会重复拦截；换平台需在新平台重新登录各渠道账号。
Loon 需开 MITM、脚本、重写开关并生成证书在 iOS 完全信任；小火箭需在
配置里开 HTTPS 解密、生成证书并完全信任。tests 含两平台 mock：
面板应答形态与 Content-Length、面板 JS 解析、状态平台标识、华为
create_login 武装 → query 伪造确认、timeout 单位、旁路放行、规则与
覆写一一对应。真机状态：Stash 华为秒登已跑通；Loon 控制台已真机打开、华为登录待验证；Shadowrocket 尚未真机验证。待真机项：Loon/小火箭华为登录与秒登、证书信任后 MITM 是否生效。

## 19. ProxyPin 端（1.8.0 恢复正式支持）

> ProxyPin 曾在 1.5.0–1.5.2 作为实验端、1.5.3 移除；1.8.0 起按塑的决定恢复正式支持，四平台口径。分发文件 `sky-multi-channel-login.proxypin.json`：JSON 数组单条脚本对象 `{enabled, name, url, remoteUrl, script}`，`url` 为窄匹配列表（面板、uni_sauth、MPay、4399/vivo 回调，与三平台 11 条规则/6 个 MITM 域名等价），`remoteUrl` 指向同域脚本 `?v=1.8.0-r9`（小修防缓存后缀，版本号仍 1.8.0；r7 起对齐原版 v2.1.5 ProxyPin 机制：uni_sauth 请求阶段 await prepare、fetchDirect 形态网络层、无串行队列与 timer 竞速、session-first 加载 finally 落盘；进主页面手动关抓包，白名单可选），`script` 内嵌同版完整脚本作兜底。导入方式：ProxyPin 脚本管理页导入该文件 URL 并启用，只启用一个平台。

### 19.1 断网问题与直通原则（1.8.0）

反馈「开启 ProxyPin 后其他软件都没有网络」的根因判断：ProxyPin 是全设备代理，所有 App 流量都经它；旧适配层对每个进入脚本的请求都先读存储、再进全局串行队列跑核心逻辑（核心最长等 30 秒），规则匹配一旦过宽或用户手填全匹配，全部请求被串行拖住，表现为其他软件无网络；异常若在适配层抛出，按 ProxyPin 约定 onRequest 返回 None 即中断请求，也会放大为断网。修复三条：

- 配置层收窄：`url` 只匹配目标域名路径，绝不全匹配。注意脚本 URL 匹配只决定脚本是否执行，HTTPS 抓包默认仍对全部域名 MITM，证书锁定类 App 会断网；必须在 ProxyPin「域名过滤 → 代理域名白名单」启用白名单，只放行 beisuye.github.io、mgbsdk.matrix.netease.com、*.unisdk.netease.com、service.mkey.163.com、m.4399api.com、joint.vivo.com.cn，其余直通不解密（官方语义：只有白名单域名被代理）。脚本配置文件格式不支持声明域名过滤，此步只能在 App 内手动设置，README 导入步骤已写明。白名单完整性已逐渠道核对（iOS/安卓官服、华为、荣耀、vivo、B站、4399、九游、233、应用宝微信/QQ）：只有面板、uni_sauth 改写、MPay 扫码桥、4399/vivo 回调捕获需要 MITM；各渠道登录/续期请求由脚本在面板 API 内主动 fetch，华为/荣耀/vivo/4399 网页登录页浏览器直连（仅 vivo/4399 的回调页需拦截捕获，已在名单内），白名单外直通不解密照常联网，故渠道官方域名不进白名单。宁窄勿宽，不加全域名或渠道官网整域。逐渠道对照表见 README ProxyPin 配置节。白名单填法按官方源码（host_filter.dart）：条目为正则、`*` 转 `.*`，故 `*.unisdk.netease.com` 合法；逐条添加、只写域名不带协议/端口/路径，白名单页启用开关必须打开（白名单启用时优先于黑名单）；过滤命中流量跳过拦截器链与抓包记录原样转发，故抓包列表无非白名单域名是生效判定。r3：适配层改写 body 同步 rawBody，面板自检显示构建标识。
- 脚本层第二道防线：适配层入口 `ppIsTargetRequest` 先判定，只有面板/uni_sauth/MPay/4399/vivo 回调进入核心；非目标请求零处理原样返回，不读存储、不进队列。脚本自请求带旁路头，入口直接放行防重入死等。
- 异常放行：onRequest/onResponse 全程兜底，任何异常返回原请求/响应，绝不中断流量。本地应答暂存改按「方法+URL」键排队，避免并发请求串扰替换。

### 19.2 适配层要点

- API 与三平台不同源：`onRequest(context, request)`/`onResponse(context, request, response)` 返回修改后对象，请求阶段不能直接本地应答；无 `$persistentStore`/`$httpClient`/`$done`，靠 `fetch`、File、getApplicationSupportDirectory 与 context.session 垫适配层，核心登录逻辑不分叉。
- 存储：context.session 同步缓存 + 应用支持目录 `sky_multi_channel_login_store.json` 落盘，凭证只存本机 ProxyPin 沙盒，四平台独立、不互通。
- 本地应答：请求阶段暂存结果、请求体中和为 `{}` 放行真实上游（面板入口 github.io 有真实上游），响应阶段按请求键取暂存整体替换。
- 安全：ProxyPin 默认根证书与私钥曾全网共享，必须本机重新生成根证书再安装信任，严禁直接信任默认证书；不要导入来源不明的转发配置。
- 诊断出口：适配层异常、核心超时/异常、存储加载/落盘结果、uni_sauth 命中/改写/透传原因与原始时间戳年龄写入诊断槽，面板自检可见，不含凭据；异常放行保网络但不静默。
- 时间戳：uni_sauth 改写重签前刷新 X-Gas-Timestamp 为当前时间（保持秒/毫秒格式），避免 prepare/串行队列延迟后原始时间戳过期被服务端拒绝。
- 真机状态：待塑真机验证（开启后其他软件联网、面板打开、一个渠道登录秒登），未实测前不宣称已通过。

## 20. 同步原版 v2.1.3（1.7.0）

同步范围：原版 Naptila/netease-android v2.1.0–v2.1.3 中与光遇相关的
机制改动，逐函数对照、用自研代码表达，不整段复制原文。明确不做：
OPPO 扫码（光遇无此渠道）、暗色跟随系统
（保持固定暗色黑绿）、其他游戏。华为已通路径回归保护（登录/秒登
逻辑与文案外不变）。

### 20.1 vivo 扫码登录（新增）

- 信封：`passport.vivo.com.cn` safe 接口。参数串（业务参数 +
  `countryCode=CN/deviceType=pc/timeStamp/nounce=md5(ts+随机)/
  locale=zh_CN/authcookie=1/e=3/msminv=26060500`）以
  `k=v&...`（值 encodeURIComponent）拼接后 AES-128-CBC 加密，
  固定 IV 为字符串 `16-Bytes--String`，随机 16 字符 hex 串作
  AES 密钥；密钥经 vivo RSA 公钥（SPKI 常量，取自原版
  `getVivoQrRsaPub` 处）PKCS#1 v1.5 加密。请求体
  `encData=<密文 hex>&encKey=<base64>&encVer=1_1_2`，
  头带 Origin/Referer/X-Requested-With 与 cookie jar。
  响应 `enc:<hex>` 用同密钥/IV 解密为 JSON，明文 JSON 直接解析。
  加密原语复用九游已有 `chB_aes*`/`chB_rsa*`/`chB_parseSpki`。
- 状态机两段：`generateQRCode {QRCodeScene:"pcLogin"}` 取
  `scanCodeNum`，二维码内容即该原串；`checkQRCodeState`：
  15015 等待、15016 过期、0 已扫码转确认段（记 nickName/openid）；
  `checkUserConfirm {scanCodeNum, rememberMe:true, clientId:"67"}`：
  15021 等待确认、15016 过期、15022 手机端取消、0 成功。
- 成功后 cookie jar 走既有 union 拉小号/选小号（指定 > 上次 >
  第一个）/union/use 保存凭证；union 拉不到时先 GET
  `v3/web/login/authorize?client_id=67&redirect_uri=...` 兜底
  （合并 cookie、Location 取 openid）再重试 union。
- 面板：vivo 登录方式改二维码+网页双选项，网页为副入口同页跳转
  （二维码视图内亦显示「网页登录」副按钮），二维码弹窗轮询 1.8s。
  二维码申请失败回落网页入口。MITM 域名不新增（passport 域名只由
  脚本 `$httpClient` 直连，不拦截）。

### 20.2 九游小号

- 凭证新增 `serviceTicket/passportKey/mobile/subAccounts` 持久化；
  账号主键改 `passportKey||accountId`（passportKey 优先手机号）。
  旧条目迁移：用 `phone/mobile` 补齐 passportKey，同手机号多条
  合并（保留选中/最新凭证、小号并集、缺失字段互补），无手机号但
  accountId 出现在另一条 subAccounts 里的并入那条；新登录 upsert
  按 accountId/小号列表对上旧条目并清孤儿。比原版更稳。
- 214 自动选号：`loginBySmsCode` 返回 214 时以 serviceTicket
  分页拉全量小号，自动选上次小号（无则第一个），带
  serviceTicket+accountId 再次登录，不再要求面板手动选号
  （旧选号参数兼容保留）。
- 分页拉全量 `ucFetchAllSubAccounts`：先
  `unifiedAccount.loginAccountSwitch`，空则
  `unifiedAccount.pageQueryGameAccount` 第 1 页，之后按
  totalCount 翻页（每页 10、最多 5 页）；小号标签由
  accountRemark/description/subDescription/accountRoleInfo/
  accountAlias 去重取前两段。任一步失败保留已有数据。
- 面板小号下拉（>1 显示）+ `/api/uc_sub` 切小号
  （`loginByServiceTicket`，缺 serviceTicket 时提示重新短信登录）。
- prepare 两级续期：`ucid.user.refreshLogin` 失败再
  `unifiedAccount.loginByServiceTicket`；刷新验证（forceRefresh）
  成功后同步小号列表并在消息中报个数。两级都失败沿用缓存 sid
  （验证判过期，不假阳性）。

### 20.3 荣耀未授权确认授权

silent_token 换码错误码 1301（`error`/`sub_error`）时 poll 返回
`need_grant`，凭证暂存服务端 pendingLogin 5 分钟；面板弹窗显示
「确认授权」按钮，点击以 `confirm=1` 带
`isPermissionGranted=1` 重试聚合。失败保留暂存与按钮可重试；
关弹窗/切渠道走 `/api/login/cancel` 清暂存；过期返回 expired。
续期（prepare）路径永不自动带授权标志。

### 20.4 切回标签页恢复轮询

所有二维码轮询渠道共用：`visibilitychange`（非 hidden）/
`pageshow`/`focus` 触发立即补轮询，300ms 节流；单次轮询
AbortController 10s 超时；序号（pollSeq）防竞态，旧响应丢弃；
关弹窗/切渠道取消在途请求并停轮询。

### 20.5 文案

华为/荣耀扫码提示弱化品牌手机说法：「任意手机扫码，或点
「网页登录」登录华为/荣耀账号」；按钮文案统一「网页登录」
（QQ 一键授权保留括注）。

### 20.6 手动检查更新

页脚「检查更新」按钮手动触发（不自动检查）：面板 fetch 自研版
同域 `https://beisuye.github.io/sky-multi-channel-login/version.json`
（仓库根目录 `version.json`，含 `version/summary/changelog`），
查询串时间戳 + `cache:"no-store"` 强制绕缓存，AbortController
8s 超时；与当前脚本版本数值比较，三种 toast：已是最新版本 /
发现新版本 vX / 检查失败。绝不指向原版地址。version.json 为同域
静态文件，面板规则不拦截、真实上游应答。

### 20.7 待真机验证（1.7.0 新增）

vivo 扫码全链（生成/扫码/确认/union/秒登）、九游 214 自动选号与
小号下拉切号及两级续期、荣耀 1301 确认授权、切回标签页补轮询
手感、检查更新在代理开启/关闭两种状态下的结果。华为登录与秒登
回归确认不受影响。

## 21. ProxyPin 恢复支持（1.8.0）

见第 19 节。四平台口径统一，版本号升 1.8.0（新增平台属大改动）：脚本 VERSION、version.json、四平台规则版本与脚本 URL 查询串 `?v=1.8.0`、README 与本文件文首同值。测试新增 ProxyPin 配置窄匹配、非目标流量直通、异常放行用例；华为已通路径回归保护。

## 22. 同步原版 v2.1.5 与 ProxyPin 机制对齐（1.8.0-r7）

上游监控水位：Naptila/netease-android v2.1.5，HEAD
`febb9ab1a1de5eb40a57e14f35ae35b1e76f7afb`（无 Release/Tag，
以 CHANGELOG/version.json/commits 为准）。v2.1.3→v2.1.5 共
5 个提交，无渠道逻辑变化：

- v2.1.4 更新日志缓存失效、v2.1.5 面板并发修复：针对原版后端
  检查更新的 6 小时缓存与状态覆盖；自研检查更新为面板前端直拉
  同域 version.json（no-store、无缓存、无状态写入），不适用。
- tests 目录增删、发布元数据：运行时不适用；自研保留自己的测试，
  版本号用自研体系（仍 1.8.0，查询串 r7 防远程缓存）。
- 发布后文档：ProxyPin 进游戏手动关抓包、关 SOCKS5/改端口、
  独立 CA 保留信任——已同步到 README 与面板提示。
- 多游戏/OPPO/快手：不适用，不引入。

ProxyPin 机制对齐原版：uni_sauth 请求阶段 await 渠道 prepare
现场换短效 session；网络层 fetchDirect 形态（删 hop-by-hop 头、
字符串 body、不带浏览器选项、text 退 body 字节）；无串行队列、
无 setTimeout/clearTimeout 竞速；入口 session-first 加载、
finally 落盘、原地返回宿主对象保留 scriptContext。面板检测
预热缓存保留作 prepare 失败退回。域名过滤白名单可选（原版
不要求，靠脚本 URL 单条宽正则收窄）。登录成功进主页面后手动
关闭抓包，脚本 API 无法自动关；重登/切号/断线重连再开启。

## 23. ProxyPin 逐行对照原版（1.8.0-r8）

r7 真机 uni_sauth 仍挂满 30 秒（MCP 实测 durationMs 约 30024、
status=-1、未改写）。逐行对照原版 v2.1.5 ProxyPin 脚本与
ProxyPin 宿主源码后对齐：

- 配置 URL：原版单条正则字符串；自研原 19 条通配数组。宿主
  ScriptItem.match 对每条 pattern 做 `*`→`.*` 后匹配
  domainPath（scheme://host+path，无 query），任意一条命中只跑
  一次，不重复触发。r8 改单条正则（无逗号，防宿主按逗号拆分）。
- 存储：原版 session 单键整包 JSON 字符串、session-first 命中
  不读文件、冷启动 existsSync/readAsStringSync、保存写 session
  + pending 链 writeAsStringSync、finally 只 await pending。
  自研 r7 每请求 await 异步 exists/read/write + 取目录。r8 对齐。
- fetch：原版 fetchDirect 删 content-length/content-encoding/
  transfer-encoding/connection/x-requested-with（不删 host），
  headers 非空才传，POST body 缺省 ""。宿主 XHR 桥按 String 收
  头值、Dart 侧 http 抛错时回调永不触发、fetch 永不 settle；
  r8 头值强制字符串。脚本 fetch 直连不经代理，抓包缓冲看不到
  华为续期流量属正常，不能据此判断 prepare 未发出。
- 返回形态：原版只改 request.body/headers 原地返回，不动
  rawBody；宿主 convertHttpRequest 只读 body 重建。r8 不改 rawBody。
- 签名：原版保留原始 X-Gas-Timestamp/Nonce 重签；r8 取消 r2
  的时间戳刷新。prepare 只跑一次，华为仅 rtnCode=2 刷新重试。
- 诊断：每步 console.log `[sky-login-step]` 标记（入口/加载/
  fetch 开始与响应/核心完成/落盘），挂起时以最后一步定位。
- 保留差异：面板在 github.io（原版 mgbsdk 面板）、本地应答
  暂存替换、目标判定第二道防线、预热缓存退回、plan FIFO。

## 24. 同步原版 v2.1.6（1.8.0-r9）

上游监控水位：Naptila/netease-android v2.1.6，HEAD
`d07a351db3098e2346656060b1f930dc3b5c33fc`（2026-12-29 发布，
华为/荣耀扫码长轮询超时放宽与扫码状态处理，四端同步）。
diff 已审：仅扫码状态、面板轮询与版本字符串，无新增外发域名
或可疑请求。自研逐项对齐（自己的代码）：

- 华为扫码状态：async 响应 resultCode `103000201` 判二维码
  过期、`103000202` 判已扫码待确认；荣耀此前已有同码处理。
- 完成标记：华为/荣耀登录成功后 pendingLogin 保留
  `{done, nick, completedAt}` 60 秒，重复/并发 poll 直接返回
  done（含面板 payload），不再拿已消费 qrToken 重查；新开
  登录（start）清除标记。荣耀未授权 grant 暂存与 need_grant
  重返此前已等价实现。
- 面板长轮询：华为/荣耀 poll 中止超时 10s→22s、间隔
  1800ms→600ms；切回前台时在途长轮询未满 12s 不中止重启，
  避免长轮询被 visibility/focus 反复打断。
- 原版其余文件为四端版本号/规则字符串同步；自研查询串改
  `?v=1.8.0-r9`、构建标识 1.8.0-r9，版本号仍 1.8.0。
  ProxyPin 华为已通的 uni_sauth/prepare 路径未改动。


## 25. 多游戏面板改造（1.9.0）

上游监控水位更新：Naptila/netease-android v2.1.6，提交
`893d785ec3fe787f1d28715d50fe0bb15baa4fc3`（docs 同步
v2.1.3–v2.1.6 changelog；功能提交为 `d07a351`）。塑原话：
「我们的面板做的做成和原版一样，但是配色用我们的，缺少的
游戏也加上」。机制对齐原版、用自研代码实现，不整段复制，
保留 GPL-3.0 与致谢。

### 25.1 游戏/渠道矩阵（原版配置事实）

| 游戏 | 渠道（另含官服iOS/官服安卓） |
| --- | --- |
| 光·遇 ma75 | 4399、B站、华为、荣耀、vivo、应用宝、九游、233乐园（无 OPPO/快手） |
| 明日之后 g66 | 4399、华为、荣耀、vivo、OPPO、应用宝 |
| 第五人格 h55 | 4399、B站、华为、荣耀、vivo、OPPO、应用宝、九游 |
| 阴阳师 g37 | 4399、B站、华为、荣耀、vivo、OPPO、应用宝 |
| 蛋仔派对 u5 | 4399、华为、荣耀、vivo、OPPO、应用宝、快手、233乐园 |
| 实况足球 ma78 | 华为、荣耀、vivo、九游 |

特殊开关：ma75 `disable_select_platform`；h55/u5/ma78
`inject_platform_prop`（渠道模式回填 PLATFORM=ad，iOS 模式
ios_reset 回填 PLATFORM=ios）；g37 `use_simulator_bridge`
（官服安卓/渠道模式模拟器 SAUTH_STR 与
LOGIN_CHANNEL=netease_simulator 等回填）；g37/ma78
`qr_code_params`（cv=a5.21.0 等覆盖 create_login query）；
g37 华为 `extra_sdk_info`、ma78 华为 `openid_auth`
（extra_data 形态照原版，含其拼写 `transtition_version`）。
其他未配置 MPay 游戏：通用强制原生扫码入口
（login_methods/config/create_login cv 覆盖对所有游戏生效，
桥秒登仅配置游戏）。

### 25.2 架构与隔离

- `GAMES[gameId]` 配置表：name/signKey/appScheme/特殊开关/
  per-channel 参数（package_name、sdk_version、app_id/cp_id
  等协议事实）；现有渠道适配器经 `_caCfg`/`chB_cfg` 按游戏
  取参，默认值即光遇参数。
- 状态：`activeGame` + `games[gid]={activeMode,accounts,
  selected}`；ma75 沿用顶层 activeMode/accounts/selected
  存量兼容。diag/pendingLogin/pendingCapture 用 scopedKey
  隔离，plan/预热缓存按游戏分键，合并式保存含 games 与
  pendingCapture 子键合并防并发覆盖。
- 面板：顶部六游戏 tabs（1.9.0-r1 起上下两栏、每行三个、
  grid 三列两行全部可见不横滑，当前游戏 pill 带模式
  badge），其下官服双格、当前生效、记住扫码、打开游戏
  （label/scheme 按当前游戏）、渠道瓷砖（按矩阵过滤）、
  账号区、自检诊断、ProxyPin 提示卡、检查更新；配色
  黑绿不变。面板 API 带 game 参数，跨游戏渠道/模式拒绝。
- 新增渠道：OPPO（heytap 扫码信封 V1 + 网页注入桥 +
  bridge 本地应答 + 小号切换，tested:false）；快手
  （OAuth authorize/grant/redirect 捕获改写到面板回调
  `/kuaishou/callback/<gid>` 换 token，refresh 续期，
  tested:false）。
- 规则：四平台 15 条、MITM 11 域名（新增 muc/safe/id/
  titan.heytap.com、open.kuaishou.com）；三平台脚本
  `?v=1.9.0-r1`（1.9.0 发布时为 `?v=1.9.0`）；ProxyPin 纯内嵌脚本、去 remoteUrl，单条
  宽正则（无逗号）扩展 heytap/快手/面板回调，更新须删
  旧规则重导入。
- 保留差异（与原版）：应用宝微信/QQ 合并单渠道双瓷砖
  entry；面板 github.io 入口；ProxyPin 本地应答暂存与
  目标判定第二道防线；预热缓存退回；plan FIFO；4399/
  vivo 回调游戏以面板 activeGame 为准。
- 华为已通路径：ProxyPin 华为 uni_sauth/prepare 秒登
  核心逻辑未改，仅参数来源改 GAMES 配置（ma75 值与原
  常量一致）、ctx 带 gameId、diag/plan/预热按游戏隔离；
  签名保留原始时间戳、单条宽正则、session-first 存储
  等 r8/r9 机制不回退。
- 待真机验证：六游戏各渠道登录、OPPO 扫码/网页/小号、
  快手授权链、g37 模拟器桥、ma78 华为 openid、
  h55/u5/ma78 PLATFORM 回填、ProxyPin 纯内嵌重导入、
  光遇华为秒登回归；另 r9 华为/荣耀扫码重验仍待完成。

### 25.3 游戏栏两栏小修（1.9.0-r1）

塑原话：「把这个面板的游戏栏不要左右滑动的，要分成上下
两栏的那种，就是往后面排，那种游戏栏」。小修不升版：
版本号仍 1.9.0，构建标识 1.9.0-r1，三平台脚本查询串
`?v=1.9.0-r1`，ProxyPin 纯内嵌重新生成（无 remoteUrl、
内嵌与主脚本一致，删旧规则重导入）。
`.gamerow` 由 flex + `overflow-x:auto` 横滑改为
`grid-template-columns:repeat(3,minmax(0,1fr))` 三列两行，
六游戏按原顺序全部可见；pill 居中、游戏名 `.gname`
省略号防窄屏溢出，选中态（黑绿 accent + 模式 badge）
不变。账号启用交互同轮改：账号区每账号一行（`.acctitem`），
× 左边「启用」按钮（`data-enable`）；点渠道瓷砖只设
viewChannel/viewPicked 查看、点账号行只设 viewAccountId
查看详情，均不调 `/api/account/select`；点启用才调
select 原子启用（activeMode + selected），启用行与按钮
绿色高亮（`.on`），未启用不变色；顶部 curmode 恒显示
当前生效渠道与启用账号名，不跟随查看渠道；小号切换行
只对已启用账号显示（后端作用于 selected 账号），检测续期
作用于当前查看账号。只改面板游戏栏与账号启用交互，
不动登录核心、华为已通 uni_sauth/prepare 路径与渠道
矩阵。待真机验证：四平台面板两栏显示、切游戏、窄屏
文字不溢出、点瓷砖/账号行不生效与点启用生效。

### 25.4 打开游戏自动秒登修复（1.9.0-r2）

塑原话：「原版的秒登打开游戏就自动登录了，我们的这个为什么
还要选择二维码之后才提示注入（xxx）渠道」「我说的是打开
游戏后的」。诊断（对照原版 v2.1.6 提交 893d785 逐项核）：
login_methods/config/create_login/query/exchange/uni_sauth
判定（activeMode/selected 读取、login_channel、gameid、
签名、prepare 时机、plan 队列）与原版等价，已启用时首个
uni_sauth 本就会直接改写注入；差异只在桥接身份——原版
BRIDGE_UID/BRIDGE_TOKEN 为固定常量，自研版 r1 及以前随机
生成并存本地状态。游戏把桥接身份存本地、重开先走 MPay
users/* 自动鉴权、成功后才发 uni_sauth；删规则重导入
（ProxyPin 纯内嵌更新必须）、换平台或从原版切过来时，
游戏本地旧身份与脚本当前身份对不上，users/* 不被识别
透传到真实服务器失败，游戏停登录页、首个 uni_sauth
根本不发出，只能点二维码走 create_login 重新下发身份
后才提示注入渠道。另 users/* 此前按面板 activeGame
取桥昵称/模式，面板停其他游戏会串游戏（原版按请求
jf_game_id 解析）。

修复（小改不升版，构建标识 1.9.0-r2，查询串
`?v=1.9.0-r2`，ProxyPin 纯内嵌重新生成无 remoteUrl）：
桥接身份改固定值对齐原版；旧随机身份迁移到
bridgeIdentityLegacy 继续识别、旧 token 前缀
sky-bridge- 亦识别，已存旧身份的游戏重开也能自动
鉴权；users/* 按 jf_game_id/game_id 解析游戏；
uni_sauth 改写诊断加 uniSauthVia（auto_first 打开游戏
自动注入 / qr_bridge 扫码桥注入）供真机自检确认。
「启用」语义不变：点瓷砖/账号行只查看，点启用写
activeMode+selected，秒登路径按游戏读 activeMode。
华为已通路径回归保护：签名保留原始时间戳、
session-first 存储、单条宽正则、prepare 机制不回退。
待真机验证：启用账号后杀游戏重开直接秒登、自检
diag 显示 users_request 桥命中与 uni_sauth
「打开游戏自动注入」；未真机实测前不声称已修复。

### 25.5 去掉面板未实测标记（1.9.0-r3）

塑原话：「把未实测去掉」（经洛雪派发，任务 8）。小改不升版，
构建标识 1.9.0-r3，查询串 `?v=1.9.0-r3`，ProxyPin 纯内嵌
重新生成无 remoteUrl。清除面板可见三处：①渠道瓷砖无账号
副标由「未登录 · 未实测」改为只显示「未登录」；②账号区
标题由「XX渠道服（未实测）」改为只显示「XX渠道服」；
③发起登录时「该渠道未实测（无测试账号），流程可能走不通」
提示整行删除，保留「正在发起登录…」。游戏栏本无未实测
标记。`tested` 字段与渠道矩阵、登录核心、排版、配色一律
不动；src-fragments 旧面板分片同步清除防回潮。去掉标记
不等于已实测：除华为外各渠道真机验证状态不变，文档与
更新日志保留事实叙述，不声称已实测/可用。待真机确认
面板无未实测文案（ProxyPin 删旧规则重导入确认构建标识
1.9.0-r3，三平台刷新订阅）。


## 26. 同步原版 v2.2.0（1.10.0）

上游水位更新：原版 Naptila/netease-android v2.2.0，提交
`6bc16d6`（此前水位 v2.1.6 / `893d785`）。逐函数对照 diff
（先审无可疑外发：新增外发仅 OPPO 滑块组件
captcha-sec.heytapmobi.com、二次校验页 id.heytap.com 与
网易 iam/oauth2/refresh，均属登录流程），机制对齐、用
自研代码实现，不整段复制，GPL-3.0 与致谢保留。大改升
1.10.0：构建标识 1.10.0，查询串 `?v=1.10.0`，四平台
规则同步（15→16 条），ProxyPin 纯内嵌重新生成无
remoteUrl、单条宽正则无逗号，version.json/README 同步。

### 26.1 第三方安卓扫码持久化与自动续期

与既有 rememberQr 的差异：此前记住开关只回填
is_remember 标记、第三方 SAUTH 只留 30 秒 lastQrSauth，
iOS 模式不捕获；1.10.0 起记住开启时 exchange 捕获的
第三方 SAUTH 按游戏持久化到 savedQrUsers（uid 为键、
单游戏最多 10 个超限删最旧）与 savedQrSauth（最近一条），
记录含 channel/uid/sauth/qrUser/qrExtInfo/createdAt，
qrUser 展示名为「渠道名扫码(uid 尾 4 位)」、login_type
17；exchange 请求游戏 id 亦从 body jf_game_id/game_id
解析，effGid 可由 SAUTH gameid/ext src 游戏 id 兜底；
响应 user 同步 login_type 与展示名。重开自动登录新增
请求规则 `GET /mpay/games/<gid>/devices/<dev>/users/<uid>
[/info|user_center|logout]`（四平台各加一条、ProxyPin
宽正则与 ppIsTargetRequest 同步，MITM 不新增）：记住开启、
命中保存记录、activeMode=official 且桥未就绪时本地应答
qrUser（logout 回 code 0，user_center 回 user+空入口）。
uni_sauth：保存记录按请求 sdkuid 命中且渠道一致
（login_channel 空/netease/同渠道）参与，刚扫码 30 秒
捕获优先；access_token 临近过期（exp-12h 内或无 exp）
且 refresh_token 未过期（exp-60s 前）时先 POST
`/<gid>/sdk/iam/oauth2/refresh`（HMAC 签名、X-Common-SDK
ios=2.9.3）换新 token，失败沿用原 token；plan 带
savedQrUid/qrRefreshUid，响应 401 清失效记录，成功回存
login_json.oauth2.refresh_token 滚动续期。面板：切到
第三方渠道模式（activeMode 为渠道）隐藏记住开关行，
官服 iOS/安卓模式显示。

### 26.2 OPPO 扫码风控滑块与二次校验

check 返回 code 101001（web 与 Android SDK 两个 scene
任一）回 need_captcha（captchaAppId/captchaDomain），
面板加载滑块组件、成功后带 captchaCode+captchaAppId
重走 check；validate 成功码但无 ticket 且带
verificationUrl 时回 need_verify，面板全屏 iframe 打开
id.heytap.com/identify-engine-web（sceneId/bizAppKey/
region=CN/processToken），MessageChannel 收
validate_success ticket 后走
/completion/v1/redirect-judge（reRegister=false）换
ticket 再 login，completionUrl 且无 loginInterceptGuide
提示补全信息改网页登录；accountStatus 非 NORMAL、
registered=false 分别明确报错。会话 confirmed/
processToken/sceneId/usedSdkHeaders 存 pendingLogin，
面板 poll 参数 captcha/verifyTicket/processToken 透传，
验证期间不重新扫码；扫码会话 deviceId 改持久化设备
guidUuid。completeLogin：ssoid 必备，accountToken/
idToken 可缺（二次校验后只有 secondaryTokenMap 时跳过
authorize，ensureGameLogin 先缓存 token 换票、失败
refresh 合并 secondaryTokenMap/deviceId 重试，仍失败
报错不保存）；prepare 沿用同一 ensure 语义（缓存→
refresh→重试）。二次校验页 identify-engine-web 不注入
网页登录桥（_oppoWebActive 排除）。

### 26.3 明日之后九游与 vivo 同步

g66 新增 uc_platform：uc_game_id 833255、login_channel
uc_platform、app_channel allysdk.uc_platform、
version_code 766、version_name 5.0.766、sdk_version
9.7.8.0；vivo sdk_version 4.7.2.0→4.9.1.0；g66 新增
injectPlatformProp（uni_sauth 回填 PLATFORM=ad、iOS
模式 ios_reset）。九游 prepare 的 loginChannel/
appChannel 改按游戏配置输出（其余游戏缺省 uc_platform），
渠道矩阵 g66 增加九游瓷砖（面板 TILES 已有九游、按
渠道矩阵过滤显示）。明日之后 iOS 客户端旧安卓单渠服
硬过滤为客户端行为，文档已注明。

### 26.4 ProxyPin 华为/荣耀超时状态同步与九游风控提示

华为/荣耀二维码申请网络失败自动重试一次；长轮询
async 网络超时回 waiting(code=timeout) 保持会话，
面板下一轮继续查，不判过期不卡死；面板长轮询中止
超时 22s→18s（长轮询本身约 8-10s），发起登录加 18s
AbortController 中止且切渠道/关弹窗取消在途 start；
面板 api() 对 HTTP 404/5xx/异常状态抛错走重试路径，
不再把错误页当 JSON 状态同步。九游发短信与短信登录
state.code 112/113/213 回「触发九游安全风控(code=X)，
暂不支持自动过验，请稍后重试」，且风控码不触发 si
重初始化重发。

### 26.5 保留口径与真机待验证

不回退：黑绿配色、游戏栏上下两栏每行三个、点渠道
瓷砖/账号行只查看、点启用才生效绿色高亮带生效中徽标、
顶部生效名跟随、面板无未实测标记、ProxyPin 纯内嵌
去 remoteUrl、华为已通 uni_sauth/prepare 路径与固定
桥接身份、签名原始时间戳、session-first 存储、单条
宽正则。真机待验证：记住扫码保存/重开免扫/续期与
开关显隐、OPPO 滑块与二次校验全链、明日之后九游
短信登录与 vivo 登录、ProxyPin 华为/荣耀扫码超时
恢复与光遇华为秒登回归；未实测不声称可用。

### 26.6 1.10.0-r1 真机回归修复（小改不升版）

真机现象：打开游戏弹出页面要手动选择二维码，选了也无法
登录；面板启用按钮点了仍绿色「启用」看不出已点。逐项对照
原版 v2.2.0（login_methods/create_login/qrcode/query/
exchange/users/uni_sauth 首请求/桥接身份迁移）与
1.9.0-r3→1.10.0 diff：登录核心链未改，破坏点在 1.10.0
新增 games/devices/users 本地账号校验拦截照搬原版门控——
仅官服安卓+记住+命中保存记录才本地应答，渠道模式下游戏
记住的桥 uid/保存扫码 uid 校验被透传真实服务器，真实
服务器不认桥身份，校验失败游戏弹登录页手动选二维码，
本地账号已失效选了也登不进；且透传无诊断留痕。

修复（构建标识 1.10.0-r1，查询串 `?v=1.10.0-r1`，四平台
规则同步，ProxyPin 纯内嵌重新生成）：

- devices/users：桥就绪时桥 uid/旧随机 uid/保存 uid 本地
  应答桥用户，随后 uni_sauth 按已启用渠道注入；官服安卓+
  记住时应答保存 qrUser（桥 uid 校验用最近保存记录）；
  其余真实账号透传。每次命中写诊断 gameUserUidKind/
  gameUserAction/gameUserMode/reason，面板自检显示
  「本地账号校验」行。
- api/users：桥身份识别扩到请求头；桥未就绪不再无条件
  应答桥用户（官服安卓+记住+保存记录应答保存账号），
  透传回登录方法页，避免拿桥身份发 uni_sauth 必被拒。
- uni_sauth：官服安卓+记住时 sdkuid 为桥 uid 也命中最近
  保存记录注入；渠道模式首请求注入与固定桥接身份不变。
- login_methods/create_login/exchange 诊断补 reason
  （桥未就绪原因），query 既有 reason 保留。
- game-user 规则不要求 body（GET 校验，对齐原版 Loon）；
  ProxyPin 响应阶段对 devices/users、api/users（exchange
  除外）不重跑核心/重载状态，防并发覆盖 pending 武装。
- 面板启用按钮：未启用绿色可点，已启用变暗显示「已启用」
  并禁用，点已启用不重复触发；账号行绿色高亮、生效中
  徽标与顶部生效名同步不变。

后台测试过不算修好，以真机为准：待确认构建标识
1.10.0-r1 后杀后台重开不点二维码直接秒登；若仍失败看
自检诊断的本地账号校验、MPay 阶段、uuid 武装/query
确认、exchange 与 uni_sauth 行。未实测不声称已修复。


### 26.7 1.10.0-r2 Loon 真机续查（小改不升版）

真机证据（Loon）：版本 1.10.0-r1、光遇 huawei、桥就绪、
生效账号是、pending 否；MPay 最近命中停在 12/28 19:57
users_request 旧记录，华为凭证当天有效且已续期；打开游戏
弹登录页、选二维码仍登不了。判定：游戏请求未进脚本
（login_methods/create_login/query/exchange/users/uni_sauth
任一命中都会刷新诊断，旧时间即无命中），pending 未武装
是结果不是原因——自动秒登链不武装 pending，pending 只在
选二维码 create_login 响应后武装、query 确认、exchange
消费。面板显示新构建标识只证明脚本文件拉新（同 URL 内容
更新后旧插件规则也会拉到新脚本），不证明插件规则已更新。

静态核对：Loon 16 条规则逐条与原版 v2.2.0 插件对照，
游戏侧 pattern（uni_sauth/login_methods/config/create_login/
query/exchange/users/devices-users）与 MITM 11 域名与原版
一致（我方多 beisuye.github.io 面板域与 argument 平台标识，
devices 尾部锚定略严于原版）；GET 无 body 规则不要求 body。
因此主因在 Loon 侧配置/操作层：插件规则未实际更新、
MITM 域名未覆盖、流量被 bypass/直连绕过、或其他插件
抢先命中（Loon 脚本首个命中）。确切操作与请求日志排查
口径见 README Loon 配置第 4/5 条：删旧插件从固定链接
重导入、确认 16 条与 MITM 域名、三开关与证书、重连 Loon、
杀游戏后台重开；日志查 service.mkey.163.com 与
mgbsdk.matrix.netease.com 有无记录/策略/脚本命中。

r2 代码加固（构建标识 1.10.0-r2，查询串 `?v=1.10.0-r2`，
四平台同步，ProxyPin 纯内嵌重新生成）：devices/users
规则与脚本分发放宽任意子路径/尾斜杠（仅桥/旧随机/保存
uid 本地应答，真实 uid 透传留痕不变）；面板诊断新增
MPay 命中超过 10 分钟未进脚本提示与 pending 说明。
真机待按重导入步骤复验，未实测不声称已修复。

### 27. 1.11.0 打开游戏跟随 + 自检修复向导 + 脱敏诊断导出

打开游戏：面板启动行与登录成功页的打开按钮跟随当前切换
游戏，按钮文案带游戏名，href 为该游戏 appScheme + "://"。
六游戏 scheme 照原版 v2.2.0（6bc16d6）GAMES.app_scheme
逐个核对，含第一个光·遇 ma75 与第六个实况足球 ma78，
六个均有 scheme；若某游戏无可靠 scheme，按钮禁用并注明
无可靠打开方式、请手动打开，不做假按钮。

自检修复向导：基于 statusPayload 扩展字段（platformLabel、
expectedRules、mitmHosts、activeCredential）与既有诊断
（bridge、lastRewrite、lastMpayDiag、渠道 diag）逐项判定：
构建版本、规则条数/平台、MITM 覆盖、桥就绪、生效账号、
凭证有效期/续期（valid/expired/network_error/未检测）、
最近改写（无命中或超过 10 分钟判游戏请求未进脚本）。
规则条数与 MITM 覆盖面板无法直接读取代理 App 配置，
如实标无法自动确认并给手动确认动作；异常标红并按
Stash/Loon/小火箭/ProxyPin 分别给删旧重导入链接、刷新
订阅、重新启用账号、重新扫码、检测续期等修复动作，
正常项绿色对勾。不动登录核心。

脱敏诊断导出：预览与一键复制共用 diagExportText，
先拼诊断详情与向导项，再经 redactDiagText 抹除：
手机号保留前三后四，uid/user_id/sdkuid/openid/account_id/
device_id/uuid/token/access_token/refresh_token/session/
cookie/atk/rtk/service_token/union_token/open_token/
access_key/password/secret/authorization 等键值只留尾号，
Bearer、URL 查询敏感参数、UUID、32 位以上长串、9 位以上
纯数字均星号化。复制前预览区展示脱敏后全文。
构建标识 1.11.0，查询串 `?v=1.11.0`，四平台规则同步，
ProxyPin 纯内嵌重新生成无 remoteUrl。真机待验证，未实测
不声称可用。

### 27.1 1.11.0-r1 诊断详情自动脱敏修正

小修不升版。每游戏打开按钮保留不变。
诊断详情生成时即经 redactDiagText 脱敏后展示；去掉
预览脱敏诊断按钮与预览区，一键复制复制的即自动
脱敏详情，
面板任何诊断展示与复制内容均不含敏感原文，脱敏覆盖
范围与 27 节一致。构建标识 1.11.0-r1，查询串
`?v=1.11.0-r1`，四平台规则同步，ProxyPin 纯内嵌重新
生成无 remoteUrl。真机待验证，未实测不声称可用。

### 27.2 1.11.0-r2 撤除自检修复向导

小修不升版，任务 11 纠正：塑的修正是自检修复向导
不要了、撤掉，r1 写保留为误读。撤除面板向导 UI、
向导项生成/标红/修复动作逻辑（platformFix/buildWizard/
renderWizard）与 statusPayload 向导专用字段
（platformLabel、expectedRules、mitmHosts、
activeCredential），不留死代码；原有自检诊断详情
保留。每游戏打开按钮保留，诊断详情自动脱敏、无
预览，一键复制诊断详情且复制内容不含向导项，
脱敏覆盖范围与 27 节一致。构建标识 1.11.0-r2，
查询串 `?v=1.11.0-r2`，四平台规则同步，ProxyPin
纯内嵌重新生成无 remoteUrl。真机待验证，未实测
不声称可用。

### 27.3 1.11.0-r3 登录浮层弹窗

小修不升版。点击登录后二维码图片与网页登录面板
改为浮层弹窗盖在面板上（遮罩+居中卡片、黑绿
配色、带关闭按钮，窄屏 max-width 380px 不溢出），
不再在渠道卡下方展开，原下方展开区撤掉；短信、
滑块、授权、选账号、OPPO 校验与登录成功态同在
浮层内，登录核心链不改。关闭浮层或点遮罩走
clearLoginState：停轮询、调 /api/login/cancel 清
本次登录暂存会话（pendingLogin，不删已保存账号
与凭证）、清空二维码与登录区，重新点登录重新
发起不残留旧状态。构建标识 1.11.0-r3，查询串
`?v=1.11.0-r3`，四平台规则同步，ProxyPin 纯内嵌
重新生成无 remoteUrl。真机待验证，未实测不声称
可用。

### 27.4 1.11.0-r4 浮层二维码与网页登录按钮顺序

小修不升版。登录浮层内 DOM 顺序为 qrbox 在上、
loginarea 在其正下方、loginmsg 最后；二维码等待态
只要服务端返回 url 即在二维码正下方显示「网页登录」
按钮（qrImage 等待态同样），不再按所选登录方式隐藏
该按钮。qrbox 隐藏时 display:none 不占位，短信表单、
登录方式选择、选账号、授权与成功态不受影响。
关闭按钮保留，关闭/点遮罩停轮询清会话、重开重新
发起等 27.3 口径不变，其余全部不变。构建标识
1.11.0-r4，查询串 `?v=1.11.0-r4`，四平台规则同步，
ProxyPin 纯内嵌重新生成无 remoteUrl。真机待验证，
未实测不声称可用。

## 28. 同步原版 v2.2.1（1.12.0，合并 1.11.0-r4）

上游水位更新：原版 Naptila/netease-android v2.2.1，提交
`643eafc`（此前水位 v2.2.0 / `6bc16d6`）。逐段对照 diff
（主脚本约 +321/-43），机制对齐、用自研代码实现，不整段
复制，保留 GPL-3.0 与致谢。diff 安全审查无可疑外发：
新增外发仅九游验证回调假域名
`http://mikasa.ackerman/login/onRecheckSuccess`（被规则
拦截本地应答，不真实外发）与 uni_sauth 续期重放直连原
uni_sauth 地址。1.11.0-r4（浮层二维码在上、网页登录
按钮正下方）此前未单独推送，本版一并合并。大改升版：
构建标识 1.12.0，查询串 `?v=1.12.0`，四平台规则
16→17 条，ProxyPin 纯内嵌重新生成无 remoteUrl，升级
需删旧插件/模块/覆写重新导入确认 17 条（只刷新订阅
不够），MITM 仍 11 域名无新增。

### 28.1 九游短信二次安全验证

发短信/登录响应 code 112/113/213 且 data 带
authUrl/auth_url 时不再直接报错：把验证地址的
redirect_uri 替换/追加为回调假域名，生成 rid 存
state.pendingUcRecheck{rid,authCode,createdAt}，适配器
回 status=need_recheck（rid/recheckAction/authUrl，
session 带 phone/smsCode 供续走）。无验证地址仍回
风控错误。send/login 请求在带 authCode 时请求体加
authCode 字段；发短信 SI 过期重试在带 authCode 时不
触发。面板在登录浮层之上弹全屏验证浮层（z-index
2147483647、顶栏「九游安全验证」+「新窗口打开」+
「取消」、提示条、iframe 加载 authUrl）；完成双通道：
回调页 postMessage{type:uc_recheck_ok,rid,authCode}
（校验 rid）或每 600ms 轮询 `/api/uc/recheck_poll`
（pending 有 authCode、rid 匹配、15 分钟内一次性返回
并清空）；完成后按 action 自动带 authCode 重走发短信
或登录。取消关浮层并提示已取消；关登录浮层
clearLoginState 连带关验证浮层、停轮询、清监听，
/api/login/cancel 连带清 pendingUcRecheck，不残留。
回调拦截：四平台各加一条 request 规则
`^http://mikasa\.ackerman/login/onRecheckSuccess`
（Loon/Stash/小火箭独立规则，ProxyPin 并入单条宽
正则并在 ppIsTargetRequest 放行），脚本入口在面板
匹配前拦截，从 query 取 auth_code/authCode/token/st/
code 存入 pending 并回回调 HTML（postMessage 父页面/
打开者、500ms 后尝试关窗、带返回面板链接）。假域名
不进 MITM（http 明文拦截）。

### 28.2 扫码缓存提前失效修复

refreshSavedQrToken 回调改对象 {ok,token,rejected}，
请求头加 X-Netease-Bypass: 1；rejected 判定 http
401/403 或 api code 400/401/403。请求阶段预刷新记录
didPreRefresh（续期成功）/preRefreshRejected，plan 新增
savedQrReplay{url,signPrefix,hasGas,escapeSlash,
didPreRefresh,preRefreshRejected,commonSdk,userAgent,
rewritten}（applyRewrite 时补齐改写体与签名信息，
plan 仍为本地 FIFO 队列语义）。响应阶段重构为
process(status,bodyText) 可重入：保存记录 code 401 时，
refresh_token 仍有效（JWT exp 余量 60 秒）且未预刷新/
未被拒则先续期、更新保存记录 access_token，再重放原
改写请求（新 token 替换 access_token、保留
escapeSlash、gas 时新 ts/nonce 重签、带旁路头与原
commonSdk/userAgent）；重放 http 200 且 code 200 则以
重放响应替换最终响应走正常回填、同步 plan.payload
access_token、诊断记 saved_qr_401_recovered，不删
记录；重放仍 401 或续期被拒才删记录；网络等不确定
情况不删；无有效 refresh/无 replay/已预刷新/预刷新
被拒删记录（旧行为）。登录成功回存改走
syncSavedQrOauth2：refresh_token 变化才更新，
access_token 仅新 JWT exp 更晚才覆盖 sauth 并同步
savedQrSauth 指针。华为已通路径回归保护：签名原始
时间戳、session-first、固定桥接身份、devices/users
本地应答不回退。

真机待验证：重导入 17 条规则、九游短信二次验证全
流程、扫码缓存免扫与 401 恢复、浮层顺序与关闭清理、
华为秒登回归；SkyLine 插件与登入器不要同时启用。
未实测不声称可用。

## 29. Stash tun loopback（1.12.0-r1）

小修不升主版。Stash 覆写顶层新增：

```yaml
tun:
  loopback-address:
    - 10.7.0.1
```

只加 Stash 覆写，Loon 插件不加，小火箭模块与
ProxyPin 配置规则不变；主脚本逻辑、17 条规则
pattern、MITM 11 域名不变。构建标识 1.12.0-r1，
查询串 `?v=1.12.0-r1` 防缓存，ProxyPin 纯内嵌
重新生成无 remoteUrl。Stash 用户刷新覆写订阅
更新、重连 Stash 使 tun 生效；Loon/小火箭刷新
订阅拉新脚本，ProxyPin 删旧规则重导入确认构建
标识 1.12.0-r1。真机待验证 loopback 生效与华为
秒登回归，未实测不声称可用。
