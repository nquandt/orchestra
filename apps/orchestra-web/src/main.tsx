import { StrictMode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import "./index.css";
import { clearReloadQuery } from "@orchestra/ui-session/lib/app-reload.ts";
import { App } from "./app.tsx";
import { createQueryClient } from "./query-client.ts";
clearReloadQuery(location, history);

// One client for the whole app: every page and the sidebar read the same cache.
const queryClient = createQueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
