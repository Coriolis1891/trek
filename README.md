# Sentiers à Pied 🥾🏃🎒

Application mobile (web installable, « PWA », et application iPhone) pour préparer et suivre ses sorties de **course à pied**, de **randonnée** et de **trek** sur les sentiers, avec un **niveau de difficulté**, une **durée estimée**, et la possibilité de **découvrir des tracés** : sentiers balisés connus (GR, PR…), parcours publiés par d'autres coureurs et randonneurs, traces GPS publiques.

## Fonctionnalités

- **Trois activités** : 🏃 Course à pied · 🥾 Randonnée · 🎒 Trek (sac chargé, plusieurs jours).
- **Boucle par durée ou par distance** : « je veux courir 1 h » → l'application cherche une vraie boucle (sans allers-retours) **ajustée au dénivelé réel**, ou choisissez les kilomètres (2 à 60 km). Bouton « ↻ Autre » pour une autre proposition.
- **A → B** avec étapes : départ + arrivée (adresse, coordonnées, « ma position » ou toucher la carte), étapes ajoutées en touchant la carte.
- **Profil de calcul « à pied »** (BRouter, `profiles/pied.brf`) : privilégie sentiers, chemins et **itinéraires balisés** (GR, GR de Pays, PR) ; évite les routes fréquentées et les voies interdites aux piétons ; option « éviter le bitume » pour le trail.
- **Niveau** : 🌱 Débutant (sentiers T1–T2), 🥾 Confirmé (jusqu'à T3), 🏔️ Expert (itinéraires alpins T4–T5), selon l'échelle de difficulté des sentiers de montagne (SAC).
- **Rythme** : 🐢 Tranquille · 🚶 Normal · ⚡ Rapide — en allure (min/km) pour la course, en km/h et mètres de dénivelé par heure pour la marche.
- **Durée** :
  - randonnée et trek : règle de calcul des temps de marche (norme DIN 33466 : plat, montées, descentes) + pauses conseillées ;
  - course : « km-effort » (100 m de montée = 1 km) avec votre allure à plat ;
  - heure de départ → heure d'arrivée et alerte si vous finissez après le **coucher du soleil**.
- **Trek sur plusieurs jours** : choisissez vos heures de marche par jour, le parcours est **découpé en étapes** (distance, durée, D+/D− par jour, ⛺ sur la carte) et « 🛖 Où dormir ? » cherche refuges, abris et campings le long du trajet.
- **Difficulté** 🟢 Facile · 🔵 Moyen · 🔴 Difficile · ⚫ Très difficile : distance, dénivelé, km-effort, pente maximale, cotation SAC des sentiers, part balisée, bitume, routes fréquentées ; alerte si le parcours dépasse votre niveau.
- **🌍 Découvrir** (zone visible de la carte) :
  - 🚩 **Sentiers balisés connus** : itinéraires OpenStreetMap (GR, GR de Pays, PR, parcours de trail et sportifs, sentiers raquettes), avec leur balisage, **et itinéraires de randonnée officiels recensés par l'IGN** (plans départementaux de randonnée, parcs nationaux et régionaux, sentiers de découverte) ; calque « sentiers balisés » sur la carte ;
  - ⭐ **Grands classiques** : catalogue de treks célèbres, en France et à l'étranger (GR 20, Tour du Mont-Blanc, GR 54, GR 10, GR 34, Compostelle GR 65 et Camino Francés, Stevenson, Sentier cathare, Tour du Mont Rose, Alta Via 1, West Highland Way, Laugavegur, Kungsleden…), chargés depuis OpenStreetMap et découpés automatiquement en étapes ;
  - 👥 **Communauté** : parcours publiés par les utilisateurs de l'application ;
  - 🛰️ **Traces GPS publiques** déposées sur OpenStreetMap par d'autres coureurs et randonneurs (les traces de vélo ou de voiture sont écartées d'après leur vitesse) ;
  - filtres par activité et par distance ; un tracé s'ouvre comme un parcours : profil altimétrique, difficulté, durée, guidage, GPX, enregistrement.
- **👥 Publier** un de vos parcours pour la communauté (voir ci-dessous).
- **Lieux utiles** (OpenStreetMap + Wikipédia) : 🚰 eau potable et sources, 🛖 refuges et abris, ⛺ campings et gîtes, ⛰️ sommets et cols, points de vue, patrimoine, pique-nique, toilettes, ravitaillement, gares et bus, pharmacies et défibrillateurs…
- **Signalements** (⚠️) : passage exposé, arbre tombé, passage interdit ou privé (contourné par les calculs suivants), sentier effacé, éboulis, boue, patous et troupeaux… avec alerte vocale à l'approche.
- **🔒 Verrouillage de l'écran (mode « Poche »)** pendant l'enregistrement et le guidage : écran noir qui ignore tous les touchers (téléphone en main, au bras, en poche, sous la pluie), le GPS continue et rien ne peut arrêter le tracé par erreur ; le bouton « retour » d'Android est bloqué ; appui long de 1,5 s pour déverrouiller. Sur le navigateur, une confirmation est demandée si on ferme la page pendant un enregistrement, et un enregistrement interrompu peut toujours être repris.
- **Guidage virage par virage** (voix, vue 3D), **cartes hors ligne** (Plan IGN), **partage** par lien, **export/import GPX**, **enregistrement GPS** de vos sorties (allure en min/km pour la course) et **historique** automatique.

Tout est stocké sur le téléphone (pas de compte, pas de serveur à vous). Seuls les parcours que vous choisissez de publier deviennent publics.

> Les durées et difficultés sont des estimations : adaptez toujours la sortie à votre forme, à la météo et à l'état des sentiers. En montagne, renseignez-vous sur les conditions avant de partir.

## Parcours de la communauté : comment ça marche

Il n'y a pas de serveur : les parcours partagés sont rangés dans ce dépôt, dans [`community/parcours.json`](community/parcours.json), que l'application lit.

1. Dans l'application, ouvrez un parcours puis **« 👥 Publier »** : nom, activité, description, pseudo.
2. Une page GitHub s'ouvre avec le tracé déjà rempli : appuyez sur **« Submit new issue »** (compte GitHub gratuit nécessaire).
3. La GitHub Action [`community.yml`](.github/workflows/community.yml) lit le tracé et :
   - s'il vient du propriétaire du dépôt (ou d'un collaborateur) : le publie aussitôt ;
   - sinon : ajoute l'étiquette **« à valider »** ; le propriétaire vérifie puis ajoute l'étiquette **« validé »** → publié.
4. Pour retirer un parcours : ajoutez l'étiquette **« retiré »** à son issue.

Le parcours apparaît dans « 🌍 Découvrir → 👥 Communauté » quelques minutes plus tard.

## Mettre l'application en ligne (gratuit)

L'app doit être servie en **HTTPS** pour la géolocalisation et l'installation.

**GitHub Pages** : *Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`*. L'adresse sera `https://coriolis1891.github.io/trek/` (déjà utilisée pour les liens partagés depuis l'application iPhone, voir `native.js`).

## L'installer sur le téléphone

- **Android (Chrome)** : ouvrez l'adresse → menu ⋮ → « Installer l'application » / « Ajouter à l'écran d'accueil ».
- **iPhone (Safari)** : ouvrez l'adresse → bouton Partager → « Sur l'écran d'accueil ».
- **Application iPhone** (GPS écran verrouillé) : voir **[IPHONE.md](IPHONE.md)**.

## Tester sur l'ordinateur

```bash
python3 -m http.server 8000
```
puis ouvrez http://localhost:8000

## Services utilisés (gratuits, sans clé)

| Rôle | Service |
|---|---|
| Calcul d'itinéraire | [BRouter](https://brouter.de) — profil `pied.brf` écrit pour la course, la randonnée et le trek |
| Recherche d'adresse | [Géoplateforme IGN](https://geoservices.ign.fr/documentation/services/services-geoplateforme/geocodage) (France) + [Photon](https://photon.komoot.io) (monde) |
| Sentiers balisés, points d'intérêt | [Overpass API](https://overpass-api.de) (OpenStreetMap, 4 serveurs essayés en cascade) + [Wikipédia](https://fr.wikipedia.org) |
| Itinéraires de randonnée officiels | [IGN – BD TOPO « itinéraires autres »](https://geoservices.ign.fr/bdtopo) (service WFS de la Géoplateforme) |
| Calque des sentiers balisés | [Waymarked Trails](https://hiking.waymarkedtrails.org) |
| Traces GPS publiques | [API OpenStreetMap](https://wiki.openstreetmap.org/wiki/API_v0.6#Retrieving_GPS_points) (traces déposées publiquement par les contributeurs) |
| Altitudes des tracés | [Altimétrie IGN](https://geoservices.ign.fr/documentation/services/services-geoplateforme/altimetrie) (France) + [Open-Meteo](https://open-meteo.com/en/docs/elevation-api) (monde) |
| Vue 3D | [MapLibre GL](https://maplibre.org) + relief [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) |
| Cartes | Plan IGN, photos aériennes IGN, OpenStreetMap, OpenTopoMap |

Chaque requête a un délai maximum et peut être annulée (bouton « Annuler »). Ce sont des services communautaires : merci d'en faire un usage raisonnable.

## Structure

```
index.html            interface
style.css             styles (mobile d'abord, panneau latéral sur grand écran)
app.js                logique (carte, calcul, boucle, activité, difficulté, durée, étapes de trek, POI, sauvegarde, GPX)
discover.js           découvrir : sentiers balisés (OSM + IGN), grands classiques, communauté, traces GPS publiques, publication
extras.js             navigation guidée, cartes hors ligne, partage, import GPX
rides.js              enregistrement GPS de sorties, Mes créations, Historique
reports.js            signalements (carte, guidage, historique)
native.js             pont avec l'application iPhone (Capacitor)
sw.js                 service worker (ouverture hors ligne)
manifest.webmanifest  installation sur l'écran d'accueil
profiles/pied.brf     profil de calcul BRouter « à pied »
community/            parcours publiés par la communauté
scripts/              préparation de l'app iPhone, publication des parcours (GitHub Action)
icons/                icônes
```

---
Powered by **F.CHAZE**
