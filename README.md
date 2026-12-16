# Actu — actualité sans pub

Agrège des flux RSS/Atom dans une seule interface : même mise en page pour toutes les sources, aucun script ni pub tiers, articles lisibles en entier dans l'app quand le flux les fournit.

## Lancer

```bash
python3 fil_actu.py
```

Le serveur local montre le premier compte (ou `COMPTE=<nom> python3 fil_actu.py`). Le terminal affiche deux adresses : une pour ce Mac, une pour le téléphone (même wifi). Sur iPhone, Safari → Partager → « Sur l'écran d'accueil » pour l'avoir comme une app.

Les flux sont relus toutes les 15 minutes. Tirer la liste vers le bas recharge les derniers articles publiés.

## En ligne : Cloudflare Pages + Access

GitHub Actions collecte les flux toutes les 15 minutes et publie `public/` (le site) et `functions/` (la gestion des flux) sur Cloudflare Pages, projet `fil-actu`. Cloudflare Access ferme le site : seules les adresses e-mail autorisées s'y connectent.

## Plusieurs comptes

Chaque personne a son dossier `comptes/<nom>/flux.json` : ses flux, ses thèmes, ses lieux. La collecte télécharge chaque adresse une fois et produit `public/donnees/<nom>/articles.json` pour chacun ; les contenus complets (`public/contenu/`) sont communs.

Le site ne sert jamais `donnees/` en direct : l'app demande `api/articles`, et la fonction `functions/api/articles.js` vérifie le jeton Access, retrouve le compte de l'e-mail connecté dans le secret `COMPTES` puis renvoie ses articles, et seulement les siens. Les e-mails restent ainsi hors du dépôt.

Ajouter quelqu'un :
1. créer `comptes/<nom>/flux.json` (copier un compte existant et l'adapter) ;
2. dans Cloudflare Access, ajouter son e-mail à la policy de l'application ;
3. dans le secret `COMPTES` du projet Pages, ajouter `"son@email": "<nom>"`, puis republier.

Le bouton liste (en haut à droite) ouvre la gestion des flux : retirer, ajouter (adresse, nom, thème, lieu). La fonction `functions/api/flux.js` vérifie la connexion Access puis modifie le `flux.json` du compte connecté sur GitHub avec une clé gardée côté serveur ; la collecte repart et le site est à jour 1 à 2 minutes plus tard.

Réglages :
- secrets du dépôt GitHub : `CLOUDFLARE_API_TOKEN` (permission Cloudflare Pages : Edit), `CLOUDFLARE_ACCOUNT_ID` ;
- `wrangler.toml` : `ACCESS_TEAM_DOMAIN`, le nom d'équipe Access ;
- secrets du projet Pages : `ACCESS_AUD` (AUD Tag de l'application Access), `GITHUB_TOKEN` (fine-grained, dépôt `fil-actu` seul, Contents : Read and write) et `COMPTES` (voir plus haut).

## Régler

Tout se passe dans `comptes/<nom>/flux.json` :

- `flux` : nom, section et adresse de chaque flux. Ajouter une ligne suffit.
- `sections` : ordre des onglets.
- `rubriques` : mots qui rangent aussi dans une catégorie les articles des autres flux, quand l'adresse (`lemonde.fr/sport/…`) ou une catégorie RSS commence par l'un d'eux. Ex. `"Sport": ["sport", "deportes"]`. Se règle depuis l'app (bouton « Rubriques » de chaque catégorie).
- `lieux` : filtres International, France, Bretagne, Redon, Colombie. Un flux peut avoir un lieu fixe (`lieu`) ou un lieu par défaut (`lieu_par_defaut`) ; les mots-clés de `lieux.motscles` (sensibles à la casse) et les rubriques « international/monde » complètent. Redon compte aussi dans Bretagne, Bretagne dans France, Colombie dans International.
- `reglages` : ancienneté maximale (jours), nombre d'articles par source, fréquence de mise à jour.
- `exclure` : expressions qui écartent un article selon son titre, sa catégorie ou son adresse (bons plans, contenus sponsorisés, codes promo…). Le pied de page indique combien ont été écartés.

## Ce que fait le nettoyage

- Résumés réduits à du texte brut, coupés à la même longueur.
- Articles complets (quand le flux les contient) passés par une liste blanche de balises : paragraphes, titres, listes, citations, liens, images. Scripts, iframes, vidéos, blocs marqués pub/sponsor/newsletter/partage et pixels de suivi sont retirés.
- La page interdit tout script et toute iframe externes (Content-Security-Policy) et n'envoie pas de référent aux sites d'images.

Le bouton « Sur le site ↗ » ouvre l'article d'origine, avec la pub de la source.

## Sans serveur

`python3 fil_actu.py collecter` met à jour `public/` une fois. L'app lit ses articles via `api/articles` : un hébergement purement statique doit donc fournir cette route (fonction Cloudflare, ou le serveur local).
