#include "extensions.h"
#include <arkui/native_interface.h>
#include <algorithm>
#include <memory>
#include <stdexcept>
#include <utility>

namespace {
struct Switch {
  ArkUI_NativeNodeAPI_1* api;
  ArkUI_NodeHandle node;
  anseronui::Emit emit;
  bool value = false;

  static void receive(ArkUI_NodeEvent* event) {
    if (OH_ArkUI_NodeEvent_GetEventType(event) != NODE_TOGGLE_ON_CHANGE) return;
    auto self = static_cast<Switch*>(OH_ArkUI_NodeEvent_GetUserData(event));
    auto data = OH_ArkUI_NodeEvent_GetNodeComponentEvent(event);
    if (!self || !data) return;
    bool checked = data->data[0].i32 != 0;
    if (checked == self->value) return;
    self->value = checked;
    self->emit(checked ? R"({"name":"change","data":true})" : R"({"name":"change","data":false})");
  }

  void apply(std::string json) {
    json.erase(std::remove_if(json.begin(), json.end(), [](char c) {
      return c == ' ' || c == '\r' || c == '\n' || c == '\t';
    }), json.end());
    bool checked = json == R"({"value":true})";
    if (!checked && json != R"({"value":false})" && json != "{}") throw std::runtime_error("INVALID_SWITCH_PROPS");
    if (checked == value) return;
    ArkUI_NumberValue flag{};
    flag.i32 = checked;
    ArkUI_AttributeItem item{&flag, 1, nullptr, nullptr};
    value = checked;
    if (api->setAttribute(node, NODE_TOGGLE_VALUE, &item)) {
      value = !checked;
      throw std::runtime_error("SWITCH_UPDATE_FAILED");
    }
  }
};

__attribute__((constructor)) void installSwitch() {
  anseronui::registerComponent("Example.Switch", [](anseronui::Emit emit) {
    ArkUI_NativeNodeAPI_1* api = nullptr;
    OH_ArkUI_GetModuleInterface(ARKUI_NATIVE_NODE, ArkUI_NativeNodeAPI_1, api);
    if (!api) throw std::runtime_error("ARKUI_API_UNAVAILABLE");
    auto state = std::make_shared<Switch>();
    state->api = api;
    state->emit = std::move(emit);
    state->node = api->createNode(ARKUI_NODE_TOGGLE);
    if (!state->node) throw std::runtime_error("SWITCH_CREATE_FAILED");
    if (api->addNodeEventReceiver(state->node, Switch::receive) ||
        api->registerNodeEvent(state->node, NODE_TOGGLE_ON_CHANGE, 0, state.get())) {
      api->removeNodeEventReceiver(state->node, Switch::receive);
      api->disposeNode(state->node);
      throw std::runtime_error("SWITCH_LISTENER_FAILED");
    }
    anseronui::NativeComponent component;
    component.node = state->node;
    component.setProps = [state](const std::string& json) { state->apply(json); };
    component.invoke = [state](napi_env env, const std::string& method, const std::string&) {
      if (method != "getValue") throw std::runtime_error("UNSUPPORTED_METHOD: " + method);
      napi_value result;
      napi_get_boolean(env, state->value, &result);
      return result;
    };
    component.dispose = [state] {
      state->api->unregisterNodeEvent(state->node, NODE_TOGGLE_ON_CHANGE);
      state->api->removeNodeEventReceiver(state->node, Switch::receive);
      state->api->disposeNode(state->node);
    };
    return component;
  });
}
}
