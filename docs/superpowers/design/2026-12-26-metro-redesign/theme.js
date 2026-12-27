const R = document.documentElement, set = t => { R.dataset.theme = t; document.querySelectorAll("#mock a").forEach(a => a.hash = t); history.replaceState(null, "", "#" + t); };
set(location.hash === "#dark" ? "dark" : "light");
document.getElementById("th").onclick = () => set(R.dataset.theme === "dark" ? "light" : "dark");
