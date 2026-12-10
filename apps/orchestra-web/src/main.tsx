import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { clearReloadQuery } from "@orchestra/ui-session/lib/app-reload.ts";
import { App } from "./app.tsx";
clearReloadQuery(location, history);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
