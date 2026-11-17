# Slip Sound pour macOS Monterey Intel

Cette copie cible macOS **12.7.6**, un processeur **Intel Xeon E5 x64** et
**Pro Tools Ultimate 2024.3.1**. Les autres anomalies de l'audit restent hors de
cette étape. Les adaptations sont maintenues dans le dépôt public indépendant
[`sebedard-creator/slip-sound-seb`](https://github.com/sebedard-creator/slip-sound-seb),
à partir du dépôt d'origine de GuillaumeAZ. La branche
`compat/macos12-protools2024.3` conserve le travail de compatibilité.

## Construire sur le Mac

1. Ouvrez le dossier des sources depuis le partage `SM_INTERCHANGE`.
2. Ouvrez Terminal. Tapez `bash `, puis faites glisser `Build-Monterey.command`
   dans la fenêtre et appuyez sur Entrée. Cette méthode fonctionne aussi lorsque
   le partage ne conserve pas les permissions d'exécution.
3. Si les outils Apple sont absents, exécutez `xcode-select --install`, terminez
   l'installation, puis relancez le script. Python 3 doit être disponible.

Le script copie les sources vers un nouveau dossier local dans
`~/Library/Caches/SlipSound-Monterey`. Il n'effectue pas la compilation sur le
partage et ne modifie pas Pro Tools ni ses sessions.

Il télécharge une version précise de Node 22 x64, installe les dépendances avec
`npm ci` et compile FFmpeg pour macOS 12.0 avec une cible CPU générique. Bun,
Homebrew et un processeur avec AVX2 ne sont pas nécessaires. Les archives Node
et FFmpeg sont vérifiées par SHA-256 avant utilisation. Les quatre archives de
compilation audio sont fournies dans `build/beta/source-archives` : le script
les copie dans le cache local, sans contacter les miroirs Xiph. Une archive
absente du dossier et du cache est téléchargée depuis son URL d'origine.
Une connexion Internet reste nécessaire pour Node et les dépendances npm.
Le premier lancement peut être long.

Electron reste fixé à **39.8.10**. Le build effectue le contrôle TypeScript,
les tests de compatibilité Pro Tools, de transferts WAV et de traitement audio,
puis vérifie les architectures, les versions minimales de macOS et la signature.
Un test natif vérifie aussi la disponibilité de SQLite dans Electron.

Le résultat est une image `Slip-Sound-Seb-<version>-macOS-Intel-<date>.dmg` dans
`~/Downloads`, accompagnée de son empreinte SHA-256. Le script copie aussi le
DMG et son journal dans `Resultats-Mac`, à côté des sources sur le partage.
Aucune application existante n'est remplacée automatiquement.

## Installer et vérifier

Ouvrez le DMG, puis copiez **Slip Sound Beta.app** dans Applications.
Cette version utilise une signature ad hoc et n'est pas notariée. Si macOS
demande une confirmation, utilisez le clic droit **Ouvrir** et les réglages
de sécurité de macOS pour cette application.

Vérifiez ensuite :

- démarrage, ouverture d'une petite bibliothèque et lecture d'un WAV ;
- découpage, effets, boucle et export WAV/OGG ;
- dans une session Pro Tools de test enregistrée : **Pro Tools Transfer**,
  choix de la fréquence et de la profondeur de la session, **Prepare WAV**,
  puis import ou glisser-déposer des WAV préparés ;
- après fermeture et réouverture de la session, présence des médias importés.

Les tests locaux réalisés sur Windows ne remplacent pas cette validation sur
macOS 12.7.6 et Pro Tools 2024.3.1.

## Mise à jour Spot depuis le premier build validé

Lancez `Update-Spot.command` depuis le partage avec la même méthode que
`Build-Monterey.command`. Ce script réutilise le dossier local `build.ZrFGGJ`,
ses dépendances et FFmpeg déjà compilé. Il ne crée pas de nouveau dossier de
compilation. Il produit un DMG `Slip-Sound-Seb-<version>-macOS-Intel-<date>.dmg`.

Quittez Slip Sound, puis installez l'application du nouveau DMG dans
Applications en remplaçant la précédente version bêta.

## Intégration Pro Tools 2024.3.1

Le helper utilise le protocole **PTSL version 3** pour retrouver le chemin de
la session. Les WAV peuvent ainsi être préparés dans son dossier `Audio Files`.
Sans connexion disponible, le choix manuel d'un dossier reste possible.

Le bouton **Prepare & Spot** utilise le protocole Spot historique de Pro Tools
sur Mac, via un helper Apple Events compilé pour Monterey. Les commandes PTSL 3
lisent la cible ; le helper envoie le WAV préparé au curseur sur la piste sélectionnée.

Avant l'envoi :

1. Ouvrez une session enregistrée dans Pro Tools et arrêtez le transport.
2. Activez **Link Track and Edit Selection** et **Link Timeline and Edit Selection**.
3. Sélectionnez une seule piste audio compatible avec le son et placez un curseur
   d'insertion, sans sélection temporelle.
4. Dans Slip Sound, sélectionnez le son ou sa région, puis cliquez **Prepare & Spot**.
5. Au premier envoi, autorisez le contrôle de Pro Tools lorsque macOS le demande.

La piste, la session et le curseur sont relus après cette autorisation. Si la
cible a changé, l'envoi est refusé. Les WAV restent dans le dossier `Audio Files`
de la session : ils ne sont pas supprimés après l'envoi. Les résultats d'effets
utilisent également ce parcours.

En cas de délai d'attente après l'envoi, vérifiez la timeline et la Clip List
avant toute nouvelle tentative. Un succès tardif ne peut pas être exclu.
L'import manuel et le glisser-déposer restent disponibles. Le timestamp BWF
facultatif permet un placement manuel en mode Spot avec **Original Time Stamp**.

Le protocole historique est documenté par
[cette trace et cet exemple Apple Events](https://gist.github.com/iluvcapra/5208960).
La validation du helper natif et de son comportement dans Pro Tools 2024.3.1
doit être effectuée sur le Mac ; les tests locaux simulent les réponses PTSL.

## Sources et licences

Application : GPL-3.0-or-later, voir `LICENSE`. Le FFmpeg de cette compilation
utilise les sources FFmpeg 6.1.1, libogg 1.3.5 et libvorbis 1.3.7, fournies dans
`build/beta/source-archives` et copiées dans
`~/Library/Caches/SlipSound-Monterey/source-archives`, avec leurs empreintes
dans `source-archives.sha256`. Conservez ces sources avec le build si vous le
redistribuez. Le traitement de vitesse et de hauteur utilise le repli FFmpeg
existant ; Rubber Band n'est pas inclus.

Références :

- [Version minimale de macOS pour Electron](https://www.electronjs.org/docs/latest/breaking-changes)
- [SDK de scripting Avid](https://developer.avid.com/scripting/)
- [Versions PTSL documentées par py-ptsl](https://github.com/iluvcapra/py-ptsl/blob/master/docs/source/ptsl_versions.rst)
