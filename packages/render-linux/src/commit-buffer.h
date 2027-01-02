#ifndef ANSERONUI_COMMIT_BUFFER_H
#define ANSERONUI_COMMIT_BUFFER_H
#include <json-glib/json-glib.h>
#include <string.h>
typedef struct {
  JsonObject *header;
  JsonObject *last;
  GPtrArray *chunks;
  guint32 through;
  guint count;
  gsize bytes;
} CommitBuffer;
static guint32 cb_uint(JsonObject *object, const char *key) {
  return json_object_has_member(object, key) ? (guint32)json_object_get_int_member(object, key) : 0;
}
static void cb_clear_pending(CommitBuffer *buffer) {
  g_clear_pointer(&buffer->header, json_object_unref);
  g_clear_pointer(&buffer->chunks, g_ptr_array_unref);
  buffer->count = 0; buffer->bytes = 0;
}
static void cb_reset(CommitBuffer *buffer, guint32 through) {
  cb_clear_pending(buffer);
  g_clear_pointer(&buffer->last, json_object_unref);
  buffer->through = MAX(buffer->through, through);
}
static JsonObject *cb_failure(GError **error, const char *message) {
  g_set_error_literal(error, g_quark_from_static_string("anseronui-commit"), 1, message);
  return NULL;
}
/* Returned objects are owned by the caller. NULL without an error means pending. */
static JsonObject *cb_accept(CommitBuffer *buffer, JsonObject *payload, GError **error) {
  const char *type = json_object_get_string_member(payload, "type");
  if (g_str_equal(type, "CommitBegin")) {
    guint32 id = cb_uint(payload, "transactionId"), chunks = cb_uint(payload, "chunkCount");
    guint32 count = cb_uint(payload, "commandCount"), bytes = cb_uint(payload, "totalBytes");
    if (id <= buffer->through || chunks == 0 || chunks > 65536 || count > 65536 || bytes < 2 || bytes > 16777216)
      return cb_failure(error, "INVALID_COMMIT_BEGIN");
    if (buffer->header) {
      const char *fields[] = {"transactionId", "revision", "baseRevision", "chunkCount", "commandCount", "totalBytes"};
      for (guint i = 0; i < G_N_ELEMENTS(fields); i++)
        if (cb_uint(buffer->header, fields[i]) != cb_uint(payload, fields[i])) return cb_failure(error, "CONFLICTING_COMMIT_BEGIN");
      return NULL;
    }
    buffer->header = json_object_ref(payload);
    buffer->chunks = g_ptr_array_new_with_free_func(g_free);
    g_ptr_array_set_size(buffer->chunks, chunks);
    return NULL;
  }
  if (g_str_equal(type, "CommitChunk")) {
    guint32 index = cb_uint(payload, "index");
    if (!buffer->header || cb_uint(payload, "transactionId") != cb_uint(buffer->header, "transactionId") || index >= buffer->chunks->len)
      return cb_failure(error, "INVALID_COMMIT_CHUNK");
    const char *data = json_object_get_string_member(payload, "data");
    if (!data || strlen(data) > 1048576 || strlen(data) < 2) return cb_failure(error, "INVALID_COMMIT_DATA");
    if (g_ptr_array_index(buffer->chunks, index)) {
      if (!g_str_equal(data, g_ptr_array_index(buffer->chunks, index))) return cb_failure(error, "CONFLICTING_COMMIT_CHUNK");
      return NULL;
    }
    JsonParser *parser = json_parser_new();
    gboolean valid = json_parser_load_from_data(parser, data, -1, error);
    JsonNode *root = valid ? json_parser_get_root(parser) : NULL;
    if (!root || !JSON_NODE_HOLDS_ARRAY(root)) {
      g_object_unref(parser);
      if (!*error) cb_failure(error, "INVALID_COMMIT_COMMANDS");
      return NULL;
    }
    guint count = json_array_get_length(json_node_get_array(root));
    g_object_unref(parser);
    if (count > 4096) return cb_failure(error, "COMMIT_COMMAND_LIMIT");
    buffer->count += count; buffer->bytes += strlen(data) - 2 + (count ? 1 : 0);
    if (buffer->count > cb_uint(buffer->header, "commandCount") || buffer->bytes > cb_uint(buffer->header, "totalBytes"))
      return cb_failure(error, "COMMIT_BUFFER_LIMIT");
    g_ptr_array_index(buffer->chunks, index) = g_strdup(data);
    return NULL;
  }
  if (g_str_equal(type, "CommitEnd")) {
    if (!buffer->header && buffer->last && cb_uint(buffer->last, "revision") == cb_uint(payload, "transactionId")) return json_object_ref(buffer->last);
    if (!buffer->header || cb_uint(payload, "transactionId") != cb_uint(buffer->header, "transactionId") || buffer->count != cb_uint(buffer->header, "commandCount") || buffer->bytes + 1 != cb_uint(buffer->header, "totalBytes"))
      return cb_failure(error, "INCOMPLETE_COMMIT");
    GString *text = g_string_new("[");
    for (guint i = 0; i < buffer->chunks->len; i++) {
      const char *data = g_ptr_array_index(buffer->chunks, i);
      if (!data) { g_string_free(text, TRUE); return cb_failure(error, "MISSING_COMMIT_CHUNK"); }
      if (strlen(data) > 2) {
        if (text->len > 1) g_string_append_c(text, ',');
        g_string_append_len(text, data + 1, strlen(data) - 2);
      }
    }
    g_string_append_c(text, ']');
    JsonParser *parser = json_parser_new();
    if (!json_parser_load_from_data(parser, text->str, text->len, error)) { g_string_free(text, TRUE); g_object_unref(parser); return NULL; }
    g_string_free(text, TRUE);
    JsonObject *result = json_object_new();
    json_object_set_string_member(result, "type", "Commit");
    json_object_set_int_member(result, "revision", cb_uint(buffer->header, "revision"));
    json_object_set_int_member(result, "baseRevision", cb_uint(buffer->header, "baseRevision"));
    json_object_set_member(result, "commands", json_node_copy(json_parser_get_root(parser)));
    g_object_unref(parser); cb_clear_pending(buffer);
    g_clear_pointer(&buffer->last, json_object_unref); buffer->last = json_object_ref(result);
    return result;
  }
  return json_object_ref(payload);
}
#endif
