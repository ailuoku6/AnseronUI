#define main anseronui_host_main
#include "../src/gtk-host.c"
#undef main

static JsonObject *parse_object(const char *text) {
  JsonParser *parser = json_parser_new(); GError *error = NULL;
  g_assert_true(json_parser_load_from_data(parser, text, -1, &error));
  JsonObject *object = json_object_ref(json_node_get_object(json_parser_get_root(parser)));
  g_object_unref(parser); return object;
}
static void apply(Host *host, const char *text) {
  JsonObject *payload = parse_object(text); g_assert_true(apply_commit(host, payload)); json_object_unref(payload);
}
int main(void) {
  gtk_init();
  Host host = {0}; host.root = gtk_fixed_new(); g_object_ref_sink(host.root);
  host.nodes = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, g_object_unref);
  apply(&host, "{\"revision\":1,\"commands\":[{\"type\":\"CreateNode\",\"nodeId\":1,\"kind\":\"View\"},{\"type\":\"CreateNode\",\"nodeId\":2,\"kind\":\"Text\"},{\"type\":\"InsertChild\",\"parentId\":1,\"nodeId\":2,\"index\":0},{\"type\":\"PatchProps\",\"nodeId\":2,\"set\":{\"text\":\"第一帧\",\"disabled\":true},\"unset\":[]},{\"type\":\"SetFrame\",\"nodeId\":2,\"frame\":{\"x\":7,\"y\":8,\"width\":123,\"height\":45}}]}");
  GtkWidget *label = g_hash_table_lookup(host.nodes, GUINT_TO_POINTER(2));
  g_assert_cmpstr(gtk_label_get_text(GTK_LABEL(label)), ==, "第一帧"); g_assert_false(gtk_widget_get_sensitive(label));
  apply(&host, "{\"revision\":2,\"commands\":[{\"type\":\"DetachChild\",\"nodeId\":2},{\"type\":\"PatchProps\",\"nodeId\":2,\"set\":{\"text\":\"更新\"},\"unset\":[\"disabled\"]},{\"type\":\"InsertChild\",\"parentId\":1,\"nodeId\":2,\"index\":0}]}");
  g_assert_true(gtk_widget_get_sensitive(label)); g_assert_cmpstr(gtk_label_get_text(GTK_LABEL(label)), ==, "更新");
  g_assert_true(gtk_widget_get_parent(label) == g_hash_table_lookup(host.nodes, GUINT_TO_POINTER(1)));
  double *stored = g_object_get_data(G_OBJECT(label), "anseronui-position");
  g_assert_nonnull(stored); g_assert_cmpfloat(stored[0], ==, 7); g_assert_cmpfloat(stored[1], ==, 8);
  apply(&host, "{\"revision\":3,\"commands\":[{\"type\":\"RemoveNode\",\"nodeId\":1}]}"); g_assert_cmpuint(g_hash_table_size(host.nodes), ==, 0);
  CommitBuffer buffer = {0}; GError *error = NULL;
  JsonObject *begin = parse_object("{\"type\":\"CommitBegin\",\"transactionId\":4,\"revision\":4,\"baseRevision\":3,\"chunkCount\":1,\"commandCount\":1,\"totalBytes\":34}");
  JsonObject *chunk = parse_object("{\"type\":\"CommitChunk\",\"transactionId\":4,\"index\":0,\"data\":\"[{\\\"type\\\":\\\"RemoveNode\\\",\\\"nodeId\\\":2}]\"}");
  const char *data = json_object_get_string_member(chunk, "data"); json_object_set_int_member(begin, "totalBytes", strlen(data));
  g_assert_null(cb_accept(&buffer, begin, &error)); g_assert_no_error(error);
  g_assert_null(cb_accept(&buffer, chunk, &error)); g_assert_no_error(error);
  g_assert_null(cb_accept(&buffer, chunk, &error)); g_assert_no_error(error);
  JsonObject *end = parse_object("{\"type\":\"CommitEnd\",\"transactionId\":4}");
  JsonObject *complete = cb_accept(&buffer, end, &error); g_assert_no_error(error); g_assert_nonnull(complete); json_object_unref(complete);
  cb_reset(&buffer, 4); g_assert_null(cb_accept(&buffer, begin, &error)); g_assert_error(error, g_quark_from_static_string("anseronui-commit"), 1); g_clear_error(&error);
  json_object_unref(begin); json_object_unref(chunk); json_object_unref(end); cb_reset(&buffer, 0);
  g_hash_table_unref(host.nodes); g_object_unref(host.root);
  g_print("GTK_RENDERER_REGRESSIONS_PASSED patch unset detach frame subtree chunks reset\n");
  return 0;
}
