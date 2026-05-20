# PixAI Windows Release 清单

发布 Windows 安装包前，按下面步骤检查。

## 1. 安装依赖

```powershell
corepack pnpm install
```

如果 Electron 下载较慢，可以使用镜像：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
corepack pnpm install
```

## 2. 运行测试

```powershell
corepack pnpm test
```

预期结果：

```text
28 passed
100 passed
```

## 3. 生产构建

```powershell
corepack pnpm build
```

预期会生成：

```text
out/main/
out/preload/
out/renderer/
```

## 4. Windows x64 安装包

```powershell
corepack pnpm release:win
```

预期会生成：

```text
dist/PixAI Setup <version>-x64.exe
```

当前 release 配置为无签名安装包模式：

```text
win.signAndEditExecutable=false
```

这个配置可以避开普通 Windows 用户无法创建符号链接导致的 `winCodeSign` 解压失败。若正式发布需要代码签名，请准备证书、开启开发者模式或使用管理员终端，然后移除该配置并重新打包。

## 5. 安装包内置资源检查

安装后检查：

```text
<PixAI 安装目录>/resources/docs/Codex使用教程.md
<PixAI 安装目录>/resources/docs/codex-bridge.md
<PixAI 安装目录>/resources/docs/Windows安装版说明.md
<PixAI 安装目录>/resources/docs/Release清单.md
<PixAI 安装目录>/resources/tools/pixai-codex.mjs
```

## 6. 应用内检查

启动安装版 PixAI 后检查：

- 顶部工具栏有“教程”按钮。
- 点击“教程”可以打开 `Codex使用教程.md`。
- 设置面板可以保存 API Key。
- `http://127.0.0.1:43117/health` 可以返回 PixAI Codex Bridge 状态。

## 7. Codex Bridge 检查

启动 PixAI 后执行：

```powershell
node "<PixAI 安装目录>\resources\tools\pixai-codex.mjs" health
```

预期返回：

```json
{
  "ok": true,
  "app": "PixAI",
  "bridge": "codex"
}
```

## 8. 打包失败常见原因

### Electron 下载失败或卡住

配置镜像后重试：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
corepack pnpm release:win
```

### winCodeSign 解压失败

如果看到 `Cannot create symbolic link`，说明当前 Windows 用户没有创建符号链接权限。当前项目默认通过 `win.signAndEditExecutable=false` 规避该问题；如果你移除了这个配置，需要开启 Windows 开发者模式或用管理员终端打包。

### better-sqlite3 原生依赖重建失败

确认当前 Node、Electron 和 Windows 构建工具链可用，然后执行：

```powershell
corepack pnpm install
corepack pnpm release:win
```

### dist 中残留半成品

删除 `dist/` 后重新打包：

```powershell
Remove-Item -Recurse -Force dist
corepack pnpm release:win
```
