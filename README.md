# Gemini Memory Injector

## 效果展示

这是新开的一段 Gemini 对话。注入已选择的长期记忆后，它就会直接带上你想要的记忆和上下文。

![新对话注入长期记忆后的效果](docs/screenshots/memory-injected-new-chat.png)

浏览器扩展安装完成后，可以在 Chrome / Edge 扩展管理页看到 Gemini Memory Injector。

![Chrome 扩展管理页中的 Gemini Memory Injector](docs/screenshots/chrome-extension-installed.png)

在 Gemini 页面中打开扩展弹窗，选择记忆并开启自动注入。

![Gemini 页面中的扩展弹窗](docs/screenshots/gemini-popup-in-page.png)

一个本地 Chrome / Edge 扩展，用来在 Gemini 网页版中保存、概括并注入长期记忆。

记忆内容只保存在浏览器本地 `chrome.storage.local`。扩展本身不包含远程请求代码，概括动作由你主动把整理提示发送到当前 Gemini 页面完成。

## 功能

- 保存多段本地长期记忆。
- 每段记忆分为「核心记忆」和「详细记忆」。
- 从当前 Gemini 对话捕获内容，并生成长期记忆整理提示。
- Gemini 输出 `CORE_MEMORY / COMPACT_MEMORY / END` 后自动保存或覆盖同名记忆。
- 可选「发送前自动前置核心记忆」。
- 可选「包含详细记忆」，平时默认只注入核心记忆。
- 在 Gemini 页面右上角显示记忆圆球，可快速开启或暂停自动注入。
- 支持导入、导出本地 JSON 备份。

## 安装

### 手动加载扩展

1. 打开 `chrome://extensions/` 或 `edge://extensions/`。
2. 开启「开发者模式」。
3. 点击「加载已解压的扩展程序」。
4. 选择本仓库根目录。
5. 打开 `https://gemini.google.com/`，点击扩展图标开始使用。

### 构建 Windows 安装助手

安装助手会把扩展文件释放到 `%LOCALAPPDATA%\GeminiMemoryInjector\Extension`，并打开浏览器扩展页，方便手动加载。

```powershell
dotnet publish .\Installer\GeminiMemoryInstaller.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:PublishReadyToRun=true
```

构建产物会生成在 `Installer/bin/Release/net8.0-windows/win-x64/publish/`。

## 使用

1. 打开 Gemini 的目标对话。
2. 如果是长对话，先向上滚动到最早消息，让历史内容加载出来。
3. 点击扩展图标，选择「概括当前页」。
4. 扩展会把整理提示放入 Gemini 输入框。
5. 发送这条提示。
6. Gemini 按格式输出后，扩展会自动保存为本地记忆。
7. 之后勾选要注入的记忆，继续对话即可。

## 权限说明

`manifest.json` 只声明扩展运行所需的权限：

- `storage`：保存本地记忆、设置和待处理的概括结果。
- `scripting`：当页面还没有加载内容脚本时，在 Gemini 页面补充注入脚本。
- `https://gemini.google.com/*`、`https://bard.google.com/*`：限制扩展只在 Gemini/Bard 页面运行。

扩展不会主动上传记忆内容，也不包含第三方分析或遥测。

## 捕获限制

Gemini 网页版不是公开稳定 API。扩展会优先读取当前对话消息 DOM，减少左侧最近对话、按钮等界面噪音；如果页面结构变化，或历史消息没有加载到当前 DOM 中，捕获结果可能不完整。长对话请先向上滚动加载历史消息。

## 开发检查

```powershell
node -e "JSON.parse(require('fs').readFileSync('manifest.json', 'utf8')); console.log('manifest ok')"
dotnet build .\Installer\GeminiMemoryInstaller.csproj
```

## 隐私

所有记忆默认保存在浏览器本地。导出备份会生成 JSON 文件，请按自己的隐私习惯保存或删除。
