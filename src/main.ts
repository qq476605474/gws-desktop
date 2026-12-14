import { createApp } from "vue";
import { createPinia } from "pinia";

import App from "./App.vue";
import "./styles/base.css";
import { installContextMenuGuard } from "./lib/contextMenu";
import "./styles/markdown.css";

// 桌面应用观感：空白/非交互区域不弹 WebView 的默认右键菜单（输入框保留）
installContextMenuGuard();
createApp(App).use(createPinia()).mount("#app");