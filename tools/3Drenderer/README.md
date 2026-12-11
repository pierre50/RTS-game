# 3Drenderer

Convertit une animation GLB en sprites transparents compatibles avec Pixi et le jeu.
Le profil initial reproduit le contrat du villager : **5 directions × 15 poses**, dans
l’ordre sud, sud-ouest, ouest, nord-ouest, nord. Le jeu produit les trois autres directions
par miroir. Aucune modification du moteur ou des sprites actuels n’est nécessaire.

## Prérequis

- Node.js / pnpm (ceux du projet), Python 3.10+ et Pillow.
- Blender 4.4+ ; génération validée avec Blender 5.2.3 sur macOS, Cycles CPU.
- `python3 -m pip install -r tools/3Drenderer/requirements.txt` si Pillow est absent.
- Blender est recherché via `--blender`, `BLENDER`, le PATH puis l’application macOS.
  `PYTHON` permet de choisir l’interpréteur Python utilisé par le lanceur Node.

## Générer Buddy

Depuis la racine du dépôt :

```bash
pnpm 3drenderer render \
  --model assets/3Drenderer/buddy-equipped.glb \
  --animation "Walk Empty" \
  --equipment none \
  --texture assets/3Drenderer/villager.png \
  --profile villager-walking \
  --output assets/3Drenderer/output/buddy-walking-v2
```

Le dossier de sortie doit être nouveau. Les rendus antérieurs ne sont jamais écrasés.
Le travail se fait dans un dossier temporaire ; la sortie définitive n’est publiée
qu’après les contrôles. `--threads 4` limite par défaut les threads de Blender.

```bash
pnpm 3drenderer inspect --model assets/3Drenderer/buddy-equipped.glb
```

`inspect` liste les noms exacts des animations, matériaux et objets du modèle.

## Résultats

- `texture.png` et `texture.json` : atlas Pixi, clés `000.png` à `074.png`, ancres
  compensant le recadrage transparent. L’image n’est pas prémultipliée.
- `comparison.html` : aperçu autonome, sans serveur ni dépendance réseau, avec pause,
  sélection de pose, zoom, vitesse, superposition, miroirs et affichage haute définition.
- `comparison.gif`, `comparison.png` : comparaison immédiate avec le villager actuel.
- `contact-sheet.png` : les 75 poses sur une seule planche.
- `frames/` : rendus sources RGBA de 256 × 256, avant réduction vers un canevas de 64 × 64.
- `manifest.json`, `render-info.json`, `blender.log` : paramètres, empreintes des sources,
  versions, cadrage, équipements exclus et contrôles de génération.

Le profil utilise une caméra orthographique à 30° d’élévation, ajustée visuellement à
la référence : l’angle historique exact n’est pas présent dans l’atlas original.
La hauteur de référence est de 34 pixels du sol au haut du corps projeté, avec marge
pour les mouvements. Les proportions de Buddy restent celles du modèle.

La cadence exportée est `animationSpeed: 0.3` (18 poses/s à la cadence de base Pixi,
soit un cycle de 15/18 seconde), comme le villager. Le clip source de 1 seconde est
rééchantillonné à 15 poses, sans doublon final. Les poses des deux personnages ne sont
pas identiques. Le rendu Buddy n’inclut pas d’ombre portée au sol, contrairement au
sprite historique ; il conserve l’éclairage et les ombres sur le personnage.

## Autres textures, animations et équipements

`--texture` accepte un fichier local correspondant aux coordonnées UV du modèle.
La texture du corps est remplacée avant import (le GLB Buddy original référence une
image externe), puis appliquée aux matériaux du corps. Les autres ressources du GLB
doivent être embarquées. Changer les coordonnées UV nécessite de modifier le modèle.

`--animation` accepte tout clip existant. Il n’y a pas de génération de mouvement
ou de retargeting automatique entre squelettes différents.

Le profil `profiles/villager-walking.json` contient un bloc `rig` propre à Buddy :
matériaux du corps, nœud d’orientation, axe avant, racine du mouvement et préfixe
des équipements. Pour un autre modèle, dupliquer le profil et adapter ce bloc.
La suppression du déplacement horizontal s’appuie sur `rig.motion_root` ; choisir
la racine qui porte ce déplacement pour les autres modèles.

`--equipment none` retire tous les maillages `Equipment_*` du GLB temporaire, tout en
conservant les transformations et l’animation. Pour sélectionner un équipement,
utiliser ses noms exacts séparés par des virgules ou définir un groupe :

```json
"equipment_groups": {
  "mon-outil": ["Equipment_0", "Equipment_1"]
}
```

Puis passer `--equipment mon-outil`. Ce mécanisme sélectionne les objets déjà présents
dans le GLB ; l’import d’équipements externes et leur attachement seront une extension.

Un profil peut aussi définir 8 directions et leurs angles :
`["south", "southwest", "west", "northwest", "north", "northeast", "east", "southeast"]`
et `[0,45,90,135,180,225,270,315]`. Cela évite de changer la main portant une arme par
miroir. Utiliser alors une référence à 8 directions, ou `"reference": null`, et configurer
le jeu avec `sheetDirectionCounts.walkingSheet = 8` lors de l’intégration.

Le cadrage, l’éclairage et les ancres sont constants sur toutes les poses. Le renderer
retire le déplacement horizontal de la racine et conserve le balancement vertical.
Il refuse les images vides ou coupées ; agrandir `canvas` et ajuster `ground_anchor`
si un futur équipement dépasse. Les profils peuvent être passés par leur chemin JSON.

## Vérification

```bash
python3 -m unittest discover -s tools/3Drenderer -p 'test_*.py' -v
```

La génération contrôle également le nombre d’images, leur transparence, les limites
du cadrage, la variation des poses et le point d’ancrage projeté. Le premier rendu
livré se trouve dans `assets/3Drenderer/output/buddy-walking/`.
