#include "anseronui_transport.h"

int main(void) {
  AnseronUIContext *context = anseronui_open();
  if (context == 0) return 1;
  if (*anseronui_error(context) != '\0') return 2;
  return anseronui_close(context) ? 0 : 3;
}
