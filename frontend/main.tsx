import { createRoot } from "react-dom/client";
import { App } from "./app";
import "./styles.css";
import { isMacOS } from "./lib/platform";

document.documentElement.dataset.platform = isMacOS() ? "macos" : "other";
createRoot(document.getElementById("root")!).render(<App />);
