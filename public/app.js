"use strict";

const $ = (s) => document.querySelector(s);
const stock = {
  lire(cle, defaut) { try { return JSON.parse(localStorage.getItem(cle)) ?? defaut; } catch { return defaut; } },
  ecrire(cle, val) { try { localStorage.setItem(cle, JSON.stringify(val)); } catch {} },
};

const etat = {
  donnees: null,
  section: stock.lire("section", "Tout"),
  lieu: stock.lire("lieu", "Pour vous"),
  source: null,
  q: "",
  lus: new Set(stock.lire("lus", [])),
};

// ------------------------------------------------------------------ données

async function charger() {
  const r = await fetch("articles.json?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error("articles.json introuvable");
  etat.donnees = await r.json();
  if (etat.section !== "Tout" && !etat.donnees.sections.includes(etat.section)) etat.section = "Tout";
  if (etat.lieu !== "Pour vous" && !(etat.donnees.lieux || []).includes(etat.lieu)) etat.lieu = "Pour vous";
  rendre();
}

async function rafraichir() {
  const b = $("#rafraichir");
  b.classList.add("tourne");
  b.disabled = true;
  try {
    // le serveur local recollecte ; une version statique se contente de recharger
    await fetch("api/rafraichir", { method: "POST" }).catch(() => {});
    await charger();
  } finally {
    b.classList.remove("tourne");
    b.disabled = false;
  }
}

// ------------------------------------------------------------------ rendu

function puce(libelle, actif, auClic) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = libelle;
  b.setAttribute("aria-pressed", String(actif));
  b.addEventListener("click", auClic);
  return b;
}

function rendrePuces() {
  const d = etat.donnees;
  const sections = $("#sections");
  sections.replaceChildren(
    ...["Tout", ...d.sections].map((s) =>
      puce(s, s === etat.section, () => {
        etat.section = s;
        etat.source = null;
        if (!d.articles.some((a) => (s === "Tout" || a.section === s) && dansLieu(a))) etat.lieu = "Pour vous";
        stock.ecrire("section", s);
        stock.ecrire("lieu", etat.lieu);
        rendre();
        window.scrollTo(0, 0);
      })
    )
  );
  // lieu : un simple texte avec chevron sous le titre (select natif, liste système sur téléphone)
  const lieu = $("#lieu");
  const choix = ["Pour vous", ...(d.lieux || [])];
  if (lieu.options.length !== choix.length) {
    lieu.replaceChildren(...choix.map((l) => new Option(l, l)));
  }
  lieu.value = etat.lieu;
  $("#lieu-texte").textContent = etat.lieu;

  // garde la puce active visible quand la rangée déborde
  const active = sections.querySelector('[aria-pressed="true"]');
  if (active) {
    const g = active.offsetLeft - sections.offsetLeft, dr = g + active.offsetWidth;
    if (g < sections.scrollLeft || dr > sections.scrollLeft + sections.clientWidth)
      sections.scrollLeft = g - 16;
  }

  // sources : seulement celles qui ont des articles dans le thème et le lieu choisis
  const sources = $("#sources");
  if (etat.section === "Tout") {
    sources.replaceChildren();
    return;
  }
  const presentes = new Set(
    d.articles.filter((a) => a.section === etat.section && dansLieu(a)).map((a) => a.source)
  );
  sources.replaceChildren(
    ...d.sources
      .filter((s) => presentes.has(s.nom))
      .map((s) =>
        puce(s.nom, s.nom === etat.source, () => {
          etat.source = etat.source === s.nom ? null : s.nom;
          rendre();
        })
      )
  );
}

function dansLieu(a) {
  return etat.lieu === "Pour vous" || (a.lieux || []).includes(etat.lieu);
}

function visibles() {
  const q = etat.q.trim().toLowerCase();
  return etat.donnees.articles.filter(
    (a) =>
      (etat.section === "Tout" || a.section === etat.section) &&
      dansLieu(a) &&
      (!etat.source || a.source === etat.source) &&
      (!q || a.titre.toLowerCase().includes(q) || a.resume.toLowerCase().includes(q))
  );
}

const fmtJour = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
const fmtHeure = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });

function libelleJour(date) {
  const j = new Date(date); j.setHours(0, 0, 0, 0);
  const auj = new Date(); auj.setHours(0, 0, 0, 0);
  const ecart = Math.round((auj - j) / 86400000);
  if (ecart === 0) return "Aujourd’hui";
  if (ecart === 1) return "Hier";
  return fmtJour.format(date);
}

function quand(date) {
  const min = Math.round((Date.now() - date) / 60000);
  if (min < 1) return "à l’instant";
  if (min < 60) return `il y a ${min} min`;
  if (min < 6 * 60) return `il y a ${Math.floor(min / 60)} h`;
  return fmtHeure.format(date);
}

function carte(a) {
  const date = new Date(a.date);
  const el = document.createElement("button");
  el.type = "button";
  el.className = "carte" + (etat.lus.has(a.id) ? " lu" : "");

  const texte = document.createElement("div");
  const meta = document.createElement("p");
  meta.className = "meta";
  const src = document.createElement("span");
  src.className = "src";
  src.textContent = a.source;
  meta.append(src, " · " + quand(date));
  const h = document.createElement("h3");
  h.textContent = a.titre;
  texte.append(meta, h);
  if (a.resume) {
    const p = document.createElement("p");
    p.className = "resume";
    p.textContent = a.resume;
    texte.append(p);
  }
  el.append(texte);
  el.addEventListener("click", () => ouvrir(a));
  return el;
}

function rendre() {
  rendrePuces();
  const liste = $("#liste");
  const articles = visibles();
  if (!articles.length) {
    const p = document.createElement("p");
    p.className = "vide";
    p.textContent = etat.q ? "Aucun titre ne correspond." : "Rien pour l’instant.";
    liste.replaceChildren(p);
  } else {
    const frag = document.createDocumentFragment();
    let jourCourant = "";
    for (const a of articles) {
      const jour = libelleJour(new Date(a.date));
      if (jour !== jourCourant) {
        jourCourant = jour;
        const h = document.createElement("h2");
        h.className = "jour";
        h.textContent = jour;
        frag.append(h);
      }
      frag.append(carte(a));
    }
    liste.replaceChildren(frag);
  }
  rendrePied(articles.length);
}

function rendrePied(nb) {
  const d = etat.donnees;
  const ecartes = d.sources.reduce((n, s) => n + s.ecartes, 0);
  const pannes = d.sources.filter((s) => !s.ok);
  const pied = $("#pied");
  pied.replaceChildren(
    `${nb} articles · ${ecartes} contenus promotionnels écartés · mis à jour à ${fmtHeure.format(new Date(d.genere))}`
  );
  if (pannes.length) {
    const p = document.createElement("p");
    p.className = "panne";
    p.textContent = "Flux en panne : " + pannes.map((s) => s.nom).join(", ");
    pied.append(p);
  }
}

// ------------------------------------------------------------------ lecteur

async function ouvrir(a, depuisHistorique) {
  etat.lus.add(a.id);
  stock.ecrire("lus", [...etat.lus].slice(-3000));

  $("#l-meta").textContent = `${a.source} · ${fmtJour.format(new Date(a.date))}, ${fmtHeure.format(new Date(a.date))}`;
  $("#l-titre").textContent = a.titre;
  $("#original").href = a.lien;
  const contenu = $("#l-contenu");
  contenu.replaceChildren();

  let html = "";
  if (a.complet) {
    try {
      const r = await fetch(`contenu/${a.id}.html`);
      if (r.ok) html = await r.text();
    } catch {}
  }
  const img = $("#l-image");
  const imageDansTexte = html.includes("<img");
  img.hidden = !a.image || imageDansTexte;
  if (!img.hidden) img.src = a.image;

  if (html) {
    contenu.innerHTML = html; // déjà filtré par liste blanche côté serveur, et la CSP bloque tout script
  } else {
    const p = document.createElement("p");
    p.textContent = a.resume || "Pas de résumé fourni par la source.";
    const note = document.createElement("p");
    note.className = "note";
    note.textContent = "La source ne publie que ce résumé dans son flux.";
    const lien = document.createElement("a");
    lien.className = "ouvrir-site";
    lien.href = a.lien;
    lien.target = "_blank";
    lien.rel = "noopener noreferrer";
    lien.textContent = `Lire sur ${a.source} ↗`;
    contenu.append(p, note, lien);
  }

  $("#lecteur").hidden = false;
  $("#lecteur").scrollTop = 0;
  document.body.classList.add("lecture");
  if (!depuisHistorique) history.pushState({ article: a.id }, "", "#" + a.id);
  rendreCarteLue(a.id);
}

function rendreCarteLue() {
  // relecture légère : on reconstruit la liste en conservant le défilement
  const y = window.scrollY;
  rendre();
  window.scrollTo(0, y);
}

function fermer() {
  $("#lecteur").hidden = true;
  document.body.classList.remove("lecture");
}

window.addEventListener("popstate", (e) => {
  const id = e.state && e.state.article;
  const a = id && etat.donnees && etat.donnees.articles.find((x) => x.id === id);
  if (a) ouvrir(a, true);
  else fermer();
});

// ------------------------------------------------------------------ démarrage

$("#fermer").addEventListener("click", () => history.back());
$("#rafraichir").addEventListener("click", rafraichir);
$("#lieu").addEventListener("change", (e) => {
  const d = etat.donnees;
  etat.lieu = e.target.value;
  etat.source = null;
  // un thème vide pour ce lieu (ex. Tech & design à Redon) : on repasse sur Tout
  if (!d.articles.some((a) => (etat.section === "Tout" || a.section === etat.section) && dansLieu(a)))
    etat.section = "Tout";
  stock.ecrire("lieu", etat.lieu);
  stock.ecrire("section", etat.section);
  rendre();
  window.scrollTo(0, 0);
});

// recherche : la loupe ronde s'ouvre en champ, et se referme vide
const zone = $("#zone-recherche");
const champ = $("#recherche");
const loupe = $("#loupe");
function basculerRecherche(ouvrir) {
  zone.classList.toggle("ouverte", ouvrir);
  loupe.setAttribute("aria-expanded", String(ouvrir));
  champ.tabIndex = ouvrir ? 0 : -1;
  if (ouvrir) champ.focus();
  else {
    champ.blur();
    if (champ.value) {
      champ.value = "";
      etat.q = "";
      rendre();
    }
  }
}
loupe.addEventListener("mousedown", (e) => e.preventDefault()); // garde le focus dans le champ
loupe.addEventListener("click", () => {
  if (!zone.classList.contains("ouverte")) basculerRecherche(true);
  else if (!champ.value) basculerRecherche(false);
  else champ.focus();
});
champ.addEventListener("blur", () => {
  if (!champ.value) basculerRecherche(false);
});
champ.addEventListener("keydown", (e) => {
  if (e.key === "Escape") basculerRecherche(false);
});
champ.addEventListener("input", (e) => {
  etat.q = e.target.value;
  rendre();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#lecteur").hidden) history.back();
});
// en revenant sur l'onglet après un moment, on recharge
let quitte = Date.now();
document.addEventListener("visibilitychange", () => {
  if (document.hidden) quitte = Date.now();
  else if (Date.now() - quitte > 5 * 60000) charger().catch(() => {});
});

if (location.hash) history.replaceState(null, "", location.pathname);
charger().catch((err) => {
  $("#liste").textContent = "Impossible de charger les articles : " + err.message;
});
