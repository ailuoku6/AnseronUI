using System.Text;
using System.Text.Json;
namespace AnseronUI.WindowsHost;

internal sealed class CommitBuffer
{
    private JsonElement? header;
    private JsonElement? last;
    private readonly Dictionary<int, string> chunks = new();
    private int bytes, count;
    private uint through;
    internal void Reset(uint rejectedThrough = 0)
    {
        header = null; last = null; chunks.Clear(); bytes = count = 0;
        through = Math.Max(through, rejectedThrough);
    }
    internal JsonElement? Accept(JsonElement payload)
    {
        string? type = payload.GetProperty("type").GetString();
        if (type == "CommitBegin")
        {
            uint id = payload.GetProperty("transactionId").GetUInt32();
            int length = payload.GetProperty("chunkCount").GetInt32();
            int commands = payload.GetProperty("commandCount").GetInt32();
            int size = payload.GetProperty("totalBytes").GetInt32();
            if (id <= through || length < 1 || length > 65536 || commands < 0 || commands > 65536 || size < 2 || size > 16777216)
                throw new InvalidOperationException("INVALID_COMMIT_BEGIN");
            if (header.HasValue)
            {
                if (header.Value.GetRawText() != payload.GetRawText()) throw new InvalidOperationException("CONFLICTING_COMMIT_BEGIN");
                return null;
            }
            header = payload.Clone(); chunks.Clear(); bytes = count = 0; return null;
        }
        if (type == "CommitChunk")
        {
            int index = payload.GetProperty("index").GetInt32();
            if (!header.HasValue || header.Value.GetProperty("transactionId").GetUInt32() != payload.GetProperty("transactionId").GetUInt32() || index < 0 || index >= header.Value.GetProperty("chunkCount").GetInt32())
                throw new InvalidOperationException("INVALID_COMMIT_CHUNK");
            string data = payload.GetProperty("data").GetString() ?? "";
            if (Encoding.UTF8.GetByteCount(data) > 1048576) throw new InvalidOperationException("COMMIT_CHUNK_LIMIT");
            if (chunks.TryGetValue(index, out string? previous))
            {
                if (previous != data) throw new InvalidOperationException("CONFLICTING_COMMIT_CHUNK");
                return null;
            }
            using JsonDocument document = JsonDocument.Parse(data);
            if (document.RootElement.ValueKind != JsonValueKind.Array) throw new InvalidOperationException("INVALID_COMMIT_COMMANDS");
            int length = document.RootElement.GetArrayLength();
            if (length > 4096) throw new InvalidOperationException("COMMIT_COMMAND_LIMIT");
            count += length; bytes += Encoding.UTF8.GetByteCount(data) - 2 + (length > 0 ? 1 : 0);
            if (count > header.Value.GetProperty("commandCount").GetInt32() || bytes > header.Value.GetProperty("totalBytes").GetInt32())
                throw new InvalidOperationException("COMMIT_BUFFER_LIMIT");
            chunks[index] = data; return null;
        }
        if (type == "CommitEnd")
        {
            uint id = payload.GetProperty("transactionId").GetUInt32();
            if (!header.HasValue && last.HasValue && last.Value.GetProperty("revision").GetUInt32() == id) return last;
            if (!header.HasValue || header.Value.GetProperty("transactionId").GetUInt32() != id || chunks.Count != header.Value.GetProperty("chunkCount").GetInt32() || count != header.Value.GetProperty("commandCount").GetInt32() || bytes + 1 != header.Value.GetProperty("totalBytes").GetInt32())
                throw new InvalidOperationException("INCOMPLETE_COMMIT");
            string data = "[" + string.Join(",", Enumerable.Range(0, chunks.Count).Select(i => chunks[i][1..^1]).Where(s => s.Length > 0)) + "]";
            using JsonDocument document = JsonDocument.Parse(data);
            var commit = new { type = "Commit", revision = header.Value.GetProperty("revision").GetUInt32(), baseRevision = header.Value.GetProperty("baseRevision").GetUInt32(), commands = document.RootElement };
            last = JsonSerializer.SerializeToElement(commit); header = null; chunks.Clear(); return last;
        }
        return payload;
    }
}
