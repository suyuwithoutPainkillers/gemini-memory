using System.Diagnostics;
using System.Reflection;
using Microsoft.Win32;

namespace GeminiMemoryInstaller;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        var installer = new InstallerService();
        var result = installer.Install();
        Application.Run(new InstallerForm(installer, result));
    }
}

internal sealed record InstallResult(string ExtensionDirectory, string? ChromePath, string? ErrorMessage);

internal sealed class InstallerService
{
    private static readonly string[] EmbeddedFiles =
    [
        "manifest.json",
        "background.js",
        "shared.js",
        "content.js",
        "popup.html",
        "popup.css",
        "popup.js",
        "options.html",
        "options.css",
        "options.js",
        "README.md"
    ];

    public InstallResult Install()
    {
        var extensionDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "GeminiMemoryInjector",
            "Extension"
        );

        try
        {
            Directory.CreateDirectory(extensionDirectory);
            ExtractExtensionFiles(extensionDirectory);
            WriteInstallGuide(extensionDirectory);
            TrySetClipboardText(extensionDirectory);
        }
        catch (Exception exception)
        {
            return new InstallResult(extensionDirectory, FindChromePath(), exception.Message);
        }

        var chromePath = FindChromePath();
        OpenChromeExtensionsPage(chromePath);
        OpenFolder(extensionDirectory);

        return new InstallResult(extensionDirectory, chromePath, null);
    }

    public void OpenChromeExtensionsPage(string? chromePath)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(chromePath) && File.Exists(chromePath))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = chromePath,
                    Arguments = "chrome://extensions/",
                    UseShellExecute = false
                });
                return;
            }

            Process.Start(new ProcessStartInfo
            {
                FileName = "chrome://extensions/",
                UseShellExecute = true
            });
        }
        catch
        {
            // The UI gives the user a copyable URL when direct launch fails.
        }
    }

    public void OpenFolder(string folderPath)
    {
        try
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = "explorer.exe",
                Arguments = $"\"{folderPath}\"",
                UseShellExecute = false
            });
        }
        catch
        {
            // Non-fatal; the path is visible and copyable in the UI.
        }
    }

    public void LaunchTemporaryGemini(string? chromePath, string extensionDirectory)
    {
        if (string.IsNullOrWhiteSpace(chromePath) || !File.Exists(chromePath))
        {
            MessageBox.Show(
                "没有找到 Chrome。请先安装 Chrome，或手动打开 chrome://extensions/ 加载插件。",
                "Gemini Memory Installer",
                MessageBoxButtons.OK,
                MessageBoxIcon.Warning
            );
            return;
        }

        var profileDirectory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "GeminiMemoryInjector",
            "ChromeProfile"
        );

        Directory.CreateDirectory(profileDirectory);

        var arguments =
            $"--user-data-dir=\"{profileDirectory}\" " +
            $"--load-extension=\"{extensionDirectory}\" " +
            "https://gemini.google.com/";

        Process.Start(new ProcessStartInfo
        {
            FileName = chromePath,
            Arguments = arguments,
            UseShellExecute = false
        });
    }

    public void TrySetClipboardText(string text)
    {
        try
        {
            Clipboard.SetText(text);
        }
        catch
        {
            // Clipboard can be locked by another process. The UI still shows the path.
        }
    }

    private static void ExtractExtensionFiles(string extensionDirectory)
    {
        var assembly = Assembly.GetExecutingAssembly();

        foreach (var fileName in EmbeddedFiles)
        {
            var resourceName = $"extension/{fileName}";
            var outputPath = Path.Combine(extensionDirectory, fileName);

            using var input = assembly.GetManifestResourceStream(resourceName)
                ?? throw new InvalidOperationException($"安装器缺少内置文件：{fileName}");
            using var output = File.Create(outputPath);
            input.CopyTo(output);
        }
    }

    private static void WriteInstallGuide(string extensionDirectory)
    {
        var guide = $"""
        Gemini Memory Injector 安装说明

        插件文件夹：
        {extensionDirectory}

        Chrome 手动加载步骤：
        1. 打开 chrome://extensions/
        2. 开启右上角「开发者模式」
        3. 点击「加载已解压的扩展程序」
        4. 选择上面的插件文件夹
        5. 打开 https://gemini.google.com/，点击扩展图标管理 aa 记忆

        如果你只想临时使用，可以回到安装器点击「免安装启动 Gemini」。
        """;

        File.WriteAllText(Path.Combine(extensionDirectory, "INSTALL.txt"), guide);
    }

    private static string? FindChromePath()
    {
        var registryPaths = new[]
        {
            @"Software\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe",
            @"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe"
        };

        foreach (var root in new[] { Registry.CurrentUser, Registry.LocalMachine })
        {
            foreach (var registryPath in registryPaths)
            {
                using var key = root.OpenSubKey(registryPath);
                var value = key?.GetValue(null)?.ToString();

                if (!string.IsNullOrWhiteSpace(value) && File.Exists(value))
                {
                    return value;
                }
            }
        }

        var candidates = new[]
        {
            Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                "Google",
                "Chrome",
                "Application",
                "chrome.exe"
            ),
            Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                "Google",
                "Chrome",
                "Application",
                "chrome.exe"
            ),
            Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Google",
                "Chrome",
                "Application",
                "chrome.exe"
            )
        };

        return candidates.FirstOrDefault(File.Exists);
    }
}

internal sealed class InstallerForm : Form
{
    private readonly InstallerService _installer;
    private readonly InstallResult _result;
    private readonly TextBox _pathTextBox;
    private readonly TextBox _urlTextBox;

    public InstallerForm(InstallerService installer, InstallResult result)
    {
        _installer = installer;
        _result = result;

        Text = "Gemini Memory Installer";
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(720, 520);
        Size = new Size(820, 590);

        var root = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            ColumnCount = 1,
            RowCount = 6,
            Padding = new Padding(20)
        };
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        root.RowStyles.Add(new RowStyle(SizeType.AutoSize));

        var title = new Label
        {
            AutoSize = true,
            Font = new Font(Font.FontFamily, 16, FontStyle.Bold),
            Text = result.ErrorMessage is null
                ? "Gemini 记忆插件已准备好"
                : "安装时遇到问题"
        };

        var summary = new Label
        {
            AutoSize = true,
            MaximumSize = new Size(760, 0),
            Margin = new Padding(0, 8, 0, 14),
            Text = result.ErrorMessage is null
                ? "安装器已经把扩展释放到本机固定目录，并尝试打开 Chrome 扩展页和插件文件夹。由于 Chrome 安全限制，最后一步需要你在扩展页手动点一次「加载已解压的扩展程序」。"
                : $"扩展文件没有完整释放：{result.ErrorMessage}"
        };

        var steps = new Label
        {
            AutoSize = true,
            Dock = DockStyle.Fill,
            MaximumSize = new Size(760, 0),
            Text = """
            接下来这样做：

            1. 在 Chrome 扩展页打开右上角「开发者模式」
            2. 点击「加载已解压的扩展程序」
            3. 选择下面这个插件文件夹
            4. 打开 Gemini 网页，点击浏览器右上角扩展图标，选择或新建 aa 记忆

            平时建议只勾选「核心记忆」；需要追完整细节时再开启「包含完整原文」。
            """
        };

        _pathTextBox = CreateReadOnlyTextBox(result.ExtensionDirectory);
        _urlTextBox = CreateReadOnlyTextBox("chrome://extensions/");

        var fieldPanel = new TableLayoutPanel
        {
            AutoSize = true,
            ColumnCount = 1,
            Dock = DockStyle.Fill,
            Margin = new Padding(0, 0, 0, 14)
        };
        fieldPanel.Controls.Add(CreateField("插件文件夹", _pathTextBox));
        fieldPanel.Controls.Add(CreateField("Chrome 扩展页", _urlTextBox));

        var buttonPanel = new FlowLayoutPanel
        {
            AutoSize = true,
            Dock = DockStyle.Fill,
            FlowDirection = FlowDirection.LeftToRight,
            WrapContents = true
        };

        buttonPanel.Controls.Add(CreateButton("复制插件路径", (_, _) =>
        {
            _installer.TrySetClipboardText(_result.ExtensionDirectory);
            MessageBox.Show("插件文件夹路径已复制。", "Gemini Memory Installer");
        }));

        buttonPanel.Controls.Add(CreateButton("打开插件文件夹", (_, _) =>
        {
            _installer.OpenFolder(_result.ExtensionDirectory);
        }));

        buttonPanel.Controls.Add(CreateButton("打开 Chrome 扩展页", (_, _) =>
        {
            _installer.OpenChromeExtensionsPage(_result.ChromePath);
        }));

        buttonPanel.Controls.Add(CreateButton("免安装启动 Gemini", (_, _) =>
        {
            _installer.LaunchTemporaryGemini(_result.ChromePath, _result.ExtensionDirectory);
        }));

        buttonPanel.Controls.Add(CreateButton("关闭", (_, _) => Close()));

        var note = new Label
        {
            AutoSize = true,
            MaximumSize = new Size(760, 0),
            ForeColor = SystemColors.GrayText,
            Text = "说明：Chrome 不允许普通 exe 静默安装本地扩展。这个安装器已自动完成文件释放、打开页面、复制路径；只剩 Chrome 要求用户确认的加载动作。"
        };

        root.Controls.Add(title);
        root.Controls.Add(summary);
        root.Controls.Add(steps);
        root.Controls.Add(fieldPanel);
        root.Controls.Add(buttonPanel);
        root.Controls.Add(note);

        Controls.Add(root);
    }

    private static Control CreateField(string labelText, TextBox textBox)
    {
        var panel = new TableLayoutPanel
        {
            AutoSize = true,
            ColumnCount = 1,
            Dock = DockStyle.Fill,
            Margin = new Padding(0, 0, 0, 10)
        };

        panel.Controls.Add(new Label
        {
            AutoSize = true,
            Font = new Font(SystemFonts.DefaultFont, FontStyle.Bold),
            Text = labelText
        });
        panel.Controls.Add(textBox);

        return panel;
    }

    private static TextBox CreateReadOnlyTextBox(string text)
    {
        return new TextBox
        {
            Dock = DockStyle.Fill,
            ReadOnly = true,
            Text = text
        };
    }

    private static Button CreateButton(string text, EventHandler onClick)
    {
        var button = new Button
        {
            AutoSize = true,
            Margin = new Padding(0, 0, 10, 10),
            Padding = new Padding(10, 6, 10, 6),
            Text = text
        };
        button.Click += onClick;
        return button;
    }
}
