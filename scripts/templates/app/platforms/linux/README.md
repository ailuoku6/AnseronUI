# Linux desktop host

The GTK 4 host is compiled from the installed AnseronUI SDK when `npm run build:linux` runs. The host loads the app Core archive for the configured first page and links the SDK's C transport.

Build on x64 Linux with CMake, a C compiler, GTK 4 development files and JSON-GLib development files. The current runtime baseline is glibc 2.34. The executable and Core manifest are written under `.verification/linux/`.

Run the app with `npm run linux`. The current host implements the initial render, text and text input, basic sizing, tap and input events. More GTK widget and system service coverage remains in progress.
