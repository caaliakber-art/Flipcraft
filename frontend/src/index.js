import React from "react";
import ReactDOM from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/index.css";
import App from "@/App";

// Once the site has the firm's own address (REACT_APP_SITE_URL, set on the day of the move), links to
// the old one carry on to the same page there, so nobody ends up signed in at two addresses.
const SITE = (process.env.REACT_APP_SITE_URL || "").replace(/\/$/, "");
const moved = SITE && window.location.hostname === "flipcraft.onrender.com" && new URL(SITE).hostname !== window.location.hostname;
if (moved) window.location.replace(SITE + window.location.pathname + window.location.search + window.location.hash);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
  },
});

const root = ReactDOM.createRoot(document.getElementById("root"));
if (!moved) root.render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </React.StrictMode>,
);
