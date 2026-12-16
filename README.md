# Actu — actualité sans pub

Agrège des flux RSS/Atom dans une seule interface : même mise en page pour toutes les sources, aucun script ni pub tiers, articles lisibles en entier dans l'app quand le flux les fournit.

## Lancer

```bash
python3 fil_actu.py
```

Le terminal affiche deux adresses : une pour ce Mac, une pour le téléphone (même wifi). Sur iPhone, Safari → Partager → « Sur l'écran d'accueil » pour l'avoir comme une app.

Les flux sont relus toutes les 15 minutes, ou à la demande avec le bouton ↻.

## Régler

Tout se passe dans `flux.json` :

- `flux` : nom, section et adresse de chaque flux. Ajouter une ligne suffit.
- `sections` : ordre des onglets.
- `lieux` : filtres International, France, Bretagne, Redon, Colombie. Un flux peut avoir un lieu fixe (`lieu`) ou un lieu par défaut (`lieu_par_defaut`) ; les mots-clés de `lieux.motscles` (sensibles à la casse) et les rubriques « international/monde » complètent. Redon compte aussi dans Bretagne, Bretagne dans France, Colombie dans International.
- `reglages` : ancienneté maximale (jours), nombre d'articles par source, fréquence de mise à jour.
- `exclure` : expressions qui écartent un article selon son titre, sa catégorie ou son adresse (bons plans, contenus sponsorisés, codes promo…). Le pied de page indique combien ont été écartés.

## Ce que fait le nettoyage

- Résumés réduits à du texte brut, coupés à la même longueur.
- Articles complets (quand le flux les contient) passés par une liste blanche de balises : paragraphes, titres, listes, citations, liens, images. Scripts, iframes, vidéos, blocs marqués pub/sponsor/newsletter/partage et pixels de suivi sont retirés.
- La page interdit tout script et toute iframe externes (Content-Security-Policy) et n'envoie pas de référent aux sites d'images.

Le bouton « Sur le site ↗ » ouvre l'article d'origine, avec la pub de la source.

## Sans serveur

`python3 fil_actu.py collecter` met à jour `public/` une fois. Le dossier peut alors être servi par n'importe quel hébergement statique.
