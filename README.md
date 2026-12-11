# Dawn of Empires

RTS isométrique en PixiJS avec build web via Webpack, packaging desktop via Electron
et application iOS via Capacitor.

## Prérequis

- Node.js `^22.22.1 || >=24.11.0`
- `pnpm` 12.29.0 (version fixée dans `package.json`, utilisable via Corepack)

## Installation

```bash
pnpm install
```

La commande `pnpm typecheck` utilise TypeScript 7 (`typescript-native`). L’alias
`typescript` fournit l’API TypeScript 6 à ESLint, qui en dépend encore.

## Développement

```bash
pnpm start
```

Alias disponible :

```bash
pnpm dev
```

## Build web

```bash
pnpm build
```

Pour un build de développement :

```bash
pnpm build:dev
```

## Package desktop

```bash
pnpm dist
```

Alias historique conservé :

```bash
pnpm compile
```

## Développement iOS sur iPhone (USB)

Le projet `ios/` embarque le build web avec Capacitor 8.6.3. Les dépendances natives
sont gérées par Swift Package Manager dans Xcode : CocoaPods n'est pas nécessaire.
Le jeu, ses assets et ses cartes sont copiés dans l'application ; aucun serveur
Webpack ni connexion Wi-Fi au Mac n'est nécessaire pour jouer. L'iPhone utilise
l'orientation paysage.

### Préparer le Mac et l'iPhone

1. Installer **Xcode 26 ou plus récent**, puis l'ouvrir une première fois pour
   accepter sa licence et installer les composants iOS proposés. Les Command Line
   Tools seules ne suffisent pas. Voir les
   [prérequis Capacitor 8](https://capacitorjs.com/docs/v8/getting-started/environment-setup).
2. Dans **Xcode > Settings > Locations > Command Line Tools**, sélectionner Xcode.
   `xcode-select -p` doit pointer vers son dossier `Contents/Developer`, par exemple
   `/Applications/Xcode.app/Contents/Developer`.
3. Ajouter son compte Apple dans **Xcode > Settings > Apple Accounts**.
4. Brancher l'iPhone en USB, le déverrouiller et accepter **Faire confiance à cet
   ordinateur**. Activer **Réglages > Confidentialité et sécurité > Mode développeur**
   sur l'iPhone lorsqu'il est proposé, puis suivre les étapes de redémarrage.
   Voir le [guide Apple](https://developer.apple.com/documentation/xcode/enabling-developer-mode-on-a-device).

### Premier lancement

Depuis la racine du dépôt, après `pnpm install` :

```bash
pnpm ios:dev
```

Cette commande compile le jeu en développement, synchronise les fichiers dans
`ios/App/App/public`, puis ouvre `ios/App/App.xcodeproj` dans Xcode.

Dans Xcode :

1. Attendre la résolution des dépendances Swift Package Manager (internet requis
   pour leur premier téléchargement).
2. Sélectionner le projet **App**, puis la cible **App > Signing & Capabilities**.
3. Garder **Automatically manage signing** activé et choisir son **Team** (son
   compte personnel suffit). L'identifiant configuré est
   `com.pierre50.dawnofempires`. Si Apple le refuse car il est déjà utilisé, choisir
   un identifiant unique dans Xcode et reporter la même valeur dans
   `capacitor.config.json` (`appId`).
4. Sélectionner son iPhone comme destination du schéma **App**, puis cliquer sur
   **▶ Run**. Le schéma utilise la configuration **Debug** pour le lancement.

Avec un compte Apple gratuit, la signature expire après 7 jours : reconstruire et
réinstaller l'app depuis Xcode pour continuer les tests.
Voir les [limites du compte personnel Apple](https://developer.apple.com/help/account/basics/about-your-developer-account/).

### Après une modification du jeu

```bash
pnpm ios:sync
```

Puis cliquer sur **▶ Run** dans Xcode pour réinstaller la version mise à jour.
Le code est embarqué : cette procédure ne fait pas de rechargement à chaud.

Une fois la signature configurée dans Xcode, on peut aussi compiler, choisir un
appareil et lancer l'application depuis le terminal :

```bash
pnpm ios:run
```

| Commande           | Fonction                                                       |
| ------------------ | -------------------------------------------------------------- |
| `pnpm ios:dev`     | Compiler en développement, synchroniser et ouvrir Xcode        |
| `pnpm ios:sync`    | Compiler en développement et copier le jeu dans le projet iOS  |
| `pnpm ios:open`    | Ouvrir le projet existant dans Xcode, sans reconstruire le jeu |
| `pnpm ios:run`     | Compiler, synchroniser, puis lancer sur un appareil en Debug   |
| `pnpm ios:devices` | Lister les destinations disponibles                            |

Le projet Xcode est versionné ; les builds, les copies des assets et les réglages
personnels Xcode sont ignorés par Git. Après un nouveau clone, toujours exécuter
`pnpm ios:sync` avant de lancer depuis Xcode. Pour inspecter le JavaScript d'un
build Debug, activer l'inspecteur web de Safari sur l'iPhone et utiliser le menu
Développement de Safari sur le Mac.

Cette intégration prépare l'installation iOS. Les commandes du RTS et de
l'éditeur restent celles du jeu existant (notamment souris/clavier) ; leur
adaptation complète au tactile et les performances doivent être vérifiées sur
l'appareil.

## Déploiement GitHub Pages

```bash
pnpm deploy
```

## Outils

Formater le code :

```bash
pnpm format
```

Nettoyer le dossier de build :

```bash
pnpm clean
```

## Structure utile

- `app/` : code source du jeu
- `app/config/assetManifest.ts` : manifest des bundles chargés au démarrage
- `public/assets/` : assets statiques copiés au build
- `public/assets/data/` : JSON organisés par domaine (`gameplay/`, `civilizations/`, `technologies/`)
- `webpack.config.js` et `webpack.env.js` : configuration et résolution d’environnement du build
- `main.js` : point d’entrée Electron
- `capacitor.config.json` : configuration Capacitor et dossier du build embarqué
- `ios/App/App.xcodeproj` : projet iOS à ouvrir dans Xcode

## Conventions de nommage

- `PascalCase.ts` : classes, écrans, services, contrôleurs et composants UI principaux.
- `camelCase.ts` : helpers, factories, configurations et utilitaires.
- `kebab-case.test.cjs` : tests Node.
- `index.ts` : point d’entrée public d’un dossier, sans y cacher des dépendances hors domaine.
