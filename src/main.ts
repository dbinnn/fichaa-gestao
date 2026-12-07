import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";
import { initializeAuth } from "./api";
void initializeAuth().finally(() => createApp(App).mount("#app"));
