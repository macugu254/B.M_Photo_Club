(() => {
  const intro = document.getElementById("intro");
  if (!intro) return;

  // Plays on every open and reload. The one exception is coming back from
  // Google sign-in (the address then contains ?code=), so people go straight to the gallery.
  if (/[?&]code=/.test(location.search)) { intro.remove(); return; }

  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let timer = setTimeout(finish, reduced ? 3000 : 6800);
  function finish() { clearTimeout(timer); intro.remove(); }
  intro.classList.add("run", "leaving");
  document.getElementById("intro-skip").addEventListener("click", finish);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") finish(); });
})();
