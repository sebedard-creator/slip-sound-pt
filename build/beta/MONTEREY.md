# Slip Sound PT pour macOS Monterey Intel

Cette copie cible macOS **12.7.6**, un processeur **Intel Xeon E5 x64** et
**Pro Tools Ultimate 2024.3.1**. Les autres anomalies de l'audit restent hors de
cette étape. Les adaptations sont maintenues dans le dépôt public indépendant
[`sebedard-creator/slip-sound-pt`](https://github.com/sebedard-creator/slip-sound-pt),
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

Le résultat est une image `Slip-Sound-PT-<version>-macOS-Intel-<date>.dmg` dans
`~/Downloads`, accompagnée de son empreinte SHA-256. Le script copie aussi le
DMG et son journal dans `Resultats-Mac`, à côté des sources sur le partage.
Aucune application existante n'est remplacée automatiquement.

## Installer et vérifier

Ouvrez le DMG, puis copiez **Slip Sound PT.app** dans Applications.
À partir de la version 1.1.0, le nouveau nom remplace Slip Sound Beta.
Quittez l'ancienne application, puis lancez bien **Slip Sound PT** : le profil,
les catalogues, la Popularity et les réglages existants sont conservés dans leurs
dossiers d'origine. Le renommage ne nécessite pas de réindexation.
Cette version utilise une signature ad hoc et n'est pas notariée. Si macOS
demande une confirmation, utilisez le clic droit **Ouvrir** et les réglages
de sécurité de macOS pour cette application.

Vérifiez ensuite :

- démarrage, ouverture d'une petite bibliothèque et lecture d'un WAV ;
- sélection de région, varispeed, Sum to Mono et édition de métadonnées ;
- dans une session Pro Tools de test enregistrée : **Prepare & Spot** ou **⌘B**,
  avec et sans **Export as Region**, puis répétition du même transfert ;
- après fermeture et réouverture de la session, présence des médias importés.

Les tests locaux réalisés sur Windows ne remplacent pas cette validation sur
macOS 12.7.6 et Pro Tools 2024.3.1.

## Mise à jour Spot depuis le premier build validé

Lancez `Update-Spot.command` depuis le partage avec la même méthode que
`Build-Monterey.command`. Ce script retrouve le build complet le plus récent,
qu'il porte l'ancien nom Beta ou le nouveau nom, et réutilise son FFmpeg. Il ne crée pas de nouveau dossier de
compilation. Il produit un DMG `Slip-Sound-PT-<version>-macOS-Intel-<date>.dmg`.

Quittez l'application en cours, puis installez **Slip Sound PT.app** depuis le
nouveau DMG et lancez-la depuis Applications. L'ancien nom peut encore être
présent dans Applications ; il ne faut pas le lancer à la place de la nouvelle version.

## Vérifications pour la 1.3.0

- Vérifier la version dans About et Quick Help (? ou F1). Ouvrir la rubrique FX · PHAT & VERB.
- Comparer PHAT seul, VERB seul et les deux ensemble en écoute et après Spot. Vérifier le témoin bleu, cuivre et hachuré.
- Essayer SMALL (pièce), MED (corridor) et LONG (grande salle) en mono et en stéréo. Vérifier que la relance conserve le choix et désactive les deux effets.
- Sélectionner un son suivi d’un autre. Avec VERB et un curseur ponctuel dans Pro Tools, vérifier que seule la réverbération prolonge le premier son. Couper VERB et activer Export as Region pour retrouver les poignées.
- Après remontage du disque, vérifier la bibliothèque, les Sync Points et les signatures existantes. Si nécessaire, utiliser Reconnect… sur la ligne de la bibliothèque et choisir le dossier d’origine avant toute nouvelle analyse.

Les réponses impulsionnelles sont incluses dans les sources. Voir les [crédits VERB](../../src/shared/verbIR/NOTICE.md) et les [licences TCE](../../resources/time-stretch-NOTICE.txt).

## Intégration Pro Tools 2024.3.1

Le helper utilise le protocole **PTSL version 3** pour retrouver le chemin de
la session. Les WAV peuvent ainsi être préparés dans son dossier `Audio Files`.
L'envoi nécessite une session active enregistrée et une connexion Pro Tools disponible.

Le bouton **Prepare & Spot** utilise le protocole Spot historique de Pro Tools
sur Mac, via un helper Apple Events compilé pour Monterey. Les commandes PTSL 3
lisent la cible ; le helper envoie le WAV préparé au curseur sur la piste sélectionnée.

Avant l'envoi :

1. Ouvrez une session enregistrée dans Pro Tools et arrêtez le transport.
2. Activez **Link Track and Edit Selection** et **Link Timeline and Edit Selection**.
3. Sélectionnez une seule piste audio compatible et placez un curseur ou une sélection
   temporelle. Une piste mono reçoit les canaux stéréo/poly en fichiers séparés superposés.
4. Dans Slip Sound PT, sélectionnez le son ou sa région, puis cliquez **Prepare & Spot**.
5. Au premier envoi, autorisez le contrôle de Pro Tools lorsque macOS le demande.

La piste, la session et le curseur sont relus après cette autorisation. Si la
cible a changé, l'envoi est refusé. Les WAV restent dans le dossier `Audio Files`
de la session : ils ne sont pas supprimés après l'envoi. Varispeed, TCE, PHAT, VERB et Sum to Mono
utilisent également ce parcours ; le volume d'écoute n'est pas appliqué aux médias envoyés.

Les macros proposent aussi **Clip Gain** (−144 à +36 dB, 0 dB par défaut), rendu dans
les envois automatiques et manuels associés à leur recherche. Le gain participe à l'UID
du média ; le même traitement et le même gain réutilisent les médias vérifiés.
`Update-Spot.command` recompile FFmpeg une fois si le filtre `volume` est absent.
Time Compress/Expand nécessite aussi le démultiplexeur PCM float32 (`f32le`) :
le script détecte son absence et recompile FFmpeg une seule fois. Signalsmith
utilise du WASM local, sans bibliothèque native supplémentaire à installer.

Sélectionner plusieurs sons dans Local puis **Prepare & Spot / ⌘B** les place à la suite,
sur la même piste, dans l'ordre des résultats. Le lot part du curseur ou du début de la
sélection Pro Tools ; il envoie les sons entiers, sans tenir compte de la fin de cette
sélection ni de la région waveform active. Les réglages de traitement s'appliquent à chaque
son. Les canaux d'un son restent superposés sur une piste mono avant de passer au son suivant.
L'annulation entre les envois et les erreurs conservent les clips déjà confirmés ; le résultat
en indique le nombre. Cette fonction demande une validation sur le Mac avec plusieurs clips
de test. Aucun nouveau filtre FFmpeg ni nouveau binaire natif n'est nécessaire.

**Spectral**, à gauche d'Auto-play, affiche un spectrogramme global 40 Hz–16 kHz
par-dessus les waveforms. L'analyse se fait à la demande, avec un cache spectral
total de 100 Mio maximum ; elle ne demande pas de réindexation. La mise à jour
active également `showspectrum`, `vstack` et la sortie vidéo brute dans FFmpeg.

En cas de délai d'attente après l'envoi, vérifiez la timeline et la Clip List
avant toute nouvelle tentative. Un succès tardif ne peut pas être exclu.
Avec Export as Region activé, le média complet conserve ses handles. Une sélection
Pro Tools limite la région visible au plus court de la sélection et du son disponible.

Le protocole historique est documenté par
[cette trace et cet exemple Apple Events](https://gist.github.com/iluvcapra/5208960).
La validation du helper natif et de son comportement dans Pro Tools 2024.3.1
doit être effectuée sur le Mac ; les tests locaux simulent les réponses PTSL.

## Sources et licences

**Freesound** se configure dans **File → Settings → API Keys → Freesound**. Le lien fourni
ouvre la création de credentials ; utilisez une application dédiée à Slip Sound PT. Copiez
son Client ID et sa clé, puis **Validate & Save**. Freesound n'apparaît qu'après validation.
Pour les originaux, configurez la Redirect URI indiquée, puis **Connect in browser**.
Après autorisation, collez l'adresse complète finale du navigateur dans SS et terminez
avec **Finish connection**. Les clés et jetons sont chiffrés localement via le stockage
sécurisé du système ; les jetons expirés sont renouvelés automatiquement. Sans connexion
de compte, les aperçus HQ restent identifiés. La suppression des credentials ne touche
pas aux médias déjà téléchargés ni aux Audio Files. Le serveur MCP est désactivé pour l'instant.

L'onglet **Internet** recherche Openverse, Wikimedia Commons, Archive.org, NASA et GBIF
sans clé API. **Search All Sources**, décoché par défaut, active toutes les sources disponibles ; sinon
la recherche utilise la source choisie, Openverse au départ. Sélectionner un résultat
télécharge l'audio avec progression et annulation, puis permet l'écoute et **Prepare & Spot**
dans le même panneau que Local. Aucune bibliothèque locale n'est nécessaire.

Les licences et crédits restent accessibles et sont conservés dans le registre de transfert.
Les résultats CC BY nécessitent une attribution ; les médias NASA suivent leurs propres conditions.
Les aperçus MP3 sont identifiés : leur conversion en WAV ne restaure pas la qualité originale.
Le cache audio Internet persiste entre les lancements, avec un budget de 1 Gio et une limite
de 256 Mio par fichier, distincts du cache spectral. Son nettoyage ne touche pas aux médias
déjà livrés dans le dossier Audio Files. Aucun nouveau filtre FFmpeg ni réindexation n'est requis.

Duplicate Finder (Settings) compare l'audio complet décodé en float64, y compris les
ensembles split. Update-Spot recompile FFmpeg une seule fois si l'encodeur float64
ou le support FLAC de validation manque. La première analyse lit toute la banque;
Stop/Resume conserve les comparaisons terminées. Le déplacement utilise uniquement
la corbeille macOS, avec confirmation et vérification d'une copie complète conservée.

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
