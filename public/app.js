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
  retires: new Set(stock.lire("retires", [])),   // flux retirés, masqués en attendant la collecte
  ajoutes: stock.lire("ajoutes", []),            // flux ajoutés, pas encore collectés
};

// ------------------------------------------------------------------ données

async function charger() {
  const r = await fetch("articles.json?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) throw new Error("articles.json introuvable");
  etat.donnees = await r.json();
  if (etat.section !== "Tout" && !etat.donnees.sections.includes(etat.section)) etat.section = "Tout";
  if (etat.lieu !== "Pour vous" && !(etat.donnees.lieux || []).includes(etat.lieu)) etat.lieu = "Pour vous";
  // une fois la collecte passée, les flux retirés ou ajoutés n'ont plus besoin d'être suivis à part
  const noms = new Set(etat.donnees.sources.map((s) => s.nom));
  for (const n of etat.retires) if (!noms.has(n)) etat.retires.delete(n);
  etat.ajoutes = etat.ajoutes.filter((f) => !noms.has(f.nom));
  stock.ecrire("retires", [...etat.retires]);
  stock.ecrire("ajoutes", etat.ajoutes);
  rendre();
  if (!$("#gestion").hidden) rendreFlux();
}

let enCours = false;
async function rafraichir() {
  if (enCours) return;
  enCours = true;
  tirer.classList.add("visible", "charge");
  const debut = Date.now();
  try {
    // le serveur local recollecte ; une version statique se contente de recharger
    await fetch("api/rafraichir", { method: "POST" }).catch(() => {});
    await charger();
  } catch {
  } finally {
    setTimeout(() => { reposer(); enCours = false; }, Math.max(0, 600 - (Date.now() - debut)));
  }
}

// ------------------------------------------------------------------ tirer pour rafraîchir

const tirer = $("#tirer");
const SEUIL = 64;
let departY = null;
let tire = 0;

function reposer() {
  tirer.style.transform = "";
  tirer.classList.remove("visible", "pret", "charge", "suit");
}

document.addEventListener("touchstart", (e) => {
  departY = null;
  if (enCours || window.scrollY > 0 || document.body.classList.contains("lecture") || e.touches.length !== 1) return;
  departY = e.touches[0].clientY;
  tire = 0;
  tirer.style.top = $(".entete").getBoundingClientRect().bottom + "px";
}, { passive: true });

document.addEventListener("touchmove", (e) => {
  if (departY === null) return;
  tire = Math.max(0, (e.touches[0].clientY - departY) * 0.5);
  if (!tire || window.scrollY > 0) return;
  const d = Math.min(tire, SEUIL + 24);
  tirer.classList.add("visible", "suit");
  tirer.classList.toggle("pret", tire >= SEUIL);
  tirer.style.transform = `translate(-50%, ${d - 8}px) rotate(${d * 4}deg)`;
}, { passive: true });

document.addEventListener("touchend", () => {
  if (departY === null) return;
  departY = null;
  tirer.classList.remove("suit");
  if (tire >= SEUIL) {
    tirer.style.transform = "";
    rafraichir();
  } else reposer();
});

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
      !etat.retires.has(a.source) &&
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
  $("#gestion").hidden = true;
  document.body.classList.remove("lecture");
}

window.addEventListener("popstate", (e) => {
  const st = e.state || {};
  if (st.flux) {
    $("#lecteur").hidden = true;
    ouvrirFlux(true);
    return;
  }
  const a = st.article && etat.donnees && etat.donnees.articles.find((x) => x.id === st.article);
  if (a) ouvrir(a, true);
  else fermer();
});

// ------------------------------------------------------------------ gestion des flux

const cle = () => stock.lire("cle-github", "");
const depot = () => etat.donnees && etat.donnees.depot;

function ouvrirFlux(depuisHistorique) {
  if (!etat.donnees) return;
  rendreFlux();
  $("#gestion").hidden = false;
  $("#gestion").scrollTop = 0;
  document.body.classList.add("lecture");
  if (!depuisHistorique) history.pushState({ flux: true }, "", "#flux");
}

function annoncer(texte, erreur) {
  const p = $("#g-etat");
  p.textContent = texte;
  p.classList.toggle("erreur", !!erreur);
  p.hidden = !texte;
}

function rendreFlux() {
  const d = etat.donnees;
  $("#g-depot").textContent = d.depot || "(inconnu)";
  if (!cle()) $("#g-cle").open = true;

  const tous = [
    ...d.sources.filter((s) => !etat.retires.has(s.nom)),
    ...etat.ajoutes.map((f) => ({ ...f, attente: true })),
  ];
  const conteneur = $("#g-liste");
  conteneur.replaceChildren();
  for (const section of d.sections) {
    const liste = tous.filter((s) => s.section === section);
    if (!liste.length) continue;
    const h = document.createElement("h2");
    h.textContent = section;
    const ul = document.createElement("ul");
    ul.className = "g-flux";
    for (const s of liste) {
      const li = document.createElement("li");
      const info = document.createElement("div");
      const nom = document.createElement("p");
      nom.className = "g-nom";
      nom.textContent = s.nom;
      const meta = document.createElement("p");
      meta.className = "g-meta" + (s.ok === false ? " panne" : "");
      const etatFlux = s.attente ? "arrive à la prochaine collecte"
        : s.ok ? `${s.nb} article${s.nb > 1 ? "s" : ""}` : "en panne";
      meta.textContent = [s.lieu, etatFlux].filter(Boolean).join(" · ");
      info.append(nom, meta);
      li.append(info);
      if (!s.attente) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "g-retirer";
        b.textContent = "Retirer";
        b.setAttribute("aria-label", `Retirer ${s.nom}`);
        b.addEventListener("click", () => retirer(s.nom));
        li.append(b);
      }
      ul.append(li);
    }
    conteneur.append(h, ul);
  }

  const f = $("#g-ajout").elements;
  if (!f.section.options.length) {
    f.section.replaceChildren(...d.sections.map((s) => new Option(s, s)));
    f.lieu.replaceChildren(new Option("Aucun", ""), ...(d.lieux || []).map((l) => new Option(l, l)));
  }
}

async function api(chemin, options = {}) {
  const r = await fetch(`https://api.github.com/repos/${depot()}/${chemin}`, {
    cache: "no-store",
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${cle()}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (r.status === 401) throw new Error("GitHub refuse la clé. Vérifie-la dans « Clé GitHub ».");
  if (r.status === 403 || r.status === 404)
    throw new Error("La clé n’a pas le droit de modifier ce dépôt (permission Contents : Read and write).");
  if (r.status === 409) throw new Error("flux.json a changé entre-temps, réessaie.");
  if (!r.ok) throw new Error(`GitHub a répondu ${r.status}.`);
  return r.json();
}

const base64 = {
  lire: (t) => new TextDecoder().decode(Uint8Array.from(atob(t.replace(/\s/g, "")), (c) => c.charCodeAt(0))),
  ecrire: (s) => {
    let b = "";
    for (const o of new TextEncoder().encode(s)) b += String.fromCharCode(o);
    return btoa(b);
  },
};

// garde flux.json lisible : un flux par ligne
function formater(cfg) {
  const blocs = Object.entries(cfg).map(([k, v]) =>
    k === "flux"
      ? `  "flux": [\n${v.map((f) => "    " + JSON.stringify(f)).join(",\n")}\n  ]`
      : `  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replace(/\n/g, "\n  ")}`
  );
  return "{\n" + blocs.join(",\n\n") + "\n}\n";
}

async function modifierFlux(message, changer) {
  if (!depot()) throw new Error("Dépôt GitHub inconnu.");
  if (!cle()) {
    $("#g-cle").open = true;
    throw new Error("Ajoute d’abord ta clé GitHub, plus bas.");
  }
  const fichier = await api("contents/flux.json");
  const cfg = JSON.parse(base64.lire(fichier.content));
  changer(cfg);
  await api("contents/flux.json", {
    method: "PUT",
    body: JSON.stringify({ message, content: base64.ecrire(formater(cfg)), sha: fichier.sha }),
  });
}

function suivreCollecte() {
  // la publication prend 1 à 2 minutes : on recharge quelques fois
  for (const s of [60, 100, 150, 240]) setTimeout(() => charger().catch(() => {}), s * 1000);
}

async function retirer(nom) {
  if (!confirm(`Retirer ${nom} de tes flux ?`)) return;
  annoncer(`Retrait de ${nom}…`);
  try {
    await modifierFlux(`Retire le flux ${nom}`, (cfg) => {
      cfg.flux = cfg.flux.filter((f) => f.nom !== nom);
    });
    etat.retires.add(nom);
    stock.ecrire("retires", [...etat.retires]);
    annoncer(`${nom} est retiré. Le site sera à jour d’ici 1 à 2 minutes.`);
    rendreFlux();
    rendre();
    suivreCollecte();
  } catch (err) {
    annoncer(err.message, true);
  }
}

$("#g-ajout").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const url = f.url.value.trim();
  const nom = f.nom.value.trim();
  const section = f.section.value;
  const lieu = f.lieu.value;
  if (!/^https?:\/\/\S+\.\S+/.test(url)) return annoncer("L’adresse doit commencer par https://", true);
  if (!nom) return annoncer("Donne un nom au flux.", true);
  const entree = { nom, section, url };
  if (lieu) entree.lieu = lieu;
  annoncer(`Ajout de ${nom}…`);
  try {
    await modifierFlux(`Ajoute le flux ${nom}`, (cfg) => {
      if (cfg.flux.some((x) => x.nom === nom || x.url === url)) throw new Error("Ce flux est déjà dans la liste.");
      let i = -1;
      cfg.flux.forEach((x, j) => { if (x.section === section) i = j; });
      cfg.flux.splice(i < 0 ? cfg.flux.length : i + 1, 0, entree);   // rangé avec son thème
    });
    etat.ajoutes.push(entree);
    stock.ecrire("ajoutes", etat.ajoutes);
    e.target.reset();
    annoncer(`${nom} est ajouté. Ses articles arrivent d’ici 1 à 2 minutes. Si l’adresse n’est pas un flux RSS, il apparaîtra « en panne ».`);
    rendreFlux();
    suivreCollecte();
  } catch (err) {
    annoncer(err.message, true);
  }
});

$("#g-cle-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const v = e.target.elements.cle.value.trim();
  if (!v) return;
  stock.ecrire("cle-github", v);
  e.target.reset();
  $("#g-cle").open = false;
  annoncer("Clé enregistrée sur cet appareil.");
});
$("#g-oublier").addEventListener("click", () => {
  localStorage.removeItem("cle-github");
  annoncer("Clé effacée de cet appareil.");
});

// ------------------------------------------------------------------ démarrage

$("#fermer").addEventListener("click", () => history.back());
$("#ouvrir-flux").addEventListener("click", () => ouvrirFlux());
$("#fermer-flux").addEventListener("click", () => history.back());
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
  if (e.key === "Escape" && document.body.classList.contains("lecture")) history.back();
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
