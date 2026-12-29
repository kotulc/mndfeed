const next = new URLSearchParams(location.search).get("next") ?? "/";
document.getElementById("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const r = await fetch("/-/api/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: document.getElementById("key").value }) });
  if (!r.ok) { document.getElementById("said").textContent = (await r.json().catch(() => ({}))).error ?? "No answer"; return; }
  // Only ever a page of this address
  const to = new URL(next, location.origin);
  location.href = to.origin === location.origin ? to.href : "/";
});
