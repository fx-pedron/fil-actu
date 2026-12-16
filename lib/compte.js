// Qui est connecté ? Cloudflare Access fournit un jeton signé avec l'e-mail ; on vérifie la
// signature (et pas seulement la présence du jeton), puis on trouve le compte de cet e-mail.
//
// Variables (wrangler.toml) : ACCESS_TEAM_DOMAIN
// Secrets (tableau de bord Cloudflare) : ACCESS_AUD, COMPTES
//   COMPTES = {"adresse@exemple.fr": "nom-du-compte", ...}
//   Les e-mails restent ainsi hors du dépôt. Le nom du compte est le dossier comptes/<nom>/.
//   Lecture tolérante : guillemets typographiques, sans accolades, « adresse = nom », une paire par ligne.

export class Erreur extends Error {
  constructor(message, statut) {
    super(message);
    this.statut = statut;
  }
}

export function reponse(corps, statut = 200) {
  return new Response(JSON.stringify(corps), {
    status: statut,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

const NOM_COMPTE = /^[a-z0-9][a-z0-9-]{0,30}$/;

// renvoie le nom du compte (ou {compte, email} avec avecEmail), ou lève une Erreur 403
export async function compteConnecte(request, env, { avecEmail = false } = {}) {
  let email;
  try {
    email = await verifierAccess(request, env);
  } catch {
    throw new Erreur("Accès refusé : connecte-toi d’abord.", 403);
  }
  const nom = lireComptes(env.COMPTES).get(String(email || "").trim().toLowerCase());
  if (!nom || !NOM_COMPTE.test(nom)) throw new Erreur("Pas de compte pour cette adresse.", 403);
  return avecEmail ? { compte: nom, email } : nom;
}

// {"a@b.fr": "fx"}, {“a@b.fr”: “fx”}, a@b.fr: fx, a@b.fr = fx… → Map(e-mail en minuscules → compte)
export function lireComptes(texte) {
  const comptes = new Map();
  const propre = String(texte || "").replace(/[{}"“”„«»'‘’]/g, " ");
  for (const paire of propre.split(/[,;\n]/)) {
    const m = paire.match(/^\s*([^\s:=]+@[^\s:=]+)\s*[:=]\s*(\S+)\s*$/);
    if (m) comptes.set(m[1].toLowerCase(), m[2]);
  }
  return comptes;
}

let clesEnCache = null;

async function verifierAccess(request, env) {
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) throw new Error("Access non configuré");
  const jeton = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!jeton) throw new Error("jeton absent");

  const [enteteB64, corpsB64, signatureB64] = jeton.split(".");
  const entete = JSON.parse(texteB64url(enteteB64));
  const corps = JSON.parse(texteB64url(corpsB64));

  const equipe = `https://${env.ACCESS_TEAM_DOMAIN}`;
  if (entete.alg !== "RS256") throw new Error("algorithme");
  if (corps.iss !== equipe) throw new Error("émetteur");
  if (![].concat(corps.aud).includes(env.ACCESS_AUD)) throw new Error("audience");
  if (!corps.exp || corps.exp * 1000 < Date.now()) throw new Error("expiré");

  if (!clesEnCache) {
    const r = await fetch(`${equipe}/cdn-cgi/access/certs`);
    clesEnCache = (await r.json()).keys;
  }
  const jwk = clesEnCache.find((k) => k.kid === entete.kid);
  if (!jwk) {
    clesEnCache = null; // clés renouvelées par Cloudflare : on relira la liste la prochaine fois
    throw new Error("clé inconnue");
  }
  const cle = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valide = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    cle,
    octetsB64url(signatureB64),
    new TextEncoder().encode(`${enteteB64}.${corpsB64}`)
  );
  if (!valide) throw new Error("signature");
  return corps.email;
}

function octetsB64url(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

const texteB64url = (s) => new TextDecoder().decode(octetsB64url(s));
