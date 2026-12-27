#include <assert.h>
#include <stdio.h>
#include "anseronui_canvas_apple.h"

#define COUNT(a) (sizeof(a)/sizeof((a)[0]))

static uint32_t pixel(cairo_surface_t *surface, int x, int y) {
    cairo_surface_flush(surface);
    unsigned char *row = cairo_image_surface_get_data(surface) + y * cairo_image_surface_get_stride(surface);
    return ((uint32_t *)row)[x];
}

int main(int argc, char **argv) {
    assert(argc == 2);
    const double picture[] = {
        8,0,0,64,64,0x15304bff,
        7,0,0,8,8,
        0, 1,12,12, 2,52,12, 2,52,52, 2,12,52, 3,
        4,0x50e3b0ff, 5,0xff0000ff,4,
        0, 1,12,60, 6,20,60,44,60,52,60, 5,0xffffffff,2,
        9,24,24,16,16,0x0000ffff,2
    };
    const double invalid[] = {5,0xff0000ff,0};
    assert(!anseronui_canvas_validate(invalid,COUNT(invalid)));
    assert(!anseronui_canvas_validate(picture,COUNT(picture)-1));
    assert(anseronui_canvas_validate(picture,COUNT(picture)));
    cairo_surface_t *surface = cairo_image_surface_create(CAIRO_FORMAT_ARGB32,64,64);
    CGContextRef c = cairo_create(surface);
    anseronui_canvas_paint(c,picture,COUNT(picture));
    assert(cairo_status(c) == CAIRO_STATUS_SUCCESS);
    assert(cairo_surface_write_to_png(surface,argv[1]) == CAIRO_STATUS_SUCCESS);
    // Cairo ARGB32 pixels use native byte order. Sample away from antialiased edges.
    assert(pixel(surface,4,4) == 0);
    assert(pixel(surface,60,4) == 0xff15304b);
    assert(pixel(surface,32,32) == 0xff50e3b0);
    assert(pixel(surface,12,32) == 0xffff0000);
    assert(pixel(surface,32,60) == 0xffffffff);
    assert(pixel(surface,24,32) == 0xff0000ff);
    cairo_destroy(c);
    cairo_surface_destroy(surface);
    puts("PASS shared Apple Canvas commands via Cairo: clear, color, path reuse, curve, stroke");
}
