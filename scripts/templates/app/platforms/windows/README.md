# Windows desktop host

The WinUI 3 host is compiled from the installed AnseronUI SDK when `npm run build:windows` runs. Build on x64 Windows with the .NET 8 SDK and Zig. The current host uses unpackaged Windows App SDK deployment and targets Windows 10 version 2004 (build 19041) or later.

The executable and native Core DLL are written under `.verification/windows/`. Run the app with `npm run windows`.
