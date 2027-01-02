#include <gtk/gtk.h>
#include <json-glib/json-glib.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "anseronui_transport.h"
#include "commit-buffer.h"
#include <math.h>

typedef struct {
  GtkApplication *app;
  GtkWindow *window;
  GtkWidget *root;
  AnseronUIContext *core;
  const char *build_id;
  const char *page;
  GHashTable *nodes;
  guint32 input_sequence;
  guint32 output_sequence;
  guint32 revision;
  guint32 commits;
  gboolean smoke_click_sent;
  gboolean applying;
  gboolean ready;
  CommitBuffer buffer;
  int status;
  GHashTable *requests;
} Host;

static JsonObject *object_at(JsonNode *node) {
  return node && JSON_NODE_HOLDS_OBJECT(node) ? json_node_get_object(node) : NULL;
}
static const char *string_at(JsonObject *object, const char *name, const char *fallback) {
  JsonNode *node = object ? json_object_get_member(object, name) : NULL;
  return node && JSON_NODE_HOLDS_VALUE(node) && json_node_get_value_type(node) == G_TYPE_STRING
    ? json_node_get_string(node) : fallback;
}
static guint32 uint_at(JsonObject *object, const char *name, guint32 fallback) {
  JsonNode *node = object ? json_object_get_member(object, name) : NULL;
  return node && JSON_NODE_HOLDS_VALUE(node) ? (guint32)json_node_get_int(node) : fallback;
}
static double number_at(JsonObject *object, const char *name, double fallback) {
  JsonNode *node = object ? json_object_get_member(object, name) : NULL;
  if (!node || !JSON_NODE_HOLDS_VALUE(node)) return fallback;
  GType type = json_node_get_value_type(node);
  return type == G_TYPE_DOUBLE ? json_node_get_double(node) :
    (type == G_TYPE_INT64 ? (double)json_node_get_int(node) : fallback);
}
static char *encode(JsonBuilder *builder) {
  JsonGenerator *generator = json_generator_new();
  JsonNode *root = json_builder_get_root(builder);
  json_generator_set_root(generator, root);
  char *data = json_generator_to_data(generator, NULL);
  json_node_free(root); g_object_unref(generator); g_object_unref(builder);
  return data;
}
static gboolean post(Host *host, JsonBuilder *payload) {
  JsonBuilder *builder = json_builder_new();
  json_builder_begin_object(builder);
  json_builder_set_member_name(builder, "protocolMajor"); json_builder_add_int_value(builder, 2);
  json_builder_set_member_name(builder, "protocolMinor"); json_builder_add_int_value(builder, 0);
  json_builder_set_member_name(builder, "bundleBuildId"); json_builder_add_string_value(builder, host->build_id);
  json_builder_set_member_name(builder, "runtimeEpoch"); json_builder_add_int_value(builder, 1);
  json_builder_set_member_name(builder, "surfaceId"); json_builder_add_int_value(builder, 1);
  json_builder_set_member_name(builder, "surfaceGeneration"); json_builder_add_int_value(builder, 1);
  json_builder_set_member_name(builder, "sequence"); json_builder_add_int_value(builder, ++host->input_sequence);
  json_builder_set_member_name(builder, "ackSequence"); json_builder_add_int_value(builder, host->output_sequence);
  json_builder_set_member_name(builder, "payload");
  JsonNode *node = json_builder_get_root(payload); json_builder_add_value(builder, node); g_object_unref(payload);
  json_builder_end_object(builder);
  char *data = encode(builder);
  int ok = anseronui_post(host->core, (const uint8_t *)data, strlen(data));
  g_free(data);
  if (!ok) g_error("Core post failed: %s", anseronui_error(host->core));
  return ok != 0;
}
static void event(Host *host, const char *type, guint32 id, guint32 revision, const char *value, guint32 input_revision) {
  JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
  json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, type);
  json_builder_set_member_name(b, "nodeId"); json_builder_add_int_value(b, id);
  json_builder_set_member_name(b, "revision"); json_builder_add_int_value(b, revision);
  if (value) { json_builder_set_member_name(b, "value"); json_builder_add_string_value(b, value); }
  if (input_revision) { json_builder_set_member_name(b, "inputRevision"); json_builder_add_int_value(b, input_revision); }
  json_builder_end_object(b); post(host, b);
}
static void clicked(GtkGestureClick *gesture, int presses, double x, double y, gpointer data) {
  (void)gesture; (void)presses; (void)x; (void)y;
  guint32 id = GPOINTER_TO_UINT(g_object_get_data(G_OBJECT(gesture), "anseronui-node-id"));
  GtkWidget *widget = GTK_WIDGET(gtk_event_controller_get_widget(GTK_EVENT_CONTROLLER(gesture)));
  if (g_object_get_data(G_OBJECT(widget), "anseronui-tap-enabled")) event(data, "Tap", id, ((Host *)data)->revision, NULL, 0);
}
static void input_changed(GtkEditable *editable, gpointer data) {
  if (((Host *)data)->applying) return;
  GtkWidget *widget = GTK_WIDGET(editable);
  guint32 id = GPOINTER_TO_UINT(g_object_get_data(G_OBJECT(widget), "anseronui-node-id"));
  guint32 input_revision = GPOINTER_TO_UINT(g_object_get_data(G_OBJECT(widget), "anseronui-input-revision")) + 1;
  g_object_set_data(G_OBJECT(widget), "anseronui-input-revision", GUINT_TO_POINTER(input_revision));
  event(data, "InputChange", id, ((Host *)data)->revision, gtk_editable_get_text(editable), input_revision);
}
static GtkWidget *create_widget(const char *kind) {
  if (g_strcmp0(kind, "Text") == 0 || g_strcmp0(kind, "RichText") == 0) return gtk_label_new("");
  if (g_strcmp0(kind, "TextInput") == 0) return gtk_entry_new();
  if (g_strcmp0(kind, "ScrollView") == 0) {
    GtkWidget *scroll = gtk_scrolled_window_new();
    gtk_scrolled_window_set_child(GTK_SCROLLED_WINDOW(scroll), gtk_fixed_new());
    return scroll;
  }
  if (g_strcmp0(kind, "View") == 0) return gtk_fixed_new();
  return NULL;
}
static GtkWidget *child_container(GtkWidget *parent) {
  if (GTK_IS_FIXED(parent)) return parent;
  if (GTK_IS_SCROLLED_WINDOW(parent)) {
    GtkWidget *child = gtk_scrolled_window_get_child(GTK_SCROLLED_WINDOW(parent));
    if (child && GTK_IS_VIEWPORT(child)) child = gtk_viewport_get_child(GTK_VIEWPORT(child));
    return child && GTK_IS_FIXED(child) ? child : NULL;
  }
  return NULL;
}
static void render_props(Host *host, GtkWidget *widget, JsonObject *props) {
  host->applying = TRUE;
  if (GTK_IS_LABEL(widget)) {
    gtk_label_set_text(GTK_LABEL(widget), string_at(props, "text", ""));
    gtk_label_set_wrap(GTK_LABEL(widget), TRUE);
    gtk_label_set_xalign(GTK_LABEL(widget), 0);
  }
  if (GTK_IS_EDITABLE(widget)) {
    const char *value = string_at(props, "value", "");
    if (g_strcmp0(value, gtk_editable_get_text(GTK_EDITABLE(widget))) != 0) gtk_editable_set_text(GTK_EDITABLE(widget), value);
    gtk_entry_set_placeholder_text(GTK_ENTRY(widget), string_at(props, "placeholder", ""));
  }
  JsonNode *disabled = json_object_get_member(props, "disabled");
  gtk_widget_set_sensitive(widget, !disabled || !json_node_get_boolean(disabled));
  gtk_widget_set_opacity(widget, number_at(props, "opacity", 1));
  JsonNode *hidden = json_object_get_member(props, "hidden");
  gtk_widget_set_visible(widget, !hidden || !json_node_get_boolean(hidden));
  host->applying = FALSE;
}
static void update_props(Host *host, GtkWidget *widget, JsonObject *command, gboolean patch) {
  JsonObject *old = g_object_get_data(G_OBJECT(widget), "anseronui-props");
  JsonObject *props = patch && old ? json_object_ref(old) : json_object_new();
  JsonObject *set = object_at(json_object_get_member(command, patch ? "set" : "props"));
  if (set) {
    GList *names = json_object_get_members(set);
    for (GList *item = names; item; item = item->next) json_object_set_member(props, item->data, json_node_copy(json_object_get_member(set, item->data)));
    g_list_free(names);
  }
  if (patch && json_object_has_member(command, "unset")) {
    JsonArray *unset = json_object_get_array_member(command, "unset");
    for (guint i = 0; i < json_array_get_length(unset); i++) json_object_remove_member(props, json_array_get_string_element(unset, i));
  }
  render_props(host, widget, props);
  g_object_set_data_full(G_OBJECT(widget), "anseronui-props", props, (GDestroyNotify)json_object_unref);
}
static void remove_node(Host *host, guint32 id) {
  GtkWidget *widget = g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(id));
  if (!widget) return;
  GArray *children = g_array_new(FALSE, FALSE, sizeof(guint32));
  GHashTableIter iterator; gpointer key, value;
  g_hash_table_iter_init(&iterator, host->nodes);
  while (g_hash_table_iter_next(&iterator, &key, &value)) {
    if (value != widget && gtk_widget_is_ancestor(value, widget)) { guint32 child = GPOINTER_TO_UINT(key); g_array_append_val(children, child); }
  }
  GtkWidget *parent = gtk_widget_get_parent(widget);
  if (parent) gtk_fixed_remove(GTK_FIXED(parent), widget);
  for (guint i = 0; i < children->len; i++) g_hash_table_remove(host->nodes, GUINT_TO_POINTER(g_array_index(children, guint32, i)));
  g_array_unref(children); g_hash_table_remove(host->nodes, GUINT_TO_POINTER(id));
}
static gboolean apply_commit(Host *host, JsonObject *payload) {
  guint32 revision = uint_at(payload, "revision", 0);
  JsonArray *commands = json_object_get_array_member(payload, "commands");
  if (!commands || revision < host->revision) return FALSE;
  if (revision == host->revision) return TRUE;
  for (guint i = 0; i < json_array_get_length(commands); i++) {
    JsonObject *command = object_at(json_array_get_element(commands, i));
    const char *type = string_at(command, "type", "");
    guint32 id = uint_at(command, "nodeId", 0);
    if (g_strcmp0(type, "CreateNode") == 0) {
      GtkWidget *widget = create_widget(string_at(command, "kind", ""));
      if (!widget) g_error("Unsupported GTK node kind: %s", string_at(command, "kind", ""));
      g_object_ref_sink(widget);
      g_object_set_data(G_OBJECT(widget), "anseronui-node-id", GUINT_TO_POINTER(id));
      g_object_set_data(G_OBJECT(widget), "anseronui-revision", GUINT_TO_POINTER(revision));
      g_hash_table_insert(host->nodes, GUINT_TO_POINTER(id), widget);
      gtk_fixed_put(GTK_FIXED(host->root), widget, 0, 0);
      GtkGesture *click = gtk_gesture_click_new();
      g_object_set_data(G_OBJECT(click), "anseronui-node-id", GUINT_TO_POINTER(id));
      g_signal_connect(click, "released", G_CALLBACK(clicked), host);
      gtk_widget_add_controller(widget, GTK_EVENT_CONTROLLER(click));
      if (GTK_IS_EDITABLE(widget)) g_signal_connect(widget, "changed", G_CALLBACK(input_changed), host);
    } else if (g_strcmp0(type, "SetProps") == 0 || g_strcmp0(type, "PatchProps") == 0) {
      GtkWidget *widget = g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(id));
      if (widget) update_props(host, widget, command, g_str_equal(type, "PatchProps"));
    } else if (g_strcmp0(type, "SetFrame") == 0) {
      JsonObject *frame = object_at(json_object_get_member(command, "frame"));
      GtkWidget *widget = g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(id));
      if (frame && widget) {
        double x = number_at(frame, "x", 0), y = number_at(frame, "y", 0);
        int width = (int)number_at(frame, "width", 0), height = (int)number_at(frame, "height", 0);
        GtkWidget *parent = child_container(gtk_widget_get_parent(widget));
        if (parent) gtk_fixed_move(GTK_FIXED(parent), widget, x, y);
        double *position = g_new(double, 2); position[0] = x; position[1] = y;
        g_object_set_data_full(G_OBJECT(widget), "anseronui-position", position, g_free);
        gtk_widget_set_size_request(widget, width, height);
      }
    } else if (g_strcmp0(type, "BindEvent") == 0) {
      GtkWidget *widget = g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(id));
      if (widget && g_strcmp0(string_at(command, "event", ""), "tap") == 0) {
        JsonNode *enabled = json_object_get_member(command, "enabled");
        g_object_set_data(G_OBJECT(widget), "anseronui-tap-enabled", enabled && json_node_get_boolean(enabled) ? GINT_TO_POINTER(1) : NULL);
      }
    } else if (g_strcmp0(type, "InsertChild") == 0 || g_strcmp0(type, "MoveChild") == 0) {
      GtkWidget *widget = g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(id));
      guint32 parent_id = uint_at(command, "parentId", 0);
      GtkWidget *parent_node = parent_id == 0 ? host->root : g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(parent_id));
      GtkWidget *parent = parent_node ? child_container(parent_node) : NULL;
      if (widget && parent && gtk_widget_get_parent(widget) != parent) {
        GtkWidget *old_parent = child_container(gtk_widget_get_parent(widget));
        if (old_parent) gtk_fixed_remove(GTK_FIXED(old_parent), widget);
        double *position = g_object_get_data(G_OBJECT(widget), "anseronui-position");
        gtk_fixed_put(GTK_FIXED(parent), widget, position ? position[0] : 0, position ? position[1] : 0);
        if (position) gtk_fixed_move(GTK_FIXED(parent), widget, position[0], position[1]);
      }
    } else if (g_strcmp0(type, "DetachChild") == 0) {
      GtkWidget *widget = g_hash_table_lookup(host->nodes, GUINT_TO_POINTER(id));
      GtkWidget *parent = widget ? child_container(gtk_widget_get_parent(widget)) : NULL;
      if (parent) gtk_fixed_remove(GTK_FIXED(parent), widget);
    } else if (g_strcmp0(type, "RemoveNode") == 0) {
      remove_node(host, id);
    }
  }
  host->revision = revision;
  host->commits++;
  g_print("GTK_RENDERER_COMMIT revision=%u nodes=%u\n", revision, g_hash_table_size(host->nodes));
  return TRUE;
}
static gboolean smoke_quit(gpointer data) {
  Host *host = data;
  g_application_quit(G_APPLICATION(host->app));
  return G_SOURCE_REMOVE;
}

typedef struct { Host *host; guint32 id; guint source; } TimerRequest;
static void cancel_timer(gpointer value) {
  TimerRequest *request = value;
  if (request->source) g_source_remove(request->source);
  g_free(request);
}
static gboolean complete_timer(gpointer value) {
  TimerRequest *request = value; Host *host = request->host;
  request->source = 0;
  JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
  json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "ModuleResult");
  json_builder_set_member_name(b, "requestId"); json_builder_add_int_value(b, request->id);
  json_builder_set_member_name(b, "ok"); json_builder_add_boolean_value(b, TRUE);
  json_builder_set_member_name(b, "value"); json_builder_add_string_value(b, "");
  json_builder_end_object(b); post(host, b);
  g_hash_table_remove(host->requests, GUINT_TO_POINTER(request->id));
  return G_SOURCE_REMOVE;
}
static gboolean tick(gpointer data) {
  Host *host = data;
  for (int i = 0; i < 16; i++) {
    uint8_t *bytes = NULL; size_t length = 0;
    if (!anseronui_step(host->core, &bytes, &length)) return G_SOURCE_CONTINUE;
    JsonParser *parser = json_parser_new(); GError *error = NULL;
    gboolean parsed = json_parser_load_from_data(parser, (const char *)bytes, (gssize)length, &error);
    anseronui_free(bytes);
    if (!parsed) { g_clear_error(&error); g_object_unref(parser); continue; }
    JsonNode *root = json_parser_get_root(parser);
    if (!JSON_NODE_HOLDS_ARRAY(root)) { g_object_unref(parser); continue; }
    JsonArray *batch = json_node_get_array(root);
    for (guint message = 0; message < json_array_get_length(batch); message++) {
    JsonObject *envelope = object_at(json_array_get_element(batch, message));
    JsonObject *payload = object_at(envelope ? json_object_get_member(envelope, "payload") : NULL);
    if (!payload) continue;
    if (uint_at(envelope, "protocolMajor", 0) != 2 || g_strcmp0(string_at(envelope, "bundleBuildId", ""), host->build_id) != 0) g_error("Core protocol identity mismatch");
    JsonObject *complete = cb_accept(&host->buffer, payload, &error);
    if (error) g_error("Invalid commit: %s", error->message);
    if (!complete) continue;
    payload = complete;
    const char *type = string_at(payload, "type", "");
    host->output_sequence = uint_at(envelope, "sequence", host->output_sequence);
    if (g_strcmp0(type, "Ready") == 0 && !host->ready) {
      host->ready = TRUE;
      JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
      json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "CreateSurface");
      json_builder_set_member_name(b, "page"); json_builder_add_string_value(b, host->page);
      json_builder_set_member_name(b, "width"); json_builder_add_int_value(b, 800);
      json_builder_set_member_name(b, "height"); json_builder_add_int_value(b, 600);
      json_builder_set_member_name(b, "visible"); json_builder_add_boolean_value(b, TRUE);
      json_builder_end_object(b); post(host, b);
    } else if (g_strcmp0(type, "Commit") == 0) {
      guint32 revision = uint_at(payload, "revision", 0);
      if (apply_commit(host, payload)) {
        JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
        json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "CommitAck");
        json_builder_set_member_name(b, "revision"); json_builder_add_int_value(b, revision);
        json_builder_end_object(b); post(host, b);
        if (g_getenv("ANSERONUI_SMOKE_EXIT") && host->commits == 1 && !host->smoke_click_sent) {
          GHashTableIter iterator; gpointer value;
          g_hash_table_iter_init(&iterator, host->nodes);
          while (g_hash_table_iter_next(&iterator, NULL, &value)) {
            if (g_object_get_data(G_OBJECT(value), "anseronui-tap-enabled")) {
              host->smoke_click_sent = TRUE;
              event(host, "Tap", GPOINTER_TO_UINT(g_object_get_data(G_OBJECT(value), "anseronui-node-id")), revision, NULL, 0);
              break;
            }
          }
        }
        if (g_getenv("ANSERONUI_SMOKE_EXIT") && host->commits >= 2) g_timeout_add(75, smoke_quit, host);
      }
    } else if (g_strcmp0(type, "ResetSurface") == 0) {
      while (g_hash_table_size(host->nodes)) {
        GHashTableIter it; gpointer key;
        g_hash_table_iter_init(&it, host->nodes); g_hash_table_iter_next(&it, &key, NULL);
        remove_node(host, GPOINTER_TO_UINT(key));
      }
      host->revision = 0;
      cb_reset(&host->buffer, uint_at(payload, "rejectedThroughTransactionId", 0));
      JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
      json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "ResetAck");
      json_builder_set_member_name(b, "resetToken"); json_builder_add_int_value(b, uint_at(payload, "resetToken", 0));
      json_builder_end_object(b); post(host, b);
    } else if (g_strcmp0(type, "Diagnostic") == 0) {
      g_error("Core diagnostic %s: %s", string_at(payload, "code", ""), string_at(payload, "message", ""));
    } else if (g_strcmp0(type, "InvokeModule") == 0) {
      guint32 request_id = uint_at(payload, "requestId", 0);
      if (g_strcmp0(string_at(payload, "module", ""), "timer") == 0 && g_strcmp0(string_at(payload, "method", ""), "sleep") == 0) {
        char *end = NULL;
        gint64 milliseconds = g_ascii_strtoll(string_at(payload, "argument", "0"), &end, 10);
        if (!end || *end || milliseconds < 0 || milliseconds > G_MAXINT32) g_error("Invalid timer delay");
        TimerRequest *request = g_new0(TimerRequest, 1); request->host = host; request->id = request_id;
        request->source = g_timeout_add((guint)milliseconds, complete_timer, request);
        g_hash_table_insert(host->requests, GUINT_TO_POINTER(request_id), request);
      } else {
        JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
        json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "ModuleResult");
        json_builder_set_member_name(b, "requestId"); json_builder_add_int_value(b, request_id);
        json_builder_set_member_name(b, "ok"); json_builder_add_boolean_value(b, FALSE);
        json_builder_set_member_name(b, "value"); json_builder_add_string_value(b, "NOT_SUPPORTED");
        json_builder_end_object(b); post(host, b);
      }
    } else if (g_strcmp0(type, "CancelRequest") == 0) {
      g_hash_table_remove(host->requests, GUINT_TO_POINTER(uint_at(payload, "requestId", 0)));
    } else if (g_strcmp0(type, "MeasureRequest") == 0) {
      guint32 request_id = uint_at(payload, "requestId", 0);
      guint32 node_id = uint_at(payload, "nodeId", 0);
      const char *text = string_at(payload, "text", "");
      double font_size = number_at(payload, "fontSize", 16);
      double max_width = number_at(payload, "maxWidth", 0);
      PangoLayout *layout = gtk_widget_create_pango_layout(host->root, text);
      PangoFontDescription *font = pango_font_description_new();
      pango_font_description_set_family(font, "Sans");
      pango_font_description_set_absolute_size(font, font_size * PANGO_SCALE);
      pango_layout_set_font_description(layout, font);
      if (max_width > 0) { pango_layout_set_width(layout, (int)(max_width * PANGO_SCALE)); pango_layout_set_wrap(layout, PANGO_WRAP_WORD_CHAR); }
      int width = 0, height = 0; pango_layout_get_pixel_size(layout, &width, &height);
      PangoRectangle logical = {0}; pango_layout_get_extents(layout, NULL, &logical);
      JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
      json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "MeasureResult");
      json_builder_set_member_name(b, "requestId"); json_builder_add_int_value(b, request_id);
      json_builder_set_member_name(b, "nodeId"); json_builder_add_int_value(b, node_id);
      json_builder_set_member_name(b, "width"); json_builder_add_double_value(b, width);
      json_builder_set_member_name(b, "height"); json_builder_add_double_value(b, height);
      json_builder_set_member_name(b, "baseline"); json_builder_add_double_value(b, (double)pango_layout_get_baseline(layout) / PANGO_SCALE);
      json_builder_end_object(b); post(host, b);
      (void)logical;
      pango_font_description_free(font); g_object_unref(layout);
    }
    json_object_unref(complete);
    }
    g_object_unref(parser);
  }
  return G_SOURCE_CONTINUE;
}
static void activate(GtkApplication *app, gpointer data) {
  Host *host = data;
  host->window = GTK_WINDOW(gtk_application_window_new(app));
  gtk_window_set_title(host->window, host->build_id);
  gtk_window_set_default_size(host->window, 800, 600);
  host->root = gtk_fixed_new(); gtk_window_set_child(host->window, host->root);
  host->nodes = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, g_object_unref);
  host->requests = g_hash_table_new_full(g_direct_hash, g_direct_equal, NULL, cancel_timer);
  host->core = anseronui_open();
  if (!host->core || *anseronui_error(host->core)) { g_application_quit(G_APPLICATION(app)); return; }
  JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
  json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "Handshake");
  json_builder_set_member_name(b, "capabilities"); json_builder_begin_array(b);
  const char *capabilities[] = {"patchProps", "detachChild", "commitChunks", "resetSurface", "inputRevision"};
  for (guint i = 0; i < G_N_ELEMENTS(capabilities); i++) json_builder_add_string_value(b, capabilities[i]);
  json_builder_end_array(b);
  json_builder_set_member_name(b, "limits"); json_builder_begin_object(b);
  json_builder_set_member_name(b, "messageBytes"); json_builder_add_int_value(b, 1048576);
  json_builder_set_member_name(b, "transactionBytes"); json_builder_add_int_value(b, 16777216);
  json_builder_set_member_name(b, "commandsPerMessage"); json_builder_add_int_value(b, 4096);
  json_builder_set_member_name(b, "commandsPerTransaction"); json_builder_add_int_value(b, 65536);
  json_builder_end_object(b);
  json_builder_set_member_name(b, "requiredNodes"); json_builder_begin_array(b);
  const char *nodes[] = {"View", "Text", "RichText", "TextInput", "ScrollView"};
  for (guint i = 0; i < G_N_ELEMENTS(nodes); i++) json_builder_add_string_value(b, nodes[i]);
  json_builder_end_array(b); json_builder_end_object(b); post(host, b);
  g_timeout_add(1, tick, host);
  gtk_window_present(host->window);
}
int main(int argc, char **argv) {
  if (argc < 4) { fprintf(stderr, "usage: anseronui-linux-host BUILD_ID PAGE APPLICATION_ID\n"); return 2; }
  Host host = {.build_id = argv[1], .page = argv[2]};
  host.app = gtk_application_new(argv[3], G_APPLICATION_DEFAULT_FLAGS);
  g_signal_connect(host.app, "activate", G_CALLBACK(activate), &host);
  int status = g_application_run(G_APPLICATION(host.app), 1, argv);
  if (host.requests) g_hash_table_unref(host.requests);
  if (host.core) {
    JsonBuilder *b = json_builder_new(); json_builder_begin_object(b);
    json_builder_set_member_name(b, "type"); json_builder_add_string_value(b, "DestroySurface");
    json_builder_end_object(b); post(&host, b);
    if (!anseronui_close(host.core)) status = 1;
  }
  cb_reset(&host.buffer, 0);
  if (host.nodes) g_hash_table_unref(host.nodes);
  g_object_unref(host.app);
  return status;
}
