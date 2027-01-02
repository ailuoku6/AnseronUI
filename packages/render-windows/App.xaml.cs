using Microsoft.UI.Xaml;

namespace AnseronUI.WindowsHost;

public partial class App : Application
{
    public App() { InitializeComponent(); }
    private Window? window;
    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        window = new MainWindow(Environment.GetCommandLineArgs().Skip(1).ToArray());
        window.Activate();
        if (Environment.GetCommandLineArgs().Contains("--renderer-test"))
        {
            Microsoft.UI.Dispatching.DispatcherQueue.GetForCurrentThread().TryEnqueue(() => {
                try { ((MainWindow)window).RunRendererRegressions(); }
                catch (Exception error) {
                    Environment.ExitCode = 1;
                    string? path = Environment.GetEnvironmentVariable("ANSERONUI_SMOKE_RESULT_PATH");
                    if (path is not null) File.AppendAllText(path, error.ToString());
                }
                Exit();
            });
        }
    }
}
