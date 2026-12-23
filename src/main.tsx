import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Shared styles first, so component styles can refine them.
import "./styles.css";
import App from "./App";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
