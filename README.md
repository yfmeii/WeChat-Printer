# WeChat Printer

管理多台微信支付小票机的打印服务：网页控制台负责添加设备、编辑票面、查看日志；HTTP API 供其他系统调用打印。服务默认只监听 `127.0.0.1`。

![打印页：编辑票面，右侧实时预览](docs/screenshots/print.png)

| 深色外观 | 日志 |
| --- | --- |
| ![深色外观的打印页](docs/screenshots/print-dark.png) | ![日志页：按来源、类型和日志编号查询](docs/screenshots/logs.png) |

![API Key 页：管理打印密钥和管理密钥](docs/screenshots/keys.png)

## 功能

- 多设备：每台小票机有独立的设备 ID，设备凭据保存在服务端。
- 设备验证：添加设备、重设密钥或更新凭据时，需要输入小票机打印的 6 位验证码。
- API Key：每个密钥只对应一个设备。管理密钥通过验证码创建；打印密钥由管理密钥创建，只能打印和查看自己的日志。
- 日志溯源：按日志编号查看打印和管理记录，包括来源密钥、渠道（控制台或 API）、IP 和调用方备注。
- 票面编辑：提供购物清单、冰箱标签、退货标签、收件码标签等生活模板，以及收银小票和取餐单两个店铺模板。可编辑文字、空行、图片、二维码和表格，实时预览。
- 图片打印（实验性）：使用当前浏览器的系统字体生成整张黑白票面，可下载 PNG 或确认上传到图床后打印。支持逐块调整字号、行高、粗体、段后间距、图片和二维码宽度、空行高度。
- 外观：采用 [Tweakcn Twitter 主题](https://tweakcn.com/r/themes/twitter.json)。通过顶部菜单选择跟随系统、浅色或深色，偏好保存在当前浏览器。票面预览保持白纸黑字。
- 图片处理：1:1 裁剪、伽马/对比度调整、透明背景处理、280×280 Floyd–Steinberg 黑白化。
- 图床：上传的图片在本服务保存，链接自上传起 1 小时内有效。图片失效后，打印日志在原位置显示占位图形。

## 系统要求

- Node.js 22.13+
- 现代浏览器
- 已绑定微信收款设备的微信小票机

控制台和 Node.js 服务均使用 TypeScript。控制台使用 React、shadcn/ui 和 Tailwind CSS，通过 Vite 构建；服务端通过 `tsx` 加载，提供同源页面和 HTTP API。

## 快速开始

```bash
git clone https://github.com/lemonno2333/WeChat-Printer.git
cd WeChat-Printer
npm ci
npm run build
npm start
```

访问 <http://127.0.0.1:4173>。构建后也可运行 `npm run start:local` 同时打开浏览器，或双击 macOS 的 `start-local.command`、Windows 的 `start-local.bat`。按 `Ctrl+C` 停止服务。

### Docker

```bash
docker compose up -d --build
```

数据保存在 `compose.yaml` 同目录的 `data/`，挂载到容器内的 `/data`。端口默认只映射到本机 `127.0.0.1:4173`；在同目录 `.env` 中设置 `WECHAT_PRINTER_PORT_BINDING`（如 `192.168.1.10:4173`）可对局域网开放。`WECHAT_PRINTER_PUBLIC_URL` 和 `TRUST_PROXY` 也可在 `.env` 中设置。

## 添加设备

1. 在“绑定 / 重设密钥”中填写设备名称、SN、SID 和账号类型。商家通设备还需填写账号 ID 和子账号 ID。也可以选择“从 JSON 填充”。
2. 点击“打印验证码”，小票机会打印一张 6 位验证码。
3. 输入验证码，得到管理密钥。密钥只显示这一次，请立即保存。
4. 进入控制台后即可打印。通过“设备接入”添加其他设备，通过顶部设备选择器切换。

## 重设 API Key

在“绑定 / 重设密钥”中填写相同 SN 和有效设备凭据，确认影响后打印验证码。**验证成功才签发新管理密钥并撤销该设备所有旧管理密钥和打印密钥**。设备 ID、历史日志及其他设备不变。重设后，在“API Key”页为各调用方创建新打印密钥并替换其配置。

通过 API 请求重设验证码时，在 `POST /v1/devices` 请求体中加入 `"confirm_reset": true`。仅需更新 SID 时，用管理密钥进入“设备”页验证新 SID；这不会轮换密钥。

## 调用 API

在控制台“API Key”页为每个调用方创建打印密钥，日志会按密钥名称区分来源。

```bash
curl -X POST http://127.0.0.1:4173/v1/print \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text": "订单 #1001\n合计 ¥36.00", "reference": "order-1001"}'
```

完整说明见控制台“API 文档”页，包括打印模板、日志查询、密钥管理和错误码。点击“复制整页文档”可复制全部章节及示例，不包含当前设备信息和票面草稿。

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| `POST` | `/v1/devices` | 无 | 提交设备信息，打印绑定或重设验证码 |
| `POST` | `/v1/verifications/{id}/confirm` | 无 | 提交验证码 |
| `GET` | `/v1/me` | 任意密钥 | 当前密钥与设备 |
| `POST` | `/v1/print` | 任意密钥 | 打印 |
| `GET` | `/v1/logs` | 任意密钥 | 查询日志（打印密钥仅自己的记录） |
| `GET` | `/v1/logs/{id}` | 任意密钥 | 查询单条日志及完整打印模板 |
| `GET` / `POST` | `/v1/keys` | 管理密钥 | 列出 / 创建打印密钥 |
| `DELETE` | `/v1/keys/{id}` | 管理密钥 | 撤销密钥 |
| `PATCH` | `/v1/device` | 管理密钥 | 修改设备名称 |
| `POST` | `/v1/device/verifications` | 管理密钥 | 用新凭据打印验证码 |
| `POST` | `/v1/images` | 任意密钥 | 上传图片到图床，返回图片链接 |
| `GET` | `/images/{文件名}` | 无 | 内置图床的图片链接，上传后 1 小时内有效 |

用 `GET /v1/logs?log_id=<日志编号>` 精确查询一条日志。`log_id` 可与 `type`、`before`、`limit` 以及管理密钥可用的 `key_id` 一起使用。记录不在当前密钥的可见范围内，或不符合查询条件时，返回空列表。也可在控制台“日志”页输入编号，或通过 `/#/logs?log_id=<日志编号>` 打开查询。

打印成功响应的 `id` 与打印失败响应的 `error.log_id` 都是日志编号。审计日志写入失败时，服务仍返回实际打印结果，不返回日志编号，并将写入错误记录到标准错误输出。

打印日志保存完整的打印模板。`GET /v1/logs/{id}` 在日志字段之外返回 `root`；只保存了文字摘要的记录返回 `null`。控制台“日志”页的“预览”按钮使用它显示票面。

### 图床

将服务端的 `WECHAT_PRINTER_PUBLIC_URL` 设置为微信小票机服务能访问的公网地址，例如 `https://print.example.com`。通过 HTTPS 反向代理将公网 `/images/` 路径转发到 Node.js 服务，并遵循服务返回的缓存响应头。如配置了 `/printer` 等路径前缀，将公网 `/printer/images/` 转发到后端 `/images/`。

`POST /v1/images` 接收 `data_url`，支持 Base64 编码的 PNG 和 JPEG，解码后单张最多 8 MiB。响应包含 `url` 和 ISO 8601 格式的 `expires_at`。将 `url` 填入打印模板的 `icon.value`。持有链接即可下载图片，链接在上传 1 小时后返回 404，文件会自动清理。日志保留原链接，预览在图片位置显示占位图形。

未设置公网地址时，上传接口返回 `503 image_host_unavailable`。原生打印可使用已有的公网图片链接。

## 数据与安全

服务端使用 SQLite，默认文件为 `data/wechat-printer.sqlite`。数据库保存设备凭据、API Key 的 SHA-256 摘要，以及打印和管理日志。打印日志包含完整的打印模板，票面上的文字和图片链接会随日志长期保存。日志按页查询，不会因条数或重启自动删除。内置图床的图片文件保存在 `data/images/`，失效后自动删除。

- 服务不保存 API Key 明文，丢失后需重新验证或由管理密钥新建。
- 验证码 10 分钟内有效，最多尝试 5 次；同一 SN 每 60 秒只能请求一次。
- 控制台把已登录设备的 API Key 保存在当前浏览器，可通过右上角按钮移除。
- 对局域网或公网开放时，请设置 `HOST` 并放在 HTTPS 反向代理之后；使用反向代理时设置 `TRUST_PROXY=1` 以记录真实客户端 IP。

### 升级、备份与迁移

1. 停止旧服务，备份整个数据目录。容器或替换安装目录时，将 `WECHAT_PRINTER_DATA_DIR` 指向同一个持久目录。
2. 启动新服务。若数据库尚未初始化，会从同一目录的 `store.json` 和 `logs.jsonl` 一次性导入设备、密钥（含撤销状态）和日志，保留原文件。原设备 ID、API Key 和日志编号不变。导入失败时不会提交部分数据；根据错误修复或恢复源文件后重新启动。
3. 此后的升级会按数据库版本自动迁移。停服务后备份或复制数据目录；迁移到另一台机器后，让新服务指向该目录。**备份包含明文 SID**，请限制访问。SQLite 开始使用后，旧 JSON 文件不会同步更新，不要用它们恢复新增或变更的数据。

## 环境变量

| 变量 | 默认值 | 用途 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址 |
| `PORT` | `4173` | 监听端口 |
| `WECHAT_PRINTER_DATA_DIR` | 项目目录下的 `data/` | 服务端数据目录；建议使用绝对路径 |
| `WECHAT_PRINTER_PUBLIC_URL` | 未设置 | 本服务对外的 HTTP/HTTPS 地址，可包含路径前缀。用于生成图床的公网链接 |
| `TRUST_PROXY` | 未设置 | 设为 `1` 时从 `X-Forwarded-For` 读取客户端 IP |

## 票面元素

编辑器提供六种元素。原生打印按票面顺序生成 `ad_content.user_define_template.root`。项目 API 接收 1–200 个节点，每个节点只能使用 `text`、`content` 或 `icon` 之一。

- **文字**：每 4 个文本项另起一行，各项等宽。左对齐使用 `text.column[].value`，居中或右对齐使用标准字号的 `content` 节点。原生送印会过滤已知无法打印的字符。
- **放大文字**：单列 `content` 节点。`style.height` 和 `style.width` 分别控制纵向和横向倍率，取值 `0`、`1`、`2`。
- **表格**：每个非空表格行生成一个 `content` 节点，`lines.linelist` 只放一行。编辑器最多 16 列；`column_align[].column_width` 是相对权重，不是像素。各列可独立对齐，文字超过列宽时会换行。
- **空行**：`text.column[0].value` 设为 `__EOL__`。
- **二维码**：`icon.type = 1`，`value` 是待编码的文本或 URL。尺寸由设备决定，短内容更易扫描。
- **图片**：`icon.type = 3`，`value` 是可从公网访问的图片 URL。对齐可调，打印宽度由设备决定；[P4 实测记录](https://lemonno.xyz/archives/P4.html)显示，增大源图并不能扩大打印宽度。

`style.justification` 的 `0`、`1`、`2` 分别表示左对齐、居中和右对齐。

小票机排版居中、右对齐文字、放大文字和表格时，把 — … “” □ ○ 等通用标点和几何图形算作半个字宽，实际按一个字宽打印。同一行后面的内容会因此右移，超出行宽的部分换到下一行。预览按这一实测规则显示。需要对齐的内容建议使用汉字、全角标点或 ASCII 字符，例如用 `[ ]` 作勾选框、用 `-` 作分隔线。

原生打印是默认方式。图片打印在浏览器中生成宽 280 像素、最高 2048 像素的 PNG，按一个图片节点发送。超高票面需缩短内容或减小字号和间距。实际打印尺寸与长图兼容性取决于设备，建议先用短票面测试。下载 PNG 不上传票面；确认打印后，票面上传到图床，即使打印失败也会保留到图片失效。

## 开发与测试

运行 `npm run typecheck` 对前端、后端和测试执行严格类型检查；`npm run build` 在检查通过后构建控制台。运行 `npm test` 执行回归测试，测试使用模拟小票机。

开发时分别运行 `npm start` 和 `npm run dev`，访问 Vite 输出的地址。开发服务器将 `/v1` 和 `/images/` 转发到本地 Node.js 服务；修改 `PORT` 时，两条命令使用同一变量值。公网部署请将反向代理指向构建后的 Node.js 服务。

## 故障排查

- **端口占用**：`PORT=4174 npm run start:local`
- **验证码打印失败**：页面会显示小票机返回的原因；“只有商家通用户才可以操作设备”表示需要填写 `account_id` 和 `sub_account_id`。
- **SID 已失效**：管理员在“设备”页填写新 SID，重新打印验证码并验证。
- **图片上传失败**：确认已设置 `WECHAT_PRINTER_PUBLIC_URL`，图片为 PNG 或 JPEG，且不超过 8 MiB。若经过反向代理，上传请求体的大小限制需容纳 Base64 编码，建议设为 12 MiB。
- **图片没有打印出来**：内置图床的链接需能从公网访问。用浏览器打开 `POST /v1/images` 返回的链接，确认反向代理已转发 `/images/` 路径。

## 项目结构

```text
.
├── src/
│   ├── AccessPanel.tsx   绑定、重设和登录
│   ├── components/ui/   shadcn/ui 组件
│   ├── console/         设备、日志、密钥与文档
│   ├── receipt/         票面编辑与预览
│   └── theme.css        Tailwind 主题
├── vite.config.ts
├── print-response.ts     打印接口响应判断
├── server.ts             服务入口
├── server/
│   ├── app.ts            路由、鉴权与日志
│   ├── store.ts          设备、密钥与日志存储
│   ├── verification.ts   验证码
│   ├── print-payload.ts  打印请求构造与校验
│   ├── wechat-printer.ts 微信打印接口
│   └── image-host.ts     临时图床与图片预览代理
├── start-local.ts
├── start-local.command
└── start-local.bat
```

## 延伸阅读

如果想了解小票机更详细的打印能力范围，可以移步至[微信小票机 P4 的不完全折腾笔记](https://lemonno.xyz/archives/P4.html)。

## 许可证

本项目采用 [MIT License](LICENSE)。
