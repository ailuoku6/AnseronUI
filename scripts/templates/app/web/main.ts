import { mountBrowserApp } from "@anseronui/render-web";
import { pages } from "virtual:anseronui-pages";
import "./style.css";
import { createPluginExtensions } from "../.anseronui/plugins/web";

mountBrowserApp(document.querySelector<HTMLElement>("#app")!, pages, createPluginExtensions);
