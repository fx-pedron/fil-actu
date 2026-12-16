// Les articles de la personne connectée, et seulement les siens.
// Les fichiers public/donnees/<compte>/ ne sont jamais servis en direct (voir functions/donnees/).

import { compteConnecte, reponse } from "../../lib/compte.js";

export async function onRequestGet({ request, env }) {
  let compte;
  try {
    compte = await compteConnecte(request, env);
  } catch (e) {
    return reponse({ erreur: e.message }, e.statut || 500);
  }
  const r = await env.ASSETS.fetch(new URL(`/donnees/${compte}/articles.json`, request.url));
  if (!r.ok) return reponse({ erreur: "Pas encore d’articles pour ce compte : la prochaine collecte les créera." }, 404);
  return new Response(r.body, {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}
