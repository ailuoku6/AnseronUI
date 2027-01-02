using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;

namespace AnseronUI.WindowsHost;

internal static class NativeCore
{
    [DllImport("anseronui.dll", CallingConvention = CallingConvention.Cdecl)] internal static extern IntPtr anseronui_open();
    [DllImport("anseronui.dll", CallingConvention = CallingConvention.Cdecl)] internal static extern IntPtr anseronui_error(IntPtr context);
    [DllImport("anseronui.dll", CallingConvention = CallingConvention.Cdecl)] internal static extern int anseronui_post(IntPtr context, byte[] bytes, nuint length);
    [DllImport("anseronui.dll", CallingConvention = CallingConvention.Cdecl)] internal static extern int anseronui_step(IntPtr context, out IntPtr bytes, out nuint length);
    [DllImport("anseronui.dll", CallingConvention = CallingConvention.Cdecl)] internal static extern int anseronui_close(IntPtr context);
    [DllImport("anseronui.dll", CallingConvention = CallingConvention.Cdecl)] internal static extern void anseronui_free(IntPtr bytes);
}

public sealed partial class MainWindow : Window
{
    private readonly string buildId;
    private readonly string page;
    private readonly string applicationId;
    private readonly DispatcherQueueTimer timer;
    private readonly Dictionary<uint, FrameworkElement> nodes = new();
    private readonly HashSet<uint> tapNodes = new();
    private readonly Dictionary<uint, Dictionary<string, JsonElement>> properties = new();
    private readonly Dictionary<uint, uint> parents = new();
    private readonly Dictionary<uint, CancellationTokenSource> requests = new();
    private readonly CommitBuffer buffer = new();
    private bool applying, ready, testMode;
    private IntPtr core;
    private uint inputSequence, outputSequence, revision, inputRevision;
    private int commits;
    private bool injectedTap;

    public MainWindow(string[] args)
    {
        InitializeComponent();
        buildId = args.ElementAtOrDefault(0) ?? throw new ArgumentException("Missing build ID");
        page = args.ElementAtOrDefault(1) ?? throw new ArgumentException("Missing page name");
        applicationId = args.ElementAtOrDefault(2) ?? "org.anseronui.demo.windows";
        Title = buildId;
        core = NativeCore.anseronui_open();
        if (core == IntPtr.Zero) throw new InvalidOperationException("anseronui_open failed");
        string error = Marshal.PtrToStringUTF8(NativeCore.anseronui_error(core)) ?? "";
        if (error.Length != 0) throw new InvalidOperationException(error);
        Closed += (_, _) => DisposeCore();
        RootCanvas.SizeChanged += (_, e) => { if (ready && e.NewSize.Width > 0 && e.NewSize.Height > 0) Send(new { type = "Resize", width = e.NewSize.Width, height = e.NewSize.Height }); };
        timer = DispatcherQueue.GetForCurrentThread().CreateTimer();
        timer.Interval = TimeSpan.FromMilliseconds(4);
        timer.Tick += (_, _) => Drain();
        timer.Start();
        Send(new { type = "Handshake", capabilities = new[] { "patchProps", "detachChild", "commitChunks", "resetSurface", "inputRevision" },
            limits = new { messageBytes = 1048576, transactionBytes = 16777216, commandsPerMessage = 4096, commandsPerTransaction = 65536 },
            requiredNodes = new[] { "View", "Text", "RichText", "TextInput", "ScrollView" } });
    }

    private void Send(object payload)
    {
        if (core == IntPtr.Zero || testMode) return;
        var envelope = new { protocolMajor = 2, protocolMinor = 0, bundleBuildId = buildId, runtimeEpoch = 1,
            surfaceId = 1, surfaceGeneration = 1, sequence = ++inputSequence, ackSequence = outputSequence, payload };
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(envelope);
        if (bytes.Length > 1048576 || NativeCore.anseronui_post(core, bytes, (nuint)bytes.Length) == 0)
            throw new InvalidOperationException("Core rejected a host protocol message");
    }

    private void Drain()
    {
        if (core == IntPtr.Zero) return;
        for (int i = 0; i < 32; i++)
        {
            if (NativeCore.anseronui_step(core, out IntPtr pointer, out nuint length) == 0) return;
            try
            {
                if (length > 16777216) throw new InvalidOperationException("Core message exceeds the host limit");
                byte[] bytes = new byte[(int)length]; Marshal.Copy(pointer, bytes, 0, bytes.Length);
                using JsonDocument document = JsonDocument.Parse(bytes);
                JsonElement root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Array) throw new InvalidOperationException("Core returned an invalid message batch");
                foreach (JsonElement envelope in root.EnumerateArray())
                {
                if (envelope.ValueKind != JsonValueKind.Object) throw new InvalidOperationException("Core returned an invalid envelope");
                if (envelope.GetProperty("protocolMajor").GetInt32() != 2 || envelope.GetProperty("bundleBuildId").GetString() != buildId)
                    throw new InvalidOperationException("Core protocol identity mismatch");
                outputSequence = envelope.GetProperty("sequence").GetUInt32();
                JsonElement rawPayload = envelope.GetProperty("payload");
                JsonElement? assembled = buffer.Accept(rawPayload);
                if (!assembled.HasValue) continue;
                JsonElement payload = assembled.Value;
                string type = payload.GetProperty("type").GetString() ?? "";
                if (type == "Ready" && !ready) { ready = true; Send(new { type = "CreateSurface", page, width = Math.Max(1, RootCanvas.ActualWidth), height = Math.Max(1, RootCanvas.ActualHeight), visible = true }); }
                else if (type == "Commit") ApplyCommit(payload);
                else if (type == "MeasureRequest") Measure(payload);
                else if (type == "ResetSurface")
                {
                    buffer.Reset(payload.GetProperty("rejectedThroughTransactionId").GetUInt32());
                    RootCanvas.Children.Clear(); nodes.Clear(); tapNodes.Clear(); properties.Clear(); parents.Clear(); revision = 0;
                    Send(new { type = "ResetAck", resetToken = payload.GetProperty("resetToken").GetUInt32() });
                }
                else if (type == "InvokeModule") Invoke(payload);
                else if (type == "CancelRequest" && requests.Remove(payload.GetProperty("requestId").GetUInt32(), out var cancelled)) { cancelled.Cancel(); cancelled.Dispose(); }
                else if (type == "Diagnostic") throw new InvalidOperationException(payload.GetRawText());
                }
            }
            finally { NativeCore.anseronui_free(pointer); }
        }
    }

    private void ApplyCommit(JsonElement payload)
    {
        uint nextRevision = payload.GetProperty("revision").GetUInt32();
        if (nextRevision < revision) throw new InvalidOperationException("Invalid Core commit revision");
        if (nextRevision == revision) { Send(new { type = "CommitAck", revision }); return; }
        applying = true;
        foreach (JsonElement command in payload.GetProperty("commands").EnumerateArray())
        {
            string type = command.GetProperty("type").GetString() ?? "";
            uint id = command.TryGetProperty("nodeId", out var nodeId) ? nodeId.GetUInt32() : 0;
            if (type == "CreateNode") CreateNode(id, command.GetProperty("kind").GetString() ?? "");
            else if (type == "SetProps" && nodes.TryGetValue(id, out var propNode)) UpdateProps(id, propNode, command, false);
            else if (type == "PatchProps" && nodes.TryGetValue(id, out var patchNode)) UpdateProps(id, patchNode, command, true);
            else if (type == "SetFrame" && nodes.TryGetValue(id, out var frameNode)) ApplyFrame(frameNode, command.GetProperty("frame"));
            else if (type == "BindEvent" && command.GetProperty("event").GetString() == "tap")
            {
                if (command.GetProperty("enabled").GetBoolean()) tapNodes.Add(id); else tapNodes.Remove(id);
            }
            else if ((type == "InsertChild" || type == "MoveChild") && nodes.TryGetValue(id, out var child))
            {
                uint parentId = command.GetProperty("parentId").GetUInt32();
                parents[id] = parentId;
                if (parentId == 0) AddToCanvas(RootCanvas, child);
                else if (nodes.TryGetValue(parentId, out var parent))
                {
                    if (parent is Canvas canvas) AddToCanvas(canvas, child);
                    else if (parent is ScrollViewer scroll && scroll.Content is Canvas content) AddToCanvas(content, child);
                }
            }
            else if (type == "DetachChild" && nodes.TryGetValue(id, out var detached))
            {
                Detach(detached); parents.Remove(id);
            }
            else if (type == "RemoveNode")
            {
                foreach (uint removeId in nodes.Keys.Where(key => key == id || IsDescendant(key, id)).ToArray())
                {
                    Detach(nodes[removeId]); nodes.Remove(removeId); tapNodes.Remove(removeId); properties.Remove(removeId); parents.Remove(removeId);
                }
            }
        }
        applying = false;
        revision = nextRevision; commits++;
        string line = $"WINUI_RENDERER_COMMIT revision={revision} nodes={nodes.Count}";
        Console.WriteLine(line);
        string? resultPath = Environment.GetEnvironmentVariable("ANSERONUI_SMOKE_RESULT_PATH");
        if (resultPath is not null) File.AppendAllText(resultPath, line + Environment.NewLine);
        Send(new { type = "CommitAck", revision });
        if (Environment.GetEnvironmentVariable("ANSERONUI_SMOKE_EXIT") is not null && commits == 1 && !injectedTap && tapNodes.Count > 0)
        {
            injectedTap = true; Send(new { type = "Tap", nodeId = tapNodes.Min(), revision });
        }
        if (Environment.GetEnvironmentVariable("ANSERONUI_SMOKE_EXIT") is not null && commits >= 2)
        {
            timer.Stop(); DisposeCore(); DispatcherQueue.GetForCurrentThread().TryEnqueue(() => Application.Current.Exit());
        }
    }

    private void CreateNode(uint id, string kind)
    {
        FrameworkElement element = kind switch
        {
            "Text" or "RichText" => new TextBlock(),
            "TextInput" => new TextBox(),
            "ScrollView" => new ScrollViewer { Content = new Canvas() },
            "View" => new Canvas(),
            _ => throw new InvalidOperationException("Unsupported WinUI node kind " + kind)
        };
        nodes[id] = element;
        if (element is FrameworkElement control)
        {
            control.PointerReleased += (_, e) => { if (tapNodes.Contains(id)) { e.Handled = true; Send(new { type = "Tap", nodeId = id, revision }); } };
        }
        if (element is TextBox input)
            input.TextChanged += (_, _) => { if (!applying) Send(new { type = "InputChange", nodeId = id, revision, value = input.Text, inputRevision = ++inputRevision }); };
        RootCanvas.Children.Add(element);
    }

    private static void AddToCanvas(Canvas parent, FrameworkElement child)
    {
        Detach(child);
        parent.Children.Add(child);
    }
    private bool IsDescendant(uint id, uint ancestor)
    {
        var visited = new HashSet<uint>();
        while (parents.TryGetValue(id, out uint parent) && visited.Add(id)) { if (parent == ancestor) return true; id = parent; }
        return false;
    }
    private static void Detach(FrameworkElement element)
    {
        if (element.Parent is Panel panel) panel.Children.Remove(element);
        else if (element.Parent is ScrollViewer scroll) scroll.Content = null;
    }
    private void UpdateProps(uint id, FrameworkElement node, JsonElement command, bool patch)
    {
        if (!patch || !properties.TryGetValue(id, out _)) properties[id] = new();
        Dictionary<string, JsonElement> props = properties[id];
        foreach (JsonProperty prop in command.GetProperty(patch ? "set" : "props").EnumerateObject()) props[prop.Name] = prop.Value.Clone();
        if (patch) foreach (JsonElement unset in command.GetProperty("unset").EnumerateArray()) props.Remove(unset.GetString()!);
        string Text(string key, string fallback = "") => props.TryGetValue(key, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? fallback : fallback;
        double Number(string key, double fallback) => props.TryGetValue(key, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetDouble() : fallback;
        if (node is TextBlock block) { block.Text = Text("text"); block.TextWrapping = TextWrapping.Wrap; block.FontSize = Number("fontSize", 16); }
        if (node is TextBox input) { string text = Text("value"); if (input.Text != text) input.Text = text; input.PlaceholderText = Text("placeholder"); }
        bool disabled = props.TryGetValue("disabled", out var d) && d.ValueKind == JsonValueKind.True;
        node.IsHitTestVisible = !disabled;
        if (node is Control control) control.IsEnabled = !disabled;
        node.Opacity = Math.Clamp(Number("opacity", 1), 0, 1);
    }
    private async void Invoke(JsonElement payload)
    {
        uint id = payload.GetProperty("requestId").GetUInt32();
        string module = payload.GetProperty("module").GetString() ?? "";
        string method = payload.GetProperty("method").GetString() ?? "";
        string argument = payload.GetProperty("argument").GetString() ?? "";
        var cancellation = new CancellationTokenSource(); requests.Add(id, cancellation);
        bool ok = true; string value = "";
        try
        {
            if (module == "timer" && method == "sleep") await Task.Delay(Math.Clamp(int.Parse(argument), 0, int.MaxValue), cancellation.Token);
            else if (module == "http" && method == "getText")
            {
                using var client = new System.Net.Http.HttpClient();
                value = await client.GetStringAsync(new Uri(argument, UriKind.Absolute), cancellation.Token);
                if (Encoding.UTF8.GetByteCount(value) > 65536) throw new InvalidOperationException("RESPONSE_TOO_LARGE");
            }
            else throw new InvalidOperationException("NOT_SUPPORTED");
        }
        catch (OperationCanceledException) { return; }
        catch (Exception error) { ok = false; value = error.Message; }
        finally { if (requests.Remove(id)) cancellation.Dispose(); }
        if (core != IntPtr.Zero) Send(new { type = "ModuleResult", requestId = id, ok, value });
    }
    private static void ApplyFrame(FrameworkElement node, JsonElement frame)
    {
        Canvas.SetLeft(node, frame.GetProperty("x").GetDouble());
        Canvas.SetTop(node, frame.GetProperty("y").GetDouble());
        node.Width = Math.Max(0, frame.GetProperty("width").GetDouble());
        node.Height = Math.Max(0, frame.GetProperty("height").GetDouble());
    }
    private void Measure(JsonElement payload)
    {
        var text = new TextBlock { Text = payload.GetProperty("text").GetString() ?? "", FontSize = payload.GetProperty("fontSize").GetDouble(), TextWrapping = TextWrapping.Wrap };
        double maxWidth = payload.GetProperty("maxWidth").GetDouble();
        text.Measure(new Windows.Foundation.Size(maxWidth > 0 ? maxWidth : double.PositiveInfinity, double.PositiveInfinity));
        Send(new { type = "MeasureResult", requestId = payload.GetProperty("requestId").GetUInt32(), nodeId = payload.GetProperty("nodeId").GetUInt32(), width = text.DesiredSize.Width, height = text.DesiredSize.Height, baseline = text.FontSize * 0.8 });
    }
    private void DisposeCore()
    {
        if (core == IntPtr.Zero) return;
        timer.Stop();
        foreach (var request in requests.Values) { request.Cancel(); request.Dispose(); }
        requests.Clear();
        Send(new { type = "DestroySurface" });
        if (NativeCore.anseronui_close(core) == 0) throw new InvalidOperationException("Core shutdown failed");
        core = IntPtr.Zero;
    }
}
