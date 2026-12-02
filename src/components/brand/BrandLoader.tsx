// Écran de chargement Aeronova (styles : public/brand-loader.css, chargé dans index.html).
// - Au démarrage, index.html l'affiche avant même que le JavaScript ne charge.
// - hideBootSplash() le retire une fois la première page prête.
// - <BrandLoader /> le réutilise dans l'application (plein écran ou intégré).

const DEBUT = typeof performance !== "undefined" ? performance.now() : 0;
const MIN_MS = 700; // laisse au moins le temps d'une rotation, sans ralentir l'ouverture

export function hideBootSplash() {
  const el = document.getElementById("brand-splash");
  if (!el || el.classList.contains("is-done")) return;
  const reste = Math.max(0, MIN_MS - (performance.now() - DEBUT));
  window.setTimeout(() => {
    el.classList.add("is-done");
    window.setTimeout(() => el.remove(), 500);
  }, reste);
}

export function BrandLoader({ inline = false, label = "Chargement" }: { inline?: boolean; label?: string }) {
  return (
    <div className={`brand-splash${inline ? " is-inline" : ""}`} role="status" aria-label={label}>
      <div className="brand-coin">
        <i className="brand-face" />
        <i className="brand-face brand-back" />
      </div>
      <i className="brand-shadow" />
      {!inline && <img className="brand-word" src="/logo-wordmark.png" alt="Aeronova" />}
      <i className="brand-bar" />
    </div>
  );
}
