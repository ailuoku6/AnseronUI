import Foundation

// Compile this same executable against each renderer's production Swift types.
@main enum ProtocolTests {
    static func reject(_ body: () throws -> Void) throws {
        do {
            try body()
            fatalError("Invalid render transaction accepted")
        } catch RenderError.invalidCommand, RenderError.invalidCommit {}
    }

    static func main() throws {
        let buffer = RenderCommitBuffer()
        let tree = RenderTopology()
        let first = #"[{"type":"CreateNode","nodeId":1,"kind":"View"},{"type":"InsertChild","nodeId":1,"parentId":0,"index":0},{"type":"CreateNode","nodeId":2,"kind":"Text"}]"#
        let second = ##"[{"type":"SetProps","nodeId":2,"props":{"text":"计数 0","color":"#113355","dmColor":"#ffffff","fontSize":16}},{"type":"SetFrame","nodeId":2,"frame":{"x":4,"y":8,"width":120,"height":32}},{"type":"InsertChild","nodeId":2,"parentId":1,"index":0}]"##
        let id: UInt32 = 1
        let header: [String: Any] = ["type":"CommitBegin", "transactionId":id, "revision":id,
            "chunkCount":2, "commandCount":6, "totalBytes":first.utf8.count + second.utf8.count - 1]
        let end: [String: Any] = ["type":"CommitEnd", "transactionId":id]
        func chunk(_ index: Int, _ data: String) throws {
            let result = try buffer.accept(["type":"CommitChunk", "transactionId":id, "index":index, "data":data])
            precondition(result == nil)
        }
        _ = try buffer.accept(header)
        try chunk(1, second)
        try chunk(1, second)
        try reject { try chunk(1, first) }
        try reject { _ = try buffer.accept(end) }
        try chunk(0, first)
        guard let result = try buffer.accept(end) else { fatalError("Missing Commit") }
        let commit = try JSONDecoder().decode(RenderCommit.self, from: JSONSerialization.data(withJSONObject:result))
        precondition(commit.revision == id && commit.commands.count == 6)
        let publish = try tree.prepare(commit.commands)
        precondition(tree.rootIds.isEmpty)
        publish()
        precondition(tree.rootIds == [1] && tree.ancestors(2) == [2,1])
        precondition(commit.commands[4].frame?.width == 120)
        print("PASS reordered chunks, UTF-8, duplicate and conflicting chunks, atomic publish")

        func decode(_ json: String) throws -> [RenderCommand] {
            try JSONDecoder().decode([RenderCommand].self, from:Data(json.utf8))
        }
        let patch = try decode(#"[{"type":"PatchProps","nodeId":2,"set":{"text":"计数 1"},"unset":["fontSize"]}]"#)
        let original = commit.commands[3].props!
        let updated = try original.patched(patch[0].set!, patch[0].unset!)
        precondition(updated.text == "计数 1" && updated.fontSize == nil)
        precondition(updated.themed(true).color == "#ffffff" && updated.themed(false).color == "#113355")
        precondition(patch[0].changedFields == ["text","fontSize"])
        try tree.prepare(patch)()
        print("PASS property patch, unset and dark appearance")

        for invalid in [
            #"{"type":"MoveChild","nodeId":1,"parentId":1,"index":0}"#,
            #"{"type":"SetFrame","nodeId":1,"frame":{"x":0,"y":0,"width":-1,"height":1}}"#,
            #"{"type":"PatchProps","nodeId":1,"set":{"value":"x"},"unset":[]}"#,
            #"{"type":"BindEvent","nodeId":1,"event":"unknown","enabled":true}"#
        ] {
            let batch = try decode("[{\"type\":\"DetachChild\",\"nodeId\":2}," + invalid + "]")
            try reject { _ = try tree.prepare(batch) }
            precondition(tree.children(1) == [2])
        }
        try tree.prepare(decode(#"[{"type":"RemoveNode","nodeId":1}]"#))()
        precondition(tree.rootIds.isEmpty && tree.ancestors(2).isEmpty)
        print("PASS invalid batches roll back, subtree removal")
    }
}
