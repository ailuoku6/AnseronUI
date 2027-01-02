using System.Text;
using System.Text.Json;
using Microsoft.UI.Xaml.Controls;
namespace AnseronUI.WindowsHost;

public sealed partial class MainWindow
{
    private static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException("Renderer regression failed: " + message);
    }
    private void TestCommit(string json)
    {
        using var document = JsonDocument.Parse(json); ApplyCommit(document.RootElement);
    }
    internal void RunRendererRegressions()
    {
        timer.Stop(); testMode = true;
        var assembly = new CommitBuffer();
        string commands = "[{\"type\":\"RemoveNode\",\"nodeId\":1}]";
        var begin = JsonSerializer.SerializeToElement(new { type = "CommitBegin", revision = 1, baseRevision = 0, transactionId = 1, chunkCount = 1, commandCount = 1, totalBytes = Encoding.UTF8.GetByteCount(commands) });
        var chunk = JsonSerializer.SerializeToElement(new { type = "CommitChunk", transactionId = 1, index = 0, data = commands });
        Require(!assembly.Accept(begin).HasValue, "begin waits");
        Require(!assembly.Accept(chunk).HasValue, "chunk waits");
        Require(!assembly.Accept(chunk).HasValue, "duplicate chunk is idempotent");
        var end = JsonSerializer.SerializeToElement(new { type = "CommitEnd", transactionId = 1 });
        Require(assembly.Accept(end)!.Value.GetProperty("commands").GetArrayLength() == 1, "assembled commands");
        Require(assembly.Accept(end).HasValue, "duplicate end is idempotent");
        assembly.Reset(1);
        bool rejected = false;
        try { assembly.Accept(begin); } catch (InvalidOperationException) { rejected = true; }
        Require(rejected, "reset rejects old transactions");
        TestCommit("""
            {"revision":1,"commands":[{"type":"CreateNode","nodeId":1,"kind":"View"},{"type":"CreateNode","nodeId":2,"kind":"Text"},{"type":"InsertChild","parentId":1,"nodeId":2,"index":0},{"type":"PatchProps","nodeId":2,"set":{"text":"第一帧","disabled":true},"unset":[]},{"type":"SetFrame","nodeId":2,"frame":{"x":7,"y":8,"width":123,"height":45}}]}
            """);
        var label = (TextBlock)nodes[2];
        Require(label.Text == "第一帧" && !label.IsHitTestVisible, "initial text and disabled");
        TestCommit("""
            {"revision":2,"commands":[{"type":"DetachChild","nodeId":2},{"type":"PatchProps","nodeId":2,"set":{"text":"更新"},"unset":["disabled"]},{"type":"InsertChild","parentId":1,"nodeId":2,"index":0}]}
            """);
        Require(label.Text == "更新" && label.IsHitTestVisible, "patch and unset");
        Require(Canvas.GetLeft(label) == 7 && Canvas.GetTop(label) == 8, "reparent preserves frame");
        TestCommit("""
            {"revision":3,"commands":[{"type":"RemoveNode","nodeId":1}]}
            """);
        Require(nodes.Count == 0, "subtree removal");
        string marker = "WINUI_RENDERER_REGRESSIONS_PASSED patch unset detach frame subtree chunks reset";
        Console.WriteLine(marker);
        string? path = Environment.GetEnvironmentVariable("ANSERONUI_SMOKE_RESULT_PATH");
        if (path is not null) File.AppendAllText(path, marker + Environment.NewLine);
        DisposeCore();
    }
}
