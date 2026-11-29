# OCEANOVA

Explorez, identifiez et protégez la biodiversité marine en communauté.

Application web (mobile d'abord) et petite passerelle vers les bases scientifiques de référence, sans clé ni dépendance :

- **TAXONOMIA AI** (laboratoire) : espèces importées et vérifiées par les chercheurs, avec profondeurs, années et carte des occurrences (positions floutées pour les espèces sensibles) ;
- **WoRMS** (World Register of Marine Species) : noms valides, noms communs, classification ;
- **iNaturalist** : photos d'espèces, uniquement sous licence libre (Creative Commons ou CC0), toujours affichées avec l'auteur et la licence ;
- **OBIS** (Ocean Biodiversity Information System) : espèces réellement observées par zone, nombre d'occurrences publiées, catégorie de la Liste rouge quand OBIS la fournit.

## Règles

- Aucun nom ni chiffre inventé : chaque valeur vient d'une réponse réellement reçue, sinon le champ reste vide.
- Chaque fiche indique sa source et sa date de lecture.
- Une occurrence OBIS atteste une présence publiée, pas une abondance ; son absence ne prouve rien.
- Une fonction pas encore construite est affichée « Prévu ».

## Lancer

```
npm start        # http://localhost:3000
npm test         # tests contre de faux serveurs WoRMS et OBIS
```

Variables facultatives : `PORT`, `WORMS_API`, `OBIS_API`, `TAXONOMIA_API` (par défaut l'API TAXONOMIA sur Render), `TAXONOMIA_WEB` (adresse de l'interface TAXONOMIA, pour les liens), `UPSTREAM_TIMEOUT_MS`, `TAXONOMIA_TIMEOUT_MS`.

## Points d'accès

| Adresse | Rôle |
| --- | --- |
| `/api/sante` | État du service et des sources |
| `/api/catalogue?groupe=poissons&zone=golfe-de-guinee&page=0` | Espèces observées (OBIS) avec noms communs (WoRMS) |
| `/api/espece/{AphiaID}` | Fiche en direct : WoRMS + OBIS |
| `/api/recherche?q=mola` | Recherche par nom scientifique ou commun (WoRMS) |
| `/api/photos?nom=Mola%20mola&galerie=1` | Photos sous licence libre (iNaturalist), avec crédit |
| `/api/totaux?zone=monde` | Nombre d'espèces observées par groupe (statistiques OBIS) |
| `/api/labo/especes?q=&page=1` | Catalogue du laboratoire TAXONOMIA |
| `/api/labo/espece/{uuid}` | Fiche du laboratoire : classification, profondeurs, années, points d'occurrence |

Groupes : `poissons`, `mammiferes`, `mollusques`, `crustaces`, `tortues`, `cnidaires`, `echinodermes`, `eponges`, `algues`, `vers`, `oiseaux`. Zones : `monde`, `golfe-de-guinee`, `cote-d-ivoire` (rectangles approximatifs).

## Déploiement

Render, service web Node gratuit : voir `render.yaml`. Le service gratuit s'endort après 15 minutes sans visite ; le premier chargement prend alors environ une minute.
