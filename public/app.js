"use strict";

const $ = (s) => document.querySelector(s);
const stock = {
  lire(cle, defaut) { try { return JSON.parse(localStorage.getItem(cle)) ?? defaut; } catch { return defaut; } },
  ecrire(cle, val) { try { localStorage.setItem(cle, JSON.stringify(val)); } catch {} },
  effacer(cle) { try { localStorage.removeItem(cle); } catch {} },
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
  // les articles du compte connecté (le serveur retrouve le compte à partir de la connexion)
  const r = await fetch("api/articles?t=" + Date.now(), { cache: "no-store" });
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    throw new Error(e.erreur || `erreur ${r.status}`);
  }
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
const glissants = ["#sources", "#liste", "#pied"].map((q) => $(q)); // l'en-tête, lui, ne bouge pas
const SEUIL = 64;

function glisser(d, suivre) {
  for (const el of glissants) {
    el.classList.toggle("suit", !!suivre);
    el.style.transform = d ? `translateY(${d}px)` : "";
  }
}
let departY = null;
let tire = 0;

function reposer() {
  tirer.style.transform = "";
  glisser(0);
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
  glisser(d, true);
}, { passive: true });

document.addEventListener("touchend", () => {
  if (departY === null) return;
  departY = null;
  tirer.classList.remove("suit");
  if (tire >= SEUIL) {
    tirer.style.transform = "";
    glisser(56);   // laisse la place à l'indicateur pendant le chargement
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
        if (!d.articles.some((a) => dansSection(a, s) && dansLieu(a))) etat.lieu = "Pour vous";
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
  if ([...lieu.options].map((o) => o.value).join("|") !== [...choix, AJOUTER_ZONE].join("|")) {
    lieu.replaceChildren(...choix.map((l) => new Option(l, l)), new Option("Ajouter une zone…", AJOUTER_ZONE));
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
    d.articles.filter((a) => dansSection(a, etat.section) && dansLieu(a)).map((a) => a.source)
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

// un article a le thème de son flux, plus ceux dont les mots de rubrique correspondent
function dansSection(a, s) {
  return s === "Tout" || (a.sections || [a.section]).includes(s);
}

function dansLieu(a) {
  return etat.lieu === "Pour vous" || (a.lieux || []).includes(etat.lieu);
}

function visibles() {
  const q = etat.q.trim().toLowerCase();
  return etat.donnees.articles.filter(
    (a) =>
      !etat.retires.has(a.source) &&
      dansSection(a, etat.section) &&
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

function carte(a, court) {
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
  if (a.resume && !court) {
    const p = document.createElement("p");
    p.className = "resume";
    p.textContent = a.resume;
    texte.append(p);
  }
  el.append(texte);
  el.dataset.id = a.id;
  el.addEventListener("click", () => { if (Date.now() - finBalayage > 400) ouvrir(a); });
  return el;
}

// un même sujet traité par plusieurs sources : une carte, et les autres articles repliés dessous
const sujetsOuverts = new Set();
const CHEVRON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5"/></svg>';

function blocSujet(groupe) {
  const [tete, ...autres] = groupe;
  const bloc = document.createElement("div");
  bloc.className = "sujet";
  const sources = [...new Set(autres.map((a) => a.source))];
  const plus = document.createElement("button");
  plus.type = "button";
  plus.className = "sujet-plus";
  const libelle = document.createElement("span");
  libelle.textContent = `${autres.length} autre${autres.length > 1 ? "s" : ""} article${autres.length > 1 ? "s" : ""} · ${sources.join(", ")}`;
  plus.innerHTML = CHEVRON;
  plus.prepend(libelle);
  const liste = document.createElement("div");
  liste.className = "sujet-autres";
  liste.append(...autres.map((a) => carte(a, true)));
  const montrer = (ouvert) => {
    liste.hidden = !ouvert;
    plus.setAttribute("aria-expanded", String(ouvert));
  };
  montrer(sujetsOuverts.has(tete.sujet));
  plus.addEventListener("click", () => {
    const ouvert = !sujetsOuverts.delete(tete.sujet);
    if (ouvert) sujetsOuverts.add(tete.sujet);
    montrer(ouvert);
  });
  bloc.append(carte(tete), plus, liste);
  return bloc;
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
    // regroupés par sujet, sauf quand on filtre une source précise
    const sujets = new Map();
    if (!etat.source) for (const a of articles) if (a.sujet) {
      if (!sujets.has(a.sujet)) sujets.set(a.sujet, []);
      sujets.get(a.sujet).push(a);
    }
    const titre = (texte) => {
      const h = document.createElement("h2");
      h.className = "jour";
      h.textContent = texte;
      frag.append(h);
    };
    // les non lus par jour, puis les lus tout en bas (un sujet compte comme lu quand sa carte l'est)
    const lus = [];
    let jourCourant = "";
    for (const a of articles) {
      const groupe = a.sujet && sujets.get(a.sujet);
      if (groupe && groupe[0] !== a) continue;   // déjà rangé sous la carte de son sujet
      const element = () => (groupe && groupe.length > 1 ? blocSujet(groupe) : carte(a));
      if (etat.lus.has(a.id)) {
        lus.push(element);
        continue;
      }
      const jour = libelleJour(new Date(a.date));
      if (jour !== jourCourant) titre((jourCourant = jour));
      frag.append(element());
    }
    if (lus.length) {
      titre("Déjà lus");
      for (const element of lus) frag.append(element());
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

// ------------------------------------------------------------------ en-tête réduit au défilement
// vers le bas : la barre du titre remonte, les thèmes restent ; vers le haut : elle revient
const entete = $(".entete");
let dernierY = window.scrollY;
function mesurerBarre() {
  entete.style.setProperty("--barre", $(".barre").offsetHeight + "px");
}
mesurerBarre();
window.addEventListener("resize", mesurerBarre);
window.addEventListener("scroll", () => {
  const y = window.scrollY;
  const ecart = y - dernierY;
  if (Math.abs(ecart) < 6 && y > 0) return; // ignore les petits tremblements
  const garder = y <= 0 || document.body.classList.contains("lecture") || zone.classList.contains("ouverte");
  entete.classList.toggle("reduit", !garder && ecart > 0 && y > entete.offsetHeight);
  dernierY = y;
}, { passive: true });

// ------------------------------------------------------------------ lecteur

async function ouvrir(a, depuisHistorique) {
  noterLu(a.id, true);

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

// ------------------------------------------------------------------ balayer une carte vers la gauche : lu / non lu
// (vers la droite, c'est le geste de retour : on ne le prend pas ici)
const SEUIL_LATERAL = 80;
let geste = null;   // { carte, x, y, dx, lateral, fond }
let finBalayage = 0;

function noterLu(id, lu) {
  if (lu) etat.lus.add(id); else etat.lus.delete(id);
  stock.ecrire("lus", [...etat.lus].slice(-3000));
}

$("#liste").addEventListener("touchstart", (e) => {
  const c = e.target.closest(".carte");
  geste = c && e.touches.length === 1
    ? { carte: c, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, lateral: null }
    : null;
}, { passive: true });

$("#liste").addEventListener("touchmove", (e) => {
  if (!geste) return;
  const dx = e.touches[0].clientX - geste.x, dy = e.touches[0].clientY - geste.y;
  if (geste.lateral === null) {
    if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
    geste.lateral = dx < 0 && -dx > Math.abs(dy) * 1.5;
    if (!geste.lateral) { geste = null; return; }
    departY = null;                                // pas de tirer-pour-rafraîchir pendant un balayage
    const fond = document.createElement("div");
    fond.className = "geste";
    const mot = document.createElement("span");
    mot.textContent = geste.carte.classList.contains("lu") ? "Non lu" : "Lu";
    fond.append(mot);
    geste.mot = mot;
    fond.style.top = geste.carte.getBoundingClientRect().top - $("#liste").getBoundingClientRect().top + "px";
    fond.style.height = geste.carte.offsetHeight + "px";
    $("#liste").append(fond);
    geste.fond = fond;
    geste.carte.classList.add("glisse");
  }
  geste.dx = Math.min(0, dx);
  geste.carte.style.transform = `translateX(${geste.dx}px)`;
  geste.fond.classList.toggle("pret", -geste.dx >= SEUIL_LATERAL);
  // le mot suit un peu le doigt : de 32 à 40 px du bord, atteints au seuil
  geste.mot.style.transform = `translateX(${-8 * Math.min(1, -geste.dx / SEUIL_LATERAL)}px)`;
}, { passive: true });

function finirGeste() {
  if (!geste) return;
  const { carte: c, dx, lateral, fond } = geste;
  geste = null;
  if (!lateral) return;
  c.classList.remove("glisse");
  finBalayage = Date.now();               // le clic qui suit le doigt levé n'ouvre pas l'article
  if (-dx >= SEUIL_LATERAL) {
    c.style.transform = "translateX(-110%)";
    noterLu(c.dataset.id, !c.classList.contains("lu"));
    setTimeout(rendreCarteLue, 200);
  } else {
    c.style.transform = "";
    setTimeout(() => fond.remove(), 200);
  }
}
$("#liste").addEventListener("touchend", finirGeste);
$("#liste").addEventListener("touchcancel", finirGeste);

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

function ouvrirFlux(depuisHistorique) {
  if (!etat.donnees) return;
  chargerProfil();
  rendreFlux();
  $("#gestion").hidden = false;
  $("#gestion").scrollTop = 0;
  document.body.classList.add("lecture");
  if (!depuisHistorique) history.pushState({ flux: true }, "", "#flux");
}

// toast en bas de l'écran ; « …» (en cours) reste affiché jusqu'au message suivant
let minuterieToast = null;
function annoncer(texte, erreur) {
  const p = $("#g-etat");
  clearTimeout(minuterieToast);
  p.textContent = texte;
  p.classList.toggle("erreur", !!erreur);
  p.hidden = !texte;
  if (texte && !texte.endsWith("…")) minuterieToast = setTimeout(() => (p.hidden = true), erreur ? 9000 : 6000);
}
$("#g-etat").addEventListener("click", () => ($("#g-etat").hidden = true));

function rendreFlux() {
  const d = etat.donnees;

  const tous = [
    ...d.sources.filter((s) => !etat.retires.has(s.nom)),
    ...etat.ajoutes.map((f) => ({ ...f, attente: true })),
  ];
  const conteneur = $("#g-liste");
  conteneur.replaceChildren();
  for (const section of d.sections) {
    const liste = tous.filter((s) => s.section === section);
    const mots = (d.rubriques || {})[section] || [];
    const tete = document.createElement("div");
    tete.className = "g-section";
    const h = document.createElement("h2");
    h.textContent = section;
    const regler = document.createElement("button");
    regler.type = "button";
    regler.className = "g-lien";
    regler.textContent = "Mots clés";
    regler.setAttribute("aria-label", `Mots clés de ${section}`);
    regler.addEventListener("click", () => reglerSection(section, mots));
    tete.append(h, regler);
    if (!liste.length && d.sections.length > 1) {
      const sup = document.createElement("button");
      sup.type = "button";
      sup.className = "g-lien";
      sup.textContent = "Retirer";
      sup.setAttribute("aria-label", `Retirer la catégorie ${section}`);
      sup.addEventListener("click", () => retirerSection(section));
      tete.append(sup);
    }
    const rub = document.createElement("p");
    rub.className = "g-rubrique";
    rub.textContent = mots.length ? `Mots clés : ${mots.join(", ")}`
      : liste.length ? "" : "Aucun flux pour l’instant.";
    rub.hidden = !rub.textContent;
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
    conteneur.append(tete, rub, ul);
  }

  appliquerRepli();
  rendreZones();
  for (const form of [$("#g-ajout"), $("#g-lot")]) {
    const f = form.elements;
    const avant = [f.section.value, f.lieu.value];
    f.section.replaceChildren(...d.sections.map((s) => new Option(s, s)));
    f.lieu.replaceChildren(new Option("Aucun", ""), ...(d.lieux || []).map((l) => new Option(l, l)));
    if (d.sections.includes(avant[0])) f.section.value = avant[0];
    if ((d.lieux || []).includes(avant[1])) f.lieu.value = avant[1];
  }
}

// ------------------------------------------------------------------ zones géographiques

const AJOUTER_ZONE = "\u0000ajouter-zone";

function rendreZones() {
  const d = etat.donnees;
  const lieux = d.lieux || [], parents = d.parents || {};
  const profondeur = (l) => { let n = 0; for (let p = parents[l]; p && n < 20; p = parents[p]) n++; return n; };
  $("#g-zones").replaceChildren(...lieux.map((l) => {
    const li = document.createElement("li");
    li.style.setProperty("--niveau", profondeur(l));
    const nom = document.createElement("span");
    nom.textContent = l;
    const sup = document.createElement("button");
    sup.type = "button";
    sup.className = "g-lien";
    sup.textContent = "Retirer";
    sup.setAttribute("aria-label", `Retirer la zone ${l}`);
    sup.addEventListener("click", () => retirerZone(l));
    li.append(nom, sup);
    return li;
  }));
  const choix = $("#g-zone-parent");
  const avant = choix.value;
  choix.replaceChildren(new Option("Aucune (zone principale)", ""), ...lieux.map((l) => new Option(l, l)));
  if (lieux.includes(avant)) choix.value = avant;
}

async function retirerZone(nom) {
  if (!confirm(`Retirer la zone ${nom} ?`)) return;
  await changerSections({ action: "retirer_lieu", nom }, `${nom} est retirée. Le site sera à jour d’ici 1 à 2 minutes.`);
}

$("#g-zone").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const nom = f.nom.value.trim();
  if (!nom) return annoncer("Donne un nom à la zone.", true);
  const ok = await changerSections({ action: "ajouter_lieu", nom, mots: f.mots.value, parent: f.parent.value },
    `${nom} est créée. Elle apparaît dans le filtre d’ici 1 à 2 minutes, avec les articles qui la mentionnent.`);
  if (ok) e.target.reset();
});

// ------------------------------------------------------------------ liste repliable

let listeRepliee = stock.lire("liste-repliee", false);
function appliquerRepli() {
  const d = etat.donnees;
  const n = d ? d.sources.filter((s) => !etat.retires.has(s.nom)).length + etat.ajoutes.length : 0;
  $("#g-liste").hidden = listeRepliee;
  $("#g-replier").setAttribute("aria-expanded", String(!listeRepliee));
  $("#g-replier span").textContent = listeRepliee ? `Afficher la liste (${n} flux)` : "Réduire la liste";
}
$("#g-replier").addEventListener("click", () => {
  listeRepliee = !listeRepliee;
  stock.ecrire("liste-repliee", listeRepliee);
  appliquerRepli();
});

// ------------------------------------------------------------------ profil et catégories

let profil = null;
async function chargerProfil() {
  if (profil) return;
  try {
    const r = await fetch("api/moi", { cache: "no-store" });
    if (!r.ok) return;
    profil = await r.json();
  } catch {
    return;
  }
  $("#g-email").textContent = profil.email || "Serveur local";
  $("#g-compte").textContent = `Compte ${profil.compte}`;
  $("#g-deconnexion").hidden = !!profil.local;
  $("#g-profil").hidden = false;
}

// en partant, on oublie ce qui est propre à la personne sur ce téléphone
$("#g-deconnexion").addEventListener("click", () => {
  for (const k of ["lus", "retires", "ajoutes", "section", "lieu"]) stock.effacer(k);
});

async function changerSections(corps, message) {
  annoncer("Enregistrement…");
  try {
    await demanderServeur(corps);
    annoncer(message);
    suivreCollecte();
    return true;
  } catch (err) {
    annoncer(err.message, true);
    return false;
  }
}

async function reglerSection(nom, mots) {
  const t = prompt(`Mots clés de « ${nom} », séparés par des virgules (vide pour aucun) :`, mots.join(", "));
  if (t === null) return;
  await changerSections({ action: "regler_section", nom, mots: t },
    `Mots clés de ${nom} enregistrés. Les articles seront rangés d’ici 1 à 2 minutes.`);
}

async function retirerSection(nom) {
  if (!confirm(`Retirer la catégorie ${nom} ?`)) return;
  await changerSections({ action: "retirer_section", nom }, `${nom} est retirée. Le site sera à jour d’ici 1 à 2 minutes.`);
}

$("#g-categorie").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  const nom = f.nom.value.trim();
  if (!nom) return annoncer("Donne un nom à la catégorie.", true);
  const ok = await changerSections({ action: "ajouter_section", nom, mots: f.mots.value },
    `${nom} est créée. Elle apparaît d’ici 1 à 2 minutes ; tu pourras alors y ranger des flux.`);
  if (ok) e.target.reset();
});

// ------------------------------------------------------------------ ajout par lot

// « Thème », « theme », « THÈME » : on compare sans casse ni accents
const plat = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const parmi = (t, liste) => liste.find((x) => plat(x) === plat(t));
const nomDepuisUrl = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

// liste collée → [{nom, url, section, lieu}] ; JSON (réponse d'IA) ou une ligne par flux
function lireLot(texte, defauts) {
  const d = etat.donnees;
  const sections = d.sections, lieux = d.lieux || [];
  const propre = texte.replace(/```[a-z]*\n?/gi, "").trim();
  const sortie = [];
  const ajouter = (nom, url, section, lieu) => {
    url = String(url || "").trim();
    if (!url) return;
    sortie.push({
      nom: String(nom || "").trim() || nomDepuisUrl(url),
      url,
      section: parmi(section, sections) || defauts.section,
      lieu: parmi(lieu, lieux) || defauts.lieu,
    });
  };

  if (/^[\[{]/.test(propre)) {
    let donnees;
    try {
      donnees = JSON.parse(propre);
    } catch {
      throw new Error("La liste ressemble à du JSON mais n’est pas valide.");
    }
    const liste = Array.isArray(donnees) ? donnees : donnees.flux || donnees.feeds || [donnees];
    for (const o of liste) {
      if (!o || typeof o !== "object") continue;
      ajouter(o.nom ?? o.name ?? o.titre ?? o.title, o.url ?? o.rss ?? o.feed ?? o.lien ?? o.link,
        o.section ?? o.theme ?? o.thème ?? o.category, o.lieu ?? o.location ?? o.region);
    }
    return sortie;
  }

  for (const ligne of propre.split("\n")) {
    const l = ligne.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim();   // puces et numéros de liste
    const url = (l.match(/https?:\/\/[^\s|;,<>"]+/) || [])[0];
    if (!url) continue;
    let nom = "", section = "", lieu = "";
    for (const morceau of l.replace(url, "|").split(/\s*[|;\t]\s*|\s+[–—-]\s+/)) {
      const m = morceau.replace(/[*_`<>()[\]]/g, "").replace(/:$/, "").trim();
      if (!m) continue;
      if (!section && parmi(m, sections)) section = m;
      else if (!lieu && parmi(m, lieux)) lieu = m;
      else if (!nom) nom = m;
    }
    ajouter(nom, url, section, lieu);
  }
  return sortie;
}

$("#g-consigne").addEventListener("click", async () => {
  const d = etat.donnees;
  const consigne = [
    "Propose-moi des flux RSS d’actualité sur : [à compléter].",
    "Réponds uniquement par une liste JSON, sans texte autour, de la forme :",
    '[{"nom": "Nom du média", "url": "https://…", "section": "…", "lieu": "…"}]',
    `« section » doit être l’un de : ${d.sections.join(", ")}.`,
    `« lieu » est l’un de : ${(d.lieux || []).join(", ")} ; laisse-le vide s’il ne s’applique pas.`,
    "Ne donne que des adresses de flux RSS ou Atom qui existent vraiment, pas des pages web.",
  ].join("\n");
  try {
    await navigator.clipboard.writeText(consigne);
    annoncer("Consigne copiée : colle-la dans ton IA, complète le sujet, puis colle sa réponse dans la liste.");
  } catch {
    const zoneListe = $("#g-lot").elements.liste;
    zoneListe.value = consigne;
    zoneListe.select();
    annoncer("Copie impossible ici : la consigne est dans la liste, copie-la à la main.", true);
  }
});

$("#g-lot").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target.elements;
  let lot;
  try {
    lot = lireLot(f.liste.value, { section: f.section.value, lieu: f.lieu.value });
  } catch (err) {
    return annoncer(err.message, true);
  }
  if (!lot.length) return annoncer("Aucune adresse https:// trouvée dans la liste.", true);
  for (const x of lot) if (!x.lieu) delete x.lieu;
  annoncer(`Ajout de ${lot.length} flux…`);
  try {
    const rep = await demanderServeur({ action: "ajouter_lot", flux: lot });
    etat.ajoutes.push(...rep.ajoutes);
    stock.ecrire("ajoutes", etat.ajoutes);
    const refus = rep.refuses.map((r) => `${r.nom} (${r.raison.replace(/\.$/, "").toLowerCase()})`);
    annoncer(`${rep.ajoutes.length} flux ajouté${rep.ajoutes.length > 1 ? "s" : ""}, leurs articles arrivent d’ici 1 à 2 minutes.`
      + (refus.length ? ` Pas ajoutés : ${refus.join(", ")}.` : ""));
    f.liste.value = "";
    rendreFlux();
    suivreCollecte();
  } catch (err) {
    annoncer(err.message, true);
  }
});

// la modification passe par la fonction serveur (functions/api/flux.js), qui détient la clé GitHub
async function demanderServeur(corps) {
  let r;
  try {
    r = await fetch("api/flux", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(corps),
    });
  } catch {
    throw new Error("Pas de connexion au serveur.");
  }
  if (r.status === 404 || r.status === 405) throw new Error("La gestion des flux n’est disponible que sur la version en ligne.");
  const rep = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(rep.erreur || `Le serveur a répondu ${r.status}.`);
  return rep;
}

function suivreCollecte() {
  // la publication prend 1 à 2 minutes : on recharge quelques fois
  for (const s of [60, 100, 150, 240]) setTimeout(() => charger().catch(() => {}), s * 1000);
}

async function retirer(nom) {
  if (!confirm(`Retirer ${nom} de tes flux ?`)) return;
  annoncer(`Retrait de ${nom}…`);
  try {
    await demanderServeur({ action: "retirer", nom });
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
    if (etat.donnees.sources.some((x) => x.nom === nom || x.url === url)) throw new Error("Ce flux est déjà dans la liste.");
    await demanderServeur({ action: "ajouter", flux: entree });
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

// ------------------------------------------------------------------ balayer vers la droite : retour
// sur un article ou la liste des flux, la page suit le doigt ; lâchée assez loin, on revient en arrière
function revenir() {
  if (history.state && (history.state.article || history.state.flux)) history.back();
  else fermer();
}

for (const page of [$("#lecteur"), $("#gestion")]) {
  let r = null;   // { x, y, t, dx, actif }
  page.addEventListener("touchstart", (e) => {
    r = null;
    if (e.touches.length !== 1) return;
    // un bloc qui défile de côté (tableau, code) garde son propre geste
    for (let n = e.target; n && n !== page; n = n.parentElement)
      if (n.scrollWidth > n.clientWidth + 2 && getComputedStyle(n).overflowX !== "visible") return;
    r = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), dx: 0, actif: null };
  }, { passive: true });
  page.addEventListener("touchmove", (e) => {
    if (!r) return;
    const dx = e.touches[0].clientX - r.x, dy = e.touches[0].clientY - r.y;
    if (r.actif === null) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      r.actif = dx > 0 && dx > Math.abs(dy) * 1.5;   // vers la droite, nettement horizontal
      if (!r.actif) { r = null; return; }
      page.classList.add("suit");
    }
    r.dx = Math.max(0, dx);
    page.style.transform = `translateX(${r.dx}px)`;
  }, { passive: true });
  const finir = () => {
    if (!r || !r.actif) { r = null; return; }
    const { dx, t } = r;
    r = null;
    page.classList.remove("suit");
    const rapide = dx > 60 && dx / (Date.now() - t) > 0.5;   // un petit coup sec suffit aussi
    if (dx > page.clientWidth / 3 || rapide) {
      page.style.transform = "translateX(100%)";
      setTimeout(() => { revenir(); page.style.transform = ""; }, 200);
    } else page.style.transform = "";
  };
  page.addEventListener("touchend", finir);
  page.addEventListener("touchcancel", finir);
}

$("#ouvrir-flux").addEventListener("click", () => ouvrirFlux());
$("#fermer-flux").addEventListener("click", () => history.back());
$("#fermer").addEventListener("click", () => {
  if (history.state && history.state.article) history.back();
  else fermer();
});
$("#lieu").addEventListener("change", (e) => {
  const d = etat.donnees;
  if (e.target.value === AJOUTER_ZONE) {   // ouvre le panneau des flux, sur le bloc des zones
    e.target.value = etat.lieu;
    ouvrirFlux();
    $("#g-bloc-zone").scrollIntoView({ block: "start" });
    return;
  }
  etat.lieu = e.target.value;
  etat.source = null;
  // un thème vide pour ce lieu (ex. Tech & design à Redon) : on repasse sur Tout
  if (!d.articles.some((a) => dansSection(a, etat.section) && dansLieu(a)))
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

try { localStorage.removeItem("cle-github"); } catch {} // ancienne version : la clé est désormais côté serveur
if (location.hash) history.replaceState(null, "", location.pathname);
charger().catch((err) => {
  $("#liste").textContent = "Impossible de charger les articles : " + err.message;
});
