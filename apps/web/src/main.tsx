import "@fontsource-variable/hanken-grotesk/wght.css";
import "./index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";

const root = document.getElementById("root");
if (root === null) throw new Error("Web root element is missing.");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
