// Qui est connecté : affiché dans le panneau des flux, avec le bouton de déconnexion.
import { compteConnecte, reponse } from "../../lib/compte.js";

export async function onRequestGet({ request, env }) {
  try {
    const { compte, email } = await compteConnecte(request, env, { avecEmail: true });
    return reponse({ compte, email });
  } catch (e) {
    return reponse({ erreur: e.message }, e.statut || 500);
  }
}
