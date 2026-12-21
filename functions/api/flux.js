// Fonction Cloudflare Pages : ajoute ou retire un flux dans comptes/<compte>/flux.json, sur GitHub.
//
// La clé GitHub reste ici, côté serveur (secret GITHUB_TOKEN du projet Pages) : le téléphone n'en a pas.
// Le compte vient de la connexion Cloudflare Access (jeton signé vérifié, voir lib/compte.js) :
// chacun ne peut modifier que sa propre liste.
//
// Variables (wrangler.toml) : GITHUB_REPO, ACCESS_TEAM_DOMAIN
// Secrets (tableau de bord Cloudflare) : ACCESS_AUD, GITHUB_TOKEN, COMPTES

import { compteConnecte, Erreur, reponse } from "../../lib/compte.js";

export async function onRequestPost({ request, env }) {
  let compte;
  try {
    compte = await compteConnecte(request, env);
  } catch (e) {
    return reponse({ erreur: e.message }, e.statut || 500);
  }

  let demande;
  try {
    demande = await request.json();
  } catch {
    return reponse({ erreur: "Demande illisible." }, 400);
  }

  try {
    if (demande.action === "retirer") {
      const nom = String(demande.nom || "");
      await modifierFlux(env, compte, `${compte} : retire le flux ${nom}`, (cfg) => {
        const avant = cfg.flux.length;
        cfg.flux = cfg.flux.filter((f) => f.nom !== nom);
        if (cfg.flux.length === avant) throw new Erreur("Ce flux n’est pas dans la liste.", 404);
      });
      return reponse({ ok: true });
    }

    if (demande.action === "ajouter") {
      const entree = nettoyer(demande.flux);
      await modifierFlux(env, compte, `${compte} : ajoute le flux ${entree.nom}`, (cfg) => {
        const raison = refus(cfg, entree);
        if (raison) throw new Erreur(raison, raison.startsWith("Déjà") ? 409 : 400);
        ranger(cfg, entree);
      });
      return reponse({ ok: true });
    }

    // plusieurs flux d'un coup (liste collée, générée par une IA…) : un seul commit,
    // chaque flux est vérifié à part et les refus n'empêchent pas les autres
    if (demande.action === "ajouter_lot") {
      const lot = Array.isArray(demande.flux) ? demande.flux : [];
      if (!lot.length) throw new Erreur("La liste est vide.", 400);
      if (lot.length > MAX_LOT) throw new Erreur(`${MAX_LOT} flux au plus par envoi.`, 400);
      const ajoutes = [], refuses = [];
      await modifierFlux(env, compte, () => `${compte} : ajoute ${ajoutes.length} flux`, (cfg) => {
        for (const brut of lot) {
          let entree;
          try {
            entree = nettoyer(brut);
          } catch (e) {
            refuses.push({ nom: String(brut?.nom || brut?.url || "?").slice(0, 80), raison: e.message });
            continue;
          }
          const raison = refus(cfg, entree);
          if (raison) refuses.push({ nom: entree.nom, raison });
          else {
            ranger(cfg, entree);
            ajoutes.push(entree);
          }
        }
        if (!ajoutes.length) throw new Erreur("Aucun flux ajouté : " + refuses.map((r) => `${r.nom} (${r.raison})`).join(", "), 409);
      });
      return reponse({ ok: true, ajoutes, refuses });
    }

    // catégories (thèmes) : ajouter, régler ses mots de rubrique, retirer si vide
    if (demande.action === "ajouter_section") {
      const nom = nomSection(demande.nom);
      const mots = motsRubrique(demande.mots);
      await modifierFlux(env, compte, `${compte} : ajoute la catégorie ${nom}`, (cfg) => {
        if (cfg.sections.some((x) => plat(x) === plat(nom))) throw new Erreur("Cette catégorie existe déjà.", 409);
        cfg.sections.push(nom);
        if (mots.length) reglerRubriques(cfg, nom, mots);
      });
      return reponse({ ok: true });
    }

    if (demande.action === "regler_section") {
      const nom = String(demande.nom || "");
      const mots = motsRubrique(demande.mots);
      await modifierFlux(env, compte, `${compte} : mots de rubrique de ${nom}`, (cfg) => {
        if (!cfg.sections.includes(nom)) throw new Erreur("Catégorie inconnue.", 404);
        reglerRubriques(cfg, nom, mots);
      });
      return reponse({ ok: true });
    }

    if (demande.action === "retirer_section") {
      const nom = String(demande.nom || "");
      await modifierFlux(env, compte, `${compte} : retire la catégorie ${nom}`, (cfg) => {
        if (!cfg.sections.includes(nom)) throw new Erreur("Catégorie inconnue.", 404);
        const n = cfg.flux.filter((f) => f.section === nom).length;
        if (n) throw new Erreur(`Retire d’abord ses ${n} flux, ou range-les ailleurs.`, 409);
        if (cfg.sections.length === 1) throw new Erreur("Il faut garder au moins une catégorie.", 409);
        cfg.sections = cfg.sections.filter((x) => x !== nom);
        reglerRubriques(cfg, nom, []);
      });
      return reponse({ ok: true });
    }

    // zones géographiques (le filtre sous le titre) : ajouter, retirer si aucun flux n'y est rangé
    if (demande.action === "ajouter_lieu") {
      const nom = nomLieu(demande.nom);
      const mots = motsLieu(demande.mots, nom);
      const parent = String(demande.parent || "");
      await modifierFlux(env, compte, `${compte} : ajoute la zone ${nom}`, (cfg) => {
        const L = lieux(cfg);
        if (L.ordre.some((x) => plat(x) === plat(nom))) throw new Erreur("Cette zone existe déjà.", 409);
        if (parent && !L.ordre.includes(parent)) throw new Erreur("Zone parente inconnue.", 400);
        // rangée après sa zone parente et les zones déjà dedans, sinon à la fin
        let i = L.ordre.length - 1;
        if (parent) L.ordre.forEach((x, j) => { if (x === parent || dans(L, x, parent)) i = j; });
        L.ordre.splice(i + 1, 0, nom);
        if (parent) L.parents[nom] = parent;
        L.motscles[nom] = motifLieu(mots);
      });
      return reponse({ ok: true });
    }

    if (demande.action === "retirer_lieu") {
      const nom = String(demande.nom || "");
      await modifierFlux(env, compte, `${compte} : retire la zone ${nom}`, (cfg) => {
        const L = lieux(cfg);
        if (!L.ordre.includes(nom)) throw new Erreur("Zone inconnue.", 404);
        const n = cfg.flux.filter((f) => f.lieu === nom || f.lieu_par_defaut === nom).length;
        if (n) throw new Erreur(`${n} flux sont rattachés à cette zone : retire-les ou change leur zone d’abord.`, 409);
        L.ordre = L.ordre.filter((x) => x !== nom);
        for (const [enfant, p] of Object.entries(L.parents)) if (p === nom) {   // ses sous-zones remontent d'un cran
          if (L.parents[nom]) L.parents[enfant] = L.parents[nom];
          else delete L.parents[enfant];
        }
        delete L.parents[nom];
        delete L.motscles[nom];
      });
      return reponse({ ok: true });
    }

    return reponse({ erreur: "Action inconnue." }, 400);
  } catch (e) {
    return reponse({ erreur: e.message || "Erreur inattendue." }, e.statut || 500);
  }
}

const MAX_LOT = 50;

function nettoyer(f) {
  f = f || {};
  const entree = {
    nom: String(f.nom || "").trim().slice(0, 80),
    section: String(f.section || ""),
    url: String(f.url || "").trim(),
  };
  if (!/^https?:\/\/\S+\.\S+/.test(entree.url)) throw new Erreur("L’adresse doit commencer par https://", 400);
  if (!entree.nom) throw new Erreur("Donne un nom au flux.", 400);
  if (f.lieu) entree.lieu = String(f.lieu);
  return entree;
}

const plat = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

function nomSection(t) {
  const nom = String(t || "").trim().replace(/\s+/g, " ");
  if (!nom || nom.length > 30) throw new Erreur("Le nom de la catégorie doit faire 1 à 30 caractères.", 400);
  if (plat(nom) === "tout") throw new Erreur("« Tout » est déjà l’onglet de toutes les catégories.", 400);
  return nom;
}

// « sport, Deporte ; football » → ["sport", "deporte", "football"]
function motsRubrique(t) {
  const liste = (Array.isArray(t) ? t : String(t || "").split(/[,;\n]/))
    .map((m) => String(m).trim().toLowerCase())
    .filter(Boolean);
  if (liste.length > 12) throw new Erreur("12 mots de rubrique au plus.", 400);
  for (const m of liste)
    if (!/^[\p{L}\p{N}]{2,30}$/u.test(m)) throw new Erreur(`Mot de rubrique invalide : « ${m} » (un seul mot, lettres et chiffres).`, 400);
  return [...new Set(liste)];
}

function nomLieu(t) {
  const nom = String(t || "").trim().replace(/\s+/g, " ");
  if (!nom || nom.length > 30) throw new Erreur("Le nom de la zone doit faire 1 à 30 caractères.", 400);
  if (plat(nom) === "pour vous") throw new Erreur("« Pour vous » est déjà le choix par défaut.", 400);
  return nom;
}

// « Nantes, Loire-Atlantique, nantais » ; sans mots, le nom de la zone sert de mot clé
function motsLieu(t, nom) {
  const liste = [...new Set(String(t || "").split(/[,;\n]/).map((m) => m.trim().replace(/\s+/g, " ")).filter(Boolean))];
  if (liste.length > 12) throw new Erreur("12 mots clés au plus.", 400);
  for (const m of liste)
    if (!/^[\p{L}\p{N}][\p{L}\p{N} '’-]{1,39}$/u.test(m)) throw new Erreur(`Mot clé invalide : « ${m} ».`, 400);
  return liste.length ? liste : [nom];
}

// motif lu par la collecte (Python) : chaque mot en début de mot (« Nantes » trouve aussi « Nantes-Atlantique »).
// Écrit avec une majuscule, il la garde (« Rennes » la ville, pas les rennes) ; tout en minuscules, la casse est libre.
function motifLieu(mots) {
  return mots.map((m) => {
    const e = m.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
    return /\p{Lu}/u.test(m) ? `\\b${e}` : `(?i:\\b${e})`;
  }).join("|");
}

function lieux(cfg) {
  cfg.lieux = cfg.lieux || {};
  const L = cfg.lieux;
  L.ordre = L.ordre || [];
  L.parents = L.parents || {};
  L.motscles = L.motscles || {};
  return L;
}

// x est-elle (à n'importe quelle profondeur) une sous-zone de parent ?
function dans(L, x, parent) {
  for (let p = L.parents[x], n = 0; p && n < 20; p = L.parents[p], n++) if (p === parent) return true;
  return false;
}

// rubriques rangées juste après sections, pour que flux.json reste lisible
function reglerRubriques(cfg, nom, mots) {
  const rubriques = { ...(cfg.rubriques || {}) };
  if (mots.length) rubriques[nom] = mots;
  else delete rubriques[nom];
  const copie = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (k === "rubriques") continue;
    copie[k] = v;
    if (k === "sections" && Object.keys(rubriques).length) copie.rubriques = rubriques;
  }
  for (const k of Object.keys(cfg)) delete cfg[k];
  Object.assign(cfg, copie);
}

// pourquoi ce flux ne peut pas entrer dans la liste, ou rien
function refus(cfg, entree) {
  if (!cfg.sections.includes(entree.section)) return "Thème inconnu.";
  if (entree.lieu && !(cfg.lieux?.ordre || []).includes(entree.lieu)) return "Lieu inconnu.";
  if (cfg.flux.some((x) => x.nom === entree.nom || x.url === entree.url)) return "Déjà dans la liste.";
  return null;
}

// rangé avec son thème, après le dernier flux du même thème
function ranger(cfg, entree) {
  let i = -1;
  cfg.flux.forEach((x, j) => { if (x.section === entree.section) i = j; });
  cfg.flux.splice(i < 0 ? cfg.flux.length : i + 1, 0, entree);
}

// ------------------------------------------------------------------ GitHub

async function github(env, chemin, options = {}) {
  const r = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/${chemin}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "fil-actu",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
  });
  if (r.status === 404) throw new Erreur("Pas de liste de flux pour ce compte sur GitHub.", 404);
  if (r.status === 409) throw new Erreur("flux.json a changé entre-temps, réessaie.", 409);
  if (!r.ok) throw new Erreur(`GitHub a refusé la modification (${r.status}). Vérifie le secret GITHUB_TOKEN.`, 502);
  return r.json();
}

async function modifierFlux(env, compte, message, changer) {
  if (!env.GITHUB_TOKEN || !env.GITHUB_REPO) throw new Erreur("Clé GitHub absente côté serveur.", 500);
  const chemin = `contents/comptes/${compte}/flux.json`;
  const fichier = await github(env, chemin);
  const cfg = JSON.parse(base64Lire(fichier.content));
  changer(cfg);
  if (typeof message === "function") message = message();
  await github(env, chemin, {
    method: "PUT",
    body: JSON.stringify({ message, content: base64Ecrire(formater(cfg)), sha: fichier.sha }),
  });
}

const base64Lire = (t) =>
  new TextDecoder().decode(Uint8Array.from(atob(t.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

function base64Ecrire(s) {
  let b = "";
  for (const o of new TextEncoder().encode(s)) b += String.fromCharCode(o);
  return btoa(b);
}

// garde flux.json lisible : un flux par ligne
function formater(cfg) {
  const blocs = Object.entries(cfg).map(([k, v]) =>
    k === "flux"
      ? `  "flux": [\n${v.map((f) => "    " + JSON.stringify(f)).join(",\n")}\n  ]`
      : `  ${JSON.stringify(k)}: ${JSON.stringify(v, null, 2).replace(/\n/g, "\n  ")}`
  );
  return "{\n" + blocs.join(",\n\n") + "\n}\n";
}
