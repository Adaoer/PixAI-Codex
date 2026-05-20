# Codex 操控 PixAI 使用教程

这份教程说明如何使用新增的 PixAI Codex Bridge，让 Codex 在本机直接操控 PixAI 完成文生图、图生图、基于历史图片重新编辑、图片管理和批量导出。

Codex Bridge 不会替代 PixAI 原来的界面。你仍然可以正常使用 PixAI 桌面应用；Codex 只是通过本机接口调用同一套生成服务和数据库，所以 Codex 生成的图片会出现在 PixAI 原生工作区和图廊里。

## 1. 功能概览

现在 Codex 可以直接做这些事：

- 文生图：用文字 prompt 直接生成图片。
- 图生图：传入本地参考图路径，或使用 PixAI 历史图片作为参考图。
- 重新编辑图片：选择一张历史图片，基于它继续生成新版本。
- 图片管理：查询历史、收藏、删除、读取图片文件。
- 批量导出：把多张历史图片复制到指定目录。
- 提示词辅助：调用 PixAI 原有的灵感提示词和提示词丰富功能。
- 设置管理：读取或更新 `baseURL`、`apiKey`、默认图片模型、提示词模型。

## 2. 工作原理

PixAI 启动后，会在本机启动一个只监听回环地址的控制服务：

```text
http://127.0.0.1:43117
```

Codex 可以通过这个本机地址向 PixAI 发请求。PixAI 收到请求后，仍然走原来的内部流程：

```text
Codex -> PixAI Codex Bridge -> ImageService / PromptService -> SQLite 历史库 -> PixAI 原生界面刷新
```

这意味着：

- 不需要另写一套生成逻辑。
- 不会破坏 PixAI 原来的 IPC、前端页面和图廊逻辑。
- 外部生成结果会保存到原来的 `data/images/` 和历史数据库。
- PixAI 窗口打开时，会自动刷新显示 Codex 生成或编辑后的图片。

## 3. 环境准备

项目要求：

- Node.js 22 或兼容版本。
- pnpm 10。
- 可用的 OpenAI-compatible 图片生成 API Key。

如果本机没有直接可用的 `pnpm` 命令，可以用 Node 自带的 Corepack：

```powershell
corepack pnpm install
```

启动开发版 PixAI：

```powershell
corepack pnpm dev
```

如果你的系统已经安装了 pnpm，也可以直接：

```powershell
pnpm install
pnpm dev
```

> 注意：第一次安装 Electron 依赖时可能需要下载 Electron 二进制文件，耗时会比较长。如果下载卡住，优先检查网络代理、防火墙或 Electron 镜像配置。

## 4. 在 PixAI 中配置 API

启动 PixAI 后，先在右侧设置面板填写：

- `baseURL`：例如 `https://api.openai.com`，也可以是其他 OpenAI-compatible 服务地址。
- `apiKey`：图片生成服务的 API Key。
- 默认图片模型：例如 `gpt-image-2`。
- 提示词模型：用于灵感提示词和提示词丰富。

也可以通过 Codex Bridge 配置：

```powershell
node scripts\pixai-codex.mjs settings
```

更新设置示例：

```powershell
node scripts\pixai-codex.mjs settings --json "{\"baseURL\":\"https://api.openai.com\",\"apiKey\":\"你的 API Key\",\"defaultModel\":\"gpt-image-2\"}"
```

更推荐在 PixAI 界面里手动填写 API Key，因为界面能直接显示保存状态和加密存储提示。

## 5. 确认 Codex Bridge 是否可用

确保 PixAI 桌面应用正在运行，然后执行：

```powershell
node scripts\pixai-codex.mjs health
```

成功时会看到类似：

```json
{
  "ok": true,
  "app": "PixAI",
  "bridge": "codex",
  "host": "127.0.0.1",
  "port": 43117
}
```

如果你已经安装好依赖，也可以用 package script：

```powershell
pnpm codex -- health
```

如果没有全局 `pnpm`，继续用：

```powershell
corepack pnpm codex -- health
```

## 6. 文生图

最简单的文生图：

```powershell
node scripts\pixai-codex.mjs generate --prompt "一座清晨阳光下的玻璃温室，植物茂盛，柔和自然光，写实摄影风格" --ratio 1:1 --n 1
```

指定更多参数：

```powershell
node scripts\pixai-codex.mjs generate --json "{\"prompt\":\"一台磨砂黑相机的高级产品摄影，干净背景，柔和棚拍光\",\"ratio\":\"3:2\",\"size\":\"1536x1024\",\"quality\":\"high\",\"n\":1,\"outputFormat\":\"png\"}"
```

常用参数：

```text
prompt                  生成描述，必填
model                   图片模型，不填则使用 PixAI 当前默认模型
ratio                   比例，例如 1:1、3:2、2:3、16:9、9:16
size                    尺寸，例如 1024x1024、1536x1024
quality                 auto、low、medium、high
n                       生成数量，1 到 10
outputFormat            png、jpeg、webp
generationTimeoutSeconds 单张生成超时时间
maxRetries              失败重试次数
```

生成完成后，返回结果里会包含：

- `items`：生成出来的历史图片条目。
- `filePath`：图片在本机的真实路径。
- `fileUrl`：本机文件 URL。
- `bridgeFileUrl`：通过 Codex Bridge 读取图片的 URL。
- `conversation`：使用的 PixAI 会话。
- `run`：这次生成轮次。

PixAI 窗口如果开着，会自动刷新，图片会出现在当前工作区和图廊里。

## 7. 图生图：使用本地参考图

传入本地图片路径即可触发 PixAI 原来的 image-to-image 流程：

```powershell
node scripts\pixai-codex.mjs generate --json "{\"prompt\":\"保留参考图主体，改成雨夜霓虹灯氛围，电影感，湿润反光路面\",\"referenceImagePaths\":[\"C:\\\\Temp\\\\reference.png\"],\"ratio\":\"1:1\",\"quality\":\"high\",\"n\":1}"
```

支持的参考图格式：

- PNG
- JPG / JPEG
- WebP

单张参考图大小限制由 PixAI 原项目控制，当前为 20MB。

## 8. 图生图：使用历史图片作为参考

先查询最近的历史图片：

```powershell
node scripts\pixai-codex.mjs history --status succeeded --limit 5
```

复制其中某张图片的 `id`，然后作为参考图继续生成：

```powershell
node scripts\pixai-codex.mjs generate --json "{\"prompt\":\"基于这张图做一个秋天版本，色彩更温暖，加入落叶和柔和逆光\",\"referenceHistoryIds\":[\"历史图片 ID\"],\"quality\":\"high\",\"n\":1}"
```

PixAI 会把这张历史图片复制到当前会话的参考图目录，再调用图生图接口。

## 9. 重新编辑历史图片

如果你想直接对某张历史图做“重新编辑”，用 `reedit`：

```powershell
node scripts\pixai-codex.mjs reedit --id 历史图片ID --prompt "保持构图不变，改成黄昏，增加暖色灯光和浅景深"
```

这个命令会：

1. 找到指定历史图片。
2. 把它作为参考图导入当前会话。
3. 用新的 prompt 调用图生图。
4. 把新结果保存到 PixAI 原生历史里。

如果不传 `prompt`，PixAI 会复用原图的 prompt。

## 10. 使用当前会话里的参考图

默认情况下，Codex 生成不会自动使用 PixAI 当前会话中已经存在的参考图，避免外部调用误用用户界面里的临时素材。

如果你希望使用当前会话里的参考图，可以显式传：

```powershell
node scripts\pixai-codex.mjs generate --json "{\"prompt\":\"根据当前会话参考图生成一个更清爽的版本\",\"useConversationReferences\":true,\"quality\":\"high\",\"n\":1}"
```

如果你希望先清空当前会话参考图，再导入本次指定的新参考图：

```powershell
node scripts\pixai-codex.mjs generate --json "{\"prompt\":\"只使用这次传入的参考图重新设计\",\"clearReferences\":true,\"referenceImagePaths\":[\"C:\\\\Temp\\\\new-reference.png\"],\"n\":1}"
```

## 11. 查询图片历史

查询最近图片：

```powershell
node scripts\pixai-codex.mjs history --limit 10
```

只看成功图片：

```powershell
node scripts\pixai-codex.mjs history --status succeeded --limit 20
```

搜索 prompt、模型或尺寸：

```powershell
node scripts\pixai-codex.mjs history --query "温室" --sort newest --limit 20
```

只看收藏：

```powershell
node scripts\pixai-codex.mjs history --favoritesOnly true
```

## 12. 查看单张图片信息

```powershell
node scripts\pixai-codex.mjs image --id 历史图片ID
```

返回内容包含 prompt、模型、比例、尺寸、文件路径、收藏状态、生成模式等信息。

如果要直接读取图片文件，可以访问：

```text
http://127.0.0.1:43117/images/历史图片ID/file
```

也可以在返回结果中使用 `bridgeFileUrl`。

## 13. 收藏图片

收藏：

```powershell
node scripts\pixai-codex.mjs favorite --id 历史图片ID --favorite true
```

取消收藏：

```powershell
node scripts\pixai-codex.mjs favorite --id 历史图片ID --favorite false
```

PixAI 图廊会同步刷新收藏状态。

## 14. 删除图片

```powershell
node scripts\pixai-codex.mjs delete --id 历史图片ID
```

删除会移除历史记录，并删除 PixAI 管理目录中的图片文件。请谨慎使用。

## 15. 批量导出图片

```powershell
node scripts\pixai-codex.mjs export --ids 图片ID1,图片ID2,图片ID3 --directory C:\Temp\PixAI-Export
```

导出逻辑和 PixAI 图廊里的批量下载一致：

- 只导出成功生成并且文件存在的图片。
- 同名文件不会覆盖，会自动加后缀。
- 失败项或缺失文件会被跳过。

## 16. 提示词辅助

生成灵感提示词：

```powershell
node scripts\pixai-codex.mjs inspire
```

丰富已有提示词：

```powershell
node scripts\pixai-codex.mjs enrich --prompt "一座安静的庭院，清晨"
```

带参考图语境：

```powershell
node scripts\pixai-codex.mjs enrich --prompt "保留人物主体，换成赛博朋克街景" --hasReferenceImages true
```

## 17. 直接使用 HTTP API

Codex 或其他本地脚本也可以直接请求 HTTP API。

健康检查：

```powershell
Invoke-RestMethod -Method Get -Uri http://127.0.0.1:43117/health
```

文生图：

```powershell
$body = @{
  prompt = "一只透明玻璃茶壶，白色背景，高级产品摄影"
  ratio = "1:1"
  quality = "high"
  n = 1
} | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri http://127.0.0.1:43117/generate -ContentType "application/json" -Body $body
```

重新编辑：

```powershell
$body = @{
  prompt = "改成夜晚，加入柔和霓虹反光"
} | ConvertTo-Json

Invoke-RestMethod -Method Post -Uri http://127.0.0.1:43117/images/历史图片ID/reedit -ContentType "application/json" -Body $body
```

## 18. 端口和开关

默认端口：

```text
43117
```

修改端口：

```powershell
$env:PIXAI_CODEX_PORT = "43118"
corepack pnpm dev
```

关闭 Codex Bridge：

```powershell
$env:PIXAI_CODEX_BRIDGE = "0"
corepack pnpm dev
```

## 19. 安全说明

Codex Bridge 的设计边界：

- 只监听 `127.0.0.1`。
- 面向同一台机器上的 Codex 或本地脚本。
- 不适合暴露到公网或局域网。
- 浏览器跨域访问限制在本地来源。

不要把这个端口反向代理到公网，也不要让不可信脚本访问它，因为它具备删除图片、更新设置、发起生成等能力。

## 20. 常见问题

### health 连接失败

先确认 PixAI 桌面应用已经启动。Codex Bridge 是跟随 PixAI 主进程启动的，应用没开时端口不会存在。

检查端口：

```powershell
Invoke-RestMethod -Method Get -Uri http://127.0.0.1:43117/health
```

如果改过端口，命令行客户端需要加 `--url`：

```powershell
node scripts\pixai-codex.mjs health --url http://127.0.0.1:43118
```

### 提示 API Key 未配置

先在 PixAI 设置面板填写 API Key，或通过设置接口更新：

```powershell
node scripts\pixai-codex.mjs settings --json "{\"apiKey\":\"你的 API Key\"}"
```

### 图生图没有生效

确认你传入了以下任意一种参考来源：

- `referenceImagePaths`
- `referenceHistoryIds`
- `referenceImageIds`
- `useConversationReferences: true`

如果只传 prompt，没有参考图，PixAI 会走文生图。

### 找不到历史图片 ID

先查询成功历史：

```powershell
node scripts\pixai-codex.mjs history --status succeeded --limit 20
```

复制返回结果里的 `id` 字段。

### pnpm 命令不可用

使用 Corepack：

```powershell
corepack pnpm install
corepack pnpm dev
corepack pnpm codex -- health
```

### Electron 安装卡住

第一次安装可能需要下载 Electron。如果长时间没有进展，通常是网络或镜像问题。可以检查代理，或配置 Electron 下载镜像后重新执行：

```powershell
corepack pnpm install
```

## 21. 推荐工作流

日常使用可以按这个流程：

1. 启动 PixAI。
2. 在 PixAI 设置里确认 API Key 和模型可用。
3. 在 Codex 中让它调用本地命令或 HTTP API。
4. 用 `history` 查询生成结果。
5. 对满意的图用 `favorite` 收藏。
6. 对需要继续调整的图用 `reedit`。
7. 最后用 `export` 批量导出。

示例：

```powershell
node scripts\pixai-codex.mjs generate --prompt "一间日式木屋厨房，窗外下雪，温暖灯光，写实摄影" --ratio 16:9 --quality high --n 2
node scripts\pixai-codex.mjs history --status succeeded --limit 5
node scripts\pixai-codex.mjs reedit --id 生成结果ID --prompt "保持构图，改成清晨阳光，画面更明亮"
node scripts\pixai-codex.mjs favorite --id 最终图片ID --favorite true
node scripts\pixai-codex.mjs export --ids 最终图片ID --directory C:\Temp\PixAI-Final
```

