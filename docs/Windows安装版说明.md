# PixAI Windows 安装版说明

本文档面向 Windows 安装包用户，说明如何安装、启动、查看内置教程，以及如何使用 Codex 操控 PixAI。

## 1. 安装包文件

Windows release 构建完成后，安装包会输出到项目根目录的 `dist/` 文件夹，文件名类似：

```text
PixAI Setup 1.1.3-x64.exe
```

当前推荐发布 x64 版本：

```powershell
pnpm release:win
```

如果本机没有全局 pnpm，可以使用：

```powershell
corepack pnpm release:win
```

如果 Electron 下载 GitHub 资源较慢或卡住，可以先配置 Electron 镜像后再打包，例如：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
corepack pnpm release:win
```

也可以只先验证生产构建：

```powershell
corepack pnpm build
```

当前 Windows 构建配置使用无签名安装包模式，并设置了 `win.signAndEditExecutable=false`。这样普通 Windows 用户不需要代码签名证书，也不需要创建符号链接权限即可打包。发布到正式渠道前，如果需要签名和完整 Windows 资源编辑，可以移除该配置，并在管理员终端或开启开发者模式后重新打包。

## 2. 安装

双击安装包：

```text
PixAI Setup <version>-x64.exe
```

安装器支持：

- 选择安装目录。
- 创建桌面快捷方式。
- 创建开始菜单快捷方式。

## 3. 数据目录

Windows 安装版会把 PixAI 数据保存到安装目录同级的：

```text
PixAI-data/
```

例如 PixAI 安装到：

```text
D:\Apps\PixAI
```

则数据目录是：

```text
D:\Apps\PixAI-data
```

里面包含：

```text
settings.json
pixai.sqlite
images/
reference-images/
```

## 4. 内置文档位置

安装包会内置文档到应用资源目录：

```text
<PixAI 安装目录>\resources\docs\
```

主要文档：

```text
Codex使用教程.md
codex-bridge.md
Windows安装版说明.md
```

在 PixAI 界面顶部点击：

```text
教程
```

即可打开内置的 `Codex使用教程.md`。

## 5. Codex Bridge

PixAI 启动后会自动启动本机控制服务：

```text
http://127.0.0.1:43117
```

这个服务只监听本机地址，用于让本机 Codex 或本机脚本操控 PixAI。

常见能力：

- 文生图。
- 图生图。
- 基于历史图片重新编辑。
- 查询历史图片。
- 收藏、删除、导出图片。
- 提示词灵感和提示词丰富。
- 设置读取和更新。

## 6. 安装版中的命令行工具

安装包会内置 Codex 命令行客户端：

```text
<PixAI 安装目录>\resources\tools\pixai-codex.mjs
```

使用前先启动 PixAI，然后在 PowerShell 中执行：

```powershell
node "<PixAI 安装目录>\resources\tools\pixai-codex.mjs" health
```

例如：

```powershell
node "D:\Apps\PixAI\resources\tools\pixai-codex.mjs" health
```

文生图：

```powershell
node "D:\Apps\PixAI\resources\tools\pixai-codex.mjs" generate --prompt "一间日式木屋厨房，窗外下雪，温暖灯光，写实摄影" --ratio 16:9 --quality high --n 1
```

查看最近历史：

```powershell
node "D:\Apps\PixAI\resources\tools\pixai-codex.mjs" history --status succeeded --limit 5
```

重新编辑：

```powershell
node "D:\Apps\PixAI\resources\tools\pixai-codex.mjs" reedit --id 历史图片ID --prompt "保持构图，改成清晨阳光，画面更明亮"
```

## 7. 在 Codex 中使用

让 Codex 操控 PixAI 时，可以直接让它调用：

```text
http://127.0.0.1:43117
```

或者让 Codex 使用安装版内置工具：

```powershell
node "<PixAI 安装目录>\resources\tools\pixai-codex.mjs" generate --prompt "..." --ratio 1:1 --n 1
```

如果 Codex 与 PixAI 在同一台 Windows 电脑上运行，不需要额外配置网络。

## 8. 关闭或修改 Bridge

默认端口为：

```text
43117
```

开发环境可以通过环境变量修改：

```powershell
$env:PIXAI_CODEX_PORT = "43118"
corepack pnpm dev
```

开发环境可以关闭 Bridge：

```powershell
$env:PIXAI_CODEX_BRIDGE = "0"
corepack pnpm dev
```

安装版一般不需要修改这些设置。

## 9. 安全提示

Codex Bridge 只应该用于本机自动化：

- 不要把 `127.0.0.1:43117` 暴露到公网。
- 不要用反向代理转发这个端口。
- 不要让不可信脚本访问这个端口。

因为它可以触发生成、删除图片、修改设置和读取本地生成文件。

## 10. 常见问题

### 点击教程没有反应

检查安装目录中是否存在：

```text
resources\docs\Codex使用教程.md
```

如果不存在，说明当前安装包不是包含文档资源的新版本，需要重新打包发布。

### health 失败

确认 PixAI 正在运行，然后执行：

```powershell
Invoke-RestMethod -Method Get -Uri http://127.0.0.1:43117/health
```

如果仍失败，可能是应用没有启动成功，或端口被占用。

### 生成失败并提示 API Key 未配置

打开 PixAI 设置面板，填写 API Key。设置保存后，Codex Bridge 会使用同一份设置。

### 命令行提示找不到 node

安装版内置的是客户端脚本，不内置 Node.js。需要系统安装 Node.js 22 或兼容版本。
