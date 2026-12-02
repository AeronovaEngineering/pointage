import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "@tanstack/react-router";
import "@fontsource-variable/instrument-sans";
import "./styles.css";
import { getRouter } from "./router";
import { hideBootSplash } from "./components/brand/BrandLoader";

const router = getRouter();

const rootEl = document.getElementById("root")!;
createRoot(rootEl).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);

// Retire l'écran de chargement dès que la première page est prête
// (ou son squelette affiché), avec une sécurité au cas où.
const stop = router.subscribe("onResolved", () => {
  hideBootSplash();
  stop();
});
window.setTimeout(hideBootSplash, 8000);
