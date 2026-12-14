# M3U8 Sniffer

Extension pour Chrome et Brave qui :

1. **trouve tous les liens vidéo M3U8 (HLS)** d'une page, même les plus cachés, et donne les commandes prêtes à l'emploi pour les télécharger ;
2. **relaie la vidéo d'un onglet vers Stream Relay** (ou VLC, ou n'importe quel lecteur IPTV) quand le lien ne marche que dans le navigateur : ton PC lit la vidéo et la redistribue sur ton réseau.

> Version actuelle : **1.2.0**
>
> ### [⬇ Télécharger M3U8-Sniffer.zip](https://github.com/Sc4ros/M3U8-Sniffer/releases/latest/download/M3U8-Sniffer.zip)
> Toutes les versions : [Releases](https://github.com/Sc4ros/M3U8-Sniffer/releases)

---

## Sommaire

- [Ce que ça fait, en bref](#ce-que-ça-fait-en-bref)
- [Installation](#installation)
- [Utilisation](#utilisation)
- [Le relais pas à pas](#le-relais-pas-à-pas)
- [Comment ça marche](#comment-ça-marche)
- [Les cas difficiles gérés](#les-cas-difficiles-gérés)
- [Le programme relais (relais-pc)](#le-programme-relais-relais-pc)
- [Dépannage](#dépannage)
- [Limites](#limites)
- [Sécurité et vie privée](#sécurité-et-vie-privée)
- [Organisation des fichiers](#organisation-des-fichiers)
- [Licence](#licence)

---

## Ce que ça fait, en bref

| Besoin | Solution |
|---|---|
| « Je veux le lien `.m3u8` de cette vidéo » | Onglet **Liens** → **Copier le lien** |
| « Je veux la télécharger » | Onglet **Liens** → **Plus ▾** → commande yt-dlp, ffmpeg ou N_m3u8DL-RE, avec les bons headers |
| « Le lien marche dans le navigateur mais pas dans VLC / Stream Relay » | Onglet **Relais** → **Démarrer le relais** → coller le lien du relais dans Stream Relay |

---

## Installation

### 1. L'extension

1. Télécharge **[M3U8-Sniffer.zip](https://github.com/Sc4ros/M3U8-Sniffer/releases/latest/download/M3U8-Sniffer.zip)** (dernière version) et décompresse-le (clic droit → **Extraire tout**). Range le dossier à un endroit où il restera : l'extension tourne depuis ce dossier.
2. Ouvre `chrome://extensions` (ou `brave://extensions` sur Brave).
3. Active le **Mode développeur** (en haut à droite).
4. Clique sur **Charger l'extension non empaquetée** et choisis le dossier **M3U8-Sniffer** (celui qui contient `manifest.json`).
5. Épingle l'icône violette dans la barre d'outils pour l'avoir sous la main.

Les onglets déjà ouverts sont pris en charge automatiquement, mais un F5 ne fait pas de mal.

**Mise à jour :** télécharge le nouveau ZIP, remplace les fichiers du dossier par les nouveaux, clique sur la flèche ↻ de l'extension dans `chrome://extensions`, puis recharge les pages vidéo.

### 2. Le programme relais (seulement pour le relais)

Il faut **Node.js** (version 18 ou plus) : https://nodejs.org → version « LTS ».

Rien d'autre à installer : le programme n'a aucune dépendance.

---

## Utilisation

Clique sur l'icône de l'extension. Le popup a trois onglets.

L'icône elle-même affiche un **badge** :
- **nombre violet** = nombre de liens trouvés sur la page ;
- **ON vert** = cet onglet est en train d'être relayé.

### Onglet 📡 Relais

C'est l'onglet principal. Il s'adapte à la situation :

| Situation | Ce que tu vois |
|---|---|
| Le programme relais n'est pas lancé | Les 3 étapes pour le lancer |
| Prêt à relayer | Si une vidéo est détectée, le **nom de la chaîne** (modifiable) et le gros bouton **▶ Démarrer le relais** (Entrée marche aussi) |
| Relais en cours | Un voyant, le lien à copier, **↻ Recharger la page** et **■ Arrêter** |

Le voyant :
- 🟢 **Ça marche** : la vidéo arrive, avec la durée déjà relayée ;
- 🟠 **En attente de la vidéo** : le relais est prêt mais rien n'est encore arrivé (lance la vidéo) ;
- 🔴 **Plus rien ne passe depuis…** : la vidéo s'est arrêtée (voir [Dépannage](#dépannage)).

En bas, la liste des **autres chaînes relayées** dans d'autres onglets, avec **Copier** et **Voir** (qui t'amène sur l'onglet).

### Onglet 🔗 Liens

La liste des vidéos trouvées sur la page, avec un titre clair :
- « Vidéo · plusieurs qualités (jusqu'à 1080p) » : la playlist principale, à prendre en priorité ;
- « Vidéo en direct » / « Vidéo » : une qualité précise ;
- « Lien refusé » : le serveur a refusé l'accès hors du site.

Pour chaque vidéo :
- **📋 Copier le lien** ;
- **⬇ .m3u8** : enregistre la playlist (les liens relatifs sont réécrits en liens complets) ;
- **Plus ▾** : les commandes **yt-dlp**, **ffmpeg** et **N_m3u8DL-RE**, les headers, la liste des qualités, des pistes audio et sous-titres, et les infos techniques (chiffrement, DRM, d'où vient le lien).

En haut : **Tout copier** et **Effacer**. Les liens qui ne sont pas des vidéos sont cachés derrière un bouton.

### Onglet ⚙️ Réglages

- **Format des commandes** : PowerShell (Windows) ou Bash (Mac / Linux).
- **Ajouter ma connexion au site (cookies)** : pour les vidéos qui demandent d'être connecté. ⚠️ Les commandes contiennent alors ta session : ne les partage pas.
- **Page d'état du relais**.
- **Exporter la liste** des liens trouvés.

---

## Le relais pas à pas

1. Double-clique sur **`relais-pc/Lancer le relais.bat`** et laisse la fenêtre noire ouverte.
   La première fois, Windows demande l'accès au réseau : coche **Réseaux privés**, puis **Autoriser**.
2. Ouvre la page de la chaîne dans le navigateur et **lance la vidéo**.
3. Clique sur l'extension → onglet **Relais** → **▶ Démarrer le relais**.
   Donne un nom simple à la chaîne : il fait partie du lien, donc garde le même nom pour garder le même lien.
4. Attends le voyant vert **Ça marche**, puis **📋 Copier le lien**. Il ressemble à :
   ```
   http://192.168.1.x:8787/live/ma-chaine.m3u8
   ```
5. Dans Stream Relay, ajoute ce lien comme un **lien M3U**. Il marche aussi dans VLC ou n'importe quel lecteur IPTV de ton réseau.

**Pendant le relais :**
- L'onglet doit **rester ouvert et en lecture**.
- Pour ne pas l'entendre : **clic droit sur l'onglet → Couper le son du site**. Ne mets pas la vidéo en pause et ne baisse pas le son dans le lecteur : le navigateur pourrait arrêter de charger la vidéo.
- Idéalement, mets l'onglet dans **sa propre fenêtre** (fais-le glisser hors de la barre d'onglets) et ne la réduis pas.
- Le PC doit rester allumé, sans mise en veille.

**Page d'état :** http://localhost:8787/ montre toutes les chaînes relayées, leur état, la source utilisée et leurs liens. Elle se met à jour toute seule et marche aussi depuis un autre appareil du réseau.

---

## Comment ça marche

### Vue d'ensemble

```mermaid
flowchart LR
    subgraph Navigateur
        P["Page du site + lecteur vidéo<br/>(inject.js)"] --> C["content.js"]
        C --> B["background.js<br/>(service worker)"]
        B --> UI["Popup"]
    end
    B -- "morceaux de vidéo<br/>POST 127.0.0.1:8787" --> R["relais.js<br/>(programme sur le PC)"]
    R -- "lien M3U8<br/>sur le réseau local" --> S["Stream Relay / VLC"]
```

| Fichier | Rôle |
|---|---|
| `inject.js` | Tourne **dans la page** elle-même (monde « MAIN »), à côté du lecteur du site. Il voit passer tout ce que le lecteur charge. |
| `content.js` | Fait le pont entre la page et l'extension (monde isolé). |
| `background.js` | Le cœur de l'extension : il collecte les liens, vérifie les playlists, retient les headers et envoie les morceaux au programme relais. |
| `popup.*` | L'interface. |
| `relais-pc/relais.js` | Le programme relais qui fabrique le lien M3U8 sur le réseau. |

### La détection des liens

Un lien est repéré de plusieurs façons, en même temps :

1. **Par le réseau** (`webRequest`) : chaque requête de l'onglet est examinée. Un lien est retenu si l'adresse contient `.m3u8` **ou** si le serveur annonce un type HLS (`application/vnd.apple.mpegurl`, `application/x-mpegURL`…), même quand l'adresse ne le laisse pas deviner.
2. **Dans la page** (`inject.js`) :
   - les réponses de `fetch` et `XMLHttpRequest` sont lues : si elles commencent par `#EXTM3U`, c'est une playlist ; si c'est du JSON ou du texte, on y cherche des liens ;
   - `URL.createObjectURL` est surveillé pour les playlists créées en mémoire (`blob:`) ;
   - les balises `<video>` / `<source>` et leur `src` ;
   - le code de la page (scripts, attributs) est scanné, y compris les liens **masqués** : `\/`, `/`, `%2F`, et **base64** (`aHR0c…`).
3. **Dans toutes les iframes**, même venant d'un autre site.

Ensuite, `background.js` **vérifie** chaque lien en le téléchargeant avec les bons headers :
- playlist principale → liste des qualités, débits, codecs, pistes audio et sous-titres ;
- playlist d'une qualité → durée, direct ou pas, chiffrement ;
- chiffrement **AES-128** → signalé (les outils le gèrent seuls) ;
- **DRM** (Widevine, FairPlay, SAMPLE-AES) → signalé.

Les **headers réels** envoyés par le navigateur (Referer, Origin, User-Agent, et cookies / Authorization si l'option est cochée) sont retenus pour chaque lien et ajoutés aux commandes. C'est ce qui permet de télécharger les flux protégés par Referer.

### Le relais

Le problème : certains flux ne marchent **que dans le navigateur** (jeton lié à la session, protection anti-hotlink, partage entre spectateurs…). Copier le lien ne suffit pas.

La solution : **ne pas retélécharger la vidéo**, mais **recopier ce que le lecteur du site reçoit déjà**.

1. Quand le relais est activé sur un onglet, `inject.js` garde une copie de chaque morceau chargé par le lecteur.
2. Les morceaux passent par `content.js` puis `background.js`, qui les envoie **dans l'ordre** au programme relais : `POST http://127.0.0.1:8787/push/<nom>/...`.
3. Le programme relais range les morceaux dans une **fenêtre glissante** (les 8 derniers) et fabrique une **playlist M3U8 en direct** : `http://<ip-du-pc>:8787/live/<nom>.m3u8`.
4. Stream Relay (ou VLC) lit cette playlist comme n'importe quelle chaîne IPTV.

Le site ne voit que ton navigateur qui regarde la vidéo normalement : aucune connexion en plus.

Ce que le relais gère :
- **changement de qualité** par le lecteur → discontinuité propre dans la playlist ;
- **clé de chiffrement** et **segment d'initialisation** recopiés et servis par le relais ;
- **morceau en retard** → le relais l'attend jusqu'à 20 secondes avant de le servir ;
- **adresses du flux qui changent** → numérotation propre au relais, indépendante du site ;
- **plusieurs chaînes en même temps**, chacune avec son nom.

### Les deux sources du relais : liens et entrée du lecteur

Le relais a **deux façons** de récupérer la vidéo, et choisit tout seul :

| Source | Quand | Comment |
|---|---|---|
| **Liens** (par défaut) | Le lecteur télécharge des morceaux HLS classiques | Copie des playlists et des morceaux au moment où ils sont téléchargés |
| **Entrée du lecteur** (secours) | Plus aucun morceau n'arrive par les liens alors que la vidéo tourne : partage entre spectateurs (P2P), adresses qui changent, lecteur exotique | Copie des données au moment où elles entrent dans le lecteur vidéo (`MediaSource` / `SourceBuffer.appendBuffer`) |

**L'entrée du lecteur** marche quelle que soit l'origine des morceaux, puisque tout finit par entrer dans le lecteur. L'image et le son y arrivent séparés (fMP4) : le relais lit les boîtes MP4 (`moof`, `tfdt`, `trun`…) pour retrouver la durée de chaque morceau, aligne image et son dans le temps, et publie une playlist principale avec une piste vidéo et une piste audio. Stream Relay sait les réunir.

Le passage en mode « entrée du lecteur » se fait automatiquement après environ 10 secondes sans morceau par les liens. **Le lien à coller ne change pas.** La page d'état et le popup indiquent quelle source est utilisée.

---

## Les cas difficiles gérés

| Cas | Comment |
|---|---|
| Adresse sans `.m3u8` (jetons, adresses brouillées) | Détection par le type annoncé par le serveur **et** par le contenu (`#EXTM3U`) |
| Lien caché dans une réponse JSON | Lecture des réponses fetch/XHR, liens échappés `\/`, `/`, encodés `%2F`, **base64** `aHR0c…` |
| Playlist créée en mémoire (`blob:`) | Surveillance de `URL.createObjectURL`, enregistrement du `.m3u8` + commande ffmpeg locale |
| Lecteur dans une **iframe** (même d'un autre site) | Scripts injectés dans toutes les frames |
| Protection **Referer / Origin / User-Agent** | Vrais headers retenus et ajoutés aux commandes |
| Flux réservé aux connectés / **jeton Authorization** | Option « cookies » dans les réglages |
| Service Worker du site | Requêtes rattachées à l'onglet |
| Playlist principale | Liste des qualités (résolution, débit, codecs), pistes audio et sous-titres |
| Morceaux déguisés en images (`.jpg`, `.png`…) | `-allowed_extensions ALL` dans ffmpeg (ffmpeg ≥ 7.1 : ajoute aussi `-extension_picky 0` si besoin) |
| Chiffrement AES-128 | Signalé ; les outils déchiffrent seuls si la clé est accessible |
| DRM (Widevine, FairPlay, SAMPLE-AES) | Signalé : pas téléchargeable en clair, l'extension ne contourne pas les DRM |
| Liens relatifs dans le `.m3u8` enregistré | Réécrits en liens complets |
| Page ouverte avant l'installation | Injection automatique dans les onglets existants |
| Flux qui ne marche que dans le navigateur | **Relais** vers le réseau local |
| Partage entre spectateurs (P2P) | Relais par **l'entrée du lecteur** |

---

## Le programme relais (relais-pc)

Un seul fichier, `relais.js`, en Node.js, **sans aucune dépendance**. `Lancer le relais.bat` vérifie que Node est installé, puis le lance.

### Réglages

| Variable d'environnement | Défaut | Rôle |
|---|---|---|
| `PORT` | `8787` | Port d'écoute |
| `HOST` | `0.0.0.0` | Adresse d'écoute (`127.0.0.1` pour n'accepter que le PC lui-même) |

### Adresses

| Adresse | Rôle |
|---|---|
| `GET /` | Page d'état (se rafraîchit toute seule) |
| `GET /info` | État en JSON : chaînes, nombre de morceaux, source, durée relayée, âge du dernier morceau |
| `GET /live/<nom>.m3u8` | **Le lien à donner à Stream Relay** |
| `GET /live/<nom>/video.m3u8`, `/live/<nom>/audio.m3u8` | Pistes séparées (mode entrée du lecteur) |
| `GET /f/<nom>/<id>` | Les morceaux, clés et segments d'initialisation |
| `POST /push/<nom>/reset\|playlist\|file\|mse` | Réception depuis l'extension, **acceptée seulement depuis le PC lui-même** |

### Mémoire

- morceaux gardés 4 minutes au plus, 500 Mo au total au maximum ;
- segments d'initialisation et clés gardés tant que la chaîne existe ;
- playlist publiée : les 8 derniers morceaux.

L'adresse du PC affichée est choisie automatiquement parmi les cartes réseau, en écartant les cartes virtuelles (VirtualBox, VMware, Hyper-V, WSL, Docker, VPN…).

---

## Dépannage

| Problème | Solution |
|---|---|
| Aucun lien trouvé | Lance la vidéo : beaucoup de lecteurs ne chargent le lien qu'au clic sur Play. Sinon recharge la page (F5). |
| « Le programme relais est éteint » | Lance `relais-pc/Lancer le relais.bat` et laisse la fenêtre ouverte. |
| « Node.js n'est pas installé » | Installe la version LTS depuis https://nodejs.org, puis relance le `.bat`. |
| Voyant 🟠 qui reste orange | La vidéo n'est pas lancée, ou le lecteur n'a encore rien chargé : lance la lecture. |
| Voyant 🔴 « Plus rien ne passe » | Va sur l'onglet : la vidéo est-elle en pause ? Remets le son dans le lecteur (coupe plutôt l'onglet). Si rien ne revient : **↻ Recharger la page**, relance la vidéo et redémarre le relais avec le **même nom**. |
| La vidéo se met en pause quand je change d'onglet | Mets l'onglet dans sa propre fenêtre et ne la réduis pas. Laisse le son du lecteur allumé et coupe plutôt l'onglet. |
| Stream Relay / VLC ne lit pas le lien | Vérifie que le PC et l'appareil sont sur le même réseau, que Windows a autorisé **Réseaux privés** pour Node, et ouvre le lien dans VLC sur le PC pour tester. |
| Le lien affiché a une mauvaise adresse IP | Regarde l'adresse dans la fenêtre noire ou sur la page d'état, et remplace-la à la main. |
| La commande yt-dlp / ffmpeg renvoie 403 | Coche l'option cookies dans les Réglages, relance la vidéo dans le navigateur et recopie la commande (les jetons expirent vite). |
| Même VLC est refusé (403) sur un lien IPTV | Le blocage vient du fournisseur (abonnement, limite de connexions, adresse bloquée) : l'extension n'y peut rien. Teste en 4G pour savoir si c'est ta box qui est bloquée. |

---

## Limites

- **DRM** (Widevine, FairPlay) : signalé, jamais contourné. Ces flux ne peuvent être ni téléchargés en clair ni relayés.
- Le relais exige que **l'onglet reste ouvert et en lecture**, et que le PC reste allumé.
- La qualité relayée est **celle choisie par le lecteur du site**.
- Le relais ajoute un peu de retard (le temps d'avoir quelques morceaux d'avance).
- Prévu pour Chrome et Brave (Manifest V3). Firefox n'est pas pris en charge.

---

## Sécurité et vie privée

- L'extension **n'envoie rien à un service extérieur**. Les seules requêtes qu'elle fait elle-même sont la vérification des playlists (vers le site d'origine) et l'envoi au programme relais **sur ton PC** (`127.0.0.1`).
- Le programme relais n'accepte l'envoi de vidéo que **depuis le PC lui-même**. Les autres appareils du réseau peuvent seulement **lire** les chaînes.
- Le relais est visible de **tout ton réseau local**, pas d'Internet. N'ouvre pas le port 8787 sur ta box.
- Avec l'option cookies, les commandes copiées contiennent ta session sur le site : **ne les partage pas**.
- Un lien IPTV contient souvent ton identifiant et ton mot de passe d'abonnement : ne le colle pas n'importe où.

Utilise cet outil pour des contenus auxquels tu as légitimement accès, dans le respect des conditions des sites.

---

## Organisation des fichiers

```
.
├── manifest.json            Déclaration de l'extension (Manifest V3)
├── background.js            Service worker : collecte, vérification, headers, envoi au relais, badge
├── content.js               Pont page ↔ extension
├── inject.js                Dans la page : détection + copie des morceaux pour le relais
├── popup.html / .css / .js  Interface (onglets Relais, Liens, Réglages)
├── icons/                   Icônes 16, 48 et 128 px
└── relais-pc/
    ├── relais.js            Programme relais (Node.js, sans dépendance)
    └── Lancer le relais.bat Lanceur Windows
```

### Permissions demandées

| Permission | Pourquoi |
|---|---|
| `webRequest` | Voir passer les requêtes de l'onglet et leurs headers |
| `webNavigation` | Vider la liste quand tu changes de page |
| `storage` | Retenir tes réglages et l'état du relais |
| `tabs` | Savoir quel onglet est affiché, recharger un onglet |
| `scripting` | Prendre en charge les onglets déjà ouverts à l'installation |
| `<all_urls>` | Les vidéos peuvent venir de n'importe quel site |

---

## Licence

[MIT](LICENSE) : tu peux utiliser, copier, modifier et redistribuer ce code librement, à condition de garder la mention de licence. Le logiciel est fourni tel quel, sans garantie.
