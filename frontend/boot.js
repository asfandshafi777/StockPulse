/* Tiny render-blocking script: applies the saved colour theme before first paint (no light/dark flash). */
try { var t = JSON.parse(localStorage.getItem("sp_theme")); if (t === "dark" || t === "light") document.documentElement.dataset.theme = t; } catch (e) { /* storage unavailable */ }
