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
