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
      const f = demande.flux || {};
      const entree = {
        nom: String(f.nom || "").trim().slice(0, 80),
        section: String(f.section || ""),
        url: String(f.url || "").trim(),
      };
      if (!/^https?:\/\/\S+\.\S+/.test(entree.url)) throw new Erreur("L’adresse doit commencer par https://", 400);
      if (!entree.nom) throw new Erreur("Donne un nom au flux.", 400);
      if (f.lieu) entree.lieu = String(f.lieu);
      await modifierFlux(env, compte, `${compte} : ajoute le flux ${entree.nom}`, (cfg) => {
        if (!cfg.sections.includes(entree.section)) throw new Erreur("Thème inconnu.", 400);
        if (entree.lieu && !(cfg.lieux?.ordre || []).includes(entree.lieu)) throw new Erreur("Lieu inconnu.", 400);
        if (cfg.flux.some((x) => x.nom === entree.nom || x.url === entree.url))
          throw new Erreur("Ce flux est déjà dans la liste.", 409);
        let i = -1;
        cfg.flux.forEach((x, j) => { if (x.section === entree.section) i = j; });
        cfg.flux.splice(i < 0 ? cfg.flux.length : i + 1, 0, entree); // rangé avec son thème
      });
      return reponse({ ok: true });
    }

    return reponse({ erreur: "Action inconnue." }, 400);
  } catch (e) {
    return reponse({ erreur: e.message || "Erreur inattendue." }, e.statut || 500);
  }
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
